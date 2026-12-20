// Content alerts: queued in the rescue transaction, delivered later WhatsApp -> email -> in-app,
// with retries, fallback and a dead-letter state. Transports are fakes; nothing leaves the test.
import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { makeCtx } from "@/server/core";
import { flushAlerts, normalizePhone, setTransports, MAX_ATTEMPTS } from "@/server/messaging";
import { MODE, cleanTest, mkWorld, donorCtx, goodDonation } from "./helpers";

// A fictional number (555-01xx is reserved for fiction) and example.org addresses only.
const FAKE_PHONE = "+1 555 010 0199";
const WA = { WHATSAPP_TOKEN: "fake-token", WHATSAPP_PHONE_NUMBER_ID: "1234", WHATSAPP_TEMPLATE_PROPOSAL: "food_offer" };
const SMTP = { SMTP_HOST: "smtp.example.org", MAIL_FROM: "alerts@example.org" };
const stub = (vars) => Object.entries(vars).forEach(([k, v]) => vi.stubEnv(k, v));
for (const k of [...Object.keys(WA), ...Object.keys(SMTP), "WHATSAPP_TEMPLATE_ASSIGNMENT", "APP_URL", "TOKEN_SECRET"])
  vi.stubEnv(k, "");

beforeEach(async () => {
  await cleanTest();
});
afterEach(() => {
  setTransports(null);
  vi.unstubAllGlobals();
  for (const k of [...Object.keys(WA), ...Object.keys(SMTP), "WHATSAPP_TEMPLATE_ASSIGNMENT", "APP_URL", "TOKEN_SECRET"])
    vi.stubEnv(k, "");
});
afterAll(async () => {
  await cleanTest();
  vi.unstubAllEnvs();
});

async function proposalFor(opts = {}) {
  const w = await mkWorld({ demandA: 40, demandB: 0 });
  await db
    .update(s.organizations)
    .set({ phone: FAKE_PHONE, whatsappOptIn: opts.optIn ?? true, email: "shelter-a@example.org" })
    .where(eq(s.organizations.id, w.A.id));
  const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 40, title: "Paneer and rice" }));
  await R.submitDonation(donorCtx(w.donor), d.id);
  const [alloc] = await db.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
  return { w, alloc };
}
const jobs = () =>
  db
    .select()
    .from(s.outbox)
    .where(and(eq(s.outbox.mode, MODE)));
const makeDue = () =>
  db
    .update(s.outbox)
    .set({ due: new Date(Date.now() - 1000) })
    .where(eq(s.outbox.mode, MODE));

describe("alerts with content", () => {
  it("normalises numbers and refuses junk", () => {
    expect(normalizePhone("90000 00000")).toBe("919000000000");
    expect(normalizePhone("+91-90000-00000")).toBe("919000000000");
    expect(normalizePhone(FAKE_PHONE)).toBe("15550100199");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });

  it("queues a proposal alert inside the rescue transaction, next to the in-app notification", async () => {
    const { w, alloc } = await proposalFor();
    const [job] = await jobs();
    expect(job).toMatchObject({ kind: "alert.proposal", status: "pending", payload: { allocationId: alloc.id } });
    const notes = await db
      .select()
      .from(s.notifications)
      .where(and(eq(s.notifications.mode, MODE), eq(s.notifications.orgId, w.A.id)));
    expect(notes.length).toBeGreaterThan(0);
  });

  it("sends the WhatsApp template with the six variables to an opted-in NGO", async () => {
    stub({ ...WA, APP_URL: "https://annsetu.example.org", TOKEN_SECRET: "test-only-signing-key".repeat(2) });
    const whatsapp = vi.fn().mockResolvedValue();
    setTransports({ whatsapp, email: vi.fn() });
    const { alloc } = await proposalFor();
    expect(await flushAlerts({ mode: MODE })).toBe(1);
    expect(whatsapp).toHaveBeenCalledTimes(1);
    const { to, template, vars } = whatsapp.mock.calls[0][0];
    expect(to).toBe("15550100199");
    expect(template).toBe("food_offer");
    expect(vars.slice(0, 4)).toEqual(["Shelter A", String(alloc.meals), "Paneer and rice", "Knowledge Park III"]);
    expect(vars[4]).toMatch(/\d{1,2}:\d\d\s?(am|pm)/i); // IST deadline
    expect(vars[5]).toMatch(/^https:\/\/annsetu\.example\.org\/a\/[0-9a-f-]{36}\.[\w-]{43}$/); // one-tap link
    expect((await jobs())[0]).toMatchObject({ status: "sent", channel: "whatsapp" });
  });

  it("builds the real Cloud API request with fetch", async () => {
    stub(WA);
    const fetch = vi.fn().mockResolvedValue(Response.json({ messages: [{ id: "wamid" }] }));
    vi.stubGlobal("fetch", fetch);
    await proposalFor();
    await flushAlerts({ mode: MODE });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toMatch(/graph\.facebook\.com\/v\d+\.\d+\/1234\/messages$/);
    expect(init.headers.Authorization).toBe("Bearer fake-token");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      messaging_product: "whatsapp",
      to: "15550100199",
      type: "template",
      template: { name: "food_offer" },
    });
    expect(body.template.components[0].parameters).toHaveLength(6);
  });

  it("with no credentials it logs and records 'skipped'; the in-app alert is the delivery", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await proposalFor();
    await flushAlerts({ mode: MODE });
    expect((await jobs())[0]).toMatchObject({ status: "skipped", channel: "in_app" });
    expect(log.mock.calls.some(([line]) => String(line).includes("alert.skipped"))).toBe(true);
    log.mockRestore();
  });

  it("does not WhatsApp an NGO that has not opted in; email is used instead", async () => {
    stub({ ...WA, ...SMTP });
    const whatsapp = vi.fn(),
      email = vi.fn().mockResolvedValue();
    setTransports({ whatsapp, email });
    await proposalFor({ optIn: false });
    await flushAlerts({ mode: MODE });
    expect(whatsapp).not.toHaveBeenCalled();
    expect(email.mock.calls[0][0]).toMatchObject({ to: "shelter-a@example.org" });
    expect(email.mock.calls[0][0].text).toContain("Paneer and rice");
    expect((await jobs())[0]).toMatchObject({ status: "sent", channel: "email" });
  });

  it("retries WhatsApp, then falls back to email, then dead-letters when every channel fails", async () => {
    stub({ ...WA, ...SMTP });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const whatsapp = vi.fn().mockRejectedValue(Error("WhatsApp down"));
    const email = vi.fn().mockRejectedValue(Error("SMTP down"));
    setTransports({ whatsapp, email });
    await proposalFor();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await flushAlerts({ mode: MODE });
      await makeDue();
    }
    expect(whatsapp).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    // The fallback is immediate: the same run moves on to email after the last WhatsApp failure.
    let [job] = await jobs();
    expect(job).toMatchObject({ status: "pending", channel: "email", attempts: 1, payload: { tried: ["whatsapp"] } });
    expect(email).toHaveBeenCalledTimes(1);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await flushAlerts({ mode: MODE });
      await makeDue();
    }
    expect(email).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    [job] = await jobs();
    expect(job).toMatchObject({ status: "dead", channel: "email", error: "SMTP down" });
    expect(await flushAlerts({ mode: MODE })).toBe(0); // dead jobs are never retried
    log.mockRestore();
  });

  it("skips a proposal that was answered before the alert went out", async () => {
    stub(WA);
    const whatsapp = vi.fn();
    setTransports({ whatsapp });
    const { w, alloc } = await proposalFor();
    await R.recipientDecision(
      makeCtx(MODE, { type: "user", role: "ngo", orgId: w.A.id, label: "A" }),
      alloc.id,
      "accept",
    );
    await flushAlerts({ mode: MODE, limit: 10 });
    expect(whatsapp).not.toHaveBeenCalled();
    const proposal = (await jobs()).find((j) => j.kind === "alert.proposal");
    expect(proposal).toMatchObject({ status: "skipped", error: "No longer applies" });
  });

  it("never queues alerts for the public demo", async () => {
    const values = vi.fn();
    const { queueAlert } = await import("@/server/messaging");
    await queueAlert({ insert: () => ({ values }) }, { mode: "demo" }, { kind: "proposal", allocationId: "x" });
    expect(values).not.toHaveBeenCalled();
  });
});
it("uses email immediately for a short-lived proposal and skips expired ones", async () => {
  stub({ ...WA, ...SMTP });
  const whatsapp = vi.fn().mockRejectedValue(Error("offline")),
    email = vi.fn().mockResolvedValue();
  setTransports({ whatsapp, email });
  const { alloc } = await proposalFor();
  await db
    .update(s.allocations)
    .set({ reservedUntil: new Date(Date.now() + 90000) })
    .where(eq(s.allocations.id, alloc.id));
  await flushAlerts({ mode: MODE });
  expect(email).toHaveBeenCalledTimes(1);
  await cleanTest();
  const other = await proposalFor();
  await db
    .update(s.allocations)
    .set({ reservedUntil: new Date(Date.now() - 1000) })
    .where(eq(s.allocations.id, other.alloc.id));
  await flushAlerts({ mode: MODE });
  expect(email).toHaveBeenCalledTimes(1);
  expect(whatsapp).toHaveBeenCalledTimes(1);
});
