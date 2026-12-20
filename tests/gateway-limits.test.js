import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import { pool } from "@/db";
import { acceptsOrigin } from "@/server/http/shared";
import { dispatch } from "@/server/routes";
import { sharedHit, purgeThrottleBuckets } from "@/server/throttle-store";
import { sharedLimits, rateLimit, recordFailure, assertNotLocked, clearFailures } from "@/server/ratelimit";
import { integrationProblems, adapters } from "@/server/config";
import { hashPassword } from "@/server/auth";
const gateway = "https://gateway.example.org";
const app = "https://app.example.org";
const env = { APP_URL: app, API_GATEWAY_ORIGIN: gateway };
afterEach(() => vi.unstubAllEnvs());
it("allows only the exact configured HTTPS proxy and canonical public origin", () => {
  for (const [origin, expected] of [
    [gateway, true],
    [app, true],
    [gateway + ":8443", false],
    [gateway + "/", false],
    ["http://gateway.example.org", false],
    ["null", false],
    ["https://gateway.example.org.evil", false],
    ["https://bad.org", false],
    ["https://user@app.example.org", false],
  ]) {
    const headers = new Headers({ host: "app.example.org", origin, "x-forwarded-host": "bad.org" });
    expect(acceptsOrigin({ headers }, env), origin).toBe(expected);
  }
  expect(acceptsOrigin({ headers: new Headers() }, env)).toBe(true);
  expect(
    acceptsOrigin(
      { headers: new Headers({ origin: gateway, host: "app.example.org", "x-forwarded-host": "gateway.example.org" }) },
      { APP_URL: app },
    ),
  ).toBe(false);
  expect(acceptsOrigin({ headers: new Headers({ origin: app }) }, { RENDER_EXTERNAL_URL: app })).toBe(true);
  for (const port of [3000, 3100])
    expect(
      acceptsOrigin({ headers: new Headers({ host: "localhost:3000", origin: "http://localhost:" + port }) }, {}),
    ).toBe(port === 3000);
});
it("accepts sign-in and demo through a rewritten Host, retaining fetch metadata protection", async () => {
  vi.stubEnv("API_GATEWAY_ORIGIN", gateway);
  vi.stubEnv("APP_URL", app);
  vi.stubEnv("TOKEN_SECRET", "gateway-test-key".repeat(3));
  vi.stubEnv("DEMO_ENABLED", "true");
  const post = (path, body, site = "same-origin") =>
    dispatch(
      "POST",
      path.split("/"),
      new NextRequest(app + "/api/" + path, {
        method: "POST",
        headers: { origin: gateway, host: "app.example.org", "sec-fetch-site": site },
        body: JSON.stringify(body),
      }),
    );
  expect((await post("demo/enter", { role: "admin" }, "cross-site")).status).toBe(403);
  const email = "gateway-" + crypto.randomUUID() + "@example.org",
    password = "Gateway-test-12345";
  await pool.query("insert into users (mode,role,email,name,password_hash) values ('live','admin',$1,'Gateway',$2)", [
    email,
    await hashPassword(password),
  ]);
  try {
    for (const response of [
      await post("auth/login", { email, password }),
      await post("demo/enter", { role: "donor" }),
    ]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toMatch(/annsetu_session=.*Secure.*HttpOnly/i);
    }
  } finally {
    await pool.query("delete from users where email=$1", [email]);
  }
});
it("rejects partial AWS configuration and reports the active intake driver", () => {
  expect(integrationProblems({})).toEqual([]);
  expect(
    integrationProblems({
      API_GATEWAY_ORIGIN: "http://bad",
      AI_DRIVER: "bedrock",
      NOTIFY_DRIVER: "sns",
      ANNSETU_WORKFLOW_DRIVER: "eventbridge",
    }),
  ).toHaveLength(4);
  expect(
    integrationProblems({
      ...env,
      AI_DRIVER: "bedrock",
      BEDROCK_MODEL_ID: "model",
      NOTIFY_DRIVER: "sns",
      SNS_TOPIC_ARN: "topic",
      ANNSETU_WORKFLOW_DRIVER: "eventbridge",
      ANNSETU_EVENT_BUS: "bus",
    }),
  ).toEqual([]);
  vi.stubEnv("AI_DRIVER", "bedrock");
  vi.stubEnv("BEDROCK_MODEL_ID", "model");
  expect(adapters().intake).toBe("bedrock");
});
it("serializes concurrent requests across independent pools and expires old hits", async () => {
  const other = new Pool({
    connectionString: process.env.DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:5432/app_db",
    max: 3,
  });
  const key = "private@example.org:" + crypto.randomUUID();
  try {
    const results = await Promise.all(
      Array.from({ length: 18 }, (_, i) => sharedHit("take", key, 4, 60000, i % 2 ? other : pool)),
    );
    expect(results.filter((x) => x === 0)).toHaveLength(4);
    expect(results.filter((x) => x > 0 && x <= 60)).toHaveLength(14);
    expect((await pool.query("select count(*) from throttle_buckets where bucket like '%@%'")).rows[0].count).toBe("0");
    await sharedHit("clear", key);
    expect(await sharedHit("take", key, 1, 1)).toBe(0);
    await pool.query("select pg_sleep(0.02)");
    expect(await purgeThrottleBuckets()).toBeGreaterThan(0);
    expect(await sharedHit("take", key, 1, 60000)).toBe(0);
  } finally {
    await other.end();
    await sharedHit("clear", key);
  }
});
it("shares failure locks, clears on success and fails closed on a store outage", async () => {
  vi.stubEnv("APP_URL", app);
  vi.stubEnv("TOKEN_SECRET", "abc".repeat(16));
  expect(sharedLimits()).toBe(true);
  const key = crypto.randomUUID();
  await rateLimit(key, 1, 60000);
  await expect(rateLimit(key, 1, 60000)).rejects.toMatchObject({
    status: 429,
    extra: { retryAfter: expect.any(Number) },
  });
  await recordFailure(key, 2, 60000);
  await assertNotLocked(key, 2, 60000);
  await recordFailure(key, 2, 60000);
  await expect(assertNotLocked(key, 2, 60000)).rejects.toMatchObject({ status: 429 });
  await clearFailures(key);
  await assertNotLocked(key, 2, 60000);
  await expect(sharedHit("take", key, 2, 60000, { query: vi.fn().mockRejectedValue(Error()) })).rejects.toMatchObject({
    status: 503,
  });
});
it("preserves existing comma-separated Gateway aliases with exact HTTPS host and port matching", () => {
  const config = { APP_URL: app, ALLOWED_HOSTS: "other.example.org:8443, GATEWAY.EXAMPLE.ORG " };
  for (const [origin, result] of [
    [gateway, true],
    ["https://other.example.org:8443", true],
    ["https://other.example.org", false],
    ["http://gateway.example.org", false],
    [gateway + ".evil.example.org", false],
  ]) {
    expect(acceptsOrigin({ headers: new Headers({ origin, host: "app.example.org" }) }, config)).toBe(result);
  }
});
