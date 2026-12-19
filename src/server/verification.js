// Verification evidence rules shared by the profile services and the admin decision.
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { AppError } from "./errors";

// Darpan unique IDs look like UP/2017/0123456 (state code / year / number).
export const DARPAN_ID = /^[A-Z]{2}\/\d{4}\/\d{6,8}$/;

// A new document always goes (back) to review; the previous decision does not carry over.
export function orgDocPatch(org, patch) {
  const set = {};
  if (patch.darpanId !== undefined) set.darpanId = patch.darpanId || null;
  if (patch.verificationDocKey && patch.verificationDocKey !== org.verificationDocKey) {
    Object.assign(set, {
      verificationDocKey: patch.verificationDocKey,
      verificationDocKind: org.kind === "ngo" ? "ngo_registration" : "fssai",
      verification: "pending",
      verificationNote: null,
    });
  }
  return set;
}

// BUG-15: a volunteer approved for a scooter's load cannot raise their capacity to a van's
// without a reviewer seeing it, so raising it above the approved figure re-opens review.
export function volunteerDocPatch(v, patch) {
  const set = {};
  if (patch.licenceDocKey && patch.licenceDocKey !== v.licenceDocKey)
    Object.assign(set, { licenceDocKey: patch.licenceDocKey, verification: "pending", verificationNote: null });
  if (
    v.verification === "verified" &&
    patch.capacityMeals !== undefined &&
    patch.capacityMeals > (v.verifiedCapacityMeals ?? v.capacityMeals)
  ) {
    Object.assign(set, {
      verification: "pending",
      available: false,
      verificationNote: `Capacity raised from ${v.verifiedCapacityMeals ?? v.capacityMeals} to ${patch.capacityMeals} meals; needs review`,
    });
  }
  return set;
}

// Approval needs the current document, and proof (an audit entry) that this admin opened it.
export async function assertDocumentReviewed(ctx, docKey, reviewedDocKey) {
  if (!docKey) throw new AppError("NO_DOCUMENT", "No verification document has been uploaded yet", 409);
  if (reviewedDocKey !== docKey)
    throw new AppError("DOCUMENT_CHANGED", "Open the current document before approving", 409);
  const [seen] = await db
    .select({ n: sql`count(*)::int` })
    .from(s.auditLogs)
    .where(
      and(
        eq(s.auditLogs.mode, ctx.mode),
        eq(s.auditLogs.action, "verification.document_viewed"),
        eq(s.auditLogs.resourceId, docKey),
        eq(s.auditLogs.actorId, String(ctx.actor.id ?? "")),
      ),
    );
  if (!seen?.n) throw new AppError("DOCUMENT_NOT_OPENED", "Open the document before approving", 409);
}
