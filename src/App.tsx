import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type TodoItem, isSameLocalDay } from "./utils/urgency";
import { preloadWoodSprites, WoodTodo } from "./WoodTodo";

type TodoChange =
  | { kind: "add"; id: string; title: string; deadline: number }
  | { kind: "complete"; id: string }
  | { kind: "dismiss"; id: string };

export default function App() {
  // 加载完成前保持空值，防止读取失败被误认为没有待办。
  const [todos, setTodos] = useState<TodoItem[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // 同时使用 ref 与 state 拦截同帧重复提交与并发覆盖。
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [wateringIds, setWateringIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [deadlineInput, setDeadlineInput] = useState("");
  const [isPinned, setIsPinned] = useState(true);
  const [isChangingPin, setIsChangingPin] = useState(false);
  // 用一个时钟刷新紧迫度和日期，恢复窗口焦点时立即更新。
  const [now, setNow] = useState(Date.now);

  async function loadTodos() {
    setIsLoading(true);
    setError("");
    try {
      setTodos(await invoke<TodoItem[]>("list_todos"));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    preloadWoodSprites();
    void loadTodos();
    void getCurrentWindow()
      .isAlwaysOnTop()
      .then((pinned) => setIsPinned(pinned))
      .catch(() => {});

    const refreshNow = () => setNow(Date.now());
    const timer = window.setInterval(refreshNow, 1_000);
    window.addEventListener("focus", refreshNow);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshNow);
    };
  }, []);

  async function saveChange(change: TodoChange) {
    if (savingRef.current) return false;
    savingRef.current = true;
    setIsSaving(true);
    setError("");
    try {
      const updated = await invoke<TodoItem[]>("update_todos", { change });
      setTodos(updated);
      // 与 setTodos 同一同步批次切入浇水态，避免先闪一帧 done 雪碧图。
      if (change.kind === "complete") {
        setWateringIds((prev) => {
          const next = new Set(prev);
          next.add(change.id);
          return next;
        });
      }
      // 保存可能跨过午夜，同步日期，避免刚完成的木头短暂消失。
      setNow(Date.now());
      return true;
    } catch (reason) {
      setError(String(reason));
      return false;
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }

  const finishWatering = useCallback((id: string) => {
    setWateringIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  async function addTodo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("请输入事项名称");
      return;
    }

    const deadline = new Date(deadlineInput).getTime();
    if (!Number.isFinite(deadline) || deadline <= Date.now()) {
      setError("请选择晚于当前时间的截止时间");
      return;
    }

    if (await saveChange({ kind: "add", id: crypto.randomUUID(), title: cleanTitle, deadline })) {
      setTitle("");
      setDeadlineInput("");
    }
  }

  async function togglePin() {
    if (isChangingPin) return;
    const nextPinned = !isPinned;
    setIsChangingPin(true);
    try {
      await getCurrentWindow().setAlwaysOnTop(nextPinned);
      setIsPinned(nextPinned);
    } catch {
      setError("窗口置顶切换失败");
    } finally {
      setIsChangingPin(false);
    }
  }

  // 按本机日期判断绿芽归属，旧版缺少完成时间的记录归入历史。
  const visibleTodos = todos
    ?.filter((todo) => {
      if (todo.dismissed) return false;
      if (!todo.completed) return true;
      return todo.completedAt !== undefined && isSameLocalDay(todo.completedAt, now);
    })
    // 统一按截止时间排序，浇水和完成时保留木头的位置。
    .sort((a, b) => a.deadline - b.deadline);

  return (
    <main className="app">
      <header className="app-header">
        <h1>待办木堆</h1>
        <button
          className="pin-button"
          type="button"
          aria-pressed={isPinned}
          disabled={isChangingPin}
          onClick={togglePin}
        >
          置顶
        </button>
      </header>

      <form className="todo-form" onSubmit={addTodo}>
        <fieldset disabled={todos === null || isSaving}>
          <label htmlFor="todo-title">事项名称</label>
          <input
            id="todo-title"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError("");
            }}
            placeholder="接下来要做什么？"
            required
            autoComplete="off"
          />
          <label htmlFor="todo-deadline">截止时间</label>
          <div className="deadline-field">
            <input
              id="todo-deadline"
              type="datetime-local"
              value={deadlineInput}
              onChange={(event) => {
                setDeadlineInput(event.target.value);
                if (error) setError("");
              }}
              required
            />
            <button className="add-button" type="submit">新增</button>
          </div>
        </fieldset>
      </form>

      {error && <p className="message error" role="alert">{error}</p>}

      <section className="todo-list" aria-label="待办列表" aria-busy={isLoading}>
        <div className="todo-list-content">
          {isLoading && <p className="message" role="status">正在读取待办…</p>}
          {!isLoading && todos === null && (
            <button className="retry-button" type="button" onClick={loadTodos}>重新读取</button>
          )}
          {visibleTodos?.length === 0 && <p className="message">今天的木堆是空的，添加一条待办吧。</p>}
          {visibleTodos && visibleTodos.length > 0 && (
            <ul className="wood-list">
              {visibleTodos.map((todo) => (
                <li className="wood-item" key={todo.id}>
                  <WoodTodo
                    todo={todo}
                    now={now}
                    isSaving={isSaving}
                    isWatering={wateringIds.has(todo.id)}
                    onComplete={(id) => saveChange({ kind: "complete", id })}
                    onWateringEnd={finishWatering}
                    onDismiss={(id) => saveChange({ kind: "dismiss", id })}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </main>
  );
}
