import { type TodoItem, formatDeadline, isSameLocalDay } from "../utils/urgency";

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
  const archivedTodos = [...todos]
    .filter((todo) => {
      if (todo.dismissed) return true;
      if (!todo.completed) return false;
      return todo.completedAt === undefined || !isSameLocalDay(todo.completedAt, now);
    })
    .sort((a, b) => (b.completedAt ?? b.deadline) - (a.completedAt ?? a.deadline));

  const todayCompletedTodos = [...todos]
    .filter(
      (todo) =>
        !todo.dismissed &&
        todo.completed &&
        todo.completedAt !== undefined &&
        isSameLocalDay(todo.completedAt, now),
    )
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));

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
                    <span className="history-title">{todo.title}</span>
                    <span className="history-sub">
                      截止 {formatDeadline(todo.deadline, now)} · 已浇灭
                    </span>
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
                    <span className="history-title">{todo.title}</span>
                    <span className="history-sub">
                      截止 {formatDeadline(todo.deadline, now)} ·{" "}
                      {todo.completed ? "已完成" : "未完成已收起"}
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
