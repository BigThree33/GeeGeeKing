import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { PixelDateTimePicker } from "./PixelDateTimePicker";
import { nextQuarterHour } from "../utils/calendar";
import {
  type QuickPresetId,
  getQuickPresets,
  parseQuickTodo,
  resolvePresetDeadline,
} from "../utils/timeParser";
import { STATE_LABELS, formatDeadline, formatRemaining, getTodoState } from "../utils/urgency";

interface QuickAddBarProps {
  isOpen: boolean;
  focusToken: number;
  now: number;
  disabled: boolean;
  onSubmitTodo: (title: string, deadline: number) => Promise<boolean>;
  onError: (message: string) => void;
  onClearError: () => void;
  onClose: () => void;
}

const PRESET_STORAGE_KEY = "geegeeking_quick_preset";
const STORED_PRESETS = new Set<QuickPresetId>(["30m", "1h", "2h", "3h"]);

function loadSavedPreset(): QuickPresetId {
  try {
    const saved = window.localStorage.getItem(PRESET_STORAGE_KEY) as QuickPresetId | null;
    if (saved && STORED_PRESETS.has(saved)) return saved;
  } catch {
    // 忽略受限环境下的存储异常
  }
  return "3h";
}

export function QuickAddBar({
  isOpen,
  focusToken,
  now,
  disabled,
  onSubmitTodo,
  onError,
  onClearError,
  onClose,
}: QuickAddBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const customTriggerRef = useRef<HTMLButtonElement>(null);
  const [rawInput, setRawInput] = useState("");
  const [presetId, setPresetId] = useState<QuickPresetId>(loadSavedPreset);
  const [customDeadline, setCustomDeadline] = useState<number>(() =>
    nextQuarterHour(Date.now() + 2 * 60 * 60 * 1000),
  );
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [ignoreParsed, setIgnoreParsed] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setIsPickerOpen(false);
      return;
    }
    // 窗口刚从最小化或后台唤起时，下一帧补一次聚焦确保光标落入输入框。
    inputRef.current?.focus();
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, focusToken]);

  useEffect(() => {
    if (!isPickerOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        customTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setIsPickerOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isPickerOpen]);

  if (!isOpen) return null;

  const presets = getQuickPresets(now);
  const parsed = parseQuickTodo(rawInput, now);
  const useParsed = !ignoreParsed && parsed.deadline !== null;

  let previewDeadline: number;
  if (useParsed && parsed.deadline !== null) {
    previewDeadline = parsed.deadline;
  } else if (presetId === "custom") {
    previewDeadline = customDeadline;
  } else {
    previewDeadline = resolvePresetDeadline(presetId, now);
  }

  const previewState =
    previewDeadline > now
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
      deadline = customDeadline;
    } else {
      deadline = resolvePresetDeadline(presetId, submitNow);
    }

    if (!Number.isFinite(deadline) || deadline <= submitNow) {
      onError("请选择晚于当前时间的截止时间");
      return;
    }

    if (await onSubmitTodo(cleanTitle, deadline)) {
      setRawInput("");
      setIgnoreParsed(false);
      setIsPickerOpen(false);
      if (presetId === "custom") {
        setCustomDeadline(nextQuarterHour(Date.now() + 2 * 60 * 60 * 1000));
      }
      onClose();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (isPickerOpen) {
        setIsPickerOpen(false);
        inputRef.current?.focus();
        return;
      }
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
    onClearError();
    if (useParsed) setIgnoreParsed(true);
    if (nextPreset === "custom") {
      if (presetId === "custom") {
        setIsPickerOpen((open) => !open);
      } else {
        setPresetId("custom");
        if (customDeadline <= now) {
          setCustomDeadline(nextQuarterHour(now + 2 * 60 * 60 * 1000));
        }
        setIsPickerOpen(true);
      }
      return;
    }

    setPresetId(nextPreset);
    setIsPickerOpen(false);
    if (STORED_PRESETS.has(nextPreset)) {
      try {
        window.localStorage.setItem(PRESET_STORAGE_KEY, nextPreset);
      } catch {
        // 忽略存储异常
      }
    }
    inputRef.current?.focus();
  }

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
            ref={customTriggerRef}
            type="button"
            className="preset-chip"
            aria-pressed={!useParsed && presetId === "custom"}
            aria-expanded={!useParsed && isPickerOpen}
            onClick={() => selectPreset("custom")}
          >
            自定义
          </button>
        </div>

        <div className="quick-preview">
          <span className="quick-preview-time">
            {previewState ? (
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
      </fieldset>

      {!useParsed && isPickerOpen && (
        <div ref={popoverRef} className="picker-popover">
          <PixelDateTimePicker
            value={customDeadline}
            now={now}
            disabled={disabled}
            onChange={(nextTs) => {
              setCustomDeadline(nextTs);
              onClearError();
            }}
            onConfirm={() => {
              setIsPickerOpen(false);
              inputRef.current?.focus();
            }}
          />
        </div>
      )}
    </form>
  );
}
