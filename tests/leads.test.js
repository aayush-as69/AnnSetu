// Quick reports without an account: validation, honeypot, rate limits, and the admin queue
// that converts a report into a pending donor and a draft donation, or dismisses it.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { makeCtx } from "@/server/core";
import { resetRateLimits } from "@/server/ratelimit";
import { createLead, listLeads, convertLead, dismissLead } from "@/server/leads";
import { MODE, cleanTest } from "./helpers";

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterAll(cleanTest);

let adminUser;
beforeEach(async () => {
  [adminUser] = await db
    .insert(s.users)
    .values({ mode: MODE, email: `admin-${Date.now()}@example.org`, name: "Test admin", role: "admin" })
    .returning();
});
const admin = () => makeCtx(MODE, { type: "user", id: adminUser.id, role: "admin", label: "Test admin" });
const report = (o = {}) => ({
  phone: "+1 555 010 0142",
  name: "Meera",
  lat: 28.47,
  lng: 77.51,
  area: "Alpha 1",
  address: "Community hall gate",
  meals: 40,
  readyBy: new Date(Date.now() + 3600e3).toISOString(),
  note: "Rice and dal, covered",
  ...o,
});

describe("quick reports", () => {
  it("stores a valid report and shows it in the admin queue", async () => {
    const { id } = await createLead({ mode: MODE, ip: "ip-1", input: report() });
    const [row] = await listLeads({ mode: MODE });
    expect(row).toMatchObject({ id, phone: "15550100142", meals: 40, status: "new", area: "Alpha 1" });
    const notes = await db.select().from(s.notifications).where(eq(s.notifications.mode, MODE));
    expect(notes.some((n) => n.role === "admin" && /quick report/i.test(n.message))).toBe(true);
  });

  it("rejects bad input with field errors", async () => {
    await expect(createLead({ mode: MODE, ip: "ip-1", input: report({ phone: "12345678" }) })).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: ["phone"] })],
    });
    await expect(createLead({ mode: MODE, ip: "ip-1", input: report({ meals: 2 }) })).rejects.toThrow(/5 meals/);
    await expect(
      createLead({ mode: MODE, ip: "ip-1", input: report({ readyBy: new Date(Date.now() - 86400e3).toISOString() }) }),
    ).rejects.toThrow(/next two days/);
  });

  it("silently drops reports that fill the honeypot", async () => {
    expect(await createLead({ mode: MODE, ip: "ip-1", input: report({ website: "http://spam.example" }) })).toEqual({
      ok: true,
      id: null,
    });
    expect(await listLeads({ mode: MODE })).toEqual([]);
  });

  it("limits reports per phone and per client IP", async () => {
    for (let i = 0; i < 3; i++) await createLead({ mode: MODE, ip: `ip-${i}`, input: report() });
    await expect(createLead({ mode: MODE, ip: "ip-9", input: report() })).rejects.toMatchObject({ status: 429 });
    for (let i = 0; i < 5; i++)
      await createLead({ mode: MODE, ip: "same-ip", input: report({ phone: `+1 555 010 01${10 + i}` }) });
    await expect(
      createLead({ mode: MODE, ip: "same-ip", input: report({ phone: "+1 555 010 0199" }) }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("converts a report into a pending donor and a draft donation, exactly once", async () => {
    const { id } = await createLead({ mode: MODE, ip: "ip-1", input: report() });
    const out = await convertLead(admin(), id);
    const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, out.orgId));
    expect(org).toMatchObject({
      kind: "donor",
      verification: "pending",
      phone: "15550100142",
      name: "Meera",
      lat: 28.47,
    });
    const [d] = await db.select().from(s.donations).where(eq(s.donations.id, out.donationId));
    expect(d).toMatchObject({
      state: "DRAFT",
      mealsTotal: 40,
      donorOrgId: org.id,
      pickupLat: 28.47,
      pickupPrecise: true,
      itemsDescription: "Rice and dal, covered",
    });
    await expect(convertLead(admin(), id)).rejects.toMatchObject({ status: 409 });
    await expect(dismissLead(admin(), id)).rejects.toMatchObject({ status: 409 });
    expect((await listLeads({ mode: MODE }, { status: "converted" }))[0]).toMatchObject({
      convertedDonationId: d.id,
      decidedBy: "Test admin",
    });
  });

  it("dismisses a report", async () => {
    const { id } = await createLead({ mode: MODE, ip: "ip-1", input: report() });
    await dismissLead(admin(), id, "Duplicate");
    expect(await listLeads({ mode: MODE })).toEqual([]);
    expect(await listLeads({ mode: MODE }, { status: "dismissed" })).toHaveLength(1);
  });
});
