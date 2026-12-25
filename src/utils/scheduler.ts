import { type TodoItem, URGENCY_THRESHOLDS } from "./urgency";

const MIN_DELAY_MS = 250;
const MAX_IDLE_DELAY_MS = 60 * 60 * 1000; // 最长 1 小时唤醒一次，兜底系统休眠或校时漂移
const ACTIVE_MINUTE_STEP_MS = 60_000;
const FORM_OPEN_STEP_MS = 30_000;
const THRESHOLD_BUFFER_MS = 50;

function nextLocalMidnight(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, THRESHOLD_BUFFER_MS).getTime();
}

/**
 * 计算下一次需要刷新 UI 时钟的精确等待毫秒数：
 * - 命中任意活跃一级待办的 24h / 2h / 0h 阈值跃迁点或本机午夜时精准唤醒；
 * - 有活跃一级待办时按分钟级刷新倒计时展示；
 * - 无活跃待办且表单收起时进入低频休眠，大幅减少空转唤醒。
 */
export function computeNextTickDelay(
  todos: readonly TodoItem[] | null,
  now: number,
  isFormOpen: boolean,
): number {
  let nextTarget = Math.min(nextLocalMidnight(now), now + MAX_IDLE_DELAY_MS);

  if (isFormOpen) {
    nextTarget = Math.min(nextTarget, now + FORM_OPEN_STEP_MS);
  }

  let hasActiveTodo = false;
  if (todos) {
    for (const todo of todos) {
      if (
        todo.dismissed ||
        todo.completed ||
        todo.parentId ||
        todo.status === "review" ||
        todo.deadline == null
      ) {
        continue;
      }
      hasActiveTodo = true;

      const boundaries = [
        todo.deadline - URGENCY_THRESHOLDS.urgentMs,
        todo.deadline - URGENCY_THRESHOLDS.criticalMs,
        todo.deadline,
      ];
      for (const boundary of boundaries) {
        if (boundary > now) {
          nextTarget = Math.min(nextTarget, boundary + THRESHOLD_BUFFER_MS);
        }
      }
    }
  }

  if (hasActiveTodo) {
    nextTarget = Math.min(nextTarget, now + ACTIVE_MINUTE_STEP_MS);
  }

  return Math.max(MIN_DELAY_MS, nextTarget - now);
}
