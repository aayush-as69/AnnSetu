// Realtime: one LISTEN connection per process, events only after commit, party filtering, and
// no database work per connected client.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import pg from "pg";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import * as R from "@/server/rescue";
import { recordTransition, makeCtx } from "@/server/core";
import { subscribe, subscriberCount, visibleTo } from "@/server/realtime";
import { MODE, cleanTest, mkWorld, mkOrg, donorCtx, goodDonation } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(50);
  }
  return fn();
}

// Counts every query any pg client sends (pool clients and the listener alike).
function countQueries() {
  const orig = pg.Client.prototype.query;
  let n = 0;
  pg.Client.prototype.query = function (...args) {
    n++;
    return orig.apply(this, args);
  };
  return {
    get: () => n,
    restore: () => {
      pg.Client.prototype.query = orig;
    },
  };
}

describe("realtime stream", () => {
  it("does no database work per connected client while idle", async () => {
    const counter = countQueries();
    try {
      const subs = [];
      subs.push(await subscribe({ mode: MODE, role: "admin" }, () => {}));
      let before = counter.get();
      await wait(3500);
      const idleOne = counter.get() - before;
      for (let i = 0; i < 49; i++)
        subs.push(await subscribe({ mode: MODE, role: "donor", orgId: `org-${i}` }, () => {}));
      expect(subscriberCount()).toBe(50);
      before = counter.get();
      await wait(3500);
      const idleFifty = counter.get() - before;
      expect(idleOne).toBe(0);
      expect(idleFifty).toBe(0); // the old stream ran one query per client every 3 s: ~50 here
      subs.forEach((u) => u());
      expect(subscriberCount()).toBe(0);
    } finally {
      counter.restore();
    }
  });

  it("delivers committed changes to parties and admins only", async () => {
    const w = await mkWorld({ demandA: 60, demandB: 0 });
    const stranger = await mkOrg({ kind: "donor", subtype: "restaurant", name: "Elsewhere Cafe" });
    const got = { donor: [], ngo: [], stranger: [], admin: [], demoAdmin: [] };
    const unsubs = await Promise.all([
      subscribe({ mode: MODE, role: "donor", orgId: w.donor.id }, (e) => got.donor.push(e)),
      subscribe({ mode: MODE, role: "ngo", orgId: w.A.id }, (e) => got.ngo.push(e)),
      subscribe({ mode: MODE, role: "donor", orgId: stranger.id }, (e) => got.stranger.push(e)),
      subscribe({ mode: MODE, role: "admin" }, (e) => got.admin.push(e)),
      subscribe({ mode: "demo", role: "admin" }, (e) => got.demoAdmin.push(e)),
    ]);
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 60 }));
    await R.submitDonation(donorCtx(w.donor), d.id);
    expect(await until(() => got.ngo.some((e) => e.entity === "allocation"))).toBe(true);
    expect(got.donor.some((e) => e.entity === "donation" && e.id === d.id)).toBe(true);
    expect(got.admin.length).toBeGreaterThan(0);
    await wait(200);
    expect(got.stranger).toEqual([]);
    expect(got.demoAdmin).toEqual([]);
    unsubs.forEach((u) => u());
  });

  it("sends nothing for a transaction that rolls back", async () => {
    const w = await mkWorld({ demandA: 10, demandB: 0 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 10 }));
    const got = [];
    const unsub = await subscribe({ mode: MODE, role: "admin" }, (e) => got.push(e));
    await expect(
      db.transaction(async (tx) => {
        await recordTransition(tx, makeCtx(MODE), {
          entityType: "donation",
          entityId: d.id,
          from: "DRAFT",
          to: "SUBMITTED",
          reason: "test",
        });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    await db.execute(sql`select 1`);
    await wait(400);
    expect(got).toEqual([]);
    unsub();
  });

  it("filters notifications by recipient and role", () => {
    const ev = (o) => ({ mode: MODE, entity: "notification", orgIds: [], volunteerIds: [], ...o });
    expect(visibleTo({ mode: MODE, role: "ngo", orgId: "a" }, ev({ orgIds: ["a"] }))).toBe(true);
    expect(visibleTo({ mode: MODE, role: "ngo", orgId: "b" }, ev({ orgIds: ["a"] }))).toBe(false);
    expect(visibleTo({ mode: MODE, role: "volunteer", volunteerId: "v", orgId: null }, ev({ orgIds: [] }))).toBe(false);
    expect(visibleTo({ mode: MODE, role: "admin" }, ev({ role: "admin" }))).toBe(true);
    expect(visibleTo({ mode: MODE, role: "donor", orgId: "a" }, ev({ role: "admin" }))).toBe(false);
  });
});
