/**
 * 专用工具行的界面：Office、CUA 动作、`cua_run_code` 源码与 `timeline_tasks` 任务卡。
 *
 * 数据由 `shared/extraTools.ts` 折好，这里只负责画：
 * - `extraHeading`：行头的标题 / 摘要 / CUA 动作图标（Office、源码、Timeline 的图标
 *   由 shell 负责，这里返回 undefined 的 icon）；
 * - `ExtraToolBody`：展开体。Office 只画结果文本（不画页面图片）；CUA 画 IN/OUT 卡，
 *   成功截图改用现有 `ImageGallery`；`cua_run_code` 画 TypeScript 代码块、OUT 与结果
 *   图库；Timeline 画官方的任务进展卡（任务行只读、无打开任务树按钮）。
 *
 * 外层唯一 `.row-body.tool-detail` 与段间分隔由行壳的统一布局负责；本组件的样式都在
 * `styles/extraTools.css`，由入口导入。断言见 `scripts/extraTools.test.ts`。
 */
import type { ReactNode } from "react";
import type { ToolCallView } from "../../shared/chat";
import type {
  CuaActionDetail,
  CuaActionKind,
  CuaActionModel,
  ExtraResultPart,
  ExtraToolView,
  TimelineTaskReceipt,
  TimelineTaskStatus,
} from "../../shared/extraTools";
import { keyChord, keyPlatformOf, modifiedLabel, type CuaKeyPlatform } from "../../shared/cuaKeys";
import { textsLocale, useTexts, type Texts } from "../texts";
import { dpLength } from "../uiScale";
import { IconCheck, IconChevronRight, IconClock } from "../icons";
import { CodeBlock } from "./CodeBlock";
import { ImageGallery } from "./Images";
import { IoSection, ToolSection } from "./ToolLayout";

// ---------- 行头 ----------

function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

function CuaGlyph({ size = 13, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      style={{ width: dpLength(size), height: dpLength(size) }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const CURSOR_KINDS: ReadonlySet<CuaActionKind> = new Set<CuaActionKind>([
  "click", "doubleClick", "rightClick", "middleClick", "mouseMove",
  "rightDoubleClick", "middleDoubleClick", "rightDoubleClickAndHold", "middleDoubleClickAndHold",
  "clickAndHold", "doubleClickAndHold", "rightClickAndHold", "middleClickAndHold",
  "mouseDown", "mouseUp", "rightMouseDown", "rightMouseUp", "middleMouseDown", "middleMouseUp",
  "drag", "rightDrag", "middleDrag", "scroll", "performAction", "selectText",
  "placeCursorBefore", "placeCursorAfter",
]);
const KEYBOARD_KINDS: ReadonlySet<CuaActionKind> = new Set<CuaActionKind>([
  "typeText", "paste", "pressKey", "keyDown", "keyUp", "setValue",
]);

/**
 * 动作图标：已在屏幕上的东西用指针、输入内容用键盘、截图用取景框、
 * 查找 / 打开 / 读取应用用窗口；方法未知时用通用星芒。
 */
function cuaActionIcon(kind: CuaActionKind | undefined): ReactNode {
  if (kind === "screenshot") {
    return (
      <CuaGlyph>
        <path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" />
        <circle cx="12" cy="12" r="3" />
      </CuaGlyph>
    );
  }
  if (kind !== undefined && KEYBOARD_KINDS.has(kind)) {
    return (
      <CuaGlyph>
        <rect x="3" y="6" width="18" height="12" rx="2" />
        <path d="M6.5 10h.01M9.5 10h.01M12.5 10h.01M15.5 10h.01M18 10h.01M8 14h8" />
      </CuaGlyph>
    );
  }
  if (kind !== undefined && CURSOR_KINDS.has(kind)) {
    return (
      <CuaGlyph>
        <path d="M5.5 3.5 18.5 10.6l-5.7 1.7-2.6 5.7z" />
      </CuaGlyph>
    );
  }
  if (kind !== undefined) {
    return (
      <CuaGlyph>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M3 9h18M6 7h.01M8.5 7h.01" />
      </CuaGlyph>
    );
  }
  return (
    <CuaGlyph>
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <path d="M18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
    </CuaGlyph>
  );
}

/** 按键记法选哪套系统：参数里只属于一家系统的名字先决定，否则回退 Windows 键名。 */
function platformOf(model: CuaActionModel): CuaKeyPlatform {
  const names = model.detail.type === "keys" ? [...model.detail.modifiers, model.detail.key] : model.modifiers;
  return keyPlatformOf(names) ?? "windows";
}

function actionTitle(model: CuaActionModel, platform: CuaKeyPlatform, texts: Texts): string {
  return model.kind === undefined
    ? texts.toolCuaTitle
    : modifiedLabel(model.modifiers, texts.toolCuaAction(model.kind), platform);
}

/** 滚动一个轴：0 行不写，英文按单复数。 */
function scrollText(lines: number, positive: "up" | "left", negative: "down" | "right", texts: Texts): string {
  if (lines === 0) return "";
  return texts.toolCuaScroll(lines > 0 ? positive : negative, Math.abs(lines));
}

function detailText(detail: CuaActionDetail, platform: CuaKeyPlatform, texts: Texts): string {
  switch (detail.type) {
    case "none":
      return "";
    case "plain":
      return detail.text;
    case "text":
      return texts.toolCuaQuoted(detail.text);
    case "keys":
      return keyChord(detail.modifiers, detail.key, platform);
    case "scroll": {
      const vertical = scrollText(detail.y, "up", "down", texts);
      const horizontal = scrollText(detail.x, "left", "right", texts);
      if (vertical === "" || horizontal === "") return vertical + horizontal;
      return texts.toolCuaPair(vertical, horizontal);
    }
  }
}

function imagePartText(part: Extract<ExtraResultPart, { type: "image" }>, texts: Texts): string {
  return `${part.name ?? part.attachmentId} (${texts.toolCuaImageSize(part.width, part.height, part.bytes)})`;
}

/** 结果部件的展示文本：`cua` 与 `cua_run_code` 共用，只由调用方决定拼接换行。 */
function resultPartText(part: ExtraResultPart, texts: Texts): string {
  return part.type === "text" ? part.text : part.type === "image" ? imagePartText(part, texts) : part.json;
}

/** 官方 `ActionRow.resultText`：结果块用换行直接连接。 */
function cuaResultText(result: readonly ExtraResultPart[], texts: Texts): string {
  return result.map((part) => resultPartText(part, texts)).join("\n");
}

/** 官方 `ToolRow.resultText`：前一块已以换行结尾时不重复补换行。 */
function toolRowResultText(result: readonly ExtraResultPart[], texts: Texts): string {
  return result
    .map((part) => resultPartText(part, texts))
    .reduce((text, part, index) => text + (index === 0 || text.endsWith("\n") ? "" : "\n") + part, "");
}

/** 进度百分比文本（官方 `formatProgress`，默认 2 位小数；未满 1 时不显示 100.00）。 */
function formatProgress(value: number, decimals = 2): string {
  const percent = Math.max(0, Math.min(1, value)) * 100;
  return Math.min(percent, value < 1 ? 100 - 10 ** -decimals : 100).toFixed(decimals);
}

function percentText(value: number): string {
  return `${formatProgress(value)}%`;
}

/** 前后显示值相同时只显示后值；否则 `before → after`。 */
function changeText(before: number, after: number): string {
  const from = percentText(before);
  const to = percentText(after);
  return from === to ? to : `${from} → ${to}`;
}

function timelineStatusLabel(status: TimelineTaskStatus, texts: Texts): string {
  return texts.toolTimelineStatus(status);
}

/**
 * 专用工具的行头（标题 / 摘要 / 图标）。
 * @param tool - 工具调用视图；读取其中的 `extra`。
 * @param texts - 当前语言词典。
 * @param open - 该行是否已展开；展开时 timeline 行头不重复任务摘要（官方 `DisclosureRow` 只保留标题）。
 * @returns 覆盖后的行头；没有专用视图时返回 undefined。
 */
export function extraHeading(
  tool: ToolCallView,
  texts: Texts,
  open = false,
): { title: string; detail?: string; icon?: ReactNode } | undefined {
  const extra = tool.extra;
  if (!extra) return undefined;
  switch (extra.kind) {
    case "office": {
      const title =
        extra.action === "render"
          ? texts.toolOfficeRender
          : extra.action === "convert"
            ? texts.toolOfficeConvert
            : texts.toolOfficeRecalculate;
      const detail = extra.state === "error" ? extra.errorSummary : extra.summary;
      return detail ? { title, detail } : { title };
    }
    case "cua": {
      const model: CuaActionModel = {
        kind: extra.action,
        modifiers: extra.modifiers,
        detail: extra.detail,
      };
      const platform = platformOf(model);
      const title = actionTitle(model, platform, texts);
      let detail = "";
      if (tool.status === "pending") {
        // 尚未派发：只有动作标签与图标（官方 preparing 行）。
      } else if (extra.state === "stopped") {
        detail = texts.toolCuaStopped;
      } else if (extra.state === "error") {
        const reason = firstLine(cuaResultText(extra.result, texts));
        detail = reason === "" ? texts.toolCuaFailed : texts.toolCuaFailedWith(reason);
      } else {
        detail = detailText(extra.detail, platform, texts);
      }
      return { title, icon: cuaActionIcon(extra.action), ...(detail === "" ? {} : { detail }) };
    }
    case "cua_run_code": {
      // 官方 `ProgramCallRow`：无子调用的程序行以 description 为标题，缺失时才回退通用标题。
      const title = extra.description ?? texts.toolCode;
      if (extra.state === "error") {
        const reason = firstLine(toolRowResultText(extra.result, texts));
        return reason === "" ? { title } : { title, detail: reason };
      }
      return { title };
    }
    case "timeline_tasks": {
      const receipt = extra.receipt;
      return open
        ? { title: texts.toolTimelineUpdate }
        : {
            title: texts.toolTimelineUpdate,
            detail: `${receipt.title} · ${changeText(receipt.before, receipt.after)}`,
          };
    }
  }
}

// ---------- 展开体 ----------

/**
 * 展开区的输入 / 输出段：与通用工具共用 `.tool-section.io-section` 结构，每段
 * 的复制按钮只出现在该段抬头；隐藏的输入 / 输出不渲染按钮。
 *
 * 输出段带图库时正文挂 `is-media`（通用工具的媒体豁免）：解除该分区限高，
 * 图文混合时由 `.tool-section-body.is-media > .io-text` 让正文自己限高滚动。
 */
function ExtraIoCard({
  input,
  output,
  failed,
  texts,
  media,
  active,
  openedWhileActive,
}: {
  input?: string;
  output?: string;
  failed: boolean;
  texts: Texts;
  media?: ReactNode;
  active?: boolean;
  openedWhileActive?: boolean;
}) {
  const hasInput = input !== undefined && input !== "";
  const hasOutput = output !== undefined && output !== "";
  if (!hasInput && !hasOutput && !media) return null;
  return (
    <>
      {hasInput ? (
        <IoSection
          label={texts.toolInput}
          copyText={input}
          copyTitle={texts.toolCopyInput}
          active={active}
          openedWhileActive={openedWhileActive}
        >
          <span className="io-text">{input}</span>
        </IoSection>
      ) : null}
      {hasOutput || media ? (
        <IoSection
          label={texts.toolOutput}
          copyText={hasOutput ? output : undefined}
          copyTitle={texts.toolCopyOutput}
          bodyClassName={media ? "is-media" : undefined}
          active={active}
          openedWhileActive={openedWhileActive}
        >
          {hasOutput ? (
            <span className={`io-text${failed ? " is-error" : ""}`} data-error={failed || undefined}>
              {output}
            </span>
          ) : null}
          {media}
        </IoSection>
      ) : null}
    </>
  );
}

/** 参数 JSON 按模型写的原样美化；解析不了（半截）就原样保留。 */
function formatArguments(argsRaw: string): string {
  try {
    return JSON.stringify(JSON.parse(argsRaw), null, 2);
  } catch {
    return argsRaw;
  }
}

function TimelineGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg
      style={{ width: dpLength(size), height: dpLength(size) }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3.5 4.75v2M3.5 9.25v2" />
      <circle cx="3.5" cy="3.5" r="1.25" />
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="3.5" cy="12.5" r="1.25" />
      <path d="M7 3.5h6M7 8h4M7 12.5h6" />
    </svg>
  );
}

function TimelineStatusGlyph({ status }: { status: TimelineTaskStatus }) {
  if (status === "done") return <IconCheck size={14} />;
  if (status === "active") return <IconClock size={14} />;
  return <span className="extra-timeline-dot" />;
}

/**
 * 官方 `TaskCard` 的任务进展卡：标题与进度、分支与时间 / 间隔、任务列表、静态的
 * 「另有 N 项更新」。任务行只读（没有 Timeline 侧栏，不挂无动作的按钮）。
 */
function TimelineCard({ receipt, texts }: { receipt: TimelineTaskReceipt; texts: Texts }) {
  const locale = textsLocale(texts) === "zh" ? "zh-CN" : "en-US";
  const gap = receipt.previousAt === null ? null : receipt.at - receipt.previousAt;
  const minutes = gap === null ? 0 : Math.floor(gap / 60000);
  const hours = Math.floor(minutes / 60);
  const duration =
    minutes < 1
      ? `< 1 ${texts.toolTimelineMinutes}`
      : [
          hours > 0 ? `${hours} ${texts.toolTimelineHours}` : "",
          minutes % 60 > 0 ? `${minutes % 60} ${texts.toolTimelineMinutes}` : "",
        ]
          .filter(Boolean)
          .join(" ");
  const gapLabel = texts.toolTimelineGap(duration);
  const at = new Date(receipt.at);
  const timeText = at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  const beforeText = formatProgress(receipt.before);
  const afterText = formatProgress(receipt.after);
  const overall = changeText(receipt.before, receipt.after);
  return (
    <div className="extra-timeline">
      <section
        className="tool-section extra-timeline-card"
        aria-label={receipt.title}
        data-increased={receipt.after > receipt.before}
      >
        <div className="tool-section-head extra-timeline-head">
          <header className="extra-timeline-heading">
            <strong title={receipt.title}>
              <TimelineGlyph />
              <span>{receipt.title}</span>
            </strong>
            <div className="extra-timeline-progress" aria-label={`${texts.toolTimelineProgress}: ${overall}`}>
              {beforeText === afterText ? null : (
                <>
                  <strong>
                    {beforeText}
                    <span>%</span>
                  </strong>
                  <IconChevronRight size={12} />
                </>
              )}
              <strong>
                {afterText}
                <span>%</span>
              </strong>
            </div>
          </header>
          <div className="extra-timeline-meta">
            <span>{receipt.branch ?? ""}</span>
            <span title={at.toLocaleString(locale)}>
              <time dateTime={at.toISOString()}>{timeText}</time>
              {gap !== null && gap >= 0 ? <> · {gapLabel}</> : null}
            </span>
          </div>
        </div>
        <div className="tool-section-body extra-timeline-body">
          <ul className="extra-timeline-tasks">
            {receipt.tasks.map((task) => {
              const statusLabel = timelineStatusLabel(task.status, texts);
              const taskChange = changeText(task.before, task.after);
              const taskBefore = percentText(task.before);
              const taskAfter = percentText(task.after);
              const badge = task.status === "blocked" || task.status === "paused" || task.status === "retired";
              return (
                <li key={task.id}>
                  <div
                    className="extra-timeline-task"
                    data-status={task.status}
                    title={`${task.title}\n${statusLabel}${task.note ? ` · ${task.note}` : ""}`}
                    aria-label={`${task.title} · ${statusLabel} · ${taskChange}`}
                  >
                    <span className="extra-timeline-status" aria-hidden="true">
                      <TimelineStatusGlyph status={task.status} />
                    </span>
                    <span className="extra-timeline-copy">
                      <span>{task.title}</span>
                      <span>{task.note}</span>
                    </span>
                    {badge ? <span className="extra-timeline-state">{statusLabel}</span> : null}
                    <span className="extra-timeline-task-progress">
                      {taskBefore === taskAfter ? null : (
                        <>
                          <span>{taskBefore}</span>
                          <IconChevronRight size={10} />
                        </>
                      )}
                      <span>{taskAfter}</span>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
          {receipt.total > receipt.tasks.length ? (
            <div className="extra-timeline-more">
              {texts.toolTimelineMore(receipt.total - receipt.tasks.length)}
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

/**
 * 专用工具的展开体。
 * @param props.view - `extraToolOf` 折好的视图。
 * @param props.tool - 工具调用视图（结果图的 data URL 只从这里取，视图里没有字节）。
 * @returns 展开体内容。
 */
export function ExtraToolBody({
  view,
  tool,
  openedWhileActive = false,
}: {
  view: ExtraToolView;
  tool: ToolCallView;
  openedWhileActive?: boolean;
}) {
  const texts = useTexts();
  const active = view.kind !== "timeline_tasks" && view.state === "running";
  switch (view.kind) {
    case "office": {
      if (view.output === undefined) return null;
      return (
        <ExtraIoCard
          output={view.output}
          failed={view.state === "error"}
          texts={texts}
          active={active}
          openedWhileActive={openedWhileActive}
        />
      );
    }
    case "cua": {
      const images = (tool.images ?? []).filter((src) => src !== "");
      const screenshot =
        view.state === "ok" &&
        view.action === "screenshot" &&
        (tool.images?.length ?? 0) > 0 &&
        images.length === (tool.images?.length ?? 0);
      if (screenshot) {
        return (
          <ToolSection bodyClassName="extra-cua-gallery is-media">
            <ImageGallery alt={texts.toolImageAlt} sources={images.map((src) => ({ src }))} />
          </ToolSection>
        );
      }
      const output = cuaResultText(view.result, texts);
      return (
        <ExtraIoCard
          input={view.argsRaw === "" ? undefined : formatArguments(view.argsRaw)}
          output={output}
          failed={view.state === "error"}
          texts={texts}
          active={active}
          openedWhileActive={openedWhileActive}
        />
      );
    }
    case "cua_run_code": {
      const output = toolRowResultText(view.result, texts);
      const images = (tool.images ?? []).filter((src) => src !== "");
      const media =
        images.length > 0 ? (
          <ImageGallery alt={texts.toolImageAlt} sources={images.map((src) => ({ src }))} />
        ) : undefined;
      // 源码段与输出段同属外层唯一阅读框，由横线分隔；源码抬头固定，正文独立滚动。
      return (
        <>
          {view.body !== undefined ? (
            <CodeBlock
              toolSection
              title={texts.toolSourceCode}
              lang="typescript"
              code={view.body}
              phase={view.state === "running" ? "streaming" : "settled"}
              active={active}
              openedWhileActive={openedWhileActive}
            />
          ) : null}
          <ExtraIoCard
            output={output === "" ? undefined : output}
            failed={view.state === "error"}
            texts={texts}
            media={media}
            active={active}
            openedWhileActive={openedWhileActive}
          />
        </>
      );
    }
    case "timeline_tasks":
      return <TimelineCard receipt={view.receipt} texts={texts} />;
  }
}
