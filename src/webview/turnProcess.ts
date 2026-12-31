import type { MessageView, Segment, ToolCallView } from "../shared/chat";
import { completeToolArgs } from "../shared/toolCard";
import {
  stepRunsGrouped,
  type CollapseTiming,
  type ChatPresentationPolicy,
} from "../shared/transcriptView";
import type { Texts } from "./texts";

/**
 * 工作步骤的过程分组、活动摘要与组标题（对齐官方 `ui-chat` 的
 * `process-groups.ts` / `process-activity.ts` / `step-process.ts`）。
 *
 * ## 与官方同一套读法
 *
 * - **回复（`text`）与轮级提示（`notice`）在过程之外**：始终可见，并把过程切成
 *   前后几组（官方「每次回复都会截断二级组」；提示、失败、停止理由也在整轮折叠之外）。
 * - **其余段都是过程**：思考、工具、上下文注入、命令、问卷 / 审批记录、图片、未知块。
 * - 相邻过程段合成一个**过程组**；组头回答「这一组做了什么」——已结束的组按类别
 *   计数取前三类做摘要，未结束的组显示最近运行的活动；标准 / 详细还追加当前命令、
 *   路径、查询或运行中推理的实时详情（见 `processGroupTitle`）。
 * - 组标题的措辞、类别划分与计数规则照官方 `process-activity.ts` 与 `zh` / `en`
 *   词典（`message.stepProcess.*`）。思考不增加工具计数；全是上下文注入的组记
 *   `context`；子代理派发归 `subagents` 类。
 *
 * ## 四档展示策略
 *
 * 策略本体在 `shared/transcriptView.ts`（与官方 `presentation-policy.ts` 同表）：
 * 简洁 / 标准 / 详细都会把符合条件的已完成轮次折到整轮控件后面，完全展开不折；
 * 简洁 / 标准始终用过程组头，详细只在轮次结束后分组（运行中平铺），完全展开不分组；
 * 简洁不显示实时详情与已结算推理预览，完全展开让程序调用行始终展开。
 * 收起时机为 `next-input` 时，最新交互段保持运行中的呈现（整轮展开、详细平铺），
 * 直到下一次普通输入；`foldedReplies: "final"` 时阶段回复随过程折叠，只留最终回答。
 *
 * 本扩展按助手消息（轮次被插话切开的每一段）承载这些规则；纯函数、不引 React，
 * 断言见 `scripts/turnProcess.test.ts`。
 */

/** 过程活动的类别（官方 `ProcessActivity`，与界面词典的键一一对应）。 */
export type ProcessActivity =
  | "thinking"
  | "read"
  | "readImage"
  | "search"
  | "write"
  | "edit"
  | "commands"
  | "code"
  | "webSearch"
  | "webFetch"
  | "subagents"
  | "plan"
  | "questions"
  | "tools"
  | "context";

/** 可以「正在运行」的活动：思考与上下文注入不算运行中的工具。 */
export type RunningProcessActivity = Exclude<ProcessActivity, "thinking" | "context">;

export interface ProcessCount {
  kind: ProcessActivity;
  count: number;
}

/** 一个过程组的摘要（官方 `ProcessActivitySummary`）。 */
export interface ProcessActivitySummary {
  /** 按调用次数降序、次数相同按首次出现排序的类别计数（不含思考）。 */
  counts: ProcessCount[];
  /** 最近正在运行的工具类别；组结束后缺席。 */
  running?: RunningProcessActivity;
  /** 当前命令、路径、查询、提问或运行中推理的实时详情（单行、最多 160 字符）。 */
  runningDetail: string;
  /** 最新工具仍处于准备阶段（扩展的 `pending` 状态）。 */
  preparing?: boolean;
}

/** 一个过程组：相邻过程段，按回复 / 提示或轮次结束划界。 */
export interface ProcessGroup {
  /** 组头锚点 = 首段 id；也是界面展开状态的键。 */
  anchorId: string;
  segments: readonly Segment[];
  /** 组已结束（轮次已结束，或被后面的回复 / 提示截断）；结束的组不再显示实时详情。 */
  closed: boolean;
  summary: ProcessActivitySummary;
}

/** 一条消息的过程展示计划。 */
export interface TurnProcessPlan {
  groups: readonly ProcessGroup[];
  /** 段 id → 所属过程组；查不到 = 段不在任何过程组里（回复 / 提示）。 */
  bySegment: ReadonlyMap<string, ProcessGroup>;
  /** 这一轮的过程是否用过程组头承载（`stepRunsGrouped`）。 */
  grouped: boolean;
  /** 「仅最终回答」下留在整轮折叠之外的正文段 id（缺省为空：全部回复都在折叠之外）。 */
  finalAnswerIds: ReadonlySet<string>;
  /** 整轮收起时隐藏的段 id：过程段，以及「仅最终回答」下的阶段回复。 */
  foldedIds: ReadonlySet<string>;
  /** 是否确有可折叠内容（决定整轮控件能否点击；只有回复时不可折叠）。 */
  hasFoldableContent: boolean;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

/**
 * 本轮最后一段正文——轮尾复制按钮的载荷来源，也是官方「最终答案」的近似。
 *
 * 只取最后一段 `text`，**不跨工具节点拼接**（用户 2026-11-02 口径）。没有正文时
 * 返回 `undefined`：没有可复制的内容，就不画按钮。
 */
export function lastTextSegment(
  segments: readonly Segment[],
): Extract<Segment, { kind: "text" }> | undefined {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.kind === "text") return segment;
  }
  return undefined;
}

/** 段是否属于过程（回复与轮级提示在过程之外，始终可见）。 */
export function isProcessSegment(segment: Segment): boolean {
  return segment.kind !== "text" && segment.kind !== "notice";
}

/**
 * 最终回答的正文段（官方 `latestAnswer`）：最后一个 Step 中已结算的助手回复，
 * 要求有可见正文且该 Step 没有工具调用。最后一个 Step 带工具调用时没有最终回答。
 *
 * 本扩展的助手消息以 `step` 标出各段所属步骤；缺失步骤信息的历史窗口退回
 * 「最后一个非提示段是正文」这一近似。界面以每条助手消息为一个整轮折叠单位，
 * 所以这里的「最终」也是相对该消息而言。
 */
export function finalAnswerSegmentIds(segments: readonly Segment[]): ReadonlySet<string> {
  let lastStep: number | undefined;
  for (const segment of segments) {
    if (typeof segment.step !== "number" || !Number.isFinite(segment.step)) continue;
    if (lastStep === undefined || segment.step > lastStep) lastStep = segment.step;
  }
  if (lastStep !== undefined) {
    const lastStepSegments = segments.filter((segment) => segment.step === lastStep);
    if (lastStepSegments.some((segment) => segment.kind === "tool")) return EMPTY_IDS;
    const ids = lastStepSegments
      .filter((segment): segment is Extract<Segment, { kind: "text" }> => segment.kind === "text")
      .map((segment) => segment.id);
    return ids.length > 0 ? new Set(ids) : EMPTY_IDS;
  }
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.kind === "notice") continue;
    return segment.kind === "text" ? new Set([segment.id]) : EMPTY_IDS;
  }
  return EMPTY_IDS;
}

/**
 * 过程中说的话（Claude Code 样式里带圆点、挂在竖轨上的正文）：后面还有过程段、
 * 且不属于最终回答的那些 `text`。按整条消息的段判断，与过程此刻收起还是展开无关——
 * 收起后这些话仍留在流里，靠它才能和最后的回答分开。
 */
export function stepReplyIds(segments: readonly Segment[]): ReadonlySet<string> {
  const finalIds = finalAnswerSegmentIds(segments);
  const ids = new Set<string>();
  let processAfter = false;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (isProcessSegment(segment)) processAfter = true;
    else if (processAfter && segment.kind === "text" && !finalIds.has(segment.id)) ids.add(segment.id);
  }
  return ids;
}

/**
 * 整轮收起时会被隐藏的段：全部过程段；`foldedReplies: "final"` 时还包括不是最终
 * 回答的正文（阶段回复）。轮级提示与最终回答始终留在折叠之外。
 */
export function foldedSegmentIds(
  segments: readonly Segment[],
  foldedReplies: ChatPresentationPolicy["foldedReplies"],
): ReadonlySet<string> {
  const ids = new Set<string>();
  const finalIds = foldedReplies === "final" ? finalAnswerSegmentIds(segments) : undefined;
  for (const segment of segments) {
    if (isProcessSegment(segment)) ids.add(segment.id);
    else if (finalIds !== undefined && segment.kind === "text" && !finalIds.has(segment.id)) {
      ids.add(segment.id);
    }
  }
  return ids;
}

/** 工具名 → 活动类别（官方 `process-activity.ts` 的 `activity()` 逐条对应）。 */
export function processActivityOf(name: string): ProcessActivity {
  if (name === "read") return "read";
  if (name === "read_image") return "readImage";
  if (name === "grep" || name === "glob" || name.endsWith("_inspect")) return "search";
  if (name === "write") return "write";
  if (name === "edit" || name === "apply_patch") return "edit";
  if (["bash", "pwsh", "exec_command", "write_stdin"].includes(name) || name.startsWith("terminal_")) return "commands";
  if (name === "run_code" || name === "cua_run_code") return "code";
  if (name === "web_search") return "webSearch";
  if (name === "web_fetch") return "webFetch";
  if (name === "subagent" || name.startsWith("subagent_")) return "subagents";
  if (["todo_write", "create_goal", "update_goal", "get_goal"].includes(name)) return "plan";
  if (name === "ask_user_question" || name === "request_user_input") return "questions";
  return "tools";
}

/** 程序调用行（`run_code` / `cua_run_code`）：完全展开档下始终展开。 */
export function isProgramCall(name: string): boolean {
  return name === "run_code" || name === "cua_run_code";
}

const LIVE_TOOL_DETAIL_MAX_CHARS = 160;
const LIVE_TOOL_DETAIL_KEYS = [
  "title", "description", "objective", "task", "task_name", "name", "question", "questions", "prompt", "message",
  "command", "cmd", "queries", "query", "pattern", "url", "uri", "file_path", "path", "target", "action", "status",
] as const;

/** 单行化、限长（与官方 `normalizeLiveToolText` 同一口径）。 */
function normalizeLiveDetail(value: unknown): string {
  const raw = typeof value === "string"
    ? value
    : Array.isArray(value) && value.every((item) => typeof item === "string")
      ? value.join(", ")
      : "";
  const normalized = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(normalized);
  if (chars.length <= LIVE_TOOL_DETAIL_MAX_CHARS) return normalized;
  return `${chars.slice(0, LIVE_TOOL_DETAIL_MAX_CHARS - 1).join("").trimEnd()}…`;
}

/** 官方 `questionDetail`：题目数组里第一条有文字的提问。 */
function questionDetail(value: unknown): string {
  if (!Array.isArray(value)) return "";
  for (const item of value) {
    if (item === null || typeof item !== "object") continue;
    const detail = normalizeLiveDetail(Reflect.get(item, "question"));
    if (detail !== "") return detail;
  }
  return "";
}

/** 完整参数上的实时详情选择（与原有按官方字段顺序的取法一致）。 */
function liveDetailFromArgs(args: Record<string, unknown>): string {
  for (const key of LIVE_TOOL_DETAIL_KEYS) {
    if (!(key in args)) continue;
    const detail = key === "questions" ? questionDetail(args[key]) : normalizeLiveDetail(args[key]);
    if (detail !== "") return detail;
  }
  return "";
}

/**
 * 运行中工具的实时详情：按官方 `LIVE_TOOL_DETAIL_KEYS` 的顺序从参数里取第一条
 * 有文字的值；只有完整参数才解析全文，半截 / 不可解析的参数沿用适配器
 * 已算出的可信摘要（其本身已按闭合字段增量更新）。
 */
function liveToolDetail(tool: ToolCallView): string {
  if (tool.question) {
    const detail = questionDetail(tool.question.items);
    if (detail !== "") return detail;
  }
  const args = completeToolArgs(tool.input ?? "");
  if (args) {
    const detail = liveDetailFromArgs(args);
    if (detail !== "") return detail;
  }
  return normalizeLiveDetail(tool.command ?? tool.detail ?? "");
}

/** 运行中推理的实时详情：最新一个流式思考块最后一段的首行内容（去 `**`）。 */
function liveReasoningDetail(segments: readonly Segment[]): string {
  for (let segmentIndex = segments.length - 1; segmentIndex >= 0; segmentIndex -= 1) {
    const segment = segments[segmentIndex];
    if (segment.kind !== "thinking" || segment.streaming !== true) continue;
    const paragraphs = segment.text.split(/\r?\n[\t ]*\r?\n/);
    for (let paragraphIndex = paragraphs.length - 1; paragraphIndex >= 0; paragraphIndex -= 1) {
      const detail = normalizeLiveDetail((paragraphs[paragraphIndex] ?? "").replaceAll("**", ""));
      if (detail !== "") return detail;
    }
  }
  return "";
}

/**
 * 一个过程组 → 活动摘要。
 *
 * @param segments 组内段（按原序）。
 * @param closed 组是否已结束；结束的组不再有运行中活动或实时详情。
 */
export function summarizeProcess(
  segments: readonly Segment[],
  closed: boolean,
  includeLiveDetail = true,
): ProcessActivitySummary {
  const counts = new Map<ProcessActivity, number>();
  const seenCalls = new Set<string>();
  let running: RunningProcessActivity | undefined;
  let preparing = false;
  let runningDetail = "";
  let liveTool: ToolCallView | undefined;
  let toolCount = 0;
  let contextCount = 0;

  for (const segment of segments) {
    if (segment.kind === "injected") {
      contextCount += 1;
      continue;
    }
    if (segment.kind !== "tool") continue;
    const tool = segment.tool;
    if (seenCalls.has(tool.id)) continue;
    seenCalls.add(tool.id);
    toolCount += 1;
    const kind = processActivityOf(tool.name);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (tool.status === "running" || tool.status === "pending") {
      running = kind as RunningProcessActivity;
      preparing = tool.status === "pending";
      liveTool = tool;
    }
  }

  // 官方只在「整组都是 Context」时记 context（计成员数）；夹在工具之间的注入不计数。
  if (toolCount === 0 && contextCount > 0 && segments.every((segment) => segment.kind === "injected")) {
    counts.set("context", contextCount);
  }

  const sorted = [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((left, right) => right.count - left.count);
  if (closed) return { counts: sorted, runningDetail: "" };
  if (includeLiveDetail) {
    if (liveTool !== undefined) runningDetail = liveToolDetail(liveTool);
    else if (running === undefined) runningDetail = liveReasoningDetail(segments);
  }
  return {
    counts: sorted,
    runningDetail,
    ...(running === undefined ? {} : { running }),
    ...(preparing ? { preparing: true } : {}),
  };
}

/**
 * 把一条助手消息的显示段切成过程组。
 *
 * 回复（`text`）与提示（`notice`）是组边界并留在组外；最后一段过程在轮次结束时
 * 标记为已结束，否则只有被回复 / 提示截断的组是已结束的。
 *
 * @param segments 消息的全部显示段。
 * @param turnClosed 这一轮是否已结束（`!message.streaming`）。
 */
export function groupProcessSegments(
  segments: readonly Segment[],
  turnClosed: boolean,
  includeLiveDetail = true,
): ProcessGroup[] {
  const groups: ProcessGroup[] = [];
  let pending: Segment[] = [];
  const flush = (closed: boolean): void => {
    if (pending.length === 0) return;
    groups.push({
      anchorId: pending[0].id,
      segments: pending,
      closed,
      summary: summarizeProcess(pending, closed, includeLiveDetail),
    });
    pending = [];
  };
  for (const segment of segments) {
    if (isProcessSegment(segment)) pending.push(segment);
    else flush(true);
  }
  flush(turnClosed);
  return groups;
}

/**
 * 一条消息 → 过程展示计划。
 *
 * @param segments 消息的全部显示段。
 * @param turnClosed 轮次是否已结束。
 * @param policy 当前工作步骤展示策略。
 */
export function planTurnProcess(
  segments: readonly Segment[],
  turnClosed: boolean,
  policy: ChatPresentationPolicy,
  deferCollapse = false,
): TurnProcessPlan {
  const grouped = stepRunsGrouped(policy.stepGrouping, !turnClosed, deferCollapse);
  const groups = groupProcessSegments(segments, turnClosed, policy.liveProcessDetail && grouped);
  const bySegment = new Map<string, ProcessGroup>();
  for (const group of groups) {
    for (const segment of group.segments) bySegment.set(segment.id, group);
  }
  const foldedIds = foldedSegmentIds(segments, policy.foldedReplies);
  const finalAnswerIds = policy.foldedReplies === "final"
    ? finalAnswerSegmentIds(segments)
    : EMPTY_IDS;
  return {
    groups,
    bySegment,
    grouped,
    finalAnswerIds,
    foldedIds,
    hasFoldableContent: foldedIds.size > 0,
  };
}

/**
 * 最新交互段的起点下标（官方 `bottomSource` 的「已加载的最新交互段」）。
 *
 * 官方交互段从「收到真人输入的轮次」开始，直到下一个这样的轮次；通知唤醒的轮次
 * 不另起交互段。本扩展的用户消息都来自真人输入，其中被 `next-step` 领取的插话
 * 标了 `steering`——它不开启新交互段。已加载窗口里没有开启轮次时从第一条算起。
 */
export function latestInteractionStart(messages: readonly MessageView[]): number {
  let start = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === "user" && message.steering !== true) start = index;
  }
  return start;
}

/**
 * 「下次输入时收起」例外覆盖的助手消息 id（官方 `deferCollapse` + `bottomSource`）。
 *
 * - 收起时机不是 `next-input`：没有例外；
 * - 有等待承认的普通输入回显（`pendingTranscriptInput`）：例外立即取消；
 * - 否则最新交互段（`latestInteractionStart` 起）内的所有助手消息保持运行中的呈现。
 *   手工整轮开合仍优先于这里的默认值，由 `Message` 的 `turnChoice` 决定。
 */
export function deferredCollapseMessageIds(
  messages: readonly MessageView[],
  collapseTiming: CollapseTiming | undefined,
  pendingTranscriptInput: boolean,
): ReadonlySet<string> {
  if (collapseTiming !== "next-input" || pendingTranscriptInput) return EMPTY_IDS;
  const deferred = new Set<string>();
  const start = latestInteractionStart(messages);
  for (let index = start; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === "assistant") deferred.add(message.id);
  }
  return deferred;
}

/**
 * 已结束过程组的摘要标题（官方 `processTitle`）：前三类按排名连接。
 *
 * 中文两项都用「已…」开头时省略第二项的前缀（「已读取文件并搜索代码」）；英文把
 * 第二项起首字母转小写。超过三类只显示前三项并追加「等」。
 */
export function processSummaryTitle(summary: ProcessActivitySummary, texts: Texts): string {
  const labels = summary.counts.slice(0, 3).map(({ kind }) => texts.stepProcessDone(kind));
  const first = labels[0];
  if (first === undefined) return texts.stepProcessDone("thinking");
  const continuation = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);
  const second = labels[1];
  if (second === undefined) return first;
  if (labels.length === 2) {
    const prefix = texts.stepProcessSharedPrefix(first, second);
    const shared = prefix !== "" && first.startsWith(prefix) && second.startsWith(prefix);
    return texts.stepProcessJoinTwo(first, continuation(shared ? second.slice(prefix.length) : second));
  }
  const title = [first, ...labels.slice(1).map(continuation)].join(texts.stepProcessComma);
  return summary.counts.length > 3 ? texts.stepProcessMore(title) : title;
}

/** 按文件计数的类别：同一个文件读、写、改几次都只算一个。 */
const FILE_ACTIVITIES: ReadonlySet<ProcessActivity> = new Set(["read", "readImage", "write", "edit"]);

/**
 * 整轮做了什么（Claude Code 样式的整轮控件）：「读取了 3 个文件，执行了 10 条命令」。
 *
 * 类别、排序与「最多三类」沿用 `summarizeProcess` / `processSummaryTitle`，只是带上数量。
 * 没有工具调用时退回类别摘要（「已完成分析」）。
 */
export function turnActivityTitle(segments: readonly Segment[], texts: Texts): string {
  const summary = summarizeProcess(segments, true);
  if (summary.counts.length === 0 || summary.counts[0].kind === "context") {
    return processSummaryTitle(summary, texts);
  }
  const files = new Map<ProcessActivity, Set<string>>();
  for (const segment of segments) {
    if (segment.kind !== "tool") continue;
    const { tool } = segment;
    const kind = processActivityOf(tool.name);
    if (!FILE_ACTIVITIES.has(kind)) continue;
    const seen = files.get(kind) ?? new Set<string>();
    if (tool.fileTargets?.length) for (const target of tool.fileTargets) seen.add(target.filePath ?? target.label);
    else seen.add(tool.filePath ?? tool.command ?? tool.id);
    files.set(kind, seen);
  }
  const labels = summary.counts
    .map(({ kind, count }) => ({ kind, count: files.get(kind)?.size ?? count }))
    .sort((left, right) => right.count - left.count)
    .slice(0, 3)
    .map(({ kind, count }, index) => {
      const label = texts.turnActivityCount(kind, count);
      return index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1);
    });
  const title = labels.join(texts.stepProcessComma);
  return summary.counts.length > 3 ? texts.stepProcessMore(title) : title;
}

/** 运行中、没有运行工具时的组标题（官方 `thinkingTitle`）。 */
function thinkingProcessTitle(summary: ProcessActivitySummary, texts: Texts): string {
  const first = summary.counts[0];
  if (first === undefined || first.kind === "context") return texts.stepProcessRunning("thinking");
  return texts.stepProcessThinkingNext(processSummaryTitle(summary, texts));
}

/**
 * 过程组头文案（官方 `ProcessGroupHeader` 的 title）。
 *
 * @param group 过程组（含摘要与结束状态）。
 * @param policy 当前展示策略（标准 / 详细才追加运行中详情）。
 * @param texts 界面词典。
 */
export function processGroupTitle(group: ProcessGroup, policy: ChatPresentationPolicy, texts: Texts): string {
  const summary = group.summary;
  if (group.closed) return processSummaryTitle(summary, texts);
  const activity = summary.running ?? "thinking";
  const label = summary.preparing
    ? texts.stepProcessPrepare(activity === "thinking" ? "tools" : activity)
    : activity === "thinking"
      ? thinkingProcessTitle(summary, texts)
      : texts.stepProcessRunning(activity);
  const detail = policy.liveProcessDetail ? summary.runningDetail : "";
  return detail === "" ? label : `${label}${texts.stepProcessSeparator}${detail}`;
}

/**
 * 过程组的合并状态（Claude Code 样式的行首圆点）：有工具在跑为 `running`，
 * 全部成功为 `ok`；没有工具、或有失败 / 被停止的成员时不下结论，圆点保持中性色。
 */
export function processGroupStatus(segments: readonly Segment[]): "running" | "ok" | undefined {
  const statuses = segments.flatMap((segment) => (segment.kind === "tool" ? [segment.tool.status] : []));
  if (statuses.some((status) => status === "pending" || status === "running")) return "running";
  return statuses.length > 0 && statuses.every((status) => status === "ok") ? "ok" : undefined;
}

/** 轮次收场的性质（决定整轮控件文案与能否折叠）。 */
export function turnProcessOutcome(
  segments: readonly Segment[],
  error: string | undefined,
): "completed" | "stopped" | "failed" {
  if (error === "@interrupted") return "stopped";
  if (segments.some((segment) => segment.kind === "notice" && segment.text === "@stopped")) return "stopped";
  if (error !== undefined) return "failed";
  return "completed";
}
