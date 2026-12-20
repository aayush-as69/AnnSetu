// Shared pieces of the REST API: request schemas, client address, body parsing, cookies, CSV.
import { z } from "zod";
import { NextResponse } from "next/server";
import { AppError } from "../errors";

export const COOKIE = "annsetu_session";

// ------------------------------------------------------------- schemas
export const iso = z
  .string()
  .datetime({ offset: true })
  .or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/));
export const num = z.coerce.number();
export const DonationFields = {
  title: z.string().trim().min(3).max(120),
  occasion: z.string().max(160).optional(),
  category: z.enum(["cooked_meals", "packed_meals", "bakery", "fruit_veg", "packaged"]).optional(),
  itemsDescription: z.string().max(600).optional(),
  mealsTotal: z.coerce.number().int().min(1).max(5000),
  weightKg: num.min(0).max(5000).optional().nullable(),
  preparedAt: iso.optional().nullable(),
  useByAt: iso.optional().nullable(),
  storage: z.enum(["hot_held", "ambient", "refrigerated"]).optional().nullable(),
  tempC: num.min(-30).max(120).optional().nullable(),
  packaging: z.enum(["sealed", "covered_containers", "open"]).optional().nullable(),
  dietary: z.enum(["veg", "nonveg", "jain", "mixed"]).optional().nullable(),
  allergens: z.array(z.string().trim().max(40)).max(12).optional().nullable(),
  pickupFrom: iso.optional().nullable(),
  pickupUntil: iso.optional().nullable(),
  pickupArea: z.string().max(160).optional(),
  pickupAddress: z.string().trim().max(300).optional().nullable(),
  pickupLat: num.min(5).max(40).optional(),
  pickupLng: num.min(60).max(100).optional(),
  photoKey: z
    .string()
    .regex(/^[0-9a-f-]{36}\.(jpg|png|webp)$/)
    .optional()
    .nullable(),
};

// ------------------------------------------------------------- helpers
// Client address for rate limiting. X-Forwarded-For is client-controlled unless a proxy we trust
// overwrites/appends it, so it is ignored unless TRUSTED_PROXY_COUNT says how many trusted hops sit
// in front of the app; the client is then the entry that many hops from the right.
export function clientIp(req, env = process.env) {
  const hops = Math.max(0, Number.parseInt(env.TRUSTED_PROXY_COUNT || "0", 10) || 0);
  if (!hops) return "direct";
  const chain = (req.headers.get("x-forwarded-for") || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!chain.length) return "direct";
  return chain[Math.max(0, chain.length - hops)];
}
export const ip = (req) => clientIp(req);
// A gateway may rewrite Host. An arbitrary forwarded host must never grant access.
export function acceptsOrigin(req, env = process.env) {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  try {
    const u = new URL(origin);
    if (u.origin !== origin || !["http:", "https:"].includes(u.protocol)) return false;
    const configured = env.APP_URL || env.RENDER_EXTERNAL_URL;
    const primary = configured ? new URL(configured).origin : null;
    const gateway = env.API_GATEWAY_ORIGIN;
    const aliases = (env.ALLOWED_HOSTS || "").split(",").map((host) => host.trim().toLowerCase());
    if (u.protocol === "https:" && (origin === gateway || aliases.includes(u.host))) return true;
    if (primary && !LOCAL_HOSTS.has(new URL(primary).hostname)) return origin === primary;
    return u.host === req.headers.get("host") && (u.protocol === "https:" || LOCAL_HOSTS.has(u.hostname));
  } catch {
    return false;
  }
}
// JSON bodies are small forms; uploads have their own route and limit. A body over the limit is
// refused before it is parsed, by Content-Length and again while streaming.
export const MAX_JSON_BYTES = 64 * 1024;
export async function readJson(req) {
  const declared = Number(req.headers.get("content-length") || 0);
  const tooLarge = () => new AppError("PAYLOAD_TOO_LARGE", "Request body is too large", 413);
  if (declared > MAX_JSON_BYTES) throw tooLarge();
  if (!req.body) return {};
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}
export const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export const ok = (data, status = 200) => NextResponse.json(data, { status });
// Secure whenever the visitor is on HTTPS, not only in production mode: a local-mode demo served
// over HTTPS still needs it. Behind a trusted proxy, its X-Forwarded-Proto says how the visitor
// connected.
export function secureCookie(req, env = process.env) {
  if (env.ANNSETU_ENV === "production") return true;
  if (!req) return false;
  const hops = Number.parseInt(env.TRUSTED_PROXY_COUNT || "0", 10) || 0;
  const forwarded = hops ? (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim() : "";
  try {
    return (forwarded || new URL(req.url).protocol.replace(":", "")) === "https";
  } catch {
    return false;
  }
}
export function withCookie(res, token, maxAge, req) {
  res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: secureCookie(req), path: "/", maxAge });
  return res;
}
export const csvCell = (v) => {
  const t = v == null ? "" : String(v instanceof Date ? v.toISOString() : v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

// Routes with `roles: PUBLIC` need no sign-in.
export const PUBLIC = null;
