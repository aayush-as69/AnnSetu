// GET requests must not change state: the sweep that expires reservations runs only from the
// jobs runner (scripts/jobs.mjs), never as a side effect of someone opening a page.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { dispatch, COOKIE } from "@/server/routes";
import { createSession } from "@/server/auth";

import { MODE, cleanTest, mkWorld, donorCtx, goodDonation } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

describe("side-effect-free reads", () => {
  it("leaves an overdue reservation alone on every list GET, and the sweep still expires it", async () => {
    const w = await mkWorld({ demandA: 40, demandB: 0 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 40 }));
    await R.submitDonation(donorCtx(w.donor), d.id);
    const [a] = await db.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
    await db
      .update(s.allocations)
      .set({ reservedUntil: new Date(Date.now() - 60000) })
      .where(eq(s.allocations.id, a.id));
    const [admin] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `reads-${Date.now()}@example.org`, name: "Reads admin", role: "admin" })
      .returning();
    const { token } = await createSession(admin.id, MODE);
    for (const path of ["allocations", "map", "admin/queue", "admin/system"]) {
      const req = new NextRequest(`http://localhost/api/${path}?kind=verification`, {
        headers: { cookie: `${COOKIE}=${token}` },
      });
      const res = await dispatch("GET", path.split("/"), req);
      expect(res.status, path).toBeLessThan(500);
    }
    expect((await db.select().from(s.allocations).where(eq(s.allocations.id, a.id)))[0].state).toBe("RESERVED");
    expect((await R.sweep(MODE)).expiredReservations).toBe(1);
    expect((await db.select().from(s.allocations).where(eq(s.allocations.id, a.id)))[0].state).toBe("EXPIRED");
  });
});
