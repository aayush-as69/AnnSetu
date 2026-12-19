// Software-based ELIGIBILITY SCREENING. This is not a professional food-safety assessment and
// a photograph, AI prediction or countdown never certifies food as safe.
//
// Basis: Food Safety and Standards (Recovery and Distribution of Surplus Food) Regulations, 2019
// (FSSAI). The regulations require surplus food to be safe, handed over in time to be consumed
// within its shelf life, packed in clean covered containers, labelled with name, source, date of
// preparation, last date of consumption and veg/non-veg marking, with records that include food
// temperature. They state refrigerators for surplus food are kept below 7 C. They do NOT set a
// universal hours-since-preparation figure, so the numbers below are ILLUSTRATIVE, configurable,
// and not professionally validated. The donor-declared "last date of consumption" is the
// primary time limit; the illustrative window is a secondary conservative check.
import { addMinutes } from "./geo";

export const POLICY_LABEL =
  "Illustrative demonstration policy. Thresholds are configurable defaults and have not been professionally validated. Screening is software eligibility checking, not a food-safety assessment.";

export const DEFAULT_POLICY = {
  version: "illustrative-2026.1",
  label: POLICY_LABEL,
  maxHoursSincePrep: { hot_held: 4, ambient: 2, refrigerated: 12 },
  hotMinTempC: 60,
  refrigeratedMaxTempC: 7, // FSSAI 2019 Schedule I: refrigerators below 7 C
  minHandoverBufferMinutes: 30,
  acceptanceWindowMinutes: 30,
  volunteerSearchMinutes: 20,
  maxRadiusKm: 20,
  volunteerRadiusKm: 15,
  dispatchBufferMinutes: 15,
  handlingMinutes: 10,
  maxActiveMissionsPerVolunteer: 1,
  weights: { demandFit: 0.3, distance: 0.22, timeMargin: 0.18, reliability: 0.15, capacityFit: 0.1, need: 0.05 },
  costPerKmInr: 8,
};

export function mergePolicy(override = {}) {
  return {
    ...DEFAULT_POLICY,
    ...override,
    maxHoursSincePrep: { ...DEFAULT_POLICY.maxHoursSincePrep, ...(override.maxHoursSincePrep || {}) },
    weights: { ...DEFAULT_POLICY.weights, ...(override.weights || {}) },
  };
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// Returns { outcome: 'ELIGIBLE'|'ON_HOLD'|'REJECTED', holdKind, reason, checks[] }
// check: { id, label, result: 'pass'|'fail'|'missing'|'review', severity, detail, basis }
export function screenDonation(d, policy = DEFAULT_POLICY, now = new Date()) {
  const checks = [];
  const add = (id, label, result, detail, severity = "info", basis = "") =>
    checks.push({ id, label, result, detail, severity, basis });

  const prepared = d.preparedAt ? new Date(d.preparedAt) : null;
  const useBy = d.useByAt ? new Date(d.useByAt) : null;

  // 1. Required declarations -> missing-information hold
  const missing = [];
  if (!prepared) missing.push("preparation time");
  if (!useBy) missing.push("last date/time of consumption");
  if (!d.storage) missing.push("storage condition");
  if (!d.packaging) missing.push("packaging condition");
  if (!d.dietary) missing.push("veg / non-veg declaration");
  if (d.allergens == null) missing.push("allergen declaration (or 'none known')");
  if ((d.storage === "hot_held" || d.storage === "refrigerated") && !isNum(d.tempC)) missing.push("temperature record");
  if (!isNum(d.mealsAvailable ?? d.mealsTotal) || (d.mealsTotal ?? 0) <= 0) missing.push("quantity");
  if (!isNum(d.pickupLat) || !isNum(d.pickupLng)) missing.push("pickup location");
  if (!d.pickupUntil) missing.push("pickup availability window");

  add(
    "declarations",
    "Mandatory declarations present",
    missing.length ? "missing" : "pass",
    missing.length
      ? `Missing: ${missing.join(", ")}`
      : "Preparation time, use-by, storage, packaging, dietary, allergen and quantity declared",
    missing.length ? "hold" : "info",
    "FSSAI 2019 labelling + Schedule II records",
  );

  if (missing.length) {
    return {
      outcome: "ON_HOLD",
      holdKind: "missing_info",
      reason: `Missing information: ${missing.join(", ")}`,
      checks,
      policyVersion: policy.version,
    };
  }

  // 2. Hard time checks -> rejected (cannot be distributed under the configured policy)
  let hardFail = null;
  if (prepared > addMinutes(now, 5)) {
    add(
      "prep_time_valid",
      "Preparation time is not in the future",
      "fail",
      "Declared preparation time is in the future",
      "hold",
    );
    return {
      outcome: "ON_HOLD",
      holdKind: "manual_review",
      reason: "Declared preparation time is in the future",
      checks,
      policyVersion: policy.version,
    };
  }
  add("prep_time_valid", "Preparation time is not in the future", "pass", "Valid", "info");

  const minsToUseBy = (useBy - now) / 60000;
  if (minsToUseBy < policy.minHandoverBufferMinutes) {
    hardFail = `Declared last time of consumption leaves ${Math.max(0, Math.round(minsToUseBy))} min, below the ${policy.minHandoverBufferMinutes} min minimum buffer`;
    add(
      "use_by",
      "Time remaining before declared last consumption",
      "fail",
      hardFail,
      "reject",
      "FSSAI 2019: distribute within shelf life",
    );
  } else {
    add(
      "use_by",
      "Time remaining before declared last consumption",
      "pass",
      `${Math.round(minsToUseBy)} min remaining`,
      "info",
      "FSSAI 2019: distribute within shelf life",
    );
  }

  const hours = (now - prepared) / 3600000;
  const maxH = policy.maxHoursSincePrep[d.storage];
  if (isNum(maxH) && hours > maxH) {
    hardFail =
      hardFail ||
      `${hours.toFixed(1)} h since preparation exceeds illustrative ${maxH} h window for ${d.storage.replace("_", " ")}`;
    add(
      "prep_window",
      "Time since preparation (illustrative window)",
      "fail",
      `${hours.toFixed(1)} h > ${maxH} h`,
      "reject",
      "Illustrative, configurable",
    );
  } else {
    add(
      "prep_window",
      "Time since preparation (illustrative window)",
      "pass",
      `${hours.toFixed(1)} h of ${maxH} h illustrative window`,
      "info",
      "Illustrative, configurable",
    );
  }
  if (hardFail) {
    return { outcome: "REJECTED", holdKind: null, reason: hardFail, checks, policyVersion: policy.version };
  }

  // 3. Review checks -> manual review hold
  const review = [];
  if (d.storage === "hot_held") {
    const ok = d.tempC >= policy.hotMinTempC;
    add(
      "temperature",
      "Hot-holding temperature",
      ok ? "pass" : "review",
      `${d.tempC} C recorded; illustrative minimum ${policy.hotMinTempC} C`,
      ok ? "info" : "hold",
      "Illustrative, configurable",
    );
    if (!ok) review.push(`hot-held food recorded at ${d.tempC} C (< ${policy.hotMinTempC} C)`);
  } else if (d.storage === "refrigerated") {
    const ok = d.tempC < policy.refrigeratedMaxTempC;
    add(
      "temperature",
      "Refrigerated temperature",
      ok ? "pass" : "review",
      `${d.tempC} C recorded; limit below ${policy.refrigeratedMaxTempC} C`,
      ok ? "info" : "hold",
      "FSSAI 2019 Schedule I (refrigerator < 7 C)",
    );
    if (!ok) review.push(`refrigerated food recorded at ${d.tempC} C (not below ${policy.refrigeratedMaxTempC} C)`);
  } else {
    add(
      "temperature",
      "Temperature record",
      "pass",
      "Ambient storage declared; no temperature threshold applied",
      "info",
    );
  }
  if (d.packaging === "open") {
    add(
      "packaging",
      "Packaging condition",
      "review",
      "Open / uncovered containers declared",
      "hold",
      "FSSAI 2019 Schedule I: clean covered containers",
    );
    review.push("packaging declared open / uncovered");
  } else {
    add(
      "packaging",
      "Packaging condition",
      "pass",
      d.packaging === "sealed" ? "Sealed packs" : "Clean covered containers",
      "info",
      "FSSAI 2019 Schedule I",
    );
  }
  if (d.holdKind === "manual_review" && d.state === "ON_HOLD") {
    // A re-screen never silently clears a human-raised hold.
    add(
      "raised_hold",
      "Previously raised safety concern",
      "review",
      d.holdReason || "Raised for manual review",
      "hold",
    );
    review.push(d.holdReason || "previously raised safety concern");
  }

  add(
    "allergens",
    "Allergen declaration",
    "pass",
    d.allergens.length ? `Declared: ${d.allergens.join(", ")}` : "None known (donor declaration)",
    "info",
  );

  if (review.length) {
    return {
      outcome: "ON_HOLD",
      holdKind: "manual_review",
      reason: `Manual review required: ${review.join("; ")}`,
      checks,
      policyVersion: policy.version,
    };
  }
  return {
    outcome: "ELIGIBLE",
    holdKind: null,
    reason: "All configured screening checks passed (software eligibility only)",
    checks,
    policyVersion: policy.version,
  };
}
