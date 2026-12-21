import { describe, expect, it } from "vitest";
import {
  istDay,
  istDayBefore,
  istDayOfMonth,
  istDayStart,
  istMinutesOfDay,
  istMonthRange,
  istTime,
  previousIstMonth,
  weekdayBit,
} from "@/lib/engine/ist";

// IST midnight is 18:30 UTC the evening before; every boundary below sits on either side of it.
describe("IST calendar", () => {
  it("puts 18:29 and 18:30 UTC on different IST days", () => {
    expect(istDay(new Date("2026-12-20T18:29:59Z"))).toBe("2026-12-20");
    expect(istDay(new Date("2026-12-20T18:30:00Z"))).toBe("2026-12-21");
  });

  it("starts the IST day at 18:30 UTC the evening before", () => {
    expect(istDayStart(new Date("2026-12-21T05:00:00Z")).toISOString()).toBe("2026-12-20T18:30:00.000Z");
    expect(istDayStart(new Date("2026-12-20T18:30:00Z")).toISOString()).toBe("2026-12-20T18:30:00.000Z");
  });

  it("reads the IST clock", () => {
    const t = new Date("2026-12-20T18:40:00Z");
    expect(istTime(t)).toBe("00:10");
    expect(istMinutesOfDay(t)).toBe(10);
    expect(istMinutesOfDay(new Date("2026-12-21T04:30:00Z"))).toBe(600);
  });

  it("encodes weekdays Monday first, on the IST calendar", () => {
    expect(weekdayBit(new Date("2026-12-18T01:00:00Z"))).toBe(1 << 4); // Friday 06:30 IST
    expect(weekdayBit(new Date("2026-12-20T18:29:00Z"))).toBe(1 << 6); // Sunday 23:59 IST
    expect(weekdayBit(new Date("2026-12-20T18:40:00Z"))).toBe(1 << 0); // Monday 00:10 IST
  });

  it("counts days back from the IST day", () => {
    const now = new Date("2026-12-20T19:00:00Z"); // 00:30 IST on the 21st
    expect(istDayBefore(now, 0)).toBe("2026-12-21");
    expect(istDayBefore(now, 1)).toBe("2026-12-20");
  });

  it("bounds an IST month as UTC instants, across a year end", () => {
    const { start, end } = istMonthRange("2026-12");
    expect(start.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(end.toISOString()).toBe("2026-12-31T18:30:00.000Z");
  });

  it("knows the last closed month and the day of the month in IST", () => {
    expect(previousIstMonth(new Date("2026-11-30T19:00:00Z"))).toBe("2026-11"); // 00:30 IST on 1 Dec
    expect(previousIstMonth(new Date("2026-11-30T18:00:00Z"))).toBe("2026-10"); // 23:30 IST on 30 Nov
    expect(previousIstMonth(new Date("2026-12-31T19:00:00Z"))).toBe("2026-12"); // 1 Jan 2027 IST
    expect(istDayOfMonth(new Date("2026-11-30T19:00:00Z"))).toBe(1);
  });
});
