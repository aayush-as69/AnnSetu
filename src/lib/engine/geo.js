// Pure geo + time helpers shared by the server engine and the browser demo.
const R = 6371;
const rad = (d) => (d * Math.PI) / 180;

export function haversineKm(aLat, aLng, bLat, bLng) {
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

// Road distance is ESTIMATED as straight-line x circuity factor. No routing API is called in
// local mode. When the routing service is marked unavailable the factor is raised (degraded mode).
export const CIRCUITY = 1.35;
export const DEGRADED_BUFFER = 1.3;
export const URBAN_SPEED_KMH = 22;

export function roadKm(aLat, aLng, bLat, bLng) {
  return haversineKm(aLat, aLng, bLat, bLng) * CIRCUITY;
}

export function travelMinutes(km, { degraded = false, speed = URBAN_SPEED_KMH } = {}) {
  const base = (km / speed) * 60;
  return Math.max(3, Math.round(degraded ? base * DEGRADED_BUFFER : base));
}

export function istMinutesOfDay(date) {
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm || "00:00")
    .split(":")
    .map(Number);
  return h * 60 + (m || 0);
};

// Operating hours are in IST. Overnight ranges (e.g. 20:00-06:00) are supported.
export function isOpenAt(openFrom, openTo, date) {
  const t = istMinutesOfDay(date);
  const a = toMin(openFrom);
  const b = toMin(openTo);
  if (a === b) return true;
  return a < b ? t >= a && t <= b : t >= a || t <= b;
}

export function addMinutes(date, min) {
  return new Date(date.getTime() + min * 60000);
}

// Coarsen coordinates (~1.1 km) for any viewer who is not a party to the allocation.
export function coarsen(v) {
  return v == null ? null : Math.round(v * 100) / 100;
}
