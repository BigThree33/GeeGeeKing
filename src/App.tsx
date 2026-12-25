import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiConfigModal } from "./components/AiConfigModal";
import { EditTodoBar } from "./components/EditTodoBar";
import { HistoryPanel } from "./components/HistoryPanel";
import { InlineTwigInput } from "./components/InlineTwigInput";
import {
  type ContextMenuAction,
  PixelContextMenu,
} from "./components/PixelContextMenu";
import { QuickAddBar } from "./components/QuickAddBar";
import { ReviewCard } from "./components/ReviewCard";
import { preloadWoodSprites, WoodTodo } from "./components/WoodTodo";
import { WoodTwig } from "./components/WoodTwig";
import { computeNextTickDelay } from "./utils/scheduler";
import { buildVisibleTodoGroups } from "./utils/tree";
import {
  type TodoItem,
  getTodoState,
  isAiOwner,
} from "./utils/urgency";

type TodoChange =
  | { kind: "add"; id: string; title: string; deadline: number }
  | { kind: "addChild"; id: string; parentId: string; title: string; owner?: string }
  | { kind: "edit"; id: string; title: string; deadline?: number }
  | { kind: "detachChild"; id: string }
  | { kind: "complete"; id: string; cascade?: boolean }
  | { kind: "uncomplete"; id: string }
  | { kind: "uncompleteMany"; ids: string[] }
  | { kind: "rejectReview"; id: string }
  | { kind: "dismiss"; id: string }
  | { kind: "restore"; id: string }
  | { kind: "dismissMany"; ids: string[] }
  | { kind: "restoreMany"; ids: string[] }
  | { kind: "delete"; id: string };

interface ToastMessage {
  id: number;
  text: string;
  actionLabel?: string;
  undo?: () => Promise<void>;
}

interface ContextMenuState {
  todo: TodoItem;
  x: number;
  y: number;
}

const QUICK_ADD_EVENT = "geegeeking://quick-add";
const TODOS_CHANGED_EVENT = "geegeeking://todos-changed";
const OPEN_AI_CONFIG_EVENT = "geegeeking://open-ai-config";
const COLLAPSED_STORAGE_KEY = "geegeeking_collapsed_piles";
const FOCUS_GUARD_MS = 180;
const TOAST_DURATION_MS = 5_000;

function truncateLabel(text: string, max = 14): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function loadCollapsedIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string"));
    }
  } catch {
    // 忽略存储异常
  }
  return new Set();
}

function persistCollapsedIds(ids: ReadonlySet<string>) {
  try {
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // 忽略存储异常
  }
}

export default function App() {
  // 加载完成前保持空值，防止读取失败被误认为没有待办。
  const [todos, setTodos] = useState<TodoItem[] | null>(null);
  const todosRef = useRef<TodoItem[] | null>(null);
  todosRef.current = todos;

  const [isLoading, setIsLoading] = useState(true);
  // 同时使用 ref 与 state 拦截同帧重复提交与并发覆盖。
  const savingRef = useRef(false);
  const pendingExternalReloadRef = useRef(false);
  const lastFocusAtRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const [wateringIds, setWateringIds] = useState<Set<string>>(() => new Set());
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(loadCollapsedIds);
  const [addingTwigParentId, setAddingTwigParentId] = useState<string | null>(null);
  const [reviewingTodoId, setReviewingTodoId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddFocusToken, setQuickAddFocusToken] = useState(0);
  const [editingTodo, setEditingTodo] = useState<TodoItem | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAiConfigOpen, setIsAiConfigOpen] = useState(false);
  const [isPinned, setIsPinned] = useState(true);
  const [isChangingPin, setIsChangingPin] = useState(false);
  // 用一个时钟刷新紧迫度和日期，按状态切换点精准唤醒，窗口隐藏时暂停空转。
  const [now, setNow] = useState(Date.now);
  const [isDocumentHidden, setIsDocumentHidden] = useState(() => document.hidden);

  const showToast = useCallback(
    (text: string, undo?: () => Promise<void>, actionLabel = "撤销") => {
      setToast({ id: Date.now(), text, undo, actionLabel });
    },
    [],
  );

  const reloadTodosSilently = useCallback(async () => {
    if (savingRef.current) {
      pendingExternalReloadRef.current = true;
      return;
    }
    try {
      const loaded = await invoke<TodoItem[]>("list_todos");
      setTodos(loaded);
      setNow(Date.now());
    } catch {
      // 后台静默同步偶发文件锁竞争时忽略，等待下次变更
    }
  }, []);

  const openQuickAdd = useCallback(() => {
    setError("");
    setIsHistoryOpen(false);
    setIsAiConfigOpen(false);
    setEditingTodo(null);
    setContextMenu(null);
    setIsQuickAddOpen(true);
    setQuickAddFocusToken((token) => token + 1);
  }, []);

  const saveChange = useCallback(
    async (
      change: TodoChange,
      options?: { keepQuickAdd?: boolean },
    ): Promise<TodoItem[] | null> => {
      if (savingRef.current) return null;
      savingRef.current = true;
      setIsSaving(true);
      setError("");

      const prevCompletedIds = new Set(
        (todosRef.current ?? []).filter((t) => t.completed).map((t) => t.id),
      );

      try {
        const updated = await invoke<TodoItem[]>("update_todos", { change });
        setTodos(updated);

        // 所有本次新变为完成的木头或细柴同步进入浇水态，避免闪现 done 静态帧。
        if (change.kind === "complete") {
          const newlyCompleted = updated
            .filter((t) => t.completed && !prevCompletedIds.has(t.id))
            .map((t) => t.id);
          if (newlyCompleted.length > 0) {
            setWateringIds((prev) => {
              const next = new Set(prev);
              for (const id of newlyCompleted) next.add(id);
              return next;
            });
          }
        } else if (
          change.kind === "uncomplete" ||
          change.kind === "delete"
        ) {
          setWateringIds((prev) => {
            if (!prev.has(change.id)) return prev;
            const next = new Set(prev);
            next.delete(change.id);
            return next;
          });
        } else if (change.kind === "uncompleteMany") {
          setWateringIds((prev) => {
            const next = new Set(prev);
            for (const id of change.ids) next.delete(id);
            return next;
          });
        }

        if (!options?.keepQuickAdd) {
          setIsQuickAddOpen(false);
        }
        setNow(Date.now());
        return updated;
      } catch (reason) {
        setError(String(reason));
        return null;
      } finally {
        savingRef.current = false;
        setIsSaving(false);
        if (pendingExternalReloadRef.current) {
          pendingExternalReloadRef.current = false;
          void reloadTodosSilently();
        }
      }
    },
    [reloadTodosSilently],
  );

  async function loadTodos() {
    setIsLoading(true);
    setError("");
    try {
      const loaded = await invoke<TodoItem[]>("list_todos");
      setTodos(loaded);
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
    let unlistenTodosChanged: (() => void) | undefined;
    let unlistenOpenAiConfig: (() => void) | undefined;
    let isDisposed = false;

    void listen(QUICK_ADD_EVENT, () => {
      setNow(Date.now());
      openQuickAdd();
    })
      .then((unlisten) => {
        if (isDisposed) unlisten();
        else unlistenQuickAdd = unlisten;
      })
      .catch(() => {});

    void listen(TODOS_CHANGED_EVENT, () => {
      void reloadTodosSilently();
    })
      .then((unlisten) => {
        if (isDisposed) unlisten();
        else unlistenTodosChanged = unlisten;
      })
      .catch(() => {});

    void listen(OPEN_AI_CONFIG_EVENT, () => {
      setIsQuickAddOpen(false);
      setIsHistoryOpen(false);
      setEditingTodo(null);
      setContextMenu(null);
      setError("");
      setIsAiConfigOpen(true);
    })
      .then((unlisten) => {
        if (isDisposed) unlisten();
        else unlistenOpenAiConfig = unlisten;
      })
      .catch(() => {});

    return () => {
      isDisposed = true;
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unlistenQuickAdd?.();
      unlistenTodosChanged?.();
      unlistenOpenAiConfig?.();
    };
  }, [openQuickAdd, reloadTodosSilently]);

  useEffect(() => {
    if (isDocumentHidden) return;
    const isFormOpen =
      (isQuickAddOpen || editingTodo !== null) && !isHistoryOpen && !isAiConfigOpen;
    const delay = computeNextTickDelay(todos, now, isFormOpen);
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [editingTodo, isAiConfigOpen, isDocumentHidden, isHistoryOpen, isQuickAddOpen, now, todos]);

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
        if (toast?.undo && toast.actionLabel === "撤销") {
          event.preventDefault();
          const undoAction = toast.undo;
          setToast(null);
          void undoAction();
        }
        return;
      }

      if (event.key === "Escape" && !isEditingField) {
        if (contextMenu) {
          event.preventDefault();
          setContextMenu(null);
        } else if (reviewingTodoId) {
          event.preventDefault();
          setReviewingTodoId(null);
        } else if (addingTwigParentId) {
          event.preventDefault();
          setAddingTwigParentId(null);
        } else if (isAiConfigOpen) {
          event.preventDefault();
          setIsAiConfigOpen(false);
        } else if (isHistoryOpen) {
          event.preventDefault();
          setIsHistoryOpen(false);
        } else if (editingTodo) {
          event.preventDefault();
          setEditingTodo(null);
        } else if (isQuickAddOpen) {
          event.preventDefault();
          setIsQuickAddOpen(false);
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
  }, [
    addingTwigParentId,
    contextMenu,
    editingTodo,
    isAiConfigOpen,
    isHistoryOpen,
    isQuickAddOpen,
    openQuickAdd,
    reviewingTodoId,
    toast,
  ]);

  const toggleCollapse = useCallback((parentId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(parentId)) next.delete(parentId);
      else next.add(parentId);
      persistCollapsedIds(next);
      return next;
    });
  }, []);

  const ensureExpanded = useCallback((parentId: string) => {
    setCollapsedIds((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      persistCollapsedIds(next);
      return next;
    });
  }, []);

  const finishWatering = useCallback((id: string) => {
    setWateringIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const performComplete = useCallback(
    async (todo: TodoItem, cascade = false) => {
      const beforeDone = new Set(
        (todosRef.current ?? []).filter((t) => t.completed).map((t) => t.id),
      );
      const updated = await saveChange({ kind: "complete", id: todo.id, cascade });
      if (updated) {
        if (reviewingTodoId === todo.id) {
          setReviewingTodoId(null);
        }
        const newlyDoneIds = updated
          .filter((t) => t.completed && !beforeDone.has(t.id))
          .map((t) => t.id);
        showToast(`已浇灭「${truncateLabel(todo.title)}」`, async () => {
          await saveChange({
            kind: "uncompleteMany",
            ids: newlyDoneIds.length > 0 ? newlyDoneIds : [todo.id],
          });
        });
        return true;
      }
      return false;
    },
    [reviewingTodoId, saveChange, showToast],
  );

  const handlePrimaryWoodClick = useCallback(
    (todo: TodoItem) => {
      if (Date.now() - lastFocusAtRef.current < FOCUS_GUARD_MS) {
        showToast("已聚焦窗口，再次点击可操作");
        return;
      }

      if (todo.status === "review") {
        setReviewingTodoId((prev) => (prev === todo.id ? null : todo.id));
        return;
      }

      const activeTwigs = (todosRef.current ?? []).filter(
        (item) => item.parentId === todo.id && !item.dismissed && !item.completed,
      );
      if (activeTwigs.length > 0) {
        ensureExpanded(todo.id);
        showToast(
          `还有 ${activeTwigs.length} 根细柴未完成`,
          async () => {
            await performComplete(todo, true);
          },
          "整堆浇灭",
        );
        return;
      }

      void performComplete(todo, false);
    },
    [ensureExpanded, performComplete, showToast],
  );

  const handleCompleteTwig = useCallback(
    async (twig: TodoItem) => {
      if (Date.now() - lastFocusAtRef.current < FOCUS_GUARD_MS) {
        showToast("已聚焦窗口，再次点击可浇灭细柴");
        return false;
      }
      return performComplete(twig, false);
    },
    [performComplete, showToast],
  );

  const handleDismissTodo = useCallback(
    async (todo: TodoItem) => {
      const updated = await saveChange({ kind: "dismiss", id: todo.id });
      if (updated) {
        if (editingTodo?.id === todo.id) setEditingTodo(null);
        if (addingTwigParentId === todo.id) setAddingTwigParentId(null);
        if (reviewingTodoId === todo.id) setReviewingTodoId(null);
        const noun = todo.parentId ? "细柴" : "木头";
        showToast(`已收起${noun}「${truncateLabel(todo.title)}」`, async () => {
          await saveChange({ kind: "restore", id: todo.id });
        });
        return true;
      }
      return false;
    },
    [addingTwigParentId, editingTodo?.id, reviewingTodoId, saveChange, showToast],
  );

  const handleEditTodo = useCallback((target: TodoItem) => {
    setIsQuickAddOpen(false);
    setAddingTwigParentId(null);
    setReviewingTodoId(null);
    setError("");
    setEditingTodo(target);
  }, []);

  const handleOpenAddTwig = useCallback(
    (parent: TodoItem) => {
      setIsQuickAddOpen(false);
      setEditingTodo(null);
      setReviewingTodoId(null);
      setError("");
      ensureExpanded(parent.id);
      setAddingTwigParentId((prev) => (prev === parent.id ? null : parent.id));
    },
    [ensureExpanded],
  );

  const handleDetachTwig = useCallback(
    async (twig: TodoItem) => {
      const updated = await saveChange({ kind: "detachChild", id: twig.id });
      if (updated) {
        showToast(`已拆出独立木头「${truncateLabel(twig.title)}」`);
      }
    },
    [saveChange, showToast],
  );

  const handleRejectReview = useCallback(
    async (todo: TodoItem) => {
      const updated = await saveChange({ kind: "rejectReview", id: todo.id });
      if (updated) {
        setReviewingTodoId(null);
        showToast(`已打回「${truncateLabel(todo.title)}」继续处理`);
      }
    },
    [saveChange, showToast],
  );

  async function handleClearOverdue(overdueIds: string[]) {
    if (overdueIds.length === 0) return;
    const updated = await saveChange({ kind: "dismissMany", ids: overdueIds });
    if (updated) {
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
    setIsQuickAddOpen(false);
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

  const visibleGroups = useMemo(
    () => (todos ? buildVisibleTodoGroups(todos, now, wateringIds) : null),
    [todos, now, wateringIds],
  );

  const activeCount =
    visibleGroups?.filter((g) => !g.root.completed && g.root.status !== "review").length ?? 0;
  const reviewCount =
    visibleGroups?.filter((g) => !g.root.completed && g.root.status === "review").length ?? 0;
  const doneTodayCount =
    visibleGroups?.filter((g) => g.root.completed).length ?? 0;
  const overdueIds =
    visibleGroups
      ?.filter((g) => !g.root.completed && getTodoState(g.root, now) === "overdue")
      .map((g) => g.root.id) ?? [];

  const historyCount = useMemo(() => {
    if (!todos) return 0;
    const byId = new Map(todos.map((t) => [t.id, t]));
    return todos.filter((todo) => {
      if (todo.parentId) {
        const parent = byId.get(todo.parentId);
        return Boolean(todo.dismissed && (!parent || !parent.dismissed));
      }
      return Boolean(todo.dismissed || todo.completed);
    }).length;
  }, [todos]);

  const contextMenuActions = useMemo((): ContextMenuAction[] => {
    if (!contextMenu || !todos) return [];
    const target = contextMenu.todo;

    if (target.parentId) {
      return [
        target.completed
          ? {
              id: "uncomplete-twig",
              label: "🔥 重新点燃细柴",
              onSelect: () => {
                void saveChange({ kind: "uncomplete", id: target.id }).then((res) => {
                  if (res) showToast(`已重燃「${truncateLabel(target.title)}」`);
                });
              },
            }
          : {
              id: "complete-twig",
              label: "💧 浇灭完成细柴",
              accent: true,
              onSelect: () => {
                void performComplete(target, false);
              },
            },
        {
          id: "edit-twig",
          label: "✎ 修改细柴名称",
          onSelect: () => handleEditTodo(target),
        },
        {
          id: "detach-twig",
          label: "↗ 拆成独立木头",
          onSelect: () => {
            void handleDetachTwig(target);
          },
        },
        {
          id: "dismiss-twig",
          label: "× 移除此细柴",
          danger: true,
          onSelect: () => {
            void handleDismissTodo(target);
          },
        },
      ];
    }

    const children = todos.filter((c) => c.parentId === target.id && !c.dismissed);
    const undoneChildren = children.filter((c) => !c.completed);
    const isCollapsed = collapsedIds.has(target.id);
    const actions: ContextMenuAction[] = [];

    if (target.status === "review" && !target.completed) {
      actions.push(
        {
          id: "view-review",
          label: "📋 查看验收摘要",
          accent: true,
          onSelect: () => setReviewingTodoId(target.id),
        },
        {
          id: "approve-review",
          label: "💧 直接浇灭验收",
          onSelect: () => {
            void performComplete(target, true);
          },
        },
        {
          id: "reject-review",
          label: "↩ 打回继续重做",
          onSelect: () => {
            void handleRejectReview(target);
          },
        },
      );
    } else if (target.completed) {
      actions.push({
        id: "uncomplete-root",
        label: "🔥 重新点燃木头",
        onSelect: () => {
          void saveChange({ kind: "uncomplete", id: target.id }).then((res) => {
            if (res) showToast(`已重新点燃「${truncateLabel(target.title)}」`);
          });
        },
      });
    } else if (undoneChildren.length === 0 && !isAiOwner(target.owner)) {
      actions.push({
        id: "complete-root",
        label: "💧 浇水完成",
        accent: true,
        onSelect: () => {
          void performComplete(target, false);
        },
      });
    } else {
      actions.push({
        id: "cascade-complete-root",
        label:
          undoneChildren.length > 0
            ? `💧 整堆浇灭完成（含 ${undoneChildren.length} 根细柴）`
            : "💧 强制浇灭完成",
        accent: true,
        onSelect: () => {
          void performComplete(target, true);
        },
      });
    }

    actions.push({
      id: "edit-root",
      label: "✎ 编辑 / 续柴延期",
      onSelect: () => handleEditTodo(target),
    });

    if (!target.completed) {
      actions.push({
        id: "add-twig",
        label: "+ 加一根细柴（子任务）",
        onSelect: () => handleOpenAddTwig(target),
      });
    }

    if (children.length > 0) {
      actions.push({
        id: "toggle-collapse",
        label: isCollapsed
          ? `▼ 展开细柴（${children.length - undoneChildren.length}/${children.length}）`
          : "▶ 折叠细柴",
        onSelect: () => toggleCollapse(target.id),
      });
    }

    actions.push({
      id: "dismiss-root",
      label: children.length > 0 ? "× 整堆收起至历史" : "× 收起木头",
      danger: true,
      onSelect: () => {
        void handleDismissTodo(target);
      },
    });

    return actions;
  }, [
    collapsedIds,
    contextMenu,
    handleDetachTwig,
    handleDismissTodo,
    handleEditTodo,
    handleOpenAddTwig,
    handleRejectReview,
    performComplete,
    saveChange,
    showToast,
    todos,
    toggleCollapse,
  ]);

  const isDrawerOpen = isHistoryOpen || isAiConfigOpen;

  return (
    <main className="app">
      <header className="app-header">
        <h1>待办木堆</h1>
        <div className="header-actions">
          <button
            className="header-button primary"
            type="button"
            aria-expanded={isQuickAddOpen}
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
              setIsAiConfigOpen(false);
              setIsQuickAddOpen(false);
              setEditingTodo(null);
              setContextMenu(null);
              setError("");
            }}
          >
            历史{historyCount > 0 ? `(${historyCount})` : ""}
          </button>
          <button
            className="header-button"
            type="button"
            aria-pressed={isAiConfigOpen}
            title="复制 Codex / Antigravity 智能体接入配置"
            onClick={() => {
              setIsAiConfigOpen((open) => !open);
              setIsHistoryOpen(false);
              setIsQuickAddOpen(false);
              setEditingTodo(null);
              setContextMenu(null);
              setError("");
            }}
          >
            AI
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
        isOpen={isQuickAddOpen && !isDrawerOpen}
        focusToken={quickAddFocusToken}
        now={now}
        disabled={todos === null || isSaving}
        onSubmitTodo={async (cleanTitle, deadline) =>
          (await saveChange({
            kind: "add",
            id: crypto.randomUUID(),
            title: cleanTitle,
            deadline,
          })) !== null
        }
        onError={setError}
        onClearError={() => {
          if (error) setError("");
        }}
        onClose={() => setIsQuickAddOpen(false)}
      />

      {editingTodo && !isDrawerOpen && (
        <EditTodoBar
          todo={editingTodo}
          now={now}
          disabled={isSaving}
          onSave={async (id, nextTitle, nextDeadline) =>
            (await saveChange({
              kind: "edit",
              id,
              title: nextTitle,
              deadline: nextDeadline,
            })) !== null
          }
          onError={setError}
          onClearError={() => {
            if (error) setError("");
          }}
          onCancel={() => setEditingTodo(null)}
        />
      )}

      {error && <p className="message error" role="alert">{error}</p>}

      {!isDrawerOpen && visibleGroups && visibleGroups.length > 0 && (
        <div className="pile-summary">
          <span>
            燃烧中 {activeCount}
            {reviewCount > 0 ? ` · 待验 ${reviewCount}` : ""}
            {" · "}今日已灭 {doneTodayCount}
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

      {isAiConfigOpen ? (
        <AiConfigModal
          onClose={() => setIsAiConfigOpen(false)}
          onToast={(msg) => showToast(msg)}
        />
      ) : isHistoryOpen && todos !== null ? (
        <HistoryPanel
          todos={todos}
          now={now}
          isSaving={isSaving}
          onRestore={async (todo) => {
            const ok = (await saveChange({ kind: "restore", id: todo.id })) !== null;
            if (ok) showToast(`已放回木堆「${truncateLabel(todo.title)}」`);
            return ok;
          }}
          onUncomplete={async (todo) => {
            const ok = (await saveChange({ kind: "uncomplete", id: todo.id })) !== null;
            if (ok) showToast(`已重新点燃「${truncateLabel(todo.title)}」`);
            return ok;
          }}
          onDelete={async (todo) =>
            (await saveChange({ kind: "delete", id: todo.id })) !== null
          }
          onClose={() => setIsHistoryOpen(false)}
        />
      ) : (
        <section className="todo-list" aria-label="待办列表" aria-busy={isLoading}>
          <div className="todo-list-content">
            {isLoading && <p className="message" role="status">正在读取待办…</p>}
            {!isLoading && todos === null && (
              <button className="retry-button" type="button" onClick={loadTodos}>
                重新读取
              </button>
            )}
            {visibleGroups?.length === 0 && (
              <p className="message">今天的木堆是空的，添一根木头吧。</p>
            )}
            {visibleGroups && visibleGroups.length > 0 && (
              <ul className="wood-list" data-paused={isDocumentHidden ? "true" : undefined}>
                {visibleGroups.map((group) => {
                  const { root, children, totalChildren, doneChildren, hasUserSpark } = group;
                  const isCollapsed = collapsedIds.has(root.id);
                  const parentState = getTodoState(root, now);
                  const showTwigs = !isCollapsed && children.length > 0;
                  const showInlineAdder = addingTwigParentId === root.id;

                  return (
                    <li className="wood-item" key={root.id}>
                      <WoodTodo
                        todo={root}
                        now={now}
                        totalChildren={totalChildren}
                        doneChildren={doneChildren}
                        hasUserSpark={hasUserSpark}
                        isCollapsed={isCollapsed}
                        isSaving={isSaving}
                        isWatering={wateringIds.has(root.id)}
                        onPrimaryClick={handlePrimaryWoodClick}
                        onToggleCollapse={toggleCollapse}
                        onAddTwigRequest={handleOpenAddTwig}
                        onContextMenu={(target, x, y) =>
                          setContextMenu({ todo: target, x, y })
                        }
                        onWateringEnd={finishWatering}
                        onEdit={handleEditTodo}
                        onDismiss={handleDismissTodo}
                      />

                      {reviewingTodoId === root.id && root.status === "review" && (
                        <ReviewCard
                          todo={root}
                          disabled={isSaving}
                          onApprove={(t) => void performComplete(t, true)}
                          onReject={(t) => void handleRejectReview(t)}
                          onClose={() => setReviewingTodoId(null)}
                        />
                      )}

                      {(showTwigs || showInlineAdder) && (
                        <ul className="wood-twig-list" aria-label={`「${root.title}」的子任务`}>
                          {showInlineAdder && (
                            <li className="inline-twig-item">
                              <InlineTwigInput
                                parentTitle={root.title}
                                disabled={isSaving}
                                onAddTwig={async (twigTitle) =>
                                  (await saveChange(
                                    {
                                      kind: "addChild",
                                      id: crypto.randomUUID(),
                                      parentId: root.id,
                                      title: twigTitle,
                                    },
                                    { keepQuickAdd: true },
                                  )) !== null
                                }
                                onClose={() => setAddingTwigParentId(null)}
                              />
                            </li>
                          )}

                          {showTwigs &&
                            children.map((twig, index) => (
                              <WoodTwig
                                key={twig.id}
                                twig={twig}
                                parentState={parentState}
                                isLast={index === children.length - 1}
                                isUserSpark={isAiOwner(root.owner) && !isAiOwner(twig.owner)}
                                isSaving={isSaving}
                                isWatering={wateringIds.has(twig.id)}
                                onComplete={handleCompleteTwig}
                                onWateringEnd={finishWatering}
                                onContextMenu={(target, x, y) =>
                                  setContextMenu({ todo: target, x, y })
                                }
                                onDismiss={handleDismissTodo}
                              />
                            ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      )}

      {contextMenu && contextMenuActions.length > 0 && (
        <PixelContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={truncateLabel(contextMenu.todo.title, 16)}
          actions={contextMenuActions}
          onClose={() => setContextMenu(null)}
        />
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
              {toast.actionLabel ?? "撤销"}
            </button>
          )}
        </div>
      )}
    </main>
  );
}
