import { describe, expect, it } from "vitest";
import {
  applySelectedDay,
  buildMonthGrid,
  nextQuarterHour,
  setLocalTimeParts,
} from "./calendar";

describe("calendar helpers", () => {
  // 2026-12-12 20:40:00 (Saturday)
  const now = new Date(2026, 11, 12, 20, 40, 0, 0).getTime();

  it("builds a stable 42-cell Monday-first month grid", () => {
    const grid = buildMonthGrid(2026, 11, now);
    expect(grid).toHaveLength(42);
    // 2026-12-01 is Tuesday, so index 0 is Monday Nov 30, index 1 is Dec 1
    expect(grid[0]).toMatchObject({ year: 2026, month: 10, day: 30, inCurrentMonth: false, isPastDay: true });
    expect(grid[1]).toMatchObject({ year: 2026, month: 11, day: 1, inCurrentMonth: true, isPastDay: true });

    const todayCell = grid.find((cell) => cell.isToday);
    expect(todayCell).toMatchObject({ year: 2026, month: 11, day: 12, isPastDay: false });

    const tomorrowCell = grid.find((cell) => cell.month === 11 && cell.day === 13);
    expect(tomorrowCell).toMatchObject({ isToday: false, isPastDay: false });
  });

  it("nudges time forward to next quarter hour when picking today with a past clock", () => {
    const pastClock = new Date(2026, 11, 15, 9, 0, 0, 0).getTime();
    const pickedToday = applySelectedDay(pastClock, 2026, 11, 12, now);
    expect(pickedToday).toBe(nextQuarterHour(now));
    expect(pickedToday).toBe(new Date(2026, 11, 12, 20, 45, 0, 0).getTime());

    const pickedTomorrow = applySelectedDay(pastClock, 2026, 11, 13, now);
    expect(pickedTomorrow).toBe(new Date(2026, 11, 13, 9, 0, 0, 0).getTime());
  });

  it("wraps hours and minutes cleanly", () => {
    const base = new Date(2026, 11, 12, 23, 55, 0, 0).getTime();
    const wrappedHour = new Date(setLocalTimeParts(base, 24, 55));
    expect(wrappedHour.getHours()).toBe(0);
    expect(wrappedHour.getMinutes()).toBe(55);

    const wrappedMin = new Date(setLocalTimeParts(base, 23, -5));
    expect(wrappedMin.getHours()).toBe(23);
    expect(wrappedMin.getMinutes()).toBe(55);
  });
});
