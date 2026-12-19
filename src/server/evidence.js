// Ownership and access for uploaded files. Every upload is recorded with its owner and purpose;
// reading one goes through canViewEvidence, never through the storage key alone.
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { notFound } from "./errors";
import { audit } from "./core";
import { putEvidence } from "./adapters";
import { deleteObject } from "./storage";
import * as q from "./queries";

export const PURPOSES = ["donation_photo", "handover", "verification"];

export async function saveUpload(session, buffer, declaredType, purpose = "donation_photo") {
  const r = await putEvidence(buffer, declaredType, { allowPdf: purpose === "verification" });
  await db.insert(s.uploads).values({
    key: r.key,
    mode: session.mode,
    ownerUserId: session.userId,
    purpose,
    contentType: r.type,
    bytes: buffer.length,
  });
  return r;
}

// An upload the caller owns, for a given purpose, in their mode. Used before attaching a key.
export async function ownedUpload(session, key, purpose) {
  const [u] = await db
    .select()
    .from(s.uploads)
    .where(and(eq(s.uploads.key, key), eq(s.uploads.mode, session.mode)));
  if (!u || u.ownerUserId !== session.userId || u.purpose !== purpose) throw notFound("Upload");
  return u;
}

export const markAttached = (exec, key) =>
  exec.update(s.uploads).set({ attachedAt: new Date() }).where(eq(s.uploads.key, key));

// Verification documents: the uploader and administrators. Donation photos: parties to the
// donation. Handover photos: the donor, the recipient NGO, the assigned volunteer and admins.
// Admin views of verification documents are audited, which is what unlocks approval.
export async function canViewEvidence(session, ctx, key) {
  const [u] = await db
    .select()
    .from(s.uploads)
    .where(and(eq(s.uploads.key, key), eq(s.uploads.mode, session.mode)));
  const [d] = await db
    .select({ id: s.donations.id })
    .from(s.donations)
    .where(and(eq(s.donations.photoKey, key), eq(s.donations.mode, session.mode)))
    .limit(1);
  if (d) {
    await q.donationDetail(session, d.id); // throws unless the viewer is a party
    return true;
  }
  if (!u) throw notFound("Evidence");
  if (u.purpose === "handover" && session.role !== "admin" && u.ownerUserId !== session.userId) {
    if (await isHandoverParty(session, key)) return true;
    throw notFound("Evidence");
  }
  if (session.role === "admin") {
    if (u.purpose === "verification") await audit(db, ctx, "verification.document_viewed", "upload", key);
    return true;
  }
  if (u.ownerUserId && u.ownerUserId === session.userId) return true;
  throw notFound("Evidence");
}

// A handover photo is linked to an allocation through the transition that recorded it.
async function isHandoverParty(session, key) {
  const [row] = await db
    .select({
      volunteerId: s.allocations.volunteerId,
      recipientOrgId: s.allocations.recipientOrgId,
      donorOrgId: s.donations.donorOrgId,
    })
    .from(s.stateTransitions)
    .innerJoin(s.allocations, eq(s.allocations.id, sql`${s.stateTransitions.entityId}::uuid`))
    .innerJoin(s.donations, eq(s.donations.id, s.allocations.donationId))
    .where(
      and(
        eq(s.stateTransitions.mode, session.mode),
        eq(s.stateTransitions.entityType, "allocation"),
        sql`${s.stateTransitions.evidence}->>'evidenceKey' = ${key}`,
      ),
    )
    .limit(1);
  if (!row) return false;
  return (
    (session.volunteerId && row.volunteerId === session.volunteerId) ||
    (session.orgId && (row.recipientOrgId === session.orgId || row.donorOrgId === session.orgId))
  );
}

// Uploads nothing references, older than a day: a photo chosen and then abandoned, a document
// replaced before saving. Checked against every column that can hold a key before deleting.
export async function deleteOrphanUploads({ olderThanHours = 24, limit = 500, now = new Date() } = {}) {
  const { rows } = await db.execute(sql`
    select u.key from uploads u
    where u.attached_at is null and u.created_at < ${new Date(now.getTime() - olderThanHours * 3600e3).toISOString()}::timestamptz
      and not exists (select 1 from donations d where d.photo_key = u.key)
      and not exists (select 1 from organizations o where o.verification_doc_key = u.key or o.reviewed_doc_key = u.key)
      and not exists (select 1 from volunteers v where v.licence_doc_key = u.key or v.reviewed_doc_key = u.key)
      and not exists (select 1 from state_transitions t where t.evidence->>'evidenceKey' = u.key)
    order by u.created_at limit ${limit}`);
  let deleted = 0;
  for (const { key } of rows) {
    try {
      await deleteObject(key);
      await db.delete(s.uploads).where(eq(s.uploads.key, key));
      deleted++;
    } catch {
      /* retried next run */
    }
  }
  return { deleted };
}
