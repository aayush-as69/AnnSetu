import { queueTransition } from "./aws";
import crypto from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { assertTransition } from "@/lib/engine/statemachine";
import { mergePolicy } from "@/lib/engine/policy";
import { AppError, redact } from "./errors";
import { tokenSecret } from "./config";

export const newCorrelationId = () => `corr_${crypto.randomUUID().slice(0, 12)}`;

export function makeCtx(mode, actor = {}, correlationId) {
  return {
    mode,
    actor: { type: "system", id: null, label: "AnnSetu engine", role: "system", ...actor },
    correlationId: correlationId || newCorrelationId(),
  };
}
export const systemCtx = (mode, label = "AnnSetu engine") => makeCtx(mode, { type: "system", label });
export const sessionCtx = (session, correlationId) =>
  makeCtx(
    session.mode,
    {
      type: "user",
      id: session.userId,
      label: session.name,
      role: session.role,
      orgId: session.orgId,
      volunteerId: session.volunteerId,
    },
    correlationId,
  );

export async function audit(exec, ctx, action, resourceType, resourceId, details = {}) {
  await exec.insert(s.auditLogs).values({
    mode: ctx.mode,
    actorId: ctx.actor.id ?? null,
    actorRole: ctx.actor.role,
    actorLabel: ctx.actor.label,
    action,
    resourceType,
    resourceId: resourceId ? String(resourceId) : null,
    details: redact(details),
    correlationId: ctx.correlationId,
  });
}

// Records a validated state transition. The caller performs the actual state UPDATE.
export async function recordTransition(
  exec,
  ctx,
  { entityType, entityId, donationId, from, to, reason, evidence = {} },
) {
  assertTransition(entityType, from, to);
  await exec.insert(s.stateTransitions).values({
    mode: ctx.mode,
    entityType,
    entityId,
    donationId: donationId ?? (entityType === "donation" ? entityId : null),
    fromState: from ?? null,
    toState: to,
    actorType: ctx.actor.type,
    actorId: ctx.actor.id ? String(ctx.actor.id) : null,
    actorLabel: ctx.actor.label,
    reason,
    evidence: redact(evidence),
    correlationId: ctx.correlationId,
  });
  await queueTransition(exec, ctx, { entityType, entityId, donationId, from, to, correlationId: ctx.correlationId });
  // Realtime: delivered by Postgres on commit only. The parties are read in the same statement.
  const did = donationId ?? (entityType === "donation" ? entityId : null);
  await exec.execute(sql`select pg_notify('annsetu_changes', json_build_object(
    'mode', ${ctx.mode}::text, 'entity', ${entityType}::text, 'id', ${entityId}::text, 'donationId', ${did}::text, 'to', ${to}::text,
    'orgIds', (select coalesce(json_agg(distinct x), '[]'::json) from (
      select donor_org_id as x from donations where id = ${did}::uuid
      union select recipient_org_id from allocations where donation_id = ${did}::uuid) q),
    'volunteerIds', (select coalesce(json_agg(distinct volunteer_id), '[]'::json) from allocations where donation_id = ${did}::uuid and volunteer_id is not null)
  )::text)`);
}

export async function notify(exec, ctx, { orgId = null, volunteerId = null, role = null, message }) {
  // A shared topic must never carry private notification text or one-tap links.
  if (ctx.mode === "live" && process.env.NOTIFY_DRIVER === "sns" && process.env.SNS_TOPIC_ARN)
    await exec
      .insert(s.outbox)
      .values({ mode: "live", kind: "aws.sns", payload: { role, correlationId: ctx.correlationId } });
  await exec.insert(s.notifications).values({ mode: ctx.mode, orgId, volunteerId, role, message, channel: "in_app" });
  await exec.execute(sql`select pg_notify('annsetu_changes', json_build_object('mode', ${ctx.mode}::text, 'entity', 'notification', 'role', ${role}::text,
    'orgIds', json_build_array(${orgId}::text) , 'volunteerIds', json_build_array(${volunteerId}::text))::text)`);
}

export async function getPolicy(mode, exec = db) {
  const [row] = await exec
    .select()
    .from(s.settings)
    .where(and(eq(s.settings.mode, mode), eq(s.settings.key, "policy")))
    .limit(1);
  return mergePolicy(row?.value || {});
}
export async function getFlags(mode, exec = db) {
  const [row] = await exec
    .select()
    .from(s.settings)
    .where(and(eq(s.settings.mode, mode), eq(s.settings.key, "flags")))
    .limit(1);
  return { routingDegraded: false, partialDelivery: false, ...(row?.value || {}) };
}
export async function setSetting(mode, key, value) {
  await db
    .insert(s.settings)
    .values({ mode, key, value })
    .onConflictDoUpdate({ target: [s.settings.mode, s.settings.key], set: { value, updatedAt: new Date() } });
}

// ---------------- Verification tokens (pickup / delivery) ----------------
// Codes are derived (HMAC) from the token id, allocation id and kind, so plaintext codes are never
// stored. Tokens: expire, single-use, bound to one allocation + kind, attempt-limited.
export function deriveCode(tokenId, allocationId, kind) {
  const h = crypto.createHmac("sha256", tokenSecret()).update(`${tokenId}:${allocationId}:${kind}`).digest();
  return String(h.readUInt32BE(0) % 1000000).padStart(6, "0");
}

export async function issueToken(exec, mode, allocationId, kind, ttlMinutes = 30) {
  await exec
    .update(s.verificationTokens)
    .set({ supersededAt: new Date() })
    .where(
      and(
        eq(s.verificationTokens.allocationId, allocationId),
        eq(s.verificationTokens.kind, kind),
        isNull(s.verificationTokens.supersededAt),
        isNull(s.verificationTokens.usedAt),
      ),
    );
  const [t] = await exec
    .insert(s.verificationTokens)
    .values({ mode, allocationId, kind, expiresAt: new Date(Date.now() + ttlMinutes * 60000) })
    .returning();
  return t;
}

export async function activeToken(exec, mode, allocationId, kind) {
  const [t] = await exec
    .select()
    .from(s.verificationTokens)
    .where(
      and(
        eq(s.verificationTokens.mode, mode),
        eq(s.verificationTokens.allocationId, allocationId),
        eq(s.verificationTokens.kind, kind),
        isNull(s.verificationTokens.supersededAt),
      ),
    )
    .orderBy(desc(s.verificationTokens.createdAt))
    .limit(1);
  return t || null;
}

// Step 1 (committed immediately, outside the business transaction so failed guesses still count).
export async function preflightToken(mode, allocationId, kind, code) {
  const t = await activeToken(db, mode, allocationId, kind);
  if (!t) throw new AppError("TOKEN_INVALID", "No active verification code for this handover", 400);
  if (t.usedAt) throw new AppError("TOKEN_REPLAY", "This verification code has already been used", 409);
  if (t.expiresAt < new Date())
    throw new AppError("TOKEN_EXPIRED", "This verification code has expired. Request a new one.", 410);
  const bumped = await db
    .update(s.verificationTokens)
    .set({ attempts: sql`${s.verificationTokens.attempts} + 1` })
    .where(
      and(
        eq(s.verificationTokens.id, t.id),
        isNull(s.verificationTokens.usedAt),
        sql`${s.verificationTokens.attempts} < ${s.verificationTokens.maxAttempts}`,
      ),
    )
    .returning();
  if (!bumped.length) throw new AppError("TOKEN_LOCKED", "Too many incorrect attempts. Request a new code.", 429);
  const expected = Buffer.from(deriveCode(t.id, allocationId, kind));
  const given = Buffer.from(
    String(code || "")
      .padStart(6, "0")
      .slice(0, 12),
  );
  const ok = expected.length === given.length && crypto.timingSafeEqual(expected, given);
  if (!ok)
    throw new AppError(
      "TOKEN_MISMATCH",
      `Incorrect code. ${t.maxAttempts - bumped[0].attempts} attempt(s) remaining.`,
      400,
    );
  return t;
}

// Step 2 (inside the business transaction): atomic single-use consumption.
export async function consumeToken(tx, tokenId) {
  const rows = await tx
    .update(s.verificationTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(s.verificationTokens.id, tokenId),
        isNull(s.verificationTokens.usedAt),
        isNull(s.verificationTokens.supersededAt),
        sql`${s.verificationTokens.expiresAt} > now()`,
      ),
    )
    .returning();
  if (!rows.length) throw new AppError("TOKEN_REPLAY", "This verification code has already been used or expired", 409);
}

// fn returns { status, body }. The first completion stores both; a repeat with the same key
// returns the stored status and body with replay: true. A throwing fn frees the key for a retry.
export async function idempotent(ctx, key, fn) {
  if (!key) return { ...(await fn()), replay: false };
  const scope = `${ctx.mode}:${ctx.actor.id || "system"}`;
  const ins = await db.insert(s.idempotencyKeys).values({ scope, key }).onConflictDoNothing().returning();
  if (!ins.length) {
    const [row] = await db
      .select()
      .from(s.idempotencyKeys)
      .where(and(eq(s.idempotencyKeys.scope, scope), eq(s.idempotencyKeys.key, key)))
      .limit(1);
    if (row?.status) return { status: row.status, body: row.response || {}, replay: true };
    throw new AppError("IN_PROGRESS", "A request with this idempotency key is still being processed", 409);
  }
  try {
    const { status = 200, body } = await fn();
    await db
      .update(s.idempotencyKeys)
      .set({ status, response: JSON.parse(JSON.stringify(body ?? {})) })
      .where(and(eq(s.idempotencyKeys.scope, scope), eq(s.idempotencyKeys.key, key)));
    return { status, body, replay: false };
  } catch (e) {
    await db.delete(s.idempotencyKeys).where(and(eq(s.idempotencyKeys.scope, scope), eq(s.idempotencyKeys.key, key)));
    throw e;
  }
}

// Service-level wrapper for plain results (used by the demo scenario and tests).
export async function withIdempotency(ctx, key, fn) {
  const r = await idempotent(ctx, key, async () => ({ status: 200, body: await fn() }));
  return r.replay ? { ...(r.body || {}), idempotentReplay: true } : r.body;
}
