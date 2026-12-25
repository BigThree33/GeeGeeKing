export type WoodState =
  | "calm"      // 不急
  | "urgent"    // 急
  | "critical"  // 急死了
  | "overdue"   // 逾期（熄灭焦木）
  | "review"    // 待验收（AI 任务提交验收后余烬冒青烟）
  | "watering"  // 浇水灭火过渡（瞬态）
  | "done";     // 完成（绿芽小花）

export type TodoStatus = "doing" | "waiting_you" | "review" | "done";

export interface TaskSource {
  agent: string;
  sessionId?: string;
  cwd?: string;
}

export interface ReviewSubmission {
  summary: string;
  evidence?: string;
}

export interface TodoItem {
  id: string;
  title: string;
  /** 一级任务必填截止时间（毫秒时间戳）；二级子任务固定无截止时间。 */
  deadline?: number | null;
  completed: boolean;
  /** 完成时间（毫秒时间戳），供每日木堆判断绿芽归属。 */
  completedAt?: number;
  /** 手动关闭的木头保存在本地，之后不再出现在木堆。 */
  dismissed?: boolean;
  /** 父任务 ID；为空代表一级木头/柴堆，非空代表二级细柴（最多两层）。 */
  parentId?: string | null;
  /** 任务流转状态 */
  status?: TodoStatus;
  /** 创建者归属："me" | "codex" | "antigravity" */
  owner?: string;
  /** 同级排序序号 */
  order?: number;
  /** AI 创建来源元数据 */
  source?: TaskSource;
  /** AI 提交的验收摘要与证据 */
  review?: ReviewSubmission;
  createdAt?: number;
}

export const STATE_LABELS: Record<WoodState, string> = {
  calm: "不急",
  urgent: "急",
  critical: "急死了",
  overdue: "灰烬",
  review: "待验收",
  watering: "浇水中",
  done: "DONE",
};

/** 紧迫度阈值（可按个人习惯调整） */
export const URGENCY_THRESHOLDS = {
  criticalMs: 2 * 60 * 60 * 1000,   // <= 2 小时：急死了
  urgentMs: 24 * 60 * 60 * 1000,    // <= 24 小时：急
};

export function isAiOwner(owner?: string | null): boolean {
  if (!owner) return false;
  const normalized = owner.trim().toLowerCase();
  return normalized.length > 0 && normalized !== "me";
}

export function formatOwnerBadge(owner?: string | null): string | null {
  if (!isAiOwner(owner)) return null;
  const normalized = owner!.trim().toLowerCase();
  if (normalized === "codex") return "CODEX";
  if (normalized === "antigravity") return "AGY";
  return normalized.toUpperCase().slice(0, 6);
}

/** 根据当前时间计算事项的紧迫度或验收状态 */
export function getTodoState(
  item: Pick<TodoItem, "completed" | "deadline" | "status">,
  now: number = Date.now(),
): Exclude<WoodState, "watering"> {
  if (item.completed) return "done";
  if (item.status === "review") return "review";
  if (item.deadline == null) return "calm";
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
    const aDeadline = a.deadline ?? Number.MAX_SAFE_INTEGER;
    const bDeadline = b.deadline ?? Number.MAX_SAFE_INTEGER;
    if (aDeadline !== bDeadline) return aDeadline - bDeadline;
    return (a.order ?? 0) - (b.order ?? 0);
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
