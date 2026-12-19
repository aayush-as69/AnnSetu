// Rescue orchestration service: donation lifecycle, atomic inventory reservation, volunteer
// assignment, verified handovers, recovery and expiry. All inventory moves use row locks plus
// conditional UPDATEs inside a transaction so concurrent requests cannot double-allocate.
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql, ne } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireApproval } from "./release";
import { screenDonation } from "@/lib/engine/policy";
import {
  slotsAt,
  openFor,
  rankRecipients,
  planAllocation,
  rankVolunteers,
  volunteerReliability,
} from "@/lib/engine/matching";
import {
  canTransition,
  deriveDonationState,
  PRE_PICKUP_STATES,
  VOLUNTEER_BUSY_STATES,
  ACTIVE_ALLOCATION_STATES,
} from "@/lib/engine/statemachine";
import { AppError, conflict, forbidden, notFound, badRequest } from "./errors";
import {
  audit,
  recordTransition,
  notify,
  getPolicy,
  getFlags,
  issueToken,
  activeToken,
  deriveCode,
  preflightToken,
  consumeToken,
  makeCtx,
} from "./core";
import { queueAlert } from "./messaging";
import { orgDocPatch, volunteerDocPatch, assertDocumentReviewed } from "./verification";
import { recomputeCapacity } from "./operations";

const now = () => new Date();
const asSystem = (ctx, label = "AnnSetu engine") => ({
  ...ctx,
  actor: { type: "system", id: null, label, role: "system" },
});
const requireRole = (ctx, ...roles) => {
  if (!roles.includes(ctx.actor.role) && ctx.actor.role !== "system") throw forbidden();
};
const NO_ROLLUP = [
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "ELIGIBLE",
  "ON_HOLD",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "FAILED",
];
const MATCHABLE = ["ELIGIBLE", "MATCHING", "PARTIALLY_ALLOCATED", "RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"];

const lockDonation = async (tx, mode, id) => {
  const [d] = await tx
    .select()
    .from(s.donations)
    .where(and(eq(s.donations.id, id), eq(s.donations.mode, mode)))
    .for("update")
    .limit(1);
  if (!d) throw notFound("Donation");
  return d;
};
const lockAllocation = async (tx, mode, id) => {
  const [a] = await tx
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, id), eq(s.allocations.mode, mode)))
    .for("update")
    .limit(1);
  if (!a) throw notFound("Allocation");
  return a;
};

// ---------------------------------------------------------------- donations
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

async function screenInTx(tx, ctx, d, from, policy) {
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

const EDITABLE = [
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

async function rollupDonation(tx, ctx, donationId, reason = "Derived from allocation states") {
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

// ---------------------------------------------------------------- matching & reservation
async function loadMatchContext(tx, mode) {
  const orgs = await tx
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.mode, mode), eq(s.organizations.kind, "ngo")));
  const vols = await tx.select().from(s.volunteers).where(eq(s.volunteers.mode, mode));
  const busyRows = await tx
    .select({ id: s.allocations.volunteerId, n: sql`count(*)::int` })
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        inArray(s.allocations.state, VOLUNTEER_BUSY_STATES),
        sql`${s.allocations.volunteerId} is not null`,
      ),
    )
    .groupBy(s.allocations.volunteerId);
  const busy = new Map(busyRows.map((r) => [r.id, r.n]));
  return { orgs, vols, busy };
}

const withBusy = (vols, busy, policy) =>
  vols.map((v) => ({ ...v, busy: (busy.get(v.id) || 0) >= policy.maxActiveMissionsPerVolunteer }));

// Read-only preview of the engine output for a donation (used by UI explanations and the demo).
export async function previewMatching(ctx, donationId) {
  const d = await getDonationRow(ctx.mode, donationId);
  if (!d) throw notFound("Donation");
  const policy = await getPolicy(ctx.mode);
  const flags = await getFlags(ctx.mode);
  const { orgs, vols, busy } = await loadMatchContext(db, ctx.mode);
  const volunteers = withBusy(vols, busy, policy);
  const { ranked: rankedAll, excluded } = rankRecipients(d, orgs, {
    now: now(),
    policy,
    degraded: flags.routingDegraded,
    volunteers,
  });
  const ranked = await withWindowRoom(db, ctx.mode, rankedAll, excluded);
  const maxVehicle = ranked.length
    ? Math.max(
        ...volunteers
          .filter((v) => v.verification === "verified" && v.available && !v.busy)
          .map((v) => v.capacityMeals),
        0,
      )
    : 0;
  const { plan, unallocated } = planAllocation(d.mealsAvailable, ranked, { maxVehicle: maxVehicle || Infinity });
  return {
    degradedRouting: flags.routingDegraded,
    policyVersion: policy.version,
    weights: policy.weights,
    ranked: ranked.map(({ org, ...r }) => ({ ...r, org: undefined })),
    excluded,
    plan: plan.map((p) => ({ orgId: p.orgId, name: p.name, meals: p.meals, part: p.part, parts: p.parts })),
    unallocated,
  };
}

// Meals each window key has already taken: anything reserved or delivered against it, minus
// allocations that were released. Delivered food counts what the recipient accepted.
async function windowUse(exec, mode, keys) {
  if (!keys.length) return new Map();
  const list = sql.join(
    keys.map((k) => sql`${k}`),
    sql`, `,
  );
  const { rows } = await exec.execute(sql`
    select explanation->'facts'->>'windowKey' as key,
      coalesce(sum(case when state in ('COMPLETED','DELIVERED') then coalesce(accepted_meals, meals) else meals end), 0)::int as n
    from allocations
    where mode = ${mode} and explanation->'facts'->>'windowKey' in (${list})
      and state not in ('FAILED','REJECTED','EXPIRED','CANCELLED')
    group by 1`);
  return new Map(rows.map((r) => [r.key, Number(r.n)]));
}

async function withWindowRoom(exec, mode, ranked, excluded) {
  const keys = ranked.flatMap((r) => (r.facts.windows || []).map((w) => w.key));
  const used = await windowUse(exec, mode, keys);
  const out = [];
  for (const r of ranked) {
    if (!r.facts.windows) {
      out.push(r);
      continue;
    }
    const windows = r.facts.windows.map((w) => ({ ...w, remaining: Math.max(0, w.meals - (used.get(w.key) || 0)) }));
    const room = windows.reduce((n, w) => n + w.remaining, 0);
    if (room <= 0) {
      const open = windows.map((w) => `${w.start}-${w.end}`).join(", ");
      excluded.push({
        orgId: r.orgId,
        name: r.name,
        reasons: [`Service window ${open} IST is already fully booked; remaining demand is for a later window`],
      });
      continue;
    }
    out.push({ ...r, quantity: Math.min(r.quantity, room), facts: { ...r.facts, windows } });
  }
  return out;
}

// Reserves inventory only. Volunteers are assigned after the recipient accepts (recipientDecision),
// so nobody is dispatched to food a recipient may still decline. `opts` is kept for callers.
// Date plus ten hex characters of the allocation id; a unique index backs this up.
export const receiptNumber = (allocationId, at) =>
  `AS-${at.toISOString().slice(0, 10).replace(/-/g, "")}-${allocationId.replace(/-/g, "").slice(0, 10).toUpperCase()}`;

export async function runMatching(ctx, donationId, opts = {}) {
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  const flags = await getFlags(ctx.mode);
  const out = await db.transaction(async (tx) => {
    let d = await lockDonation(tx, ctx.mode, donationId);
    if (!MATCHABLE.includes(d.state)) throw conflict(`Donation in state ${d.state} cannot be matched`, "INVALID_STATE");
    if (d.mealsAvailable <= 0) return { created: [], blocked: null, note: "No unallocated inventory" };

    // Dispatch blocking: re-screen with the current time before reserving anything.
    const scr = screenDonation({ ...d, state: "SCREENING" }, policy, now());
    const overridden = d.screening?.override && scr.outcome === "ON_HOLD" && scr.holdKind === "manual_review";
    if (scr.outcome !== "ELIGIBLE" && !overridden) {
      if (["ELIGIBLE", "MATCHING"].includes(d.state)) {
        const to = scr.outcome === "ON_HOLD" ? "ON_HOLD" : "EXPIRED";
        await tx
          .update(s.donations)
          .set({ state: to, holdKind: scr.holdKind, holdReason: scr.reason, updatedAt: now() })
          .where(eq(s.donations.id, d.id));
        await recordTransition(tx, ctx, {
          entityType: "donation",
          entityId: d.id,
          from: d.state,
          to,
          reason: `Dispatch blocked on re-screening: ${scr.reason}`,
          evidence: { checks: scr.checks },
        });
      }
      return { created: [], blocked: scr.reason };
    }
    if (d.state === "ELIGIBLE") {
      await tx.update(s.donations).set({ state: "MATCHING", updatedAt: now() }).where(eq(s.donations.id, d.id));
      await recordTransition(tx, ctx, {
        entityType: "donation",
        entityId: d.id,
        from: "ELIGIBLE",
        to: "MATCHING",
        reason: "Matching engine started",
      });
      d = { ...d, state: "MATCHING" };
    }
    const { orgs, vols, busy } = await loadMatchContext(tx, ctx.mode);
    const volunteers = withBusy(vols, busy, policy);
    const { ranked: rankedAll, excluded } = rankRecipients(d, orgs, {
      now: now(),
      policy,
      degraded: flags.routingDegraded,
      volunteers,
    });
    // A recipient's open service window may already be fully booked while it still shows demand
    // for a later window. Plan only against what each open window can still take, so the food
    // goes to the next recipient instead of being planned for a window that is full.
    const ranked = await withWindowRoom(tx, ctx.mode, rankedAll, excluded);
    const maxVehicle = Math.max(
      0,
      ...volunteers.filter((v) => v.verification === "verified" && v.available && !v.busy).map((v) => v.capacityMeals),
    );
    const { plan, unallocated } = planAllocation(d.mealsAvailable, ranked, { maxVehicle: maxVehicle || Infinity });

    // Reserve in org-id order (consistent lock ordering avoids deadlocks between donations).
    const ordered = [...plan].sort((a, b) => (a.orgId < b.orgId ? -1 : a.orgId > b.orgId ? 1 : a.part - b.part));
    const created = [];
    const locked = new Map();
    let left = d.mealsAvailable;
    for (const item of ordered) {
      if (!locked.has(item.orgId)) {
        const [o] = await tx
          .select()
          .from(s.organizations)
          .where(eq(s.organizations.id, item.orgId))
          .for("update")
          .limit(1);
        const windows = o.serviceWindows ? slotsAt(o, new Date(item.facts.arrivalAt)) : null;
        if (windows)
          for (const w of windows) {
            const used = await tx.execute(
              sql`select coalesce(sum(case when state in ('COMPLETED','DELIVERED') then coalesce(accepted_meals,meals) else meals end),0) as n from allocations where recipient_org_id=${o.id} and mode=${ctx.mode} and explanation->'facts'->>'windowKey'=${w.key} and state not in ('FAILED','REJECTED','EXPIRED','CANCELLED')`,
            );
            w.remaining = Math.max(0, w.meals - Number(used.rows[0].n));
          }
        locked.set(item.orgId, { demand: o.demandMeals, cap: o.capacityRemaining, windows });
      }
      const st = locked.get(item.orgId);
      const slot = st.windows?.find((w) => w.remaining > 0);
      if (st.windows && !slot) continue;
      const n = Math.min(item.meals, st.demand, st.cap, left, slot?.remaining ?? Infinity);
      if (slot && n > 0) {
        slot.remaining -= n;
        item.facts = { ...item.facts, windowKey: slot.key };
        if (item.meals > n && slot.remaining === 0) ordered.push({ ...item, meals: item.meals - n });
      }
      if (n <= 0) continue;
      const dd = await tx
        .update(s.donations)
        .set({ mealsAvailable: sql`${s.donations.mealsAvailable} - ${n}`, updatedAt: now() })
        .where(and(eq(s.donations.id, d.id), sql`${s.donations.mealsAvailable} >= ${n}`))
        .returning({ a: s.donations.mealsAvailable });
      if (!dd.length) continue;
      const oo = await tx
        .update(s.organizations)
        .set({
          demandMeals: sql`${s.organizations.demandMeals} - ${n}`,
          capacityRemaining: sql`${s.organizations.capacityRemaining} - ${n}`,
        })
        .where(
          and(
            eq(s.organizations.id, item.orgId),
            sql`${s.organizations.demandMeals} >= ${n}`,
            sql`${s.organizations.capacityRemaining} >= ${n}`,
          ),
        )
        .returning({ id: s.organizations.id });
      if (!oo.length) throw new AppError("RESERVE_RACE", "Recipient demand changed during reservation", 409);
      st.demand -= n;
      st.cap -= n;
      left -= n;
      const [alloc] = await tx
        .insert(s.allocations)
        .values({
          mode: ctx.mode,
          donationId: d.id,
          recipientOrgId: item.orgId,
          meals: n,
          state: "RESERVED",
          distanceKm: item.facts.distanceKm,
          etaMinutes: item.facts.etaMinutes,
          score: item.score,
          reservedUntil: new Date(now().getTime() + policy.acceptanceWindowMinutes * 60000),
          correlationId: ctx.correlationId,
          explanation: {
            lines: item.explanation,
            parts: item.parts,
            weights: policy.weights,
            facts: item.facts,
            policyVersion: policy.version,
            degradedRouting: flags.routingDegraded,
            part: item.part,
            parts_total: item.parts,
          },
        })
        .returning();
      await recordTransition(tx, ctx, {
        entityType: "allocation",
        entityId: alloc.id,
        donationId: d.id,
        from: null,
        to: "RESERVED",
        reason: `Reserved ${n} meals for ${item.name}`,
        evidence: { score: item.score, explanation: item.explanation },
      });
      await notify(tx, ctx, {
        orgId: item.orgId,
        message: `Proposed allocation: ${n} meals from "${d.title}" — accept before ${alloc.reservedUntil.toISOString()}`,
      });
      await queueAlert(tx, ctx, { kind: "proposal", allocationId: alloc.id });
      created.push(alloc.id);
    }
    const summary = {
      at: now().toISOString(),
      policyVersion: policy.version,
      degradedRouting: flags.routingDegraded,
      ranked: ranked.map((r) => ({
        orgId: r.orgId,
        name: r.name,
        score: r.score,
        quantity: r.quantity,
        explanation: r.explanation,
        parts: r.parts,
        facts: r.facts,
      })),
      excluded,
      unallocated: left,
    };
    await tx.update(s.donations).set({ matchSummary: summary, updatedAt: now() }).where(eq(s.donations.id, d.id));
    await rollupDonation(
      tx,
      ctx,
      d.id,
      created.length ? `Reserved ${created.length} allocation(s)` : "No eligible recipient found",
    );
    await audit(tx, ctx, "matching.completed", "donation", d.id, {
      created: created.length,
      unallocated: left,
      eligible: ranked.length,
      excluded: excluded.length,
    });
    return { created, blocked: null, summary };
  });
  return { ...out, assigned: [] };
}

// ---------------------------------------------------------------- volunteer assignment
export async function autoAssignVolunteer(ctx, allocationId) {
  const policy = await getPolicy(ctx.mode);
  const flags = await getFlags(ctx.mode);
  const [a] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a || a.volunteerId || !["RESERVED", "REASSIGNING"].includes(a.state))
    return { assigned: null, reason: "not assignable" };
  if (!a.recipientAcceptedAt) return { assigned: null, reason: "waiting for recipient acceptance" };
  const [d] = await db.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
  const [recipient] = await db.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId)).limit(1);
  const { vols, busy } = await loadMatchContext(db, ctx.mode);
  const { candidates, excluded } = rankVolunteers(a, {
    donation: d,
    recipient,
    volunteers: withBusy(vols, busy, policy),
    now: now(),
    policy,
    degraded: flags.routingDegraded,
  });
  for (const c of candidates) {
    try {
      await claimAsVolunteer(ctx, allocationId, c.volunteerId, { source: "auto-assignment", candidate: c });
      return {
        assigned: { volunteerId: c.volunteerId, name: c.name, explanation: c.explanation, arrivalAt: c.arrivalAt },
        candidates: candidates.length,
        excluded,
      };
    } catch (e) {
      if (!(e instanceof AppError) || e.status !== 409) throw e;
    }
  }
  if (a.state === "REASSIGNING" || candidates.length === 0) {
    await db.transaction(async (tx) =>
      notify(tx, ctx, {
        role: "admin",
        message: `No feasible volunteer for ${a.meals} meals (allocation ${a.id.slice(0, 8)}); search continues.`,
      }),
    );
  }
  return { assigned: null, candidates: 0, excluded };
}

export async function claimAsVolunteer(ctx, allocationId, volunteerId, opts = {}) {
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  return db.transaction(async (tx) => {
    const [v] = await tx
      .select()
      .from(s.volunteers)
      .where(and(eq(s.volunteers.id, volunteerId), eq(s.volunteers.mode, ctx.mode)))
      .for("update")
      .limit(1);
    if (!v) throw notFound("Volunteer");
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== volunteerId) throw forbidden();
    if (v.verification !== "verified") throw forbidden("Volunteer identity is not verified yet");
    if (!v.available && opts.source !== "auto-assignment")
      throw conflict("Mark yourself available before accepting missions", "NOT_AVAILABLE");
    const [{ n }] = await tx
      .select({ n: sql`count(*)::int` })
      .from(s.allocations)
      .where(and(eq(s.allocations.volunteerId, v.id), inArray(s.allocations.state, VOLUNTEER_BUSY_STATES)));
    if (n >= policy.maxActiveMissionsPerVolunteer)
      throw conflict("Volunteer is already on an active mission", "ALREADY_ON_MISSION");
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (a.volunteerId) throw conflict("Another volunteer already accepted this task", "ALREADY_CLAIMED");
    if (!["RESERVED", "REASSIGNING"].includes(a.state)) throw conflict(`Allocation is ${a.state}`, "INVALID_STATE");
    if (!a.recipientAcceptedAt) throw conflict("The recipient has not accepted this allocation yet", "NOT_ACCEPTED");
    if ((a.excludedVolunteerIds || []).includes(v.id)) throw conflict("You cancelled this mission earlier", "EXCLUDED");
    if (v.capacityMeals < a.meals)
      throw conflict(`Vehicle capacity ${v.capacityMeals} is below ${a.meals} meals`, "CAPACITY");
    const [target] = await tx.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId));
    if (target.serviceWindows || a.explanation?.facts?.windowKey) {
      const [batch] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
      const ranked = rankVolunteers(a, { donation: batch, recipient: target, volunteers: [v], now: now(), policy });
      if (!ranked.candidates.length) throw conflict("Outside the scheduled service window", "WINDOW_CLOSED");
    }
    const upd = await tx
      .update(s.allocations)
      .set({
        volunteerId: v.id,
        state: "VOLUNTEER_ASSIGNED",
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
        feasibility: opts.candidate
          ? {
              pickupEtaMinutes: opts.candidate.pickupEtaMinutes,
              toPickupKm: opts.candidate.toPickupKm,
              arrivalAt: opts.candidate.arrivalAt,
              feasible: true,
              recalculatedAt: now().toISOString(),
            }
          : a.feasibility,
      })
      .where(
        and(
          eq(s.allocations.id, a.id),
          isNull(s.allocations.volunteerId),
          inArray(s.allocations.state, ["RESERVED", "REASSIGNING"]),
        ),
      )
      .returning();
    if (!upd.length) throw conflict("Another volunteer already accepted this task", "ALREADY_CLAIMED");
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: a.state,
      to: "VOLUNTEER_ASSIGNED",
      reason:
        opts.source === "auto-assignment"
          ? `Auto-assigned ${v.name} (${opts.candidate?.explanation?.[0] || "best feasible volunteer"})`
          : `${v.name} accepted the task`,
      evidence: { volunteerId: v.id, candidate: opts.candidate || null },
    });
    await issueToken(tx, ctx.mode, a.id, "pickup");
    await notify(tx, ctx, { volunteerId: v.id, message: `Mission assigned: ${a.meals} meals pickup` });
    await queueAlert(tx, ctx, { kind: "assignment", allocationId: a.id });
    const [donation] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
    await notify(tx, ctx, { orgId: donation.donorOrgId, message: `${v.name} is assigned to collect ${a.meals} meals` });
    await rollupDonation(tx, ctx, a.donationId, "Volunteer assigned");
    await audit(tx, ctx, "allocation.volunteer_assigned", "allocation", a.id, { volunteerId: v.id });
    return { allocationId: a.id, volunteerId: v.id, state: "VOLUNTEER_ASSIGNED" };
  });
}

export async function volunteerCancel(ctx, allocationId, reason = "Volunteer unavailable") {
  const result = await db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (a.state !== "VOLUNTEER_ASSIGNED")
      throw conflict(
        `Cannot cancel while ${a.state}. After pickup, report a failure or dispute instead.`,
        "INVALID_STATE",
      );
    const vid = a.volunteerId;
    await tx
      .update(s.allocations)
      .set({
        volunteerId: null,
        state: "REASSIGNING",
        excludedVolunteerIds: sql`array_append(${s.allocations.excludedVolunteerIds}, ${vid}::uuid)`,
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
        feasibility: null,
      })
      .where(and(eq(s.allocations.id, a.id), eq(s.allocations.state, "VOLUNTEER_ASSIGNED")));
    await tx
      .update(s.verificationTokens)
      .set({ supersededAt: now() })
      .where(and(eq(s.verificationTokens.allocationId, a.id), isNull(s.verificationTokens.usedAt)));
    const [v] = await tx.select().from(s.volunteers).where(eq(s.volunteers.id, vid)).for("update");
    const cancelled = v.cancelledCount + 1;
    await tx
      .update(s.volunteers)
      .set({ cancelledCount: cancelled, reliability: volunteerReliability(v.completedCount, cancelled) })
      .where(eq(s.volunteers.id, vid));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "VOLUNTEER_ASSIGNED",
      to: "REASSIGNING",
      reason: `Volunteer cancelled: ${reason}`,
      evidence: { volunteerId: vid },
    });
    await rollupDonation(tx, ctx, a.donationId, "Volunteer cancelled; reassigning");
    await audit(tx, ctx, "allocation.volunteer_cancelled", "allocation", a.id, { volunteerId: vid, reason });
    return { volunteerName: v.name };
  });
  const re = await autoAssignVolunteer(asSystem(ctx, "Automatic reassignment"), allocationId);
  return { cancelled: true, ...result, replacement: re.assigned };
}

// ---------------------------------------------------------------- release / recipient decisions
export async function releaseAllocation(tx, ctx, a, toState, reason, evidence = {}) {
  const upd = await tx
    .update(s.allocations)
    .set({ state: toState, updatedAt: now(), version: sql`${s.allocations.version} + 1` })
    .where(and(eq(s.allocations.id, a.id), inArray(s.allocations.state, PRE_PICKUP_STATES)))
    .returning();
  if (!upd.length) return false; // already released or advanced: idempotent
  await recordTransition(tx, ctx, {
    entityType: "allocation",
    entityId: a.id,
    donationId: a.donationId,
    from: upd[0].state === toState ? a.state : a.state,
    to: toState,
    reason,
    evidence,
  });
  await tx
    .update(s.donations)
    .set({ mealsAvailable: sql`${s.donations.mealsAvailable} + ${a.meals}`, updatedAt: now() })
    .where(eq(s.donations.id, a.donationId));
  await tx
    .update(s.organizations)
    .set({
      demandMeals: sql`${s.organizations.demandMeals} + ${a.meals}`,
      capacityRemaining: sql`${s.organizations.capacityRemaining} + ${a.meals}`,
    })
    .where(eq(s.organizations.id, a.recipientOrgId));
  await tx
    .update(s.verificationTokens)
    .set({ supersededAt: now() })
    .where(and(eq(s.verificationTokens.allocationId, a.id), isNull(s.verificationTokens.usedAt)));
  return true;
}

export async function recipientDecision(ctx, allocationId, decision, reason = "") {
  requireRole(ctx, "ngo", "admin");
  const out = await db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "ngo" && ctx.actor.orgId !== a.recipientOrgId) throw forbidden();
    if (!PRE_PICKUP_STATES.includes(a.state)) throw conflict(`Allocation is already ${a.state}`, "INVALID_STATE");
    if (decision === "accept") {
      if (a.recipientAcceptedAt) return { accepted: true, already: true };
      if (a.reservedUntil < now())
        throw new AppError("WINDOW_EXPIRED", "The acceptance window for this reservation has expired", 410);
      await tx
        .update(s.allocations)
        .set({ recipientAcceptedAt: now(), updatedAt: now() })
        .where(and(eq(s.allocations.id, a.id), isNull(s.allocations.recipientAcceptedAt)));
      await audit(tx, ctx, "allocation.recipient_accepted", "allocation", a.id, { meals: a.meals });
      const [don] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
      await notify(tx, ctx, {
        orgId: don.donorOrgId,
        message: `Recipient accepted ${a.meals} meals from "${don.title}"`,
      });
      return { accepted: true, donationId: a.donationId };
    }
    if (!reason || reason.trim().length < 3) throw badRequest("A rejection reason is required");
    await releaseAllocation(tx, ctx, a, "REJECTED", `Recipient rejected: ${reason}`, { reason });
    await tx
      .update(s.donations)
      .set({ excludedOrgIds: sql`array_append(${s.donations.excludedOrgIds}, ${a.recipientOrgId}::uuid)` })
      .where(eq(s.donations.id, a.donationId));
    await rollupDonation(tx, ctx, a.donationId, "Recipient rejected; inventory returned");
    await audit(tx, ctx, "allocation.recipient_rejected", "allocation", a.id, { reason });
    return { rejected: true, donationId: a.donationId };
  });
  if (out.rejected) {
    try {
      await runMatching(asSystem(ctx, "Automatic re-matching"), out.donationId, {});
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
  }
  if (out.accepted && !out.already) {
    const r = await autoAssignVolunteer(asSystem(ctx, "Automatic assignment"), allocationId);
    out.assigned = r.assigned;
  }
  return out;
}

// ---------------------------------------------------------------- pickup & delivery
function dispatchGate(d, a, policy, at = now()) {
  const reasons = [];
  if (["ON_HOLD", "CANCELLED", "REJECTED", "EXPIRED", "FAILED"].includes(d.state))
    reasons.push(`Donation is ${d.state}`);
  if (!a.recipientAcceptedAt) reasons.push("Recipient has not accepted this allocation yet");
  const scr = screenDonation({ ...d, state: "SCREENING" }, policy, at);
  const overridden = d.screening?.override && scr.holdKind === "manual_review";
  if (scr.outcome !== "ELIGIBLE" && !overridden) reasons.push(`Screening no longer passes: ${scr.reason}`);
  if (
    d.useByAt &&
    at.getTime() + ((a.etaMinutes || 0) + policy.handlingMinutes) * 60000 > new Date(d.useByAt).getTime()
  )
    reasons.push("Delivery can no longer arrive before the declared last time of consumption");
  return reasons;
}

export async function confirmPickup(ctx, allocationId, input) {
  requireRole(ctx, "volunteer");
  const policy = await getPolicy(ctx.mode);
  requireApproval(ctx.mode, policy);
  const [a0] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a0) throw notFound("Allocation");
  if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a0.volunteerId) throw forbidden();
  if (a0.state !== "VOLUNTEER_ASSIGNED") throw conflict(`Allocation is ${a0.state}`, "INVALID_STATE");
  const d0 = await getDonationRow(ctx.mode, a0.donationId);
  const blocked = dispatchGate(d0, a0, policy);
  if (blocked.length) {
    await db.transaction(async (tx) => {
      await audit(tx, ctx, "dispatch.blocked", "allocation", a0.id, { reasons: blocked });
      await notify(tx, ctx, {
        role: "admin",
        message: `Dispatch blocked for ${a0.id.slice(0, 8)}: ${blocked.join("; ")}`,
      });
    });
    throw new AppError("DISPATCH_BLOCKED", `Dispatch blocked: ${blocked.join("; ")}`, 422, { reasons: blocked });
  }
  const collected = Number(input.collectedMeals);
  if (!Number.isInteger(collected) || collected < 1 || collected > a0.meals)
    throw badRequest(`Collected quantity must be between 1 and ${a0.meals}`);
  const token = await preflightToken(ctx.mode, a0.id, "pickup", input.code);
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, a0.id);
    if (a.state !== "VOLUNTEER_ASSIGNED" || a.volunteerId !== a0.volunteerId)
      throw conflict("Allocation changed during verification", "INVALID_STATE");
    const [recipient] = await tx
      .select()
      .from(s.organizations)
      .where(eq(s.organizations.id, a.recipientOrgId))
      .for("update");
    const eta = new Date(Date.now() + ((a.etaMinutes || 0) + policy.handlingMinutes) * 60000);
    if (
      (recipient.serviceWindows || a.explanation?.facts?.windowKey) &&
      !openFor(recipient, eta, a.explanation?.facts?.windowKey)
    )
      throw conflict("Arrival outside the reserved service window. Contact dispatch.", "WINDOW_CLOSED");
    await consumeToken(tx, token.id);
    const shortfall = a.meals - collected;
    await tx
      .update(s.allocations)
      .set({
        state: "PICKUP_CONFIRMED",
        pickedMeals: collected,
        meals: collected,
        pickedAt: now(),
        updatedAt: now(),
        version: sql`${s.allocations.version} + 1`,
      })
      .where(eq(s.allocations.id, a.id));
    if (shortfall > 0) {
      await tx
        .update(s.donations)
        .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${shortfall}` })
        .where(eq(s.donations.id, a.donationId));
      await tx
        .update(s.organizations)
        .set({
          demandMeals: sql`${s.organizations.demandMeals} + ${shortfall}`,
          capacityRemaining: sql`${s.organizations.capacityRemaining} + ${shortfall}`,
        })
        .where(eq(s.organizations.id, a.recipientOrgId));
    }
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "VOLUNTEER_ASSIGNED",
      to: "PICKUP_CONFIRMED",
      reason: `Pickup verified by donor code; ${collected} of ${a.meals} meals collected`,
      evidence: {
        collected,
        shortfall,
        evidenceKey: input.evidenceKey || null,
        tokenId: token.id,
        note: input.note || null,
      },
    });
    await rollupDonation(tx, ctx, a.donationId, "Pickup confirmed");
    await audit(tx, ctx, "allocation.pickup_confirmed", "allocation", a.id, { collected, shortfall });
    return { state: "PICKUP_CONFIRMED", collected, shortfall };
  });
}

async function simpleVolunteerStep(ctx, allocationId, from, to, reason, extra = {}) {
  requireRole(ctx, "volunteer");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (a.state !== from) throw conflict(`Allocation is ${a.state}, expected ${from}`, "INVALID_STATE");
    await tx
      .update(s.allocations)
      .set({ state: to, updatedAt: now(), version: sql`${s.allocations.version} + 1`, ...extra })
      .where(eq(s.allocations.id, a.id));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from,
      to,
      reason,
    });
    if (to === "HANDOVER_PENDING") await issueToken(tx, ctx.mode, a.id, "delivery");
    await rollupDonation(tx, ctx, a.donationId, reason);
    await audit(tx, ctx, `allocation.${to.toLowerCase()}`, "allocation", a.id, {});
    return { state: to };
  });
}
export const startTransit = (ctx, id) =>
  simpleVolunteerStep(ctx, id, "PICKUP_CONFIRMED", "IN_TRANSIT", "Volunteer departed with food");
export const arriveAtDestination = (ctx, id) =>
  simpleVolunteerStep(ctx, id, "IN_TRANSIT", "HANDOVER_PENDING", "Volunteer arrived; awaiting recipient verification");

export async function reportDelay(ctx, allocationId, { minutes, note }) {
  requireRole(ctx, "volunteer");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (ctx.actor.role === "volunteer" && ctx.actor.volunteerId !== a.volunteerId) throw forbidden();
    if (!["VOLUNTEER_ASSIGNED", "PICKUP_CONFIRMED", "IN_TRANSIT"].includes(a.state))
      throw conflict("Delays can only be reported on an active mission", "INVALID_STATE");
    await tx
      .update(s.allocations)
      .set({ delayMinutes: minutes, delayNote: note || null, updatedAt: now() })
      .where(eq(s.allocations.id, a.id));
    const [destination] = await tx.select().from(s.organizations).where(eq(s.organizations.id, a.recipientOrgId));
    const eta = new Date(
      Math.max(
        +now() + 60000 * (a.etaMinutes || 0),
        Date.parse(a.feasibility?.arrivalAt || a.explanation?.facts?.arrivalAt) || 0,
      ) +
        minutes * 60000,
    );
    const outside = !openFor(destination, eta, a.explanation?.facts?.windowKey);
    if (outside)
      await notify(tx, ctx, {
        role: "admin",
        message: "Delayed arrival outside service hours. Contact recipient and volunteer for " + a.id,
      });
    await notify(tx, ctx, { orgId: a.recipientOrgId, message: `Delivery delayed by about ${minutes} min` });
    await audit(tx, ctx, "allocation.delay_reported", "allocation", a.id, { minutes, note });
    return { delayMinutes: minutes, outsideWindow: outside };
  });
}

export async function confirmDelivery(ctx, allocationId, input) {
  requireRole(ctx, "ngo");
  const [a0] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a0) throw notFound("Allocation");
  if (ctx.actor.orgId !== a0.recipientOrgId) throw forbidden();
  if (a0.state !== "HANDOVER_PENDING")
    throw conflict(`Allocation is ${a0.state}, not HANDOVER_PENDING`, "INVALID_STATE");
  const accepted = Number(input.acceptedMeals),
    rejected = Number(input.rejectedMeals || 0);
  if (![accepted, rejected].every(Number.isInteger) || accepted < 0 || rejected < 0 || accepted + rejected !== a0.meals)
    throw badRequest(`Accepted + rejected must equal the ${a0.meals} meals delivered`);
  if (rejected > 0 && (!input.rejectionReason || input.rejectionReason.trim().length < 3))
    throw badRequest("A rejection reason is required for rejected portions");
  const token = await preflightToken(ctx.mode, a0.id, "delivery", input.code);
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, a0.id);
    if (a.state !== "HANDOVER_PENDING") throw conflict("Allocation changed during verification", "INVALID_STATE");
    await consumeToken(tx, token.id);
    const stamp = now();
    const receiptNo = receiptNumber(a.id, stamp);
    const failed = accepted === 0;
    await tx
      .update(s.allocations)
      .set({
        acceptedMeals: accepted,
        rejectedMeals: rejected,
        rejectionReason: rejected ? input.rejectionReason : null,
        deliveredAt: stamp,
        state: failed ? "FAILED" : "DELIVERED",
        updatedAt: stamp,
        version: sql`${s.allocations.version} + 1`,
        ...(failed ? {} : { receiptNo }),
      })
      .where(eq(s.allocations.id, a.id));
    const evidence = {
      accepted,
      rejected,
      reason: input.rejectionReason || null,
      evidenceKey: input.evidenceKey || null,
      tokenId: token.id,
    };
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "HANDOVER_PENDING",
      to: failed ? "FAILED" : "DELIVERED",
      reason: failed
        ? "Recipient rejected the entire delivery"
        : `Recipient verified delivery: ${accepted} accepted, ${rejected} rejected`,
      evidence,
    });
    if (!failed) {
      await tx.update(s.allocations).set({ state: "COMPLETED", completedAt: stamp }).where(eq(s.allocations.id, a.id));
      await recordTransition(tx, ctx, {
        entityType: "allocation",
        entityId: a.id,
        donationId: a.donationId,
        from: "DELIVERED",
        to: "COMPLETED",
        reason: `Delivery receipt ${receiptNo} generated; counted in verified impact`,
        evidence: { receiptNo },
      });
    }
    if (rejected > 0)
      await tx
        .update(s.organizations)
        .set({
          demandMeals: sql`${s.organizations.demandMeals} + ${rejected}`,
          capacityRemaining: sql`${s.organizations.capacityRemaining} + ${rejected}`,
        })
        .where(eq(s.organizations.id, a.recipientOrgId));
    if (a.volunteerId) {
      const [v] = await tx.select().from(s.volunteers).where(eq(s.volunteers.id, a.volunteerId)).for("update");
      await tx
        .update(s.volunteers)
        .set({
          completedCount: v.completedCount + 1,
          reliability: volunteerReliability(v.completedCount + 1, v.cancelledCount),
        })
        .where(eq(s.volunteers.id, v.id));
    }
    await rollupDonation(tx, ctx, a.donationId, failed ? "Delivery rejected" : "Delivery verified");
    await audit(tx, ctx, "allocation.delivery_verified", "allocation", a.id, { accepted, rejected, receiptNo });
    const [don] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    await notify(tx, ctx, {
      orgId: don.donorOrgId,
      message: failed
        ? `Delivery of ${a.meals} meals was rejected by the recipient`
        : `${accepted} meals verified as received (receipt ${receiptNo})`,
    });
    return { state: failed ? "FAILED" : "COMPLETED", accepted, rejected, receiptNo: failed ? null : receiptNo };
  });
}

// ---------------------------------------------------------------- codes
export async function getCode(ctx, allocationId, kind) {
  const [a] = await db
    .select()
    .from(s.allocations)
    .where(and(eq(s.allocations.id, allocationId), eq(s.allocations.mode, ctx.mode)))
    .limit(1);
  if (!a) throw notFound("Allocation");
  const [d] = await db.select().from(s.donations).where(eq(s.donations.id, a.donationId)).limit(1);
  if (kind === "pickup") {
    if (!(ctx.actor.role === "donor" && ctx.actor.orgId === d.donorOrgId) && ctx.actor.type !== "demo-orchestrator")
      throw forbidden("Only the donor can display the pickup code");
    if (a.state !== "VOLUNTEER_ASSIGNED")
      throw conflict("A pickup code is only available once a volunteer is assigned", "INVALID_STATE");
  } else {
    if (
      !(ctx.actor.role === "volunteer" && ctx.actor.volunteerId === a.volunteerId) &&
      ctx.actor.type !== "demo-orchestrator"
    )
      throw forbidden("Only the assigned volunteer can display the delivery code");
    if (a.state !== "HANDOVER_PENDING")
      throw conflict("A delivery code is only available at handover", "INVALID_STATE");
  }
  let t = await activeToken(db, ctx.mode, a.id, kind);
  if (!t || t.usedAt || t.expiresAt < now() || t.attempts >= t.maxAttempts)
    t = await issueToken(db, ctx.mode, a.id, kind);
  return {
    code: deriveCode(t.id, a.id, kind),
    expiresAt: t.expiresAt,
    attemptsRemaining: t.maxAttempts - t.attempts,
    kind,
  };
}

// ---------------------------------------------------------------- disputes, holds, cancellation
export async function openDispute(ctx, allocationId, reason) {
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    const [d] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    const party =
      (ctx.actor.role === "donor" && ctx.actor.orgId === d.donorOrgId) ||
      (ctx.actor.role === "ngo" && ctx.actor.orgId === a.recipientOrgId) ||
      (ctx.actor.role === "volunteer" && ctx.actor.volunteerId === a.volunteerId) ||
      ctx.actor.role === "admin" ||
      ctx.actor.role === "system";
    if (!party) throw forbidden();
    if (!reason || reason.trim().length < 5) throw badRequest("Please describe the issue (at least 5 characters)");
    await tx
      .update(s.allocations)
      .set({ state: "DISPUTED", updatedAt: now(), version: sql`${s.allocations.version} + 1` })
      .where(eq(s.allocations.id, a.id));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: a.state,
      to: "DISPUTED",
      reason: `Dispute opened: ${reason}`,
      evidence: { reason },
    });
    await rollupDonation(tx, ctx, a.donationId, "Dispute opened");
    await notify(tx, ctx, { role: "admin", message: `Dispute opened on allocation ${a.id.slice(0, 8)}: ${reason}` });
    await audit(tx, ctx, "allocation.disputed", "allocation", a.id, { reason });
    return { state: "DISPUTED" };
  });
}

export async function resolveDispute(ctx, allocationId, { outcome, note }) {
  requireRole(ctx, "admin");
  if (!["COMPLETED", "FAILED", "CANCELLED"].includes(outcome))
    throw badRequest("Outcome must be COMPLETED, FAILED or CANCELLED");
  if (!note || note.trim().length < 5) throw badRequest("A resolution note is required");
  return db.transaction(async (tx) => {
    const a = await lockAllocation(tx, ctx.mode, allocationId);
    if (a.state !== "DISPUTED") throw conflict("Allocation is not disputed", "INVALID_STATE");
    if (outcome === "COMPLETED" && a.acceptedMeals == null)
      throw conflict("A delivery without recipient verification cannot be counted as completed", "UNVERIFIED");
    await tx
      .update(s.allocations)
      .set({
        state: outcome,
        updatedAt: now(),
        completedAt: outcome === "COMPLETED" ? now() : a.completedAt,
        version: sql`${s.allocations.version} + 1`,
      })
      .where(eq(s.allocations.id, a.id));
    if (outcome === "CANCELLED")
      await tx
        .update(s.donations)
        .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${a.meals}` })
        .where(eq(s.donations.id, a.donationId));
    await recordTransition(tx, ctx, {
      entityType: "allocation",
      entityId: a.id,
      donationId: a.donationId,
      from: "DISPUTED",
      to: outcome,
      reason: `Dispute resolved by admin: ${note}`,
      evidence: { note },
    });
    // The donation was derived as DISPUTED: bring it back into the derivable set.
    const [d] = await tx.select().from(s.donations).where(eq(s.donations.id, a.donationId));
    if (d.state === "DISPUTED") {
      const rows = await tx
        .select({ state: s.allocations.state })
        .from(s.allocations)
        .where(eq(s.allocations.donationId, d.id));
      const next = deriveDonationState(
        d.mealsAvailable,
        rows.map((r) => r.state),
      );
      if (next !== "DISPUTED" && canTransition("donation", "DISPUTED", next)) {
        await tx.update(s.donations).set({ state: next, updatedAt: now() }).where(eq(s.donations.id, d.id));
        await recordTransition(tx, ctx, {
          entityType: "donation",
          entityId: d.id,
          from: "DISPUTED",
          to: next,
          reason: "Dispute resolved",
        });
      }
    }
    await audit(tx, ctx, "dispute.resolved", "allocation", a.id, { outcome, note });
    return { state: outcome };
  });
}

export async function cancelDonation(ctx, donationId, reason = "Cancelled by donor") {
  const out = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (ctx.actor.role === "donor" && ctx.actor.orgId !== d.donorOrgId) throw forbidden();
    if (!["donor", "admin", "system"].includes(ctx.actor.role)) throw forbidden();
    if (!canTransition("donation", d.state, "CANCELLED"))
      throw conflict(`Donation in state ${d.state} cannot be cancelled`, "INVALID_STATE");
    const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
    if (allocs.some((a) => ["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"].includes(a.state)))
      throw conflict("Food is already in transit; open a dispute or contact an administrator", "IN_TRANSIT");
    for (const a of allocs)
      if (PRE_PICKUP_STATES.includes(a.state))
        await releaseAllocation(tx, ctx, a, "CANCELLED", `Donation cancelled: ${reason}`);
    await tx.update(s.donations).set({ state: "CANCELLED", updatedAt: now() }).where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, { entityType: "donation", entityId: d.id, from: d.state, to: "CANCELLED", reason });
    await audit(tx, ctx, "donation.cancelled", "donation", d.id, { reason });
    return { state: "CANCELLED" };
  });
  return out;
}

// Only parties to a donation (or admins / the system) may act on it. Non-parties get the same
// 404 they get when reading it, so the endpoint does not confirm that the donation exists.
export async function assertDonationParty(tx, ctx, donation, allocs = null) {
  const role = ctx.actor.role;
  if (role === "admin" || role === "system") return;
  if (role === "donor" && ctx.actor.orgId === donation.donorOrgId) return;
  const rows = allocs || (await tx.select().from(s.allocations).where(eq(s.allocations.donationId, donation.id)));
  if (role === "ngo" && ctx.actor.orgId && rows.some((a) => a.recipientOrgId === ctx.actor.orgId)) return;
  if (role === "volunteer" && ctx.actor.volunteerId && rows.some((a) => a.volunteerId === ctx.actor.volunteerId))
    return;
  throw notFound("Donation");
}

export async function raiseSafetyException(ctx, donationId, note) {
  if (!note || note.trim().length < 5) throw badRequest("Please describe the food-safety concern");
  return db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
    await assertDonationParty(tx, ctx, d, allocs);
    if (!canTransition("donation", d.state, "ON_HOLD"))
      throw conflict(`Donation in state ${d.state} cannot be put on hold`, "INVALID_STATE");
    for (const a of allocs) {
      if (PRE_PICKUP_STATES.includes(a.state)) await releaseAllocation(tx, ctx, a, "CANCELLED", `Safety hold: ${note}`);
      else if (["PICKUP_CONFIRMED", "IN_TRANSIT", "HANDOVER_PENDING"].includes(a.state)) {
        await tx.update(s.allocations).set({ state: "DISPUTED", updatedAt: now() }).where(eq(s.allocations.id, a.id));
        await recordTransition(tx, ctx, {
          entityType: "allocation",
          entityId: a.id,
          donationId: d.id,
          from: a.state,
          to: "DISPUTED",
          reason: `Safety concern raised in transit: ${note}`,
        });
      }
    }
    await tx
      .update(s.donations)
      .set({
        state: "ON_HOLD",
        holdKind: "manual_review",
        holdReason: `Safety concern raised by ${ctx.actor.role}: ${note}`,
        updatedAt: now(),
      })
      .where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: d.state,
      to: "ON_HOLD",
      reason: `Safety concern raised by ${ctx.actor.role}: ${note}`,
      evidence: { note },
    });
    await notify(tx, ctx, { role: "admin", message: `Food-safety concern on "${d.title}": ${note}` });
    await audit(tx, ctx, "safety.exception_raised", "donation", d.id, { note });
    return { state: "ON_HOLD" };
  });
}

export async function safetyReview(ctx, donationId, { decision, note }) {
  requireRole(ctx, "admin");
  if (!note || note.trim().length < 10) throw badRequest("A reviewer note of at least 10 characters is required");
  const out = await db.transaction(async (tx) => {
    const d = await lockDonation(tx, ctx.mode, donationId);
    if (d.state !== "ON_HOLD") throw conflict("Donation is not on hold", "INVALID_STATE");
    if (decision === "reject") {
      await tx
        .update(s.donations)
        .set({ state: "REJECTED", holdReason: `Rejected by reviewer: ${note}`, updatedAt: now() })
        .where(eq(s.donations.id, d.id));
      await recordTransition(tx, ctx, {
        entityType: "donation",
        entityId: d.id,
        from: "ON_HOLD",
        to: "REJECTED",
        reason: `Rejected by safety reviewer: ${note}`,
      });
      await audit(tx, ctx, "safety.rejected", "donation", d.id, { note });
      return { state: "REJECTED" };
    }
    if (decision !== "release") throw badRequest("Decision must be release or reject");
    if (d.holdKind === "missing_info")
      throw conflict(
        "Missing-information holds can only be cleared when the donor supplies the declarations",
        "MISSING_INFO",
      );
    const override = { by: ctx.actor.label, at: now().toISOString(), note };
    await tx
      .update(s.donations)
      .set({
        state: "ELIGIBLE",
        holdKind: null,
        holdReason: null,
        screening: { ...(d.screening || {}), override },
        updatedAt: now(),
      })
      .where(eq(s.donations.id, d.id));
    await recordTransition(tx, ctx, {
      entityType: "donation",
      entityId: d.id,
      from: "ON_HOLD",
      to: "ELIGIBLE",
      reason: `Released by human reviewer who accepts responsibility for the exception: ${note}`,
      evidence: { override },
    });
    await audit(tx, ctx, "safety.released", "donation", d.id, { note });
    return { state: "ELIGIBLE" };
  });
  if (out.state === "ELIGIBLE") await runMatching(asSystem(ctx), donationId, {});
  return out;
}

// ---------------------------------------------------------------- verification of organisations / volunteers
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

// ---------------------------------------------------------------- profile updates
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
          day: new Date(Date.now() + 19800000).toISOString().slice(0, 10),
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

// ---------------------------------------------------------------- scheduled sweep (EventBridge -> Lambda in AWS)
export async function sweep(mode) {
  const ctx = makeCtx(mode, { type: "system", label: "Scheduled sweep" });
  const policy = await getPolicy(mode);
  const summary = { expiredReservations: 0, reassigned: 0, released: 0, rematched: 0, closed: 0 };
  const toRematch = new Set();

  // 1. Reservations the recipient never accepted within the window expire and free inventory.
  const stale = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        inArray(s.allocations.state, PRE_PICKUP_STATES),
        isNull(s.allocations.recipientAcceptedAt),
        lt(s.allocations.reservedUntil, now()),
      ),
    );
  for (const a of stale) {
    const ok = await db.transaction(async (tx) => {
      const locked = await lockAllocation(tx, mode, a.id);
      if (locked.recipientAcceptedAt || !PRE_PICKUP_STATES.includes(locked.state)) return false;
      const released = await releaseAllocation(
        tx,
        ctx,
        locked,
        "EXPIRED",
        "Acceptance window expired without recipient confirmation",
      );
      if (released) {
        await rollupDonation(tx, ctx, a.donationId, "Reservation expired");
        await audit(tx, ctx, "allocation.expired", "allocation", a.id, {});
      }
      return released;
    });
    if (ok) {
      summary.expiredReservations++;
      toRematch.add(a.donationId);
    }
  }

  // 2. Accepted allocations still waiting for a volunteer: retry, then give up after the search window.
  const unassigned = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        inArray(s.allocations.state, ["RESERVED", "REASSIGNING"]),
        isNull(s.allocations.volunteerId),
        isNotNull(s.allocations.recipientAcceptedAt),
      ),
    );
  for (const a of unassigned) {
    const r = await autoAssignVolunteer(ctx, a.id);
    if (r.assigned) {
      summary.reassigned++;
      continue;
    }
    if (now().getTime() - new Date(a.updatedAt).getTime() > policy.volunteerSearchMinutes * 60000) {
      const ok = await db.transaction(async (tx) => {
        const locked = await lockAllocation(tx, mode, a.id);
        const released = await releaseAllocation(
          tx,
          ctx,
          locked,
          "CANCELLED",
          "No feasible volunteer found within the search window; inventory released for re-matching",
        );
        if (released) await rollupDonation(tx, ctx, a.donationId, "No volunteer found");
        return released;
      });
      if (ok) {
        summary.released++;
        toRematch.add(a.donationId);
      }
    }
  }

  // 3. Retry matching for donations that still have unallocated inventory.
  const open = await db
    .select({ id: s.donations.id })
    .from(s.donations)
    .where(
      and(
        eq(s.donations.mode, mode),
        inArray(s.donations.state, ["MATCHING", "PARTIALLY_ALLOCATED"]),
        sql`${s.donations.mealsAvailable} > 0`,
      ),
    );
  for (const o of open) toRematch.add(o.id);
  for (const id of toRematch) {
    try {
      const r = await runMatching(ctx, id, {});
      if (r.created?.length) summary.rematched += r.created.length;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
  }

  // 4. Close out donations whose pickup window has passed and have nothing in flight.
  const lapsed = await db
    .select()
    .from(s.donations)
    .where(
      and(
        eq(s.donations.mode, mode),
        inArray(s.donations.state, ["MATCHING", "PARTIALLY_ALLOCATED", "ELIGIBLE", "DELIVERED", "COMPLETED"]),
        lt(s.donations.pickupUntil, now()),
      ),
    );
  for (const d of lapsed) {
    if (d.state === "COMPLETED") continue;
    await db.transaction(async (tx) => {
      const locked = await lockDonation(tx, mode, d.id);
      const allocs = await tx.select().from(s.allocations).where(eq(s.allocations.donationId, d.id));
      if (
        allocs.some(
          (a) =>
            ACTIVE_ALLOCATION_STATES.includes(a.state) && !["DELIVERED"].includes(a.state) && a.state !== "COMPLETED",
        )
      )
        return;
      const delivered = allocs.some((a) => ["COMPLETED", "DELIVERED"].includes(a.state));
      if (locked.mealsAvailable > 0)
        await tx
          .update(s.donations)
          .set({ mealsWrittenOff: sql`${s.donations.mealsWrittenOff} + ${locked.mealsAvailable}`, mealsAvailable: 0 })
          .where(eq(s.donations.id, d.id));
      const to = delivered ? "COMPLETED" : "EXPIRED";
      if (canTransition("donation", locked.state, to)) {
        await tx.update(s.donations).set({ state: to, updatedAt: now() }).where(eq(s.donations.id, d.id));
        await recordTransition(tx, ctx, {
          entityType: "donation",
          entityId: d.id,
          from: locked.state,
          to,
          reason: delivered
            ? `Pickup window closed; ${locked.mealsAvailable} unallocated meals recorded as written off`
            : "Pickup window closed before any allocation completed",
        });
        summary.closed++;
      }
    });
  }
  return summary;
}
