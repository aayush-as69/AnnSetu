// Disputes, safety holds and reviews, and cancellation.
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { canTransition, deriveDonationState, PRE_PICKUP_STATES } from "@/lib/engine/statemachine";
import { conflict, forbidden, notFound, badRequest } from "../errors";
import { audit, recordTransition, notify } from "../core";
import { asSystem, lockAllocation, lockDonation, now, requireRole } from "./common";
import { rollupDonation } from "./donations";
import { releaseAllocation } from "./handover";
import { runMatching } from "./matching";

// ---- disputes, holds, cancellation
export async function openDispute(ctx, allocationId, reason) {
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    const [d] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    const party =
      (ctx.actor.role === "donor" && ctx.actor.orgId === d.donorOrgId) ||
      (ctx.actor.role === "ngo" && ctx.actor.orgId === a.recipientOrgId) ||
      (ctx.actor.role === "volunteer" && ctx.actor.volunteerId === a.volunteerId) ||
      ctx.actor.role === "admin" ||
      ctx.actor.role === "system";
    if (!party) throw forbidden();
    if (!reason || reason.trim().length < 5) throw badRequest("Please describe the issue (at least 5 characters)");
    await tx
      .update(s.allocations)
      .set({ state: "DISPUTED", updatedAt: now(), version: sql`${s.allocations.version} + 1` })
      .where(eq(s.allocations.id, a.id));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: a.state,
      to: "DISPUTED",
      reason: `Dispute opened: ${reason}`,
      evidence: { reason },
    });
    await rollupDonation(tx, ctx, a.donationId, "Dispute opened");
    await notify(tx, ctx, { role: "admin", message: `Dispute opened on allocation ${a.id.slice(0, 8)}: ${reason}` });
    await audit(tx, ctx, "allocation.disputed", "allocation", a.id, { reason });
    return { state: "DISPUTED" };
  });
}

export async function resolveDispute(ctx, allocationId, { outcome, note }) {
  requireRole(ctx, "admin");
  if (!["COMPLETED", "FAILED", "CANCELLED"].includes(outcome))
    throw badRequest("Outcome must be COMPLETED, FAILED or CANCELLED");
  if (!note || note.trim().length < 5) throw badRequest("A resolution note is required");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (a.state !== "DISPUTED") throw conflict("Allocation is not disputed", "INVALID_STATE");
    if (outcome === "COMPLETED" && a.acceptedMeals == null)
      throw conflict("A delivery without recipient verification cannot be counted as completed", "UNVERIFIED");
    await tx
      .update(s.allocations)
      .set({
        state: outcome,
        updatedAt: now(),
        completedAt: outcome === "COMPLETED" ? now() : a.completedAt,
        version: sql`${s.allocations.version} + 1`,
      })
      .where(eq(s.allocations.id, a.id));
    if (outcome === "CANCELLED")
      await tx
        .update(s.donations)
        .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${a.meals}` })
        .where(eq(s.donations.id, a.donationId));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "DISPUTED",
      to: outcome,
      reason: `Dispute resolved by admin: ${note}`,
      evidence: { note },
    });
    // The donation was derived as DISPUTED: bring it back into the derivable set.
    const [d] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    if (d.state === "DISPUTED") {
      const rows = await tx
        .select({ state: s.allocations.state })
        .from(s.allocations)
        .where(eq(s.allocations.donationId, d.id));
      const next = deriveDonationState(
        d.mealsAvailable,
        rows.map((r) => r.state),
      );
      if (next !== "DISPUTED" && canTransition("donation", "DISPUTED", next)) {
        await tx.update(s.donations).set({ state: next, updatedAt: now() }).where(eq(s.donations.id, d.id));
        await recordTransition(tx, ctx, {
          entityType: "donation",
          entityId: d.id,
          from: "DISPUTED",
          to: next,
          reason: "Dispute resolved",
        });
      }
    }
    await audit(tx, ctx, "dispute.resolved", "allocation", a.id, { outcome, note });
    return { state: outcome };
  });
}

export async function cancelDonation(ctx, donationId, reason = "Cancelled by donor") {
  const out = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (ctx.actor.role === "donor" && ctx.actor.orgId !== d.donorOrgId) throw forbidden();
    if (!["donor", "admin", "system"].includes(ctx.actor.role)) throw forbidden();
    if (!canTransition("donation", d.state, "CANCELLED"))
      throw conflict(`Donation in state ${d.state} cannot be cancelled`, "INVALID_STATE");
    const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
    if (allocs.some((a) => ["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"].includes(a.state)))
      throw conflict("Food is already in transit; open a dispute or contact an administrator", "IN_TRANSIT");
    for (const a of allocs)
      if (PRE_PICKUP_STATES.includes(a.state))
        await releaseAllocation(tx, ctx, a, "CANCELLED", `Donation cancelled: ${reason}`);
    await tx.update(s.donations).set({ state: "CANCELLED", updatedAt: now() }).where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, { entityType: "donation", entityId: d.id, from: d.state, to: "CANCELLED", reason });
    await audit(tx, ctx, "donation.cancelled", "donation", d.id, { reason });
    return { state: "CANCELLED" };
  });
  return out;
}

// Only parties to a donation (or admins / the system) may act on it. Non-parties get the same
// 404 they get when reading it, so the endpoint does not confirm that the donation exists.
export async function assertDonationParty(tx, ctx, donation, allocs = null) {
  const role = ctx.actor.role;
  if (role === "admin" || role === "system") return;
  if (role === "donor" && ctx.actor.orgId === donation.donorOrgId) return;
  const rows = allocs || (await tx.select().from(s.allocations).where(eq(s.allocations.donationId, donation.id)));
  if (role === "ngo" && ctx.actor.orgId && rows.some((a) => a.recipientOrgId === ctx.actor.orgId)) return;
  if (role === "volunteer" && ctx.actor.volunteerId && rows.some((a) => a.volunteerId === ctx.actor.volunteerId))
    return;
  throw notFound("Donation");
}

export async function raiseSafetyException(ctx, donationId, note) {
  if (!note || note.trim().length < 5) throw badRequest("Please describe the food-safety concern");
  return db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
    await assertDonationParty(tx, ctx, d, allocs);
    if (!canTransition("donation", d.state, "ON_HOLD"))
      throw conflict(`Donation in state ${d.state} cannot be put on hold`, "INVALID_STATE");
    for (const a of allocs) {
      if (PRE_PICKUP_STATES.includes(a.state)) await releaseAllocation(tx, ctx, a, "CANCELLED", `Safety hold: ${note}`);
      else if (["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"].includes(a.state)) {
        await tx.update(s.allocations).set({ state: "DISPUTED", updatedAt: now() }).where(eq(s.allocations.id, a.id));
        await recordTransition(tx, ctx, {
          entityType: "allocation",
          entityId: a.id,
          donationId: d.id,
          from: a.state,
          to: "DISPUTED",
          reason: `Safety concern raised in transit: ${note}`,
        });
      }
    }
    await tx
      .update(s.donations)
      .set({
        state: "ON_HOLD",
        holdKind: "manual_review",
        holdReason: `Safety concern raised by ${ctx.actor.role}: ${note}`,
        updatedAt: now(),
      })
      .where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: d.state,
      to: "ON_HOLD",
      reason: `Safety concern raised by ${ctx.actor.role}: ${note}`,
      evidence: { note },
    });
    await notify(tx, ctx, { role: "admin", message: `Food-safety concern on "${d.title}": ${note}` });
    await audit(tx, ctx, "safety.exception_raised", "donation", d.id, { note });
    return { state: "ON_HOLD" };
  });
}

export async function safetyReview(ctx, donationId, { decision, note }) {
  requireRole(ctx, "admin");
  if (!note || note.trim().length < 10) throw badRequest("A reviewer note of at least 10 characters is required");
  const out = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (d.state !== "ON_HOLD") throw conflict("Donation is not on hold", "INVALID_STATE");
    if (decision === "reject") {
      await tx
        .update(s.donations)
        .set({ state: "REJECTED", holdReason: `Rejected by reviewer: ${note}`, updatedAt: now() })
        .where(eq(s.donations.id, d.id));
      await recordTransition(tx, ctx, {
        entityType: "donation",
        entityId: d.id,
        from: "ON_HOLD",
        to: "REJECTED",
        reason: `Rejected by safety reviewer: ${note}`,
      });
      await audit(tx, ctx, "safety.rejected", "donation", d.id, { note });
      return { state: "REJECTED" };
    }
    if (decision !== "release") throw badRequest("Decision must be release or reject");
    if (d.holdKind === "missing_info")
      throw conflict(
        "Missing-information holds can only be cleared when the donor supplies the declarations",
        "MISSING_INFO",
      );
    const override = { by: ctx.actor.label, at: now().toISOString(), note };
    await tx
      .update(s.donations)
      .set({
        state: "ELIGIBLE",
        holdKind: null,
        holdReason: null,
        screening: { ...(d.screening || {}), override },
        updatedAt: now(),
      })
      .where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: "ON_HOLD",
      to: "ELIGIBLE",
      reason: `Released by human reviewer who accepts responsibility for the exception: ${note}`,
      evidence: { override },
    });
    await audit(tx, ctx, "safety.released", "donation", d.id, { note });
    return { state: "ELIGIBLE" };
  });
  if (out.state === "ELIGIBLE") await runMatching(asSystem(ctx), donationId, {});
  return out;
}
