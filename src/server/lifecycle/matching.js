// Matching a donation to recipients and reserving its meals.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requireApproval } from "../release";
import { screenDonation } from "@/lib/engine/policy";
import { slotsAt, rankRecipients, planAllocation } from "@/lib/engine/matching";
import { VOLUNTEER_BUSY_STATES } from "@/lib/engine/statemachine";
import { AppError, conflict, notFound } from "../errors";
import { audit, recordTransition, notify, getPolicy, getFlags } from "../core";
import { queueAlert } from "../messaging";
import { MATCHABLE, lockDonation, now } from "./common";
import { getDonationRow, rollupDonation } from "./donations";

// ---- matching & reservation
export async function loadMatchContext(tx, mode) {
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

export const withBusy = (vols, busy, policy) =>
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
export async function windowUse(exec, mode, keys) {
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

export async function withWindowRoom(exec, mode, ranked, excluded) {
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

// Date plus ten hex characters of the allocation id; a unique index backs this up.
export const receiptNumber = (allocationId, at) =>
  `AS-${at.toISOString().slice(0, 10).replace(/-/g, "")}-${allocationId.replace(/-/g, "").slice(0, 10).toUpperCase()}`;

// Reserves inventory only. Volunteers are assigned after the recipient accepts (recipientDecision),
// so nobody is dispatched to food a recipient may still decline. `opts` is kept for callers.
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
