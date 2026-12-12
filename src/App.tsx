import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { EditTodoBar } from "./EditTodoBar";
import { HistoryPanel } from "./HistoryPanel";
import { QuickAddBar } from "./QuickAddBar";
import { computeNextTickDelay } from "./utils/scheduler";
import {
  type TodoItem,
  getTodoState,
  isSameLocalDay,
  sortVisibleTodos,
} from "./utils/urgency";
import { preloadWoodSprites, WoodTodo } from "./WoodTodo";

type TodoChange =
  | { kind: "add"; id: string; title: string; deadline: number }
  | { kind: "edit"; id: string; title: string; deadline: number }
  | { kind: "complete"; id: string }
  | { kind: "uncomplete"; id: string }
  | { kind: "dismiss"; id: string }
  | { kind: "restore"; id: string }
  | { kind: "dismissMany"; ids: string[] }
  | { kind: "restoreMany"; ids: string[] };

interface ToastMessage {
  id: number;
  text: string;
  undo?: () => Promise<void>;
}

const QUICK_ADD_EVENT = "geegeeking://quick-add";
const FOCUS_GUARD_MS = 180;
const TOAST_DURATION_MS = 5_000;

function truncateLabel(text: string, max = 14): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export default function App() {
  // 加载完成前保持空值，防止读取失败被误认为没有待办。
  const [todos, setTodos] = useState<TodoItem[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // 同时使用 ref 与 state 拦截同帧重复提交与并发覆盖。
  const savingRef = useRef(false);
  const lastFocusAtRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const [wateringIds, setWateringIds] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddFocusToken, setQuickAddFocusToken] = useState(0);
  const [editingTodo, setEditingTodo] = useState<TodoItem | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [globalShortcut, setGlobalShortcut] = useState<string | null>(null);
  const [isPinned, setIsPinned] = useState(true);
  const [isChangingPin, setIsChangingPin] = useState(false);
  // 用一个时钟刷新紧迫度和日期，按状态切换点精准唤醒，窗口隐藏时暂停空转。
  const [now, setNow] = useState(Date.now);
  const [isDocumentHidden, setIsDocumentHidden] = useState(() => document.hidden);

  const showToast = useCallback((text: string, undo?: () => Promise<void>) => {
    setToast({ id: Date.now(), text, undo });
  }, []);

  const openQuickAdd = useCallback(() => {
    setError("");
    setIsHistoryOpen(false);
    setEditingTodo(null);
    setIsQuickAddOpen(true);
    setQuickAddFocusToken((token) => token + 1);
  }, []);

  const saveChange = useCallback(async (change: TodoChange) => {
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
      } else if (change.kind === "uncomplete") {
        setWateringIds((prev) => {
          if (!prev.has(change.id)) return prev;
          const next = new Set(prev);
          next.delete(change.id);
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
    if (!toast) return;
    const duration = toast.undo ? TOAST_DURATION_MS : 2_200;
    const timer = window.setTimeout(() => setToast(null), duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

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
    const handleWindowFocus = () => {
      lastFocusAtRef.current = Date.now();
      refreshNow();
    };
    const handleVisibilityChange = () => {
      setIsDocumentHidden(document.hidden);
      if (!document.hidden) {
        refreshNow();
      }
    };
    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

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
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unlistenQuickAdd?.();
    };
  }, [openQuickAdd]);

  useEffect(() => {
    if (isDocumentHidden) return;
    const isFormOpen = (isQuickAddOpen || editingTodo !== null) && !isHistoryOpen;
    const delay = computeNextTickDelay(todos, now, isFormOpen);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [editingTodo, isDocumentHidden, isHistoryOpen, isQuickAddOpen, now, todos]);

  useEffect(() => {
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

      if (!isEditingField && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        if (toast?.undo) {
          event.preventDefault();
          const undoAction = toast.undo;
          setToast(null);
          void undoAction();
        }
        return;
      }

      if (event.key === "Escape" && !isEditingField) {
        if (isHistoryOpen) {
          event.preventDefault();
          setIsHistoryOpen(false);
        } else if (editingTodo) {
          event.preventDefault();
          setEditingTodo(null);
        }
        return;
      }

      if (!isEditingField && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "/" || event.key.toLowerCase() === "n") {
          event.preventDefault();
          openQuickAdd();
        }
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [editingTodo, isHistoryOpen, openQuickAdd, toast]);

  const finishWatering = useCallback((id: string) => {
    setWateringIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const handleCompleteTodo = useCallback(
    async (todo: TodoItem) => {
      // 防止窗口失焦时单击木头激活窗口导致误触完成。
      if (Date.now() - lastFocusAtRef.current < FOCUS_GUARD_MS) {
        showToast("已聚焦窗口，再次点击可浇水完成");
        return false;
      }
      const ok = await saveChange({ kind: "complete", id: todo.id });
      if (ok) {
        showToast(`已浇灭「${truncateLabel(todo.title)}」`, async () => {
          await saveChange({ kind: "uncomplete", id: todo.id });
        });
      }
      return ok;
    },
    [saveChange, showToast],
  );

  const handleDismissTodo = useCallback(
    async (todo: TodoItem) => {
      const ok = await saveChange({ kind: "dismiss", id: todo.id });
      if (ok) {
        if (editingTodo?.id === todo.id) setEditingTodo(null);
        showToast(`已收起「${truncateLabel(todo.title)}」`, async () => {
          await saveChange({ kind: "restore", id: todo.id });
        });
      }
      return ok;
    },
    [editingTodo?.id, saveChange, showToast],
  );

  const handleEditTodo = useCallback((target: TodoItem) => {
    setIsQuickAddOpen(false);
    setError("");
    setEditingTodo(target);
  }, []);

  async function handleClearOverdue(overdueIds: string[]) {
    if (overdueIds.length === 0) return;
    const ok = await saveChange({ kind: "dismissMany", ids: overdueIds });
    if (ok) {
      if (editingTodo && overdueIds.includes(editingTodo.id)) {
        setEditingTodo(null);
      }
      showToast(`已清理 ${overdueIds.length} 根逾期灰烬`, async () => {
        await saveChange({ kind: "restoreMany", ids: overdueIds });
      });
    }
  }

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
  const rawVisibleTodos =
    todos?.filter((todo) => {
      if (todo.dismissed) return false;
      if (!todo.completed) return true;
      return todo.completedAt !== undefined && isSameLocalDay(todo.completedAt, now);
    }) ?? null;

  const visibleTodos = rawVisibleTodos ? sortVisibleTodos(rawVisibleTodos, wateringIds) : null;
  const activeCount = rawVisibleTodos?.filter((todo) => !todo.completed).length ?? 0;
  const doneTodayCount = rawVisibleTodos?.filter((todo) => todo.completed).length ?? 0;
  const overdueIds =
    rawVisibleTodos
      ?.filter((todo) => !todo.completed && getTodoState(todo, now) === "overdue")
      .map((todo) => todo.id) ?? [];

  const historyCount =
    todos?.filter(
      (todo) =>
        todo.dismissed ||
        (todo.completed && (todo.completedAt === undefined || !isSameLocalDay(todo.completedAt, now))),
    ).length ?? 0;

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
            className="header-button"
            type="button"
            aria-pressed={isHistoryOpen}
            title="查看已完成和已收起的历史记录"
            onClick={() => {
              setIsHistoryOpen((open) => !open);
              setIsQuickAddOpen(false);
              setEditingTodo(null);
              setError("");
            }}
          >
            历史{historyCount > 0 ? `(${historyCount})` : ""}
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
        isOpen={isQuickAddOpen && !isHistoryOpen}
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

      {editingTodo && !isHistoryOpen && (
        <EditTodoBar
          todo={editingTodo}
          now={now}
          disabled={isSaving}
          onSave={(id, nextTitle, nextDeadline) =>
            saveChange({ kind: "edit", id, title: nextTitle, deadline: nextDeadline })
          }
          onError={setError}
          onClearError={() => {
            if (error) setError("");
          }}
          onCancel={() => setEditingTodo(null)}
        />
      )}

      {error && <p className="message error" role="alert">{error}</p>}

      {!isHistoryOpen && visibleTodos && visibleTodos.length > 0 && (
        <div className="pile-summary">
          <span>
            燃烧中 {activeCount} · 今日已灭 {doneTodayCount}
          </span>
          {overdueIds.length >= 2 && (
            <button
              type="button"
              className="link-button"
              disabled={isSaving}
              onClick={() => void handleClearOverdue(overdueIds)}
            >
              清理灰烬({overdueIds.length})
            </button>
          )}
        </div>
      )}

      {isHistoryOpen && todos !== null ? (
        <HistoryPanel
          todos={todos}
          now={now}
          isSaving={isSaving}
          onRestore={async (todo) => {
            const ok = await saveChange({ kind: "restore", id: todo.id });
            if (ok) showToast(`已放回木堆「${truncateLabel(todo.title)}」`);
            return ok;
          }}
          onUncomplete={async (todo) => {
            const ok = await saveChange({ kind: "uncomplete", id: todo.id });
            if (ok) showToast(`已重新点燃「${truncateLabel(todo.title)}」`);
            return ok;
          }}
          onClose={() => setIsHistoryOpen(false)}
        />
      ) : (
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
              <ul className="wood-list" data-paused={isDocumentHidden ? "true" : undefined}>
                {visibleTodos.map((todo) => (
                  <li className="wood-item" key={todo.id}>
                    <WoodTodo
                      todo={todo}
                      now={now}
                      isSaving={isSaving}
                      isWatering={wateringIds.has(todo.id)}
                      onComplete={handleCompleteTodo}
                      onWateringEnd={finishWatering}
                      onEdit={handleEditTodo}
                      onDismiss={handleDismissTodo}
                    />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {toast && (
        <div className="undo-toast" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.undo && (
            <button
              type="button"
              className="undo-button"
              disabled={isSaving}
              onClick={() => {
                const undoAction = toast.undo;
                setToast(null);
                if (undoAction) void undoAction();
              }}
            >
              撤销 (Ctrl+Z)
            </button>
          )}
        </div>
      )}
    </main>
  );
}
