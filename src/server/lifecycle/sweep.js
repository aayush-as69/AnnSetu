// The scheduled sweep: expiry, reassignment and recovery.
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { canTransition, PRE_PICKUP_STATES, ACTIVE_ALLOCATION_STATES } from "@/lib/engine/statemachine";
import { AppError } from "../errors";
import { audit, recordTransition, getPolicy, makeCtx } from "../core";
import { autoAssignVolunteer } from "./assignment";
import { lockAllocation, lockDonation, now } from "./common";
import { rollupDonation } from "./donations";
import { releaseAllocation } from "./handover";
import { runMatching } from "./matching";

// ---- scheduled sweep (EventBridge -> Lambda in AWS)
export async function sweep(mode) {
  const ctx = makeCtx(mode, { type: "system", label: "Scheduled sweep" });
  const policy = await getPolicy(mode);
  const summary = { expiredReservations: 0, reassigned: 0, released: 0, rematched: 0, closed: 0 };
  const toRematch = new Set();

  // 1. Reservations the recipient never accepted within the window expire and free inventory.
  const stale = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        inArray(s.allocations.state, PRE_PICKUP_STATES),
        isNull(s.allocations.recipientAcceptedAt),
        lt(s.allocations.reservedUntil, now()),
      ),
    );
  for (const a of stale) {
    const ok = await db.transaction(async (tx) => {
      const locked = await lockAllocation(tx, mode, a.id);
      if (locked.recipientAcceptedAt || !PRE_PICKUP_STATES.includes(locked.state)) return false;
      const released = await releaseAllocation(
        tx,
        ctx,
        locked,
        "EXPIRED",
        "Acceptance window expired without recipient confirmation",
      );
      if (released) {
        await rollupDonation(tx, ctx, a.donationId, "Reservation expired");
        await audit(tx, ctx, "allocation.expired", "allocation", a.id, {});
      }
      return released;
    });
    if (ok) {
      summary.expiredReservations++;
      toRematch.add(a.donationId);
    }
  }

  // 2. Accepted allocations still waiting for a volunteer: retry, then give up after the search window.
  const unassigned = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        inArray(s.allocations.state, ["RESERVED", "REASSIGNING"]),
        isNull(s.allocations.volunteerId),
        isNotNull(s.allocations.recipientAcceptedAt),
      ),
    );
  for (const a of unassigned) {
    const r = await autoAssignVolunteer(ctx, a.id);
    if (r.assigned) {
      summary.reassigned++;
      continue;
    }
    if (now().getTime() - new Date(a.updatedAt).getTime() > policy.volunteerSearchMinutes * 60000) {
      const ok = await db.transaction(async (tx) => {
        const locked = await lockAllocation(tx, mode, a.id);
        const released = await releaseAllocation(
          tx,
          ctx,
          locked,
          "CANCELLED",
          "No feasible volunteer found within the search window; inventory released for re-matching",
        );
        if (released) await rollupDonation(tx, ctx, a.donationId, "No volunteer found");
        return released;
      });
      if (ok) {
        summary.released++;
        toRematch.add(a.donationId);
      }
    }
  }

  // 3. Retry matching for donations that still have unallocated inventory.
  const open = await db
    .select({ id: s.donations.id })
    .from(s.donations)
    .where(
      and(
        eq(s.donations.mode, mode),
        inArray(s.donations.state, ["MATCHING", "PARTIALLY_ALLOCATED"]),
        sql`${s.donations.mealsAvailable} > 0`,
      ),
    );
  for (const o of open) toRematch.add(o.id);
  for (const id of toRematch) {
    try {
      const r = await runMatching(ctx, id, {});
      if (r.created?.length) summary.rematched += r.created.length;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
  }

  // 4. Close out donations whose pickup window has passed and have nothing in flight.
  const lapsed = await db
    .select()
    .from(s.donations)
    .where(
      and(
        eq(s.donations.mode, mode),
        inArray(s.donations.state, ["MATCHING", "PARTIALLY_ALLOCATED", "ELIGIBLE", "DELIVERED", "COMPLETED"]),
        lt(s.donations.pickupUntil, now()),
      ),
    );
  for (const d of lapsed) {
    if (d.state === "COMPLETED") continue;
    await db.transaction(async (tx) => {
      const locked = await lockDonation(tx, mode, d.id);
      const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
      if (
        allocs.some(
          (a) =>
            ACTIVE_ALLOCATION_STATES.includes(a.state) && !["DELIVERED"].includes(a.state) && a.state !== "COMPLETED",
        )
      )
        return;
      const delivered = allocs.some((a) => ["COMPLETED", "DELIVERED"].includes(a.state));
      if (locked.mealsAvailable > 0)
        await tx
          .update(s.donations)
          .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${locked.mealsAvailable}`, mealsAvailable: 0 })
          .where(eq(s.donations.id, d.id));
      const to = delivered ? "COMPLETED" : "EXPIRED";
      if (canTransition("donation", locked.state, to)) {
        await tx.update(s.donations).set({ state: to, updatedAt: now() }).where(eq(s.donations.id, d.id));
        await recordTransition(tx, ctx, {
          entityType: "donation",
          entityId: d.id,
          from: locked.state,
          to,
          reason: delivered
            ? `Pickup window closed; ${locked.mealsAvailable} unallocated meals recorded as written off`
            : "Pickup window closed before any allocation completed",
        });
        summary.closed++;
      }
    });
  }
  return summary;
}
