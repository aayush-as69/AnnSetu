// India Standard Time calendar. Every day, weekday, month and opening-hour rule in AnnSetu is in
// IST (UTC+05:30, no daylight saving), whatever the server's own time zone is. Pure functions
// shared by the server and the browser; everything that needs "today in India" comes here.
export const IST_OFFSET_MS = 5.5 * 3600 * 1000;
const DAY_MS = 86400000;

// A Date whose UTC fields read as the IST wall clock at `date` (getUTCHours() is the IST hour).
// Use it only to read calendar fields, never as a real instant.
export const istWallClock = (date) => new Date(+date + IST_OFFSET_MS);

// "YYYY-MM-DD" of the IST calendar day that contains `date`.
export const istDay = (date) => istWallClock(date).toISOString().slice(0, 10);

// The instant IST midnight began on the day that contains `date`.
export const istDayStart = (date) => new Date(Date.parse(`${istDay(date)}T00:00:00Z`) - IST_OFFSET_MS);

// "HH:MM" on the IST clock.
export const istTime = (date) => istWallClock(date).toISOString().slice(11, 16);

export function istMinutesOfDay(date) {
  const ist = istWallClock(date);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

// Day of the month (1-31) on the IST calendar.
export const istDayOfMonth = (date) => istWallClock(date).getUTCDate();

// Weekday as a bit, Monday = 1 << 0 ... Sunday = 1 << 6, the encoding of recurring-need masks.
// Takes a wall-clock Date from istWallClock, or use weekdayBit for a real instant.
export const wallClockWeekdayBit = (wallClock) => 1 << (wallClock.getUTCDay() + 6) % 7;
export const weekdayBit = (date) => wallClockWeekdayBit(istWallClock(date));

// The IST calendar month "YYYY-MM" as UTC instants: start inclusive, end exclusive.
export function istMonthRange(month) {
  const [y, m] = month.split("-").map(Number);
  return {
    start: new Date(Date.UTC(y, m - 1, 1) - IST_OFFSET_MS),
    end: new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS),
  };
}

// The last IST month that has ended, e.g. at 00:30 IST on 1 Dec 2026 -> "2026-11".
export function previousIstMonth(date = new Date()) {
  const ist = istWallClock(date);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

// IST day `n` days before the day containing `date` (n = 0 is that day).
export const istDayBefore = (date, n) => istDay(new Date(+date - n * DAY_MS));
