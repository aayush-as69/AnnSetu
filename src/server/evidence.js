// Uploaded files: type checks and private storage (local disk or an S3-compatible bucket through
// ./storage), plus ownership and access. Every upload is recorded with its owner and purpose;
// reading one goes through canViewEvidence, never through the storage key alone.
import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { AppError, notFound } from "./errors";
import { audit } from "./core";
import { deleteObject, getObject, putObject } from "./storage";
import * as q from "./queries";

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
const TYPE_OF = Object.fromEntries(Object.entries(EXT).map(([k, v]) => [v, k]));
export const EVIDENCE_KEY = /^[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/;
const ALLOWED = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] };
export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

function sniff(buf) {
  for (const [mime, sig] of Object.entries(ALLOWED)) if (sig.every((b, i) => buf[i] === b)) return mime;
  if (buf.length > 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP")
    return "image/webp";
  if (buf.length > 5 && buf.slice(0, 5).toString() === "%PDF-") return "application/pdf";
  return null;
}

// Private evidence storage through server/storage.js (local disk or an S3-compatible bucket).
// PDFs are accepted only for verification documents (licences are often scanned to PDF).
export async function putEvidence(buffer, declaredType, { allowPdf = false, key: fixedKey } = {}) {
  if (buffer.length > MAX_UPLOAD_BYTES) throw new AppError("FILE_TOO_LARGE", "File must be 3 MB or smaller", 413);
  const type = sniff(buffer);
  const okType = type && (type !== "application/pdf" || allowPdf);
  if (!okType || (declaredType && declaredType !== type))
    throw new AppError(
      "FILE_TYPE",
      allowPdf ? "Only JPEG, PNG, WebP or PDF files are accepted" : "Only JPEG, PNG or WebP images are accepted",
      415,
    );
  const ext = EXT[type];
  const key = fixedKey || `${crypto.randomUUID()}.${ext}`;
  await putObject(key, buffer, type);
  return { key, type };
}

export async function getEvidence(key) {
  if (!EVIDENCE_KEY.test(key)) throw new AppError("NOT_FOUND", "Not found", 404);
  const type = TYPE_OF[key.split(".").pop()];
  try {
    return { type, body: await getObject(key) };
  } catch {
    throw new AppError("NOT_FOUND", "Not found", 404);
  }
}

export const evidenceType = (key) => TYPE_OF[String(key).split(".").pop()];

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
