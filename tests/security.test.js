// Security headers, cross-site and oversized-upload refusals, and the nightly session purge.
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import * as s from "@/db/schema";
import { proxy } from "@/proxy";
import { buildCsp, isDynamicPage } from "@/lib/csp";
import { dispatch, COOKIE } from "@/server/routes";
import { createSession } from "@/server/auth";
import { purgeExpiredSessions } from "@/server/housekeeping";
import { resetRateLimits } from "@/server/ratelimit";
import { MODE, cleanTest } from "./helpers";

beforeEach(async () => {
  await cleanTest();
  resetRateLimits();
});
afterAll(async () => {
  await cleanTest();
  vi.unstubAllEnvs();
});

async function userSession(role = "donor") {
  const [u] = await db
    .insert(s.users)
    .values({ mode: MODE, email: `sec-${Math.random().toString(36).slice(2)}@example.org`, name: "Sec", role })
    .returning();
  return { u, cookie: `${COOKIE}=${(await createSession(u.id, MODE)).token}` };
}

describe("Content-Security-Policy and HSTS", () => {
  it("gives dynamic pages a fresh nonce with strict-dynamic and passes it to Next", () => {
    const a = proxy(new NextRequest("http://localhost/ngo/review"));
    const b = proxy(new NextRequest("http://localhost/ngo/review"));
    const csp = a.headers.get("content-security-policy");
    const nonce = csp.match(/'nonce-([^']+)'/)[1];
    expect(csp).toContain("'strict-dynamic'");
    expect(b.headers.get("content-security-policy")).not.toContain(nonce); // per request
    expect(a.headers.get("x-middleware-request-content-security-policy")).toContain(`'nonce-${nonce}'`);
    expect(csp).toMatch(/object-src 'none'/);
    expect(csp).toMatch(/frame-ancestors 'none'/);
    expect(csp).toMatch(/img-src 'self' data: blob: https:\/\/tile\.openstreetmap\.org/);
    expect(csp).toMatch(/connect-src 'self'/);
  });

  it("keeps prerendered pages working without a nonce, and locks down the API", () => {
    expect(isDynamicPage("/")).toBe(false);
    expect(isDynamicPage("/report")).toBe(false);
    expect(isDynamicPage("/admin")).toBe(true);
    expect(isDynamicPage("/a/token")).toBe(true);
    expect(isDynamicPage("/mapping")).toBe(false);
    const home = proxy(new NextRequest("http://localhost/")).headers.get("content-security-policy");
    expect(home).not.toContain("nonce-");
    expect(home).toContain("script-src 'self' 'unsafe-inline'");
    expect(proxy(new NextRequest("http://localhost/api/donations")).headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(proxy(new NextRequest("http://localhost/api/files/x.pdf")).headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self'",
    );
  });

  it("adds the storage domain to img-src and frame-src when a bucket is configured", () => {
    const csp = buildCsp({ nonce: "n", storage: "https://acct.r2.cloudflarestorage.com", dev: false });
    expect(csp).toMatch(/img-src [^;]*https:\/\/acct\.r2\.cloudflarestorage\.com/);
    expect(csp).toMatch(/frame-src 'self' https:\/\/acct\.r2\.cloudflarestorage\.com/);
    expect(csp).not.toContain("unsafe-eval");
  });

  it("sends HSTS in production only", () => {
    vi.stubEnv("ANNSETU_ENV", "local");
    expect(proxy(new NextRequest("http://localhost/")).headers.get("strict-transport-security")).toBeNull();
    vi.stubEnv("ANNSETU_ENV", "production");
    expect(proxy(new NextRequest("http://localhost/")).headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    vi.unstubAllEnvs();
  });
});

describe("request checks", () => {
  it("refuses cross-site writes by Sec-Fetch-Site even without an Origin header", async () => {
    const { cookie } = await userSession("ngo");
    const req = (site) =>
      new NextRequest("http://localhost/api/ngo/recurring", {
        method: "POST",
        headers: {
          cookie,
          "content-type": "application/json",
          host: "localhost",
          ...(site ? { "sec-fetch-site": site } : {}),
        },
        body: "{}",
      });
    for (const site of ["cross-site", "same-site"]) {
      const res = await dispatch("POST", ["ngo", "recurring"], req(site));
      expect(res.status, site).toBe(403);
    }
    expect((await dispatch("POST", ["ngo", "recurring"], req("same-origin"))).status).not.toBe(403);
  });

  it("rejects a 50 MB upload from its Content-Length without reading the body", async () => {
    const { cookie } = await userSession("donor");
    let pulled = 0;
    const body = new ReadableStream({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const req = new NextRequest("http://localhost/api/uploads", {
      method: "POST",
      headers: {
        cookie,
        host: "localhost",
        "content-length": String(50 * 1024 * 1024),
        "content-type": "multipart/form-data; boundary=x",
      },
      body,
      duplex: "half",
    });
    const res = await dispatch("POST", ["uploads"], req);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThanOrEqual(1); // the stream may prefetch one chunk, never the 50 MB
    const noLength = new NextRequest("http://localhost/api/uploads", {
      method: "POST",
      headers: { cookie, host: "localhost" },
      body: new ReadableStream({
        start(c) {
          c.close();
        },
      }),
      duplex: "half",
    });
    noLength.headers.delete("content-length");
    expect((await dispatch("POST", ["uploads"], noLength)).status).toBe(411);
  });
});

describe("session purge", () => {
  it("deletes expired sessions and spent reset tokens once per IST day", async () => {
    const { u } = await userSession("donor");
    await db
      .insert(s.sessions)
      .values({ id: `old-${Date.now()}`, userId: u.id, mode: MODE, expiresAt: new Date(Date.now() - 1000) });
    await db.insert(s.passwordResets).values({ userId: u.id, tokenHash: "x", expiresAt: new Date(Date.now() - 1000) });
    const now = new Date();
    const out = await purgeExpiredSessions({ now, force: true });
    expect(out.sessions).toBeGreaterThanOrEqual(1);
    expect(out.passwordResets).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(s.sessions).where(eq(s.sessions.userId, u.id))).length).toBe(1); // the live one stays
    expect(await purgeExpiredSessions({ now })).toMatchObject({ skipped: "already ran today" });
  });
});
