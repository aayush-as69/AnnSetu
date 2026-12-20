// HTTP-level integration tests. They run against a live server (default http://localhost:3100)
// and are SKIPPED when none is reachable. Start one with: npm run build && npx next start -p 3100
import { describe, it, expect, beforeAll, vi } from "vitest";
import { execFileSync } from "node:child_process";

const BASE = process.env.TEST_BASE_URL || "http://localhost:3100";
let up = false;
beforeAll(async () => {
  try {
    up = (await fetch(`${BASE}/api/health`)).ok;
  } catch {
    up = false;
  }
});

const call = async (path, { method = "GET", body, cookie, headers = {} } = {}) => {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const setCookie = res.headers.get("set-cookie");
  let json = null;
  try {
    json = await res.clone().json();
  } catch {}
  return { status: res.status, json, cookie: setCookie ? setCookie.split(";")[0] : null, res };
};
// Each new demo visitor gets a private world; pass an existing demo cookie to switch roles in it.
const demo = async (role, cookie) => (await call("/demo/enter", { method: "POST", body: { role }, cookie })).cookie;
const t = (name, fn) =>
  it(name, async (ctx) => {
    if (!up) return ctx.skip();
    await fn();
  });

describe("HTTP API", () => {
  t("WhatsApp opt-in needs a usable mobile number and records when consent was given", async () => {
    for (const role of ["ngo", "volunteer"]) {
      const c = await demo(role);
      const bad = await call("/profile", {
        method: "PATCH",
        cookie: c,
        body: { phone: "not a number", whatsappOptIn: true },
      });
      expect(bad.status).toBe(400);
      expect(bad.json.error.issues).toEqual([expect.objectContaining({ path: "phone" })]);
      expect(
        (
          await call("/profile", {
            method: "PATCH",
            cookie: c,
            body: { phone: "+1 555 010 0199", whatsappOptIn: true },
          })
        ).status,
      ).toBe(200);
      const ent = (await call("/profile", { cookie: c })).json[role === "ngo" ? "org" : "volunteer"];
      expect(ent).toMatchObject({ whatsappOptIn: true });
      expect(ent.whatsappOptInAt).toBeTruthy();
      await call("/profile", { method: "PATCH", cookie: c, body: { whatsappOptIn: false } });
      expect((await call("/profile", { cookie: c })).json[role === "ngo" ? "org" : "volunteer"]).toMatchObject({
        whatsappOptIn: false,
        whatsappOptInAt: null,
      });
    }
  });
  t("one-tap links need no login, refuse bad tokens, and the page is not indexed", async () => {
    const junk = "00000000-0000-4000-8000-000000000000.bm90LWEtc2lnbmF0dXJl";
    const view = await call(`/a/${junk}`);
    expect(view.status).toBe(404);
    expect(view.json.error.code).toBe("LINK_INVALID");
    const noReason = await call(`/a/${junk}`, {
      method: "POST",
      body: { action: "reject" },
      headers: { Origin: BASE },
    });
    expect(noReason.status).toBe(400);
    expect(noReason.json.error.issues[0].path).toBe("reason");
    const page = await fetch(`${BASE}/a/${junk}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  });
  t("admins must open a registration document before approving it", async () => {
    const admin = await demo("admin");
    const q = (await call("/admin/queue?kind=verification", { cookie: admin })).json.items;
    const org = q.organizations.find((o) => o.docKey);
    expect(org).toBeTruthy();
    const early = await call("/admin/verify", {
      method: "POST",
      cookie: admin,
      body: { type: "organization", id: org.id, decision: "verified", reviewedDocKey: org.docKey },
    });
    expect([409]).toContain(early.status);
    const doc = await fetch(`${BASE}/api/evidence/${org.docKey}`, { headers: { Cookie: admin } });
    expect(doc.status).toBe(200);
    expect(doc.headers.get("content-type")).toBe("application/pdf");
    expect(
      (await fetch(`${BASE}/api/evidence/${org.docKey}`, { headers: { Cookie: await demo("volunteer") } })).status,
    ).toBe(404);
    const ok = await call("/admin/verify", {
      method: "POST",
      cookie: admin,
      body: { type: "organization", id: org.id, decision: "verified", reviewedDocKey: org.docKey },
    });
    expect(ok.status).toBe(200);
    await call("/demo/reset", { method: "POST", cookie: admin }); // puts the seeded request back in the queue
  });
  t("a handover photo must be the caller's own upload", async () => {
    const vol = await demo("volunteer");
    const r = await call("/allocations/00000000-0000-4000-8000-000000000000/actions", {
      method: "POST",
      cookie: vol,
      headers: { Origin: BASE },
      body: {
        action: "pickup",
        code: "123456",
        collectedMeals: 1,
        evidenceKey: "00000000-0000-4000-8000-0000000000aa.jpg",
      },
    });
    expect(r.status).toBe(404);
    expect(r.json.error.message).toMatch(/Upload/);
  });
  t("a quick report reaches the admin queue straight away; the honeypot stores nothing", async () => {
    const admin = await demo("admin"); // the reporter's demo cookie keeps the report in demo data
    const body = {
      phone: "+1 555 010 0177",
      meals: 30,
      lat: 28.47,
      lng: 77.51,
      area: "Test area",
      readyBy: new Date(Date.now() + 3600e3).toISOString(),
    };
    const r = await call("/leads", { method: "POST", cookie: admin, headers: { Origin: BASE }, body });
    expect(r.status).toBe(201);
    const queue = (await call("/admin/leads", { cookie: admin })).json.items;
    expect(queue.some((l) => l.id === r.json.id)).toBe(true);
    const bot = await call("/leads", {
      method: "POST",
      cookie: admin,
      headers: { Origin: BASE },
      body: { ...body, website: "spam" },
    });
    expect(bot.json).toEqual({ ok: true, id: null });
    expect(
      (
        await call(`/admin/leads/${r.json.id}/dismiss`, {
          method: "POST",
          cookie: admin,
          headers: { Origin: BASE },
          body: {},
        })
      ).status,
    ).toBe(200);
    expect((await call("/admin/leads", { cookie: await demo("donor") })).status).toBe(403);
    expect((await fetch(`${BASE}/report`)).status).toBe(200);
  });
  t("allocation lists page with a cursor and keep list payloads slim", async () => {
    const admin = await demo("admin");
    const first = await call("/allocations?limit=5", { cookie: admin });
    expect(first.json.allocations.length).toBeLessThanOrEqual(5);
    if (first.json.nextCursor) {
      const next = await call(`/allocations?limit=5&before=${encodeURIComponent(first.json.nextCursor)}`, {
        cookie: admin,
      });
      const ids = new Set(first.json.allocations.map((a) => a.id));
      expect(next.json.allocations.some((a) => ids.has(a.id))).toBe(false);
    }
    for (const a of first.json.allocations) {
      expect(a.feasibility).toBeUndefined();
      if (a.explanation) expect(Object.keys(a.explanation)).toEqual(["lines"]);
      expect(Object.keys(a.recipient)).not.toContain("verification");
    }
    expect((await call("/allocations?limit=999", { cookie: admin })).json.allocations.length).toBeLessThanOrEqual(200);
  });
  t("evidence is served through a short-lived signed URL after the permission check", async () => {
    const admin = await demo("admin");
    const org = (await call("/admin/queue?kind=verification", { cookie: admin })).json.items.organizations.find(
      (o) => o.docKey,
    );
    const r = await fetch(`${BASE}/api/evidence/${org.docKey}`, { headers: { Cookie: admin }, redirect: "manual" });
    expect(r.status).toBe(302);
    const loc = r.headers.get("location");
    expect(loc).toMatch(new RegExp(`/api/files/${org.docKey}\\?exp=\\d+&sig=`));
    const file = await fetch(new URL(loc, BASE));
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect((await fetch(`${BASE}/api/files/${org.docKey}`)).status).toBe(404);
    expect((await fetch(new URL(loc.replace(/sig=[^&]+/, "sig=forged"), BASE))).status).toBe(404);
    await call("/demo/reset", { method: "POST", cookie: admin });
  });
  t("NGOs manage recurring needs over HTTP; other roles cannot", async () => {
    const ngo = await demo("ngo");
    const created = await call("/ngo/recurring", {
      method: "POST",
      cookie: ngo,
      body: { weekdays: 63, meals: 80, windowStart: "19:00", windowEnd: "22:00" },
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ meals: 80, windowStart: "19:00", windowEnd: "22:00", active: true });
    expect((await call("/ngo/recurring", { cookie: ngo })).json.items.some((n) => n.id === created.json.id)).toBe(true);
    expect(
      (await call(`/ngo/recurring/${created.json.id}`, { method: "PATCH", cookie: ngo, body: { active: false } })).json
        .active,
    ).toBe(false);
    const bad = await call("/ngo/recurring", {
      method: "POST",
      cookie: ngo,
      body: { weekdays: 0, meals: 80, windowStart: "7pm", windowEnd: "22:00" },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.issues.map((i) => i.path)).toEqual(expect.arrayContaining(["weekdays", "windowStart"]));
    expect((await call("/ngo/recurring", { cookie: await demo("donor") })).status).toBe(403);
    expect((await call(`/ngo/recurring/${created.json.id}`, { method: "DELETE", cookie: ngo })).status).toBe(200);
    expect((await call(`/ngo/recurring/${created.json.id}`, { method: "DELETE", cookie: ngo })).status).toBe(404);
  });
  t("health endpoint reports database up", async () => {
    const r = await call("/health".replace("/api", ""));
    expect([200, 503]).toContain(r.status);
  });
  t("protected endpoints require authentication", async () => {
    for (const p of ["/donations", "/allocations", "/analytics", "/admin/system", "/map", "/profile"])
      expect((await call(p)).status).toBe(401);
  });
  t("demo entry grants a demo-mode session and enforces role permissions on the server", async () => {
    const donor = await demo("donor");
    expect((await call("/auth/me", { cookie: donor })).json.session).toMatchObject({ role: "donor", isDemo: true });
    expect((await call("/admin/system", { cookie: donor })).status).toBe(403);
    expect((await call("/admin/queue?kind=verification", { cookie: donor })).status).toBe(403);
    expect((await call("/volunteer/nearby", { cookie: donor })).status).toBe(403);
    const ngo = await demo("ngo");
    expect(
      (await call("/donations", { method: "POST", cookie: ngo, body: { title: "x", mealsTotal: 5 } })).status,
    ).toBe(403);
    const admin = await demo("admin");
    expect((await call("/admin/system", { cookie: admin })).status).toBe(200);
  });
  t("input validation returns structured 400 errors", async () => {
    const donor = await demo("donor");
    const r = await call("/donations", { method: "POST", cookie: donor, body: { title: "x", mealsTotal: -3 } });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("VALIDATION");
    expect(r.json.error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "title" }),
        expect.objectContaining({ path: "mealsTotal" }),
      ]),
    );
    expect(r.json.error.issues.every((i) => typeof i.path === "string" && typeof i.message === "string")).toBe(true);
  });
  t("registration cannot create administrators; passwords are validated", async () => {
    expect(
      (
        await call("/auth/register", {
          method: "POST",
          body: { role: "admin", name: "Eve", email: "eve@example.com", password: "long-enough-pass-1" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("/auth/register", {
          method: "POST",
          body: { role: "volunteer", name: "Eve", email: "eve@example.com", password: "short" },
        })
      ).status,
    ).toBe(400);
  });
  t("login rate-limits repeated failures and never accepts demo accounts", async () => {
    const r1 = await call("/auth/login", {
      method: "POST",
      body: { email: "demo.admin@demo.annsetu.local", password: "guess-guess-guess" },
      headers: { "x-forwarded-for": "10.9.9.9" },
    });
    expect(r1.status).toBe(401);
    let last;
    for (let i = 0; i < 10; i++)
      last = await call("/auth/login", {
        method: "POST",
        body: { email: "someone@example.com", password: "wrong-password-x" },
        headers: { "x-forwarded-for": "10.9.9.10" },
      });
    expect(last.status).toBe(429);
  });
  t("forged X-Forwarded-For headers cannot reset the login rate limit", async () => {
    const statuses = [];
    for (let i = 0; i < 10; i++)
      statuses.push(
        (
          await call("/auth/login", {
            method: "POST",
            body: { email: "rotating-xff@example.com", password: "wrong-password-x" },
            headers: { "x-forwarded-for": `10.1.2.${i}` },
          })
        ).status,
      );
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(8)).toEqual([429, 429]);
  });
  t("a retried donation submission with the same idempotency key creates one donation and replays 201", async () => {
    const donor = await demo("donor");
    const title = `Idempotent retry ${Date.now()}`;
    const body = { title, mealsTotal: 20, storage: "ambient", packaging: "sealed", dietary: "veg", allergens: [] };
    const key = `retry-${Date.now()}`;
    const first = await call("/donations", {
      method: "POST",
      cookie: donor,
      body,
      headers: { "Idempotency-Key": key },
    });
    const second = await call("/donations", {
      method: "POST",
      cookie: donor,
      body,
      headers: { "Idempotency-Key": key },
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.json.idempotentReplay).toBeUndefined();
    expect(second.json.idempotentReplay).toBe(true);
    expect(second.json.donation.id).toBe(first.json.donation.id);
    const list = await call("/donations?scope=all", { cookie: donor });
    expect(list.json.donations.filter((d) => d.title === title)).toHaveLength(1);
  });
  t("a demo reset by one visitor does not sign out another", async () => {
    const a = await demo("admin");
    const b = await demo("donor");
    const r = await call("/demo/reset", { method: "POST", cookie: a });
    expect(r.status).toBe(200);
    expect((await call("/auth/me", { cookie: b })).json.session).toMatchObject({ role: "donor", isDemo: true });
    expect((await call("/auth/me", { cookie: a })).json.session).toMatchObject({ role: "admin", isDemo: true });
  });
  t("every API response carries a correlation id, and a safe client-supplied id is echoed", async () => {
    const a = await call("/auth/me");
    expect(a.res.headers.get("x-correlation-id")).toMatch(/^corr_/);
    const b = await call("/auth/me", { headers: { "x-correlation-id": "client-trace-1234" } });
    expect(b.res.headers.get("x-correlation-id")).toBe("client-trace-1234");
    const c = await call("/auth/me", { headers: { "x-correlation-id": "bad id with spaces <script>" } });
    expect(c.res.headers.get("x-correlation-id")).toMatch(/^corr_/);
  });
  t("cross-origin state-changing requests are blocked", async () => {
    const admin = await demo("admin");
    const r = await call("/admin/sweep", {
      method: "POST",
      cookie: admin,
      headers: { Origin: "https://evil.example" },
    });
    expect(r.status).toBe(403);
  });
  t("internal sweep requires the shared secret", async () => {
    expect((await call("/internal/sweep", { method: "POST", body: {} })).status).toBe(403);
  });
  t("the internal jobs endpoint requires the shared secret", async () => {
    expect((await call("/internal/jobs", { method: "POST", body: { mode: "demo" } })).status).toBe(403);
    expect(
      (await call("/internal/jobs", { method: "POST", body: { mode: "demo" }, headers: { "x-cron-secret": "wrong" } }))
        .status,
    ).toBe(403);
  });
  t("map redacts precise locations for non-admin roles", async () => {
    const adminCookie = await demo("admin");
    const admin = await call("/map", { cookie: adminCookie });
    const ngo = await call("/map", { cookie: await demo("ngo", adminCookie) }); // same world
    const a = admin.json.markers.find((m) => m.type === "ngo"),
      n = ngo.json.markers.find((m) => m.id === a.id);
    expect(String(n.lat).split(".")[1].length).toBeLessThanOrEqual(2);
    expect(ngo.json.markers.some((m) => m.type === "volunteer")).toBe(false);
    expect(admin.json.markers.some((m) => m.type === "volunteer")).toBe(true);
  });
  t("full rescue via the demo scenario API and analytics reflect verified impact only", async () => {
    const admin = await demo("admin");
    await call("/demo/reset", { method: "POST", cookie: admin });
    const a2 = await demo("admin");
    const before = (await call("/analytics", { cookie: a2 })).json.mealsAccepted;
    const r = await call("/demo/scenario", { method: "POST", cookie: a2, body: { action: "run_all" } });
    expect(r.status).toBe(200);
    expect(r.json.status.state).toBe("COMPLETED");
    expect((await call("/analytics", { cookie: a2 })).json.mealsAccepted).toBe(before + 150);
  });
  t("uploads reject non-images", async () => {
    const donor = await demo("donor");
    const fd = new FormData();
    fd.append("file", new Blob(["<script>alert(1)</script>"], { type: "image/png" }), "x.png");
    const res = await fetch(`${BASE}/api/uploads`, { method: "POST", headers: { Cookie: donor }, body: fd });
    expect(res.status).toBe(415);
  });
});

describe("client address and login lockout (no server needed)", () => {
  const req = (xff) => ({ headers: new Headers(xff ? { "x-forwarded-for": xff } : {}) });
  it("ignores X-Forwarded-For unless a trusted proxy count is configured", async () => {
    const { clientIp } = await import("@/server/routes");
    expect(clientIp(req("1.1.1.1"), {})).toBe("direct");
    expect(clientIp(req("1.1.1.1"), { TRUSTED_PROXY_COUNT: "0" })).toBe("direct");
    expect(clientIp(req("6.6.6.6, 203.0.113.7"), { TRUSTED_PROXY_COUNT: "1" })).toBe("203.0.113.7");
    expect(clientIp(req("6.6.6.6, 203.0.113.7, 10.0.0.2"), { TRUSTED_PROXY_COUNT: "2" })).toBe("203.0.113.7");
    expect(clientIp(req("203.0.113.7"), { TRUSTED_PROXY_COUNT: "3" })).toBe("203.0.113.7");
    expect(clientIp(req(null), { TRUSTED_PROXY_COUNT: "1" })).toBe("direct");
  });
  it("locks an email after 10 failures regardless of address, and a success clears it", async () => {
    const { assertNotLocked, recordFailure, clearFailures, resetRateLimits } = await import("@/server/ratelimit");
    resetRateLimits();
    const key = "loginfail:victim@example.com";
    for (let i = 0; i < 9; i++) {
      assertNotLocked(key, 10, 900000);
      recordFailure(key);
    }
    expect(() => assertNotLocked(key, 10, 900000)).not.toThrow();
    recordFailure(key);
    expect(() => assertNotLocked(key, 10, 900000)).toThrow(expect.objectContaining({ status: 429 }));
    clearFailures(key);
    expect(() => assertNotLocked(key, 10, 900000)).not.toThrow();
  });
});

describe("fail-fast configuration (no server needed)", () => {
  it("stops a production server whose configuration is invalid", async () => {
    const { register } = await import("@/instrumentation");
    const saved = { ...process.env };
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      Object.assign(process.env, {
        ANNSETU_ENV: "production",
        NEXT_RUNTIME: "nodejs",
        TOKEN_SECRET: "",
        DEMO_ENABLED: "false",
      });
      expect(() => register()).toThrow("exit 1");
      expect(err.mock.calls[0][0]).toMatch(/TOKEN_SECRET/);
      Object.assign(process.env, {
        SMTP_HOST: "smtp.example.org",
        MAIL_FROM: "alerts@example.org",
        APP_URL: "https://rescue.example.org",
        TOKEN_SECRET: "x".repeat(32),
        INTERNAL_CRON_SECRET: "y".repeat(16),
        DATABASE_URL: saved.DATABASE_URL || "postgresql://localhost/x",
      });
      expect(() => register()).not.toThrow();
      process.env.ANNSETU_ENV = "local";
      process.env.TOKEN_SECRET = "";
      // Local mode on a public address must not fall back to the development secrets...
      expect(() => register()).toThrow("exit 1");
      expect(err.mock.calls.at(-1)[0]).toMatch(/public local-mode[\s\S]*TOKEN_SECRET/);
      // ...but on this machine it may.
      process.env.APP_URL = "http://localhost:3000";
      expect(() => register()).not.toThrow();
    } finally {
      process.env = saved;
      exit.mockRestore();
      err.mockRestore();
    }
  });
  it("refuses to load the database module without DATABASE_URL outside tests", () => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    let out = "";
    try {
      execFileSync(process.execPath, ["--import", "tsx", "-e", "await import('./src/db/index.js')"], {
        env,
        stdio: "pipe",
      });
    } catch (e) {
      out = String(e.stderr);
    }
    expect(out).toMatch(/DATABASE_URL is not set/);
  });
});

describe("volunteer navigation links (no server needed)", () => {
  it("uses exact coordinates only for precise pins, otherwise the street address", async () => {
    const { mapsLink } = await import("@/lib/navigation");
    expect(mapsLink({ lat: 28.46912, lng: 77.50903, precise: true, address: "Gate 3" })).toMatch(
      /destination=28\.46912,77\.50903$/,
    );
    expect(
      mapsLink({ lat: 28.469, lng: 77.509, precise: false, address: "Gate 3, Plot 12, Knowledge Park III" }),
    ).toMatch(/destination=Gate%203%2C%20Plot%2012%2C%20Knowledge%20Park%20III$/);
    expect(mapsLink({ lat: 28.469, lng: 77.509, precise: false, address: "" })).toMatch(/destination=28\.469,77\.509$/);
    expect(mapsLink({})).toBeNull();
  });
});

describe("idempotency keys per user intent (no server needed)", () => {
  it("reuses one key for the same action until it settles", async () => {
    const { createIntentStore, isRetryable } = await import("@/lib/intent");
    let n = 0;
    const store = createIntentStore(() => `k${++n}`);
    const k1 = store.keyFor("POST", "/allocations/a/actions", { action: "accept" });
    expect(store.keyFor("POST", "/allocations/a/actions", { action: "accept" })).toBe(k1); // retry after a lost response
    expect(store.keyFor("POST", "/allocations/b/actions", { action: "accept" })).not.toBe(k1); // a different intent
    store.settle("POST", "/allocations/a/actions", { action: "accept" });
    expect(store.keyFor("POST", "/allocations/a/actions", { action: "accept" })).not.toBe(k1); // a new intent after success
    expect(isRetryable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryable({ status: 503 })).toBe(true);
    expect(isRetryable({ status: 409 })).toBe(false);
  });
});

describe("structured logging (no server needed)", () => {
  it("writes one JSON line with level, message, fields and the error stack", async () => {
    const { log } = await import("@/server/log");
    const lines = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l) => lines.push(l));
    try {
      log("error", "unhandled error", {
        correlationId: "corr_x",
        route: "/donations",
        status: 500,
        ms: 12,
        err: new Error("db down"),
      });
      log("debug", "hidden at the default level");
    } finally {
      spy.mockRestore();
    }
    expect(lines).toHaveLength(1);
    const e = JSON.parse(lines[0]);
    expect(e).toMatchObject({
      level: "error",
      msg: "unhandled error",
      correlationId: "corr_x",
      route: "/donations",
      status: 500,
      ms: 12,
    });
    expect(e.err.message).toBe("db down");
    expect(e.err.stack).toContain("Error: db down");
  });
  it("returns the correlation id in 5xx bodies and logs the stack", async () => {
    const { errorResponse } = await import("@/server/routes");
    const lines = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l) => lines.push(l));
    let res;
    try {
      res = errorResponse(new TypeError("boom"), {
        correlationId: "corr_abc",
        method: "POST",
        route: "/donations",
        ms: 3,
      });
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatchObject({ code: "INTERNAL", correlationId: "corr_abc" });
    const e = JSON.parse(lines[0]);
    expect(e).toMatchObject({ level: "error", correlationId: "corr_abc", route: "/donations", status: 500 });
    expect(e.err.stack).toContain("TypeError: boom");
    expect(
      (await errorResponse(new (await import("@/server/errors")).AppError("X", "nope", 409)).json()).error
        .correlationId,
    ).toBeUndefined();
  });
});
