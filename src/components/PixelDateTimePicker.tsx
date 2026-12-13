import { type WheelEvent, useEffect, useState } from "react";
import {
  WEEKDAY_LABELS,
  applySelectedDay,
  buildMonthGrid,
  isSameDayParts,
  setLocalTimeParts,
} from "../utils/calendar";

import { formatDeadline } from "../utils/urgency";

interface PixelDateTimePickerProps {
  value: number;
  now: number;
  disabled?: boolean;
  onChange: (nextTimestamp: number) => void;
  onConfirm?: () => void;
}

const MINUTE_QUICK_STOPS = [0, 15, 30, 45] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseBoundedTimeDigits(raw: string, max: number): number | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const lastTwo = Number(digits.slice(-2));
  if (lastTwo <= max) return lastTwo;
  return Number(digits.slice(-1));
}

export function PixelDateTimePicker({
  value,
  now,
  disabled = false,
  onChange,
  onConfirm,
}: PixelDateTimePickerProps) {
  const selected = new Date(value);
  const [viewYear, setViewYear] = useState(() => selected.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => selected.getMonth());

  // 外部重置目标时间（如切换编辑不同待办）时，将日历视图同步到对应月份。
  useEffect(() => {
    const d = new Date(value);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  }, [value]);

  const cells = buildMonthGrid(viewYear, viewMonth, now);
  const selectedHour = selected.getHours();
  const selectedMinute = selected.getMinutes();
  const isInvalidPast = value <= now;

  function shiftMonth(delta: number) {
    const shifted = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(shifted.getFullYear());
    setViewMonth(shifted.getMonth());
  }

  function jumpToOffsetDays(days: number) {
    const base = new Date(now);
    const target = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
    const nextTs = applySelectedDay(value, target.getFullYear(), target.getMonth(), target.getDate(), now);
    setViewYear(target.getFullYear());
    setViewMonth(target.getMonth());
    onChange(nextTs);
  }

  function stepHour(delta: number) {
    onChange(setLocalTimeParts(value, selectedHour + delta, selectedMinute));
  }

  function stepMinute(delta: number) {
    onChange(setLocalTimeParts(value, selectedHour, selectedMinute + delta));
  }

  function handleHourWheel(event: WheelEvent<HTMLDivElement>) {
    if (disabled) return;
    event.preventDefault();
    stepHour(event.deltaY < 0 ? 1 : -1);
  }

  function handleMinuteWheel(event: WheelEvent<HTMLDivElement>) {
    if (disabled) return;
    event.preventDefault();
    stepMinute(event.deltaY < 0 ? 5 : -5);
  }

  return (
    <div className="pixel-picker" role="group" aria-label="自定义截止日期与时间">
      <div className="pixel-picker-head">
        <div className="pixel-picker-nav">
          <button
            type="button"
            className="pixel-nav-btn"
            disabled={disabled}
            aria-label="上个月"
            onClick={() => shiftMonth(-1)}
          >
            ‹
          </button>
          <span className="pixel-picker-month">
            {viewYear}年{pad2(viewMonth + 1)}月
          </span>
          <button
            type="button"
            className="pixel-nav-btn"
            disabled={disabled}
            aria-label="下个月"
            onClick={() => shiftMonth(1)}
          >
            ›
          </button>
        </div>
        <div className="pixel-day-jumps">
          <button
            type="button"
            className="pixel-mini-btn"
            disabled={disabled}
            onClick={() => jumpToOffsetDays(0)}
          >
            今天
          </button>
          <button
            type="button"
            className="pixel-mini-btn"
            disabled={disabled}
            onClick={() => jumpToOffsetDays(1)}
          >
            明天
          </button>
        </div>
      </div>

      <div className="pixel-weekdays" aria-hidden="true">
        {WEEKDAY_LABELS.map((dayLabel) => (
          <span key={dayLabel}>{dayLabel}</span>
        ))}
      </div>

      <div className="pixel-days-grid">
        {cells.map((cell) => {
          const isSelected = isSameDayParts(value, cell.year, cell.month, cell.day);
          return (
            <button
              key={`${cell.year}-${cell.month}-${cell.day}`}
              type="button"
              className="pixel-day-cell"
              disabled={disabled || cell.isPastDay}
              data-outside={!cell.inCurrentMonth ? "true" : undefined}
              data-today={cell.isToday ? "true" : undefined}
              aria-pressed={isSelected}
              onClick={() => {
                const nextTs = applySelectedDay(value, cell.year, cell.month, cell.day, now);
                setViewYear(cell.year);
                setViewMonth(cell.month);
                onChange(nextTs);
              }}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      <div className="pixel-time-bar">
        <div className="pixel-clock-controls">
          <div
            className="pixel-stepper"
            title="滚轮或按钮调整小时"
            onWheel={handleHourWheel}
          >
            <button
              type="button"
              className="pixel-step-btn"
              disabled={disabled}
              aria-label="减少一小时"
              onClick={() => stepHour(-1)}
            >
              −
            </button>
            <input
              type="text"
              inputMode="numeric"
              className="pixel-time-num"
              aria-label="小时"
              disabled={disabled}
              value={pad2(selectedHour)}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                const parsed = parseBoundedTimeDigits(event.target.value, 23);
                if (parsed !== null) {
                  onChange(setLocalTimeParts(value, parsed, selectedMinute));
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  stepHour(1);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  stepHour(-1);
                }
              }}
            />
            <button
              type="button"
              className="pixel-step-btn"
              disabled={disabled}
              aria-label="增加一小时"
              onClick={() => stepHour(1)}
            >
              +
            </button>
          </div>

          <span className="pixel-clock-colon" aria-hidden="true">:</span>

          <div
            className="pixel-stepper"
            title="滚轮或按钮调整分钟"
            onWheel={handleMinuteWheel}
          >
            <button
              type="button"
              className="pixel-step-btn"
              disabled={disabled}
              aria-label="减少五分钟"
              onClick={() => stepMinute(-5)}
            >
              −
            </button>
            <input
              type="text"
              inputMode="numeric"
              className="pixel-time-num"
              aria-label="分钟"
              disabled={disabled}
              value={pad2(selectedMinute)}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                const parsed = parseBoundedTimeDigits(event.target.value, 59);
                if (parsed !== null) {
                  onChange(setLocalTimeParts(value, selectedHour, parsed));
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  stepMinute(5);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  stepMinute(-5);
                }
              }}
            />
            <button
              type="button"
              className="pixel-step-btn"
              disabled={disabled}
              aria-label="增加五分钟"
              onClick={() => stepMinute(5)}
            >
              +
            </button>
          </div>
        </div>

        <div className="pixel-minute-stops" role="group" aria-label="快捷分钟">
          {MINUTE_QUICK_STOPS.map((minute) => (
            <button
              key={minute}
              type="button"
              className="pixel-mini-btn"
              disabled={disabled}
              aria-pressed={selectedMinute === minute}
              onClick={() => onChange(setLocalTimeParts(value, selectedHour, minute))}
            >
              :{pad2(minute)}
            </button>
          ))}
        </div>
      </div>

      {isInvalidPast && (
        <p className="pixel-picker-warn">当前所选时刻已过去，请向后调整时间</p>
      )}

      {onConfirm && (
        <div className="pixel-picker-footer">
          <span className="pixel-picker-summary">{formatDeadline(value, now)}</span>
          <button
            type="button"
            className="pixel-confirm-btn"
            disabled={disabled || isInvalidPast}
            onClick={onConfirm}
          >
            确定
          </button>
        </div>
      )}
    </div>
  );
}
