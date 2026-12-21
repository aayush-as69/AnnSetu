// Read-side queries with server-side visibility rules and location redaction.
import { and, desc, eq, inArray, or, sql, isNull, isNotNull } from "drizzle-orm";
import { db, pool } from "@/db";
import * as s from "@/db/schema";
import { coarsen, roadKm, travelMinutes } from "@/lib/engine/geo";
import { forbidden, notFound } from "./errors";
import { getPolicy, getFlags } from "./core";
import { adapters, validateConfig } from "./config";
import { weekdayBit } from "@/lib/engine/ist";

// Opening hours for the map: every service window scheduled today (IST), in order, so a split
// service such as "09:00-16:00, 18:00-22:00" shows both. NGOs without standing requests keep
// their single opening range.
export function hoursToday(o, now = new Date()) {
  if (!o.serviceWindows?.length) return `${o.openFrom}-${o.openTo}`;
  const bit = weekdayBit(now);
  const today = [...new Set(o.serviceWindows.filter((w) => w.weekdays & bit).map((w) => `${w.start}-${w.end}`))];
  return today.length ? today.join(", ") : "Closed today";
}

const TERMINAL = ["COMPLETED", "FAILED", "CANCELLED", "REJECTED", "EXPIRED"];
const pub = (o, precise) =>
  o && {
    id: o.id,
    name: o.name,
    subtype: o.subtype,
    area: o.area,
    city: o.city,
    verification: o.verification,
    lat: precise ? o.lat : coarsen(o.lat),
    lng: precise ? o.lng : coarsen(o.lng),
    ...(precise ? { address: o.address } : {}),
  };

async function loadParties(mode, allocs) {
  const donIds = [...new Set(allocs.map((a) => a.donationId))];
  const orgIds = [...new Set(allocs.map((a) => a.recipientOrgId))];
  const volIds = [...new Set(allocs.map((a) => a.volunteerId).filter(Boolean))];
  const dons = donIds.length ? await db.select().from(s.donations).where(inArray(s.donations.id, donIds)) : [];
  const donorIds = [...new Set(dons.map((d) => d.donorOrgId))];
  const orgs =
    orgIds.length || donorIds.length
      ? await db
          .select()
          .from(s.organizations)
          .where(inArray(s.organizations.id, [...orgIds, ...donorIds]))
      : [];
  const vols = volIds.length ? await db.select().from(s.volunteers).where(inArray(s.volunteers.id, volIds)) : [];
  return {
    dons: new Map(dons.map((d) => [d.id, d])),
    orgs: new Map(orgs.map((o) => [o.id, o])),
    vols: new Map(vols.map((v) => [v.id, v])),
  };
}

// List payloads keep only what list screens show about a party.
const party = (o, slim) =>
  slim && o
    ? { id: o.id, name: o.name, area: o.area, lat: o.lat, lng: o.lng, ...(o.address ? { address: o.address } : {}) }
    : o;
// `slim` is for list endpoints: no feasibility trace, and the explanation as plain lines only
// (admins keep the scored parts). Detail views get the full shape.
function shapeAllocation(a, P, viewer, { slim = false } = {}) {
  const d = P.dons.get(a.donationId);
  const donor = P.orgs.get(d.donorOrgId);
  const rec = P.orgs.get(a.recipientOrgId);
  const vol = a.volunteerId ? P.vols.get(a.volunteerId) : null;
  const isAdmin = viewer.role === "admin";
  const assignedVol =
    viewer.role === "volunteer" && a.volunteerId === viewer.volunteerId && !TERMINAL.includes(a.state);
  const donorParty = viewer.role === "donor" && viewer.orgId === d.donorOrgId;
  const ngoParty = viewer.role === "ngo" && viewer.orgId === a.recipientOrgId;
  const precisePickup = isAdmin || assignedVol;
  const preciseDest = isAdmin || assignedVol || ngoParty;
  return {
    id: a.id,
    donationId: a.donationId,
    state: a.state,
    meals: a.meals,
    score: a.score,
    distanceKm: a.distanceKm,
    etaMinutes: a.etaMinutes,
    reservedUntil: a.reservedUntil,
    recipientAcceptedAt: a.recipientAcceptedAt,
    pickedMeals: a.pickedMeals,
    acceptedMeals: a.acceptedMeals,
    rejectedMeals: a.rejectedMeals,
    rejectionReason: a.rejectionReason,
    delayMinutes: a.delayMinutes,
    delayNote: a.delayNote,
    receiptNo: a.receiptNo,
    pickedAt: a.pickedAt,
    deliveredAt: a.deliveredAt,
    completedAt: a.completedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    feasibility: slim ? undefined : a.feasibility,
    explanation:
      !(isAdmin || donorParty || ngoParty) || !a.explanation
        ? undefined
        : slim
          ? { lines: a.explanation.lines }
          : a.explanation,
    donation: {
      id: d.id,
      title: d.title,
      state: d.state,
      dietary: d.dietary,
      storage: d.storage,
      packaging: d.packaging,
      allergens: d.allergens,
      preparedAt: d.preparedAt,
      useByAt: d.useByAt,
      pickupFrom: d.pickupFrom,
      pickupUntil: d.pickupUntil,
      pickupArea: d.pickupArea,
      pickupPrecise: d.pickupPrecise,
      photoKey: isAdmin || donorParty || ngoParty || assignedVol ? d.photoKey : null,
      pickupLat: precisePickup ? d.pickupLat : coarsen(d.pickupLat),
      pickupLng: precisePickup ? d.pickupLng : coarsen(d.pickupLng),
    },
    donor: pub(donor, precisePickup && !!donor) && {
      ...party(pub(donor, precisePickup), slim),
      address: undefined,
      ...(precisePickup ? { address: d.pickupAddress || (d.branchId ? d.pickupArea : donor.address) } : {}),
    },
    recipient: { ...party(pub(rec, preciseDest), slim), ...(preciseDest ? { address: rec.address } : {}) },
    volunteer: vol
      ? {
          id: vol.id,
          name: vol.name,
          vehicle: vol.vehicle,
          ...(slim ? {} : { capacityMeals: vol.capacityMeals, reliability: vol.reliability }),
          ...(isAdmin ? { lat: vol.lat, lng: vol.lng } : {}),
        }
      : null,
  };
}

// Newest first, `limit` per page (default 50, at most 200). Pass the returned nextCursor as
// `before` for the next page.
// Which allocations the caller may see: its own as NGO, volunteer or donor; all of the mode as admin.
function allocationScope(session) {
  const mode = session.mode;
  const conds = [eq(s.allocations.mode, mode)];
  if (session.role === "ngo") conds.push(eq(s.allocations.recipientOrgId, session.orgId));
  else if (session.role === "volunteer") conds.push(eq(s.allocations.volunteerId, session.volunteerId));
  else if (session.role === "donor")
    conds.push(
      inArray(
        s.allocations.donationId,
        db
          .select({ id: s.donations.id })
          .from(s.donations)
          .where(and(eq(s.donations.mode, mode), eq(s.donations.donorOrgId, session.orgId))),
      ),
    );
  else if (session.role !== "admin") throw forbidden();
  return conds;
}

// One allocation by id, under the same visibility rules as the list; null when not visible.
export async function allocationFor(session, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const rows = await db
    .select()
    .from(s.allocations)
    .where(and(...allocationScope(session), eq(s.allocations.id, id)))
    .limit(1);
  if (!rows.length) return null;
  const P = await loadParties(session.mode, rows);
  return shapeAllocation(rows[0], P, session, { slim: true });
}

// Every visible allocation, newest first, read page by page for exports. Stops at `max` rows and
// says so, rather than cutting the list without notice.
export async function allAllocations(session, { max = 10000 } = {}) {
  const out = [];
  let before = null;
  do {
    const page = await listAllocations(session, { limit: 200, before });
    out.push(...page);
    before = page.nextCursor;
  } while (before && out.length < max);
  out.truncated = !!before;
  return out;
}

export async function listAllocations(session, { states, scope, limit = 50, before } = {}) {
  const mode = session.mode;
  const conds = allocationScope(session);
  if (states?.length) conds.push(inArray(s.allocations.state, states));
  if (scope === "active")
    conds.push(sql`${s.allocations.state} not in ('COMPLETED','FAILED','CANCELLED','REJECTED','EXPIRED')`);
  if (before) {
    const [at, id] = String(before).split("|");
    const when = new Date(at);
    if (!Number.isNaN(when.getTime()) && /^[0-9a-f-]{36}$/.test(id || ""))
      conds.push(
        sql`(${s.allocations.createdAt}, ${s.allocations.id}) < (${when.toISOString()}::timestamptz, ${id}::uuid)`,
      );
  }
  const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const rows = await db
    .select()
    .from(s.allocations)
    .where(and(...conds))
    .orderBy(desc(s.allocations.createdAt), desc(s.allocations.id))
    .limit(n + 1);
  const page = rows.slice(0, n);
  const P = await loadParties(mode, page);
  const out = page.map((a) => shapeAllocation(a, P, session, { slim: true }));
  const last = page[page.length - 1];
  out.nextCursor = rows.length > n && last ? `${last.createdAt.toISOString()}|${last.id}` : null;
  return out;
}

export async function listDonations(session, { scope = "all" } = {}) {
  const mode = session.mode;
  const conds = [eq(s.donations.mode, mode)];
  if (session.role === "donor") conds.push(eq(s.donations.donorOrgId, session.orgId));
  else if (session.role !== "admin") throw forbidden();
  if (scope === "active")
    conds.push(sql`${s.donations.state} not in ('COMPLETED','FAILED','CANCELLED','REJECTED','EXPIRED')`);
  if (scope === "history")
    conds.push(sql`${s.donations.state} in ('COMPLETED','FAILED','CANCELLED','REJECTED','EXPIRED')`);
  if (session.role === "admin" && scope === "held") conds.push(eq(s.donations.state, "ON_HOLD"));
  const rows = await db
    .select()
    .from(s.donations)
    .where(and(...conds))
    .orderBy(desc(s.donations.createdAt))
    .limit(200);
  const ids = rows.map((r) => r.id);
  const allocs = ids.length ? await db.select().from(s.allocations).where(inArray(s.allocations.donationId, ids)) : [];
  const donors = rows.length
    ? await db
        .select()
        .from(s.organizations)
        .where(inArray(s.organizations.id, [...new Set(rows.map((r) => r.donorOrgId))]))
    : [];
  const dn = new Map(donors.map((o) => [o.id, o.name]));
  return rows.map((d) => {
    const mine = allocs.filter((a) => a.donationId === d.id);
    const { screening, matchSummary, ...rest } = d;
    return {
      ...rest,
      donorName: dn.get(d.donorOrgId),
      pickupLat: session.role === "admin" ? d.pickupLat : coarsen(d.pickupLat),
      pickupLng: session.role === "admin" ? d.pickupLng : coarsen(d.pickupLng),
      allocationSummary: mine.map((a) => ({
        id: a.id,
        state: a.state,
        meals: a.meals,
        pickedAt: a.pickedAt,
        deliveredAt: a.deliveredAt,
      })),
      screeningOutcome: screening?.outcome,
    };
  });
}

export async function donationDetail(session, id) {
  const [d] = await db
    .select()
    .from(s.donations)
    .where(and(eq(s.donations.id, id), eq(s.donations.mode, session.mode)))
    .limit(1);
  if (!d) throw notFound("Donation");
  const allocRows = await db
    .select()
    .from(s.allocations)
    .where(eq(s.allocations.donationId, id))
    .orderBy(s.allocations.createdAt);
  const owner = session.role === "donor" && session.orgId === d.donorOrgId;
  const recipientParty = session.role === "ngo" && allocRows.some((a) => a.recipientOrgId === session.orgId);
  const volParty = session.role === "volunteer" && allocRows.some((a) => a.volunteerId === session.volunteerId);
  if (!(owner || recipientParty || volParty || session.role === "admin")) throw notFound("Donation");
  const P = await loadParties(session.mode, allocRows.length ? allocRows : []);
  if (!P.dons.has(d.id)) P.dons.set(d.id, d);
  if (!P.orgs.has(d.donorOrgId)) {
    const [o] = await db.select().from(s.organizations).where(eq(s.organizations.id, d.donorOrgId));
    P.orgs.set(o.id, o);
  }
  let allocs = allocRows.map((a) => shapeAllocation(a, P, session));
  if (recipientParty) allocs = allocs.filter((a) => a.recipient.id === session.orgId);
  if (volParty) allocs = allocs.filter((a) => a.volunteer?.id === session.volunteerId);
  let transitions = await db
    .select()
    .from(s.stateTransitions)
    .where(eq(s.stateTransitions.donationId, id))
    .orderBy(s.stateTransitions.id);
  if (!(owner || session.role === "admin")) {
    const mine = new Set(allocs.map((a) => a.id));
    transitions = transitions.filter((t) => t.entityType === "allocation" && mine.has(t.entityId));
  }
  const full = owner || session.role === "admin";
  return {
    donation: {
      ...d,
      pickupLat: full ? d.pickupLat : coarsen(d.pickupLat),
      pickupLng: full ? d.pickupLng : coarsen(d.pickupLng),
      screening: full ? d.screening : undefined,
      matchSummary: full ? d.matchSummary : undefined,
      excludedOrgIds: undefined,
      pickupAddress: full || volParty ? d.pickupAddress : undefined,
    },
    donor: pub(P.orgs.get(d.donorOrgId), full),
    allocations: allocs,
    transitions: transitions.map((t) => ({
      id: t.id,
      entityType: t.entityType,
      entityId: t.entityId,
      from: t.fromState,
      to: t.toState,
      actor: t.actorLabel,
      actorType: t.actorType,
      reason: t.reason,
      evidence: t.evidence,
      correlationId: t.correlationId,
      at: t.createdAt,
    })),
    conservation: {
      total: d.mealsTotal,
      available: d.mealsAvailable,
      writtenOff: d.mealsWrittenOff,
      allocated: allocRows
        .filter((a) => !["CANCELLED", "REJECTED", "EXPIRED"].includes(a.state))
        .reduce((t, a) => t + a.meals, 0),
    },
  };
}

export async function nearbyForVolunteer(session) {
  const [v] = await db.select().from(s.volunteers).where(eq(s.volunteers.id, session.volunteerId)).limit(1);
  if (!v) throw notFound("Volunteer profile");
  const policy = await getPolicy(session.mode);
  const rows = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, session.mode),
        inArray(s.allocations.state, ["RESERVED", "REASSIGNING"]),
        isNull(s.allocations.volunteerId),
        isNotNull(s.allocations.recipientAcceptedAt),
      ),
    );
  const P = await loadParties(session.mode, rows);
  const out = [];
  for (const a of rows) {
    const d = P.dons.get(a.donationId);
    if ((a.excludedVolunteerIds || []).includes(v.id)) continue;
    const km =
      v.lat != null && d.pickupLat != null
        ? Math.round(roadKm(v.lat, v.lng, d.pickupLat, d.pickupLng) * 10) / 10
        : null;
    const reasons = [];
    if (v.verification !== "verified") reasons.push("Verify your identity to accept missions");
    if (!v.available) reasons.push("Mark yourself available");
    if (v.capacityMeals < a.meals) reasons.push(`Needs capacity for ${a.meals} meals`);
    if (km != null && km > policy.volunteerRadiusKm) continue;
    // Not yet a party: keep the allocation id (needed to claim) but not the donation id.
    const shaped = shapeAllocation(a, P, session);
    delete shaped.donationId;
    delete shaped.donation.id;
    out.push({
      ...shaped,
      toPickupKm: km,
      toPickupMinutes: km != null ? travelMinutes(km) : null,
      canAccept: reasons.length === 0,
      blockers: reasons,
      urgent: d.useByAt && new Date(d.useByAt).getTime() - Date.now() < 90 * 60000,
    });
  }
  return out.sort((a, b) => (a.toPickupKm ?? 99) - (b.toPickupKm ?? 99));
}

export async function mapData(session) {
  const mode = session.mode;
  const admin = session.role === "admin";
  const flags = await getFlags(mode);
  const orgs = await db
    .select()
    .from(s.organizations)
    .where(and(eq(s.organizations.mode, mode), eq(s.organizations.verification, "verified")));
  const allocRows = await db
    .select()
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        sql`${s.allocations.state} not in ('COMPLETED','FAILED','CANCELLED','REJECTED','EXPIRED')`,
      ),
    );
  const donRows = await db
    .select()
    .from(s.donations)
    .where(
      and(
        eq(s.donations.mode, mode),
        inArray(s.donations.state, [
          "ELIGIBLE",
          "MATCHING",
          "PARTIALLY_ALLOCATED",
          "RESERVED",
          "VOLUNTEER_ASSIGNED",
          "REASSIGNING",
          "PICKUP_CONFIRMED",
          "IN_TRANSIT",
          "HANDOVER_PENDING",
        ]),
      ),
    );
  const P = await loadParties(mode, allocRows);
  const mineOnly = (a) =>
    admin ||
    (session.role === "ngo" && a.recipientOrgId === session.orgId) ||
    (session.role === "volunteer" && a.volunteerId === session.volunteerId) ||
    (session.role === "donor" && P.dons.get(a.donationId)?.donorOrgId === session.orgId);
  const routes = allocRows
    .filter(mineOnly)
    .map((a) => shapeAllocation(a, P, session))
    .map((a) => ({
      id: a.id,
      state: a.state,
      meals: a.meals,
      from: { lat: a.donation.pickupLat, lng: a.donation.pickupLng, label: a.donation.title },
      to: { lat: a.recipient.lat, lng: a.recipient.lng, label: a.recipient.name },
      etaMinutes: a.etaMinutes,
      distanceKm: a.distanceKm,
      pickedAt: a.pickedAt,
      delayMinutes: a.delayMinutes,
      delayed: !!a.delayMinutes,
      volunteer: a.volunteer?.name,
      urgent: a.donation.useByAt && new Date(a.donation.useByAt).getTime() - Date.now() < 60 * 60000,
    }));
  const markers = [];
  for (const o of orgs) {
    if (o.kind === "ngo")
      markers.push({
        type: "ngo",
        id: o.id,
        name: o.name,
        area: o.area,
        lat: admin ? o.lat : coarsen(o.lat),
        lng: admin ? o.lng : coarsen(o.lng),
        demand: o.demandMeals,
        capacity: o.capacityRemaining,
        unfulfilled: o.demandMeals > 0,
        hours: hoursToday(o),
      });
  }
  let opaque = 0;
  for (const d of donRows) {
    if (
      !(
        admin ||
        (session.role === "donor" && d.donorOrgId === session.orgId) ||
        session.role === "ngo" ||
        session.role === "volunteer"
      )
    )
      continue;
    // Donation ids are capabilities for party-only actions: only admins and the owning donor see them.
    const ownsId = admin || (session.role === "donor" && d.donorOrgId === session.orgId);
    markers.push({
      type: "donation",
      id: ownsId ? d.id : `donation-${++opaque}`,
      name: d.title,
      area: d.pickupArea,
      lat: admin || (session.role === "donor" && d.donorOrgId === session.orgId) ? d.pickupLat : coarsen(d.pickupLat),
      lng: admin || (session.role === "donor" && d.donorOrgId === session.orgId) ? d.pickupLng : coarsen(d.pickupLng),
      meals: d.mealsAvailable,
      total: d.mealsTotal,
      state: d.state,
      urgent: d.useByAt && new Date(d.useByAt).getTime() - Date.now() < 60 * 60000,
      useByAt: d.useByAt,
    });
  }
  let volunteerCount = 0;
  const vols = await db
    .select()
    .from(s.volunteers)
    .where(
      and(eq(s.volunteers.mode, mode), eq(s.volunteers.available, true), eq(s.volunteers.verification, "verified")),
    );
  volunteerCount = vols.length;
  if (admin)
    for (const v of vols)
      markers.push({
        type: "volunteer",
        id: v.id,
        name: v.name,
        area: v.area,
        lat: v.lat,
        lng: v.lng,
        vehicle: v.vehicle,
        capacity: v.capacityMeals,
      });
  return {
    generatedAt: new Date().toISOString(),
    markers,
    routes,
    availableVolunteers: volunteerCount,
    degradedRouting: flags.routingDegraded,
    precision: admin ? "exact (administrator)" : "approximate (~1 km) for privacy",
  };
}

export async function adminQueue(session, kind) {
  if (session.role !== "admin") throw forbidden();
  const mode = session.mode;
  if (kind === "verification") {
    const orgs = await db
      .select()
      .from(s.organizations)
      .where(and(eq(s.organizations.mode, mode), eq(s.organizations.verification, "pending")));
    const vols = await db
      .select()
      .from(s.volunteers)
      .where(and(eq(s.volunteers.mode, mode), eq(s.volunteers.verification, "pending")));
    return {
      organizations: orgs.map((o) => ({
        id: o.id,
        kind: o.kind,
        subtype: o.subtype,
        name: o.name,
        area: o.area,
        city: o.city,
        fssaiLicense: o.fssaiLicense,
        darpanId: o.darpanId,
        contactName: o.contactName,
        email: o.email,
        createdAt: o.createdAt,
        docKey: o.verificationDocKey,
        docKind: o.verificationDocKind,
        note: o.verificationNote,
      })),
      volunteers: vols.map((v) => ({
        id: v.id,
        name: v.name,
        vehicle: v.vehicle,
        capacityMeals: v.capacityMeals,
        verifiedCapacityMeals: v.verifiedCapacityMeals,
        area: v.area,
        idType: v.idType,
        idLast4: v.idLast4,
        createdAt: v.createdAt,
        docKey: v.licenceDocKey,
        docKind: v.licenceDocKey ? "driving_licence" : null,
        note: v.verificationNote,
      })),
    };
  }
  if (kind === "safety")
    return listDonations(session, { scope: "held" }).then(async (rows) =>
      Promise.all(
        rows.map(async (d) => ({
          ...d,
          screening: (
            await db.select({ s: s.donations.screening }).from(s.donations).where(eq(s.donations.id, d.id))
          )[0]?.s,
        })),
      ),
    );
  if (kind === "disputes") return listAllocations(session, { states: ["DISPUTED"] });
  if (kind === "volunteers") {
    const vols = await db.select().from(s.volunteers).where(eq(s.volunteers.mode, mode)).orderBy(s.volunteers.name);
    return vols;
  }
  return [];
}

export async function listAudit(session, { limit = 100, action } = {}) {
  if (session.role !== "admin") throw forbidden();
  const conds = [eq(s.auditLogs.mode, session.mode)];
  if (action) conds.push(sql`${s.auditLogs.action} ilike ${"%" + action + "%"}`);
  return db
    .select()
    .from(s.auditLogs)
    .where(and(...conds))
    .orderBy(desc(s.auditLogs.id))
    .limit(Math.min(limit, 300));
}

export async function notificationsFor(session) {
  const conds = [eq(s.notifications.mode, session.mode)];
  const scope = [];
  if (session.orgId) scope.push(eq(s.notifications.orgId, session.orgId));
  if (session.volunteerId) scope.push(eq(s.notifications.volunteerId, session.volunteerId));
  if (session.role === "admin") scope.push(eq(s.notifications.role, "admin"));
  if (!scope.length) return [];
  conds.push(or(...scope));
  return db
    .select()
    .from(s.notifications)
    .where(and(...conds))
    .orderBy(desc(s.notifications.createdAt))
    .limit(30);
}

export async function systemHealth(session) {
  if (session.role !== "admin") throw forbidden();
  const t0 = Date.now();
  await pool.query("select 1");
  const dbMs = Date.now() - t0;
  const mode = session.mode;
  const [{ pendingExpiry }] = await db
    .select({ pendingExpiry: sql`count(*)::int` })
    .from(s.allocations)
    .where(
      and(
        eq(s.allocations.mode, mode),
        isNull(s.allocations.recipientAcceptedAt),
        sql`${s.allocations.reservedUntil} < now()`,
        inArray(s.allocations.state, ["RESERVED", "VOLUNTEER_ASSIGNED", "REASSIGNING"]),
      ),
    );
  const [{ inconsistencies }] = (
    await pool.query(
      `select count(*)::int as inconsistencies from donations d where d.mode=$1 and d.state not in ('DRAFT') and d.meals_total <> d.meals_available + d.meals_written_off + coalesce((select sum(a.meals) from allocations a where a.donation_id=d.id and a.state not in ('CANCELLED','REJECTED','EXPIRED')),0)`,
      [mode],
    )
  ).rows;
  const [{ c: events24 }] = (
    await pool.query(
      `select count(*)::int as c from state_transitions where mode=$1 and created_at > now() - interval '24 hours'`,
      [mode],
    )
  ).rows;
  const flags = await getFlags(mode);
  const policy = await getPolicy(mode);
  return {
    database: { ok: true, latencyMs: dbMs },
    configProblems: validateConfig(),
    adapters: adapters(),
    flags,
    pendingExpiry,
    inventoryInconsistencies: inconsistencies,
    transitions24h: events24,
    policy: {
      version: policy.version,
      label: policy.label,
      weights: policy.weights,
      acceptanceWindowMinutes: policy.acceptanceWindowMinutes,
      maxRadiusKm: policy.maxRadiusKm,
    },
    mode,
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
  };
}
