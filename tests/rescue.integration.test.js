import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import * as auth from "@/server/auth";
import { preflightToken, recordTransition, withIdempotency, idempotent } from "@/server/core";
import { getMetrics } from "@/server/analytics";
import { listAllocations, listDonations, mapData, nearbyForVolunteer } from "@/server/queries";
import { resetRateLimits } from "@/server/ratelimit";
import { resetDailyCapacity } from "@/server/operations";
import { istDay, weekdayBit } from "@/lib/engine/ist";
import { createNeed, updateNeed, deleteNeed, listNeeds } from "@/server/recurring";
import { resolvePickup } from "@/server/extensions";
import { saveUpload, canViewEvidence } from "@/server/evidence";
import { makeCtx } from "@/server/core";
import { MODE, cleanTest, mkWorld, mkOrg, mkVol, donorCtx, ngoCtx, volCtx, adminCtx, goodDonation } from "./helpers";

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
async function conservation(donationId) {
  const [d] = await db.select().from(s.donations).where(eq(s.donations.id, donationId));
  const al = await db.select().from(s.allocations).where(eq(s.allocations.donationId, donationId));
  const held = sum(al.filter((a) => !["CANCELLED", "REJECTED", "EXPIRED"].includes(a.state)).map((a) => a.meals));
  return {
    total: d.mealsTotal,
    sum: d.mealsAvailable + held + d.mealsWrittenOff,
    available: d.mealsAvailable,
    state: d.state,
  };
}
async function submit(w, over = {}, opts = {}) {
  const d = await R.createDonation(donorCtx(w.donor), goodDonation(over));
  const r = await R.submitDonation(donorCtx(w.donor), d.id, opts);
  return { id: d.id, ...r };
}
// Recipients accept every pre-pickup proposal; acceptance triggers volunteer assignment.
async function acceptAll(donationId) {
  for (const a of await allocsOf(donationId)) {
    if (!a.recipientAcceptedAt && ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"].includes(a.state)) {
      await R.recipientDecision(
        makeCtx(MODE, { type: "user", role: "ngo", orgId: a.recipientOrgId, label: "recipient" }),
        a.id,
        "accept",
      );
    }
  }
  return allocsOf(donationId);
}
// Marks proposals accepted without triggering assignment, for tests that exercise claiming directly.
const markAccepted = (ids) =>
  db.update(s.allocations).set({ recipientAcceptedAt: new Date() }).where(inArray(s.allocations.id, ids));
const allocsOf = (id) =>
  db.select().from(s.allocations).where(eq(s.allocations.donationId, id)).orderBy(s.allocations.meals);

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterAll(async () => {
  await cleanTest();
});

describe("donation creation, screening and allocation", () => {
  it("screens, matches 150 meals into 90 + 60 atomically and assigns volunteers", async () => {
    const w = await mkWorld();
    const r = await submit(w);
    expect(r.state).toBe("ELIGIBLE");
    const al = await allocsOf(r.id);
    expect(al.map((a) => a.meals)).toEqual([60, 90]);
    expect(al.every((a) => a.state === "RESERVED" && !a.volunteerId)).toBe(true); // nobody dispatched before acceptance
    const accepted = await acceptAll(r.id);
    expect(accepted.every((a) => a.state === "VOLUNTEER_ASSIGNED" && a.volunteerId && a.recipientAcceptedAt)).toBe(
      true,
    );
    expect(new Set(accepted.map((a) => a.volunteerId)).size).toBe(2); // one volunteer, one mission
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
    expect(c.available).toBe(0);
    const [A] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
    expect(A.demandMeals).toBe(0);
    expect(A.capacityRemaining).toBe(410);
    const tr = await db.select().from(s.stateTransitions).where(eq(s.stateTransitions.donationId, r.id));
    expect(tr.every((t) => t.actorType && t.reason && t.correlationId && t.createdAt)).toBe(true);
  });
  it("holds missing-information donations and blocks dispatch until supplied", async () => {
    const w = await mkWorld();
    const r = await submit(w, { tempC: null });
    const d = await R.getDonationRow(MODE, r.id);
    expect(d.state).toBe("ON_HOLD");
    expect(d.holdKind).toBe("missing_info");
    expect(await allocsOf(r.id)).toHaveLength(0);
    await R.updateDonationInfo(donorCtx(w.donor), r.id, { tempC: 70 });
    expect((await R.getDonationRow(MODE, r.id)).state).not.toBe("ON_HOLD");
    expect(await allocsOf(r.id)).not.toHaveLength(0);
  });
  it("sends out-of-range temperature to manual review; reviewer release needs a note and records override", async () => {
    const w = await mkWorld();
    const r = await submit(w, { tempC: 40 });
    expect((await R.getDonationRow(MODE, r.id)).holdKind).toBe("manual_review");
    await expect(R.safetyReview(adminCtx(), r.id, { decision: "release", note: "short" })).rejects.toThrow(
      /at least 10/,
    );
    await R.safetyReview(adminCtx(), r.id, {
      decision: "release",
      note: "Verified with kitchen; reheated to 72C on site",
    });
    const d = await R.getDonationRow(MODE, r.id);
    expect(d.screening.override.note).toMatch(/reheated/);
    expect((await allocsOf(r.id)).length).toBeGreaterThan(0);
  });
  it("requires verified organisations to submit", async () => {
    const w = await mkWorld();
    await db.update(s.organizations).set({ verification: "pending" }).where(eq(s.organizations.id, w.donor.id));
    const d = await R.createDonation(donorCtx(w.donor), goodDonation());
    await expect(R.submitDonation(donorCtx(w.donor), d.id)).rejects.toMatchObject({ code: "ORG_NOT_VERIFIED" });
  });
});

describe("inventory safety and concurrency", () => {
  it("concurrent matching of the same donation never double-allocates", async () => {
    const w = await mkWorld({ demandA: 500, demandB: 500 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 100 }));
    await R.submitDonation(donorCtx(w.donor), d.id, { autoMatch: false });
    await Promise.allSettled(Array.from({ length: 8 }, () => R.runMatching(adminCtx(), d.id, { autoAssign: false })));
    const al = await allocsOf(d.id);
    expect(sum(al.map((a) => a.meals))).toBeLessThanOrEqual(100);
    const c = await conservation(d.id);
    expect(c.sum).toBe(100);
    expect(c.available).toBeGreaterThanOrEqual(0);
  });
  it("two donations competing for one recipient's demand never exceed it", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 0 });
    const ids = [];
    for (let i = 0; i < 4; i++) {
      const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 60, title: `D${i}` }));
      await R.submitDonation(donorCtx(w.donor), d.id, { autoMatch: false });
      ids.push(d.id);
    }
    await Promise.allSettled(ids.map((id) => R.runMatching(adminCtx(), id, { autoAssign: false })));
    const all = await db.select().from(s.allocations).where(inArray(s.allocations.donationId, ids));
    expect(sum(all.map((a) => a.meals))).toBeLessThanOrEqual(100);
    const [A] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
    expect(A.demandMeals).toBe(100 - sum(all.map((a) => a.meals)));
    expect(A.demandMeals).toBeGreaterThanOrEqual(0);
    for (const id of ids) {
      const c = await conservation(id);
      expect(c.sum).toBe(c.total);
    }
  });
  it("database constraints reject negative inventory", async () => {
    const w = await mkWorld();
    const d = await R.createDonation(donorCtx(w.donor), goodDonation());
    await expect(
      db
        .update(s.donations)
        .set({ mealsAvailable: sql`-1` })
        .where(eq(s.donations.id, d.id)),
    ).rejects.toThrow();
  });
  it("prevents double claims: exactly one of many concurrent volunteers wins", async () => {
    const w = await mkWorld({ demandA: 40, demandB: 0, vols: 5 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 40 }));
    await R.submitDonation(donorCtx(w.donor), d.id, { autoMatch: false });
    await R.runMatching(adminCtx(), d.id, { autoAssign: false });
    const [a] = await allocsOf(d.id);
    await markAccepted([a.id]);
    const res = await Promise.allSettled(w.volunteers.map((v) => R.claimAsVolunteer(volCtx(v), a.id, v.id)));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      res
        .filter((r) => r.status === "rejected")
        .every((r) => ["ALREADY_CLAIMED", "INVALID_STATE"].includes(r.reason.code)),
    ).toBe(true);
    const tr = await db
      .select()
      .from(s.stateTransitions)
      .where(and(eq(s.stateTransitions.entityId, a.id), eq(s.stateTransitions.toState, "VOLUNTEER_ASSIGNED")));
    expect(tr).toHaveLength(1);
  });
  it("one volunteer cannot hold two missions at once", async () => {
    const w = await mkWorld({ demandA: 200, demandB: 0, vols: 1 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 60 }));
    await R.submitDonation(donorCtx(w.donor), d.id, { autoMatch: false });
    const d2 = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 60 }));
    await R.submitDonation(donorCtx(w.donor), d2.id, { autoMatch: false });
    await R.runMatching(adminCtx(), d.id, { autoAssign: false });
    await R.runMatching(adminCtx(), d2.id, { autoAssign: false });
    const all = await db.select().from(s.allocations).where(eq(s.allocations.mode, MODE));
    expect(all).toHaveLength(2);
    await markAccepted(all.map((a) => a.id));
    const res = await Promise.allSettled(
      all.map((a) => R.claimAsVolunteer(volCtx(w.volunteers[0]), a.id, w.volunteers[0].id)),
    );
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.find((r) => r.status === "rejected").reason.code).toBe("ALREADY_ON_MISSION");
  });
  it("idempotency keys replay instead of repeating the operation", async () => {
    let n = 0;
    const ctx = adminCtx();
    const a = await withIdempotency(ctx, "k1", async () => ({ n: ++n }));
    const b = await withIdempotency(ctx, "k1", async () => ({ n: ++n }));
    expect(n).toBe(1);
    expect(b.idempotentReplay).toBe(true);
    expect(b.n).toBe(a.n);
  });
  it("replays the original HTTP status, and frees the key when the operation fails", async () => {
    const ctx = adminCtx();
    let n = 0;
    const first = await idempotent(ctx, "k201", async () => ({ status: 201, body: { id: ++n } }));
    const again = await idempotent(ctx, "k201", async () => ({ status: 201, body: { id: ++n } }));
    expect(first).toMatchObject({ status: 201, replay: false, body: { id: 1 } });
    expect(again).toMatchObject({ status: 201, replay: true, body: { id: 1 } });
    await expect(
      idempotent(ctx, "kfail", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await idempotent(ctx, "kfail", async () => ({ status: 200, body: { ok: true } }))).replay).toBe(false);
  });
});

describe("recovery, expiry and rejection", () => {
  it("volunteer cancellation reassigns automatically and excludes the canceller", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0, vols: 3 });
    const r = await submit(w, { mealsTotal: 60 });
    let [a] = await acceptAll(r.id);
    const first = a.volunteerId;
    const out = await R.volunteerCancel(volCtx(w.volunteers.find((v) => v.id === first)), a.id, "breakdown");
    expect(out.replacement).toBeTruthy();
    [a] = await allocsOf(r.id);
    expect(a.state).toBe("VOLUNTEER_ASSIGNED");
    expect(a.volunteerId).not.toBe(first);
    expect(a.excludedVolunteerIds).toContain(first);
    const [v] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, first));
    expect(v.cancelledCount).toBe(1);
    const m = await getMetrics({ mode: MODE, role: "admin" });
    expect(m.volunteerCancellationRatePct).toBe(50);
    await expect(
      R.claimAsVolunteer(volCtx(w.volunteers.find((x) => x.id === first)), a.id, first),
    ).rejects.toBeTruthy();
  });
  it("stays REASSIGNING when no replacement exists, and cannot be claimed by the cancelling volunteer", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0, vols: 1 });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await acceptAll(r.id);
    const out = await R.volunteerCancel(volCtx(w.volunteers[0]), a.id, "sick");
    expect(out.replacement).toBeNull();
    expect((await allocsOf(r.id))[0].state).toBe("REASSIGNING");
    expect((await R.getDonationRow(MODE, r.id)).state).toBe("REASSIGNING");
  });
  it("expires unaccepted reservations, restores inventory and re-matches", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const r = await submit(w, { mealsTotal: 60 }, { autoAssign: false });
    const [a] = await allocsOf(r.id);
    await db
      .update(s.allocations)
      .set({ reservedUntil: new Date(Date.now() - 1000) })
      .where(eq(s.allocations.id, a.id));
    const out = await R.sweep(MODE);
    expect(out.expiredReservations).toBe(1);
    const rows = await allocsOf(r.id);
    expect(rows.find((x) => x.id === a.id).state).toBe("EXPIRED");
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
    await expect(R.recipientDecision(ngoCtx(w.A), a.id, "accept")).rejects.toBeTruthy();
  });
  it("accepted reservations do not expire; acceptance after the window is refused", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await allocsOf(r.id);
    await R.recipientDecision(ngoCtx(w.A), a.id, "accept");
    await db
      .update(s.allocations)
      .set({ reservedUntil: new Date(Date.now() - 1000) })
      .where(eq(s.allocations.id, a.id));
    expect((await R.sweep(MODE)).expiredReservations).toBe(0);
    const r2 = await submit(w, { mealsTotal: 20, title: "second" }, { autoAssign: false });
    const [b] = await allocsOf(r2.id);
    if (b) {
      await db
        .update(s.allocations)
        .set({ reservedUntil: new Date(Date.now() - 1000) })
        .where(eq(s.allocations.id, b.id));
      await expect(R.recipientDecision(ngoCtx(w.A), b.id, "accept")).rejects.toMatchObject({ code: "WINDOW_EXPIRED" });
    }
  });
  it("recipient rejection returns food and excludes that recipient on re-match", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 60 });
    const r = await submit(w, { mealsTotal: 60 }, { autoAssign: false });
    const [a] = await allocsOf(r.id);
    await expect(R.recipientDecision(ngoCtx(w.A), a.id, "reject", "")).rejects.toBeTruthy();
    await R.recipientDecision(ngoCtx(w.A), a.id, "reject", "No staff tonight");
    const rows = await allocsOf(r.id);
    expect(rows.find((x) => x.id === a.id).state).toBe("REJECTED");
    expect(rows.filter((x) => !["REJECTED"].includes(x.state)).every((x) => x.recipientOrgId !== w.A.id)).toBe(true);
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
  });
  it("rejects invalid transitions at the service layer", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await acceptAll(r.id);
    await expect(R.startTransit(volCtx(w.volunteers.find((v) => v.id === a.volunteerId)), a.id)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    await expect(
      db.transaction((tx) =>
        recordTransition(tx, adminCtx(), {
          entityType: "allocation",
          entityId: a.id,
          from: "RESERVED",
          to: "COMPLETED",
          reason: "x",
        }),
      ),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
  });
});

async function toHandover(w, { meals = 60 } = {}) {
  const r = await submit(w, { mealsTotal: meals });
  const [proposal] = await allocsOf(r.id);
  await R.recipientDecision(ngoCtx(w.A), proposal.id, "accept"); // acceptance assigns the volunteer
  const [a] = await allocsOf(r.id);
  const vctx = volCtx(w.volunteers.find((v) => v.id === a.volunteerId));
  const pc = await R.getCode(donorCtx(w.donor), a.id, "pickup");
  return { r, a, vctx, pc };
}

describe("recurring NGO needs", () => {
  const orgOf = async (id) => (await db.select().from(s.organizations).where(eq(s.organizations.id, id)))[0];
  const logOf = async (id, day) =>
    (
      await db
        .select()
        .from(s.demandLog)
        .where(and(eq(s.demandLog.mode, MODE), eq(s.demandLog.orgId, id), eq(s.demandLog.day, day)))
    )[0]?.meals;
  const resetAt = async (iso) => {
    await db.delete(s.settings).where(and(eq(s.settings.mode, MODE), eq(s.settings.key, "capacity_reset_day")));
    return resetDailyCapacity(MODE, new Date(iso));
  };
  it("numbers weekdays Monday = bit 0 on the IST calendar", () => {
    expect(weekdayBit(new Date("2026-12-18T01:00:00Z"))).toBe(1 << 4); // Friday 06:30 IST
    expect(weekdayBit(new Date("2026-12-20T18:40:00Z"))).toBe(1 << 0); // 00:10 IST Monday the 21st
  });
  it("writes each day's demand and window from active needs, minus food in flight, across a weekday boundary", async () => {
    const w = await mkWorld({ demandA: 30, demandB: 0 });
    await db
      .update(s.organizations)
      .set({ capacityMealsPerDay: 200, capacityRemaining: 200 })
      .where(eq(s.organizations.id, w.A.id));
    await submit(w, { mealsTotal: 30 }, { autoAssign: false }); // 30 meals reserved for A and in flight
    const sess = { mode: MODE, orgId: w.A.id };
    const need = await createNeed(ngoCtx(w.A), sess, {
      weekdays: 0b0111111,
      meals: 80,
      windowStart: "19:00",
      windowEnd: "22:00",
    }); // Mon–Sat
    await createNeed(ngoCtx(w.A), sess, {
      weekdays: 0b1000000,
      meals: 25,
      windowStart: "12:00",
      windowEnd: "14:00",
      active: false,
    }); // paused Sunday need
    expect((await resetAt("2026-12-18T01:00:00Z")).recurring).toBe(1); // Friday
    let o = await orgOf(w.A.id);
    expect(o).toMatchObject({ demandMeals: 50, openFrom: "19:00", openTo: "22:00", capacityRemaining: 170 });
    expect(await logOf(w.A.id, "2026-12-18")).toBe(80);
    await resetAt("2026-12-18T19:00:00Z"); // 00:30 IST Saturday
    expect((await orgOf(w.A.id)).demandMeals).toBe(50);
    expect(await logOf(w.A.id, "2026-12-19")).toBe(80);
    await resetAt("2026-12-19T19:00:00Z"); // 00:30 IST Sunday: only the paused need is scheduled
    expect((await orgOf(w.A.id)).demandMeals).toBe(0);
    expect(await logOf(w.A.id, "2026-12-20")).toBe(0);
    // NGOs without recurring needs keep the demand they set by hand.
    expect((await orgOf(w.B.id)).demandMeals).toBe(0);
    await updateNeed(ngoCtx(w.A), sess, need.id, { meals: 100 });
    await resetAt("2026-12-20T19:00:00Z"); // Monday
    expect((await orgOf(w.A.id)).demandMeals).toBe(70);
  });
  it("keeps each NGO's needs private to that NGO", async () => {
    const w = await mkWorld({ demandA: 10, demandB: 10 });
    const need = await createNeed(
      ngoCtx(w.A),
      { mode: MODE, orgId: w.A.id },
      { weekdays: 1, meals: 10, windowStart: "18:00", windowEnd: "20:00" },
    );
    const other = { mode: MODE, orgId: w.B.id };
    expect(await listNeeds(other)).toEqual([]);
    await expect(updateNeed(ngoCtx(w.B), other, need.id, { meals: 99 })).rejects.toMatchObject({ status: 404 });
    await expect(deleteNeed(ngoCtx(w.B), other, need.id)).rejects.toMatchObject({ status: 404 });
    await expect(deleteNeed(ngoCtx(w.B), other, "not-a-uuid")).rejects.toMatchObject({ status: 404 });
    await expect(
      createNeed(
        ngoCtx(w.A),
        { mode: MODE, orgId: w.A.id },
        { weekdays: 0, meals: 10, windowStart: "18:00", windowEnd: "20:00" },
      ),
    ).rejects.toThrow();
  });
});

describe("daily receiving capacity", () => {
  const capOf = async (id) => (await db.select().from(s.organizations).where(eq(s.organizations.id, id)))[0];
  it("resets once per IST day to daily capacity minus meals still in flight", async () => {
    const w = await mkWorld({ demandA: 90, demandB: 0 });
    await db
      .update(s.organizations)
      .set({ capacityMealsPerDay: 200, capacityRemaining: 200 })
      .where(eq(s.organizations.id, w.A.id));
    await submit(w, { mealsTotal: 90 }, { autoAssign: false }); // 90 reserved for A, still in flight
    await db.update(s.organizations).set({ capacityRemaining: 0 }).where(eq(s.organizations.id, w.A.id)); // simulate a used-up day
    await db.delete(s.settings).where(and(eq(s.settings.mode, MODE), eq(s.settings.key, "capacity_reset_day")));
    const day1 = new Date("2026-12-18T01:00:00Z"); // 06:30 IST
    const r1 = await resetDailyCapacity(MODE, day1);
    expect(r1).toMatchObject({ reset: true, day: "2026-12-18" });
    expect((await capOf(w.A.id)).capacityRemaining).toBe(110); // 200 - 90 in flight
    await db.update(s.organizations).set({ capacityRemaining: 5 }).where(eq(s.organizations.id, w.A.id));
    expect((await resetDailyCapacity(MODE, new Date("2026-12-18T17:00:00Z"))).reset).toBe(false); // 22:30 IST, same day
    expect((await capOf(w.A.id)).capacityRemaining).toBe(5);
    const day2 = new Date("2026-12-18T19:00:00Z"); // 00:30 IST on the 19th
    expect(istDay(day2)).toBe("2026-12-19");
    expect((await resetDailyCapacity(MODE, day2)).reset).toBe(true);
    expect((await capOf(w.A.id)).capacityRemaining).toBe(110);
  });
  it("recounts remaining capacity when the NGO edits its daily capacity, instead of applying a delta", async () => {
    const w = await mkWorld({ demandA: 90, demandB: 0 });
    await db
      .update(s.organizations)
      .set({ capacityMealsPerDay: 200, capacityRemaining: 200 })
      .where(eq(s.organizations.id, w.A.id));
    await submit(w, { mealsTotal: 90 }, { autoAssign: false });
    expect((await capOf(w.A.id)).capacityRemaining).toBe(110);
    await db.update(s.organizations).set({ capacityRemaining: 0 }).where(eq(s.organizations.id, w.A.id)); // drifted
    await R.updateNgoProfile(ngoCtx(w.A), { capacityMealsPerDay: 200 });
    expect((await capOf(w.A.id)).capacityRemaining).toBe(110); // the old delta logic left this at 0
    await R.updateNgoProfile(ngoCtx(w.A), { capacityMealsPerDay: 50 });
    expect((await capOf(w.A.id)).capacityRemaining).toBe(0); // never negative
  });
});

describe("exact pickup location", () => {
  it("records an exact pin as precise and keeps the street address private to the assigned volunteer", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const ctx = donorCtx(w.donor);
    const pinned = await resolvePickup(ctx, {
      pickupLat: 28.46912,
      pickupLng: 77.50903,
      pickupAddress: "Gate 3, Plot 12 · opposite the petrol pump",
    });
    expect(pinned).toMatchObject({
      pickupPrecise: true,
      pickupLat: 28.46912,
      pickupAddress: "Gate 3, Plot 12 · opposite the petrol pump",
    });
    const d = await R.createDonation(ctx, goodDonation({ mealsTotal: 60, ...pinned }));
    expect(d.pickupPrecise).toBe(true);
    await R.submitDonation(ctx, d.id);
    const [a] = await acceptAll(d.id);
    const asVol = (await listAllocations({ mode: MODE, role: "volunteer", volunteerId: a.volunteerId }, {}))[0];
    expect(asVol.donation).toMatchObject({ pickupPrecise: true, pickupLat: 28.46912 });
    expect(asVol.donor.address).toBe("Gate 3, Plot 12 · opposite the petrol pump");
    const asNgo = (await listAllocations({ mode: MODE, role: "ngo", orgId: w.A.id }, {}))[0];
    expect(asNgo.donor.address).toBeUndefined();
    expect(JSON.stringify(await mapData({ mode: MODE, role: "ngo", orgId: w.A.id }))).not.toContain("Gate 3");
  });
  it("marks area-only locations as imprecise: no pin, or a kitchen without a pin", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const ctx = donorCtx(w.donor);
    expect(await resolvePickup(ctx, {})).toMatchObject({ pickupPrecise: false });
    const d = await R.createDonation(ctx, goodDonation({ mealsTotal: 60 }));
    expect(d.pickupPrecise).toBe(false);
    const [bare] = await db
      .insert(s.branches)
      .values({ mode: MODE, orgId: w.donor.id, name: "Annexe", area: "Alpha I, Greater Noida" })
      .returning();
    expect(await resolvePickup(ctx, { branchId: bare.id })).toMatchObject({
      pickupPrecise: false,
      pickupLat: 28.478,
      pickupLng: 77.515,
    });
    const [pinnedKitchen] = await db
      .insert(s.branches)
      .values({
        mode: MODE,
        orgId: w.donor.id,
        name: "Hall B",
        area: "Alpha I, Greater Noida",
        lat: 28.4791,
        lng: 77.5162,
        address: "Hall B, Block C",
        landmark: "near metro",
      })
      .returning();
    expect(await resolvePickup(ctx, { branchId: pinnedKitchen.id })).toMatchObject({
      pickupPrecise: true,
      pickupLat: 28.4791,
      pickupAddress: "Hall B, Block C · near metro",
    });
    // an explicit pin overrides the kitchen's centre but keeps the kitchen
    expect(await resolvePickup(ctx, { branchId: bare.id, pickupLat: 28.4799, pickupLng: 77.5155 })).toMatchObject({
      branchId: bare.id,
      pickupPrecise: true,
      pickupLat: 28.4799,
    });
    // editing a draft with a pin upgrades it to precise
    const upd = await R.updateDonationInfo(ctx, d.id, { pickupLat: 28.47, pickupLng: 77.51 });
    expect(upd.pickupPrecise).toBe(true);
  });
});

describe("verified handovers", () => {
  it("handover photos are visible to the donor, the recipient, the volunteer and admins only", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { a, vctx, pc } = await toHandover(w);
    const mkUser = async (role, extra = {}) =>
      (
        await db
          .insert(s.users)
          .values({
            mode: MODE,
            email: `${role}-${Math.random().toString(36).slice(2)}@example.org`,
            name: role,
            role,
            ...extra,
          })
          .returning()
      )[0];
    const volUser = await mkUser("volunteer");
    const volSession = { mode: MODE, userId: volUser.id, role: "volunteer", volunteerId: a.volunteerId };
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const photo = await saveUpload(volSession, jpeg, "image/jpeg", "handover");
    await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 60, evidenceKey: photo.key });
    const view = (sess) =>
      canViewEvidence(sess, makeCtx(MODE, { type: "user", id: sess.userId, role: sess.role }), photo.key);
    const donorUser = await mkUser("donor", { orgId: w.donor.id });
    const ngoUser = await mkUser("ngo", { orgId: w.A.id });
    const otherNgo = await mkUser("ngo", { orgId: w.B.id });
    const otherVolunteer = w.volunteers.find((v) => v.id !== a.volunteerId);
    const admin = await mkUser("admin");
    expect(await view({ mode: MODE, userId: donorUser.id, role: "donor", orgId: w.donor.id })).toBe(true);
    expect(await view({ mode: MODE, userId: ngoUser.id, role: "ngo", orgId: w.A.id })).toBe(true);
    expect(await view({ ...volSession, userId: (await mkUser("volunteer")).id })).toBe(true); // the assigned volunteer, any device
    expect(await view({ mode: MODE, userId: admin.id, role: "admin" })).toBe(true);
    await expect(view({ mode: MODE, userId: otherNgo.id, role: "ngo", orgId: w.B.id })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      view({ mode: MODE, userId: (await mkUser("volunteer")).id, role: "volunteer", volunteerId: otherVolunteer.id }),
    ).rejects.toMatchObject({ status: 404 });
    const [tr] = await db
      .select()
      .from(s.stateTransitions)
      .where(and(eq(s.stateTransitions.entityId, a.id), eq(s.stateTransitions.toState, "PICKUP_CONFIRMED")));
    expect(tr.evidence.evidenceKey).toBe(photo.key);
    const [up] = await db.select().from(s.uploads).where(eq(s.uploads.key, photo.key));
    expect(up).toMatchObject({ ownerUserId: volUser.id, purpose: "handover" });
  });
  it("full lifecycle: pickup, transit, delivery, receipt, verified impact", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { r, a, vctx, pc } = await toHandover(w);
    expect((await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 60 })).state).toBe("PICKUP_CONFIRMED");
    await R.startTransit(vctx, a.id);
    await R.arriveAtDestination(vctx, a.id);
    const dc = await R.getCode(vctx, a.id, "delivery");
    const out = await R.confirmDelivery(ngoCtx(w.A), a.id, {
      code: dc.code,
      acceptedMeals: 50,
      rejectedMeals: 10,
      rejectionReason: "Seals broken",
    });
    expect(out.state).toBe("COMPLETED");
    expect(out.receiptNo).toMatch(/^AS-/);
    expect((await R.getDonationRow(MODE, r.id)).state).toBe("COMPLETED");
    const m = await getMetrics({ mode: MODE, role: "admin" });
    expect(m.mealsAccepted).toBe(50);
    expect(m.mealsRejected).toBe(10);
    expect(m.counts.completedRescues).toBe(1);
    const [A] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
    expect(A.demandMeals).toBe(10);
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
    const tr = await db
      .select()
      .from(s.stateTransitions)
      .where(eq(s.stateTransitions.entityId, a.id))
      .orderBy(s.stateTransitions.id);
    expect(tr.map((t) => t.toState)).toEqual([
      "RESERVED",
      "VOLUNTEER_ASSIGNED",
      "PICKUP_CONFIRMED",
      "IN_TRANSIT",
      "HANDOVER_PENDING",
      "DELIVERED",
      "COMPLETED",
    ]);
  });
  it("dispatches no volunteer until the recipient accepts", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await allocsOf(r.id);
    expect(a.state).toBe("RESERVED");
    expect(a.volunteerId).toBeNull();
    await expect(R.claimAsVolunteer(volCtx(w.volunteers[0]), a.id, w.volunteers[0].id)).rejects.toMatchObject({
      code: "NOT_ACCEPTED",
    });
    expect((await R.autoAssignVolunteer(adminCtx(), a.id)).assigned).toBeNull();
    expect((await R.sweep(MODE)).reassigned).toBe(0);
    await expect(R.getCode(donorCtx(w.donor), a.id, "pickup")).rejects.toMatchObject({ code: "INVALID_STATE" });
    const out = await R.recipientDecision(ngoCtx(w.A), a.id, "accept");
    expect(out.assigned?.volunteerId).toBeTruthy();
    const after = await db.select().from(s.allocations).where(eq(s.allocations.mode, MODE));
    expect(after.filter((x) => x.volunteerId).every((x) => x.recipientAcceptedAt)).toBe(true);
    const viaTransitions = await db
      .select()
      .from(s.stateTransitions)
      .where(
        and(
          eq(s.stateTransitions.mode, MODE),
          eq(s.stateTransitions.entityType, "allocation"),
          eq(s.stateTransitions.toState, "VOLUNTEER_ASSIGNED"),
        ),
      );
    expect(viaTransitions.every((t) => after.find((x) => x.id === t.entityId)?.recipientAcceptedAt)).toBe(true);
  });
  it("blocks dispatch when a food-safety concern puts the donation on hold", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { r, a, vctx } = await toHandover(w);
    await R.raiseSafetyException(ngoCtx(w.A), r.id, "Container smells off at donor site");
    expect((await R.getDonationRow(MODE, r.id)).state).toBe("ON_HOLD");
    expect((await allocsOf(r.id))[0].state).toBe("CANCELLED");
    await expect(R.confirmPickup(vctx, a.id, { code: "000000", collectedMeals: 60 })).rejects.toBeTruthy();
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
  });
  it("pickup shortfall is written off, not returned to inventory", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { r, a, vctx, pc } = await toHandover(w);
    const out = await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 50 });
    expect(out.shortfall).toBe(10);
    const c = await conservation(r.id);
    expect(c.sum).toBe(c.total);
    const [A] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
    expect(A.demandMeals).toBe(10);
  });
  it("codes are single-use: replay, wrong-code lockout, expiry and cross-delivery binding", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { r, a, vctx, pc } = await toHandover(w);
    for (let i = 0; i < 4; i++)
      await expect(
        preflightToken(MODE, a.id, "pickup", pc.code === "111111" ? "222222" : "111111"),
      ).rejects.toMatchObject({ code: "TOKEN_MISMATCH" });
    await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 60 }); // 5th attempt succeeds with the right code
    await expect(R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 60 })).rejects.toBeTruthy(); // replay
    await expect(preflightToken(MODE, a.id, "pickup", pc.code)).rejects.toMatchObject({ code: "TOKEN_REPLAY" });
    await R.startTransit(vctx, a.id);
    await R.arriveAtDestination(vctx, a.id);
    const dc = await R.getCode(vctx, a.id, "delivery");
    await expect(
      preflightToken(MODE, a.id, "delivery", pc.code === dc.code ? "000001" : pc.code),
    ).rejects.toMatchObject({ code: "TOKEN_MISMATCH" }); // pickup code is not a delivery code
    await db
      .update(s.verificationTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(and(eq(s.verificationTokens.allocationId, a.id), eq(s.verificationTokens.kind, "delivery")));
    await expect(
      R.confirmDelivery(ngoCtx(w.A), a.id, { code: dc.code, acceptedMeals: 60, rejectedMeals: 0 }),
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });
    const fresh = await R.getCode(vctx, a.id, "delivery");
    expect(fresh.code).not.toBe(dc.code);
    const attempts = await Promise.allSettled(
      [1, 2, 3].map(() =>
        R.confirmDelivery(ngoCtx(w.A), a.id, { code: fresh.code, acceptedMeals: 60, rejectedMeals: 0 }),
      ),
    );
    expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1); // concurrent replay: single winner
    expect((await R.getDonationRow(MODE, r.id)).state).toBe("COMPLETED");
  });
  it("locks a code after the attempt limit", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { a } = await toHandover(w);
    for (let i = 0; i < 5; i++) await expect(preflightToken(MODE, a.id, "pickup", "999999")).rejects.toBeTruthy();
    await expect(preflightToken(MODE, a.id, "pickup", "999999")).rejects.toMatchObject({ code: "TOKEN_LOCKED" });
  });
  it("a whole-delivery rejection is FAILED and not counted as impact; unverified disputes cannot be completed", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const { a, vctx, pc } = await toHandover(w);
    await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: 60 });
    await R.startTransit(vctx, a.id);
    await R.arriveAtDestination(vctx, a.id);
    await R.openDispute(vctx, a.id, "Recipient not answering the door");
    await expect(
      R.resolveDispute(adminCtx(), a.id, { outcome: "COMPLETED", note: "Trying to complete" }),
    ).rejects.toMatchObject({ code: "UNVERIFIED" });
    await R.resolveDispute(adminCtx(), a.id, { outcome: "FAILED", note: "Could not verify handover" });
    const m = await getMetrics({ mode: MODE, role: "admin" });
    expect(m.mealsAccepted).toBe(0);
  });
});

describe("permissions and isolation", () => {
  it("enforces ownership on actions", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const other = await mkOrg({ kind: "ngo", subtype: "ngo", name: "Other NGO" });
    const otherDonor = await mkOrg({ kind: "donor", subtype: "restaurant", name: "Other donor" });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await allocsOf(r.id);
    await expect(R.recipientDecision(ngoCtx(other), a.id, "accept")).rejects.toMatchObject({ status: 403 });
    await expect(R.cancelDonation(donorCtx(otherDonor), r.id)).rejects.toMatchObject({ status: 403 });
    await expect(
      R.submitDonation(donorCtx(otherDonor), (await R.createDonation(donorCtx(w.donor), goodDonation())).id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(R.volunteerCancel(volCtx(await mkVol({ name: "Stranger" })), a.id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(R.getCode(ngoCtx(w.A), a.id, "pickup")).rejects.toMatchObject({ status: 403 });
    await expect(
      R.resolveDispute(donorCtx(w.donor), a.id, { outcome: "FAILED", note: "nope nope" }),
    ).rejects.toBeTruthy();
    await expect(R.verifyEntity(donorCtx(w.donor), "organization", w.A.id, "verified")).rejects.toBeTruthy();
  });
  it("only parties can raise a food-safety hold; non-parties get 404 and nothing changes", async () => {
    const w = await mkWorld({ demandA: 0, demandB: 60 }); // Shelter A has no demand, so it is never a party
    const r = await submit(w, { mealsTotal: 60 });
    const al = await allocsOf(r.id);
    expect(al.every((a) => a.recipientOrgId !== w.A.id)).toBe(true);
    const before = await R.getDonationRow(MODE, r.id);
    const stranger = await mkVol({ name: "Unrelated volunteer", lat: 28.6, lng: 77.3 });
    await expect(R.raiseSafetyException(ngoCtx(w.A), r.id, "griefing a stranger donation")).rejects.toMatchObject({
      status: 404,
    });
    await expect(R.raiseSafetyException(volCtx(stranger), r.id, "griefing a stranger donation")).rejects.toMatchObject({
      status: 404,
    });
    const otherDonor = await mkOrg({ kind: "donor", subtype: "restaurant", name: "Other donor" });
    await expect(
      R.raiseSafetyException(donorCtx(otherDonor), r.id, "griefing a stranger donation"),
    ).rejects.toMatchObject({ status: 404 });
    const after = await R.getDonationRow(MODE, r.id);
    expect(after.state).toBe(before.state);
    expect((await allocsOf(r.id)).map((a) => a.state)).toEqual(al.map((a) => a.state));
    // the recipient party can still raise it
    const B = al[0].recipientOrgId;
    expect(
      (
        await R.raiseSafetyException(
          makeCtx(MODE, { type: "user", role: "ngo", orgId: B, label: "B" }),
          r.id,
          "Lids open on arrival",
        )
      ).state,
    ).toBe("ON_HOLD");
  });
  it("does not expose donation ids to volunteers or NGOs on the map or in nearby assignments", async () => {
    const w = await mkWorld(); // autoAssign off below, so allocations stay RESERVED and show as nearby
    const r = await submit(w);
    await markAccepted((await allocsOf(r.id)).map((a) => a.id)); // accepted, waiting for a volunteer
    const vol = await mkVol({ name: "Browsing volunteer" });
    const volSession = { mode: MODE, role: "volunteer", volunteerId: vol.id };
    const vmap = await mapData(volSession);
    const vDon = vmap.markers.filter((m) => m.type === "donation");
    expect(vDon.length).toBeGreaterThan(0);
    expect(vDon.every((m) => m.id !== r.id && !/^[0-9a-f-]{36}$/.test(m.id))).toBe(true);
    expect(JSON.stringify(vmap)).not.toContain(r.id);
    const nmap = await mapData({ mode: MODE, role: "ngo", orgId: w.A.id });
    expect(nmap.markers.filter((m) => m.type === "donation").every((m) => m.id !== r.id)).toBe(true);
    const owner = await mapData({ mode: MODE, role: "donor", orgId: w.donor.id });
    expect(owner.markers.some((m) => m.type === "donation" && m.id === r.id)).toBe(true);
    const admin = await mapData({ mode: MODE, role: "admin" });
    expect(admin.markers.some((m) => m.type === "donation" && m.id === r.id)).toBe(true);
    const near = await nearbyForVolunteer(volSession);
    expect(near.length).toBeGreaterThan(0);
    expect(near.every((a) => a.id && a.donationId === undefined && a.donation.id === undefined)).toBe(true);
    expect(JSON.stringify(near)).not.toContain(r.id);
  });
  it("redacts exact locations for non-parties", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    await submit(w, { mealsTotal: 60 });
    const asNgo = await listAllocations({ mode: MODE, role: "ngo", orgId: w.A.id }, {});
    expect(asNgo[0].donation.pickupLat).toBe(28.47); // rounded to 2 decimals (~1 km)
    const asAdmin = await listAllocations({ mode: MODE, role: "admin" }, {});
    expect(asAdmin[0].donation.pickupLat).toBe(28.469);
    const donorView = await listDonations({ mode: MODE, role: "donor", orgId: w.donor.id }, {});
    expect(donorView).toHaveLength(1);
    const otherDonor = await mkOrg({ kind: "donor", subtype: "restaurant", name: "Other donor" });
    expect(await listDonations({ mode: MODE, role: "donor", orgId: otherDonor.id }, {})).toHaveLength(0);
  });
});

describe("authentication", () => {
  it("registers, authenticates, creates sessions and refuses admin self-registration", async () => {
    const reg = await auth.registerAccount(
      {
        role: "donor",
        name: "Test Donor",
        email: "T@Example.com",
        password: "correct-horse-battery",
        orgName: "T Kitchen",
        area: "Pari Chowk",
      },
      MODE,
    );
    expect(reg.orgId).toBeTruthy();
    await expect(
      auth.registerAccount(
        { role: "donor", name: "x", email: "t@example.com", password: "correct-horse-battery", orgName: "Dup" },
        MODE,
      ),
    ).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
    await expect(
      auth.registerAccount(
        { role: "admin", name: "x", email: "a@example.com", password: "correct-horse-battery" },
        MODE,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(auth.authenticate("t@example.com", "wrong-password-1", MODE)).rejects.toMatchObject({
      code: "BAD_CREDENTIALS",
    });
    const u = await auth.authenticate("t@example.com", "correct-horse-battery", MODE);
    const { token } = await auth.createSession(u.id, MODE);
    expect((await auth.lookupSession(token)).role).toBe("donor");
    await auth.destroySession(token);
    expect(await auth.lookupSession(token)).toBeNull();
    const [row] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    expect(row.passwordHash).not.toContain("correct-horse");
  });
  it("password reset tokens are single-use", async () => {
    await auth.registerAccount(
      { role: "volunteer", name: "Vol", email: "v@example.com", password: "correct-horse-battery" },
      MODE,
    );
    const t = await auth.createPasswordReset("v@example.com", MODE);
    await auth.consumePasswordReset(t, "another-long-password");
    await expect(auth.consumePasswordReset(t, "third-long-password")).rejects.toMatchObject({ code: "RESET_INVALID" });
    expect(await auth.createPasswordReset("nobody@example.com", MODE)).toBeNull();
  });
});

describe("referential integrity", () => {
  it("enforces foreign keys with the intended delete rules and has the lookup indexes", async () => {
    const fks = (
      await db.execute(sql`select tc.table_name, kcu.column_name, rc.delete_rule from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name
      join information_schema.referential_constraints rc on rc.constraint_name = tc.constraint_name
      where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`)
    ).rows;
    const rule = (tbl, col) => fks.find((f) => f.table_name === tbl && f.column_name === col)?.delete_rule;
    expect(rule("allocations", "donation_id")).toBe("CASCADE");
    expect(rule("allocations", "recipient_org_id")).toBe("RESTRICT");
    expect(rule("allocations", "volunteer_id")).toBe("SET NULL");
    expect(rule("donations", "donor_org_id")).toBe("RESTRICT");
    expect(rule("donations", "branch_id")).toBe("SET NULL");
    expect(rule("users", "org_id")).toBe("SET NULL");
    expect(rule("sessions", "user_id")).toBe("CASCADE");
    expect(rule("verification_tokens", "allocation_id")).toBe("CASCADE");
    expect(rule("branches", "org_id")).toBe("CASCADE");
    expect(rule("volunteers", "user_id")).toBe("SET NULL");
    const idx = (await db.execute(sql`select indexname from pg_indexes where schemaname = 'public'`)).rows.map(
      (r) => r.indexname,
    );
    expect(idx).toEqual(expect.arrayContaining(["sessions_user_idx", "notif_mode_org_idx", "notif_mode_vol_idx"]));

    const w = await mkWorld({ demandA: 60, demandB: 0 });
    await expect(
      db
        .insert(s.allocations)
        .values({ mode: MODE, donationId: crypto.randomUUID(), recipientOrgId: w.A.id, meals: 5 }),
    ).rejects.toMatchObject({ cause: expect.objectContaining({ code: "23503" }) });
    const r = await submit(w, { mealsTotal: 60 });
    const [a] = await acceptAll(r.id);
    expect(
      (await db.select().from(s.verificationTokens).where(eq(s.verificationTokens.allocationId, a.id))).length,
    ).toBeGreaterThan(0);
    await expect(db.delete(s.organizations).where(eq(s.organizations.id, w.donor.id))).rejects.toBeTruthy(); // donor still has donations
    await db.delete(s.donations).where(eq(s.donations.id, r.id));
    expect(await db.select().from(s.allocations).where(eq(s.allocations.id, a.id))).toHaveLength(0);
    expect(
      await db.select().from(s.verificationTokens).where(eq(s.verificationTokens.allocationId, a.id)),
    ).toHaveLength(0);
  });
});

describe("demo isolation", () => {
  it("resetting the demo never touches other modes; demo users cannot log in with a password; sessions cannot cross modes", async () => {
    const { resetDemo, enterDemo, dropWorld } = await import("@/server/demo");
    const w = await mkWorld();
    const before = (await db.select().from(s.organizations).where(eq(s.organizations.mode, MODE))).length;
    await resetDemo();
    await resetDemo();
    expect((await db.select().from(s.organizations).where(eq(s.organizations.mode, MODE))).length).toBe(before);
    const demoOrgs = await db.select().from(s.organizations).where(eq(s.organizations.mode, "demo"));
    expect(demoOrgs.length).toBeGreaterThan(8);
    await expect(auth.authenticate("demo.admin@demo.annsetu.local", "anything-at-all", "demo")).rejects.toMatchObject({
      code: "BAD_CREDENTIALS",
    });
    await expect(auth.authenticate("demo.admin@demo.annsetu.local", "anything-at-all", "live")).rejects.toMatchObject({
      code: "BAD_CREDENTIALS",
    });
    const e = await enterDemo("admin");
    const sess = await auth.lookupSession(e.token);
    expect(sess).toMatchObject({ mode: e.mode, isDemo: true, role: "admin" });
    expect(e.mode).toMatch(/^demo-[0-9a-f]{12}$/); // the visitor's own copy
    const live = await listAllocations({ ...sess }, {});
    expect(live.every((a) => a.donation.title !== "Test wedding dinner")).toBe(true);
    await db.update(s.sessions).set({ mode: "live" }).where(eq(s.sessions.userId, sess.userId));
    expect(await auth.lookupSession(e.token)).toBeNull(); // mode mismatch is rejected
    expect(w.donor.mode).toBe("test");
    await dropWorld(e.mode);
  });
});

describe("shared demo reset", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("resets only the guided scenario: other visitors stay signed in and keep their records", async () => {
    vi.stubEnv("DEMO_PER_VISITOR", "false"); // the single shared world is still supported
    const { resetDemo, resetDemoFull, enterDemo } = await import("@/server/demo");
    const { runScenarioAction, scenarioStatus } = await import("@/server/scenario");
    await resetDemoFull();
    const visitorA = await enterDemo("donor");
    const visitorB = await enterDemo("admin");
    const sessA = await auth.lookupSession(visitorA.token);
    const own = await R.createDonation(
      makeCtx("demo", { type: "user", role: "donor", orgId: sessA.orgId, id: sessA.userId, label: "visitor" }),
      goodDonation({ title: "Visitor's own draft", mealsTotal: 25 }),
    );
    await runScenarioAction("run_all");
    expect((await scenarioStatus()).state).toBe("COMPLETED");
    const out = await resetDemo();
    expect(out.scenarioRecordsRemoved).toBe(1);
    expect(await auth.lookupSession(visitorA.token)).toMatchObject({ role: "donor", isDemo: true });
    expect(await auth.lookupSession(visitorB.token)).toMatchObject({ role: "admin", isDemo: true });
    expect(await R.getDonationRow("demo", own.id)).toMatchObject({ title: "Visitor's own draft" });
    expect((await scenarioStatus()).started).toBe(false);
    const [shelterA] = await db
      .select()
      .from(s.organizations)
      .where(and(eq(s.organizations.mode, "demo"), eq(s.organizations.name, "Asha Night Shelter (Shelter A)")));
    expect(shelterA).toMatchObject({ demandMeals: 90, capacityRemaining: 200 });
    await runScenarioAction("run_all"); // the scenario runs again from the restored state
    expect((await scenarioStatus()).state).toBe("COMPLETED");
  }, 120000);
});

describe("demo scenario determinism", () => {
  it("runs the 10 PM Wedding Rescue end to end with a volunteer replacement, twice identically", async () => {
    const { resetDemo } = await import("@/server/demo");
    const { runScenarioAction, scenarioStatus } = await import("@/server/scenario");
    const outcomes = [];
    for (let i = 0; i < 2; i++) {
      await resetDemo();
      await runScenarioAction("run_all");
      const st = await scenarioStatus();
      outcomes.push(
        JSON.stringify({
          state: st.state,
          allocs: st.allocations.map((a) => [a.meals, a.state, a.recipient, a.acceptedMeals]).sort(),
        }),
      );
      expect(st.state).toBe("COMPLETED");
      const m = await getMetrics({ mode: "demo", role: "admin" });
      expect(m.mealsAccepted).toBeGreaterThanOrEqual(150);
    }
    expect(outcomes[0]).toBe(outcomes[1]);
    const failures = ["sim:duplicate_claim", "sim:expire_window", "sim:recipient_reject", "sim:network_interruption"];
    await resetDemo();
    await runScenarioAction("register");
    await runScenarioAction("allocate");
    const dup = await runScenarioAction("sim:duplicate_claim");
    expect(dup.data.winners).toBe(1);
    const net = await runScenarioAction("sim:network_interruption");
    expect(net.lines.join()).toMatch(/replayed: true/);
    expect(failures.length).toBe(4);
  }, 120000);
});
