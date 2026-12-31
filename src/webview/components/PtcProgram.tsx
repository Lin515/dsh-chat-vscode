/**
 * PTC 程序调用的展开体：直接显示子调用清单，选中后在原框内切换详情。
 *
 * 子调用详情直接复用 `ToolRow` 的 sectionsOnly 形态：各分区作为外层唯一
 * `.row-body.tool-detail` 的直接子项呈现（不再嵌套第二个阅读框，也不重复页脚）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ToolCallView } from "../../shared/chat";
import { completeToolArgs } from "../../shared/toolCard";
import { consumeEscape } from "../escapeOwner";
import { splitPath } from "../pathDisplay";
import { useTexts, type Texts } from "../texts";
import { IconChevronLeft, IconChevronRight } from "../icons";
import { describeToolName } from "../toolRowDisplay";
import { formatDuration } from "./primitives";
import type { ToolRowFiles } from "./ToolRowFiles";
import { ToolSection } from "./ToolLayout";
import { detailsHeading } from "./ToolDetails";
import { extraHeading } from "./ExtraTools";

export interface SubCallProgress {
  total: number;
  completed: number;
  failed: number;
}

/** 子调用总数 / 已结算数 / 失败数。 */
export function subCallProgress(subCalls: readonly ToolCallView[]): SubCallProgress {
  let completed = 0;
  let failed = 0;
  for (const sub of subCalls) {
    if (sub.status === "error") failed += 1;
    if (sub.status !== "running" && sub.status !== "pending") completed += 1;
  }
  return { total: subCalls.length, completed, failed };
}

/** 并发子树按先序排列，清单末项不一定是最后启动的调用。 */
export function latestRunningSubCall(subCalls: readonly ToolCallView[]): ToolCallView | undefined {
  let latest: ToolCallView | undefined;
  for (const sub of subCalls) {
    if (sub.status !== "running" && sub.status !== "pending") continue;
    if (!latest || (sub.startedAt ?? 0) >= (latest.startedAt ?? 0)) latest = sub;
  }
  return latest;
}

function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

/** 一个子调用的动作标题与目标摘要（行头运行提示与明细列表共用）。 */
export function subCallTitle(sub: ToolCallView, texts: Texts) {
  const described = describeToolName(sub.name, texts);
  const extra = extraHeading(sub, texts, false);
  const details = extra === undefined ? detailsHeading(sub, texts, false) : undefined;
  let description: string | undefined;
  if (sub.name === "run_code") {
    const raw = completeToolArgs(sub.input ?? "")?.description;
    if (typeof raw === "string") description = firstLine(raw).trim() || undefined;
  }
  const heading = extra ?? details ?? (description === undefined ? undefined : { title: description });
  const action = heading?.title ?? (sub.name === "todo_write" ? texts.toolTodoTitle : sub.title || described.verb);
  let target = heading?.detail ?? "";
  if (target === "" && sub.name === "todo_write" && sub.todo !== undefined) {
    target = [texts.toolTodoProgress(sub.todo.done, sub.todo.total), sub.todo.active].filter(Boolean).join(" · ");
  }
  if (target === "") target = sub.detail ?? "";
  if (target === "" && sub.command !== undefined) target = firstLine(sub.command);
  if (target === "" && sub.filePath !== undefined) target = sub.filePath;
  return { action, target, icon: extra?.icon ?? described.icon, iconClass: described.iconClass };
}

function statusOf(sub: ToolCallView, texts: Texts): { text: string; tone: "running" | "error" | "stopped" } | undefined {
  if (sub.status === "running" || sub.status === "pending") return { text: texts.ptcStatusRunning, tone: "running" };
  if (sub.status === "error") return { text: texts.ptcStatusFailed, tone: "error" };
  if (sub.status === "stopped") return { text: texts.ptcStatusStopped, tone: "stopped" };
  return undefined;
}

function SubTarget({ value, title = value }: { value: string; title?: string }) {
  const path = splitPath(value);
  if (!path?.name) return <span className="ptc-sub-target" title={title}>{value}</span>;
  return (
    <span className="ptc-sub-target is-path" title={title}>
      <span className="row-detail-dir">{path.dir}</span>
      <span className="row-detail-name">{path.name}</span>
    </span>
  );
}

function metaOf(sub: ToolCallView, now: number): string {
  if (sub.readLines !== undefined) return `${sub.readLines.start}–${sub.readLines.end}`;
  if (sub.startedAt !== undefined && sub.endedAt !== undefined) return formatDuration(sub.endedAt - sub.startedAt);
  if (sub.startedAt !== undefined && (sub.status === "running" || sub.status === "pending")) {
    return formatDuration(Math.max(0, now - sub.startedAt));
  }
  return "";
}

export function ProgramCallBody({
  subCalls,
  filesFor,
  renderDetail,
}: {
  subCalls: readonly ToolCallView[];
  filesFor: (subCall: ToolCallView) => ToolRowFiles;
  renderDetail: (subCall: ToolCallView) => ReactNode;
}) {
  const texts = useTexts();
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const selectedIndex = selectedId === undefined ? -1 : subCalls.findIndex((sub) => sub.id === selectedId);
  const selected = selectedIndex >= 0 ? subCalls[selectedIndex] : undefined;
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const savedScrollRef = useRef(0);
  const restoreScrollRef = useRef<number | null>(null);
  const focusRowIdRef = useRef<string | null>(null);
  const focusBackRef = useRef(false);

  const models = useMemo(() => subCalls.map((sub) => subCallTitle(sub, texts)), [subCalls, texts]);

  const now = Date.now();

  const backToList = () => {
    if (selectedId === undefined) return;
    focusRowIdRef.current = selectedId;
    restoreScrollRef.current = savedScrollRef.current;
    setSelectedId(undefined);
  };

  useEffect(() => {
    if (selected === undefined) return;
    if (!focusBackRef.current) return;
    focusBackRef.current = false;
    backRef.current?.focus({ preventScroll: true });
  }, [selected]);

  // 返回列表：先恢复列表滚动位置，再把焦点还给刚才点开的那一行。
  useLayoutEffect(() => {
    if (selected !== undefined) return;
    const body = listRef.current;
    if (body !== null && restoreScrollRef.current !== null) {
      body.scrollTop = restoreScrollRef.current;
      restoreScrollRef.current = null;
    }
    const focusId = focusRowIdRef.current;
    if (body !== null && focusId !== null) {
      const buttons = body.querySelectorAll<HTMLButtonElement>("button[data-ptc-subcall-id]");
      for (const button of buttons) {
        if (button.dataset.ptcSubcallId === focusId) {
          button.focus({ preventScroll: true });
          break;
        }
      }
      focusRowIdRef.current = null;
    }
  }, [selected]);

  const openDetail = (id: string) => {
    savedScrollRef.current = listRef.current?.scrollTop ?? 0;
    focusBackRef.current = true;
    setSelectedId(id);
  };

  const stepDetail = (delta: number) => {
    const next = subCalls[selectedIndex + delta];
    if (selectedIndex < 0 || next === undefined) return;
    setSelectedId(next.id);
  };

  const selectedTitle = models[selectedIndex];
  const file = selected && filesFor(selected)?.single;
  const title = file?.title();
  const heading = selected && (
    <>
      <span className="ptc-sub-action">{selectedTitle?.action}</span>
      {selectedTitle?.target ? <SubTarget value={selectedTitle.target} title={title} /> : null}
    </>
  );
  return selected ? (
    <>
      <div
        className="ptc-sub-detail-bar"
        role="group"
        aria-label={texts.ptcDetailBarLabel}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          consumeEscape(event);
          backToList();
        }}
      >
        <button
          ref={backRef}
          type="button"
          className="ptc-sub-back"
          onClick={backToList}
          aria-label={texts.ptcDetailBack}
          title={texts.ptcDetailBack}
        >
          <IconChevronLeft size={14} />
          <span className="ptc-sub-back-text">{texts.ptcDetailBack}</span>
        </button>
        {file ? (
          <button type="button" className="ptc-sub-detail-title" title={title}
            aria-label={texts.openFileAria(file.path)} onClick={file.activate}>
            {heading}
          </button>
        ) : <span className="ptc-sub-detail-title">{heading}</span>}
        <button
          type="button"
          className={`ptc-sub-nav ptc-sub-prev${selectedIndex <= 0 ? " is-disabled" : ""}`}
          aria-label={texts.ptcDetailPrev}
          title={texts.ptcDetailPrev}
          aria-disabled={selectedIndex <= 0}
          onClick={() => stepDetail(-1)}
        >
          <IconChevronLeft size={14} />
        </button>
        <span className="ptc-sub-position">{texts.ptcDetailPosition(selectedIndex + 1, subCalls.length)}</span>
        <button
          type="button"
          className={`ptc-sub-nav ptc-sub-next${selectedIndex >= subCalls.length - 1 ? " is-disabled" : ""}`}
          aria-label={texts.ptcDetailNext}
          title={texts.ptcDetailNext}
          aria-disabled={selectedIndex >= subCalls.length - 1}
          onClick={() => stepDetail(1)}
        >
          <IconChevronRight size={14} />
        </button>
      </div>
      {renderDetail(selected)}
    </>
  ) : (
    <ToolSection className="ptc-sub-list-section" bodyClassName="ptc-sub-list-body" bodyRef={listRef}>
      <ul className="ptc-sub-list" aria-label={texts.ptcSubListLabel}>
        {subCalls.map((sub, index) => {
          const model = models[index];
          if (model === undefined) return null;
          const files = filesFor(sub);
          const single = files?.single;
          const status = statusOf(sub, texts);
          const meta = metaOf(sub, now);
          const rowRunning = sub.status === "running" || sub.status === "pending";
          return (
            <li key={sub.id}>
              <button
                type="button"
                className={`ptc-sub-row${single ? " is-file-openable" : ""}${status === undefined ? "" : ` is-${status.tone}`}`}
                title={single?.hint}
                data-ptc-subcall-id={sub.id}
                data-ptc-subcall-status={sub.status}
                onClick={(event) => {
                  if (!files?.tryOpen(event)) openDetail(sub.id);
                }}
              >
                <span className={`ptc-sub-icon node-icon ${model.iconClass}${rowRunning ? " icon-glow" : ""}`} aria-hidden="true">
                  {model.icon}
                </span>
                <span className="ptc-sub-action">{model.action}</span>
                {files?.labels ?? (
                  <SubTarget value={model.target} title={single && `${single.path}\n${single.hint}`} />
                )}
                {meta === "" ? null : <span className="ptc-sub-meta">{meta}</span>}
                {status === undefined ? null : <span className={`ptc-sub-status is-${status.tone}`}>{status.text}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </ToolSection>
  );
}
