import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, and, isNull } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions } from "@/db/schema";
import { AppError, forbidden } from "./errors";
import { billingEnabled } from "./config";
const env = process.env;
export const planAccess = (status) => (status === "active" ? "subscribed" : "free");
export const billingReady = () =>
  billingEnabled() &&
  !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_PLAN_ID && env.RAZORPAY_WEBHOOK_SECRET);
export function validSignature(raw, header, secret) {
  if (!secret || !header || !/^([a-f0-9]{64})$/i.test(header)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(raw).digest(), Buffer.from(header, "hex"));
}
async function razor(path, body) {
  const response = await fetch("https://api.razorpay.com/v1/subscriptions" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Basic " + Buffer.from(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET).toString("base64"),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok)
    throw new AppError("BILLING", "Billing unavailable. Check the provider dashboard before retrying.", 502);
  const obj = await response.json();
  if (!/^sub_[a-zA-Z0-9]+$/.test(obj.id) || obj.plan_id !== env.RAZORPAY_PLAN_ID) throw forbidden();
  return obj;
}
export async function subscribe(session) {
  if (!billingEnabled()) throw new AppError("NOT_FOUND", "Unknown endpoint", 404);
  if (session.mode !== "live" || !billingReady()) throw forbidden("Billing is disabled");
  const orgId = session.orgId;
  const [lock] = await db
    .insert(subscriptions)
    .values({ orgId, status: "pending_creation" })
    .onConflictDoNothing()
    .returning();
  if (!lock) throw new AppError("EXISTS", "A subscription already exists or awaits review.", 409);
  // An ambiguous timeout must never trigger automatic creation of a second subscription.
  const sub = await razor("", {
    plan_id: env.RAZORPAY_PLAN_ID,
    total_count: 12,
    quantity: 1,
    customer_notify: 0,
    notes: { orgId },
  });
  if (sub.notes?.orgId !== orgId) throw forbidden();
  if (!/^https:\/\/(?:rzp\.io|rzp\.me|(?:[a-z]+\.)?razorpay\.com)\//.test(sub.short_url)) throw forbidden();
  await db
    .update(subscriptions)
    .set({ externalId: sub.id, url: sub.short_url, status: sub.status })
    .where(and(eq(subscriptions.orgId, orgId), isNull(subscriptions.externalId)));
  return { url: sub.short_url };
}
export async function webhook(req) {
  const raw = await req.text();
  if (!billingReady() || !validSignature(raw, req.headers.get("x-razorpay-signature"), env.RAZORPAY_WEBHOOK_SECRET))
    throw forbidden();
  const id = JSON.parse(raw).payload?.subscription?.entity?.id;
  if (!/^sub_[a-zA-Z0-9]+$/.test(id)) return { ignored: true };
  const sub = await razor("/" + id);
  if (sub.id !== id) throw forbidden();
  if (!/^[0-9a-f-]{36}$/i.test(sub.notes?.orgId)) return { ignored: true };
  return applyStatus(sub, sub.notes.orgId);
}
async function applyStatus(sub, orgId) {
  if (sub.notes?.orgId !== orgId) throw forbidden();
  const url = /^https:\/\/(?:rzp\.io|rzp\.me|(?:[a-z]+\.)?razorpay\.com)\//.test(sub.short_url) ? sub.short_url : null;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.orgId, orgId)).for("update");
    if (!row || (row.externalId ? row.externalId !== sub.id : row.status !== "pending_creation"))
      return { ignored: true };
    if (["cancelled", "completed", "expired"].includes(row.status)) return { ok: true, status: row.status };
    await tx
      .update(subscriptions)
      .set({ externalId: sub.id, status: sub.status, url: url || row.url, updatedAt: new Date() })
      .where(eq(subscriptions.orgId, orgId));
    return { ok: true, status: sub.status };
  });
}
export async function reconcile(session, externalId, cancel = false) {
  if (session.mode !== "live" || !session.orgId || !billingReady()) throw forbidden();
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.orgId, session.orgId));
  const id = row?.externalId || externalId;
  if (!row || !/^sub_[a-zA-Z0-9]+$/.test(id) || (cancel && !row.externalId)) throw forbidden();
  let sub = await razor("/" + id);
  if (sub.id !== id || sub.notes?.orgId !== session.orgId) throw forbidden();
  if (cancel && !["cancelled", "completed", "expired"].includes(sub.status))
    sub = await razor("/" + id + "/cancel", { cancel_at_cycle_end: 0 });
  if (sub.id !== id) throw forbidden();
  return applyStatus(sub, session.orgId);
}
