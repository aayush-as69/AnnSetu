// REST API definition. Every route declares the roles allowed; RBAC, ownership checks and
// validation happen here and in the service layer, never in the client.
import { ZodError } from "zod";
import { NextResponse } from "next/server";
import { AppError, forbidden } from "./errors";
import { rateLimit, limitClient } from "./ratelimit";
import * as auth from "./auth";
import { sessionCtx, idempotent, newCorrelationId } from "./core";
import { logger } from "./log";
import { extraRoutes } from "./extensions";
import { recurringRoutes } from "./recurring";
import { publicMapRoutes, demoRoutes } from "./http/demo";
import { authRoutes, profileRoutes } from "./http/account";
import { oneTapRoutes, allocationRoutes } from "./http/allocations";
import { donationRoutes } from "./http/donations";
import { insightRoutes, reportRoutes } from "./http/insights";
import { adminRoutes } from "./http/admin";
import { evidenceRoutes } from "./http/evidence";
import { systemRoutes } from "./http/system";
import { ip, ok, originHost, readJson, COOKIE } from "./http/shared";

// Re-exported for tests and callers that import them from here.
export { COOKIE, clientIp, secureCookie, MAX_JSON_BYTES } from "./http/shared";
export { devResetLinks } from "./http/account";

export const ROUTES = [
  ...extraRoutes,
  ...recurringRoutes,
  ...publicMapRoutes,
  ...authRoutes,
  ...demoRoutes,
  ...profileRoutes,
  ...oneTapRoutes,
  ...donationRoutes,
  ...allocationRoutes,
  ...insightRoutes,
  ...adminRoutes,
  ...evidenceRoutes,
  ...reportRoutes,
  ...systemRoutes,
];

const compiled = ROUTES.map((r) => ({ ...r, re: new RegExp("^" + r.p.replace(/:([a-z]+)/g, "(?<$1>[^/]+)") + "$") }));

// A client-supplied correlation id is accepted only in a safe shape; otherwise one is generated.
const correlationFrom = (req) => {
  const given = req.headers.get("x-correlation-id");
  return given && /^[A-Za-z0-9_.:-]{6,64}$/.test(given) ? given : newCorrelationId();
};

export async function dispatch(method, segments, req) {
  const path = "/" + segments.join("/");
  const started = Date.now();
  const correlationId = correlationFrom(req);
  let route = null;
  let res;
  try {
    route = compiled.find((r) => r.m === method && r.re.test(path));
    if (!route) throw new AppError("NOT_FOUND", "Unknown endpoint", 404);
    const params = route.re.exec(path).groups || {};
    const session = await auth.lookupSession(req.cookies.get(COOKIE)?.value);
    if (route.roles) {
      if (!session) throw new AppError("UNAUTHENTICATED", "Please sign in", 401);
      if (!route.roles.includes(session.role)) throw forbidden();
    }
    if (route.demoOnly && !session?.isDemo) throw forbidden("Available in demo mode only");
    if (method !== "GET") {
      const origin = req.headers.get("origin");
      // Behind API Gateway / CDNs the Host header is rewritten, so also accept the forwarded host
      // and the configured public APP_URL host.
      const allowedHosts = [
        req.headers.get("host"),
        req.headers.get("x-forwarded-host")?.split(",")[0].trim(),
        originHost(process.env.APP_URL || ""),
        // Extra public hosts that front this app, e.g. an API Gateway URL (comma separated).
        ...(process.env.ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()),
      ].filter(Boolean);
      if (origin && !allowedHosts.includes(originHost(origin)))
        throw new AppError("CSRF", "Cross-origin request blocked", 403);
      // Browsers send Sec-Fetch-Site on every request; anything but our own pages (or a request
      // typed by the user) is refused, even when Origin is missing.
      const site = req.headers.get("sec-fetch-site");
      if (site && !["same-origin", "none"].includes(site))
        throw new AppError("CSRF", "Cross-site request blocked", 403);
      if (session?.userId) rateLimit(`api:${session.userId}`, 240, 60000);
      else limitClient(ip(req), "api", 240, 60000, 2400);
    }
    let body = {};
    if (["POST", "PATCH", "PUT"].includes(method) && !path.startsWith("/uploads")) body = await readJson(req);
    const query = Object.fromEntries(req.nextUrl.searchParams);
    // Reads never change state: expiry and reassignment run only in scripts/jobs.mjs.
    const ctx = session ? sessionCtx(session, correlationId) : null;
    const run = () => route.h({ req, params, query, body, session, ctx, correlationId });
    const key = route.idem ? req.headers.get("idempotency-key") : null;
    if (key && key.length <= 80) {
      const r = await idempotent(ctx, `${path}:${key}`, async () => {
        const res = await run();
        return { status: res.status || 200, body: res.json ? await res.json() : res };
      });
      res = ok(r.replay ? { ...r.body, idempotentReplay: true } : r.body, r.status);
    } else {
      res = await run();
    }
  } catch (e) {
    res = errorResponse(e, { correlationId, method, route: route ? route.p : path, ms: Date.now() - started });
  }
  const status = res?.status ?? 200;
  try {
    res.headers.set("X-Correlation-Id", correlationId);
  } catch {
    /* immutable response */
  }
  // 5xx are logged with their stack in errorResponse. Successful reads are frequent (polling),
  // so they log at debug; set LOG_LEVEL=debug to see them.
  const level = status >= 500 ? null : status >= 400 ? "warn" : method === "GET" ? "debug" : "info";
  if (level)
    logger[level]("request", {
      correlationId,
      method,
      route: route ? route.p : path,
      status,
      ms: Date.now() - started,
    });
  return res;
}

export function errorResponse(e, meta = {}) {
  // Stable validation shape: issues[] of { path: "a.b", message } so forms can show each error under its field.
  if (e instanceof ZodError) {
    const issues = e.issues.map((i) => ({ path: i.path.join(".") || "body", message: i.message }));
    return NextResponse.json(
      { error: { code: "VALIDATION", message: issues.map((i) => `${i.path}: ${i.message}`).join("; "), issues } },
      { status: 400 },
    );
  }
  if (e instanceof AppError || e?.code === "INVALID_TRANSITION") {
    const res = NextResponse.json(
      { error: { code: e.code, message: e.message, ...(e.extra || {}) } },
      { status: e.status || 400 },
    );
    if (e.extra?.retryAfter) res.headers.set("Retry-After", String(e.extra.retryAfter));
    return res;
  }
  if (e?.code === "23514")
    return NextResponse.json(
      { error: { code: "INVARIANT", message: "Operation would violate an inventory or capacity invariant" } },
      { status: 409 },
    );
  // Unexpected: log the stack with the correlation id and give the caller the id to quote.
  logger.error("unhandled error", { ...meta, status: 500, err: e });
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL",
        message: "Something went wrong. Please try again.",
        correlationId: meta.correlationId,
      },
    },
    { status: 500 },
  );
}
