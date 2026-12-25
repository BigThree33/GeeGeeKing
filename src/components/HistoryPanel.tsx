import {
  type TodoItem,
  formatDeadline,
  formatOwnerBadge,
  isSameLocalDay,
} from "../utils/urgency";

interface HistoryPanelProps {
  todos: TodoItem[];
  now: number;
  isSaving: boolean;
  onRestore: (todo: TodoItem) => Promise<boolean>;
  onUncomplete: (todo: TodoItem) => Promise<boolean>;
  onDelete: (todo: TodoItem) => Promise<boolean>;
  onClose: () => void;
}

export function HistoryPanel({
  todos,
  now,
  isSaving,
  onRestore,
  onUncomplete,
  onDelete,
  onClose,
}: HistoryPanelProps) {
  const byId = new Map(todos.map((t) => [t.id, t]));
  const childCountByParent = new Map<string, number>();
  for (const item of todos) {
    if (item.parentId) {
      childCountByParent.set(
        item.parentId,
        (childCountByParent.get(item.parentId) ?? 0) + 1,
      );
    }
  }

  // 一级任务归档列表 + 单独被移除但父任务未归档的细柴
  const archivedTodos = [...todos]
    .filter((todo) => {
      if (todo.parentId) {
        const parent = byId.get(todo.parentId);
        return Boolean(todo.dismissed && (!parent || !parent.dismissed));
      }
      if (todo.dismissed) return true;
      if (!todo.completed) return false;
      return todo.completedAt === undefined || !isSameLocalDay(todo.completedAt, now);
    })
    .sort(
      (a, b) =>
        (b.completedAt ?? b.deadline ?? 0) - (a.completedAt ?? a.deadline ?? 0),
    );

  const todayCompletedTodos = [...todos]
    .filter(
      (todo) =>
        !todo.parentId &&
        !todo.dismissed &&
        todo.completed &&
        todo.completedAt !== undefined &&
        isSameLocalDay(todo.completedAt, now),
    )
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));

  function renderSubMeta(todo: TodoItem, suffix: string): string {
    if (todo.parentId) {
      const parent = byId.get(todo.parentId);
      return parent ? `细柴 · 所属「${parent.title}」 · ${suffix}` : `细柴 · ${suffix}`;
    }
    const childCount = childCountByParent.get(todo.id) ?? 0;
    const childNote = childCount > 0 ? ` · 含 ${childCount} 根细柴` : "";
    const dl = todo.deadline != null ? `截止 ${formatDeadline(todo.deadline, now)}` : "无截止时间";
    return `${dl}${childNote} · ${suffix}`;
  }

  function renderRowTitle(todo: TodoItem) {
    const ownerBadge = formatOwnerBadge(todo.owner);
    return (
      <span className="history-title">
        {ownerBadge && (
          <span className="ai-chip inline" data-owner={todo.owner?.toLowerCase()}>
            {ownerBadge}
          </span>
        )}
        {todo.title}
      </span>
    );
  }

  return (
    <section className="history-panel" aria-label="历史与已收起待办">
      <div className="history-panel-content">
        <div className="history-header">
          <span>历史木堆（共 {archivedTodos.length + todayCompletedTodos.length} 条）</span>
          <button type="button" className="link-button" onClick={onClose}>
            返回木堆
          </button>
        </div>

        {todayCompletedTodos.length > 0 && (
          <div className="history-group">
            <h2>今日已完成（{todayCompletedTodos.length}）</h2>
            <ul className="history-list">
              {todayCompletedTodos.map((todo) => (
                <li className="history-row" key={todo.id}>
                  <div className="history-meta">
                    {renderRowTitle(todo)}
                    <span className="history-sub">{renderSubMeta(todo, "已浇灭")}</span>
                  </div>
                  <div className="history-actions">
                    <button
                      type="button"
                      className="preset-chip"
                      disabled={isSaving}
                      onClick={() => void onUncomplete(todo)}
                    >
                      重燃
                    </button>
                    <button
                      type="button"
                      className="preset-chip danger"
                      disabled={isSaving}
                      aria-label={`彻底删除：${todo.title}`}
                      onClick={() => void onDelete(todo)}
                    >
                      彻底删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="history-group">
          <h2>已收起与往日记录（{archivedTodos.length}）</h2>
          {archivedTodos.length === 0 ? (
            <p className="message">暂无已收起或往日历史记录。</p>
          ) : (
            <ul className="history-list">
              {archivedTodos.map((todo) => (
                <li className="history-row" key={todo.id}>
                  <div className="history-meta">
                    {renderRowTitle(todo)}
                    <span className="history-sub">
                      {renderSubMeta(todo, todo.completed ? "已完成" : "未完成已收起")}
                    </span>
                  </div>
                  <div className="history-actions">
                    <button
                      type="button"
                      className="preset-chip"
                      disabled={isSaving}
                      onClick={() =>
                        void (todo.completed ? onUncomplete(todo) : onRestore(todo))
                      }
                    >
                      {todo.completed ? "重燃" : "放回"}
                    </button>
                    <button
                      type="button"
                      className="preset-chip danger"
                      disabled={isSaving}
                      aria-label={`彻底删除：${todo.title}`}
                      onClick={() => void onDelete(todo)}
                    >
                      彻底删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
