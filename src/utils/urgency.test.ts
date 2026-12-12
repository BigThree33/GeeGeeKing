import { describe, expect, it } from "vitest";
import {
  URGENCY_THRESHOLDS,
  formatDeadline,
  formatRemaining,
  getTodoState,
  isSameLocalDay,
} from "./urgency";

describe("getTodoState", () => {
  const now = new Date(2026, 11, 12, 12, 0, 0).getTime();

  it("returns done regardless of deadline when completed", () => {
    expect(getTodoState({ completed: true, deadline: now - 10_000 }, now)).toBe("done");
    expect(getTodoState({ completed: true, deadline: now + 10_000 }, now)).toBe("done");
  });

  it("classifies boundary thresholds accurately", () => {
    expect(getTodoState({ completed: false, deadline: now }, now)).toBe("overdue");
    expect(getTodoState({ completed: false, deadline: now - 1 }, now)).toBe("overdue");
    expect(getTodoState({ completed: false, deadline: now + 1 }, now)).toBe("critical");
    expect(
      getTodoState({ completed: false, deadline: now + URGENCY_THRESHOLDS.criticalMs }, now),
    ).toBe("critical");
    expect(
      getTodoState({ completed: false, deadline: now + URGENCY_THRESHOLDS.criticalMs + 1 }, now),
    ).toBe("urgent");
    expect(
      getTodoState({ completed: false, deadline: now + URGENCY_THRESHOLDS.urgentMs }, now),
    ).toBe("urgent");
    expect(
      getTodoState({ completed: false, deadline: now + URGENCY_THRESHOLDS.urgentMs + 1 }, now),
    ).toBe("calm");
  });
});

describe("isSameLocalDay", () => {
  it("matches timestamps on the same local calendar day", () => {
    const morning = new Date(2026, 11, 12, 0, 0, 1).getTime();
    const night = new Date(2026, 11, 12, 23, 59, 59).getTime();
    const nextDay = new Date(2026, 11, 13, 0, 0, 0).getTime();
    expect(isSameLocalDay(morning, night)).toBe(true);
    expect(isSameLocalDay(night, nextDay)).toBe(false);
  });
});

describe("formatDeadline", () => {
  it("omits year for current year and includes year across years", () => {
    const now = new Date(2026, 11, 12, 12, 0).getTime();
    const sameYear = new Date(2026, 11, 15, 9, 5).getTime();
    const nextYear = new Date(2027, 0, 3, 18, 30).getTime();
    expect(formatDeadline(sameYear, now)).toBe("12-15 09:05");
    expect(formatDeadline(nextYear, now)).toBe("2027-01-03 18:30");
  });
});

describe("formatRemaining", () => {
  const now = new Date(2026, 11, 12, 12, 0).getTime();

  it("formats future and overdue durations concisely", () => {
    expect(formatRemaining(now + 30_000, now)).toBe("剩 不足1分钟");
    expect(formatRemaining(now + 45 * 60_000, now)).toBe("剩 45分钟");
    expect(formatRemaining(now + 135 * 60_000, now)).toBe("剩 2小时15分");
    expect(formatRemaining(now + 26 * 60 * 60_000, now)).toBe("剩 1天2小时");
    expect(formatRemaining(now - 90 * 60_000, now)).toBe("已逾期 1小时30分");
  });
});
