// The SQL aggregation must give the same numbers as the old in-memory computation, per role.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { getMetrics, getMetricsLegacy } from "@/server/analytics";
import { MODE, cleanTest, mkWorld, donorCtx, ngoCtx, volCtx, goodDonation } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

async function lifecycle(w, { meals = 60, accepted = 55, stopAt = "done" } = {}) {
  const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: meals, weightKg: meals * 0.4 }));
  await R.submitDonation(donorCtx(w.donor), d.id);
  const allocs = await db.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
  if (stopAt === "reserved") return allocs;
  if (stopAt === "reject") {
    await R.recipientDecision(makeNgo(w, allocs[0]), allocs[0].id, "reject", "We are full");
    return allocs;
  }
  for (const p of allocs) {
    await R.recipientDecision(makeNgo(w, p), p.id, "accept");
    const [a] = await db.select().from(s.allocations).where(eq(s.allocations.id, p.id));
    if (!a.volunteerId || stopAt === "assigned") continue;
    const vctx = volCtx(w.volunteers.find((v) => v.id === a.volunteerId));
    const pc = await R.getCode(donorCtx(w.donor), a.id, "pickup");
    await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: a.meals });
    if (stopAt === "picked") continue;
    await R.startTransit(vctx, a.id);
    await R.arriveAtDestination(vctx, a.id);
    const dc = await R.getCode(vctx, a.id, "delivery");
    const ok = Math.min(accepted, a.meals);
    await R.confirmDelivery(makeNgo(w, a), a.id, {
      code: dc.code,
      acceptedMeals: ok,
      rejectedMeals: a.meals - ok,
      rejectionReason: a.meals > ok ? "Spilled" : undefined,
    });
  }
  return allocs;
}
const makeNgo = (w, a) => ngoCtx(a.recipientOrgId === w.A.id ? w.A : w.B);
const sessions = (w, vol) => [
  { mode: MODE, role: "admin" },
  { mode: MODE, role: "donor", orgId: w.donor.id },
  { mode: MODE, role: "ngo", orgId: w.A.id },
  { mode: MODE, role: "ngo", orgId: w.B.id },
  { mode: MODE, role: "volunteer", volunteerId: vol },
];

describe("SQL analytics", () => {
  it("matches the old computation for every role on a mixed fixture", async () => {
    const w = await mkWorld({ demandA: 200, demandB: 150 });
    await lifecycle(w, { meals: 90, accepted: 40 }); // splits across A and B, partly rejected
    await lifecycle(w, { meals: 30, stopAt: "picked" });
    await lifecycle(w, { meals: 20, stopAt: "assigned" });
    await lifecycle(w, { meals: 25, stopAt: "reserved" });
    await lifecycle(w, { meals: 15, stopAt: "reject" });
    await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 10 })); // a draft
    const [{ volunteer_id: vol }] = (
      await db.execute(
        sql`select volunteer_id from allocations where mode = ${MODE} and volunteer_id is not null limit 1`,
      )
    ).rows;
    const now = new Date();
    for (const sess of sessions(w, vol)) {
      const { recipients, ...fresh } = await getMetrics(sess, { now });
      expect(Array.isArray(recipients)).toBe(true);
      const old = await getMetricsLegacy(sess);
      expect(fresh, `role ${sess.role} ${sess.orgId || sess.volunteerId || ""}`).toEqual(old);
    }
    const admin = await getMetrics({ mode: MODE, role: "admin" });
    expect(admin.mealsAccepted).toBeGreaterThan(0);
    expect(admin.recipients.reduce((n, r) => n + r.total, 0)).toBe(admin.mealsAccepted);
    expect(admin.recipients[0].total).toBeGreaterThanOrEqual(admin.recipients.at(-1).total);
    expect(admin.basis.mealsAccepted).toMatch(/one-time code/);
  });

  it("matches on a large history and stays quick", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 100 });
    await lifecycle(w, { meals: 60, accepted: 60 });
    // 3,000 completed donations with one allocation each, spread over 60 days.
    await db.execute(sql`
      with d as (
        insert into donations (mode, donor_org_id, title, meals_total, meals_available, weight_kg, state, submitted_at, created_at, pickup_from)
        select ${MODE}, ${w.donor.id}::uuid, 'History ' || g, 40, 0, 16, 'COMPLETED', now() - (g % 60) * interval '1 day', now() - (g % 60) * interval '1 day', now()
        from generate_series(1, 3000) g returning id, submitted_at
      )
      insert into allocations (mode, donation_id, recipient_org_id, meals, state, accepted_meals, rejected_meals, distance_km, created_at, picked_at, delivered_at, completed_at, reserved_until)
      select ${MODE}, d.id, case when random() < 0.5 then ${w.A.id}::uuid else ${w.B.id}::uuid end, 40, 'COMPLETED', 36, 4, 3.5,
        d.submitted_at + interval '4 minutes', d.submitted_at + interval '30 minutes', d.submitted_at + interval '55 minutes', d.submitted_at + interval '56 minutes', d.submitted_at + interval '1 hour'
      from d`);
    const now = new Date();
    for (const sess of sessions(w, w.volunteers[0].id)) {
      const t0 = Date.now();
      const { recipients: _r, ...fresh } = await getMetrics(sess, { now });
      const took = Date.now() - t0;
      expect(fresh).toEqual(await getMetricsLegacy(sess));
      expect(took).toBeLessThan(2000);
    }
    expect((await getMetrics({ mode: MODE, role: "admin" })).counts.completedRescues).toBeGreaterThanOrEqual(3001);
  });
});
