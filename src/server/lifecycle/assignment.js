// Assigning, claiming and cancelling volunteers.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireApproval } from "../release";
import { rankVolunteers, volunteerReliability } from "@/lib/engine/matching";
import { VOLUNTEER_BUSY_STATES } from "@/lib/engine/statemachine";
import { AppError, conflict, forbidden, notFound } from "../errors";
import { audit, recordTransition, notify, getPolicy, getFlags, issueToken } from "../core";
import { queueAlert } from "../messaging";
import { asSystem, lockAllocation, now } from "./common";
import { rollupDonation } from "./donations";
import { loadMatchContext, withBusy } from "./matching";

// ---- volunteer assignment
export async function autoAssignVolunteer(ctx, allocationId) {
  const policy = await getPolicy(ctx.mode);
  const flags = await getFlags(ctx.mode);
  const [a] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a || a.volunteerId || !["RESERVED", "REASSIGNING"].includes(a.state))
    return { assigned: null, reason: "not assignable" };
  if (!a.recipientAcceptedAt) return { assigned: null, reason: "waiting for recipient acceptance" };
  const [d] = await db.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
  const [recipient] = await db.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId)).limit(1);
  const { vols, busy } = await loadMatchContext(db, ctx.mode);
  const { candidates, excluded } = rankVolunteers(a, {
    donation: d,
    recipient,
    volunteers: withBusy(vols, busy, policy),
    now: now(),
    policy,
    degraded: flags.routingDegraded,
  });
  for (const c of candidates) {
    try {
      await claimAsVolunteer(ctx, allocationId, c.volunteerId, { source: "auto-assignment", candidate: c });
      return {
        assigned: { volunteerId: c.volunteerId, name: c.name, explanation: c.explanation, arrivalAt: c.arrivalAt },
        candidates: candidates.length,
        excluded,
      };
    } catch (e) {
      if (!(e instanceof AppError) || e.status !== 409) throw e;
    }
  }
  if (a.state === "REASSIGNING" || candidates.length === 0) {
    await db.transaction(async (tx) =>
      notify(tx, ctx, {
        role: "admin",
        message: `No feasible volunteer for ${a.meals} meals (allocation ${a.id.slice(0, 8)}); search continues.`,
      }),
    );
  }
  return { assigned: null, candidates: 0, excluded };
}

export async function claimAsVolunteer(ctx, allocationId, volunteerId, opts = {}) {
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  return db.transaction(async (tx) => {
    const [v] = await tx
      .select()
      .from(s.volunteers)
      .where(and(eq(s.volunteers.id, volunteerId), eq(s.volunteers.mode, ctx.mode)))
      .for("update")
      .limit(1);
    if (!v) throw notFound("Volunteer");
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== volunteerId) throw forbidden();
    if (v.verification !== "verified") throw forbidden("Volunteer identity is not verified yet");
    if (!v.available && opts.source !== "auto-assignment")
      throw conflict("Mark yourself available before accepting missions", "NOT_AVAILABLE");
    const [{ n }] = await tx
      .select({ n: sql`count(*)::int` })
      .from(s.allocations)
      .where(and(eq(s.allocations.volunteerId, v.id), inArray(s.allocations.state, VOLUNTEER_BUSY_STATES)));
    if (n >= policy.maxActiveMissionsPerVolunteer)
      throw conflict("Volunteer is already on an active mission", "ALREADY_ON_MISSION");
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (a.volunteerId) throw conflict("Another volunteer already accepted this task", "ALREADY_CLAIMED");
    if (!["RESERVED", "REASSIGNING"].includes(a.state)) throw conflict(`Allocation is ${a.state}`, "INVALID_STATE");
    if (!a.recipientAcceptedAt) throw conflict("The recipient has not accepted this allocation yet", "NOT_ACCEPTED");
    if ((a.excludedVolunteerIds || []).includes(v.id)) throw conflict("You cancelled this mission earlier", "EXCLUDED");
    if (v.capacityMeals < a.meals)
      throw conflict(`Vehicle capacity ${v.capacityMeals} is below ${a.meals} meals`, "CAPACITY");
    const [target] = await tx.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId));
    if (target.serviceWindows || a.explanation?.facts?.windowKey) {
      const [batch] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
      const ranked = rankVolunteers(a, { donation: batch, recipient: target, volunteers: [v], now: now(), policy });
      if (!ranked.candidates.length) throw conflict("Outside the scheduled service window", "WINDOW_CLOSED");
    }
    const upd = await tx
      .update(s.allocations)
      .set({
        volunteerId: v.id,
        state: "VOLUNTEER_ASSIGNED",
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
        feasibility: opts.candidate
          ? {
              pickupEtaMinutes: opts.candidate.pickupEtaMinutes,
              toPickupKm: opts.candidate.toPickupKm,
              arrivalAt: opts.candidate.arrivalAt,
              feasible: true,
              recalculatedAt: now().toISOString(),
            }
          : a.feasibility,
      })
      .where(
        and(
          eq(s.allocations.id, a.id),
          isNull(s.allocations.volunteerId),
          inArray(s.allocations.state, ["RESERVED", "REASSIGNING"]),
        ),
      )
      .returning();
    if (!upd.length) throw conflict("Another volunteer already accepted this task", "ALREADY_CLAIMED");
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: a.state,
      to: "VOLUNTEER_ASSIGNED",
      reason:
        opts.source === "auto-assignment"
          ? `Auto-assigned ${v.name} (${opts.candidate?.explanation?.[0] || "best feasible volunteer"})`
          : `${v.name} accepted the task`,
      evidence: { volunteerId: v.id, candidate: opts.candidate || null },
    });
    await issueToken(tx, ctx.mode, a.id, "pickup");
    await notify(tx, ctx, { volunteerId: v.id, message: `Mission assigned: ${a.meals} meals pickup` });
    await queueAlert(tx, ctx, { kind: "assignment", allocationId: a.id });
    const [donation] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
    await notify(tx, ctx, { orgId: donation.donorOrgId, message: `${v.name} is assigned to collect ${a.meals} meals` });
    await rollupDonation(tx, ctx, a.donationId, "Volunteer assigned");
    await audit(tx, ctx, "allocation.volunteer_assigned", "allocation", a.id, { volunteerId: v.id });
    return { allocationId: a.id, volunteerId: v.id, state: "VOLUNTEER_ASSIGNED" };
  });
}

export async function volunteerCancel(ctx, allocationId, reason = "Volunteer unavailable") {
  const result = await db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (a.state !== "VOLUNTEER_ASSIGNED")
      throw conflict(
        `Cannot cancel while ${a.state}. After pickup, report a failure or dispute instead.`,
        "INVALID_STATE",
      );
    const vid = a.volunteerId;
    await tx
      .update(s.allocations)
      .set({
        volunteerId: null,
        state: "REASSIGNING",
        excludedVolunteerIds: sql`array_append(${s.allocations.excludedVolunteerIds}, ${vid}::uuid)`,
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
        feasibility: null,
      })
      .where(and(eq(s.allocations.id, a.id), eq(s.allocations.state, "VOLUNTEER_ASSIGNED")));
    await tx
      .update(s.verificationTokens)
      .set({ supersededAt: now() })
      .where(and(eq(s.verificationTokens.allocationId, a.id), isNull(s.verificationTokens.usedAt)));
    const [v] = await tx.select().from(s.volunteers).where(eq(s.volunteers.id, vid)).for("update");
    const cancelled = v.cancelledCount + 1;
    await tx
      .update(s.volunteers)
      .set({ cancelledCount: cancelled, reliability: volunteerReliability(v.completedCount, cancelled) })
      .where(eq(s.volunteers.id, vid));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "VOLUNTEER_ASSIGNED",
      to: "REASSIGNING",
      reason: `Volunteer cancelled: ${reason}`,
      evidence: { volunteerId: vid },
    });
    await rollupDonation(tx, ctx, a.donationId, "Volunteer cancelled; reassigning");
    await audit(tx, ctx, "allocation.volunteer_cancelled", "allocation", a.id, { volunteerId: vid, reason });
    return { volunteerName: v.name };
  });
  const re = await autoAssignVolunteer(asSystem(ctx, "Automatic reassignment"), allocationId);
  return { cancelled: true, ...result, replacement: re.assigned };
}
