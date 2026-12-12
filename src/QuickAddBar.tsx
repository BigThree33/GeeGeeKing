import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  type QuickPresetId,
  getQuickPresets,
  parseQuickTodo,
  resolvePresetDeadline,
  toDateTimeLocalValue,
} from "./utils/timeParser";
import { STATE_LABELS, formatDeadline, formatRemaining, getTodoState } from "./utils/urgency";

interface QuickAddBarProps {
  isOpen: boolean;
  focusToken: number;
  now: number;
  disabled: boolean;
  globalShortcut: string | null;
  onSubmitTodo: (title: string, deadline: number) => Promise<boolean>;
  onError: (message: string) => void;
  onClearError: () => void;
  onClose: () => void;
}

export function QuickAddBar({
  isOpen,
  focusToken,
  now,
  disabled,
  globalShortcut,
  onSubmitTodo,
  onError,
  onClearError,
  onClose,
}: QuickAddBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const [rawInput, setRawInput] = useState("");
  const [presetId, setPresetId] = useState<QuickPresetId>("today");
  const [customDeadline, setCustomDeadline] = useState("");
  const [ignoreParsed, setIgnoreParsed] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    // 窗口刚从最小化或后台唤起时，下一帧补一次聚焦确保光标落入输入框。
    inputRef.current?.focus();
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, focusToken]);

  if (!isOpen) return null;

  const presets = getQuickPresets(now);
  const parsed = parseQuickTodo(rawInput, now);
  const useParsed = !ignoreParsed && parsed.deadline !== null;

  let previewDeadline: number | null = null;
  if (useParsed) {
    previewDeadline = parsed.deadline;
  } else if (presetId === "custom") {
    const customMs = customDeadline ? new Date(customDeadline).getTime() : NaN;
    previewDeadline = Number.isFinite(customMs) ? customMs : null;
  } else {
    previewDeadline = resolvePresetDeadline(presetId, now);
  }

  const previewState =
    previewDeadline !== null && previewDeadline > now
      ? getTodoState({ completed: false, deadline: previewDeadline }, now)
      : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitNow = Date.now();
    const freshParsed = parseQuickTodo(rawInput, submitNow);
    const submitUsesParsed = !ignoreParsed && freshParsed.deadline !== null;

    const cleanTitle = (submitUsesParsed ? freshParsed.title : rawInput).trim();
    if (!cleanTitle) {
      onError("请输入事项名称");
      inputRef.current?.focus();
      return;
    }

    let deadline: number;
    if (submitUsesParsed && freshParsed.deadline !== null) {
      deadline = freshParsed.deadline;
    } else if (presetId === "custom") {
      deadline = new Date(customDeadline).getTime();
    } else {
      deadline = resolvePresetDeadline(presetId, submitNow);
    }

    if (!Number.isFinite(deadline) || deadline <= submitNow) {
      onError("请选择晚于当前时间的截止时间");
      if (presetId === "custom") customInputRef.current?.focus();
      return;
    }

    if (await onSubmitTodo(cleanTitle, deadline)) {
      setRawInput("");
      setIgnoreParsed(false);
      if (presetId === "custom") {
        setCustomDeadline("");
      }
      inputRef.current?.focus();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClearError();
      onClose();
      return;
    }
    if (event.key === "Enter" && event.nativeEvent.isComposing) {
      // 中文输入法选字回车时不提前提交。
      event.preventDefault();
    }
  }

  function selectPreset(nextPreset: QuickPresetId) {
    setPresetId(nextPreset);
    onClearError();
    if (nextPreset === "custom") {
      if (!customDeadline) {
        setCustomDeadline(toDateTimeLocalValue(now + 2 * 60 * 60 * 1000));
      }
      if (useParsed) setIgnoreParsed(true);
      window.requestAnimationFrame(() => customInputRef.current?.focus());
    } else {
      if (useParsed) setIgnoreParsed(true);
      inputRef.current?.focus();
    }
  }

  const shortcutHint = globalShortcut
    ? `Enter 保存 · Esc 收起 · 全局 ${globalShortcut}`
    : "Enter 保存 · Esc 收起 · 窗口内 Ctrl+N";

  return (
    <form className="quick-add" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
      <fieldset disabled={disabled}>
        <div className="quick-add-row">
          <input
            ref={inputRef}
            id="todo-title"
            aria-label="新增待办"
            value={rawInput}
            onChange={(event) => {
              setRawInput(event.target.value);
              setIgnoreParsed(false);
              onClearError();
            }}
            placeholder="输入待办，如：发周报 18:00 / 明天9点"
            autoComplete="off"
          />
          <button className="add-button" type="submit">添柴</button>
        </div>

        <div className="quick-presets" role="group" aria-label="快捷截止时间">
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="preset-chip"
              aria-pressed={!useParsed && presetId === preset.id}
              onClick={() => selectPreset(preset.id)}
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            className="preset-chip"
            aria-pressed={!useParsed && presetId === "custom"}
            onClick={() => selectPreset("custom")}
          >
            自定义
          </button>
        </div>

        {!useParsed && presetId === "custom" && (
          <input
            ref={customInputRef}
            id="todo-deadline"
            className="custom-deadline-input"
            aria-label="自定义截止时间"
            type="datetime-local"
            min={toDateTimeLocalValue(now)}
            value={customDeadline}
            onChange={(event) => {
              setCustomDeadline(event.target.value);
              onClearError();
            }}
          />
        )}

        <div className="quick-preview">
          <span className="quick-preview-time">
            {previewDeadline !== null && previewState ? (
              <>
                <span className="preview-dot" data-state={previewState} aria-hidden="true" />
                {useParsed ? `识别「${parsed.matchedText}」→ ` : "截止 "}
                {formatDeadline(previewDeadline, now)} · {formatRemaining(previewDeadline, now)}（
                {STATE_LABELS[previewState]}）
              </>
            ) : (
              "请选择晚于当前时间的截止时间"
            )}
          </span>
          {useParsed && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setIgnoreParsed(true);
                inputRef.current?.focus();
              }}
            >
              原样保留
            </button>
          )}
        </div>

        <p className="shortcut-hint">{shortcutHint}</p>
      </fieldset>
    </form>
  );
}
