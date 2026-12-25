import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { PixelDateTimePicker } from "./PixelDateTimePicker";
import { nextQuarterHour } from "../utils/calendar";
import { getQuickPresets } from "../utils/timeParser";
import { type TodoItem, formatDeadline } from "../utils/urgency";

interface EditTodoBarProps {
  todo: TodoItem;
  now: number;
  disabled: boolean;
  onSave: (id: string, title: string, deadline?: number) => Promise<boolean>;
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
  const isChild = Boolean(todo.parentId);
  const fallbackDeadline = todo.deadline ?? nextQuarterHour(now + 60 * 60 * 1000);

  const titleRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [title, setTitle] = useState(todo.title);
  const [selectedDeadline, setSelectedDeadline] = useState<number>(fallbackDeadline);
  // 标记用户是否主动改动过截止时间，未改动时保留原始精确毫秒时间戳（允许仅改逾期事项标题）。
  const [deadlineTouched, setDeadlineTouched] = useState(false);
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  useEffect(() => {
    setTitle(todo.title);
    setSelectedDeadline(todo.deadline ?? nextQuarterHour(Date.now() + 60 * 60 * 1000));
    setDeadlineTouched(false);
    setIsPickerOpen(false);
    titleRef.current?.focus();
    titleRef.current?.select();
  }, [todo.id, todo.title, todo.deadline]);

  useEffect(() => {
    if (!isPickerOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setIsPickerOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isPickerOpen]);

  const presets = getQuickPresets(now);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      onError("请输入事项名称");
      titleRef.current?.focus();
      return;
    }

    if (isChild) {
      if (await onSave(todo.id, cleanTitle, undefined)) {
        onCancel();
      }
      return;
    }

    const baseDeadline = todo.deadline ?? selectedDeadline;
    const nextDeadline = deadlineTouched ? selectedDeadline : baseDeadline;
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
      event.stopPropagation();
      if (isPickerOpen) {
        setIsPickerOpen(false);
        titleRef.current?.focus();
        return;
      }
      onClearError();
      onCancel();
      return;
    }
    if (event.key === "Enter" && event.nativeEvent.isComposing) {
      event.preventDefault();
    }
  }

  async function applyQuickSnooze(targetDeadline: number) {
    if (isChild) return;
    const cleanTitle = title.trim() || todo.title;
    onClearError();
    if (await onSave(todo.id, cleanTitle, targetDeadline)) {
      onCancel();
    }
  }

  function toggleCustomPicker() {
    onClearError();
    if (!isPickerOpen && selectedDeadline <= now) {
      setSelectedDeadline(nextQuarterHour(now + 60 * 60 * 1000));
      setDeadlineTouched(true);
    }
    setIsPickerOpen((open) => !open);
  }

  return (
    <form className="edit-card" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
      <fieldset disabled={disabled}>
        <div className="edit-header">
          <span>{isChild ? "修改细柴（子任务）名称" : "编辑 / 续柴延期"}</span>
          <button type="button" className="link-button" onClick={onCancel}>
            取消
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

        {isChild ? (
          <div className="quick-add-row">
            <span className="child-edit-note">细柴无独立截止时间，跟随主任务</span>
            <button className="add-button" type="submit">
              保存
            </button>
          </div>
        ) : (
          <>
            <div className="quick-presets" role="group" aria-label="一键延期">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="preset-chip"
                  title="点击立即延期保存"
                  onClick={() => void applyQuickSnooze(preset.deadline)}
                >
                  续{preset.label}
                </button>
              ))}
            </div>

            <div className="quick-add-row">
              <button
                ref={triggerRef}
                type="button"
                className="picker-trigger"
                aria-expanded={isPickerOpen}
                onClick={toggleCustomPicker}
              >
                <span>截止：{formatDeadline(selectedDeadline, now)}</span>
                <span className="picker-caret" aria-hidden="true">
                  {isPickerOpen ? "▴" : "▾"}
                </span>
              </button>
              <button className="add-button" type="submit">
                保存
              </button>
            </div>
          </>
        )}
      </fieldset>

      {!isChild && isPickerOpen && (
        <div ref={popoverRef} className="picker-popover">
          <PixelDateTimePicker
            value={selectedDeadline}
            now={now}
            disabled={disabled}
            onChange={(nextTs) => {
              setSelectedDeadline(nextTs);
              setDeadlineTouched(true);
              onClearError();
            }}
            onConfirm={() => {
              setIsPickerOpen(false);
              titleRef.current?.focus();
            }}
          />
        </div>
      )}
    </form>
  );
}
