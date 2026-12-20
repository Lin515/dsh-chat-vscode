/**
 * 专用工具行的**契约事实**：Office 三工具、`cua`、`cua_run_code` 与
 * `timeline_tasks` 的成功回执。宿主侧一次折好，界面只负责画——与
 * `shared/toolCard.ts` 同一条分工。
 *
 * 逐条对齐官方 rc.4 的判据（括号里是官方出处）：
 * - Office（`ui-tool/.../office-row.tsx` + `models/office-card-model.ts`）：
 *   六个工具名（含旧的 `office_*`）都有专用行；标题由工具名决定，摘要取参数里的
 *   `input`（转换 / 重算再缀 `→ format`），展开体**只**取结果里的 text 块（不显示
 *   页面图片）。可打开路径优先取结算 meta 里的绝对 `path`，否则取绝对形态的
 *   `input`。运行中也给视图（摘要可为空），因此不依赖通用 IN/OUT。
 * - `cua`（`cua/src/client/actions/action-model.ts` + `ActionRow.tsx`）：
 *   动作标签、按住修饰键、参数摘要（文本引号 / 按键记法 / 滚动方向行数）全部只从
 *   参数推导；状态决定失败或中断时的摘要文案。展开体是 IN/OUT，成功截图改由现有
 *   图库显示（图库在界面层，视图里**不**放 base64）。
 * - `cua_run_code`（`ui-tool/.../source-code-row.tsx` + `formatToolBody` 的 code
 *   分支）：正文是参数里的 `code` 源码，展开输出是结果文本（图片块按名称与尺寸
 *   显示，不丢原扩展的截图图库）。
 * - `timeline_tasks`（`experimental/timeline/src/client/TaskCard.tsx`）：
 *   **仅**成功、未中断且 `meta.timeline` 通过官方 `taskReceiptSchema` 全量校验时
 *   给任务卡；运行中、失败、中断、缺 / 非法 / 为 null 的回执一律 undefined，
 *   回退通用 IN/OUT（移交口径，比官方 TaskCard 的失败态更保守）。
 *
 * 刻意不复刻的两处：
 * 1. Office 摘要相对会话目录缩短，但没有宿主账户 home，无法做 `~` 缩写；
 * 2. CUA 按键记法只能由参数里的系统专属键名指认，证明不了时回退 Windows 键名
 *    （官方取已启用原生 provider 的系统，扩展拿不到该观察）。
 *
 * 纯函数、浏览器安全；断言见 `scripts/extraTools.test.ts`。
 */
import { parseToolArgs, type ToolCardFacts } from "./toolCard";
import {
  isAbsoluteWorkspacePath,
  recordedAbsolutePath,
  relativizeToCwd,
} from "./workspacePath";

// ---------- Office ----------

/** Office 行的三种动作。 */
export type OfficeAction = "render" | "convert" | "recalculate";

/** 当前与早期的 Office 工具名（官方 `TITLE_KEYS`）。 */
const OFFICE_ACTIONS: Readonly<Record<string, OfficeAction>> = {
  document_render: "render",
  document_convert: "convert",
  document_recalculate: "recalculate",
  office_render: "render",
  office_convert: "convert",
  office_recalculate: "recalculate",
};

// ---------- CUA ----------

/** 有独立动作标签的方法名（官方 `METHOD_KINDS`）。 */
const CUA_METHOD_KINDS = [
  "getCapabilities",
  "listApps",
  "findApps",
  "getApp",
  "launchApp",
  "activate",
  "show",
  "listWindows",
  "getState",
  "listActions",
  "getActionSchema",
  "performAction",
  "mouseMove",
  "click",
  "setValue",
  "selectText",
  "typeText",
  "paste",
  "pressKey",
  "scroll",
  "drag",
  "screenshot",
] as const;

/** 一次 `cua` 调用的动作身份；每个 kind 都有对应的 `action.*` 词典条目。 */
export type CuaActionKind =
  | (typeof CUA_METHOD_KINDS)[number]
  | "doubleClick"
  | "rightClick"
  | "middleClick"
  | "rightDoubleClick"
  | "middleDoubleClick"
  | "rightDrag"
  | "middleDrag"
  | "clickAndHold"
  | "doubleClickAndHold"
  | "rightClickAndHold"
  | "middleClickAndHold"
  | "rightDoubleClickAndHold"
  | "middleDoubleClickAndHold"
  | "mouseDown"
  | "mouseUp"
  | "rightMouseDown"
  | "rightMouseUp"
  | "middleMouseDown"
  | "middleMouseUp"
  | "keyDown"
  | "keyUp"
  | "findAllApps"
  | "getAppState"
  | "getStateChanges"
  | "getAppStateChanges"
  | "placeCursorBefore"
  | "placeCursorAfter";

/** 滚动详情里的方向。 */
export type CuaScrollDirection = "up" | "down" | "left" | "right";

/** 动作在折叠摘要里如何写出它作用的东西。 */
export type CuaActionDetail =
  | { readonly type: "none" }
  /** 输入的文本、选中的文本、搜索词：行里加引号。 */
  | { readonly type: "text"; readonly text: string }
  /** 标识符、JSON 值或没有标签的方法名：原样写出。 */
  | { readonly type: "plain"; readonly text: string }
  /** 一次按键，保留模型写的名字。 */
  | { readonly type: "keys"; readonly modifiers: readonly string[]; readonly key: string }
  /** 滚动行数；正数表示露出上方或左侧的内容。 */
  | { readonly type: "scroll"; readonly x: number; readonly y: number };

/** 一次 `cua` 调用由参数推导的折叠行内容。 */
export interface CuaActionModel {
  /** `method` 未完整到达或没有标签时为 undefined。 */
  readonly kind: CuaActionKind | undefined;
  /** 指针动作按住时的修饰键（按模型写的原样）。 */
  readonly modifiers: readonly string[];
  readonly detail: CuaActionDetail;
}

/** 折叠摘要最多保留的字数；更窄时由行自身的省略号处理。 */
const DETAIL_MAX_LENGTH = 200;

const NONE: CuaActionDetail = { type: "none" };

/** 输入或选中的字面文本字段。 */
const QUOTED_FIELDS: Readonly<Record<string, string>> = {
  typeText: "text",
  paste: "text",
  selectText: "text",
};

/** 说明作用于哪个对象的标识符字段。 */
const PLAIN_FIELDS: Readonly<Record<string, string>> = { getApp: "selector" };

type CuaButton = "left" | "right" | "middle";

const CLICK_KINDS = { left: "click", right: "rightClick", middle: "middleClick" } as const;
const DOUBLE_CLICK_KINDS = {
  left: "doubleClick",
  right: "rightDoubleClick",
  middle: "middleDoubleClick",
} as const;
const HOLD_KINDS = {
  left: "clickAndHold",
  right: "rightClickAndHold",
  middle: "middleClickAndHold",
} as const;
const DOUBLE_HOLD_KINDS = {
  left: "doubleClickAndHold",
  right: "rightDoubleClickAndHold",
  middle: "middleDoubleClickAndHold",
} as const;
const DRAG_KINDS = { left: "drag", right: "rightDrag", middle: "middleDrag" } as const;
const CURSOR_KINDS: Readonly<Record<string, CuaActionKind>> = {
  cursor_before: "placeCursorBefore",
  cursor_after: "placeCursorAfter",
};
const HELD_INPUT_KINDS = {
  toggleMouse: {
    left: { down: "mouseDown", up: "mouseUp" },
    right: { down: "rightMouseDown", up: "rightMouseUp" },
    middle: { down: "middleMouseDown", up: "middleMouseUp" },
  },
  sendKeyEvent: { down: "keyDown", up: "keyUp" },
} as const;

function isMethodKind(method: string): method is (typeof CUA_METHOD_KINDS)[number] {
  return (CUA_METHOD_KINDS as readonly string[]).includes(method);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 没写鼠标键时工具按左键。 */
function button(params: Record<string, unknown>): CuaButton {
  return params.mouseButton === "right" || params.mouseButton === "middle"
    ? params.mouseButton
    : "left";
}

function actionKind(method: string, params: Record<string, unknown>): CuaActionKind | undefined {
  switch (method) {
    case "click": {
      // 0 毫秒的按住等同于普通点击。
      const held = typeof params.holdMs === "number" && params.holdMs > 0;
      if (params.clickCount === 2) {
        return (held ? DOUBLE_HOLD_KINDS : DOUBLE_CLICK_KINDS)[button(params)];
      }
      return (held ? HOLD_KINDS : CLICK_KINDS)[button(params)];
    }
    case "drag":
      return DRAG_KINDS[button(params)];
    // 默认动作与具名动作读作同一句话；名字留在展开的参数里。
    case "invoke":
      return "performAction";
    // null 或空搜索词表示列出所有可发现应用。
    case "findApps":
      return params.query === null || params.query === "" ? "findAllApps" : "findApps";
    case "getState": {
      const app = params.windowId === undefined;
      if (params.showDiff === true) return app ? "getAppStateChanges" : "getStateChanges";
      return app ? "getAppState" : "getState";
    }
    case "selectText":
      return typeof params.selectionType === "string"
        ? CURSOR_KINDS[params.selectionType] ?? "selectText"
        : "selectText";
  }
  if (method === "toggleMouse" || method === "sendKeyEvent") {
    const direction = params.direction;
    if (direction !== "down" && direction !== "up") return undefined;
    return method === "toggleMouse"
      ? HELD_INPUT_KINDS.toggleMouse[button(params)][direction]
      : HELD_INPUT_KINDS.sendKeyEvent[direction];
  }
  return isMethodKind(method) ? method : undefined;
}

/** 只取首行，后续行或长度上限切掉时缀省略号（官方 `excerpt`）。 */
function excerpt(text: string): string {
  const kept = text.replace(/\r?\n[\s\S]*$/u, "").slice(0, DETAIL_MAX_LENGTH);
  return kept.length < text.length ? `${kept}…` : kept;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function actionDetail(method: string, params: Record<string, unknown>): CuaActionDetail {
  if (method === "pressKey" || method === "sendKeyEvent") {
    return typeof params.key === "string"
      ? { type: "keys", modifiers: strings(params.modifiers), key: params.key }
      : NONE;
  }
  if (method === "scroll") {
    const x = typeof params.deltaLinesX === "number" ? params.deltaLinesX : 0;
    const y = typeof params.deltaLinesY === "number" ? params.deltaLinesY : 0;
    return x === 0 && y === 0 ? NONE : { type: "scroll", x, y };
  }
  if (method === "findApps") {
    // 空搜索词列出所有应用，标签已经这么说了。
    return typeof params.query === "string" && params.query !== ""
      ? { type: "text", text: excerpt(params.query) }
      : NONE;
  }
  if (method === "setValue") {
    const value = params.value;
    if (value === undefined) return NONE;
    return typeof value === "string"
      ? { type: "text", text: excerpt(value) }
      : { type: "plain", text: excerpt(JSON.stringify(value) ?? String(value)) };
  }
  const textField = QUOTED_FIELDS[method];
  if (textField !== undefined) {
    const text = params[textField];
    return typeof text === "string" ? { type: "text", text: excerpt(text) } : NONE;
  }
  const plainField = PLAIN_FIELDS[method];
  if (plainField !== undefined) {
    const plain = params[plainField];
    return typeof plain === "string" ? { type: "plain", text: excerpt(plain) } : NONE;
  }
  return NONE;
}

/**
 * 从一次 `cua` 调用的完整参数推导动作身份、按住的修饰键与摘要详情
 * （官方 `cuaActionModel`）。
 * @param args - 已解析的参数对象；半截或非对象按没有参数处理。
 * @returns 折叠行内容；`method` 缺失或不是字符串时 kind 为 undefined。
 */
export function cuaActionModel(args: Record<string, unknown> | undefined): CuaActionModel {
  const method = typeof args?.method === "string" ? args.method : undefined;
  if (method === undefined) return { kind: undefined, modifiers: [], detail: NONE };
  const raw = args?.params;
  const params: Record<string, unknown> = isRecord(raw) ? raw : {};
  const kind = actionKind(method, params);
  if (kind === undefined) return { kind, modifiers: [], detail: { type: "plain", text: method } };
  // 只有 click 与 drag 按住修饰键；按键自身的修饰键属于它的详情。
  const modifiers = method === "click" || method === "drag" ? strings(params.modifiers) : [];
  return { kind, modifiers, detail: actionDetail(method, params) };
}

// ---------- 结果块 ----------

/** 结果里的图片块（只带元数据，不含字节）。 */
export interface ExtraImagePart {
  type: "image";
  attachmentId: string;
  name?: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * 结果内容块的展示投影：
 * - text：原样文本；
 * - image：名称与尺寸（字节由界面从 `tool.images` 取，绝不进视图）；
 * - other：无法识别的块，按官方口径美化 JSON。
 */
export type ExtraResultPart =
  | { type: "text"; text: string }
  | ExtraImagePart
  | { type: "other"; json: string };

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 把结果内容块折成展示部件（官方 `ActionRow.resultText` 与 `formatResultImage` 的输入）。 */
function resultPartsOf(content: unknown, fallbackOutput: string | undefined): ExtraResultPart[] {
  const parts: ExtraResultPart[] = [];
  if (Array.isArray(content)) {
    for (const item of content) {
      if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
        parts.push({ type: "text", text: item.text });
        continue;
      }
      if (isRecord(item) && item.type === "image" && isRecord(item.attachment)) {
        const attachment = item.attachment;
        const { attachmentId, name, width, height, bytes } = attachment;
        if (
          typeof attachmentId === "string" &&
          attachmentId !== "" &&
          (name === undefined || typeof name === "string") &&
          positiveInteger(width) &&
          positiveInteger(height) &&
          positiveInteger(bytes)
        ) {
          parts.push({
            type: "image",
            attachmentId,
            ...(name === undefined ? {} : { name }),
            width,
            height,
            bytes,
          });
          continue;
        }
      }
      parts.push({ type: "other", json: safeJson(item) });
    }
  }
  // 旧记录或宿主只给了正文时退回正文；官方在空错误内容上用 error.name:code，
  // 扩展的契约事实没有这两个字段，正文里通常已经带了同样的信息。
  if (parts.length === 0 && fallbackOutput) parts.push({ type: "text", text: fallbackOutput });
  return parts;
}

/** 结果是否会产生非空展示文本（决定折叠行能否展开；与界面格式化后的非空一致）。 */
function resultHasOutput(result: readonly ExtraResultPart[]): boolean {
  if (result.length > 1) return true;
  return result.some((part) => part.type !== "text" || part.text !== "");
}

/** 官方 `ToolRow.resultText` 的连接方式：相邻两块之间补换行，前一块已以换行结尾时不重复补。 */
function smartJoin(parts: readonly string[]): string {
  return parts.reduce(
    (text, part, index) => text + (index === 0 || text.endsWith("\n") ? "" : "\n") + part,
    "",
  );
}

/** 官方 `OfficeRow` 的正文：只取 text 块，用换行连接，空串视为没有输出。 */
function officeOutputOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const texts: string[] = [];
  for (const item of content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
      texts.push(item.text);
    }
  }
  return texts.join("\n") || undefined;
}

/** 官方 `toolRowModel` 的通用结果文本（错误摘要的来源）：非文本块美化 JSON。 */
function flattenedOutputOf(content: unknown, fallback: string | undefined): string | undefined {
  if (Array.isArray(content) && content.length > 0) {
    const parts = content.map((item) =>
      isRecord(item) && item.type === "text" && typeof item.text === "string"
        ? item.text
        : safeJson(item),
    );
    const joined = smartJoin(parts);
    if (joined !== "") return joined;
  }
  return fallback || undefined;
}

function firstLine(text: string): string {
  const cut = text.indexOf("\n");
  return cut === -1 ? text : text.slice(0, cut);
}

// ---------- Timeline 回执 ----------

/** 回执里的任务状态（官方 `statuses`）。 */
export const TIMELINE_TASK_STATUSES = [
  "pending",
  "active",
  "paused",
  "blocked",
  "done",
  "retired",
] as const;

/** 任务状态。 */
export type TimelineTaskStatus = (typeof TIMELINE_TASK_STATUSES)[number];

/** 回执里列出的一个任务（官方 `taskReceiptSchema.shape.tasks.element`）。 */
export interface TimelineReceiptTask {
  id: string;
  title: string;
  note: string;
  status: TimelineTaskStatus;
  before: number;
  after: number;
}

/** `timeline_tasks` 成功结果里固定下来的任务进展回执（官方 `taskReceiptSchema`）。 */
export interface TimelineTaskReceipt {
  version: 1;
  tree: string;
  title: string;
  branch: string | null;
  at: number;
  previousAt: number | null;
  before: number;
  after: number;
  total: number;
  tasks: TimelineReceiptTask[];
}

const MAX_TIMESTAMP = 8640000000000000;
const RECEIPT_KEYS = [
  "version",
  "tree",
  "title",
  "branch",
  "at",
  "previousAt",
  "before",
  "after",
  "total",
  "tasks",
] as const;
const RECEIPT_TASK_KEYS = ["id", "title", "note", "status", "before", "after"] as const;

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_TIMESTAMP;
}

function unit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** `taskId` / `treeId`：trim 后 1–80 字符，解析结果取 trim 后的值。 */
function trimmedId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 80 ? trimmed : undefined;
}

function receiptTaskOf(value: unknown): TimelineReceiptTask | undefined {
  if (!isRecord(value) || !exactKeys(value, RECEIPT_TASK_KEYS)) return undefined;
  const id = trimmedId(value.id);
  if (id === undefined) return undefined;
  if (typeof value.title !== "string" || value.title.length < 1 || value.title.length > 120) return undefined;
  if (!boundedString(value.note, 400)) return undefined;
  if (!(TIMELINE_TASK_STATUSES as readonly string[]).includes(value.status as string)) return undefined;
  if (!unit(value.before) || !unit(value.after)) return undefined;
  return {
    id,
    title: value.title,
    note: value.note,
    status: value.status as TimelineTaskStatus,
    before: value.before,
    after: value.after,
  };
}

/**
 * 校验并收窄 `taskReceiptSchema` 的回执（含 `.strict()` 与 refine）。
 * @param value - 未经信任的 `meta.timeline` 值。
 * @returns 通过全量校验的回执，或 undefined。
 */
export function timelineReceiptOf(value: unknown): TimelineTaskReceipt | undefined {
  if (!isRecord(value) || !exactKeys(value, RECEIPT_KEYS)) return undefined;
  if (value.version !== 1) return undefined;
  const tree = trimmedId(value.tree);
  if (tree === undefined) return undefined;
  if (typeof value.title !== "string" || value.title.length < 1 || value.title.length > 120) return undefined;
  if (!(value.branch === null || boundedString(value.branch, 120))) return undefined;
  if (!timestamp(value.at)) return undefined;
  if (!(value.previousAt === null || timestamp(value.previousAt))) return undefined;
  if (!unit(value.before) || !unit(value.after)) return undefined;
  if (
    typeof value.total !== "number" ||
    !Number.isInteger(value.total) ||
    value.total <= 0 ||
    value.total > 1000
  ) {
    return undefined;
  }
  if (!Array.isArray(value.tasks) || value.tasks.length < 1 || value.tasks.length > 6) return undefined;
  const tasks: TimelineReceiptTask[] = [];
  for (const raw of value.tasks) {
    const task = receiptTaskOf(raw);
    if (!task) return undefined;
    tasks.push(task);
  }
  if (value.total < tasks.length) return undefined;
  return {
    version: 1,
    tree,
    title: value.title,
    branch: value.branch,
    at: value.at,
    previousAt: value.previousAt,
    before: value.before,
    after: value.after,
    total: value.total,
    tasks,
  };
}

// ---------- 视图 ----------

/** 运行 / 结算状态（与官方 `ToolRowState` 去掉 preparing 后的四态）。 */
export type ExtraToolState = "running" | "ok" | "error" | "stopped";

/**
 * 六个工具在展开区与行头上的专用投影（语言中立）。
 * 不含任何图片字节：图片元数据在这里，可显示的 data URL 由 `tool.images` 提供。
 */
export type ExtraToolView =
  | {
      kind: "office";
      action: OfficeAction;
      state: ExtraToolState;
      /** 输入路径（相对会话目录缩短），转换 / 重算再缀 `→ format`；参数未完整时为空串。 */
      summary: string;
      /** 可打开的绝对输入路径（结算 meta 优先，其次绝对参数）。 */
      filePath?: string;
      /** 结果里的 text 块（换行连接）；没有文本块时不显示正文。 */
      output?: string;
      /** 失败时折叠行的首行原因（通用结果文本的首行）。 */
      errorSummary?: string;
    }
  | {
      kind: "cua";
      state: ExtraToolState;
      /** 动作身份；参数未完整或方法没有标签时为 undefined。 */
      action?: CuaActionKind;
      modifiers: string[];
      detail: CuaActionDetail;
      /** 模型写入的原始参数（展开的 IN 卡与格式化成败都由界面处理）。 */
      argsRaw: string;
      /** 结果内容块（text / image 元数据 / other）；运行中为空。 */
      result: ExtraResultPart[];
    }
  | {
      kind: "cua_run_code";
      state: ExtraToolState;
      /** 程序描述（参数里的 description 首行）；行头标题优先用它，缺失时回退到通用代码标题。 */
      description?: string;
      /** 源码正文（参数里的 code；参数未完整时是格式化后的原始 JSON / 原文）。 */
      body?: string;
      /** 结果内容块（text / image 元数据 / other）；运行中为空。 */
      result: ExtraResultPart[];
    }
  | {
      kind: "timeline_tasks";
      receipt: TimelineTaskReceipt;
    };

function stateOf(facts: ToolCardFacts): ExtraToolState {
  if (!facts.settled) return "running";
  if (facts.interrupted) return "stopped";
  return facts.isError ? "error" : "ok";
}

function officeViewOf(facts: ToolCardFacts, action: OfficeAction): ExtraToolView {
  const args = parseToolArgs(facts.argsRaw);
  const input = typeof args?.input === "string" && args.input !== "" ? args.input : undefined;
  const format =
    action === "render"
      ? undefined
      : typeof args?.format === "string" && args.format !== ""
        ? args.format
        : undefined;
  const short = (path: string): string => relativizeToCwd(path, facts.sessionCwd);
  const summary =
    input === undefined ? "" : format === undefined ? short(input) : `${short(input)} → ${format}`;
  const recorded = facts.settled ? recordedAbsolutePath(facts.meta, "path") : undefined;
  const filePath =
    recorded ?? (input !== undefined && isAbsoluteWorkspacePath(input) ? input : undefined);
  const state = stateOf(facts);
  const output = facts.settled ? officeOutputOf(facts.content) : undefined;
  const flattened = facts.settled
    ? flattenedOutputOf(facts.content, facts.output)
    : undefined;
  const reason = state === "error" && flattened !== undefined ? firstLine(flattened) : undefined;
  return {
    kind: "office",
    action,
    state,
    summary,
    ...(filePath === undefined ? {} : { filePath }),
    ...(output === undefined ? {} : { output }),
    ...(reason === undefined || reason === "" ? {} : { errorSummary: reason }),
  };
}

function cuaViewOf(facts: ToolCardFacts): ExtraToolView {
  const args = parseToolArgs(facts.argsRaw);
  const model = cuaActionModel(args);
  const state = stateOf(facts);
  return {
    kind: "cua",
    state,
    ...(model.kind === undefined ? {} : { action: model.kind }),
    modifiers: [...model.modifiers],
    detail: model.detail,
    argsRaw: facts.argsRaw,
    result: facts.settled ? resultPartsOf(facts.content, facts.output) : [],
  };
}

function cuaCodeViewOf(facts: ToolCardFacts): ExtraToolView {
  const state = stateOf(facts);
  let body: string | undefined;
  let description: string | undefined;
  if (facts.argsRaw !== "") {
    try {
      const parsed = JSON.parse(facts.argsRaw) as unknown;
      if (isRecord(parsed)) {
        if (typeof parsed.description === "string" && parsed.description !== "") {
          description = firstLine(parsed.description);
        }
        if (typeof parsed.code === "string" && parsed.code !== "") {
          body = parsed.code;
        } else {
          body = JSON.stringify(parsed, null, 2);
        }
      } else {
        body = JSON.stringify(parsed, null, 2);
      }
    } catch {
      body = facts.argsRaw;
    }
  }
  return {
    kind: "cua_run_code",
    state,
    ...(description === undefined ? {} : { description }),
    ...(body === undefined ? {} : { body }),
    result: facts.settled ? resultPartsOf(facts.content, facts.output) : [],
  };
}

function timelineViewOf(facts: ToolCardFacts): ExtraToolView | undefined {
  // 仅成功且带合法回执才启用（运行中 / 失败 / 中断 / 缺回执都保持通用 IN/OUT）。
  if (!facts.settled || facts.isError || facts.interrupted) return undefined;
  if (!isRecord(facts.meta) || !Object.hasOwn(facts.meta, "timeline")) return undefined;
  const receipt = timelineReceiptOf(facts.meta.timeline);
  return receipt === undefined ? undefined : { kind: "timeline_tasks", receipt };
}

/**
 * 折出专用工具视图；返回 undefined 表示走原有通用渲染。
 * @param facts - 适配器在「建卡」与「结算」两处都能给齐的契约事实。
 * @returns 专用视图，或 undefined。
 */
export function extraToolOf(facts: ToolCardFacts): ExtraToolView | undefined {
  if (facts.name === "cua") return cuaViewOf(facts);
  if (facts.name === "cua_run_code") return cuaCodeViewOf(facts);
  if (facts.name === "timeline_tasks") return timelineViewOf(facts);
  const office = Object.hasOwn(OFFICE_ACTIONS, facts.name) ? OFFICE_ACTIONS[facts.name] : undefined;
  if (office !== undefined) return officeViewOf(facts, office);
  return undefined;
}

/**
 * 这个专用视图展开后是否有内容可看（行头据此决定能否点开）。
 * @param view - `extraToolOf` 的返回值。
 * @returns 是否可展开。
 */
export function extraExpandable(view: ExtraToolView): boolean {
  switch (view.kind) {
    case "office":
      return view.output !== undefined;
    case "cua":
      return view.argsRaw !== "" || resultHasOutput(view.result);
    case "cua_run_code":
      return view.body !== undefined || resultHasOutput(view.result);
    case "timeline_tasks":
      return true;
  }
}
