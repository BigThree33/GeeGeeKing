import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { QuickAddBar } from "./QuickAddBar";
import { type TodoItem, isSameLocalDay } from "./utils/urgency";
import { preloadWoodSprites, WoodTodo } from "./WoodTodo";

type TodoChange =
  | { kind: "add"; id: string; title: string; deadline: number }
  | { kind: "complete"; id: string }
  | { kind: "dismiss"; id: string };

const QUICK_ADD_EVENT = "geegeeking://quick-add";

export default function App() {
  // 加载完成前保持空值，防止读取失败被误认为没有待办。
  const [todos, setTodos] = useState<TodoItem[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // 同时使用 ref 与 state 拦截同帧重复提交与并发覆盖。
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [wateringIds, setWateringIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddFocusToken, setQuickAddFocusToken] = useState(0);
  const [globalShortcut, setGlobalShortcut] = useState<string | null>(null);
  const [isPinned, setIsPinned] = useState(true);
  const [isChangingPin, setIsChangingPin] = useState(false);
  // 用一个时钟刷新紧迫度和日期，恢复窗口焦点时立即更新。
  const [now, setNow] = useState(Date.now);

  const openQuickAdd = useCallback(() => {
    setError("");
    setIsQuickAddOpen(true);
    setQuickAddFocusToken((token) => token + 1);
  }, []);

  async function loadTodos() {
    setIsLoading(true);
    setError("");
    try {
      const loaded = await invoke<TodoItem[]>("list_todos");
      setTodos(loaded);
      const current = Date.now();
      const hasVisible = loaded.some(
        (todo) =>
          !todo.dismissed &&
          (!todo.completed ||
            (todo.completedAt !== undefined && isSameLocalDay(todo.completedAt, current))),
      );
      if (!hasVisible) {
        setIsQuickAddOpen(true);
        setQuickAddFocusToken((token) => token + 1);
      }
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

    void invoke<string | null>("get_quick_add_shortcut")
      .then((shortcut) => setGlobalShortcut(shortcut))
      .catch(() => {});

    const refreshNow = () => setNow(Date.now());
    const timer = window.setInterval(refreshNow, 1_000);
    window.addEventListener("focus", refreshNow);

    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        openQuickAdd();
        return;
      }
      const target = event.target as HTMLElement | null;
      const isEditingField =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (!isEditingField && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "/" || event.key.toLowerCase() === "n") {
          event.preventDefault();
          openQuickAdd();
        }
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);

    let unlistenQuickAdd: (() => void) | undefined;
    let isDisposed = false;
    void listen(QUICK_ADD_EVENT, () => {
      setNow(Date.now());
      openQuickAdd();
    })
      .then((unlisten) => {
        if (isDisposed) {
          unlisten();
        } else {
          unlistenQuickAdd = unlisten;
        }
      })
      .catch(() => {});

    return () => {
      isDisposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("keydown", handleGlobalKeyDown);
      unlistenQuickAdd?.();
    };
  }, [openQuickAdd]);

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

  async function togglePin() {
    if (isChangingPin) return;
    const nextPinned = !isPinned;
    setIsChangingPin(true);
    try {
      const applied = await invoke<boolean>("set_window_pin", { pinned: nextPinned });
      setIsPinned(applied);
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
    .sort((a, b) => a.deadline - b.deadline);

  const quickAddButtonTitle = globalShortcut
    ? `快速新增待办（全局 ${globalShortcut} / 窗口内 Ctrl+N）`
    : "快速新增待办（Ctrl+N）";

  return (
    <main className="app">
      <header className="app-header">
        <h1>待办木堆</h1>
        <div className="header-actions">
          <button
            className="header-button primary"
            type="button"
            aria-expanded={isQuickAddOpen}
            title={quickAddButtonTitle}
            onClick={() => {
              if (isQuickAddOpen) {
                setIsQuickAddOpen(false);
                setError("");
              } else {
                openQuickAdd();
              }
            }}
          >
            {isQuickAddOpen ? "收起" : "+ 添柴"}
          </button>
          <button
            className="pin-button"
            type="button"
            aria-pressed={isPinned}
            disabled={isChangingPin}
            onClick={togglePin}
          >
            置顶
          </button>
        </div>
      </header>

      <QuickAddBar
        isOpen={isQuickAddOpen}
        focusToken={quickAddFocusToken}
        now={now}
        disabled={todos === null || isSaving}
        globalShortcut={globalShortcut}
        onSubmitTodo={(cleanTitle, deadline) =>
          saveChange({ kind: "add", id: crypto.randomUUID(), title: cleanTitle, deadline })
        }
        onError={setError}
        onClearError={() => {
          if (error) setError("");
        }}
        onClose={() => setIsQuickAddOpen(false)}
      />

      {error && <p className="message error" role="alert">{error}</p>}

      <section className="todo-list" aria-label="待办列表" aria-busy={isLoading}>
        <div className="todo-list-content">
          {isLoading && <p className="message" role="status">正在读取待办…</p>}
          {!isLoading && todos === null && (
            <button className="retry-button" type="button" onClick={loadTodos}>重新读取</button>
          )}
          {visibleTodos?.length === 0 && (
            <p className="message">
              今天的木堆是空的，按 {globalShortcut ?? "Ctrl+N"} 添一根木头吧。
            </p>
          )}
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
