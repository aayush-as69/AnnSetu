// Verification decisions and profile updates for organisations and volunteers.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { notFound, badRequest } from "../errors";
import { audit } from "../core";
import { orgDocPatch, volunteerDocPatch, assertDocumentReviewed } from "../verification";
import { recomputeCapacity } from "../operations";
import { istDay } from "@/lib/engine/ist";
import { now, requireRole } from "./common";

// ---- verification of organisations / volunteers
export async function verifyEntity(ctx, type, id, decision, note = "", reviewedDocKey = null) {
  requireRole(ctx, "admin");
  if (!["verified", "rejected"].includes(decision)) throw badRequest("Decision must be verified or rejected");
  const table = type === "volunteer" ? s.volunteers : s.organizations;
  const [cur] = await db
    .select()
    .from(table)
    .where(and(eq(table.id, id), eq(table.mode, ctx.mode)));
  if (!cur) throw notFound("Entity");
  const docKey = type === "volunteer" ? cur.licenceDocKey : cur.verificationDocKey;
  const set = { verification: decision, verificationNote: note || null };
  if (decision === "verified") {
    await assertDocumentReviewed(ctx, docKey, reviewedDocKey);
    Object.assign(
      set,
      { reviewedDocKey: docKey, reviewedAt: now() },
      type === "volunteer" ? { verifiedCapacityMeals: cur.capacityMeals } : {},
    );
  }
  const upd = await db
    .update(table)
    .set(set)
    .where(and(eq(table.id, id), eq(table.mode, ctx.mode)))
    .returning();
  if (!upd.length) throw notFound("Entity");
  await audit(db, ctx, `verification.${decision}`, type, id, {
    note,
    reviewedDocKey: decision === "verified" ? docKey : undefined,
  });
  return { id, verification: decision };
}

// ---- profile updates
export async function updateNgoProfile(ctx, patch, opts = {}) {
  requireRole(ctx, "ngo");
  const [o] = await db
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.id, ctx.actor.orgId), eq(s.organizations.mode, ctx.mode)))
    .limit(1);
  if (!o) throw notFound("Organisation");
  const set = {};
  for (const k of [
    "demandMeals",
    "openFrom",
    "openTo",
    "dietaryAccepts",
    "allowsHotFood",
    "requiresSealedPackaging",
    "maxHoursSincePrep",
    "requirementsNote",
    "phone",
    "area",
    "address",
    "lat",
    "lng",
    "name",
  ])
    if (patch[k] !== undefined) set[k] = patch[k];
  if (patch.capacityMealsPerDay !== undefined) set.capacityMealsPerDay = patch.capacityMealsPerDay;
  if (patch.whatsappOptIn !== undefined)
    Object.assign(set, {
      whatsappOptIn: patch.whatsappOptIn,
      whatsappOptInAt: patch.whatsappOptIn ? new Date() : null,
    });
  Object.assign(set, orgDocPatch(o, patch));
  await db.transaction(async (tx) => {
    await tx.update(s.organizations).set(set).where(eq(s.organizations.id, o.id));
    // Remaining capacity is recounted from today's commitments, never adjusted by a delta.
    if (set.capacityMealsPerDay !== undefined)
      await recomputeCapacity(tx, ctx.mode, { orgId: o.id, now: opts.now || now() });
    if (set.demandMeals !== undefined)
      await tx
        .insert(s.demandLog)
        .values({
          orgId: o.id,
          mode: ctx.mode,
          day: istDay(new Date()),
          meals: set.demandMeals,
        })
        .onConflictDoUpdate({
          target: [s.demandLog.mode, s.demandLog.orgId, s.demandLog.day],
          set: { meals: set.demandMeals },
        });
  });
  await audit(db, ctx, "org.profile_updated", "organization", o.id, { fields: Object.keys(set) });
  return { ok: true };
}

export async function updateDonorProfile(ctx, patch) {
  requireRole(ctx, "donor");
  const set = {};
  for (const k of ["name", "phone", "area", "address", "lat", "lng", "fssaiLicense", "subtype", "contactName"])
    if (patch[k] !== undefined) set[k] = patch[k];
  const [o] = await db
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.id, ctx.actor.orgId), eq(s.organizations.mode, ctx.mode)));
  if (!o) throw notFound("Organisation");
  Object.assign(set, orgDocPatch(o, patch));
  await db
    .update(s.organizations)
    .set(set)
    .where(and(eq(s.organizations.id, ctx.actor.orgId), eq(s.organizations.mode, ctx.mode)));
  await audit(db, ctx, "org.profile_updated", "organization", ctx.actor.orgId, { fields: Object.keys(set) });
  return { ok: true };
}

export async function updateVolunteerProfile(ctx, patch) {
  requireRole(ctx, "volunteer");
  const set = {};
  for (const k of ["available", "vehicle", "capacityMeals", "area", "lat", "lng", "phone", "idType", "idLast4", "name"])
    if (patch[k] !== undefined) set[k] = patch[k];
  if (patch.whatsappOptIn !== undefined)
    Object.assign(set, {
      whatsappOptIn: patch.whatsappOptIn,
      whatsappOptInAt: patch.whatsappOptIn ? new Date() : null,
    });
  const [v] = await db
    .select()
    .from(s.volunteers)
    .where(and(eq(s.volunteers.id, ctx.actor.volunteerId), eq(s.volunteers.mode, ctx.mode)));
  if (!v) throw notFound("Volunteer");
  Object.assign(set, volunteerDocPatch(v, patch));
  await db
    .update(s.volunteers)
    .set(set)
    .where(and(eq(s.volunteers.id, ctx.actor.volunteerId), eq(s.volunteers.mode, ctx.mode)));
  await audit(db, ctx, "volunteer.profile_updated", "volunteer", ctx.actor.volunteerId, { fields: Object.keys(set) });
  return { ok: true };
}
