// Monthly CSR statement: the organisation's name (BUG-12), verified meals per kitchen,
// recipients and handover dates, and the once-a-month email job.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { statementData, statementPdf, sendMonthlyStatements, BASIS } from "@/server/statement";
import { previousIstMonth } from "@/lib/engine/ist";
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

describe("monthly statement", () => {
  it("counts only recipient-confirmed meals in that IST month, by kitchen and recipient", async () => {
    const w = await mkWorld({ demandA: 200, demandB: 0 });
    const a1 = await deliver(w, 40, 35);
    const a2 = await deliver(w, 30, 30);
    const a3 = await deliver(w, 20, 20);
    await setCompleted(a1, "2026-11-01T00:10:00+05:30"); // first minutes of November IST
    await setCompleted(a2, "2026-11-30T23:50:00+05:30"); // last minutes of November IST
    await setCompleted(a3, "2026-12-01T00:05:00+05:30"); // December: excluded
    const data = await statementData(MODE, w.donor.id, "2026-11");
    expect(data.org.name).toBe("Test Banquets");
    expect(data).toMatchObject({ month: "2026-11", monthLabel: "November 2026", totalMeals: 65, deliveries: 2 });
    expect(data.kitchens).toEqual([{ name: "Main kitchen", meals: 65, deliveries: 2 }]);
    expect(data.recipients).toEqual([{ name: "Shelter A", meals: 65, deliveries: 2 }]);
    expect(data.handovers.map((h) => h.meals)).toEqual([35, 30]);
    await expect(statementData(MODE, w.A.id, "2026-11")).rejects.toMatchObject({ status: 404 }); // NGOs get no statement
  });

  it("prints the organisation's name, not its id, with the counting basis", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 0 });
    await setCompleted(await deliver(w, 30, 30), "2026-11-10T12:00:00+05:30");
    const pdf = await statementPdf(await statementData(MODE, w.donor.id, "2026-11"), { compress: false });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    // Uncompressed pdfkit text is hex strings inside TJ arrays, split where kerning applies.
    const text = [...pdf.toString("latin1").matchAll(/\[(.*?)\] TJ/g)]
      .map((m) => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""))
      .join("\n");
    const shows = (s) => text.includes(s);
    expect(shows("Test Banquets")).toBe(true);
    expect(shows(w.donor.id)).toBe(false);
    expect(BASIS).toMatch(/one-time code/);
  });

  it("emails last month's statement on the 1st (IST), once", async () => {
    const w = await mkWorld({ demandA: 100, demandB: 0 });
    await db.update(s.organizations).set({ email: "csr@example.org" }).where(eq(s.organizations.id, w.donor.id));
    await setCompleted(await deliver(w, 30, 30), "2026-11-10T12:00:00+05:30");
    const send = vi.fn().mockResolvedValue();
    expect(previousIstMonth(new Date("2026-11-30T19:00:00Z"))).toBe("2026-11"); // 00:30 IST on 1 Dec
    expect(await sendMonthlyStatements(MODE, { now: new Date("2026-12-02T06:00:00Z"), send })).toMatchObject({
      skipped: "not the 1st",
    });
    const first = await sendMonthlyStatements(MODE, { now: new Date("2026-11-30T19:00:00Z"), send });
    expect(first).toMatchObject({ month: "2026-11", organisations: 1, emailed: 1 });
    const mail = send.mock.calls[0][0];
    expect(mail.to).toBe("csr@example.org");
    expect(mail.subject).toContain("November 2026");
    expect(mail.attachments[0].content.subarray(0, 5).toString()).toBe("%PDF-");
    expect(await sendMonthlyStatements(MODE, { now: new Date("2026-12-01T05:00:00Z"), send })).toMatchObject({
      skipped: "already sent",
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
