// Contact messages live in their own table; the audit log only records that one arrived; and
// messages and quick reports are deleted after 180 days.
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { eq, and, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import { dispatch } from "@/server/routes";
import { applyRetention, RETENTION_DAYS } from "@/server/retention";
import { resetRateLimits } from "@/server/ratelimit";
import { PAGES } from "@/lib/content";
import { cleanTest } from "./helpers";

const mark = `privacy-${Date.now()}@example.org`;
const cleanLive = async () => {
  await db.delete(s.contactMessages).where(eq(s.contactMessages.email, mark));
  await db
    .delete(s.auditLogs)
    .where(
      and(
        eq(s.auditLogs.mode, "live"),
        eq(s.auditLogs.action, "contact.received"),
        sql`${s.auditLogs.createdAt} > now() - interval '1 hour'`,
      ),
    );
};
beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
  await cleanLive();
});
afterAll(async () => {
  await cleanTest();
  await cleanLive();
});

describe("contact messages", () => {
  it("are stored outside the audit log, which records only their arrival", async () => {
    const body = {
      name: "Asha Verma",
      email: mark,
      kind: "NGO",
      message: "We run a night shelter and would like to join.",
    };
    const req = new NextRequest("http://localhost/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(body),
    });
    expect((await dispatch("POST", ["contact"], req)).status).toBe(200);
    const [m] = await db.select().from(s.contactMessages).where(eq(s.contactMessages.email, mark));
    expect(m).toMatchObject({ name: "Asha Verma", message: body.message, mode: "live" });
    const [entry] = await db
      .select()
      .from(s.auditLogs)
      .where(and(eq(s.auditLogs.action, "contact.received"), eq(s.auditLogs.resourceId, m.id)));
    expect(entry.details).toEqual({});
    expect(JSON.stringify(entry)).not.toMatch(/Asha|night shelter|privacy-/);
    const legacy = await db.select().from(s.auditLogs).where(eq(s.auditLogs.action, "contact.message"));
    expect(legacy).toEqual([]); // migration 0005 moved old ones out
  });
});

describe("retention", () => {
  it("deletes messages and quick reports older than 180 days and keeps newer ones", async () => {
    const old = new Date(Date.now() - (RETENTION_DAYS + 1) * 86400000);
    const recent = new Date(Date.now() - (RETENTION_DAYS - 1) * 86400000);
    await db.insert(s.contactMessages).values([
      { mode: "live", name: "Old", email: mark, message: "old message", createdAt: old },
      { mode: "live", name: "Recent", email: mark, message: "recent message", createdAt: recent },
    ]);
    await db.insert(s.leads).values([
      { mode: "test", phone: "15550100100", lat: 28.4, lng: 77.5, meals: 10, readyBy: old, createdAt: old },
      { mode: "test", phone: "15550100101", lat: 28.4, lng: 77.5, meals: 10, readyBy: recent, createdAt: recent },
    ]);
    const out = await applyRetention();
    expect(out.contactMessages).toBeGreaterThanOrEqual(1);
    expect(out.leads).toBeGreaterThanOrEqual(1);
    expect(
      (await db.select().from(s.contactMessages).where(eq(s.contactMessages.email, mark))).map((m) => m.name),
    ).toEqual(["Recent"]);
    expect((await db.select().from(s.leads).where(eq(s.leads.mode, "test"))).map((l) => l.phone)).toEqual([
      "15550100101",
    ]);
  });

  it("is described on the privacy page as it is implemented, marked pending legal review", () => {
    const text = Object.fromEntries(PAGES.privacy.sections)["Data retention (pending legal review)"];
    expect(text).toMatch(/180 days/);
    expect(text).toMatch(/12 hours/);
    expect(text).toMatch(/24 hours/);
    expect(text).toMatch(/not yet been reviewed by a lawyer/);
  });
});
