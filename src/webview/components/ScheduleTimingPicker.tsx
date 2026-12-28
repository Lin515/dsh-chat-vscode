import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { secondPrecision, slashDate, zonedWallClock } from "../../shared/schedule";
import { ClockPicker } from "../../vendor/ui-schedule/ClockPicker";
import { DatePicker } from "../../vendor/ui-schedule/DatePicker";
import { consumeEscape } from "../escapeOwner";
import { IconClockOutline } from "../icons";
import { schedulePickerTranslate } from "../schedulePickerSurface";
import type { Texts } from "../texts";

interface ScheduleTimingPickerProps {
  id: string;
  kind: "date" | "time";
  value: string;
  timeZone: string;
  onChange: (value: string) => void;
  disabled: boolean;
  texts: Texts;
  locale: string | undefined;
}

/** 官方选择器只暂存字段。保存、取消、规则校验和时区解释一直由既有草稿链路负责。 */
export function ScheduleTimingPicker({ id, kind, value, timeZone, onChange, disabled, texts, locale }: ScheduleTimingPickerProps) {
  const [requestedOpen, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const open = requestedOpen && !disabled;
  const close = useCallback(() => setOpen(false), []);
  const finish = () => {
    close();
    anchorRef.current?.focus({ preventScroll: true });
  };
  // 在本次禁用提交内重置，避免保存快速结算、字段再次启用时复开面板。
  useLayoutEffect(() => { if (disabled) close(); }, [close, disabled]);

  const isDate = kind === "date";
  const label = isDate ? texts.scheduleFieldDate : texts.scheduleFieldTime;
  const display = isDate ? slashDate(value) : secondPrecision(value);
  const panelId = `${id}-panel`;
  const t = schedulePickerTranslate(texts, locale);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.defaultPrevented || disabled) return;
    if (event.key === "Escape" && open) {
      consumeEscape(event);
      finish();
    } else if (event.key === "ArrowDown" && event.target === anchorRef.current) {
      event.preventDefault();
      setOpen(true);
    }
  };

  return (
    <div className="schedule-field schedule-picker-field" onKeyDown={onKeyDown}>
      <label id={`${id}-label`} htmlFor={id}>{label}</label>
      <button
        ref={anchorRef}
        id={id}
        type="button"
        className="schedule-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-labelledby={`${id}-label ${id}-value`}
        title={display || label}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {isDate ? (
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.5" y="3.5" width="11" height="10" rx="2" />
            <path d="M2.5 6.5h11M5.5 2.5v2m5-2v2" />
          </svg>
        ) : <IconClockOutline size={15} />}
        <span id={`${id}-value`}>{display || texts.schedulePickerEmpty}</span>
      </button>
      {open && (isDate ? (
        <DatePicker open anchorRef={anchorRef} panelId={panelId} value={value} onClose={close} t={t}
          today={zonedWallClock(new Date().toISOString(), timeZone).slice(0, 10)}
          onPick={(date) => { onChange(date); finish(); }} />
      ) : (
        <ClockPicker open anchorRef={anchorRef} panelId={panelId} value={value}
          seconds onPick={onChange} onClose={close} onDone={finish} t={t} />
      ))}
    </div>
  );
}
