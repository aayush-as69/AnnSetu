// Deterministic, explainable allocation engine. Pure functions: no I/O, no randomness, no LLM.
// Stage 1: mandatory eligibility constraints (any failure excludes the candidate, with reasons).
// Stage 2: configurable weighted scoring of the eligible candidates.
// Stage 3: greedy quantity planning (one-to-one, one-to-many, partial fulfilment, vehicle splits).
import { roadKm, travelMinutes, isOpenAt, addMinutes } from "./geo";
import { istTime, istWallClock, wallClockWeekdayBit } from "./ist";
import { DEFAULT_POLICY } from "./policy";

// Attribute a post-midnight arrival to the day the shift began.
export function slotsAt(org, date) {
  const local = istWallClock(date);
  const hhmm = istTime(date);
  return (org.serviceWindows || []).flatMap((w) => {
    if (!isOpenAt(w.start, w.end, date)) return [];
    const start = new Date(+local - (w.end < w.start && hhmm <= w.end ? 86400000 : 0));
    const bit = wallClockWeekdayBit(start);
    return w.weekdays & bit ? [{ ...w, key: w.id + "@" + start.toISOString().slice(0, 10) }] : [];
  });
}
export function openFor(org, arrival, key) {
  if (!org.serviceWindows) return !key && isOpenAt(org.openFrom, org.openTo, arrival);
  return slotsAt(org, arrival).some((w) => !key || w.key === key);
}
// Every service window, so a split service reads "09:00-16:00, 18:00-22:00" in explanations.
const hoursLabel = (org) =>
  org.serviceWindows?.length
    ? [...new Set(org.serviceWindows.map((w) => `${w.start}-${w.end}`))].join(", ")
    : `${org.openFrom}-${org.openTo}`;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;

export function dietaryCompatible(donationDiet, accepts = []) {
  const a = new Set(accepts);
  switch (donationDiet) {
    case "veg":
      return a.has("veg");
    case "jain":
      return a.has("jain") || a.has("veg");
    case "nonveg":
      return a.has("nonveg");
    case "mixed":
      return a.has("veg") && a.has("nonveg");
    default:
      return false;
  }
}

// volunteers: [{id, verification, available, capacityMeals, lat, lng, reliability, busy}]
export function evaluateRecipient(donation, org, ctx) {
  const { now, policy = DEFAULT_POLICY, degraded = false, volunteers = [] } = ctx;
  const reasons = [];
  const facts = {};
  const pickupAt = new Date(
    Math.max(
      now.getTime() + policy.dispatchBufferMinutes * 60000,
      donation.pickupFrom ? new Date(donation.pickupFrom).getTime() : 0,
    ),
  );

  if (org.verification !== "verified") reasons.push("Organisation is not verified");
  if (org.demandMeals <= 0) reasons.push("No outstanding demand declared");
  if (org.capacityRemaining <= 0) reasons.push("No remaining receiving capacity");
  if (!dietaryCompatible(donation.dietary, org.dietaryAccepts))
    reasons.push(
      `Dietary mismatch: donation is '${donation.dietary}', recipient accepts ${org.dietaryAccepts.join("/") || "nothing declared"}`,
    );
  if (donation.storage === "hot_held" && !org.allowsHotFood) reasons.push("Recipient does not accept hot-held food");
  if (org.requiresSealedPackaging && donation.packaging !== "sealed")
    reasons.push("Recipient requires sealed packaging");
  if (org.lat == null || donation.pickupLat == null) reasons.push("Location unavailable");

  let km = null,
    eta = null,
    arrival = null;
  if (org.lat != null && donation.pickupLat != null) {
    km = r1(roadKm(donation.pickupLat, donation.pickupLng, org.lat, org.lng));
    eta = travelMinutes(km, { degraded });
    arrival = addMinutes(pickupAt, eta + policy.handlingMinutes);
    facts.distanceKm = km;
    facts.etaMinutes = eta;
    facts.arrivalAt = arrival.toISOString();
    if (km > policy.maxRadiusKm) reasons.push(`Too far: ${km} km exceeds ${policy.maxRadiusKm} km service radius`);
    if (donation.pickupUntil && pickupAt > new Date(donation.pickupUntil))
      reasons.push("Earliest dispatch is after the donor's pickup window closes");
    if (donation.useByAt && arrival > new Date(donation.useByAt))
      reasons.push(`Estimated arrival would be after the declared last time of consumption`);
    if (donation.preparedAt) {
      const maxH = Math.min(policy.maxHoursSincePrep[donation.storage] ?? 99, org.maxHoursSincePrep ?? 99);
      const hoursAtArrival = (arrival - new Date(donation.preparedAt)) / 3600000;
      facts.hoursSincePrepAtArrival = r1(hoursAtArrival);
      if (hoursAtArrival > maxH)
        reasons.push(
          `Food would be ${r1(hoursAtArrival)} h from preparation on arrival, above the ${maxH} h acceptance limit`,
        );
    }
    if (org.serviceWindows) facts.windows = slotsAt(org, arrival);
    if (!openFor(org, arrival)) reasons.push(`Recipient is closed at estimated arrival (hours ${hoursLabel(org)} IST)`);
  }

  // Delivery feasibility: at least one verified, free volunteer must be able to reach pickup.
  const vols = volunteers.filter((v) => volunteerBasicOk(v, donation, policy));
  if (!vols.length) reasons.push("No verified, available volunteer within range of the pickup point");
  facts.volunteersInRange = vols.length;
  facts.maxVehicleCapacity = vols.reduce((m, v) => Math.max(m, v.capacityMeals), 0);

  return { eligible: reasons.length === 0, reasons, facts, pickupAt };
}

function volunteerBasicOk(v, donation, policy) {
  if (v.verification !== "verified" || !v.available || v.busy) return false;
  if (v.lat == null || donation.pickupLat == null) return false;
  return roadKm(v.lat, v.lng, donation.pickupLat, donation.pickupLng) <= policy.volunteerRadiusKm;
}

export function rankRecipients(donation, orgs, ctx) {
  const { policy = DEFAULT_POLICY } = ctx;
  const w = policy.weights;
  const available = donation.mealsAvailable;
  const excludedIds = new Set(donation.excludedOrgIds || []);
  const eligible = [];
  const excluded = [];

  for (const org of orgs) {
    if (excludedIds.has(org.id)) {
      excluded.push({ orgId: org.id, name: org.name, reasons: ["Previously rejected this donation"] });
      continue;
    }
    const ev = evaluateRecipient(donation, org, ctx);
    if (!ev.eligible) {
      excluded.push({ orgId: org.id, name: org.name, reasons: ev.reasons });
      continue;
    }
    eligible.push({ org, ev });
  }
  const maxDemand = Math.max(1, ...eligible.map((e) => e.org.demandMeals));
  const ranked = eligible.map(({ org, ev }) => {
    const qty = Math.min(available, org.demandMeals, org.capacityRemaining);
    const arrival = new Date(ev.facts.arrivalAt);
    const useBy = donation.useByAt ? new Date(donation.useByAt) : addMinutes(ctx.now, 240);
    const marginMin = (useBy - arrival) / 60000;
    const parts = {
      demandFit: clamp01(qty / available),
      distance: clamp01(1 - ev.facts.distanceKm / policy.maxRadiusKm),
      timeMargin: clamp01(marginMin / 180),
      reliability: clamp01(org.reliability ?? 0.8),
      capacityFit: clamp01(org.capacityRemaining / Math.max(1, qty)),
      need: clamp01(org.demandMeals / maxDemand),
    };
    const total = Object.keys(w).reduce((s, k) => s + (w[k] || 0) * (parts[k] ?? 0), 0);
    const wsum = Object.values(w).reduce((a, b) => a + b, 0) || 1;
    const score = r3(total / wsum);
    const explanation = [
      `Requires ${org.demandMeals} meals (can take ${qty} of ${available} available)`,
      `${ev.facts.distanceKm} km by estimated road distance`,
      `Estimated arrival in ${ev.facts.etaMinutes} minutes from pickup (${Math.round(marginMin)} min before declared last consumption)`,
      "Compatible dietary requirements",
      `Sufficient receiving capacity (${org.capacityRemaining} meals remaining today)`,
      "Eligible under configured acceptance rules (illustrative policy, software screening only)",
    ];
    return {
      orgId: org.id,
      name: org.name,
      org,
      score,
      parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, r3(v)])),
      facts: ev.facts,
      quantity: qty,
      explanation,
      pickupAt: ev.pickupAt.toISOString(),
    };
  });
  ranked.sort((a, b) => b.score - a.score || (a.orgId < b.orgId ? -1 : 1));
  return { ranked, excluded };
}

// Greedy plan in rank order. Never exceeds `available`, demand, or capacity.
// maxVehicle: when a single vehicle cannot carry a recipient's share, the share is split into
// several allocations (multiple volunteers).
export function planAllocation(available, ranked, { maxVehicle = Infinity } = {}) {
  let remaining = available;
  const plan = [];
  for (const r of ranked) {
    if (remaining <= 0) break;
    const qty = Math.min(
      remaining,
      r.org.demandMeals,
      r.org.capacityRemaining,
      r.facts?.windows?.reduce((n, w) => n + (w.remaining ?? w.meals), 0) ?? Infinity,
    );
    if (qty <= 0) continue;
    const cap = Number.isFinite(maxVehicle) && maxVehicle > 0 ? maxVehicle : qty;
    const parts = Math.ceil(qty / cap);
    const base = Math.floor(qty / parts);
    let extra = qty - base * parts;
    for (let i = 0; i < parts; i++) {
      const m = base + (extra > 0 ? 1 : 0);
      if (extra > 0) extra--;
      plan.push({ ...r, meals: m, part: i + 1, parts });
    }
    remaining -= qty;
  }
  return { plan, unallocated: remaining };
}

export function rankVolunteers(alloc, ctx) {
  const { donation, recipient, volunteers, now, policy = DEFAULT_POLICY, degraded = false } = ctx;
  const excludedIds = new Set(alloc.excludedVolunteerIds || []);
  const candidates = [];
  const excluded = [];
  for (const v of volunteers) {
    const reasons = [];
    if (excludedIds.has(v.id)) reasons.push("Previously cancelled this mission");
    if (v.verification !== "verified") reasons.push("Identity not verified");
    if (!v.available) reasons.push("Not marked available");
    if (v.busy) reasons.push("Already on an active mission");
    if (v.capacityMeals < alloc.meals) reasons.push(`Vehicle capacity ${v.capacityMeals} < ${alloc.meals} meals`);
    let toPickupKm = null,
      leg1 = null,
      arrival = null;
    if (v.lat != null && donation.pickupLat != null) {
      toPickupKm = r1(roadKm(v.lat, v.lng, donation.pickupLat, donation.pickupLng));
      if (toPickupKm > policy.volunteerRadiusKm)
        reasons.push(`${toPickupKm} km from pickup exceeds ${policy.volunteerRadiusKm} km volunteer radius`);
      leg1 = travelMinutes(toPickupKm, { degraded });
      const pickupAt = Math.max(
        now.getTime() + leg1 * 60000,
        donation.pickupFrom ? new Date(donation.pickupFrom).getTime() : 0,
      );
      const leg2 = alloc.etaMinutes ?? travelMinutes(alloc.distanceKm ?? 5, { degraded });
      arrival = new Date(pickupAt + (leg2 + policy.handlingMinutes) * 60000);
      if (donation.pickupUntil && pickupAt > new Date(donation.pickupUntil).getTime())
        reasons.push("Cannot reach pickup before the pickup window closes");
      if (donation.useByAt && arrival > new Date(donation.useByAt))
        reasons.push("Delivery would arrive after declared last consumption time");
      if (recipient && !openFor(recipient, arrival, alloc.explanation?.facts?.windowKey))
        reasons.push("Recipient closed at estimated arrival");
    } else reasons.push("Volunteer location unavailable");
    if (reasons.length) {
      excluded.push({ volunteerId: v.id, name: v.name, reasons });
      continue;
    }
    const closeness = clamp01(1 - toPickupKm / policy.volunteerRadiusKm);
    const tightness = clamp01(alloc.meals / v.capacityMeals);
    const score = r3(0.5 * closeness + 0.3 * (v.reliability ?? 0.8) + 0.2 * tightness);
    candidates.push({
      volunteerId: v.id,
      name: v.name,
      score,
      toPickupKm,
      pickupEtaMinutes: leg1,
      arrivalAt: arrival.toISOString(),
      explanation: [
        `${toPickupKm} km from pickup (about ${leg1} min)`,
        `${v.vehicle} with capacity for ${v.capacityMeals} meals (needs ${alloc.meals})`,
        `Reliability ${Math.round((v.reliability ?? 0.8) * 100)}%`,
        `Delivery feasible: estimated arrival ${arrival.toISOString()}`,
      ],
    });
  }
  candidates.sort((a, b) => b.score - a.score || (a.volunteerId < b.volunteerId ? -1 : 1));
  return { candidates, excluded };
}

export function volunteerReliability(completed, cancelled) {
  // Smoothed so a single event does not swing the score: prior of 5 neutral missions at 0.9.
  const total = completed + cancelled;
  return r3((completed + 4.5) / (total + 5));
}
