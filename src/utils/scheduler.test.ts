import { describe, expect, it } from "vitest";
import { computeNextTickDelay } from "./scheduler";
import { type TodoItem, URGENCY_THRESHOLDS } from "./urgency";

describe("computeNextTickDelay", () => {
  // 2026-12-12 12:00:00 (local)
  const now = new Date(2026, 11, 12, 12, 0, 0, 0).getTime();

  it("sleeps up to 1 hour when there are no active todos and form is closed", () => {
    const doneOnly: TodoItem[] = [
      { id: "1", title: "Done", deadline: now + 60_000, completed: true, completedAt: now },
    ];
    expect(computeNextTickDelay(doneOnly, now, false)).toBe(60 * 60 * 1000);
    expect(computeNextTickDelay([], now, false)).toBe(60 * 60 * 1000);
  });

  it("wakes right after local midnight when close to day rollover", () => {
    const beforeMidnight = new Date(2026, 11, 12, 23, 59, 40, 0).getTime();
    expect(computeNextTickDelay([], beforeMidnight, false)).toBe(20_050);
  });

  it("wakes right on urgency threshold boundaries for active todos", () => {
    const crossingCritical: TodoItem[] = [
      {
        id: "1",
        title: "Soon critical",
        deadline: now + URGENCY_THRESHOLDS.criticalMs + 10_000,
        completed: false,
      },
    ];
    expect(computeNextTickDelay(crossingCritical, now, false)).toBe(10_050);

    const crossingOverdue: TodoItem[] = [
      { id: "2", title: "Soon overdue", deadline: now + 5_000, completed: false },
    ];
    expect(computeNextTickDelay(crossingOverdue, now, false)).toBe(5_050);
  });

  it("ticks at 1 minute for active todos far from thresholds and 30s when form is open", () => {
    const farFuture: TodoItem[] = [
      { id: "1", title: "Far", deadline: now + 10 * 3_600_000, completed: false },
    ];
    expect(computeNextTickDelay(farFuture, now, false)).toBe(60_000);
    expect(computeNextTickDelay(farFuture, now, true)).toBe(30_000);
  });

  it("ignores child tasks without deadlines and AI tasks in review", () => {
    const nonTicking: TodoItem[] = [
      { id: "ai-rev", title: "待验收", deadline: now + 5_000, completed: false, status: "review" },
      { id: "child-1", title: "子任务", parentId: "ai-rev", deadline: null, completed: false },
    ];
    expect(computeNextTickDelay(nonTicking, now, false)).toBe(60 * 60 * 1000);
  });
});
