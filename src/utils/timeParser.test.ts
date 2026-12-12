import { describe, expect, it } from "vitest";
import { getQuickPresets, parseQuickTodo, toDateTimeLocalValue } from "./timeParser";

describe("parseQuickTodo", () => {
  // 2026-12-12 14:00:00 (local)
  const now = new Date(2026, 11, 12, 14, 0, 0, 0).getTime();

  it("leaves plain task titles untouched", () => {
    expect(parseQuickTodo("写周报", now)).toEqual({
      title: "写周报",
      deadline: null,
      matchedText: null,
    });
    expect(parseQuickTodo("学习3D建模", now)).toEqual({
      title: "学习3D建模",
      deadline: null,
      matchedText: null,
    });
    expect(parseQuickTodo("排查 1-2 号接口", now)).toEqual({
      title: "排查 1-2 号接口",
      deadline: null,
      matchedText: null,
    });
  });

  it("parses relative Chinese and shorthand durations", () => {
    expect(parseQuickTodo("30分钟后 关火", now)).toEqual({
      title: "关火",
      deadline: now + 30 * 60_000,
      matchedText: "30分钟后",
    });
    expect(parseQuickTodo("发版本 2h", now)).toEqual({
      title: "发版本",
      deadline: now + 2 * 3_600_000,
      matchedText: "2h",
    });
    expect(parseQuickTodo("半小时后 开会", now)).toEqual({
      title: "开会",
      deadline: now + 30 * 60_000,
      matchedText: "半小时后",
    });
    expect(parseQuickTodo("回复邮件 1.5小时", now)).toEqual({
      title: "回复邮件",
      deadline: now + 90 * 60_000,
      matchedText: "1.5小时",
    });
  });

  it("parses day keywords with optional periods and clocks", () => {
    expect(parseQuickTodo("今晚8点半 健身", now)).toEqual({
      title: "健身",
      deadline: new Date(2026, 11, 12, 20, 30, 0, 0).getTime(),
      matchedText: "今晚8点半",
    });
    expect(parseQuickTodo("开会 明天上午9点", now)).toEqual({
      title: "开会",
      deadline: new Date(2026, 11, 13, 9, 0, 0, 0).getTime(),
      matchedText: "明天上午9点",
    });
    expect(parseQuickTodo("后天 14:30 体检", now)).toEqual({
      title: "体检",
      deadline: new Date(2026, 11, 14, 14, 30, 0, 0).getTime(),
      matchedText: "后天 14:30",
    });
    expect(parseQuickTodo("明天买菜", now)).toEqual({
      title: "买菜",
      deadline: new Date(2026, 11, 13, 18, 0, 0, 0).getTime(),
      matchedText: "明天",
    });
  });

  it("parses clock-only times and rolls past clocks to tomorrow", () => {
    expect(parseQuickTodo("发周报 18：00", now)).toEqual({
      title: "发周报",
      deadline: new Date(2026, 11, 12, 18, 0, 0, 0).getTime(),
      matchedText: "18：00",
    });
    expect(parseQuickTodo("打卡 09:30", now)).toEqual({
      title: "打卡",
      deadline: new Date(2026, 11, 13, 9, 30, 0, 0).getTime(),
      matchedText: "09:30",
    });
    expect(parseQuickTodo("下午3点半 评审", now)).toEqual({
      title: "评审",
      deadline: new Date(2026, 11, 12, 15, 30, 0, 0).getTime(),
      matchedText: "下午3点半",
    });
  });

  it("parses explicit dates and rolls past month/day to next year", () => {
    expect(parseQuickTodo("12月15日 18:00 交总结", now)).toEqual({
      title: "交总结",
      deadline: new Date(2026, 11, 15, 18, 0, 0, 0).getTime(),
      matchedText: "12月15日 18:00",
    });
    expect(parseQuickTodo("续费 01-05 10:00", now)).toEqual({
      title: "续费",
      deadline: new Date(2027, 0, 5, 10, 0, 0, 0).getTime(),
      matchedText: "01-05 10:00",
    });
    expect(parseQuickTodo("2027-02-01 09:00 计划", now)).toEqual({
      title: "计划",
      deadline: new Date(2027, 1, 1, 9, 0, 0, 0).getTime(),
      matchedText: "2027-02-01 09:00",
    });
  });
});

describe("getQuickPresets and toDateTimeLocalValue", () => {
  it("adapts today preset label across daytime and late night", () => {
    const afternoon = new Date(2026, 11, 12, 14, 0, 0, 0).getTime();
    const evening = new Date(2026, 11, 12, 20, 0, 0, 0).getTime();
    const midnight = new Date(2026, 11, 12, 23, 50, 0, 0).getTime();

    expect(getQuickPresets(afternoon).find((p) => p.id === "today")?.label).toBe("今天18点");
    expect(getQuickPresets(evening).find((p) => p.id === "today")?.label).toBe("今晚23点");
    expect(getQuickPresets(midnight).find((p) => p.id === "today")?.label).toBe("+2小时");
  });

  it("formats local datetime input values", () => {
    const ts = new Date(2026, 11, 12, 9, 5, 0, 0).getTime();
    expect(toDateTimeLocalValue(ts)).toBe("2026-12-12T09:05");
  });
});
