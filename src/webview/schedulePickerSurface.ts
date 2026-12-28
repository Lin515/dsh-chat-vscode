/** 官方日期和时钟面板与 VS Code webview 的词典、几何和焦点接缝。 */
import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";
import type { Texts } from "./texts";
import { dp, useUiScale } from "./uiScale";

const pickerText = {
  "frequency.weekday.1": "scheduleWeekday1",
  "frequency.weekday.2": "scheduleWeekday2",
  "frequency.weekday.3": "scheduleWeekday3",
  "frequency.weekday.4": "scheduleWeekday4",
  "frequency.weekday.5": "scheduleWeekday5",
  "frequency.weekday.6": "scheduleWeekday6",
  "frequency.weekday.7": "scheduleWeekday7",
  "timing.date": "scheduleFieldDate",
  "timing.time": "scheduleFieldTime",
  "timing.prevMonth": "schedulePickerPreviousMonth",
  "timing.nextMonth": "schedulePickerNextMonth",
  "timing.hour": "schedulePickerHour",
  "timing.minute": "schedulePickerMinute",
  "timing.second": "schedulePickerSecond",
  "timing.done": "schedulePickerDone",
} as const satisfies Record<string, keyof Texts>;

export type SchedulePickerKey = keyof typeof pickerText | "time.locale";
export type SchedulePickerTranslate = (key: SchedulePickerKey) => string;

export function schedulePickerTranslate(texts: Texts, locale: string | undefined): SchedulePickerTranslate {
  return (key) => key === "time.locale" ? locale ?? "en" : texts[pickerText[key]];
}

export const datePickerClasses = {
  calendar: "schedule-calendar",
  head: "schedule-calendar-head",
  nav: "schedule-calendar-nav",
  title: "schedule-calendar-title",
  grid: "schedule-calendar-grid",
  week: "schedule-calendar-week",
  weekday: "schedule-calendar-weekday",
  blank: "schedule-calendar-blank",
  cell: "schedule-calendar-day",
  selected: "is-selected",
} as const;

export const clockPickerClasses = {
  clock: "schedule-clock",
  columns: "schedule-clock-columns",
  column: "schedule-clock-column",
  columnGroup: "schedule-clock-column-group",
  columnLabel: "schedule-clock-column-label",
  option: "schedule-clock-option",
  optionLabel: "schedule-clock-option-label",
  selected: "is-selected",
  footer: "schedule-clock-footer",
  done: "schedule-clock-done",
} as const;

export function pickerClassNames(...classes: (string | false | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}

/** 先试锚点下方，再翻到上方；都不够时宁可与锚点相叠，也不把内容裁到视口外。 */
export function schedulePickerPlacement(
  anchor: Pick<DOMRect, "left" | "top" | "bottom">,
  panel: Pick<DOMRect, "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
  scale = 1,
): { left: number; top: number } {
  const edge = dp(6, scale);
  const gap = dp(4, scale);
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - panel.height;
  const lastTop = Math.max(edge, viewportHeight - edge - panel.height);
  return {
    left: Math.max(edge, Math.min(anchor.left, viewportWidth - edge - panel.width)),
    top: Math.max(edge, Math.min(below <= lastTop || above < edge ? below : above, lastTop)),
  };
}

/** 只滚时钟选项所在列；不要让 scrollIntoView 顺着 portal 去移动抽屉或整个页面。 */
export function revealClockOption(option: HTMLDivElement | undefined): void {
  const column = option?.parentElement;
  if (!option || !column) return;
  const item = option.getBoundingClientRect();
  const list = column.getBoundingClientRect();
  if (item.top < list.top) column.scrollTop += item.top - list.top;
  else if (item.bottom > list.bottom) column.scrollTop += item.bottom - list.bottom;
}

interface SchedulePickerSurfacePort {
  anchorRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  onClose: () => void;
}

export function useSchedulePickerSurface({ anchorRef, panelRef, open, onClose }: SchedulePickerSurfacePort) {
  const scale = useUiScale();
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!open || !anchor || !panel) return;

    let frame: number | undefined;
    const place = () => {
      frame = undefined;
      const rect = anchor.getBoundingClientRect();
      const { innerWidth, innerHeight } = window;
      if (rect.bottom < 0 || rect.top > innerHeight) {
        onClose();
        return;
      }
      const { left, top } = schedulePickerPlacement(rect, panel.getBoundingClientRect(), innerWidth, innerHeight, scale);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    };
    const schedulePlace = () => { frame ??= window.requestAnimationFrame(place); };
    const closeOnFocusLeaving = (event: FocusEvent) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !panel.contains(event.target)) onClose();
    };

    place();
    window.addEventListener("resize", schedulePlace);
    // 捕获抽屉等内部滚动容器的不冒泡 scroll 事件；面板内部的滚动不改变锚点位置。
    const followScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !panel.contains(event.target)) schedulePlace();
    };
    window.addEventListener("scroll", followScroll, true);
    document.addEventListener("focusin", closeOnFocusLeaving);
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedulePlace);
    resize?.observe(anchor);
    resize?.observe(panel);
    // 锚点滚入抽屉的裁剪区后关闭：不能让一个失去入口的弹层悬着遮住标题或其他任务。
    const visibility = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) onClose();
    });
    visibility?.observe(anchor);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedulePlace);
      window.removeEventListener("scroll", followScroll, true);
      document.removeEventListener("focusin", closeOnFocusLeaving);
      resize?.disconnect();
      visibility?.disconnect();
    };
  }, [anchorRef, panelRef, open, onClose, scale]);

  return (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Tab") return;
    // portal 在 #root 之外；离开首／尾项时回触发器，下一个 Tab 从表单原位继续。
    const entries = event.currentTarget.querySelectorAll('button:not(:disabled), [tabindex="0"]');
    if (event.target !== entries[event.shiftKey ? 0 : entries.length - 1]) return;
    event.preventDefault();
    onClose();
    anchorRef.current?.focus({ preventScroll: true });
  };
}
