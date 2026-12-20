/**
 * 工具行的结构化详情模型（对齐官方 `dsh-client-ui-tool` 0.3.0-rc.4 的
 * `details-card-model.ts` / `control-details-model.ts` / `inspection-details-model.ts`）。
 *
 * 官方模型在客户端直接用 `t(...)` 生成本地化字符串与 Intl 日期；本扩展的
 * `tool/call` 参数与 `tool/result` 结果由宿主侧适配器结算，所以这里只产出
 * **语言无关、可 JSON 过线**的 `DetailsView`：原始文本保留为 string，需要翻译的
 * 文案变成受控的消息描述符，日期 / 间隔 / 星期 / 计划频率等保留结构化数据，
 * 由界面按当前语言与 Intl 格式化。
 *
 * 与官方同一条启用边界：只处理成功且形状可识别的结果；错误、中断、未结算、
 * 畸形载荷、未知工具与 spill 输出一律返回 undefined，让界面继续走通用 IN/OUT。
 * 不处理官方列表中的 `lsp`、旧 Cordis 名、`schedule_update` 与 `schedule_delete`。
 * `interrupt_agent` 是官方注册名，作为兼容附加保留（不在必选 33 名单里）。
 *
 * 纯函数、不引宿主：断言见 `scripts/toolDetails.test.ts`。
 */
import type { ToolCardFacts } from "./toolCard";

export type DetailsTone = "neutral" | "info" | "success" | "warning" | "error";

/** 官方 `ToolDetailItem['status']['value']`（图标只由这三种取值决定）。 */
export type DetailsStatusValue = "completed" | "in_progress" | "pending";

/** 官方 `ToolDetailItem['change']['value']`。 */
export type DetailsChangeValue = "added" | "removed" | "updated";

/** 所有由界面词典翻译的文案键（camelCase 形式；对应 `webview/messages.ts`）。 */
export type DetailKey =
  | "toolInput"
  | "toolOutput"
  | "detailState"
  | "detailGoalEmpty"
  | "detailGoalActive"
  | "detailGoalDisarmed"
  | "detailGoalPaused"
  | "detailGoalBlocked"
  | "detailGoalComplete"
  | "detailGoalRounds"
  | "detailGoalReason"
  | "detailDays"
  | "detailHours"
  | "detailMinutes"
  | "detailSeconds"
  | "detailScheduleOnce"
  | "detailScheduleEvery"
  | "detailScheduleWhen"
  | "detailScheduleFrequency"
  | "detailScheduleScheduled"
  | "detailScheduleOverdue"
  | "detailScheduleActive"
  | "detailSchedulePaused"
  | "detailScheduleEnded"
  | "detailScheduleEmpty"
  | "detailScheduleDeleted"
  | "detailScheduleCount"
  | "detailScheduleDaily"
  | "detailScheduleWeekly"
  | "detailScheduleCron"
  | "detailScheduleCustom"
  | "detailWeekday1"
  | "detailWeekday2"
  | "detailWeekday3"
  | "detailWeekday4"
  | "detailWeekday5"
  | "detailWeekday6"
  | "detailWeekday7"
  | "detailWeekdayJoin"
  | "detailRecordedResult"
  | "detailEmpty"
  | "detailNone"
  | "detailYes"
  | "detailNo"
  | "detailMoreInInspect"
  | "detailStatusRunning"
  | "detailStatusIdle"
  | "detailStatusReady"
  | "detailStatusInactive"
  | "detailStatusProvisioning"
  | "detailStatusFailed"
  | "detailStatusCorrupt"
  | "detailStatusUnsupported"
  | "detailStatusUnavailable"
  | "detailStatusCompleted"
  | "detailStatusDeleted"
  | "detailStatusKilled"
  | "detailStatusAccepted"
  | "detailStatusQueued"
  | "detailStatusExited"
  | "detailTodoPending"
  | "detailTodoInProgress"
  | "detailFieldId"
  | "detailFieldRevision"
  | "detailFieldPlatform"
  | "detailFieldProvider"
  | "detailFieldModel"
  | "detailFieldRole"
  | "detailFieldContext"
  | "detailFieldOwner"
  | "detailFieldReady"
  | "detailFieldDependencies"
  | "detailFieldWriteScopes"
  | "detailFieldWarnings"
  | "detailFieldDiagnostics"
  | "detailFieldMethods"
  | "detailFieldInputSchema"
  | "detailFieldOutputSchema"
  | "detailFieldCurrentPackage"
  | "detailFieldNextPackage"
  | "detailFieldLatestRun"
  | "detailFieldPackages"
  | "detailFieldRegistrations"
  | "detailFieldProps"
  | "detailFieldData"
  | "detailFieldSource"
  | "detailFieldContent"
  | "detailFieldMessage"
  | "detailFieldMessageId"
  | "detailFieldRoot"
  | "detailFieldPid"
  | "detailFieldType"
  | "detailFieldTime"
  | "detailFieldSeq"
  | "detailFieldTurn"
  | "detailFieldStep"
  | "detailFieldCallId"
  | "detailFieldResult"
  | "detailFieldParent"
  | "detailFieldExitCode"
  | "detailFieldSignal"
  | "detailFieldPreviousStatus"
  | "detailFieldAgent"
  | "detailFieldAgentName"
  | "detailFieldAgentDescription"
  | "detailFieldJob"
  | "detailFieldTask"
  | "detailFieldProcessGroup"
  | "detailFieldAvailability"
  | "detailFieldBestMatch"
  | "detailFieldTarget"
  | "detailFieldSurface"
  | "detailAgentsCount"
  | "detailJobsCount"
  | "detailTerminalsCount"
  | "detailTasksCount"
  | "detailTasksNextPage"
  | "detailReceiptDelivered"
  | "detailReceiptInterrupt"
  | "detailReceiptStarted"
  | "detailReceiptCancel"
  | "detailReceiptAlreadyFinished"
  | "detailReceiptSignal"
  | "detailReceiptClosed"
  | "detailReceiptClosing"
  | "detailWaitNoProgress"
  | "detailWaitTitle"
  | "detailWaitTimeout"
  | "detailWaitEnded"
  | "detailAgentReply"
  | "detailModelsTitle"
  | "detailOutputLines"
  | "detailOutputTruncated"
  | "detailProvidersCount"
  | "detailTraceReplacedBy"
  | "detailTraceReplacementChain"
  | "detailTraceReplaces"
  | "detailTraceSources"
  | "detailTraceDerived"
  | "detailTraceAncestors"
  | "detailTraceDescendants"
  | "detailMatchesCount"
  | "detailMatchesCapped"
  | "detailEventNeighbors"
  | "toolTitleCreateGoal"
  | "toolTitleGetGoal"
  | "toolTitleUpdateGoal"
  | "toolTitleCreateSchedule"
  | "toolTitleListSchedules"
  | "toolTitleViewSchedule"
  | "toolTitleEditSchedule"
  | "toolTitleInspectProviders"
  | "toolTitleQueryRuntime"
  | "toolTitleReadEvent"
  | "toolTitleSearchEvents"
  | "toolTitleTraceEvent"
  | "toolTitleSearchSessions"
  | "toolTitleTraceSession"
  | "toolTitleListModels"
  | "toolTitleSubagent"
  | "toolTitleSubagentFork"
  | "toolTitleListAgents"
  | "toolTitleSendMessage"
  | "toolTitleInterruptAgent"
  | "toolTitleWaitAgent"
  | "toolTitleSpawnTeammate"
  | "toolTitleCreateTeamTask"
  | "toolTitleGetTeamTask"
  | "toolTitleUpdateTeamTask"
  | "toolTitleListTeamTasks"
  | "toolTitleListJobs"
  | "toolTitleReadJob"
  | "toolTitleKillJob"
  | "toolTitleOpenTerminal"
  | "toolTitleReadTerminal"
  | "toolTitleListTerminals"
  | "toolTitleSignalTerminal"
  | "toolTitleCloseTerminal";

/** 消息参数：原始标量或另一个需要本地化的描述符。 */
export type DetailArg = string | number | DetailsText;

/** 计划频率（官方 `detail.schedule.*` 的结构化形态）。 */
export type DetailFrequency =
  | { kind: "once" }
  | { kind: "every"; seconds: number }
  | { kind: "daily"; time: string; zone: string }
  | { kind: "weekly"; weekdays: number[]; time: string; zone: string }
  | { kind: "cron"; expression: string; zone: string }
  | { kind: "custom" };

/**
 * 界面要渲染的一段文本：原始 string 原样显示；其余描述符在界面按当前语言解析。
 * 所有字段都是 JSON 可序列化的，不携带函数或类实例。
 */
export type DetailsText =
  | string
  | { kind: "message"; key: DetailKey; args?: DetailArg[] }
  | { kind: "join"; parts: DetailsText[]; separator: string }
  | { kind: "date"; value: string | number; style: "medium" | "scheduled" }
  | { kind: "interval"; seconds: number }
  | { kind: "weekdays"; days: number[] }
  | {
      kind: "goalState";
      phase: "active" | "paused" | "blocked" | "complete";
      activation: "armed" | "disarmed";
    }
  | { kind: "frequency"; frequency: DetailFrequency }
  | { kind: "status"; status: string };

export interface DetailsField {
  label: DetailsText;
  value: DetailsText;
}

export interface DetailsBadge {
  label: DetailsText;
  tone: DetailsTone;
}

export interface DetailsStatus {
  value: DetailsStatusValue;
  label: DetailsText;
}

export interface DetailsChange {
  value: DetailsChangeValue;
  label: DetailsText;
}

export interface DetailsCode {
  text: string;
  language?: string;
}

export interface DetailsGroup {
  label: DetailsText;
  items: DetailsItem[];
}

/** 官方 `ToolDetailItem`：一条记录、回执或可折叠分组。 */
export interface DetailsItem {
  title?: DetailsText;
  subtitle?: DetailsText;
  description?: DetailsText;
  badge?: DetailsBadge;
  status?: DetailsStatus;
  previousStatus?: DetailsText;
  change?: DetailsChange;
  fields: DetailsField[];
  lines?: DetailsText[];
  markdown?: string;
  code?: DetailsCode;
  groups?: DetailsGroup[];
}

/** 官方 `ToolDetailsModel` 的语言无关形态。 */
export interface DetailsView {
  items: DetailsItem[];
  compact?: boolean;
  summary?: DetailsText;
  expandedSummary?: DetailsText;
  empty?: DetailsText;
  caption?: DetailsText;
  unchanged?: { label: DetailsText; items: DetailsItem[] };
}

/**
 * 必选 33 个目标工具（`details-agents` / `details-jobs` / `details-goals-schedules` /
 * `details-cordis` / `details-session-query` / `details-terminal`）。
 * `interrupt_agent` 不在名单内，但它是官方注册名且不属于必须保持通用的 14 个，
 * 作为兼容附加保留在 `DETAILS_TOOL_NAMES` 里。
 */
const DETAILS_TOOL_LIST = [
  "list_subagent_models",
  "subagent",
  "subagent_fork",
  "list_agents",
  "send_message",
  "session_send_message",
  "wait_agent",
  "spawn_teammate",
  "team_task_create",
  "team_task_get",
  "team_task_update",
  "team_task_list",
  "job_list",
  "job_output",
  "job_kill",
  "create_goal",
  "get_goal",
  "update_goal",
  "schedule_create",
  "schedule_list",
  "schedule_view",
  "schedule_edit",
  "cordis_inspect",
  "session_event_read",
  "session_event_search",
  "session_event_trace",
  "session_search",
  "session_trace",
  "terminal_open",
  "terminal_read",
  "terminal_list",
  "terminal_signal",
  "terminal_close",
  // 官方兼容附加：默认预设里可能没有，但旧记录/启用的会话仍会用到。
  "interrupt_agent",
] as const;

/** 详情模型覆盖的工具名（含兼容附加 `interrupt_agent`）。 */
export type DetailsToolName = (typeof DETAILS_TOOL_LIST)[number];

export const DETAILS_TOOL_NAMES: ReadonlySet<string> = new Set(DETAILS_TOOL_LIST);

/** 工具名是否属于本 Details 模型（含兼容附加 `interrupt_agent`）。 */
export function isDetailsTool(name: string): name is DetailsToolName {
  return DETAILS_TOOL_NAMES.has(name);
}

/** 官方 `detailBadge` 的状态词表（未知状态原样保留为中性徽标）。 */
const STATUS_KEYS: Readonly<Record<string, DetailKey>> = {
  corrupt: "detailStatusCorrupt",
  unsupported: "detailStatusUnsupported",
  unavailable: "detailStatusUnavailable",
  running: "detailStatusRunning",
  idle: "detailStatusIdle",
  ready: "detailStatusReady",
  inactive: "detailStatusInactive",
  provisioning: "detailStatusProvisioning",
  failed: "detailStatusFailed",
  error: "detailStatusFailed",
  completed: "detailStatusCompleted",
  complete: "detailStatusCompleted",
  done: "detailStatusCompleted",
  pending: "detailTodoPending",
  in_progress: "detailTodoInProgress",
  deleted: "detailStatusDeleted",
  killed: "detailStatusKilled",
  blocked: "detailGoalBlocked",
  accepted: "detailStatusAccepted",
  queued: "detailStatusQueued",
};

/** 给记录状态生成受控的本地化文本（未知状态保留原文）。 */
export function detailStatusLabel(status: string): DetailsText {
  const key = Object.hasOwn(STATUS_KEYS, status) ? STATUS_KEYS[status] : undefined;
  return key === undefined ? status : message(key);
}

/** 官方 `detailBadge`：状态文案 + 静态语义色（不表示实时订阅）。 */
function detailBadge(status: string): DetailsBadge {
  const tone: DetailsTone =
    ["completed", "complete", "done", "accepted"].includes(status)
      ? "success"
      : ["failed", "error"].includes(status)
        ? "error"
        : ["blocked", "killed", "pending", "queued", "inactive"].includes(status)
          ? "warning"
          : ["running", "in_progress", "provisioning"].includes(status)
            ? "info"
            : "neutral";
  return { label: detailStatusLabel(status), tone };
}

/** 官方 `FIELD_KEYS`：已知工具字段的本地化标签，其余保留原始属性名。 */
const FIELD_KEYS: Readonly<Record<string, DetailKey>> = {
  id: "detailFieldId",
  revision: "detailFieldRevision",
  platform: "detailFieldPlatform",
  provider: "detailFieldProvider",
  model: "detailFieldModel",
  role: "detailFieldRole",
  context: "detailFieldContext",
  ownerId: "detailFieldOwner",
  ready: "detailFieldReady",
  blockedBy: "detailFieldDependencies",
  writeScopes: "detailFieldWriteScopes",
  writeScopeWarnings: "detailFieldWarnings",
  diagnostics: "detailFieldDiagnostics",
  methods: "detailFieldMethods",
  inputSchema: "detailFieldInputSchema",
  outputSchema: "detailFieldOutputSchema",
  currentPackageId: "detailFieldCurrentPackage",
  nextPackageId: "detailFieldNextPackage",
  latestRun: "detailFieldLatestRun",
  packages: "detailFieldPackages",
  registrations: "detailFieldRegistrations",
  props: "detailFieldProps",
  data: "detailFieldData",
  source: "detailFieldSource",
  arguments: "toolInput",
  content: "detailFieldContent",
  message: "detailFieldMessage",
  messageId: "detailFieldMessageId",
  status: "detailState",
  root: "detailFieldRoot",
  pid: "detailFieldPid",
  type: "detailFieldType",
  time: "detailFieldTime",
  seq: "detailFieldSeq",
  turn: "detailFieldTurn",
  step: "detailFieldStep",
  callId: "detailFieldCallId",
  output: "toolOutput",
  result: "detailFieldResult",
};

function message(key: DetailKey, args?: DetailArg[]): DetailsText {
  return args === undefined ? { kind: "message", key } : { kind: "message", key, args };
}

function join(parts: DetailsText[], separator: string): DetailsText {
  return { kind: "join", parts, separator };
}

function detailRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function detailJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function detailLabel(key: string): DetailsText {
  const label = Object.hasOwn(FIELD_KEYS, key) ? FIELD_KEYS[key] : undefined;
  return label === undefined ? key : message(label);
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function scalar(value: unknown): DetailsText {
  if (value === null) return message("detailNone");
  if (typeof value === "boolean") return message(value ? "detailYes" : "detailNo");
  return typeof value === "string" ? value : jsonText(value);
}

const INSPECTION_KEY_ORDER = ["subject", "title", "name", "pluginId", "packageId", "id", "summary"] as const;
const INSPECTION_DETAIL_KEYS = ["description", "purpose"] as const;
const MAX_INSPECTION_ITEMS = 40;

/** 官方 `inspectionItems`：把开放形状的检查结果投影成可读字段与命名分组。 */
function inspectionItems(value: unknown, depth = 0): DetailsItem[] {
  if (depth > 4 && value !== null && typeof value === "object") {
    return [{ code: { text: prettyJson(value), language: "json" }, fields: [] }];
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_INSPECTION_ITEMS).flatMap((entry) => inspectionItems(entry, depth + 1));
    if (value.length > MAX_INSPECTION_ITEMS) {
      items.push({ description: message("detailMoreInInspect", [value.length - MAX_INSPECTION_ITEMS]), fields: [] });
    }
    return items.length === 0 ? [{ description: message("detailEmpty"), fields: [] }] : items;
  }
  if (!detailRecord(value)) return [{ description: scalar(value), fields: [] }];
  const titleKey = INSPECTION_KEY_ORDER.find(
    (key) => typeof value[key] === "string" && value[key] !== "",
  );
  const descriptionKey = INSPECTION_DETAIL_KEYS.find(
    (key) => typeof value[key] === "string" && value[key] !== "",
  );
  const title = titleKey === undefined ? undefined : String(value[titleKey]);
  const fields: DetailsField[] = [];
  const groups: DetailsGroup[] = [];
  for (const [key, field] of Object.entries(value)) {
    if (key === titleKey || key === descriptionKey || (key === "status" && typeof field === "string")) continue;
    if (key === "inputSchema" || key === "outputSchema") {
      groups.push({
        label: detailLabel(key),
        items: [{ fields: [], code: { text: prettyJson(field), language: "json" } }],
      });
      continue;
    }
    if (Array.isArray(field) && field.length === 0) continue;
    if (key === "arguments" && typeof field === "string") {
      const args = detailJson(field);
      if (detailRecord(args)) {
        groups.push({ label: detailLabel(key), items: inspectionItems(args, depth + 1) });
        continue;
      }
    }
    if (field !== null && typeof field === "object") {
      groups.push({ label: detailLabel(key), items: inspectionItems(field, depth + 1) });
    } else {
      fields.push({ label: detailLabel(key), value: scalar(field) });
    }
  }
  const item: DetailsItem = {
    ...(title === undefined && typeof value.status !== "string"
      ? {}
      : { title: title ?? message("detailFieldResult") }),
    ...(descriptionKey === undefined ? {} : { description: String(value[descriptionKey]) }),
    ...(typeof value.status === "string" ? { badge: detailBadge(value.status) } : {}),
    fields,
    ...(groups.length === 0 ? {} : { groups }),
  };
  return [item];
}

/** 官方 `detailList`：给结果列表统一补上折叠摘要、记录标题与空态文案。 */
function detailList(items: DetailsItem[], summary: DetailsText): DetailsView {
  return {
    items,
    summary,
    caption: message("detailRecordedResult"),
    empty: message("detailEmpty"),
  };
}

// ---------- 控制类：子代理 / 团队 / 后台任务 / 终端 ----------

const OUTPUT_TRUNCATED = "\n[output truncated]";

function arg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

function receipt(
  title: DetailsText,
  badge: DetailsBadge,
  fields: DetailsField[] = [],
  description?: string,
): DetailsView {
  return {
    ...detailList(
      [
        {
          title,
          badge,
          fields,
          ...(description === undefined ? {} : { description }),
        },
      ],
      join([title, badge.label], " · "),
    ),
    expandedSummary: title,
  };
}

/** 团队任务里的 `owner` 使用详情词典的「负责人」，不翻译提供方自带的 owner 字段。 */
function teamTaskItems(value: unknown): DetailsItem[] {
  return inspectionItems(value).map((item) => ({
    ...item,
    fields: item.fields.map((field) =>
      field.label === "owner" ? { ...field, label: message("detailFieldOwner") } : field,
    ),
  }));
}

function agentList(text: string, json: unknown): DetailsView | null {
  // 容量信息面向模型；成员卡沿用既有呈现。
  const agents = detailRecord(json) ? json.agents : json;
  if (Array.isArray(agents)) {
    const items = inspectionItems(agents).map((item) => {
      if (item.title === undefined || item.description === undefined) return item;
      const { title, description, ...rest } = item;
      return { ...rest, title: description, subtitle: title };
    });
    return { ...detailList(items, message("detailAgentsCount", [agents.length])), compact: true };
  }
  const memberText = text.replace(/^Subagent capacity: running=\d+, limit=\d+\n/u, "");
  if (memberText === "(no subagents)") {
    return detailList([], message("detailAgentsCount", [0]));
  }
  const items: DetailsItem[] = [];
  for (const line of memberText.split("\n")) {
    // 历史行用 Session ID 指代智能体，并带有父级与深度。
    const match = /^(\S+) \[([^\]]+)\](?: parent=\S+ depth=\d+)?(?: — (.*))?$/u.exec(line);
    if (match === null) return null;
    const [, agent, state, title] = match;
    if (agent === undefined || state === undefined) return null;
    items.push({
      title: title || agent,
      ...(title ? { subtitle: agent } : {}),
      badge: detailBadge(state),
      fields: [],
    });
  }
  return { ...detailList(items, message("detailAgentsCount", [items.length])), compact: true };
}

function jobList(text: string): DetailsView | null {
  if (text === "(no background jobs)") return detailList([], message("detailJobsCount", [0]));
  const items: DetailsItem[] = [];
  for (const line of text.split("\n")) {
    const match = /^(\S+) \[([^\]]+)\] (\S+) — (.*)$/u.exec(line);
    if (match === null) return null;
    const [, id, kind, state, title] = match;
    if (id === undefined || kind === undefined || state === undefined || title === undefined) return null;
    items.push({
      title,
      subtitle: id,
      badge: detailBadge(state),
      fields: [{ label: message("detailFieldType"), value: kind }],
    });
  }
  return detailList(items, message("detailJobsCount", [items.length]));
}

function terminalList(text: string): DetailsView | null {
  if (text === "(no terminal sessions)") return detailList([], message("detailTerminalsCount", [0]));
  const items: DetailsItem[] = [];
  for (const line of text.split("\n")) {
    const match =
      /^(\S+)(?: \((.*?)\))? \[([^\]]+)\] (running|exited code=(\S+) signal=(\S+))(?: pid=(\d+))?$/u.exec(line);
    if (match === null) return null;
    const [, id, name, type, state, exitCode, signal, pid] = match;
    if (id === undefined || type === undefined || state === undefined) return null;
    const fields: DetailsField[] = [{ label: message("detailFieldType"), value: type }];
    if (pid !== undefined) fields.push({ label: message("detailFieldPid"), value: pid });
    if (exitCode !== undefined) fields.push({ label: message("detailFieldExitCode"), value: exitCode });
    if (signal !== undefined && signal !== "null") {
      fields.push({ label: message("detailFieldSignal"), value: signal });
    }
    items.push({
      title: name ?? id,
      ...(name === undefined ? {} : { subtitle: id }),
      badge:
        state === "running"
          ? detailBadge("running")
          : { label: message("detailStatusExited"), tone: exitCode === "0" ? "success" : "neutral" },
      fields,
    });
  }
  return detailList(items, message("detailTerminalsCount", [items.length]));
}

/**
 * 官方 `subagentDetails`：从持久化元数据或历史文本读取一次委派回执。
 * `meta` 缺席时才允许解析历史文本；`meta` 存在但形状不合法一律回退。
 */
function subagentDetails(
  args: Record<string, unknown>,
  text: string | undefined,
  meta: unknown,
): DetailsView | null {
  const fields: DetailsField[] = [];
  const description = arg(args, "description");
  if (nonempty(description)) {
    fields.push({ label: message("detailFieldAgentDescription"), value: description });
  }
  if (meta !== undefined) {
    if (!detailRecord(meta) || meta.kind !== "activation") return null;
    if (meta.name !== undefined && !nonempty(meta.name)) return null;
    if (meta.subagentId !== undefined && !nonempty(meta.subagentId)) return null;
    if (meta.name === undefined && meta.subagentId === undefined) return null;
    if (meta.name !== undefined) fields.push({ label: message("detailFieldAgentName"), value: meta.name });
    if (meta.subagentId !== undefined) fields.push({ label: message("detailFieldId"), value: meta.subagentId });
  } else {
    if (text === undefined) return null;
    // 历史结果没有当前工具写入的结构化回执。
    const started = /^started (background subagent job|subagent) (\S+)$/u.exec(text);
    if (started === null) {
      return detailList(
        [
          {
            title: message("detailAgentReply"),
            markdown: text,
            fields: [],
            groups: [{ label: message("detailFieldTask"), items: [{ description: arg(args, "prompt"), fields: [] }] }],
          },
        ],
        message("detailAgentReply"),
      );
    }
    if (started[1] === "background subagent job") {
      fields.push({ label: message("detailFieldJob"), value: started[2] ?? "" });
    } else {
      fields.push({ label: message("detailFieldId"), value: started[2] ?? "" });
    }
  }
  return detailList(
    [
      {
        title: message("detailReceiptStarted"),
        fields,
        groups: [{ label: message("detailFieldTask"), items: [{ description: arg(args, "prompt"), fields: [] }] }],
      },
    ],
    description || arg(args, "prompt"),
  );
}

/** 官方 `controlDetails` 中本扩展目标工具涉及的分支。 */
function controlDetails(
  name: string,
  args: Record<string, unknown>,
  text: string,
  json: unknown,
): DetailsView | null {
  // 历史的 send_message / interrupt_agent 用 `agent_id` 指代目标。
  const target =
    arg(args, "target") ||
    arg(args, "agent") ||
    arg(args, "agent_id") ||
    arg(args, "sessionId") ||
    arg(args, "job_id");
  switch (name) {
    case "session_send_message":
      if (!detailRecord(json) || !nonempty(json.message_id)) return null;
      return receipt(
        arg(args, "session_id"),
        detailBadge("accepted"),
        [{ label: message("detailFieldMessageId"), value: json.message_id }],
        arg(args, "message"),
      );
    case "list_agents":
      return agentList(text, json);
    case "job_list":
      return jobList(text);
    case "terminal_list":
      return terminalList(text);
    case "spawn_teammate":
      if (!detailRecord(json) || !detailRecord(json.member)) return null;
      return detailList(inspectionItems(json.member), arg(args, "name"));
    case "team_task_create":
    case "team_task_get":
    case "team_task_update":
      if (!detailRecord(json) || typeof json.subject !== "string") return null;
      return detailList(teamTaskItems(json), json.subject);
    case "team_task_list": {
      if (!detailRecord(json) || !Array.isArray(json.tasks)) return null;
      if (json.nextCursor !== undefined && typeof json.nextCursor !== "number") return null;
      return {
        ...detailList(teamTaskItems(json.tasks), message("detailTasksCount", [json.tasks.length])),
        ...(json.nextCursor === undefined
          ? {}
          : { caption: message("detailTasksNextPage", [String(json.nextCursor)]) }),
      };
    }
    case "send_message": {
      const status = detailRecord(json) ? json.status : undefined;
      if (status === "accepted" || status === "queued") {
        return receipt(
          target,
          {
            label: message(status === "queued" ? "detailStatusQueued" : "detailReceiptDelivered"),
            tone: status === "queued" ? "warning" : "success",
          },
          [],
          arg(args, "message"),
        );
      }
      return text === `message delivered to agent ${target}`
        ? receipt(
            target,
            { label: message("detailReceiptDelivered"), tone: "success" },
            [],
            arg(args, "message"),
          )
        : null;
    }
    case "interrupt_agent":
      if (detailRecord(json) && typeof json.previousStatus === "string") {
        return receipt(
          target,
          { label: message("detailReceiptInterrupt"), tone: "warning" },
          [
            {
              label: message("detailFieldPreviousStatus"),
              value: detailStatusLabel(json.previousStatus),
            },
          ],
        );
      }
      return text === `interrupt requested for agent ${target}`
        ? receipt(target, { label: message("detailReceiptInterrupt"), tone: "warning" })
        : null;
    case "wait_agent": {
      if (!detailRecord(json) || typeof json.timedOut !== "boolean") return null;
      if (detailRecord(json.noProgress) && typeof json.noProgress.message === "string") {
        return detailList(
          [
            {
              title: message("detailWaitNoProgress"),
              description: json.noProgress.message,
              fields: [],
            },
          ],
          message("detailWaitNoProgress"),
        );
      }
      const label = message(json.timedOut ? "detailWaitTimeout" : "detailWaitEnded");
      return {
        ...receipt(message("detailWaitTitle"), { label, tone: "neutral" }),
        summary: label,
        expandedSummary: "",
      };
    }
    case "list_subagent_models": {
      const items: DetailsItem[] = text.split("\n").map((line) => {
        const split = line.indexOf(" — ");
        return split < 0
          ? { description: line, fields: [] }
          : { title: line.slice(0, split), description: line.slice(split + 3), fields: [] };
      });
      return detailList(
        items,
        arg(args, "model") || arg(args, "provider") || message("detailModelsTitle"),
      );
    }
    case "job_output": {
      const match = /\n\[status: ([^,\]\n]+)(?:, ([^\]\n]+))?\]$/u.exec(text);
      if (match === null || match[1] === undefined) return null;
      const output = text.slice(0, match.index);
      const truncated = output.endsWith(OUTPUT_TRUNCATED);
      const code = truncated ? output.slice(0, -OUTPUT_TRUNCATED.length) : output;
      const parts: DetailsText[] = [];
      if (match[2] !== undefined) parts.push(match[2]);
      if (truncated) parts.push(message("detailOutputTruncated"));
      const description: DetailsText | undefined =
        parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : join(parts, " · ");
      const badge = detailBadge(match[1]);
      return {
        ...detailList(
          [
            {
              title: target,
              badge,
              fields: [],
              ...(description === undefined ? {} : { description }),
              code: { text: code },
            },
          ],
          join([target, badge.label], " · "),
        ),
        expandedSummary: target,
      };
    }
    case "job_kill":
      if (text === `requested cancellation of job ${target}`) {
        return receipt(
          target,
          { label: message("detailReceiptCancel"), tone: "warning" },
          [],
          arg(args, "reason"),
        );
      }
      if (text.startsWith(`job ${target} had already finished `)) {
        return receipt(target, { label: message("detailReceiptAlreadyFinished"), tone: "neutral" });
      }
      return null;
    case "terminal_open": {
      const match = /^started terminal session (\S+)(?: \((.*?)\))? \[type: ([^\]]+)\]\n([\s\S]*)$/u.exec(text);
      if (match === null || match[1] === undefined || match[3] === undefined || match[4] === undefined) {
        return null;
      }
      return detailList(
        [
          {
            title: match[2] ?? match[1],
            ...(match[2] === undefined ? {} : { subtitle: match[1] }),
            badge: { label: message("detailReceiptStarted"), tone: "info" },
            fields: [{ label: message("detailFieldType"), value: match[3] }],
            code: { text: match[4] },
          },
        ],
        match[2] ?? match[1],
      );
    }
    case "terminal_read": {
      const match = /\n\[lines: (\d+)-(\d+) of (\d+)\](\n\[output truncated\])?$/u.exec(text);
      if (match === null) return null;
      return detailList(
        [
          {
            title: target,
            subtitle: message("detailOutputLines", [match[1] ?? "", match[2] ?? "", match[3] ?? ""]),
            fields: [],
            code: { text: text.slice(0, match.index) },
            ...(match[4] === undefined ? {} : { description: message("detailOutputTruncated") }),
          },
        ],
        target,
      );
    }
    case "terminal_signal": {
      const match = /^delivered (\S+) to foreground process group (\d+)$/u.exec(text);
      if (match === null || match[1] === undefined || match[2] === undefined) return null;
      return receipt(target, { label: message("detailReceiptSignal"), tone: "success" }, [
        { label: message("detailFieldSignal"), value: match[1] },
        { label: message("detailFieldProcessGroup"), value: match[2] },
      ]);
    }
    case "terminal_close":
      if (text === `closed terminal session ${target}`) {
        return receipt(target, { label: message("detailReceiptClosed"), tone: "neutral" });
      }
      if (text === `terminal session ${target} was already closing`) {
        return receipt(target, { label: message("detailReceiptClosing"), tone: "neutral" });
      }
      return null;
    default:
      return null;
  }
}

// ---------- 检查 / 会话查询 ----------

/** 官方 `hasSpillNotice` 的逐字移植（只保留判定所需的措辞常量）。 */
function hasSpillNotice(text: string): boolean {
  const OPEN = "(";
  const CLOSE = ")";
  const LOCATION = " Full formatted result stored at: ";
  const GUIDANCE_SEPARATOR = ". ";
  const SEPARATOR = "\n\n";
  const EXACT_OMISSION = "Omitted 0 bytes.";
  const COUNT_OFFSET = EXACT_OMISSION.indexOf("0");
  const COUNT_SUFFIX = EXACT_OMISSION.slice(COUNT_OFFSET + 1);
  const describeNone = "";
  const describeUnknown = "More bytes were omitted.";
  const isOmission = (raw: string): boolean => {
    let candidate = raw;
    const imageNotice = / Omitted ([1-9][0-9]*) images\.$/.exec(candidate);
    if (imageNotice !== null) {
      if (!Number.isSafeInteger(Number(imageNotice[1]))) return false;
      candidate = candidate.slice(0, imageNotice.index);
    }
    if (candidate === describeNone || candidate === describeUnknown) return true;
    const omitted = Number(candidate.slice(COUNT_OFFSET, candidate.length - COUNT_SUFFIX.length));
    return (
      Number.isSafeInteger(omitted) &&
      omitted >= 0 &&
      candidate === `Omitted ${omitted} bytes.`
    );
  };
  if (!text.endsWith(CLOSE)) return false;
  let start = 0;
  for (;;) {
    const next = text.indexOf(`${SEPARATOR}${OPEN}`, start);
    const candidate = text.slice(start, next < 0 ? -CLOSE.length : next);
    const location = candidate.indexOf(LOCATION, OPEN.length);
    if (candidate.startsWith(OPEN) && location >= 0 && isOmission(candidate.slice(OPEN.length, location))) {
      return text.indexOf(GUIDANCE_SEPARATOR, start + location + LOCATION.length) >= 0;
    }
    if (next < 0) return false;
    start = next + SEPARATOR.length;
  }
}

function cordisDetails(name: string, value: unknown): DetailsView | null {
  if (!detailRecord(value)) return null;
  if (name === "cordis_inspect" && Array.isArray(value.providers)) {
    return detailList(
      inspectionItems(value.providers),
      message("detailProvidersCount", [value.providers.length]),
    );
  }
  if (name === "cordis_inspect") {
    if (!("data" in value) || typeof value.provider !== "string" || typeof value.method !== "string") {
      return null;
    }
    return detailList(inspectionItems(value.data), `${value.provider}.${value.method}`);
  }
  return null;
}

const TRACE_FIELDS: Readonly<Record<string, DetailKey>> = {
  Created: "detailFieldTime",
  Availability: "detailFieldAvailability",
  Parent: "detailFieldParent",
  "Best match": "detailFieldBestMatch",
  Target: "detailFieldTarget",
  "Replaced by": "detailTraceReplacedBy",
  "Replacement chain": "detailTraceReplacementChain",
  "Events replaced by target": "detailTraceReplaces",
  "Events cited directly as sources": "detailTraceSources",
  "Direct derived events": "detailTraceDerived",
};

function textFields(text: string): DetailsField[] {
  return text.split("\n").flatMap((line) => {
    const match = /^\s*([^:]+): (.+)$/u.exec(line);
    if (match === null || match[1] === undefined || match[2] === undefined) return [];
    const key = Object.hasOwn(TRACE_FIELDS, match[1]) ? TRACE_FIELDS[match[1]] : undefined;
    if (key === undefined) return [];
    const value: DetailsText =
      match[1] === "Created"
        ? { kind: "date", value: match[2], style: "medium" }
        : match[2] === "none"
          ? message("detailNone")
          : match[2];
    return [{ label: message(key), value }];
  });
}

function searchDetails(name: string, text: string): DetailsView | null {
  if (text === "No prior session matches found." || text.endsWith("\n\nNo prior event matches found.")) {
    return detailList([], message("detailMatchesCount", [0]));
  }
  const blocks = text.split(/\n(?=\d+\. )/u).filter((block) => /^\d+\. /u.test(block));
  if (blocks.length === 0) return null;
  const items: DetailsItem[] = [];
  for (const block of blocks) {
    const snippet = /\n\s*Snippet: ([\s\S]*?)(?:\n\nResult cap reached\.|$)/u.exec(block)?.[1];
    if (name === "session_search") {
      const match = /^\d+\. Session (\S+) — (.*)/u.exec(block);
      if (match === null || match[1] === undefined || match[2] === undefined) return null;
      items.push({
        title: match[2],
        subtitle: match[1],
        ...(snippet === undefined ? {} : { description: snippet.trimEnd() }),
        fields: textFields(block),
      });
    } else {
      const match = /^\d+\. seq (\d+) \| ([^|]+) \| ([^|]+) \| ([^\n]+)/u.exec(block);
      if (
        match === null ||
        match[1] === undefined ||
        match[2] === undefined ||
        match[3] === undefined ||
        match[4] === undefined
      ) {
        return null;
      }
      items.push({
        title: snippet?.trimEnd() ?? match[2],
        subtitle: `${match[2].trim()} · #${match[1]}`,
        fields: [
          { label: message("detailFieldTime"), value: { kind: "date", value: match[4], style: "medium" } },
          { label: message("detailFieldSurface"), value: match[3].trim() },
        ],
      });
    }
  }
  return {
    ...detailList(items, message("detailMatchesCount", [items.length])),
    ...(text.includes("Result cap reached.") ? { caption: message("detailMatchesCapped") } : {}),
  };
}

function eventReadDetails(text: string): DetailsView | null {
  const match =
    /^Session (\S+) — ([^\n]*)\nTarget event seq (\d+):\n```json\n([\s\S]*?)\n```([\s\S]*)$/u.exec(text);
  if (
    match === null ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined ||
    match[4] === undefined
  ) {
    return null;
  }
  const event = detailJson(match[4]);
  if (!detailRecord(event) || typeof event.type !== "string" || !detailRecord(event.data)) return null;
  const fields: DetailsField[] = [{ label: message("detailFieldSeq"), value: match[3] }];
  if (typeof event.time === "number") {
    fields.push({
      label: message("detailFieldTime"),
      value: { kind: "date", value: event.time, style: "medium" },
    });
  }
  const groups: DetailsGroup[] = [];
  const adjacent = match[5]?.trim();
  if (adjacent) {
    groups.push({
      label: message("detailEventNeighbors"),
      items: [{ fields: [], description: adjacent }],
    });
  }
  return detailList(
    [
      { title: event.type, subtitle: `${match[2]} · ${match[1]}`, fields },
      ...inspectionItems(event.data),
      ...(groups.length === 0 ? [] : [{ fields: [], groups }]),
    ],
    `${event.type} · #${match[3]}`,
  );
}

function traceDetails(name: string, text: string): DetailsView | null {
  const match = /^Session (\S+) — ([^\n]*)\n([\s\S]*)$/u.exec(text);
  if (
    match === null ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    return null;
  }
  if (name === "session_event_trace") {
    return detailList([{ title: match[2], subtitle: match[1], fields: textFields(match[3]) }], match[2]);
  }
  const sections = match[3].split("\n\n");
  const items: DetailsItem[] = [
    { title: match[2], subtitle: match[1], fields: textFields(sections[0] ?? "") },
  ];
  for (const section of sections.slice(1)) {
    const firstBreak = section.indexOf("\n");
    const label = section.startsWith("Ancestors (nearest first):")
      ? message("detailTraceAncestors")
      : section.startsWith("Descendants:")
        ? message("detailTraceDescendants")
        : undefined;
    if (label === undefined || firstBreak < 0) return null;
    const body = section.slice(firstBreak + 1);
    items.push({
      title: label,
      fields: [],
      ...(body === "- none" || body === "- none (target is a root session)"
        ? { description: message("detailNone") }
        : { lines: body.split("\n").map((line) => line.replace(/^(\s*)- /u, "$1")) }),
    });
  }
  return detailList(items, match[2]);
}

/** 官方 `inspectionDetails`：检查与会话查询（只含目标工具）。 */
function inspectionDetails(
  name: string,
  text: string,
  json: unknown,
): DetailsView | null {
  switch (name) {
    case "cordis_inspect":
      return cordisDetails(name, json);
    case "session_search":
    case "session_event_search":
      return searchDetails(name, text);
    case "session_event_read":
      return eventReadDetails(text);
    case "session_trace":
    case "session_event_trace":
      return traceDetails(name, text);
    default:
      return null;
  }
}

// ---------- 目标与自动化任务 ----------

function goalDetail(value: unknown): DetailsView | null {
  if (!detailRecord(value)) return null;
  if (value.goal === null) return { items: [], empty: message("detailGoalEmpty") };
  const goal = value.goal;
  if (
    !detailRecord(goal) ||
    !nonempty(goal.id) ||
    !nonempty(goal.objective) ||
    !count(goal.revision) ||
    !count(goal.roundsStarted) ||
    !count(goal.maxGoalRounds)
  ) {
    return null;
  }
  const phase = goal.phase;
  if (phase !== "active" && phase !== "paused" && phase !== "blocked" && phase !== "complete") {
    return null;
  }
  if (value.activation !== "armed" && value.activation !== "disarmed") return null;
  const fields: DetailsField[] = [
    {
      label: message("detailState"),
      value: { kind: "goalState", phase, activation: value.activation },
    },
    {
      label: message("detailGoalRounds"),
      value: `${goal.roundsStarted} / ${goal.maxGoalRounds}`,
    },
  ];
  if (goal.blockedReason !== undefined) {
    if (
      !detailRecord(goal.blockedReason) ||
      !nonempty(goal.blockedReason.code) ||
      !nonempty(goal.blockedReason.message)
    ) {
      return null;
    }
    fields.push({ label: message("detailGoalReason"), value: goal.blockedReason.message });
  }
  return { items: [{ title: goal.objective, fields }] };
}

function validWeekdays(days: unknown): number[] | undefined {
  if (!Array.isArray(days) || days.length === 0) return undefined;
  const out: number[] = [];
  for (const day of days) {
    if (typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 7) return undefined;
    out.push(day);
  }
  return out;
}

/** 存储的墙上时钟去掉零秒（官方 `shortTime`）。 */
function shortTime(time: string): string {
  return time.replace(/:00\.000$/, "").replace(/\.000$/, "");
}

const SCHEDULE_STATE_KEYS: Readonly<Record<string, DetailKey>> = {
  scheduled: "detailScheduleScheduled",
  overdue: "detailScheduleOverdue",
  active: "detailScheduleActive",
  paused: "detailSchedulePaused",
  ended: "detailScheduleEnded",
};

function scheduleItem(value: unknown): DetailsItem | null {
  if (!detailRecord(value) || !nonempty(value.id) || typeof value.scheduledAt !== "string") return null;
  const title = nonempty(value.title) ? value.title : value.prompt;
  if (!nonempty(title)) return null;
  const state = value.status ?? value.state;
  if (value.status === undefined) {
    if (
      !nonempty(value.prompt) ||
      (value.deliveryMode !== "host" && value.deliveryMode !== "session-local") ||
      (state !== "scheduled" && state !== "overdue")
    ) {
      return null;
    }
  } else if (
    !nonempty(value.title) ||
    (state !== "active" && state !== "paused" && state !== "ended")
  ) {
    return null;
  }
  const date = new Date(value.scheduledAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.scheduledAt) return null;
  let frequency: DetailFrequency;
  switch (value.kind) {
    case "rrule": {
      if (typeof value.rrule !== "string") return null;
      const rule = value.rrule
        .split("\n")
        .find((line) => line.startsWith("RRULE:"))
        ?.slice("RRULE:".length);
      if (!nonempty(rule)) return null;
      frequency = { kind: "custom" };
      break;
    }
    case "at":
      frequency = { kind: "once" };
      break;
    case "after":
      if (!count(value.afterSeconds) || value.afterSeconds === 0) return null;
      frequency = { kind: "once" };
      break;
    case "every":
      if (!count(value.everySeconds) || value.everySeconds === 0) return null;
      frequency = { kind: "every", seconds: value.everySeconds };
      break;
    case "daily":
      if (!nonempty(value.time) || !nonempty(value.timeZone)) return null;
      frequency = { kind: "daily", time: shortTime(value.time), zone: value.timeZone };
      break;
    case "weekly": {
      const weekdays = validWeekdays(value.weekdays);
      if (!nonempty(value.time) || !nonempty(value.timeZone) || weekdays === undefined) return null;
      frequency = {
        kind: "weekly",
        weekdays,
        time: shortTime(value.time),
        zone: value.timeZone,
      };
      break;
    }
    case "cron":
      if (!nonempty(value.expression) || !nonempty(value.timeZone)) return null;
      frequency = { kind: "cron", expression: value.expression, zone: value.timeZone };
      break;
    default:
      return null;
  }
  const stateKey = typeof state === "string" ? SCHEDULE_STATE_KEYS[state] : undefined;
  if (stateKey === undefined) return null;
  return {
    title,
    fields: [
      {
        label: message("detailScheduleWhen"),
        value: { kind: "date", value: value.scheduledAt, style: "scheduled" },
      },
      { label: message("detailScheduleFrequency"), value: { kind: "frequency", frequency } },
      { label: message("detailState"), value: message(stateKey) },
    ],
  };
}

function single(item: DetailsItem | null): DetailsView | null {
  return item === null ? null : { items: [item] };
}

function deletedTask(value: unknown): DetailsView | null {
  if (!detailRecord(value) || !nonempty(value.id) || value.deleted !== true) return null;
  return {
    items: [
      {
        title: value.id,
        fields: [{ label: message("detailState"), value: message("detailScheduleDeleted") }],
      },
    ],
  };
}

function scheduleList(value: unknown): DetailsView | null {
  const entries = Array.isArray(value) ? value : detailRecord(value) ? value.items : undefined;
  if (!Array.isArray(entries)) return null;
  const items: DetailsItem[] = [];
  for (const entry of entries) {
    const item = scheduleItem(entry);
    if (item === null) return null;
    items.push(item);
  }
  return {
    items,
    summary: message("detailScheduleCount", [items.length]),
    empty: message("detailScheduleEmpty"),
  };
}

function singleResultText(facts: ToolCardFacts): string | undefined {
  if (facts.content !== undefined) {
    if (!Array.isArray(facts.content) || facts.content.length !== 1) return undefined;
    const only = facts.content[0] as { type?: unknown; text?: unknown } | undefined;
    return only?.type === "text" && typeof only.text === "string" ? only.text : undefined;
  }
  return facts.output;
}

/**
 * 把一次已结算工具调用的原始事实折成结构化详情。
 * @param facts - 工具名、参数原文、结果正文/内容块与元数据。
 * @returns 语言无关的详情；非目标工具、未结算、失败、中断或形状不识别时返回 undefined。
 */
export function toolDetailsOf(facts: ToolCardFacts): DetailsView | undefined {
  if (!facts.settled || facts.isError || facts.interrupted) return undefined;
  if (!DETAILS_TOOL_NAMES.has(facts.name)) return undefined;
  let args: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(facts.argsRaw || "{}") as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    args = undefined;
  }
  if (args === undefined) return undefined;
  const text = singleResultText(facts);
  // 落盘提示是预览占位，不是工具结果正文；任何详情模型都不能把它当成记录行。
  // 有效的 subagent activation meta 不依赖文本，text 缺失时仍按官方判据继续。
  if (text !== undefined && hasSpillNotice(text)) return undefined;
  if (facts.name === "subagent" || facts.name === "subagent_fork") {
    return subagentDetails(args, text, facts.meta) ?? undefined;
  }
  if (text === undefined) return undefined;
  const json = detailJson(text);
  const details = controlDetails(facts.name, args, text, json) ?? inspectionDetails(facts.name, text, json);
  if (details !== null) return details;
  if (json === undefined) return undefined;
  switch (facts.name) {
    case "create_goal":
    case "get_goal":
    case "update_goal":
      return goalDetail(json) ?? undefined;
    case "schedule_create":
    case "schedule_view":
      return single(scheduleItem(json)) ?? undefined;
    case "schedule_edit":
      return (deletedTask(json) ?? single(scheduleItem(json))) ?? undefined;
    case "schedule_list":
      return scheduleList(json) ?? undefined;
    default:
      return undefined;
  }
}
