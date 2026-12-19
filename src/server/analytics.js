// Analytics are computed from actual records. Three things are kept distinct:
//  - ESTIMATED meals (donor-declared quantity, `mealsOffered`)
//  - MEASURED weight (donor-reported kg, apportioned pro rata to verified accepted meals)
//  - VERIFIED recipient acceptance (`mealsAccepted`: only COMPLETED allocations with an OTP-verified handover)
// Unverified deliveries never count as impact. No environmental-savings factors are invented.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import * as s from "@/db/schema";
import { costPerKm } from "./config";
import { istDay, istDayStart } from "./operations";

const RELEASED = ["CANCELLED", "REJECTED", "EXPIRED"];
const TERMINAL = ["COMPLETED", "FAILED", "CANCELLED", "REJECTED", "EXPIRED"];
const avg = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

export const basisNotes = (costPerKmInr) => ({
  mealsOffered: "Estimated: donor-declared quantity of submitted donations",
  mealsAllocated: "Meals currently reserved or moving (excludes released reservations; no double counting)",
  mealsInProgress: "Meals reserved for a recipient or on the way, not yet confirmed",
  mealsAccepted: "Verified: recipient-confirmed via one-time code at handover",
  kgRedistributed: "Measured by donor, apportioned pro rata to verified accepted meals",
  estimatedCostPerRescueInr: `Estimate: delivery distance x INR ${costPerKmInr}/km assumption; excludes platform and staff cost`,
});

export function computeMetrics({
  donations,
  allocations,
  transitions = [],
  orgs = [],
  costPerKmInr = 8,
  days = 14,
  now = new Date(),
}) {
  const submitted = donations.filter((d) => d.state !== "DRAFT");
  const donById = new Map(donations.map((d) => [d.id, d]));
  const live = allocations.filter((a) => !RELEASED.includes(a.state));
  const completed = allocations.filter((a) => a.state === "COMPLETED");
  const verifiedAccepted = completed.reduce((t, a) => t + (a.acceptedMeals || 0), 0);
  const rejected = allocations
    .filter((a) => ["COMPLETED", "FAILED"].includes(a.state) && a.rejectedMeals != null)
    .reduce((t, a) => t + (a.rejectedMeals || 0), 0);

  const kg = completed.reduce((t, a) => {
    const d = donById.get(a.donationId);
    if (!d || !d.weightKg || !d.mealsTotal) return t;
    return t + (d.weightKg * (a.acceptedMeals || 0)) / d.mealsTotal;
  }, 0);

  const firstAlloc = new Map();
  for (const a of allocations) {
    const cur = firstAlloc.get(a.donationId);
    if (!cur || new Date(a.createdAt) < cur) firstAlloc.set(a.donationId, new Date(a.createdAt));
  }
  const matchingMins = [];
  for (const d of submitted) {
    if (d.submittedAt && firstAlloc.has(d.id))
      matchingMins.push((firstAlloc.get(d.id) - new Date(d.submittedAt)) / 60000);
  }
  const deliveryMins = completed
    .filter((a) => a.pickedAt && a.deliveredAt)
    .map((a) => (new Date(a.deliveredAt) - new Date(a.pickedAt)) / 60000);

  const terminalAllocs = allocations.filter((a) => TERMINAL.includes(a.state));
  const assigns = transitions.filter((t) => t.entityType === "allocation" && t.toState === "VOLUNTEER_ASSIGNED").length;
  const volCancels = transitions.filter(
    (t) => t.entityType === "allocation" && t.fromState === "VOLUNTEER_ASSIGNED" && t.toState === "REASSIGNING",
  ).length;
  const terminalDon = submitted.filter((d) =>
    ["COMPLETED", "FAILED", "CANCELLED", "EXPIRED", "REJECTED"].includes(d.state),
  );

  const km = completed.reduce((t, a) => t + (a.distanceKm || 0), 0);
  const series = [];
  // Days are IST calendar days, the same calendar the monthly CSR statement uses.
  for (let i = days - 1; i >= 0; i--) {
    const day = istDay(new Date(now.getTime() - i * 86400000));
    const onDay = completed.filter((a) => a.completedAt && istDay(new Date(a.completedAt)) === day);
    series.push({
      day: day.slice(5),
      accepted: onDay.reduce((t, a) => t + (a.acceptedMeals || 0), 0),
      rescues: onDay.length,
    });
  }
  const stateCounts = {};
  for (const d of donations) stateCounts[d.state] = (stateCounts[d.state] || 0) + 1;

  return {
    mealsOffered: submitted.reduce((t, d) => t + d.mealsTotal, 0),
    mealsAllocated: live.reduce((t, a) => t + a.meals, 0),
    mealsInProgress: allocations
      .filter((a) => !TERMINAL.includes(a.state) && a.state !== "DELIVERED")
      .reduce((t, a) => t + a.meals, 0),
    mealsAccepted: verifiedAccepted,
    mealsRejected: rejected,
    kgRedistributed: Math.round(kg * 10) / 10,
    avgMatchingMinutes: avg(matchingMins),
    avgDeliveryMinutes: avg(deliveryMins),
    allocationSuccessRatePct: pct(completed.length, terminalAllocs.length),
    volunteerCancellationRatePct: pct(volCancels, assigns),
    rescueCompletionRatePct: pct(terminalDon.filter((d) => d.state === "COMPLETED").length, terminalDon.length),
    unfulfilledDemandMeals: orgs
      .filter((o) => o.kind === "ngo" && o.verification === "verified")
      .reduce((t, o) => t + o.demandMeals, 0),
    estimatedCostPerRescueInr: completed.length ? Math.round((km * costPerKmInr) / completed.length) : null,
    counts: {
      donations: submitted.length,
      completedRescues: completed.length,
      activeAllocations: allocations.filter((a) => !TERMINAL.includes(a.state)).length,
      volunteerAssignments: assigns,
      volunteerCancellations: volCancels,
    },
    stateCounts,
    series,
    basis: basisNotes(costPerKmInr),
  };
}

// The previous in-memory implementation: loads every row of the mode. Kept for the equivalence
// test only; getMetrics below aggregates in SQL.
export async function getMetricsLegacy(session, { days = 14 } = {}) {
  const mode = session.mode;
  let donations = await db.select().from(s.donations).where(eq(s.donations.mode, mode));
  let allocations = await db.select().from(s.allocations).where(eq(s.allocations.mode, mode));
  const orgs = await db.select().from(s.organizations).where(eq(s.organizations.mode, mode));
  if (session.role === "donor") {
    donations = donations.filter((d) => d.donorOrgId === session.orgId);
    const ids = new Set(donations.map((d) => d.id));
    allocations = allocations.filter((a) => ids.has(a.donationId));
  } else if (session.role === "ngo") {
    allocations = allocations.filter((a) => a.recipientOrgId === session.orgId);
    const ids = new Set(allocations.map((a) => a.donationId));
    donations = donations.filter((d) => ids.has(d.id));
  } else if (session.role === "volunteer") {
    allocations = allocations.filter((a) => a.volunteerId === session.volunteerId);
    const ids = new Set(allocations.map((a) => a.donationId));
    donations = donations.filter((d) => ids.has(d.id));
  }
  const allocIds = allocations.map((a) => a.id);
  let transitions = [];
  if (allocIds.length)
    transitions = await db
      .select()
      .from(s.stateTransitions)
      .where(
        and(
          eq(s.stateTransitions.mode, mode),
          eq(s.stateTransitions.entityType, "allocation"),
          inArray(s.stateTransitions.entityId, allocIds),
        ),
      );
  const scopedOrgs =
    session.role === "ngo" ? orgs.filter((o) => o.id === session.orgId) : session.role === "admin" ? orgs : [];
  return computeMetrics({ donations, allocations, transitions, orgs: scopedOrgs, costPerKmInr: costPerKm(), days });
}

// Same numbers as computeMetrics, aggregated in PostgreSQL for the caller's scope, so the cost no
// longer grows with every row in the mode. The verified-only rules are the same: impact counts
// only COMPLETED allocations, rejected meals only on COMPLETED or FAILED handovers.
export async function getMetrics(session, { days = 14, now = new Date() } = {}) {
  const mode = session.mode;
  const role = session.role;
  const orgId = session.orgId ?? null,
    volunteerId = session.volunteerId ?? null;
  const scope =
    role === "donor"
      ? sql`select d.id from donations d where d.mode = ${mode} and d.donor_org_id = ${orgId}::uuid`
      : role === "ngo"
        ? sql`select distinct a.donation_id from allocations a where a.mode = ${mode} and a.recipient_org_id = ${orgId}::uuid`
        : role === "volunteer"
          ? sql`select distinct a.donation_id from allocations a where a.mode = ${mode} and a.volunteer_id = ${volunteerId}::uuid`
          : sql`select d.id from donations d where d.mode = ${mode}`;
  const allocFilter =
    role === "ngo"
      ? sql`and a.recipient_org_id = ${orgId}::uuid`
      : role === "volunteer"
        ? sql`and a.volunteer_id = ${volunteerId}::uuid`
        : sql``;
  const donationFilter =
    role === "donor" ? sql`and d.donor_org_id=${orgId}::uuid` : role === "admin" ? sql`` : sql`and d.id in (${scope})`;
  const own = role === "donor" ? sql`and a.donation_id in (${scope})` : sql``;
  const terminal = sql`('COMPLETED','FAILED','CANCELLED','REJECTED','EXPIRED')`;
  const { m, daily, recipients } = await db.transaction(async (tx) => {
    // Avoid repeated sequential scans on fresh imports before autovacuum has statistics.
    await tx.execute(sql`set local enable_nestloop=off`);
    const {
      rows: [m],
    } = await tx.execute(sql`
    with don as (select d.id,d.state,d.meals_total,d.weight_kg,d.submitted_at from donations d where d.mode = ${mode} ${donationFilter}),
    alc as (select a.id,a.donation_id,a.meals,a.accepted_meals,a.rejected_meals,a.state,a.picked_at,a.delivered_at,a.distance_km,a.created_at from allocations a where a.mode = ${mode} ${own} ${allocFilter}),
    tr as (select t.from_state, t.to_state from state_transitions t where t.mode = ${mode} and t.entity_type = 'allocation' and t.entity_id in (select id from alc)),
    first_alloc as (select donation_id, min(created_at) as at from alc group by 1)
    select
      (select coalesce(sum(meals_total), 0) from don where state <> 'DRAFT')::int as meals_offered,
      (select coalesce(sum(meals), 0) from alc where state not in ('CANCELLED','REJECTED','EXPIRED'))::int as meals_allocated,
      (select coalesce(sum(meals), 0) from alc where state not in ${terminal} and state <> 'DELIVERED')::int as meals_in_progress,
      (select coalesce(sum(accepted_meals), 0) from alc where state = 'COMPLETED')::int as meals_accepted,
      (select coalesce(sum(rejected_meals), 0) from alc where state in ('COMPLETED','FAILED') and rejected_meals is not null)::int as meals_rejected,
      (select coalesce(sum(d.weight_kg * coalesce(a.accepted_meals, 0) / d.meals_total), 0) from alc a join don d on d.id = a.donation_id where a.state = 'COMPLETED' and d.weight_kg > 0 and d.meals_total > 0)::float8 as kg,
      (select avg(extract(epoch from (f.at - d.submitted_at)) / 60) from first_alloc f join donations d on f.donation_id = d.id where d.state <> 'DRAFT' and d.submitted_at is not null)::float8 as avg_matching,
      (select avg(extract(epoch from (delivered_at - picked_at)) / 60) from alc where state = 'COMPLETED' and picked_at is not null and delivered_at is not null)::float8 as avg_delivery,
      (select count(*) from alc where state = 'COMPLETED')::int as completed,
      (select count(*) from alc where state in ${terminal})::int as terminal_allocs,
      (select count(*) from alc where state not in ${terminal})::int as active_allocs,
      (select count(*) from tr where to_state = 'VOLUNTEER_ASSIGNED')::int as assigns,
      (select count(*) from tr where from_state = 'VOLUNTEER_ASSIGNED' and to_state = 'REASSIGNING')::int as vol_cancels,
      (select count(*) from don where state <> 'DRAFT')::int as submitted,
      (select count(*) from don where state in ('COMPLETED','FAILED','CANCELLED','EXPIRED','REJECTED'))::int as terminal_don,
      (select count(*) from don where state = 'COMPLETED')::int as completed_don,
      (select coalesce(sum(distance_km), 0) from alc where state = 'COMPLETED')::float8 as km,
      (select coalesce(json_object_agg(state, n), '{}'::json) from (select state, count(*)::int as n from don group by state) x) as state_counts,
      ${role === "admin" ? sql`(select coalesce(sum(demand_meals), 0) from organizations where mode = ${mode} and kind = 'ngo' and verification = 'verified')` : role === "ngo" ? sql`(select coalesce(sum(demand_meals), 0) from organizations where id = ${orgId}::uuid and kind = 'ngo' and verification = 'verified')` : sql`0`}::int as unfulfilled
  `);
    // IST calendar days, matching the monthly CSR statement, so a handover at 00:20 IST on the
    // 1st counts on the 1st in both places.
    const start = istDayStart(new Date(now.getTime() - (days - 1) * 86400000)).toISOString();
    const { rows: daily } = await tx.execute(sql`
    select to_char(a.completed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day, coalesce(sum(a.accepted_meals), 0)::int as accepted, count(*)::int as rescues
    from allocations a where a.mode = ${mode} and a.state = 'COMPLETED' and a.completed_at >= ${start}::timestamptz
      ${own} ${allocFilter}
    group by 1`);
    // Who received the food (for the impact map and "top recipients"), aggregated here so the
    // client no longer downloads every completed allocation. Non-admins see rounded positions.
    const { rows: recipients } = await tx.execute(sql`
    select o.id, o.name, o.area, o.lat, o.lng, sum(a.accepted_meals)::int as total
    from allocations a join organizations o on o.id = a.recipient_org_id
    where a.mode = ${mode} and a.state = 'COMPLETED' and a.accepted_meals > 0 ${own} ${allocFilter}
    group by o.id order by total desc, o.name limit 25`);
    return { m, daily, recipients };
  });
  const coarse = (x) => (x == null ? x : Math.round(x * 100) / 100);
  const byDay = new Map(daily.map((r) => [r.day, r]));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = istDay(new Date(now.getTime() - i * 86400000));
    series.push({ day: day.slice(5), accepted: byDay.get(day)?.accepted ?? 0, rescues: byDay.get(day)?.rescues ?? 0 });
  }
  const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
  const costPerKmInr = costPerKm();
  return {
    mealsOffered: m.meals_offered,
    mealsAllocated: m.meals_allocated,
    mealsInProgress: m.meals_in_progress,
    mealsAccepted: m.meals_accepted,
    mealsRejected: m.meals_rejected,
    kgRedistributed: round1(m.kg),
    avgMatchingMinutes: round1(m.avg_matching),
    avgDeliveryMinutes: round1(m.avg_delivery),
    allocationSuccessRatePct: pct(m.completed, m.terminal_allocs),
    volunteerCancellationRatePct: pct(m.vol_cancels, m.assigns),
    rescueCompletionRatePct: pct(m.completed_don, m.terminal_don),
    unfulfilledDemandMeals: m.unfulfilled,
    estimatedCostPerRescueInr: m.completed ? Math.round((m.km * costPerKmInr) / m.completed) : null,
    counts: {
      donations: m.submitted,
      completedRescues: m.completed,
      activeAllocations: m.active_allocs,
      volunteerAssignments: m.assigns,
      volunteerCancellations: m.vol_cancels,
    },
    stateCounts: m.state_counts,
    series,
    recipients: recipients.map((r) => ({
      ...r,
      lat: role === "admin" ? r.lat : coarse(r.lat),
      lng: role === "admin" ? r.lng : coarse(r.lng),
    })),
    basis: basisNotes(costPerKmInr),
  };
}
