export interface CalendarCell {
  year: number;
  month: number; // 0-based (0..11)
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isPastDay: boolean;
}

export const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

export function isSameDayParts(
  ts: number,
  year: number,
  month: number,
  day: number,
): boolean {
  const d = new Date(ts);
  return d.getFullYear() === year && d.getMonth() === month && d.getDate() === day;
}

/** 生成周一为起始的 6x7 日历网格（42 格），保证切月时面板高度稳定不跳动 */
export function buildMonthGrid(year: number, month: number, now: number): CalendarCell[] {
  const todayStart = startOfLocalDay(now);
  const firstDay = new Date(year, month, 1);
  // JS getDay(): 0=周日, 1=周一 ... 6=周六 -> 转为周一为 0
  const leadingEmpty = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, month, 1 - leadingEmpty);

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i,
      0,
      0,
      0,
      0,
    );
    const cellStart = cellDate.getTime();
    cells.push({
      year: cellDate.getFullYear(),
      month: cellDate.getMonth(),
      day: cellDate.getDate(),
      inCurrentMonth: cellDate.getFullYear() === year && cellDate.getMonth() === month,
      isToday: cellStart === todayStart,
      isPastDay: cellStart < todayStart,
    });
  }
  return cells;
}

/** 向上取整到下一个 15 分钟刻度，确保选中“今天”时时间自动落在未来 */
export function nextQuarterHour(now: number): number {
  const step = 15 * 60_000;
  return Math.ceil((now + 60_000) / step) * step;
}

/** 切换日期后保留原有时分；若落到今天且早于当前时刻，自动顺延到下一个 15 分钟刻度 */
export function applySelectedDay(
  currentTs: number,
  year: number,
  month: number,
  day: number,
  now: number,
): number {
  const prev = new Date(currentTs);
  const candidate = new Date(year, month, day, prev.getHours(), prev.getMinutes(), 0, 0).getTime();
  if (candidate <= now && startOfLocalDay(candidate) === startOfLocalDay(now)) {
    return nextQuarterHour(now);
  }
  return candidate;
}

/** 修改小时或分钟（支持步进循环 0..23 / 0..59） */
export function setLocalTimeParts(ts: number, hour: number, minute: number): number {
  const d = new Date(ts);
  const wrappedHour = ((hour % 24) + 24) % 24;
  const wrappedMinute = ((minute % 60) + 60) % 60;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), wrappedHour, wrappedMinute, 0, 0).getTime();
}
