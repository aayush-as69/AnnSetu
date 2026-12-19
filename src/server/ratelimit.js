import { AppError } from "./errors";

// In-memory sliding-window limiter. Adequate for a single instance and local mode. In AWS the
// equivalent control is API Gateway throttling / usage plans (see infra/template.yaml) because
// in-memory state is not shared across Lambda or container instances.
const buckets = globalThis.__annsetuBuckets || (globalThis.__annsetuBuckets = new Map());

export function rateLimit(key, limit, windowMs) {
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

export function resetRateLimits() {
  buckets.clear();
  globalThis.__annsetuFailures?.clear();
}

// Failure counter (e.g. failed logins per email), independent of the client IP so rotating
// addresses or proxy headers cannot reset it. Only failures count; a success clears it.
const failures = globalThis.__annsetuFailures || (globalThis.__annsetuFailures = new Map());

export function assertNotLocked(key, limit, windowMs) {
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
export function recordFailure(key) {
  const arr = failures.get(key) || [];
  arr.push(Date.now());
  failures.set(key, arr);
  if (failures.size > 5000) for (const [k, v] of failures) if (!v.length) failures.delete(k);
}
export function clearFailures(key) {
  failures.delete(key);
}
