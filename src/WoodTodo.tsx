import { useEffect } from "react";
import {
  type TodoItem,
  type WoodState,
  STATE_LABELS,
  formatDeadline,
  formatRemaining,
  getTodoState,
} from "./utils/urgency";
import calm from "./assets/sprites/wood-v4/calm.png";
import urgent from "./assets/sprites/wood-v4/urgent.png";
import critical from "./assets/sprites/wood-v4/critical.png";
import overdue from "./assets/sprites/wood-v4/overdue.png";
import watering from "./assets/sprites/wood-v4/watering.png";
import done from "./assets/sprites/wood-v4/done.png";

const sprites: Record<WoodState, string> = { calm, urgent, critical, overdue, watering, done };

// 持有预加载图片引用，避免未解码前被回收导致首次切换闪白。
const preloadedSprites: HTMLImageElement[] = [];

// 木身左侧留白处使用短标签，悬浮提示和无障碍名称沿用完整状态。
const badgeLabels: Record<WoodState, string> = {
  calm: "",
  urgent: "G",
  critical: "GG!",
  overdue: "G了",
  watering: "",
  done: "DONE",
};

const WATERING_FALLBACK_MS = 1_350;

export function preloadWoodSprites() {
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
  isSaving: boolean;
  isWatering: boolean;
  onComplete: (id: string) => Promise<boolean>;
  onWateringEnd: (id: string) => void;
  onDismiss: (id: string) => Promise<boolean>;
}

export function WoodTodo({
  todo,
  now,
  isSaving,
  isWatering,
  onComplete,
  onWateringEnd,
  onDismiss,
}: WoodTodoProps) {
  const state: WoodState = isWatering ? "watering" : getTodoState(todo, now);
  const deadline = formatDeadline(todo.deadline, now);
  const remaining = todo.completed ? "" : `（${formatRemaining(todo.deadline, now)}）`;
  const label = `${todo.title}，截止 ${deadline}${remaining}，${STATE_LABELS[state]}`;

  useEffect(() => {
    if (!isWatering) return;
    // 兜底定时器，避免窗口最小化或动画中断导致长期停留在浇水态。
    const timer = window.setTimeout(() => onWateringEnd(todo.id), WATERING_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isWatering, onWateringEnd, todo.id]);

  return (
    <>
      <button
        className="wood-card"
        data-state={state}
        type="button"
        disabled={isSaving || isWatering || todo.completed}
        aria-label={todo.completed ? label : `${label}，点击完成`}
        title={todo.completed ? label : `${label} · 点击浇水完成`}
        onClick={() => void onComplete(todo.id)}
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
        <span className="arcade-badge" aria-hidden="true">{badgeLabels[state]}</span>
        <span className="wood-overlay">
          <span className="wood-title-row">
            <span className="arcade-title">{todo.title}</span>
          </span>
          <time className="arcade-deadline" dateTime={new Date(todo.deadline).toISOString()}>
            {deadline}
          </time>
        </span>
      </button>
      <button
        className="wood-dismiss"
        type="button"
        disabled={isSaving}
        aria-label={`关闭待办：${todo.title}`}
        title="关闭这根木头"
        onClick={() => void onDismiss(todo.id)}
      />
    </>
  );
}
