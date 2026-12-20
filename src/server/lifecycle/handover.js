// Recipient decisions, releases, pickup, transit, delivery and handover codes.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireApproval } from "../release";
import { screenDonation } from "@/lib/engine/policy";
import { openFor, volunteerReliability } from "@/lib/engine/matching";
import { PRE_PICKUP_STATES } from "@/lib/engine/statemachine";
import { AppError, conflict, forbidden, notFound, badRequest } from "../errors";
import {
  audit,
  recordTransition,
  notify,
  getPolicy,
  issueToken,
  activeToken,
  deriveCode,
  preflightToken,
  consumeToken,
} from "../core";
import { autoAssignVolunteer } from "./assignment";
import { asSystem, lockAllocation, now, requireRole } from "./common";
import { getDonationRow, rollupDonation } from "./donations";
import { receiptNumber, runMatching } from "./matching";

// ---- release / recipient decisions
export async function releaseAllocation(tx, ctx, a, toState, reason, evidence = {}) {
  const upd = await tx
    .update(s.allocations)
    .set({ state: toState, updatedAt: now(), version: sql`${s.allocations.version} + 1` })
    .where(and(eq(s.allocations.id, a.id), inArray(s.allocations.state, PRE_PICKUP_STATES)))
    .returning();
  if (!upd.length) return false; // already released or advanced: idempotent
  await recordTransition(tx, ctx, {
    entityType: "allocation",
    entityId: a.id,
    donationId: a.donationId,
    from: upd[0].state === toState ? a.state : a.state,
    to: toState,
    reason,
    evidence,
  });
  await tx
    .update(s.donations)
    .set({ mealsAvailable: sql`${s.donations.mealsAvailable} + ${a.meals}`, updatedAt: now() })
    .where(eq(s.donations.id, a.donationId));
  await tx
    .update(s.organizations)
    .set({
      demandMeals: sql`${s.organizations.demandMeals} + ${a.meals}`,
      capacityRemaining: sql`${s.organizations.capacityRemaining} + ${a.meals}`,
    })
    .where(eq(s.organizations.id, a.recipientOrgId));
  await tx
    .update(s.verificationTokens)
    .set({ supersededAt: now() })
    .where(and(eq(s.verificationTokens.allocationId, a.id), isNull(s.verificationTokens.usedAt)));
  return true;
}

export async function recipientDecision(ctx, allocationId, decision, reason = "") {
  requireRole(ctx, "ngo", "admin");
  const out = await db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "ngo" && ctx.actor.orgId !== a.recipientOrgId) throw forbidden();
    if (!PRE_PICKUP_STATES.includes(a.state)) throw conflict(`Allocation is already ${a.state}`, "INVALID_STATE");
    if (decision === "accept") {
      if (a.recipientAcceptedAt) return { accepted: true, already: true };
      if (a.reservedUntil < now())
        throw new AppError("WINDOW_EXPIRED", "The acceptance window for this reservation has expired", 410);
      await tx
        .update(s.allocations)
        .set({ recipientAcceptedAt: now(), updatedAt: now() })
        .where(and(eq(s.allocations.id, a.id), isNull(s.allocations.recipientAcceptedAt)));
      await audit(tx, ctx, "allocation.recipient_accepted", "allocation", a.id, { meals: a.meals });
      const [don] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
      await notify(tx, ctx, {
        orgId: don.donorOrgId,
        message: `Recipient accepted ${a.meals} meals from "${don.title}"`,
      });
      return { accepted: true, donationId: a.donationId };
    }
    if (!reason || reason.trim().length < 3) throw badRequest("A rejection reason is required");
    await releaseAllocation(tx, ctx, a, "REJECTED", `Recipient rejected: ${reason}`, { reason });
    await tx
      .update(s.donations)
      .set({ excludedOrgIds: sql`array_append(${s.donations.excludedOrgIds}, ${a.recipientOrgId}::uuid)` })
      .where(eq(s.donations.id, a.donationId));
    await rollupDonation(tx, ctx, a.donationId, "Recipient rejected; inventory returned");
    await audit(tx, ctx, "allocation.recipient_rejected", "allocation", a.id, { reason });
    return { rejected: true, donationId: a.donationId };
  });
  if (out.rejected) {
    try {
      await runMatching(asSystem(ctx, "Automatic re-matching"), out.donationId, {});
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
  }
  if (out.accepted && !out.already) {
    const r = await autoAssignVolunteer(asSystem(ctx, "Automatic assignment"), allocationId);
    out.assigned = r.assigned;
  }
  return out;
}

// ---- pickup & delivery
export function dispatchGate(d, a, policy, at = now()) {
  const reasons = [];
  if (["ON_HOLD", "CANCELLED", "REJECTED", "EXPIRED", "FAILED"].includes(d.state))
    reasons.push(`Donation is ${d.state}`);
  if (!a.recipientAcceptedAt) reasons.push("Recipient has not accepted this allocation yet");
  const scr = screenDonation({ ...d, state: "SCREENING" }, policy, at);
  const overridden = d.screening?.override && scr.holdKind === "manual_review";
  if (scr.outcome !== "ELIGIBLE" && !overridden) reasons.push(`Screening no longer passes: ${scr.reason}`);
  if (
    d.useByAt &&
    at.getTime() + ((a.etaMinutes || 0) + policy.handlingMinutes) * 60000 > new Date(d.useByAt).getTime()
  )
    reasons.push("Delivery can no longer arrive before the declared last time of consumption");
  return reasons;
}

export async function confirmPickup(ctx, allocationId, input) {
  requireRole(ctx, "volunteer");
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  const [a0] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a0) throw notFound("Allocation");
  if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a0.volunteerId) throw forbidden();
  if (a0.state !== "VOLUNTEER_ASSIGNED") throw conflict(`Allocation is ${a0.state}`, "INVALID_STATE");
  const d0 = await getDonationRow(ctx.mode, a0.donationId);
  const blocked = dispatchGate(d0, a0, policy);
  if (blocked.length) {
    await db.transaction(async (tx) => {
      await audit(tx, ctx, "dispatch.blocked", "allocation", a0.id, { reasons: blocked });
      await notify(tx, ctx, {
        role: "admin",
        message: `Dispatch blocked for ${a0.id.slice(0, 8)}: ${blocked.join("; ")}`,
      });
    });
    throw new AppError("DISPATCH_BLOCKED", `Dispatch blocked: ${blocked.join("; ")}`, 422, { reasons: blocked });
  }
  const collected = Number(input.collectedMeals);
  if (!Number.isInteger(collected) || collected < 1 || collected > a0.meals)
    throw badRequest(`Collected quantity must be between 1 and ${a0.meals}`);
  const token = await preflightToken(ctx.mode, a0.id, "pickup", input.code);
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, a0.id);
    if (a.state !== "VOLUNTEER_ASSIGNED" || a.volunteerId !== a0.volunteerId)
      throw conflict("Allocation changed during verification", "INVALID_STATE");
    const [recipient] = await tx
      .select()
      .from(s.organizations)
      .where(eq(s.organizations.id, a.recipientOrgId))
      .for("update");
    const eta = new Date(Date.now() + ((a.etaMinutes || 0) + policy.handlingMinutes) * 60000);
    if (
      (recipient.serviceWindows || a.explanation?.facts?.windowKey) &&
      !openFor(recipient, eta, a.explanation?.facts?.windowKey)
    )
      throw conflict("Arrival outside the reserved service window. Contact dispatch.", "WINDOW_CLOSED");
    await consumeToken(tx, token.id);
    const shortfall = a.meals - collected;
    await tx
      .update(s.allocations)
      .set({
        state: "PICKUP_CONFIRMED",
        pickedMeals: collected,
        meals: collected,
        pickedAt: now(),
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
      })
      .where(eq(s.allocations.id, a.id));
    if (shortfall > 0) {
      await tx
        .update(s.donations)
        .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${shortfall}` })
        .where(eq(s.donations.id, a.donationId));
      await tx
        .update(s.organizations)
        .set({
          demandMeals: sql`${s.organizations.demandMeals} + ${shortfall}`,
          capacityRemaining: sql`${s.organizations.capacityRemaining} + ${shortfall}`,
        })
        .where(eq(s.organizations.id, a.recipientOrgId));
    }
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "VOLUNTEER_ASSIGNED",
      to: "PICKUP_CONFIRMED",
      reason: `Pickup verified by donor code; ${collected} of ${a.meals} meals collected`,
      evidence: {
        collected,
        shortfall,
        evidenceKey: input.evidenceKey || null,
        tokenId: token.id,
        note: input.note || null,
      },
    });
    await rollupDonation(tx, ctx, a.donationId, "Pickup confirmed");
    await audit(tx, ctx, "allocation.pickup_confirmed", "allocation", a.id, { collected, shortfall });
    return { state: "PICKUP_CONFIRMED", collected, shortfall };
  });
}

export async function simpleVolunteerStep(ctx, allocationId, from, to, reason, extra = {}) {
  requireRole(ctx, "volunteer");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (a.state !== from) throw conflict(`Allocation is ${a.state}, expected ${from}`, "INVALID_STATE");
    await tx
      .update(s.allocations)
      .set({ state: to, updatedAt: now(), version: sql`${s.allocations.version} + 1`, ...extra })
      .where(eq(s.allocations.id, a.id));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from,
      to,
      reason,
    });
    if (to === "HANDOVER_PENDING") await issueToken(tx, ctx.mode, a.id, "delivery");
    await rollupDonation(tx, ctx, a.donationId, reason);
    await audit(tx, ctx, `allocation.${to.toLowerCase()}`, "allocation", a.id, {});
    return { state: to };
  });
}
export const startTransit = (ctx, id) =>
  simpleVolunteerStep(ctx, id, "PICKUP_CONFIRMED", "IN_TRANSIT", "Volunteer departed with food");
export const arriveAtDestination = (ctx, id) =>
  simpleVolunteerStep(ctx, id, "IN_TRANSIT", "HANDOVER_PENDING", "Volunteer arrived; awaiting recipient verification");

export async function reportDelay(ctx, allocationId, { minutes, note }) {
  requireRole(ctx, "volunteer");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (!["VOLUNTEER_ASSIGNED", "PICKUP_CONFIRMED", "IN_TRANSIT"].includes(a.state))
      throw conflict("Delays can only be reported on an active mission", "INVALID_STATE");
    await tx
      .update(s.allocations)
      .set({ delayMinutes: minutes, delayNote: note || null, updatedAt: now() })
      .where(eq(s.allocations.id, a.id));
    const [destination] = await tx.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId));
    const eta = new Date(
      Math.max(
        +now() + 60000 * (a.etaMinutes || 0),
        Date.parse(a.feasibility?.arrivalAt || a.explanation?.facts?.arrivalAt) || 0,
      ) +
        minutes * 60000,
    );
    const outside = !openFor(destination, eta, a.explanation?.facts?.windowKey);
    if (outside)
      await notify(tx, ctx, {
        role: "admin",
        message: "Delayed arrival outside service hours. Contact recipient and volunteer for " + a.id,
      });
    await notify(tx, ctx, { orgId: a.recipientOrgId, message: `Delivery delayed by about ${minutes} min` });
    await audit(tx, ctx, "allocation.delay_reported", "allocation", a.id, { minutes, note });
    return { delayMinutes: minutes, outsideWindow: outside };
  });
}

export async function confirmDelivery(ctx, allocationId, input) {
  requireRole(ctx, "ngo");
  const [a0] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a0) throw notFound("Allocation");
  if (ctx.actor.orgId !== a0.recipientOrgId) throw forbidden();
  if (a0.state !== "HANDOVER_PENDING")
    throw conflict(`Allocation is ${a0.state}, not HANDOVER_PENDING`, "INVALID_STATE");
  const accepted = Number(input.acceptedMeals),
    rejected = Number(input.rejectedMeals || 0);
  if (![accepted, rejected].every(Number.isInteger) || accepted < 0 || rejected < 0 || accepted + rejected !== a0.meals)
    throw badRequest(`Accepted + rejected must equal the ${a0.meals} meals delivered`);
  if (rejected > 0 && (!input.rejectionReason || input.rejectionReason.trim().length < 3))
    throw badRequest("A rejection reason is required for rejected portions");
  const token = await preflightToken(ctx.mode, a0.id, "delivery", input.code);
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, a0.id);
    if (a.state !== "HANDOVER_PENDING") throw conflict("Allocation changed during verification", "INVALID_STATE");
    await consumeToken(tx, token.id);
    const stamp = now();
    const receiptNo = receiptNumber(a.id, stamp);
    const failed = accepted === 0;
    await tx
      .update(s.allocations)
      .set({
        acceptedMeals: accepted,
        rejectedMeals: rejected,
        rejectionReason: rejected ? input.rejectionReason : null,
        deliveredAt: stamp,
        state: failed ? "FAILED" : "DELIVERED",
        updatedAt: stamp,
        version: sql`${s.allocations.version} + 1`,
        ...(failed ? {} : { receiptNo }),
      })
      .where(eq(s.allocations.id, a.id));
    const evidence = {
      accepted,
      rejected,
      reason: input.rejectionReason || null,
      evidenceKey: input.evidenceKey || null,
      tokenId: token.id,
    };
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "HANDOVER_PENDING",
      to: failed ? "FAILED" : "DELIVERED",
      reason: failed
        ? "Recipient rejected the entire delivery"
        : `Recipient verified delivery: ${accepted} accepted, ${rejected} rejected`,
      evidence,
    });
    if (!failed) {
      await tx.update(s.allocations).set({ state: "COMPLETED", completedAt: stamp }).where(eq(s.allocations.id, a.id));
      await recordTransition(tx, ctx, {
        entityType: "allocation",
        entityId: a.id,
        donationId: a.donationId,
        from: "DELIVERED",
        to: "COMPLETED",
        reason: `Delivery receipt ${receiptNo} generated; counted in verified impact`,
        evidence: { receiptNo },
      });
    }
    if (rejected > 0)
      await tx
        .update(s.organizations)
        .set({
          demandMeals: sql`${s.organizations.demandMeals} + ${rejected}`,
          capacityRemaining: sql`${s.organizations.capacityRemaining} + ${rejected}`,
        })
        .where(eq(s.organizations.id, a.recipientOrgId));
    if (a.volunteerId) {
      const [v] = await tx.select().from(s.volunteers).where(eq(s.volunteers.id, a.volunteerId)).for("update");
      await tx
        .update(s.volunteers)
        .set({
          completedCount: v.completedCount + 1,
          reliability: volunteerReliability(v.completedCount + 1, v.cancelledCount),
        })
        .where(eq(s.volunteers.id, v.id));
    }
    await rollupDonation(tx, ctx, a.donationId, failed ? "Delivery rejected" : "Delivery verified");
    await audit(tx, ctx, "allocation.delivery_verified", "allocation", a.id, { accepted, rejected, receiptNo });
    const [don] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    await notify(tx, ctx, {
      orgId: don.donorOrgId,
      message: failed
        ? `Delivery of ${a.meals} meals was rejected by the recipient`
        : `${accepted} meals verified as received (receipt ${receiptNo})`,
    });
    return { state: failed ? "FAILED" : "COMPLETED", accepted, rejected, receiptNo: failed ? null : receiptNo };
  });
}

// ---- codes
export async function getCode(ctx, allocationId, kind) {
  const [a] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a) throw notFound("Allocation");
  const [d] = await db.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
  if (kind === "pickup") {
    if (!(ctx.actor.role === "donor" && ctx.actor.orgId === d.donorOrgId) && ctx.actor.type !== "demo-orchestrator")
      throw forbidden("Only the donor can display the pickup code");
    if (a.state !== "VOLUNTEER_ASSIGNED")
      throw conflict("A pickup code is only available once a volunteer is assigned", "INVALID_STATE");
  } else {
    if (
      !(ctx.actor.role === "volunteer" && ctx.actor.volunteerId === a.volunteerId) &&
      ctx.actor.type !== "demo-orchestrator"
    )
      throw forbidden("Only the assigned volunteer can display the delivery code");
    if (a.state !== "HANDOVER_PENDING")
      throw conflict("A delivery code is only available at handover", "INVALID_STATE");
  }
  let t = await activeToken(db, ctx.mode, a.id, kind);
  if (!t || t.usedAt || t.expiresAt < now() || t.attempts >= t.maxAttempts)
    t = await issueToken(db, ctx.mode, a.id, kind);
  return {
    code: deriveCode(t.id, a.id, kind),
    expiresAt: t.expiresAt,
    attemptsRemaining: t.maxAttempts - t.attempts,
    kind,
  };
}
