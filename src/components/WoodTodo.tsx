import { memo, useEffect } from "react";
import {
  type TodoItem,
  type WoodState,
  STATE_LABELS,
  formatCompactRemaining,
  formatDeadline,
  formatOwnerBadge,
  formatRemaining,
  getTodoState,
} from "../utils/urgency";
import { preloadTwigSprites } from "./WoodTwig";
import calm from "../assets/sprites/wood-v4/calm.png";
import urgent from "../assets/sprites/wood-v4/urgent.png";
import critical from "../assets/sprites/wood-v4/critical.png";
import overdue from "../assets/sprites/wood-v4/overdue.png";
import review from "../assets/sprites/wood-v4/review.png";
import watering from "../assets/sprites/wood-v4/watering.png";
import done from "../assets/sprites/wood-v4/done.png";

const sprites: Record<WoodState, string> = {
  calm,
  urgent,
  critical,
  overdue,
  review,
  watering,
  done,
};

// 持有预加载图片引用，避免未解码前被回收导致首次切换闪白。
const preloadedSprites: HTMLImageElement[] = [];

// 木身左侧留白处使用短标签，悬浮提示和无障碍名称沿用完整状态。
const badgeLabels: Record<WoodState, string> = {
  calm: "",
  urgent: "G",
  critical: "GG!",
  overdue: "G了",
  review: "待验",
  watering: "",
  done: "DONE",
};

const WATERING_FALLBACK_MS = 1_350;

export function preloadWoodSprites() {
  preloadTwigSprites();
  if (preloadedSprites.length > 0) return;
  for (const src of Object.values(sprites)) {
    const img = new Image();
    img.src = src;
    preloadedSprites.push(img);
    if (typeof img.decode === "function") {
      void img.decode().catch(() => {});
    }
  }
}

interface WoodTodoProps {
  todo: TodoItem;
  now: number;
  totalChildren: number;
  doneChildren: number;
  hasUserSpark: boolean;
  isCollapsed: boolean;
  isSaving: boolean;
  isWatering: boolean;
  onPrimaryClick: (todo: TodoItem) => void;
  onToggleCollapse: (id: string) => void;
  onAddTwigRequest: (todo: TodoItem) => void;
  onContextMenu: (todo: TodoItem, x: number, y: number) => void;
  onWateringEnd: (id: string) => void;
  onEdit: (todo: TodoItem) => void;
  onDismiss: (todo: TodoItem) => Promise<boolean>;
}

export const WoodTodo = memo(function WoodTodo({
  todo,
  now,
  totalChildren,
  doneChildren,
  hasUserSpark,
  isCollapsed,
  isSaving,
  isWatering,
  onPrimaryClick,
  onToggleCollapse,
  onAddTwigRequest,
  onContextMenu,
  onWateringEnd,
  onEdit,
  onDismiss,
}: WoodTodoProps) {
  const state: WoodState = isWatering ? "watering" : getTodoState(todo, now);
  const ts = todo.deadline ?? now;
  const deadline = formatDeadline(ts, now);
  const compactRemaining =
    todo.completed || state === "review" ? "" : formatCompactRemaining(ts, now);
  const fullRemaining =
    todo.completed || state === "review" ? "" : `（${formatRemaining(ts, now)}）`;
  const ownerBadge = formatOwnerBadge(todo.owner);
  const isWaitingYou = !todo.completed && (todo.status === "waiting_you" || hasUserSpark);
  const isPile = totalChildren > 0;
  const progressLabel = isPile ? `${doneChildren}/${totalChildren}` : null;

  const prefixLabel = ownerBadge ? `[${ownerBadge}] ` : "";
  const progressHint = progressLabel ? `，细柴进度 ${progressLabel}` : "";
  const label = `${prefixLabel}${todo.title}${progressHint}，截止 ${deadline}${fullRemaining}，${STATE_LABELS[state]}`;

  useEffect(() => {
    if (!isWatering) return;
    // 兜底定时器，避免窗口最小化或动画中断导致长期停留在浇水态。
    const timer = window.setTimeout(() => onWateringEnd(todo.id), WATERING_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isWatering, onWateringEnd, todo.id]);

  const hintAction =
    state === "review"
      ? "单击查看验收摘要 · 右键菜单"
      : todo.completed
        ? "右键打开操作菜单"
        : "单击完成 · 右键更多操作";

  return (
    <div className="wood-head-wrap">
      {isPile && (
        <button
          type="button"
          className="pile-collapse-btn"
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? `展开「${todo.title}」的子任务` : `折叠「${todo.title}」的子任务`}
          title={isCollapsed ? `展开细柴 (${progressLabel})` : `折叠细柴 (${progressLabel})`}
          onClick={(event) => {
            event.stopPropagation();
            onToggleCollapse(todo.id);
          }}
        >
          {isCollapsed ? "▶" : "▼"}
        </button>
      )}

      <button
        className="wood-card"
        data-state={state}
        data-pile={isPile ? "true" : undefined}
        data-ai={ownerBadge ? "true" : undefined}
        data-completed={todo.completed ? "true" : undefined}
        type="button"
        aria-disabled={isSaving || isWatering || (todo.completed && state !== "review")}
        aria-label={todo.completed ? label : `${label}，${hintAction}`}
        title={`${label} · ${hintAction}`}
        onClick={() => {
          if (!isSaving && !isWatering && !todo.completed) {
            onPrimaryClick(todo);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!isSaving && !isWatering) {
            onContextMenu(todo, event.clientX, event.clientY);
          }
        }}
      >
        <span className="wood-sprite-viewport" aria-hidden="true">
          <img
            src={sprites[state]}
            className="wood-sprite"
            alt=""
            draggable={false}
            onAnimationEnd={(event) => {
              if (isWatering && event.animationName === "wood-oneshot-12") {
                onWateringEnd(todo.id);
              }
            }}
          />
        </span>

        <span className="arcade-badge" aria-hidden="true">
          {badgeLabels[state]}
        </span>

        {ownerBadge && (
          <span
            className="ai-owner-badge"
            data-owner={todo.owner?.toLowerCase()}
            aria-hidden="true"
          >
            {ownerBadge}
          </span>
        )}

        {isWaitingYou && (
          <span className="waiting-you-badge" aria-hidden="true">
            ✨待你
          </span>
        )}

        <span className="wood-overlay">
          <span className="wood-title-row">
            <span className="arcade-title">{todo.title}</span>
          </span>
          <span className="wood-meta-row">
            <time className="arcade-deadline" dateTime={new Date(ts).toISOString()}>
              {state === "review"
                ? `${deadline} · 点击验收`
                : compactRemaining
                  ? `${deadline} · ${compactRemaining}`
                  : deadline}
            </time>
            {progressLabel && (
              <span className="pile-progress-pill" aria-hidden="true">
                {progressLabel}
              </span>
            )}
          </span>
        </span>
      </button>

      <div className="wood-side-actions">
        {!todo.completed && (
          <button
            className="wood-action wood-add-twig"
            type="button"
            disabled={isSaving || isWatering}
            aria-label={`为「${todo.title}」加一根细柴`}
            title="加一根细柴（子任务）"
            onClick={() => onAddTwigRequest(todo)}
          >
            +
          </button>
        )}
        <button
          className="wood-action wood-edit"
          type="button"
          disabled={isSaving || isWatering}
          aria-label={`编辑或延期待办：${todo.title}`}
          title="编辑或延期续柴"
          onClick={() => onEdit(todo)}
        >
          ✎
        </button>
        <button
          className="wood-action wood-dismiss"
          type="button"
          disabled={isSaving}
          aria-label={`关闭待办：${todo.title}`}
          title="收起这根木头（可撤销）"
          onClick={() => void onDismiss(todo)}
        />
      </div>
    </div>
  );
});
