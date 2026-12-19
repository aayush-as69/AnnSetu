// One-tap accept/reject links for proposal alerts. The link is "<tokenId>.<signature>": the token
// row (verification_tokens, kind "decision") scopes it to one allocation, expires at the
// acceptance deadline and is single-use; the HMAC binds the row to that allocation and to the
// accept/reject action set with the same secret the handover codes use (core.deriveCode).
import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { tokenSecret } from "./config";
import { AppError } from "./errors";
import { audit, makeCtx } from "./core";
import * as rescue from "./rescue";

const KIND = "decision";
const ACTIONS = "accept,reject";
const sign = (tokenId, allocationId) =>
  crypto
    .createHmac("sha256", tokenSecret())
    .update(`${tokenId}:${allocationId}:${KIND}:${ACTIONS}`)
    .digest("base64url");

const invalid = () => new AppError("LINK_INVALID", "This link is not valid. Open AnnSetu to see your proposals.", 404);
const expired = () =>
  new AppError("LINK_EXPIRED", "This offer has expired. The food has been offered to someone else.", 410);
const used = () => new AppError("LINK_USED", "This link has already been used.", 409);

// Reuses the live link for an allocation so a retried or fallback message carries the same URL.
export async function decisionLink(mode, allocation, baseUrl) {
  const [live] = await db
    .select()
    .from(s.verificationTokens)
    .where(
      and(
        eq(s.verificationTokens.allocationId, allocation.id),
        eq(s.verificationTokens.kind, KIND),
        isNull(s.verificationTokens.usedAt),
        isNull(s.verificationTokens.supersededAt),
      ),
    );
  const row =
    live ||
    (
      await db
        .insert(s.verificationTokens)
        .values({ mode, allocationId: allocation.id, kind: KIND, expiresAt: allocation.reservedUntil, maxAttempts: 1 })
        .returning()
    )[0];
  return `${baseUrl}/a/${row.id}.${sign(row.id, allocation.id)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function resolve(token, now = new Date()) {
  const [id, sig] = String(token || "").split(".");
  if (!UUID.test(id || "") || !sig) throw invalid();
  const [row] = await db
    .select()
    .from(s.verificationTokens)
    .where(and(eq(s.verificationTokens.id, id), eq(s.verificationTokens.kind, KIND)));
  if (!row) throw invalid();
  const want = Buffer.from(sign(row.id, row.allocationId));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw invalid();
  if (row.usedAt) throw used();
  if (row.supersededAt) throw invalid();
  if (row.expiresAt <= now) throw expired();
  const [a] = await db.select().from(s.allocations).where(eq(s.allocations.id, row.allocationId));
  if (!a) throw invalid();
  if (a.recipientAcceptedAt || !["RESERVED"].includes(a.state)) throw used();
  return { row, a };
}

// What the page shows: no addresses, no codes.
export async function viewLink(token) {
  const { row, a } = await resolve(token);
  const [x] = await db
    .select({
      title: s.donations.title,
      items: s.donations.itemsDescription,
      pickupArea: s.donations.pickupArea,
      useByAt: s.donations.useByAt,
      donor: s.organizations.name,
    })
    .from(s.donations)
    .innerJoin(s.organizations, eq(s.organizations.id, s.donations.donorOrgId))
    .where(eq(s.donations.id, a.donationId));
  const [org] = await db
    .select({ name: s.organizations.name })
    .from(s.organizations)
    .where(eq(s.organizations.id, a.recipientOrgId));
  return {
    recipient: org?.name,
    meals: a.meals,
    title: x.title,
    items: x.items,
    donor: x.donor,
    pickupArea: x.pickupArea,
    useByAt: x.useByAt,
    deadline: row.expiresAt,
    distanceKm: a.distanceKm,
  };
}

// Consumes the link and runs the decision as the recipient NGO, written to the audit log.
export async function useLink(token, action, reason = "", correlationId) {
  if (!["accept", "reject"].includes(action)) throw invalid();
  const { row, a } = await resolve(token);
  const [org] = await db
    .select({ name: s.organizations.name })
    .from(s.organizations)
    .where(eq(s.organizations.id, a.recipientOrgId));
  const ctx = makeCtx(
    row.mode,
    { type: "user", role: "ngo", orgId: a.recipientOrgId, label: `${org?.name || "Recipient"} (one-tap link)` },
    correlationId,
  );
  // Single use even under a double tap: only one request can flip used_at.
  const [claimed] = await db
    .update(s.verificationTokens)
    .set({ usedAt: new Date(), attempts: 1 })
    .where(and(eq(s.verificationTokens.id, row.id), isNull(s.verificationTokens.usedAt)))
    .returning({ id: s.verificationTokens.id });
  if (!claimed) throw used();
  try {
    const out = await rescue.recipientDecision(ctx, a.id, action, reason);
    await audit(db, ctx, "allocation.decided_via_link", "allocation", a.id, { action, tokenId: row.id });
    return { ok: true, action, accepted: !!out?.accepted, rejected: !!out?.rejected };
  } catch (err) {
    await db.update(s.verificationTokens).set({ usedAt: null }).where(eq(s.verificationTokens.id, row.id));
    throw err;
  }
}
