import { memo, useEffect } from "react";
import { type TodoItem, type WoodState, STATE_LABELS } from "../utils/urgency";
import twigCalm from "../assets/sprites/wood-v4/twig-calm.png";
import twigUrgent from "../assets/sprites/wood-v4/twig-urgent.png";
import twigCritical from "../assets/sprites/wood-v4/twig-critical.png";
import twigOverdue from "../assets/sprites/wood-v4/twig-overdue.png";
import twigReview from "../assets/sprites/wood-v4/twig-review.png";
import twigWatering from "../assets/sprites/wood-v4/twig-watering.png";
import twigDone from "../assets/sprites/wood-v4/twig-done.png";

const twigSprites: Record<WoodState, string> = {
  calm: twigCalm,
  urgent: twigUrgent,
  critical: twigCritical,
  overdue: twigOverdue,
  review: twigReview,
  watering: twigWatering,
  done: twigDone,
};

const preloadedTwigs: HTMLImageElement[] = [];
const WATERING_FALLBACK_MS = 1_350;

export function preloadTwigSprites() {
  if (preloadedTwigs.length > 0) return;
  for (const src of Object.values(twigSprites)) {
    const img = new Image();
    img.src = src;
    preloadedTwigs.push(img);
    if (typeof img.decode === "function") {
      void img.decode().catch(() => {});
    }
  }
}

interface WoodTwigProps {
  twig: TodoItem;
  parentState: Exclude<WoodState, "watering">;
  isLast: boolean;
  isUserSpark: boolean;
  isSaving: boolean;
  isWatering: boolean;
  onComplete: (twig: TodoItem) => Promise<boolean>;
  onWateringEnd: (id: string) => void;
  onContextMenu: (twig: TodoItem, x: number, y: number) => void;
  onDismiss: (twig: TodoItem) => Promise<boolean>;
}

export const WoodTwig = memo(function WoodTwig({
  twig,
  parentState,
  isLast,
  isUserSpark,
  isSaving,
  isWatering,
  onComplete,
  onWateringEnd,
  onContextMenu,
  onDismiss,
}: WoodTwigProps) {
  const inheritedFlame: Exclude<WoodState, "watering"> =
    parentState === "done" || parentState === "review" ? "calm" : parentState;
  const state: WoodState = isWatering
    ? "watering"
    : twig.completed
      ? "done"
      : inheritedFlame;
  const settledDone = twig.completed && !isWatering;

  useEffect(() => {
    if (!isWatering) return;
    const timer = window.setTimeout(() => onWateringEnd(twig.id), WATERING_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isWatering, onWateringEnd, twig.id]);

  const statusText = twig.completed
    ? "已完成"
    : isUserSpark
      ? "待你处理"
      : STATE_LABELS[state];

  return (
    <li
      className="wood-twig-row"
      data-last={isLast ? "true" : undefined}
      data-settled-done={settledDone ? "true" : undefined}
      data-spark={isUserSpark && !twig.completed ? "true" : undefined}
    >
      <span className="twig-tree-connector" aria-hidden="true" />
      <button
        type="button"
        className="wood-twig-card"
        data-state={state}
        data-completed={twig.completed ? "true" : undefined}
        aria-disabled={isSaving || isWatering || twig.completed}
        aria-label={`细柴：${twig.title}（${statusText}）`}
        title={`${twig.title}（${statusText}）· 单击完成 · 右键更多操作`}
        onClick={() => {
          if (!isSaving && !isWatering && !twig.completed) {
            void onComplete(twig);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!isSaving && !isWatering) {
            onContextMenu(twig, event.clientX, event.clientY);
          }
        }}
      >
        <span className="twig-sprite-viewport" aria-hidden="true">
          <img
            src={twigSprites[state]}
            className="twig-sprite"
            alt=""
            draggable={false}
            onAnimationEnd={(event) => {
              if (isWatering && event.animationName === "wood-oneshot-12") {
                onWateringEnd(twig.id);
              }
            }}
          />
        </span>
        <span className="twig-overlay">
          {isUserSpark && !twig.completed && (
            <span className="twig-spark-pill" aria-hidden="true">
              ✨待你
            </span>
          )}
          {twig.completed && (
            <span className="twig-done-mark" aria-hidden="true">
              ✓
            </span>
          )}
          <span className="twig-title">{twig.title}</span>
        </span>
      </button>
      <button
        type="button"
        className="wood-action twig-dismiss"
        disabled={isSaving}
        aria-label={`移除细柴：${twig.title}`}
        title="移除此细柴（可撤销）"
        onClick={() => void onDismiss(twig)}
      />
    </li>
  );
});
