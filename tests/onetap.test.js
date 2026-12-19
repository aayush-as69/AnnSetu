// One-tap proposal links: scoped to one allocation and the accept/reject actions, expire at the
// acceptance deadline, single use, run as the recipient NGO and are audited.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { tokenSecret } from "@/server/config";
import { decisionLink, useLink, viewLink } from "@/server/onetap";
import { resetRateLimits } from "@/server/ratelimit";
import { MODE, cleanTest, mkWorld, donorCtx, goodDonation } from "./helpers";

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterAll(cleanTest);

const BASE = "https://annsetu.example.org";
const tokenOf = (link) => link.slice(`${BASE}/a/`.length);
async function proposals() {
  const w = await mkWorld({ demandA: 50, demandB: 40 });
  const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 90 }));
  await R.submitDonation(donorCtx(w.donor), d.id);
  const allocs = await db
    .select()
    .from(s.allocations)
    .where(eq(s.allocations.donationId, d.id))
    .orderBy(s.allocations.meals);
  return { w, allocs };
}
const fresh = async (id) => (await db.select().from(s.allocations).where(eq(s.allocations.id, id)))[0];

describe("one-tap accept links", () => {
  it("shows the offer without codes or addresses, and accepting assigns a volunteer as the recipient", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const link = await decisionLink(MODE, a, BASE);
    expect(await decisionLink(MODE, a, BASE)).toBe(link); // retries and fallbacks carry the same link
    const view = await viewLink(tokenOf(link));
    expect(view).toMatchObject({ meals: a.meals, donor: "Test Banquets" });
    expect(JSON.stringify(view)).not.toMatch(/address|code|lat|lng/i);
    expect(await useLink(tokenOf(link), "accept", "", "corr-onetap")).toMatchObject({ ok: true, accepted: true });
    const after = await fresh(a.id);
    expect(after.recipientAcceptedAt).toBeTruthy();
    expect(after.state).toBe("VOLUNTEER_ASSIGNED");
    const [entry] = await db
      .select()
      .from(s.auditLogs)
      .where(and(eq(s.auditLogs.mode, MODE), eq(s.auditLogs.action, "allocation.decided_via_link")));
    expect(entry).toMatchObject({ actorRole: "ngo", resourceId: a.id, correlationId: "corr-onetap" });
    expect(entry.actorLabel).toContain("(one-tap link)");
  });

  it("refuses a reused link", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    await useLink(token, "accept");
    await expect(useLink(token, "accept")).rejects.toMatchObject({ status: 409, code: "LINK_USED" });
    await expect(useLink(token, "reject", "full tonight")).rejects.toMatchObject({ status: 409 });
  });

  it("lets only one of two simultaneous taps through", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    const results = await Promise.allSettled([useLink(token, "accept"), useLink(token, "accept")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected").reason).toMatchObject({ status: 409 });
  });

  it("refuses an expired link", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    await db
      .update(s.verificationTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(s.verificationTokens.id, token.split(".")[0]));
    await expect(viewLink(token)).rejects.toMatchObject({ status: 410, code: "LINK_EXPIRED" });
    await expect(useLink(token, "accept")).rejects.toMatchObject({ status: 410 });
    expect((await fresh(a.id)).recipientAcceptedAt).toBeNull();
  });

  it("refuses a link signed for a different allocation, a tampered link and junk", async () => {
    const {
      allocs: [a, b],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    const [id, sig] = token.split(".");
    const forB = crypto
      .createHmac("sha256", tokenSecret())
      .update(`${id}:${b.id}:decision:accept,reject`)
      .digest("base64url");
    await expect(useLink(`${id}.${forB}`, "accept")).rejects.toMatchObject({ status: 404, code: "LINK_INVALID" });
    const flipped = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    await expect(useLink(`${id}.${flipped}`, "accept")).rejects.toMatchObject({ status: 404 });
    for (const junk of ["", "abc", `${id}`, `${crypto.randomUUID()}.${sig}`])
      await expect(viewLink(junk)).rejects.toMatchObject({ status: 404 });
    await expect(useLink(token, "cancel")).rejects.toMatchObject({ status: 404 }); // outside the action set
    expect((await fresh(a.id)).recipientAcceptedAt).toBeNull();
    expect((await fresh(b.id)).recipientAcceptedAt).toBeNull();
  });

  it("rejects with a reason and the link cannot then accept", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    expect(await useLink(token, "reject", "We are full tonight")).toMatchObject({ ok: true, rejected: true });
    expect((await fresh(a.id)).state).toBe("REJECTED");
    await expect(viewLink(token)).rejects.toMatchObject({ status: 409 });
  });

  it("frees the link again if the decision itself fails", async () => {
    const {
      allocs: [a],
    } = await proposals();
    const token = tokenOf(await decisionLink(MODE, a, BASE));
    await db.update(s.allocations).set({ state: "EXPIRED" }).where(eq(s.allocations.id, a.id));
    await expect(useLink(token, "accept")).rejects.toMatchObject({ status: 409 });
    const [row] = await db
      .select()
      .from(s.verificationTokens)
      .where(eq(s.verificationTokens.id, token.split(".")[0]));
    expect(row.usedAt).toBeNull();
  });
});
