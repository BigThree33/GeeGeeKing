export type WoodState =
  | "calm"      // 不急
  | "urgent"    // 急
  | "critical"  // 急死了
  | "overdue"   // 逾期（熄灭焦木）
  | "watering"  // 浇水灭火过渡（瞬态）
  | "done";     // 完成（绿芽小花）

export interface TodoItem {
  id: string;
  title: string;
  /** 截止时间（毫秒时间戳） */
  deadline: number;
  completed: boolean;
  /** 完成时间（毫秒时间戳），供每日木堆判断绿芽归属。 */
  completedAt?: number;
  /** 手动关闭的木头保存在本地，之后不再出现在木堆。 */
  dismissed?: boolean;
}

export const STATE_LABELS: Record<WoodState, string> = {
  calm: "不急",
  urgent: "急",
  critical: "急死了",
  overdue: "灰烬",
  watering: "浇水中",
  done: "DONE",
};

/** 紧迫度阈值（可按个人习惯调整） */
export const URGENCY_THRESHOLDS = {
  criticalMs: 2 * 60 * 60 * 1000,   // <= 2 小时：急死了
  urgentMs: 24 * 60 * 60 * 1000,    // <= 24 小时：急
};

/** 根据当前时间计算事项的紧迫度状态 */
export function getTodoState(
  item: Pick<TodoItem, "completed" | "deadline">,
  now: number = Date.now(),
): Exclude<WoodState, "watering"> {
  if (item.completed) return "done";
  const diff = item.deadline - now;
  if (diff <= 0) return "overdue";
  if (diff <= URGENCY_THRESHOLDS.criticalMs) return "critical";
  if (diff <= URGENCY_THRESHOLDS.urgentMs) return "urgent";
  return "calm";
}

/** 未完成与浇水中优先按截止时间升序，已落定的绿芽沉底 */
export function sortVisibleTodos(
  list: TodoItem[],
  wateringIds: ReadonlySet<string>,
): TodoItem[] {
  return [...list].sort((a, b) => {
    const aSettledDone = a.completed && !wateringIds.has(a.id);
    const bSettledDone = b.completed && !wateringIds.has(b.id);
    if (aSettledDone !== bSettledDone) return aSettledDone ? 1 : -1;
    return a.deadline - b.deadline;
  });
}

/** 判断两个时间戳是否处于本机同一自然日 */
export function isSameLocalDay(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

/** 格式化截止时间显示：同年 MM-DD HH:mm，跨年 YYYY-MM-DD HH:mm */
export function formatDeadline(ts: number, now: number = Date.now()): string {
  const d = new Date(ts);
  const current = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const mdhm = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.getFullYear() === current.getFullYear() ? mdhm : `${d.getFullYear()}-${mdhm}`;
}

/** 格式化剩余或已逾期时长（完整可读版，用于预览与悬浮提示） */
export function formatRemaining(deadline: number, now: number = Date.now()): string {
  const diff = deadline - now;
  const absMs = Math.abs(diff);
  const totalMinutes = Math.floor(absMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  let span: string;
  if (days > 0) {
    span = hours > 0 ? `${days}天${hours}小时` : `${days}天`;
  } else if (hours > 0) {
    span = minutes > 0 ? `${hours}小时${minutes}分` : `${hours}小时`;
  } else if (totalMinutes > 0) {
    span = `${totalMinutes}分钟`;
  } else {
    span = "不足1分钟";
  }

  return diff <= 0 ? `已逾期 ${span}` : `剩 ${span}`;
}

/** 紧凑倒计时文案，适合直接叠加显示在木身底部 */
export function formatCompactRemaining(deadline: number, now: number = Date.now()): string {
  const diff = deadline - now;
  const absMs = Math.abs(diff);
  const totalMinutes = Math.floor(absMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  let span: string;
  if (days > 0) {
    span = hours > 0 ? `${days}d${hours}h` : `${days}d`;
  } else if (hours > 0) {
    span = minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  } else if (totalMinutes > 0) {
    span = `${totalMinutes}m`;
  } else {
    span = "<1m";
  }

  return diff <= 0 ? `逾${span}` : `剩${span}`;
}
