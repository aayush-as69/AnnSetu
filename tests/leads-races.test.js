import { eq } from "drizzle-orm";
// Quick reports without an account: validation, honeypot, rate limits, and the admin queue
// that converts a report into a pending donor and a draft donation, or dismisses it.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import { makeCtx } from "@/server/core";
import { resetRateLimits } from "@/server/ratelimit";
import { createLead, convertLead } from "@/server/leads";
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
    .values({
      mode: MODE,
      email: `admin-${Date.now()}@example.org`,
      name: "Test admin",
      role: "admin",
    })
    .returning();
});
const admin = () =>
  makeCtx(MODE, {
    type: "user",
    id: adminUser.id,
    role: "admin",
    label: "Test admin",
  });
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

it("parallel handling leaves one draft", async () => {
  const { id } = await createLead({ mode: MODE, ip: "local", input: report() });
  const results = await Promise.allSettled([convertLead(admin(), id), convertLead(admin(), id)]);
  const count = async (t) => (await db.select().from(t).where(eq(t.mode, MODE))).length;
  const n = await count(s.donations);
  console.log(
    "CONVERSION",
    results.map((r) => r.status),
    n,
    await count(s.organizations),
  );
  expect(n).toBe(1);
});
import { contactLead, inviteLead } from "@/server/leads";
import { registerAccount } from "@/server/auth";
it("claims a converted draft exactly once without approving the donor", async () => {
  const { id } = await createLead({ mode: MODE, ip: "local", input: report() });
  await contactLead(admin(), id, "claimed");
  const { orgId } = await convertLead(admin(), id);
  const { code } = await inviteLead(admin(), id);
  const register = (email) =>
    registerAccount(
      { role: "donor", name: "Test donor", orgName: "Banquet", email, password: "LocalTestOnly42!", inviteCode: code },
      MODE,
    );
  const results = await Promise.allSettled([register("first@example.org"), register("second@example.org")]);
  expect(results.filter((r) => r.status === "fulfilled").map((r) => r.value.orgId)).toEqual([orgId]);
  const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, orgId));
  expect(org.verification).toBe("pending");
});
