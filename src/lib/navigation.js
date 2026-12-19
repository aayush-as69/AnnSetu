// Google Maps directions link for a stop. Exact pins navigate to the coordinates; when only a
// locality centre is known, the street address is a better destination than the centre.
export function mapsLink({ lat, lng, precise = false, address = "" } = {}) {
  const base = "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=";
  const hasPoint = Number.isFinite(lat) && Number.isFinite(lng);
  if (precise && hasPoint) return base + `${lat},${lng}`;
  const text = String(address || "").trim();
  if (text) return base + encodeURIComponent(text);
  return hasPoint ? base + `${lat},${lng}` : null;
}
