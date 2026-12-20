import { AppError } from "./errors";

import { isProd, isPublicUrl } from "./config";
import { sharedHit, purgeThrottleBuckets } from "./throttle-store";
export const sharedLimits = () =>
  isProd() || isPublicUrl() || process.env.RATE_LIMIT_STORE === "postgres" || !!process.env.RENDER_EXTERNAL_URL;
export const cleanupLimits = () => (sharedLimits() ? purgeThrottleBuckets() : 0);
function checkRetry(retry) {
  if (retry)
    throw new AppError("RATE_LIMITED", `Too many requests. Try again in ${retry}s.`, 429, { retryAfter: retry });
}
// Offline development and synchronous unit tests use the local store.
const buckets = globalThis.__annsetuBuckets || (globalThis.__annsetuBuckets = new Map());

export function rateLimit(key, limit, windowMs) {
  if (sharedLimits()) return sharedHit("take", "rate:" + key, limit, windowMs).then(checkRetry);
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    buckets.set(key, arr);
    const retry = Math.ceil((windowMs - (now - arr[0])) / 1000);
    throw new AppError("RATE_LIMITED", `Too many requests. Try again in ${retry}s.`, 429, { retryAfter: retry });
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000)
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > windowMs * 4) buckets.delete(k);
}

// Per-client limit for anonymous endpoints. When the client address is unknown (no trusted proxy
// configured, so clientIp() returns "direct"), every visitor would share one small bucket and one
// script could block the endpoint for everybody. In that case a larger site-wide ceiling applies
// instead, which still stops floods without locking out ordinary users.
export function limitClient(client, name, perClient, windowMs, siteWide) {
  if (!client || client === "direct") return rateLimit(`${name}:site`, siteWide, windowMs);
  return rateLimit(`${name}:${client}`, perClient, windowMs);
}

export function resetRateLimits() {
  buckets.clear();
  globalThis.__annsetuFailures?.clear();
}

// Failure counter (e.g. failed logins per email), independent of the client IP so rotating
// addresses or proxy headers cannot reset it. Only failures count; a success clears it.
const failures = globalThis.__annsetuFailures || (globalThis.__annsetuFailures = new Map());

export function assertNotLocked(key, limit, windowMs) {
  if (sharedLimits()) return sharedHit("check", "fail:" + key, limit, windowMs).then(checkRetry);
  const now = Date.now();
  const arr = (failures.get(key) || []).filter((t) => now - t < windowMs);
  failures.set(key, arr);
  if (arr.length >= limit) {
    const retry = Math.ceil((windowMs - (now - arr[0])) / 1000);
    throw new AppError("RATE_LIMITED", `Too many failed attempts. Try again in ${Math.ceil(retry / 60)} min.`, 429, {
      retryAfter: retry,
    });
  }
}
export function recordFailure(key, limit = 10, windowMs = 900000) {
  if (sharedLimits()) return sharedHit("failure", "fail:" + key, limit, windowMs);
  const arr = failures.get(key) || [];
  arr.push(Date.now());
  failures.set(key, arr);
  if (failures.size > 5000) for (const [k, v] of failures) if (!v.length) failures.delete(k);
}
export function clearFailures(key) {
  if (sharedLimits()) return sharedHit("clear", "fail:" + key);
  failures.delete(key);
}
