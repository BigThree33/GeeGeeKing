import {
  type TodoItem,
  isAiOwner,
  isSameLocalDay,
  sortVisibleTodos,
} from "./urgency";

export interface TodoGroup {
  root: TodoItem;
  children: TodoItem[];
  totalChildren: number;
  doneChildren: number;
  /** 是否存在待用户处理的火种子任务（AI 大任务下 owner === "me" 且未完成） */
  hasUserSpark: boolean;
}

/**
 * 组装可见的两层待办树：
 * 1. 一级任务按未完成优先、截止时间升序排列，当日已完成绿芽沉到一级列表底部；
 * 2. 二级子任务严格保留在所属父柴堆内部，绝不跳到全局列表底部；
 * 3. 同一柴堆内：未完成子任务在前（归属用户的火种排最前），已落定完成的子任务沉在该柴堆子列表底部。
 */
export function buildVisibleTodoGroups(
  todos: readonly TodoItem[],
  now: number,
  wateringIds: ReadonlySet<string>,
): TodoGroup[] {
  const rootCandidates = todos.filter((todo) => {
    if (todo.parentId) return false;
    if (todo.dismissed) return false;
    if (!todo.completed || wateringIds.has(todo.id)) return true;
    return todo.completedAt !== undefined && isSameLocalDay(todo.completedAt, now);
  });

  const sortedRoots = sortVisibleTodos(rootCandidates, wateringIds);
  const childrenByParent = new Map<string, TodoItem[]>();

  for (const item of todos) {
    if (!item.parentId || item.dismissed) continue;
    const bucket = childrenByParent.get(item.parentId);
    if (bucket) {
      bucket.push(item);
    } else {
      childrenByParent.set(item.parentId, [item]);
    }
  }

  return sortedRoots.map((root) => {
    const rawChildren = childrenByParent.get(root.id) ?? [];
    const rootIsAi = isAiOwner(root.owner);

    const sortedChildren = [...rawChildren].sort((a, b) => {
      const aSettledDone = a.completed && !wateringIds.has(a.id);
      const bSettledDone = b.completed && !wateringIds.has(b.id);
      if (aSettledDone !== bSettledDone) return aSettledDone ? 1 : -1;

      if (!aSettledDone && !bSettledDone && rootIsAi) {
        const aIsSpark = !isAiOwner(a.owner);
        const bIsSpark = !isAiOwner(b.owner);
        if (aIsSpark !== bIsSpark) return aIsSpark ? -1 : 1;
      }

      const orderDiff = (a.order ?? 0) - (b.order ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return (a.createdAt ?? 0) - (b.createdAt ?? 0);
    });

    const doneChildren = sortedChildren.filter((c) => c.completed).length;
    const hasUserSpark =
      rootIsAi &&
      sortedChildren.some((c) => !c.completed && !isAiOwner(c.owner));

    return {
      root,
      children: sortedChildren,
      totalChildren: sortedChildren.length,
      doneChildren,
      hasUserSpark,
    };
  });
}
