// Regression tests for the December 2026 code review: reset links, demo/live separation, shared
// rate-limit buckets, receipts and exports past one page, upload ownership on edits, request
// size, reset-token reuse, the Secure cookie, liveness, open-month statements, Origin: null and
// public local-mode configuration.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import * as R from "@/server/rescue";
import { dispatch, COOKIE, devResetLinks, secureCookie, MAX_JSON_BYTES } from "@/server/routes";
import { createSession, createPasswordReset, consumePasswordReset, hashPassword } from "@/server/auth";
import { limitClient, resetRateLimits } from "@/server/ratelimit";
import { deploymentWarnings, publicLocalProblems, tokenSecret } from "@/server/config";
import { GET as live } from "@/app/api/health/live/route";
import { MODE, cleanTest, mkWorld, donorCtx, goodDonation } from "./helpers";

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await cleanTest();
});

async function sessionFor(role, extra = {}) {
  const [u] = await db
    .insert(s.users)
    .values({
      mode: MODE,
      email: `rv-${Math.random().toString(36).slice(2)}@example.org`,
      name: "Reviewer",
      role,
      ...extra,
    })
    .returning();
  return { u, cookie: `${COOKIE}=${(await createSession(u.id, MODE)).token}` };
}
const call = (method, path, { cookie, body, headers = {}, url } = {}) =>
  dispatch(
    method,
    path.split("/").filter(Boolean),
    new NextRequest(url || `http://localhost/api/${path}`, {
      method,
      headers: {
        host: new URL(url || "http://localhost").host,
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

describe("password reset links", () => {
  const req = (url) => new NextRequest(url, { method: "POST" });
  it("are shown only with DEV_RESET_LINKS=true, outside production, for localhost", () => {
    expect(devResetLinks(req("http://localhost/api/auth/forgot"), { ANNSETU_ENV: "local" })).toBe(false);
    expect(
      devResetLinks(req("http://localhost/api/auth/forgot"), { ANNSETU_ENV: "local", DEV_RESET_LINKS: "true" }),
    ).toBe(true);
    expect(
      devResetLinks(req("https://annsetu.example.org/api/auth/forgot"), {
        ANNSETU_ENV: "local",
        DEV_RESET_LINKS: "true",
      }),
    ).toBe(false);
    expect(
      devResetLinks(req("http://localhost/api/auth/forgot"), { ANNSETU_ENV: "production", DEV_RESET_LINKS: "true" }),
    ).toBe(false);
  });

  it("never come back from /auth/forgot in local mode without the flag", async () => {
    vi.stubEnv("DEV_RESET_LINKS", "");
    const email = `reset-${Date.now()}@example.org`;
    await db
      .insert(s.users)
      .values({ mode: "live", email, name: "R", role: "donor", passwordHash: await hashPassword("LocalTestOnly42!") });
    try {
      const res = await call("POST", "auth/forgot", { body: { email }, headers: { "sec-fetch-site": "same-origin" } });
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.devResetLink).toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/token=/);
    } finally {
      await db.delete(s.users).where(and(eq(s.users.mode, "live"), eq(s.users.email, email)));
      vi.unstubAllEnvs();
    }
  });

  it("stop working once a newer link is issued or another one is used", async () => {
    const email = `tokens-${Date.now()}@example.org`;
    await db
      .insert(s.users)
      .values({ mode: MODE, email, name: "T", role: "donor", passwordHash: await hashPassword("LocalTestOnly42!") });
    const first = await createPasswordReset(email, MODE);
    const second = await createPasswordReset(email, MODE);
    await expect(consumePasswordReset(first, "AnotherPassword42!")).rejects.toMatchObject({ code: "RESET_INVALID" });
    const third = await createPasswordReset(email, MODE);
    await expect(consumePasswordReset(second, "AnotherPassword42!")).rejects.toMatchObject({ code: "RESET_INVALID" });
    await consumePasswordReset(third, "AnotherPassword42!");
    await expect(consumePasswordReset(third, "YetAnotherPass42!")).rejects.toMatchObject({ code: "RESET_INVALID" });
  });
});

describe("contact messages", () => {
  it("are scoped to the admin's mode, so a demo admin never sees or edits live messages", async () => {
    const { cookie } = await sessionFor("admin");
    const [liveMsg] = await db
      .insert(s.contactMessages)
      .values({ mode: "live", name: "Real person", email: "real@example.org", message: "A real enquiry message" })
      .returning();
    await db
      .insert(s.contactMessages)
      .values({ mode: MODE, name: "Test", email: "t@example.org", message: "A test-mode message" });
    try {
      const res = await call("GET", "admin/messages", { cookie });
      const { items } = await res.json();
      expect(items.map((m) => m.mode)).toEqual([MODE]);
      const handled = await call("POST", `admin/messages/${liveMsg.id}/handled`, {
        cookie,
        body: {},
        headers: { "sec-fetch-site": "same-origin" },
      });
      expect(handled.status).toBe(404);
      const [after] = await db.select().from(s.contactMessages).where(eq(s.contactMessages.id, liveMsg.id));
      expect(after.handledAt).toBeNull();
    } finally {
      await db.delete(s.contactMessages).where(eq(s.contactMessages.id, liveMsg.id));
    }
  });
});

describe("anonymous rate limits", () => {
  it("use a per-client bucket when the address is known and a site-wide ceiling when it is not", () => {
    for (let i = 0; i < 5; i++) limitClient("203.0.113.5", "t", 5, 60000, 50);
    expect(() => limitClient("203.0.113.5", "t", 5, 60000, 50)).toThrow(/Too many/);
    expect(() => limitClient("198.51.100.7", "t", 5, 60000, 50)).not.toThrow(); // another visitor is unaffected
    for (let i = 0; i < 50; i++) limitClient("direct", "t", 5, 60000, 50); // unknown addresses: 50, not 5
    expect(() => limitClient("direct", "t", 5, 60000, 50)).toThrow(/Too many/);
  });

  it("warns at startup when a public or production deployment trusts no proxy", () => {
    expect(deploymentWarnings({ ANNSETU_ENV: "local" })).toEqual([]);
    expect(deploymentWarnings({ ANNSETU_ENV: "local", APP_URL: "https://demo.example.org" })[0]).toMatch(
      /TRUSTED_PROXY_COUNT/,
    );
    expect(deploymentWarnings({ ANNSETU_ENV: "production", TRUSTED_PROXY_COUNT: "1" })).toEqual([]);
  });
});

describe("receipts and exports", () => {
  it("find a receipt older than the first page and export every row", async () => {
    const w = await mkWorld({ demandA: 0, demandB: 0 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 150 }));
    const base = Date.parse("2026-11-01T06:00:00Z");
    const rows = await db
      .insert(s.allocations)
      .values(
        Array.from({ length: 60 }, (_, i) => ({
          mode: MODE,
          donationId: d.id,
          recipientOrgId: w.A.id,
          meals: 2,
          pickedMeals: 2,
          acceptedMeals: 2,
          rejectedMeals: 0,
          state: "COMPLETED",
          receiptNo: `AS-TEST-${String(i).padStart(3, "0")}`,
          correlationId: "review-test",
          createdAt: new Date(base + i * 60000),
          completedAt: new Date(base + i * 60000),
        })),
      )
      .returning({ id: s.allocations.id });
    const [owner] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `donor-${Date.now()}@example.org`, name: "Donor", role: "donor", orgId: w.donor.id })
      .returning();
    const cookie = `${COOKIE}=${(await createSession(owner.id, MODE)).token}`;
    const oldest = rows[0].id;
    const receipt = await call("GET", `receipts/${oldest}`, { cookie });
    expect(receipt.status).toBe(200);
    expect(receipt.headers.get("content-type")).toMatch(/pdf/);
    const csv = await (await call("GET", "reports", { cookie, url: "http://localhost/api/reports?format=csv" })).text();
    expect(csv.split("\n").filter((l) => l.includes("AS-TEST-")).length).toBe(60);
    const stranger = await sessionFor("donor");
    expect((await call("GET", `receipts/${oldest}`, { cookie: stranger.cookie })).status).toBe(404);
    await db.delete(s.allocations).where(
      inArray(
        s.allocations.id,
        rows.map((r) => r.id),
      ),
    );
  });
});

describe("donation photo on edit", () => {
  it("refuses another user's upload key", async () => {
    const w = await mkWorld();
    const [owner] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `own-${Date.now()}@example.org`, name: "Donor", role: "donor", orgId: w.donor.id })
      .returning();
    const cookie = `${COOKIE}=${(await createSession(owner.id, MODE)).token}`;
    const other = await sessionFor("donor");
    const key = "11111111-2222-4333-8444-555555555555.jpg";
    await db.insert(s.uploads).values({
      key,
      mode: MODE,
      ownerUserId: other.u.id,
      purpose: "donation_photo",
      contentType: "image/jpeg",
      bytes: 10,
    });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 50 }));
    const res = await call("POST", `donations/${d.id}/actions`, {
      cookie,
      body: { action: "update", patch: { photoKey: key } },
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(res.status).toBe(404);
    const [after] = await db.select().from(s.donations).where(eq(s.donations.id, d.id));
    expect(after.photoKey).toBeNull();
  });
});

describe("request checks", () => {
  it("refuses a JSON body over the size limit with 413", async () => {
    const { cookie } = await sessionFor("ngo");
    const big = JSON.stringify({ note: "x".repeat(MAX_JSON_BYTES + 10) });
    const res = await call("POST", "ngo/recurring", {
      cookie,
      body: big,
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(res.status).toBe(413);
  });

  it("answers Origin: null with 403, not 500", async () => {
    const { cookie } = await sessionFor("ngo");
    const res = await call("POST", "ngo/recurring", { cookie, body: {}, headers: { origin: "null" } });
    expect(res.status).toBe(403);
  });

  it("refuses the jobs endpoint without the right secret", async () => {
    const res = await call("POST", "internal/sweep", {
      body: { mode: "demo" },
      headers: { "x-cron-secret": "wrong-secret" },
    });
    expect(res.status).toBe(403);
  });
});

describe("session cookie", () => {
  const req = (url, headers = {}) => new NextRequest(url, { headers });
  it("is Secure on HTTPS in any mode, and only trusts X-Forwarded-Proto behind a trusted proxy", () => {
    expect(secureCookie(req("https://demo.example.org/api/auth/login"), { ANNSETU_ENV: "local" })).toBe(true);
    expect(secureCookie(req("http://localhost/api/auth/login"), { ANNSETU_ENV: "local" })).toBe(false);
    const proxied = req("http://app:3000/api/auth/login", { "x-forwarded-proto": "https" });
    expect(secureCookie(proxied, { ANNSETU_ENV: "local", TRUSTED_PROXY_COUNT: "1" })).toBe(true);
    expect(secureCookie(proxied, { ANNSETU_ENV: "local" })).toBe(false);
    expect(secureCookie(req("http://localhost/"), { ANNSETU_ENV: "production" })).toBe(true);
  });
});

describe("health and configuration", () => {
  it("keeps liveness at 200 when only business readiness fails", async () => {
    const res = await live();
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("ok");
  });

  it("refuses public local mode with development secrets", () => {
    const env = { ANNSETU_ENV: "local", APP_URL: "https://demo.example.org" };
    expect(publicLocalProblems(env).join(" ")).toMatch(/TOKEN_SECRET.*INTERNAL_CRON_SECRET/s);
    expect(publicLocalProblems({ ...env, TOKEN_SECRET: "x".repeat(32), INTERNAL_CRON_SECRET: "y".repeat(16) })).toEqual(
      [],
    );
    expect(publicLocalProblems({ ANNSETU_ENV: "local", APP_URL: "http://localhost:3000" })).toEqual([]);
    expect(
      publicLocalProblems({
        ...env,
        TOKEN_SECRET: "x".repeat(32),
        INTERNAL_CRON_SECRET: "y".repeat(16),
        DEV_RESET_LINKS: "true",
      })[0],
    ).toMatch(/DEV_RESET_LINKS/);
    vi.stubEnv("TOKEN_SECRET", "");
    vi.stubEnv("APP_URL", "https://demo.example.org");
    try {
      expect(() => tokenSecret()).toThrow(/public address/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("CSR statements", () => {
  it("refuses a month that has not ended", async () => {
    const w = await mkWorld();
    const [owner] = await db
      .insert(s.users)
      .values({ mode: MODE, email: `csr-${Date.now()}@example.org`, name: "Donor", role: "donor", orgId: w.donor.id })
      .returning();
    const cookie = `${COOKIE}=${(await createSession(owner.id, MODE)).token}`;
    const thisMonth = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
    const open = await call("GET", "csr", { cookie, url: `http://localhost/api/csr?month=${thisMonth}` });
    expect(open.status).toBe(400);
    expect((await open.json()).error.code).toBe("MONTH_OPEN");
    const closed = await call("GET", "csr", { cookie, url: "http://localhost/api/csr?month=2026-01" });
    expect(closed.status).toBe(200);
  });
});

describe("registration probing", () => {
  const emails = [];
  const cleanup = async () => {
    if (!emails.length) return;
    const ids = (
      await db
        .select({ id: s.users.id })
        .from(s.users)
        .where(and(eq(s.users.mode, "live"), inArray(s.users.email, emails)))
    ).map((r) => r.id);
    if (ids.length) {
      await db.delete(s.sessions).where(inArray(s.sessions.userId, ids));
      await db.delete(s.volunteers).where(inArray(s.volunteers.userId, ids));
      await db.delete(s.users).where(inArray(s.users.id, ids));
    }
  };
  const reg = (email, ip = "203.0.113.9") => {
    emails.push(email);
    return call("POST", "auth/register", {
      headers: { "x-forwarded-for": ip },
      body: { role: "volunteer", name: "Probe Tester", email, password: "a-long-password-1" },
    });
  };
  afterAll(cleanup);

  it("stops a client that keeps hitting emails that already have accounts", async () => {
    vi.stubEnv("TRUSTED_PROXY_COUNT", "1");
    try {
      const taken = `probe-taken-${Date.now()}@example.org`;
      expect((await reg(taken)).status).toBe(200);
      for (let i = 0; i < 5; i++) expect((await reg(taken)).status).toBe(409);
      // The sixth probe is refused before the lookup, even for a fresh address.
      expect((await reg(`fresh-${Date.now()}@example.org`)).status).toBe(429);
      // Another client is unaffected.
      expect((await reg(`other-${Date.now()}@example.org`, "198.51.100.4")).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
      await cleanup();
    }
  });

  it("caps registrations per client across different emails", async () => {
    vi.stubEnv("TRUSTED_PROXY_COUNT", "1");
    try {
      const stamp = Date.now();
      const codes = [];
      for (let i = 0; i < 11; i++) codes.push((await reg(`cap-${stamp}-${i}@example.org`, "192.0.2.77")).status);
      expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
      expect(codes[10]).toBe(429);
    } finally {
      vi.unstubAllEnvs();
      await cleanup();
    }
  });
});

describe("receipt numbers", () => {
  it("are unique within a mode", async () => {
    const w = await mkWorld({ demandA: 0, demandB: 0 });
    const d = await R.createDonation(donorCtx(w.donor), goodDonation({ mealsTotal: 50 }));
    const row = (receiptNo) => ({
      mode: MODE,
      donationId: d.id,
      recipientOrgId: w.A.id,
      meals: 2,
      state: "COMPLETED",
      receiptNo,
      correlationId: "receipt-unique",
    });
    await db.insert(s.allocations).values([row("AS-DUP-1"), row(null), row(null)]);
    await expect(db.insert(s.allocations).values(row("AS-DUP-1"))).rejects.toThrow();
  });

  it("use ten characters of the allocation id", () => {
    expect(R.receiptNumber("0f3a9c12-7b44-4d2e-9a10-55aa66bb77cc", new Date("2026-12-19T10:00:00Z"))).toBe(
      "AS-20261219-0F3A9C127B",
    );
  });
});
