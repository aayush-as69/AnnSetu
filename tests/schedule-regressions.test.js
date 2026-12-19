// Scheduling regressions: a statement email retried after a transient failure, an NGO closed
// between two service windows, overnight windows kept apart across midnight, and live dispatch
// requiring approval of the exact policy.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { sendMonthlyStatements } from "@/server/statement";
import { MODE, cleanTest, mkWorld, donorCtx, ngoCtx, volCtx, goodDonation } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

async function deliver(w, meals, accepted) {
  const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: meals }));
  await R.submitDonation(donorCtx(w.donor), d.id);
  const [p] = await db.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
  await R.recipientDecision(ngoCtx(w.A), p.id, "accept");
  const [a] = await db.select().from(s.allocations).where(eq(s.allocations.id, p.id));
  const vctx = volCtx(w.volunteers.find((v) => v.id === a.volunteerId));
  const pc = await R.getCode(donorCtx(w.donor), a.id, "pickup");
  await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: meals });
  await R.startTransit(vctx, a.id);
  await R.arriveAtDestination(vctx, a.id);
  const dc = await R.getCode(vctx, a.id, "delivery");
  await R.confirmDelivery(ngoCtx(w.A), a.id, {
    code: dc.code,
    acceptedMeals: accepted,
    rejectedMeals: meals - accepted,
    rejectionReason: meals > accepted ? "Spilled" : undefined,
  });
  return a.id;
}
const setCompleted = (id, iso) =>
  db
    .update(s.allocations)
    .set({ completedAt: new Date(iso) })
    .where(eq(s.allocations.id, id));

import { createNeed } from "@/server/recurring";
import { isOpenAt } from "@/lib/engine/geo";
import { resetDailyCapacity } from "@/server/operations";
it("retry after transient mail failure", async () => {
  const w = await mkWorld({ demandA: 100, demandB: 0 });
  await db.update(s.organizations).set({ email: "csr@example.org" }).where(eq(s.organizations.id, w.donor.id));
  await setCompleted(await deliver(w, 30, 30), "2026-11-10T12:00:00+05:30");
  const now = new Date("2026-12-01T05:00:00Z"),
    send = vi.fn().mockRejectedValueOnce(new Error("simulated")).mockResolvedValue();
  const once = await sendMonthlyStatements(MODE, { now, send }),
    twice = await sendMonthlyStatements(MODE, { now: new Date(+now + 86400000), send, catchUp: true });
  console.log("EMAIL", JSON.stringify([once, twice]), send.mock.calls.length);
  expect(twice.emailed).toBe(1);
});
it("closed between services", async () => {
  const w = await mkWorld({ demandA: 100, demandB: 0 });
  for (const [windowStart, windowEnd] of [
    ["08:00", "10:00"],
    ["18:00", "20:00"],
  ])
    await createNeed(ngoCtx(w.A), { mode: MODE, orgId: w.A.id }, { weekdays: 127, meals: 40, windowStart, windowEnd });
  const date = new Date("2026-12-18T14:00:00+05:30");
  await resetDailyCapacity(MODE, date);
  const [o] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
  console.log("WINDOW", o.openFrom, o.openTo, o.demandMeals, isOpenAt(o.openFrom, o.openTo, date));
  expect(isOpenAt(o.openFrom, o.openTo, date)).toBe(false);
});
import { openFor, slotsAt } from "@/lib/engine/matching";
import { requireApproval, policyId } from "@/server/release";
it("preserves Friday night into Saturday and keeps overlapping slots separate", async () => {
  const w = await mkWorld();
  for (const windowStart of ["21:00", "22:00"])
    await createNeed(
      ngoCtx(w.A),
      { mode: MODE, orgId: w.A.id },
      { weekdays: 16, meals: 20, windowStart, windowEnd: "02:00" },
    );
  const now = new Date("2026-12-19T01:00:00+05:30");
  await resetDailyCapacity(MODE, now);
  const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, w.A.id));
  expect(org.demandMeals).toBe(40);
  const slots = slotsAt(org, now);
  expect(new Set(slots.map((x) => x.key)).size).toBe(2);
  expect(slots[0].key).toMatch(/@2026-12-18$/);
  expect(openFor(org, new Date(+now + 7200000))).toBe(false);
  expect(openFor(org, new Date(+now + 7 * 86400000), slots[0].key)).toBe(false);
});
it("requires current approval for the exact live policy", () => {
  const policy = { version: 1 },
    env = { ANNSETU_ENV: "production" };
  expect(() => requireApproval("live", policy, env)).toThrow();
  Object.assign(env, {
    SAFETY_REVIEWER: "fixture",
    SAFETY_APPROVAL_REF: "test",
    SAFETY_POLICY_SHA256: policyId(policy),
    SAFETY_VALID_UNTIL: new Date(Date.now() + 60000).toISOString(),
  });
  expect(() => requireApproval("live", policy, env)).not.toThrow();
  expect(() => requireApproval("live", { version: 2 }, env)).toThrow();
  expect(() => requireApproval("live", policy, { ...env, SAFETY_VALID_UNTIL: "2020-01-01" })).toThrow();
});
