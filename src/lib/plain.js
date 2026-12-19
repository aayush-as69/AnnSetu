// Plain-language descriptions of lifecycle states for donors, NGOs and volunteers.
// Enum names never reach these screens; admins still see them where they help.
import { translate } from "@/lib/i18n";

const KNOWN = new Set([
  "DRAFT",
  "SUBMITTED",
  "SCREENING",
  "ELIGIBLE",
  "MATCHING",
  "RESERVED",
  "PARTIALLY_ALLOCATED",
  "VOLUNTEER_ASSIGNED",
  "REASSIGNING",
  "PICKUP_CONFIRMED",
  "IN_TRANSIT",
  "HANDOVER_PENDING",
  "DELIVERED",
  "COMPLETED",
  "ON_HOLD",
  "DISPUTED",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "FAILED",
]);
export const plainState = (state, lang = "en") => translate(lang, `common.plain.${KNOWN.has(state) ? state : "other"}`);

export const STEP_KEYS = ["prepared", "useBy", "pickup", "delivered"];
export const stepLabel = (k, lang = "en") => translate(lang, `common.step.${k}`);
export const STEP_LABELS = Object.fromEntries(STEP_KEYS.map((k) => [k, stepLabel(k)]));

// "2 h 05 min left" style countdown text; null when no deadline.
export function countdown(deadline, now, lang = "en") {
  if (!deadline) return null;
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return { text: translate(lang, "common.countdown.passed"), urgent: true, passed: true };
  const mins = Math.floor(ms / 60000);
  const text =
    mins >= 60
      ? translate(lang, "common.countdown.left", { h: Math.floor(mins / 60), m: String(mins % 60).padStart(2, "0") })
      : translate(lang, "common.countdown.minsLeft", { m: mins });
  return { text, urgent: mins < 30, passed: false };
}
