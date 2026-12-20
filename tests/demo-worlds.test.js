// Per-visitor demo worlds: each visitor who enters the demo gets a private, freshly seeded copy,
// keeps it when switching roles, can reset only their own copy, and old copies are removed.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as auth from "@/server/auth";
import * as R from "@/server/rescue";
import { makeCtx } from "@/server/core";
import { dispatch, COOKIE } from "@/server/routes";
import { resetRateLimits } from "@/server/ratelimit";
import { enterDemo, resetDemo, listWorlds, dropWorld, purgeDemoWorlds } from "@/server/demo";
import { runScenarioAction, scenarioStatus } from "@/server/scenario";
import { runJobs } from "@/server/jobs";
import { isDemoMode, isDemoWorld } from "@/lib/modes";
import { volunteerContribution } from "@/server/http/insights";
import { goodDonation } from "./helpers";

const dropAll = async () => {
  for (const w of await listWorlds()) await dropWorld(w.mode);
};
beforeAll(dropAll);
afterAll(dropAll);
afterEach(() => vi.unstubAllEnvs());

const count = async (table, mode) => (await db.select({ id: table.id }).from(table).where(eq(table.mode, mode))).length;

describe("demo worlds", () => {
  it("give each new visitor a private seeded copy that survives role switches", async () => {
    const a = await enterDemo("donor");
    const b = await enterDemo("donor");
    expect(isDemoWorld(a.mode) && isDemoWorld(b.mode)).toBe(true);
    expect(a.mode).not.toBe(b.mode);
    expect(await count(s.organizations, a.mode)).toBeGreaterThan(10);

    const sessA = await auth.lookupSession(a.token);
    expect(sessA).toMatchObject({ mode: a.mode, role: "donor", isDemo: true });
    const own = await R.createDonation(
      makeCtx(a.mode, { type: "user", role: "donor", orgId: sessA.orgId, id: sessA.userId, label: "visitor" }),
      goodDonation({ title: "Only visitor A sees this", mealsTotal: 25 }),
    );
    expect(await R.getDonationRow(a.mode, own.id)).toBeTruthy();
    expect(await R.getDonationRow(b.mode, own.id)).toBeFalsy();

    const asAdmin = await enterDemo("admin", { world: a.mode });
    expect(asAdmin.mode).toBe(a.mode);
    expect(asAdmin.created).toBe(false);
    // An unknown or removed world is replaced by a new one rather than reused.
    const stray = await enterDemo("ngo", { world: "demo-000000000000" });
    expect(stray.created).toBe(true);
    expect(stray.mode).not.toBe("demo-000000000000");
  });

  it("show each volunteer the same completed-pickup count as their certificate", async () => {
    const { mode } = await enterDemo("volunteer");
    const vols = await db.select().from(s.volunteers).where(eq(s.volunteers.mode, mode));
    expect(vols.some((v) => v.completedCount > 0)).toBe(true);
    for (const v of vols) {
      const c = await volunteerContribution({ mode, role: "volunteer", volunteerId: v.id });
      expect(v.completedCount).toBe(c.deliveries);
    }
    await resetDemo(mode);
    const [rohit] = await db
      .select()
      .from(s.volunteers)
      .where(and(eq(s.volunteers.mode, mode), eq(s.volunteers.name, "Rohit Chauhan")));
    const c = await volunteerContribution({ mode, role: "volunteer", volunteerId: rohit.id });
    expect(rohit.completedCount).toBe(c.deliveries);
  });

  it("run the guided scenario and its reset in one world only", async () => {
    const a = await enterDemo("admin");
    const b = await enterDemo("admin");
    await runScenarioAction("run_all", a.mode);
    expect((await scenarioStatus(a.mode)).state).toBe("COMPLETED");
    expect((await scenarioStatus(b.mode)).started).toBe(false);
    const out = await resetDemo(a.mode);
    expect(out.scenarioRecordsRemoved).toBe(1);
    expect((await scenarioStatus(a.mode)).started).toBe(false);
    expect(await auth.lookupSession(a.token)).toMatchObject({ mode: a.mode });
  }, 120000);

  it("are removed after the time limit, and the oldest makes room at the cap", async () => {
    await dropAll();
    const old = await enterDemo("donor");
    const fresh = await enterDemo("donor");
    await db
      .update(s.settings)
      .set({ updatedAt: new Date(Date.now() - 9 * 3600e3) })
      .where(and(eq(s.settings.mode, old.mode), eq(s.settings.key, "world")));
    expect(await purgeDemoWorlds()).toEqual({ dropped: 1 });
    expect(await count(s.organizations, old.mode)).toBe(0);
    expect(await count(s.users, old.mode)).toBe(0);
    expect(await auth.lookupSession(old.token)).toBeNull();

    vi.stubEnv("DEMO_MAX_WORLDS", "2");
    const second = await enterDemo("donor");
    const third = await enterDemo("donor"); // at the cap: `fresh` was entered longest ago
    const modes = (await listWorlds()).map((w) => w.mode);
    expect(modes).toEqual([second.mode, third.mode]);
    expect(await count(s.organizations, fresh.mode)).toBe(0);
  }, 60000);

  it("are covered by the demo jobs", async () => {
    await dropAll();
    const a = await enterDemo("donor");
    const out = await runJobs("demo", "urgent");
    expect(Object.keys(out).sort()).toEqual(["demo", a.mode].sort());
  });

  it("are kept by /demo/enter when a visitor switches roles", async () => {
    resetRateLimits();
    const enter = (role, cookie) =>
      dispatch(
        "POST",
        ["demo", "enter"],
        new NextRequest("http://localhost/api/demo/enter", {
          method: "POST",
          headers: { host: "localhost", "content-type": "application/json", ...(cookie ? { cookie } : {}) },
          body: JSON.stringify({ role }),
        }),
      );
    const cookieOf = (res) => res.headers.get("set-cookie").split(";")[0];
    const first = await enter("donor");
    expect(first.status).toBe(200);
    const c1 = cookieOf(first);
    const s1 = await auth.lookupSession(c1.slice(COOKIE.length + 1));
    const second = await enter("ngo", c1);
    const s2 = await auth.lookupSession(cookieOf(second).slice(COOKIE.length + 1));
    expect(s2).toMatchObject({ role: "ngo", mode: s1.mode });
    expect(isDemoMode(s2.mode)).toBe(true);
  });
});
