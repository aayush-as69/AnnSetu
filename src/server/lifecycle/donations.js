// Creating, screening, submitting and editing donations.
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireApproval } from "../release";
import { screenDonation } from "@/lib/engine/policy";
import { canTransition, deriveDonationState } from "@/lib/engine/statemachine";
import { AppError, conflict, forbidden, notFound } from "../errors";
import { audit, recordTransition, notify, getPolicy } from "../core";
import { NO_ROLLUP, asSystem, lockDonation, now, requireRole } from "./common";
import { runMatching } from "./matching";

// ---- donations
export async function createDonation(ctx, input, exec = db) {
  requireRole(ctx, "donor", "admin");
  const orgId = input.orgId || ctx.actor.orgId;
  const [org] = await exec
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.id, orgId), eq(s.organizations.mode, ctx.mode), eq(s.organizations.kind, "donor")))
    .limit(1);
  if (!org) throw notFound("Donor organisation");
  if (ctx.actor.role === "donor" && ctx.actor.orgId !== org.id) throw forbidden();
  return exec.transaction(async (tx) => {
    const [d] = await tx
      .insert(s.donations)
      .values({
        mode: ctx.mode,
        donorOrgId: org.id,
        branchId: input.branchId,
        createdByUserId: ctx.actor.id,
        title: input.title,
        occasion: input.occasion,
        category: input.category || "cooked_meals",
        itemsDescription: input.itemsDescription,
        mealsTotal: input.mealsTotal,
        mealsAvailable: input.mealsTotal,
        weightKg: input.weightKg ?? null,
        preparedAt: input.preparedAt ? new Date(input.preparedAt) : null,
        useByAt: input.useByAt ? new Date(input.useByAt) : null,
        storage: input.storage ?? null,
        tempC: input.tempC ?? null,
        packaging: input.packaging ?? null,
        dietary: input.dietary ?? null,
        allergens: input.allergens ?? null,
        pickupFrom: input.pickupFrom ? new Date(input.pickupFrom) : now(),
        pickupUntil: input.pickupUntil ? new Date(input.pickupUntil) : null,
        pickupLat: input.pickupLat ?? org.lat,
        pickupLng: input.pickupLng ?? org.lng,
        pickupArea: input.pickupArea ?? org.area,
        pickupAddress: input.pickupAddress ?? null,
        pickupPrecise: input.pickupPrecise === true,
        photoKey: input.photoKey ?? null,
        scenarioKey: input.scenarioKey ?? null,
        correlationId: ctx.correlationId,
        state: "DRAFT",
      })
      .returning();
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: null,
      to: "DRAFT",
      reason: "Donation draft created",
      evidence: { meals: d.mealsTotal },
    });
    await audit(tx, ctx, "donation.created", "donation", d.id, { meals: d.mealsTotal });
    return d;
  });
}

export async function screenInTx(tx, ctx, d, from, policy) {
  const result = screenDonation(d, policy, now());
  const patch = {
    screening: {
      ...(d.screening?.override ? { override: d.screening.override } : {}),
      ...result,
      at: now().toISOString(),
    },
    updatedAt: now(),
  };
  if (result.outcome === "ELIGIBLE") Object.assign(patch, { state: "ELIGIBLE", holdKind: null, holdReason: null });
  else if (result.outcome === "ON_HOLD")
    Object.assign(patch, { state: "ON_HOLD", holdKind: result.holdKind, holdReason: result.reason });
  else Object.assign(patch, { state: "REJECTED", holdKind: null, holdReason: result.reason });
  await tx.update(s.donations).set(patch).where(eq(s.donations.id, d.id));
  await recordTransition(tx, ctx, {
    entityType: "donation",
    entityId: d.id,
    from,
    to: patch.state,
    reason: result.reason,
    evidence: { checks: result.checks, policyVersion: result.policyVersion },
  });
  await audit(tx, ctx, "donation.screened", "donation", d.id, { outcome: result.outcome });
  if (patch.state === "ON_HOLD")
    await notify(tx, ctx, { role: "admin", message: `Donation "${d.title}" is on hold: ${result.reason}` });
  return patch.state;
}

export async function submitDonation(ctx, donationId, opts = {}) {
  const { autoMatch = true } = opts;
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  const state = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (ctx.actor.role === "donor" && ctx.actor.orgId !== d.donorOrgId) throw forbidden();
    if (d.state !== "DRAFT") throw conflict(`Donation is ${d.state}, not DRAFT`, "INVALID_STATE");
    const [org] = await tx.select().from(s.organizations).where(eq(s.organizations.id, d.donorOrgId)).limit(1);
    if (org.verification !== "verified")
      throw new AppError(
        "ORG_NOT_VERIFIED",
        "Your organisation must be verified by AnnSetu before donations can be submitted",
        403,
      );
    await tx
      .update(s.donations)
      .set({ state: "SUBMITTED", submittedAt: now(), updatedAt: now() })
      .where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: "DRAFT",
      to: "SUBMITTED",
      reason: "Submitted by donor",
    });
    await tx.update(s.donations).set({ state: "SCREENING" }).where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: "SUBMITTED",
      to: "SCREENING",
      reason: "Automated eligibility screening started",
    });
    return screenInTx(tx, ctx, { ...d, state: "SCREENING" }, "SCREENING", policy);
  });
  let match = null;
  if (state === "ELIGIBLE" && autoMatch) match = await runMatching(asSystem(ctx), donationId, {});
  return { state, match, donation: await getDonationRow(ctx.mode, donationId) };
}

export const EDITABLE = [
  "title",
  "occasion",
  "itemsDescription",
  "mealsTotal",
  "weightKg",
  "preparedAt",
  "useByAt",
  "storage",
  "tempC",
  "packaging",
  "dietary",
  "allergens",
  "pickupFrom",
  "pickupUntil",
  "pickupLat",
  "pickupLng",
  "pickupArea",
  "pickupAddress",
  "photoKey",
];
export async function updateDonationInfo(ctx, donationId, patch, opts = {}) {
  const policy = await getPolicy(ctx.mode);
  const state = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (ctx.actor.role === "donor" && ctx.actor.orgId !== d.donorOrgId) throw forbidden();
    if (!["DRAFT", "ON_HOLD"].includes(d.state))
      throw conflict("Only draft or on-hold donations can be edited", "INVALID_STATE");
    if (d.state === "ON_HOLD" && d.holdKind !== "missing_info")
      throw conflict("This hold is under manual review and cannot be edited by the donor", "INVALID_STATE");
    const set = {};
    for (const k of EDITABLE)
      if (patch[k] !== undefined)
        set[k] =
          ["preparedAt", "useByAt", "pickupFrom", "pickupUntil"].includes(k) && patch[k]
            ? new Date(patch[k])
            : patch[k];
    if (set.mealsTotal != null) {
      set.mealsAvailable = set.mealsTotal;
    }
    if (Number.isFinite(patch.pickupLat) && Number.isFinite(patch.pickupLng)) set.pickupPrecise = true;
    await tx
      .update(s.donations)
      .set({ ...set, updatedAt: now() })
      .where(eq(s.donations.id, d.id));
    await audit(tx, ctx, "donation.updated", "donation", d.id, { fields: Object.keys(set) });
    if (d.state === "DRAFT") return "DRAFT";
    await tx.update(s.donations).set({ state: "SCREENING" }).where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: "ON_HOLD",
      to: "SCREENING",
      reason: "Missing information supplied; re-screening",
    });
    const fresh = (await tx.select().from(s.donations).where(eq(s.donations.id, d.id)))[0];
    return screenInTx(tx, ctx, fresh, "SCREENING", policy);
  });
  if (state === "ELIGIBLE" && opts.autoMatch !== false) await runMatching(asSystem(ctx), donationId, {});
  return getDonationRow(ctx.mode, donationId);
}

export async function getDonationRow(mode, id) {
  const [d] = await db
    .select()
    .from(s.donations)
    .where(and(eq(s.donations.id, id), eq(s.donations.mode, mode)))
    .limit(1);
  return d || null;
}

export async function rollupDonation(tx, ctx, donationId, reason = "Derived from allocation states") {
  const [d] = await tx.select().from(s.donations).where(eq(s.donations.id, donationId)).limit(1);
  if (!d || NO_ROLLUP.includes(d.state)) return d;
  const rows = await tx
    .select({ state: s.allocations.state })
    .from(s.allocations)
    .where(eq(s.allocations.donationId, donationId));
  const next = deriveDonationState(
    d.mealsAvailable,
    rows.map((r) => r.state),
  );
  if (next === d.state || !canTransition("donation", d.state, next)) return d;
  await tx
    .update(s.donations)
    .set({ state: next, updatedAt: now(), version: sql`${s.donations.version} + 1` })
    .where(eq(s.donations.id, donationId));
  await recordTransition(tx, ctx, { entityType: "donation", entityId: donationId, from: d.state, to: next, reason });
  return { ...d, state: next };
}
