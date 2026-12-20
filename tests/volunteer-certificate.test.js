// Volunteer contribution certificate: counts only completed, code-verified deliveries and the
// meals recipients accepted, and is available only to the volunteer themselves.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import * as auth from "@/server/auth";
import { dispatch, COOKIE } from "@/server/routes";
import { volunteerContribution } from "@/server/http/insights";
import { MODE, cleanTest, mkWorld, donorCtx, ngoCtx, volCtx, goodDonation } from "./helpers";

beforeEach(cleanTest);
afterAll(cleanTest);

async function deliver(w, meals, accepted) {
  const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: meals }));
  await R.submitDonation(donorCtx(w.donor), d.id);
  const [p] = await db.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
  await R.recipientDecision(ngoCtx(w.A), p.id, "accept");
  const [a] = await db.select().from(s.allocations).where(eq(s.allocations.id, p.id));
  const vol = w.volunteers.find((v) => v.id === a.volunteerId);
  const vctx = volCtx(vol);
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
  return vol;
}

const session = (vol) => ({ mode: MODE, role: "volunteer", volunteerId: vol.id, isDemo: false });

describe("volunteer contribution", () => {
  it("counts completed deliveries and accepted meals only", async () => {
    const w = await mkWorld({ demandA: 200, demandB: 0, vols: 1 });
    const vol = await deliver(w, 40, 35);
    await deliver(w, 30, 30);
    // An open allocation the volunteer hasn't finished does not count.
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 20 }));
    await R.submitDonation(donorCtx(w.donor), d.id);

    const c = await volunteerContribution(session(vol));
    expect(c).toMatchObject({ name: vol.name, deliveries: 2, meals: 65, recipients: 1 });
    expect(c.from).toBeInstanceOf(Date);
    expect(c.to >= c.from).toBe(true);
  });

  it("reports nothing yet for a new volunteer", async () => {
    const w = await mkWorld({ vols: 1 });
    expect(await volunteerContribution(session(w.volunteers[0]))).toMatchObject({
      deliveries: 0,
      meals: 0,
      from: null,
    });
  });

  it("serves a PDF certificate to the signed-in volunteer and nobody else", async () => {
    const w = await mkWorld({ demandA: 200, demandB: 0, vols: 1 });
    const vol = await deliver(w, 25, 25);
    const get = async (userId) => {
      const sess = await auth.createSession(userId, MODE);
      return dispatch(
        "GET",
        ["volunteer", "certificate"],
        new NextRequest("http://localhost/api/volunteer/certificate", {
          headers: { host: "localhost", cookie: `${COOKIE}=${sess.token}` },
        }),
      );
    };
    const mkUser = async (values) =>
      (
        await db
          .insert(s.users)
          .values({ mode: MODE, email: `${values.role}-${Date.now()}@example.org`, name: "Tester", ...values })
          .returning()
      )[0];
    const volUser = await mkUser({ role: "volunteer" });
    await db.update(s.volunteers).set({ userId: volUser.id }).where(eq(s.volunteers.id, vol.id));
    const res = await get(volUser.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.subarray(0, 5).toString()).toBe("%PDF-");

    const donorUser = await mkUser({ role: "donor", orgId: w.donor.id });
    expect((await get(donorUser.id)).status).toBe(403);
  });
});
