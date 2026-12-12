export type QuickPresetId = "1h" | "3h" | "today" | "tomorrow" | "custom";

export interface QuickPreset {
  id: Exclude<QuickPresetId, "custom">;
  label: string;
  deadline: number;
}

export interface ParsedQuickTodo {
  /** 去除时间片段后的事项标题 */
  title: string;
  /** 从文本中解析出的截止时间；未匹配时为 null */
  deadline: number | null;
  /** 被识别的原始时间片段，用于界面预览 */
  matchedText: string | null;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function buildLocalDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day ||
    d.getHours() !== hour ||
    d.getMinutes() !== minute
  ) {
    return null;
  }
  return d.getTime();
}

function parseClockToken(
  token: string,
  period?: string,
): { hour: number; minute: number } | null {
  let hour: number;
  let minute = 0;

  const colonMatch = token.match(/^(\d{1,2})[:：](\d{2})$/);
  if (colonMatch) {
    hour = Number(colonMatch[1]);
    minute = Number(colonMatch[2]);
  } else {
    const cnMatch = token.match(/^(\d{1,2})点(?:(半)|(\d{1,2})分?)?$/);
    if (!cnMatch) return null;
    hour = Number(cnMatch[1]);
    if (cnMatch[2] === "半") {
      minute = 30;
    } else if (cnMatch[3] !== undefined) {
      minute = Number(cnMatch[3]);
    }
  }

  if (minute < 0 || minute > 59) return null;

  if (period) {
    if ((period === "下午" || period === "傍晚" || period === "晚上" || period === "今晚" || period === "明晚") && hour >= 1 && hour <= 11) {
      hour += 12;
    } else if (period === "中午" && hour >= 1 && hour <= 10) {
      hour += 12;
    } else if (period === "凌晨" && hour === 12) {
      hour = 0;
    }
  }

  if (hour < 0 || hour > 23) return null;
  return { hour, minute };
}

function addLocalDays(base: Date, days: number, hour: number, minute: number): number {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days, hour, minute, 0, 0);
  return d.getTime();
}

interface MatchCandidate {
  deadline: number;
  matchedText: string;
  remainder: string;
}

function cleanRemainder(text: string): string {
  return text.replace(/^[\s,，、:：-]+|[\s,，、:：-]+$/g, "").trim();
}

function tryRelative(raw: string, now: number): MatchCandidate | null {
  const patterns: Array<{
    regex: RegExp;
    compute: (match: RegExpMatchArray) => number | null;
  }> = [
    // 中文相对时间（句首或句尾）
    {
      regex: /^(半小时(?:以后|后)?)(?:\s+|$|(?=[\u4e00-\u9fa5A-Za-z]))/,
      compute: () => now + 30 * MINUTE_MS,
    },
    {
      regex: /\s+(半小时(?:以后|后)?)$/,
      compute: () => now + 30 * MINUTE_MS,
    },
    {
      regex: /^((\d+(?:\.\d+)?)\s*(分钟|分|小时|钟头|天)(?:以后|后))(?:\s+|$|(?=[\u4e00-\u9fa5A-Za-z]))/,
      compute: (m) => computeUnitOffset(now, Number(m[2]), m[3]),
    },
    {
      regex: /\s+((\d+(?:\.\d+)?)\s*(分钟|分|小时|钟头|天)(?:以后|后)?)$/,
      compute: (m) => computeUnitOffset(now, Number(m[2]), m[3]),
    },
    // 英文简写（要求小写且空白分隔，避免误匹配 3D建模 / 2M带宽）
    {
      regex: /^((\d+(?:\.\d+)?)(min|m|hr|h|d))(?:\s+|$)/,
      compute: (m) => computeUnitOffset(now, Number(m[2]), m[3]),
    },
    {
      regex: /\s+((\d+(?:\.\d+)?)(min|m|hr|h|d))$/,
      compute: (m) => computeUnitOffset(now, Number(m[2]), m[3]),
    },
  ];

  for (const { regex, compute } of patterns) {
    const match = raw.match(regex);
    if (!match) continue;
    const deadline = compute(match);
    if (deadline === null || !Number.isFinite(deadline) || deadline <= now) continue;
    const matchedText = match[1];
    const remainder = cleanRemainder(raw.replace(regex, ""));
    return { deadline, matchedText, remainder };
  }
  return null;
}

function computeUnitOffset(now: number, value: number, unit: string): number | null {
  if (!Number.isFinite(value) || value <= 0 || value > 3650) return null;
  let ms = 0;
  if (unit === "分钟" || unit === "分" || unit === "m" || unit === "min") {
    ms = value * MINUTE_MS;
  } else if (unit === "小时" || unit === "钟头" || unit === "h" || unit === "hr") {
    ms = value * HOUR_MS;
  } else if (unit === "天" || unit === "d") {
    ms = value * DAY_MS;
  } else {
    return null;
  }
  return Math.round(now + ms);
}

function tryExplicitDate(raw: string, now: number): MatchCandidate | null {
  const datePart =
    "(?:(\\d{4})[-/年])?(\\d{1,2})[-/月](\\d{1,2})[日号]?(?:\\s*(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上)?\\s*(\\d{1,2}(?:[:：]\\d{2}|点(?:半|\\d{1,2}分?)?)))?";
  const startRe = new RegExp(`^(${datePart})(?:\\s+|$|(?=[\\u4e00-\\u9fa5A-Za-z]))`);
  const endRe = new RegExp(`\\s+(${datePart})$`);

  for (const regex of [startRe, endRe]) {
    const match = raw.match(regex);
    if (!match) continue;
    const full = match[1];
    const yearStr = match[2];
    const month = Number(match[3]);
    const day = Number(match[4]);
    const period = match[5];
    const clockStr = match[6];

    // 避免纯数字短横线如 "1-2" 在无时钟和无汉字日期后缀时被误识别。
    if (!yearStr && !clockStr && !/[月日号]/.test(full)) continue;

    let hour = 18;
    let minute = 0;
    if (clockStr) {
      const parsedClock = parseClockToken(clockStr, period);
      if (!parsedClock) continue;
      hour = parsedClock.hour;
      minute = parsedClock.minute;
    }

    const base = new Date(now);
    let year = yearStr ? Number(yearStr) : base.getFullYear();
    let ts = buildLocalDate(year, month, day, hour, minute);
    if (ts === null) continue;

    if (!yearStr && ts <= now) {
      year += 1;
      ts = buildLocalDate(year, month, day, hour, minute);
      if (ts === null) continue;
    }
    if (ts <= now) continue;

    return {
      deadline: ts,
      matchedText: full,
      remainder: cleanRemainder(raw.replace(regex, "")),
    };
  }
  return null;
}

function tryDayKeyword(raw: string, now: number): MatchCandidate | null {
  const dayPart =
    "(今天|今日|今早|今晚|明天|明日|明早|明晚|后天|大后天)(?:\\s*(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上))?(?:\\s*(\\d{1,2}(?:[:：]\\d{2}|点(?:半|\\d{1,2}分?)?)))?";
  const startRe = new RegExp(`^(${dayPart})(?:\\s+|$|(?=[\\u4e00-\\u9fa5A-Za-z]))`);
  const endRe = new RegExp(`\\s+(${dayPart})$`);

  const base = new Date(now);

  for (const regex of [startRe, endRe]) {
    const match = raw.match(regex);
    if (!match) continue;
    const full = match[1];
    const dayWord = match[2];
    const subPeriod = match[3];
    const clockStr = match[4];

    let dayOffset = 0;
    let defaultHour = 18;
    let defaultMinute = 0;
    let impliedPeriod: string | undefined = subPeriod;

    switch (dayWord) {
      case "今天":
      case "今日":
        dayOffset = 0;
        defaultHour = base.getHours() >= 18 ? 23 : 18;
        break;
      case "今早":
        dayOffset = 0;
        defaultHour = 9;
        impliedPeriod ??= "早上";
        break;
      case "今晚":
        dayOffset = 0;
        defaultHour = base.getHours() >= 22 ? 23 : 22;
        defaultMinute = base.getHours() >= 22 ? 30 : 0;
        impliedPeriod ??= "今晚";
        break;
      case "明天":
      case "明日":
        dayOffset = 1;
        defaultHour = 18;
        break;
      case "明早":
        dayOffset = 1;
        defaultHour = 9;
        impliedPeriod ??= "早上";
        break;
      case "明晚":
        dayOffset = 1;
        defaultHour = 20;
        impliedPeriod ??= "明晚";
        break;
      case "后天":
        dayOffset = 2;
        defaultHour = 18;
        break;
      case "大后天":
        dayOffset = 3;
        defaultHour = 18;
        break;
      default:
        continue;
    }

    let hour = defaultHour;
    let minute = defaultMinute;
    if (clockStr) {
      const parsedClock = parseClockToken(clockStr, impliedPeriod);
      if (!parsedClock) continue;
      hour = parsedClock.hour;
      minute = parsedClock.minute;
    }

    const ts = addLocalDays(base, dayOffset, hour, minute);
    if (ts <= now) continue;

    return {
      deadline: ts,
      matchedText: full,
      remainder: cleanRemainder(raw.replace(regex, "")),
    };
  }
  return null;
}

function tryClockOnly(raw: string, now: number): MatchCandidate | null {
  const clockPart =
    "(?:(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上)\\s*)?(\\d{1,2}(?:[:：]\\d{2}|点(?:半|\\d{1,2}分?)?))";
  const startRe = new RegExp(`^(${clockPart})(?:\\s+|$|(?=[\\u4e00-\\u9fa5A-Za-z]))`);
  const endRe = new RegExp(`\\s+(${clockPart})$`);

  const base = new Date(now);

  for (const regex of [startRe, endRe]) {
    const match = raw.match(regex);
    if (!match) continue;
    const full = match[1];
    const period = match[2];
    const clockStr = match[3];

    const parsedClock = parseClockToken(clockStr, period);
    if (!parsedClock) continue;

    let ts = addLocalDays(base, 0, parsedClock.hour, parsedClock.minute);
    if (ts <= now) {
      ts = addLocalDays(base, 1, parsedClock.hour, parsedClock.minute);
    }

    return {
      deadline: ts,
      matchedText: full,
      remainder: cleanRemainder(raw.replace(regex, "")),
    };
  }
  return null;
}

/**
 * 从单行快速输入中提取自然语言时间表达式。
 * 未匹配时间时原样返回标题与 null 截止时间，交由预设按钮兜底。
 */
export function parseQuickTodo(rawInput: string, now: number = Date.now()): ParsedQuickTodo {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { title: "", deadline: null, matchedText: null };
  }

  const candidate =
    tryRelative(trimmed, now) ??
    tryExplicitDate(trimmed, now) ??
    tryDayKeyword(trimmed, now) ??
    tryClockOnly(trimmed, now);

  if (!candidate) {
    return { title: trimmed, deadline: null, matchedText: null };
  }

  return {
    title: candidate.remainder,
    deadline: candidate.deadline,
    matchedText: candidate.matchedText,
  };
}

/** 生成当前时刻下全部有效的快捷时间预设 */
export function getQuickPresets(now: number = Date.now()): QuickPreset[] {
  const base = new Date(now);
  const today18 = addLocalDays(base, 0, 18, 0);
  const today23 = addLocalDays(base, 0, 23, 0);
  const tomorrow18 = addLocalDays(base, 1, 18, 0);

  let todayOption: QuickPreset;
  if (today18 - now > 15 * MINUTE_MS) {
    todayOption = { id: "today", label: "今天18点", deadline: today18 };
  } else if (today23 - now > 15 * MINUTE_MS) {
    todayOption = { id: "today", label: "今晚23点", deadline: today23 };
  } else {
    todayOption = { id: "today", label: "+2小时", deadline: now + 2 * HOUR_MS };
  }

  return [
    { id: "1h", label: "+1小时", deadline: now + HOUR_MS },
    { id: "3h", label: "+3小时", deadline: now + 3 * HOUR_MS },
    todayOption,
    { id: "tomorrow", label: "明天18点", deadline: tomorrow18 },
  ];
}

export function resolvePresetDeadline(
  presetId: Exclude<QuickPresetId, "custom">,
  now: number = Date.now(),
): number {
  const presets = getQuickPresets(now);
  return presets.find((preset) => preset.id === presetId)?.deadline ?? now + 2 * HOUR_MS;
}

/** 转为 datetime-local 输入框所需的 YYYY-MM-DDTHH:mm 本机时间格式 */
export function toDateTimeLocalValue(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
