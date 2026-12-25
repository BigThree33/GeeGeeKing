import { type TodoItem, formatOwnerBadge } from "../utils/urgency";

interface ReviewCardProps {
  todo: TodoItem;
  disabled: boolean;
  onApprove: (todo: TodoItem) => void;
  onReject: (todo: TodoItem) => void;
  onClose: () => void;
}

export function ReviewCard({
  todo,
  disabled,
  onApprove,
  onReject,
  onClose,
}: ReviewCardProps) {
  const badge = formatOwnerBadge(todo.owner) ?? "AI";
  const cwd = todo.source?.cwd;

  return (
    <div className="review-card" role="region" aria-label={`验收：${todo.title}`}>
      <div className="review-card-head">
        <span className="review-head-left">
          <span className="ai-chip" data-owner={todo.owner?.toLowerCase()}>
            {badge}
          </span>
          <span>提交待验收</span>
        </span>
        <button type="button" className="link-button" onClick={onClose}>
          收起
        </button>
      </div>

      {cwd && <div className="review-cwd" title={cwd}>目录：{cwd}</div>}

      <p className="review-summary">
        {todo.review?.summary || "智能体已完成所有子步骤，请确认结果。"}
      </p>

      {todo.review?.evidence && (
        <div className="review-evidence">
          <span className="review-evidence-label">验证依据：</span>
          <span>{todo.review.evidence}</span>
        </div>
      )}

      <div className="review-actions">
        <button
          type="button"
          className="add-button review-approve-btn"
          disabled={disabled}
          onClick={() => onApprove(todo)}
        >
          浇灭完成
        </button>
        <button
          type="button"
          className="preset-chip danger"
          disabled={disabled}
          onClick={() => onReject(todo)}
        >
          打回重做
        </button>
      </div>
    </div>
  );
}
