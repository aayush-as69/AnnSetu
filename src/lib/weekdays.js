// Weekday bitmask helpers shared by the NGO recurring-needs form and the server.
// Bit 0 = Monday ... bit 6 = Sunday.
export const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const hasDay = (mask, i) => (mask & (1 << i)) !== 0;
export const toggleDay = (mask, i) => mask ^ (1 << i);

// "Mon–Sat", "Mon, Wed, Fri", "Every day". `name(i)` returns the short label for day i.
export function describeDays(mask, name, everyDay = "Every day") {
  if ((mask & 127) === 127) return everyDay;
  const runs = [];
  for (let i = 0; i < 7; i++) {
    if (!hasDay(mask, i)) continue;
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  return runs
    .map(([a, b]) => (b - a >= 2 ? `${name(a)}–${name(b)}` : a === b ? name(a) : `${name(a)}, ${name(b)}`))
    .join(", ");
}
