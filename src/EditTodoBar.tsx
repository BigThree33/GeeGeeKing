import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { getQuickPresets, toDateTimeLocalValue } from "./utils/timeParser";
import { type TodoItem } from "./utils/urgency";

interface EditTodoBarProps {
  todo: TodoItem;
  now: number;
  disabled: boolean;
  onSave: (id: string, title: string, deadline: number) => Promise<boolean>;
  onError: (message: string) => void;
  onClearError: () => void;
  onCancel: () => void;
}

export function EditTodoBar({
  todo,
  now,
  disabled,
  onSave,
  onError,
  onClearError,
  onCancel,
}: EditTodoBarProps) {
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(todo.title);
  const [deadlineInput, setDeadlineInput] = useState(() => toDateTimeLocalValue(todo.deadline));
  // 标记用户是否主动改动过截止时间，未改动时保留原始精确毫秒时间戳（允许仅改逾期事项标题）。
  const [deadlineTouched, setDeadlineTouched] = useState(false);

  useEffect(() => {
    setTitle(todo.title);
    setDeadlineInput(toDateTimeLocalValue(todo.deadline));
    setDeadlineTouched(false);
    titleRef.current?.focus();
    titleRef.current?.select();
  }, [todo.id, todo.title, todo.deadline]);

  const presets = getQuickPresets(now);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      onError("请输入事项名称");
      titleRef.current?.focus();
      return;
    }

    const nextDeadline = deadlineTouched ? new Date(deadlineInput).getTime() : todo.deadline;
    if (deadlineTouched && (!Number.isFinite(nextDeadline) || nextDeadline <= Date.now())) {
      onError("修改截止时间时请选择晚于当前的时间");
      return;
    }

    if (await onSave(todo.id, cleanTitle, nextDeadline)) {
      onCancel();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClearError();
      onCancel();
      return;
    }
    if (event.key === "Enter" && event.nativeEvent.isComposing) {
      event.preventDefault();
    }
  }

  async function applyQuickSnooze(targetDeadline: number) {
    const cleanTitle = title.trim() || todo.title;
    onClearError();
    if (await onSave(todo.id, cleanTitle, targetDeadline)) {
      onCancel();
    }
  }

  return (
    <form className="edit-card" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
      <fieldset disabled={disabled}>
        <div className="edit-header">
          <span>编辑 / 续柴延期</span>
          <button type="button" className="link-button" onClick={onCancel}>
            取消 (Esc)
          </button>
        </div>

        <input
          ref={titleRef}
          aria-label="编辑事项名称"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            onClearError();
          }}
          placeholder="事项名称"
          autoComplete="off"
        />

        <div className="quick-presets" role="group" aria-label="一键延期">
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="preset-chip"
              title="点击立即延期保存"
              onClick={() => void applyQuickSnooze(preset.deadline)}
            >
              续到 {preset.label}
            </button>
          ))}
        </div>

        <div className="quick-add-row">
          <input
            aria-label="修改截止时间"
            type="datetime-local"
            min={toDateTimeLocalValue(now)}
            value={deadlineInput}
            onChange={(event) => {
              setDeadlineInput(event.target.value);
              setDeadlineTouched(true);
              onClearError();
            }}
          />
          <button className="add-button" type="submit">保存</button>
        </div>
      </fieldset>
    </form>
  );
}
