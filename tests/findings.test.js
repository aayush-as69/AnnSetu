// Regression tests for the December 2026 review findings: removed standing requests, exhausted
// service windows, split opening hours on the map, the quick-report queue past 200, CSR email
// retries across a month rollover, dispatch blocking in /api/health, IST day boundaries in the
// impact chart and the phone kept when a donor claims a quick report.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { makeCtx } from "@/server/core";
import { resetRateLimits } from "@/server/ratelimit";
import { resetDailyCapacity } from "@/server/operations";
import { createNeed, deleteNeed, updateNeed } from "@/server/recurring";
import { mapData } from "@/server/queries";
import { createLead, listLeads, leadsPage, contactLead, convertLead, inviteLead } from "@/server/leads";
import { registerAccount } from "@/server/auth";
import { sendMonthlyStatements, statementData } from "@/server/statement";
import { getMetrics } from "@/server/analytics";
import { GET as health } from "@/app/api/health/route";
import { MODE, cleanTest, mkWorld, donorCtx, ngoCtx, volCtx, goodDonation } from "./helpers";

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterEach(() => vi.useRealTimers());
afterAll(cleanTest);

// Matching reads the wall clock, so window tests freeze Date (only Date; timers keep running).
const freeze = (iso) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};
const orgOf = async (id) => (await db.select().from(s.organizations).where(eq(s.organizations.id, id)))[0];
const resetAt = async (iso) => {
  await db.delete(s.settings).where(and(eq(s.settings.mode, MODE), eq(s.settings.key, "capacity_reset_day")));
  return resetDailyCapacity(MODE, new Date(iso));
};
const submit = async (w, o) => {
  const d = await R.createDonation(donorCtx(w.donor), goodDonation(o));
  await R.submitDonation(donorCtx(w.donor), d.id);
  return d;
};
const allocsOf = (donationId) => db.select().from(s.allocations).where(eq(s.allocations.donationId, donationId));
const summaryOf = async (donationId) =>
  (await db.select().from(s.donations).where(eq(s.donations.id, donationId)))[0].matchSummary;

describe("standing requests", () => {
  it("clears demand at the next reset once the last standing request is removed", async () => {
    const w = await mkWorld({ demandA: 0, demandB: 0 });
    const sess = { mode: MODE, orgId: w.A.id };
    const need = await createNeed(ngoCtx(w.A), sess, {
      weekdays: 127,
      meals: 40,
      windowStart: "09:00",
      windowEnd: "16:00",
    });
    await resetAt("2026-12-18T04:00:00Z"); // 09:30 IST
    expect((await orgOf(w.A.id)).demandMeals).toBe(40);
    await deleteNeed(ngoCtx(w.A), sess, need.id);
    await resetAt("2026-12-18T19:00:00Z"); // 00:30 IST the next day
    const o = await orgOf(w.A.id);
    expect(o.demandMeals).toBe(0);
    expect(o.serviceWindows).toBeNull();
    freeze("2026-12-19T11:00:00+05:30");
    const d = await submit(w, { mealsTotal: 30 });
    expect(await allocsOf(d.id)).toHaveLength(0);
    expect((await summaryOf(d.id)).unallocated).toBe(30);
  });

  it("also clears demand when the last request is paused, but keeps hand-set demand elsewhere", async () => {
    const w = await mkWorld({ demandA: 0, demandB: 25 });
    const sess = { mode: MODE, orgId: w.A.id };
    const need = await createNeed(ngoCtx(w.A), sess, {
      weekdays: 127,
      meals: 40,
      windowStart: "09:00",
      windowEnd: "16:00",
    });
    await resetAt("2026-12-18T04:00:00Z");
    await updateNeed(ngoCtx(w.A), sess, need.id, { active: false });
    await resetAt("2026-12-18T19:00:00Z");
    expect((await orgOf(w.A.id)).demandMeals).toBe(0);
    expect((await orgOf(w.B.id)).demandMeals).toBe(25); // B never used standing requests
  });
});

describe("split service windows", () => {
  // A serves 30 meals 09:00-16:00 and 30 meals 18:00-22:00 every day; B takes food any time.
  async function splitWorld() {
    const w = await mkWorld({ demandA: 0, demandB: 60 });
    const sess = { mode: MODE, orgId: w.A.id };
    for (const [windowStart, windowEnd] of [
      ["09:00", "16:00"],
      ["18:00", "22:00"],
    ])
      await createNeed(ngoCtx(w.A), sess, { weekdays: 127, meals: 30, windowStart, windowEnd });
    await resetAt("2026-12-18T03:00:00Z"); // 08:30 IST
    freeze("2026-12-18T11:00:00+05:30");
    return w;
  }

  it("sends food to the next recipient when the first has only evening demand left", async () => {
    const w = await splitWorld();
    const first = await submit(w, { mealsTotal: 30 });
    expect((await allocsOf(first.id)).map((a) => a.recipientOrgId)).toEqual([w.A.id]); // fills A's day window
    expect((await orgOf(w.A.id)).demandMeals).toBe(30); // only the evening window is left
    const second = await submit(w, { mealsTotal: 30 });
    const allocs = await allocsOf(second.id);
    expect(allocs.map((a) => a.recipientOrgId)).toEqual([w.B.id]);
    const summary = await summaryOf(second.id);
    expect(summary.unallocated).toBe(0);
    expect(summary.excluded.find((x) => x.orgId === w.A.id)?.reasons.join(" ")).toMatch(/window/i);
  });

  it("lets a later sweep place leftover meals with fallback demand", async () => {
    const w = await splitWorld();
    await submit(w, { mealsTotal: 30 }); // A's day window is now full
    await db.update(s.organizations).set({ demandMeals: 0 }).where(eq(s.organizations.id, w.B.id));
    const d = await submit(w, { mealsTotal: 30 });
    expect((await summaryOf(d.id)).unallocated).toBe(30); // nobody can take it yet
    await db.update(s.organizations).set({ demandMeals: 30 }).where(eq(s.organizations.id, w.B.id));
    const sweep = await R.sweep(MODE);
    expect(sweep.rematched).toBeGreaterThanOrEqual(1);
    expect((await orgOf(w.B.id)).demandMeals).toBe(0);
    expect((await allocsOf(d.id)).map((a) => a.recipientOrgId)).toEqual([w.B.id]);
  });

  it("lists every service window on the operations map", async () => {
    const w = await splitWorld();
    const map = await mapData({ mode: MODE, role: "admin" });
    const marker = map.markers.find((m) => m.id === w.A.id);
    expect(marker.hours).toContain("09:00-16:00");
    expect(marker.hours).toContain("18:00-22:00");
    expect(map.markers.find((m) => m.id === w.B.id).hours).toBe("00:00-23:59");
  });
});

describe("quick-report queue", () => {
  it("reaches every waiting report, page by page, past the first 200", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => ({
      mode: MODE,
      phone: "1555010" + String(1000 + i),
      lat: 28.47,
      lng: 77.51,
      meals: 20,
      readyBy: new Date(Date.now() + 3600e3),
      // Several share a timestamp, so the cursor has to break ties by id.
      createdAt: new Date(Date.UTC(2026, 11, 18, 10, 0, Math.floor(i / 3))),
    }));
    await db.insert(s.leads).values(rows);
    const session = { mode: MODE };
    const seen = [];
    let next = null,
      pages = 0;
    do {
      const page = await leadsPage(session, { before: next, limit: 50 });
      seen.push(...page.items.map((r) => r.id));
      next = page.next;
      pages++;
    } while (next && pages < 20);
    expect(seen).toHaveLength(201);
    expect(new Set(seen).size).toBe(201);
    expect(pages).toBe(5);
    expect((await listLeads(session)).length).toBeLessThanOrEqual(201);
  });
});

describe("monthly CSR statements", () => {
  async function deliver(w, meals) {
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: meals }));
    await R.submitDonation(donorCtx(w.donor), d.id);
    const [p] = await allocsOf(d.id);
    await R.recipientDecision(ngoCtx(w.A), p.id, "accept");
    const [a] = await db.select().from(s.allocations).where(eq(s.allocations.id, p.id));
    const vctx = volCtx(w.volunteers.find((v) => v.id === a.volunteerId));
    const pc = await R.getCode(donorCtx(w.donor), a.id, "pickup");
    await R.confirmPickup(vctx, a.id, { code: pc.code, collectedMeals: meals });
    await R.startTransit(vctx, a.id);
    await R.arriveAtDestination(vctx, a.id);
    const dc = await R.getCode(vctx, a.id, "delivery");
    await R.confirmDelivery(ngoCtx(w.A), a.id, { code: dc.code, acceptedMeals: meals, rejectedMeals: 0 });
    return a.id;
  }
  const completedAt = (id, iso) =>
    db
      .update(s.allocations)
      .set({ completedAt: new Date(iso) })
      .where(eq(s.allocations.id, id));

  it("retries a failed November statement after the December to January rollover", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 0 });
    await db.update(s.organizations).set({ email: "csr@example.org" }).where(eq(s.organizations.id, w.donor.id));
    await completedAt(await deliver(w, 30), "2026-11-10T12:00:00+05:30");
    const send = vi.fn().mockRejectedValueOnce(new Error("Simulated SMTP rejection")).mockResolvedValue();
    const run = (iso) => sendMonthlyStatements(MODE, { now: new Date(iso), send, catchUp: true });
    expect(await run("2026-12-01T00:20:00+05:30")).toMatchObject({ month: "2026-11", emailed: 0 });
    const next = await run("2027-01-01T00:20:00+05:30");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].subject).toMatch(/November 2026/);
    expect(next).toMatchObject({ month: "2026-12", retried: 1 });
    await run("2027-01-02T00:20:00+05:30");
    expect(send).toHaveBeenCalledTimes(2); // sent once, not again
  });

  it("counts a delivery just after IST midnight on the same day in the chart and the statement", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 0 });
    await completedAt(await deliver(w, 30), "2026-12-01T00:20:00+05:30");
    const m = await getMetrics(
      { mode: MODE, role: "donor", orgId: w.donor.id },
      { now: new Date("2026-12-01T12:00:00+05:30") },
    );
    const stmt = await statementData(MODE, w.donor.id, "2026-12");
    expect(m.series.at(-1)).toMatchObject({ day: "12-01", accepted: 30 });
    expect(m.series.at(-2)).toMatchObject({ day: "11-30", accepted: 0 });
    expect(m.series.at(-1).accepted).toBe(stmt.totalMeals);
  });
});

describe("health", () => {
  it("reports degraded while live dispatch is paused for missing safety approval", async () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { ANNSETU_ENV: "production" });
      for (const k of ["SAFETY_REVIEWER", "SAFETY_APPROVAL_REF", "SAFETY_POLICY_SHA256", "SAFETY_VALID_UNTIL"])
        delete process.env[k];
      const res = await health();
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.checks.dispatch).toMatchObject({ ok: false, code: "REVIEW_REQUIRED" });
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
    const body = await (await health()).json();
    expect(body.checks.dispatch).toMatchObject({ ok: true });
  });
});

describe("claiming a quick report", () => {
  it("keeps the mobile number entered at registration", async () => {
    const [u] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `admin-${Date.now()}@example.org`, name: "Test admin", role: "admin" })
      .returning();
    const admin = makeCtx(MODE, { type: "user", id: u.id, role: "admin", label: "Test admin" });
    const { id } = await createLead({
      mode: MODE,
      ip: "local",
      input: {
        phone: "+1 555 010 0142",
        name: "Meera",
        lat: 28.47,
        lng: 77.51,
        area: "Alpha 1",
        meals: 40,
        readyBy: new Date(Date.now() + 3600e3).toISOString(),
      },
    });
    await contactLead(admin, id, "claimed");
    const { orgId } = await convertLead(admin, id);
    const { code } = await inviteLead(admin, id);
    await registerAccount(
      {
        role: "donor",
        name: "Meera",
        orgName: "Meera's kitchen",
        email: `donor-${Date.now()}@example.org`,
        password: "LocalTestOnly42!",
        inviteCode: code,
        phone: "+1 555 010 0199",
      },
      MODE,
    );
    expect((await orgOf(orgId)).phone).toBe("15550100199");
  });

  it("keeps the reported number when registration leaves the mobile blank", async () => {
    const [u] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `admin2-${Date.now()}@example.org`, name: "Test admin", role: "admin" })
      .returning();
    const admin = makeCtx(MODE, { type: "user", id: u.id, role: "admin", label: "Test admin" });
    const { id } = await createLead({
      mode: MODE,
      ip: "local",
      input: {
        phone: "+1 555 010 0142",
        lat: 28.47,
        lng: 77.51,
        meals: 40,
        readyBy: new Date(Date.now() + 3600e3).toISOString(),
      },
    });
    await contactLead(admin, id, "claimed");
    const { orgId } = await convertLead(admin, id);
    const { code } = await inviteLead(admin, id);
    await expect(
      registerAccount(
        {
          role: "donor",
          name: "Meera",
          orgName: "Kitchen",
          email: `bad-${Date.now()}@example.org`,
          password: "LocalTestOnly42!",
          inviteCode: code,
          phone: "12",
        },
        MODE,
      ),
    ).rejects.toMatchObject({ code: "PHONE_INVALID" });
    await registerAccount(
      {
        role: "donor",
        name: "Meera",
        orgName: "Kitchen",
        email: `ok-${Date.now()}@example.org`,
        password: "LocalTestOnly42!",
        inviteCode: code,
      },
      MODE,
    );
    expect((await orgOf(orgId)).phone).toBe("15550100142");
  });
});
