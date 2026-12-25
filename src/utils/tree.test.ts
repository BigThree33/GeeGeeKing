import { describe, expect, it } from "vitest";
import { buildVisibleTodoGroups } from "./tree";
import { type TodoItem } from "./urgency";

describe("buildVisibleTodoGroups", () => {
  const now = new Date(2026, 11, 25, 14, 0, 0).getTime();

  it("keeps completed children scoped at the bottom of their own parent pile instead of global bottom", () => {
    const todos: TodoItem[] = [
      {
        id: "pile-early",
        title: "还原 Figma 首页",
        deadline: now + 3_600_000,
        completed: false,
        owner: "codex",
      },
      {
        id: "c-done",
        title: "已完成步骤",
        parentId: "pile-early",
        completed: true,
        completedAt: now - 86_400_000, // 即使跨天完成，只要父柴堆仍在燃烧就继续留在柴堆底部
        owner: "codex",
        order: 0,
      },
      {
        id: "c-doing",
        title: "进行中步骤",
        parentId: "pile-early",
        completed: false,
        owner: "codex",
        order: 1,
      },
      {
        id: "c-spark",
        title: "请提供字体授权",
        parentId: "pile-early",
        completed: false,
        owner: "me",
        order: 2,
      },
      {
        id: "standalone-late",
        title: "独立木头",
        deadline: now + 7_200_000,
        completed: false,
        owner: "me",
      },
      {
        id: "root-done-today",
        title: "今日完成的一级木头",
        deadline: now - 1_000,
        completed: true,
        completedAt: now - 500,
        owner: "me",
      },
    ];

    const groups = buildVisibleTodoGroups(todos, now, new Set());
    expect(groups.map((g) => g.root.id)).toEqual([
      "pile-early",
      "standalone-late",
      "root-done-today",
    ]);

    const pile = groups[0];
    expect(pile.totalChildren).toBe(3);
    expect(pile.doneChildren).toBe(1);
    expect(pile.hasUserSpark).toBe(true);
    // 火种置顶 -> 未完成步骤 -> 已完成步骤沉在所属柴堆底部
    expect(pile.children.map((c) => c.id)).toEqual(["c-spark", "c-doing", "c-done"]);
  });

  it("keeps newly completed child in place while watering animation is active", () => {
    const todos: TodoItem[] = [
      { id: "p1", title: "大任务", deadline: now + 3_600_000, completed: false },
      { id: "c1", title: "刚浇灭", parentId: "p1", completed: true, order: 0 },
      { id: "c2", title: "未完成", parentId: "p1", completed: false, order: 1 },
    ];

    const duringWatering = buildVisibleTodoGroups(todos, now, new Set(["c1"]));
    expect(duringWatering[0].children.map((c) => c.id)).toEqual(["c1", "c2"]);

    const afterWatering = buildVisibleTodoGroups(todos, now, new Set());
    expect(afterWatering[0].children.map((c) => c.id)).toEqual(["c2", "c1"]);
  });
});
