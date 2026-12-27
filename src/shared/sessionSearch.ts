/**
 * `session/searchStream` 的线形状、严格解码与查询规范化（宿主与界面共用，纯函数）。
 *
 * 对照官方会话控制器与 `@deepseek-ai/dsh-session-search` 的公开类型：`matches` 只带
 * `sessionId/title?/field/snippet/highlights`，`done` 只带 `hasMore/available/complete/progress?`。
 * 任何字段形状不对、字段值不在闭集里、或高亮偏移不满足「升序、不重叠、落在 snippet 内」的帧，
 * 整帧返回 `undefined`，由调用方丢弃——不信任网络输入，也不把坏数据送进界面。
 */

import { isRecord } from "./jsonValue";

/** 官方 `SESSION_SEARCH_FIELD_GATE` 的闭集（多一个都按坏帧拒收）。 */
export const SESSION_SEARCH_FIELDS = [
  "title",
  "prompt",
  "response",
  "thinking",
  "tool-call",
  "tool-result",
] as const;
export type SessionSearchField = (typeof SESSION_SEARCH_FIELDS)[number];

/** `session/searchStream` 的查询长度上限，按 JavaScript UTF-16 码元计。 */
export const SESSION_SEARCH_QUERY_MAX = 500;
/** 最后一次按键与一次新的宿主搜索之间的停顿（官方 `SEARCH_DEBOUNCE_MS`）。 */
export const SESSION_SEARCH_DEBOUNCE_MS = 150;
/**
 * 连续多少整页没有带来任何当前范围内的新命中后停止自动续页（至少第一页之后才会计数）。
 * 达到上限仍保留「加载更多」入口与 `hasMore`，不会把「本页全在范围外」说成没有结果。
 */
export const SESSION_SEARCH_NO_PROGRESS_LIMIT = 8;

/** 归档筛选：普通列表排除归档；归档列表只看归档（与官方侧栏筛选同口径）。 */
export type SessionSearchArchived = "exclude" | "only";

export interface SessionSearchHighlightSpan {
  /** `snippet` 内的 UTF-16 起点（含）。 */
  start: number;
  /** `snippet` 内的 UTF-16 终点（不含）。 */
  end: number;
}

/** 服务端一条命中（宿主再按窗口的权威范围过滤后才发给界面）。 */
export interface SessionSearchHit {
  sessionId: string;
  /** 索引里该会话的最新标题；会话列表还没读到标题时可作回退。 */
  title?: string;
  field: SessionSearchField;
  /** 纯文本摘录（不是 HTML），渲染时只按文本与合法高亮段显示。 */
  snippet: string;
  /** 升序、不重叠、`0 <= start < end <= snippet.length` 的 UTF-16 区间。 */
  highlights: SessionSearchHighlightSpan[];
}

export type SessionSearchProgressState = "indexing" | "settled" | "failed";
export type SessionSearchStatus = "loading" | "ready" | "unavailable" | "error";

/** 服务端 `session/searchStream` 的一帧（严格解码后的规范形状）。 */
export type SessionSearchServerFrame =
  | { type: "matches"; items: SessionSearchHit[] }
  | {
      type: "done";
      hasMore: boolean;
      available: boolean;
      complete: boolean;
      progress?: SessionSearchProgressState;
    };

/**
 * 宿主 → webview 的搜索回帧（专用帧，不进 `ChatState`：搜索状态是每个抽屉的临时状态，
 * 不该随会话切换被保存或跨窗口复用）。
 */
export interface SessionSearchResultFrame {
  type: "search/result";
  /** 界面铸造的搜索号：只认当前号，旧流 / 旧连接的迟到帧整帧丢弃。 */
  searchId: number;
  query: string;
  archived: SessionSearchArchived;
  status: SessionSearchStatus;
  /** 已按窗口当前权威范围与归档筛选、按服务端到达顺序去重后的命中。 */
  items: SessionSearchHit[];
  hasMore: boolean;
  complete: boolean;
  progress?: SessionSearchProgressState;
  /** 已有结果时正在续下一页（按钮应保持可见但不可点）。 */
  loadingMore: boolean;
}

/**
 * 输入框的受控清洗：去掉 NUL，截到 500 个 UTF-16 码元以内且不劈开代理对。
 * 与官方 `sanitizeSearchQuery` 同义；这是界面输入的收口，宿主另有严格拒绝。
 */
export function clampSessionSearchQuery(value: string): string {
  const withoutNul = value.replaceAll("\0", "");
  if (withoutNul.length <= SESSION_SEARCH_QUERY_MAX) return withoutNul;
  let end = SESSION_SEARCH_QUERY_MAX;
  const last = withoutNul.charCodeAt(end - 1);
  const next = withoutNul.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return withoutNul.slice(0, end);
}

/**
 * 宿主侧的严格查询规范化：必须是字符串、不含 NUL、trim 后非空且不超过 500 个 UTF-16 码元。
 * 不符合返回 `undefined`（拒绝，不悄悄改写用户的查询）。
 */
export function normalizeSessionSearchQuery(value: unknown): string | undefined {
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > SESSION_SEARCH_QUERY_MAX) return undefined;
  return trimmed;
}

export function isSessionSearchArchived(value: unknown): value is SessionSearchArchived {
  return value === "exclude" || value === "only";
}

function decodeHighlight(
  value: unknown,
  snippetLength: number,
  previousEnd: number,
): SessionSearchHighlightSpan | undefined {
  if (!isRecord(value)) return undefined;
  const { start, end } = value;
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined;
  if (start < previousEnd || start < 0 || start >= end || end > snippetLength) return undefined;
  return { start, end };
}

function decodeHit(value: unknown): SessionSearchHit | undefined {
  if (!isRecord(value)) return undefined;
  const { sessionId, title, field, snippet, highlights } = value;
  if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 256) return undefined;
  if (typeof snippet !== "string" || typeof field !== "string") return undefined;
  if (!(SESSION_SEARCH_FIELDS as readonly string[]).includes(field)) return undefined;
  if (title !== undefined && typeof title !== "string") return undefined;
  if (!Array.isArray(highlights)) return undefined;
  const spans: SessionSearchHighlightSpan[] = [];
  let previousEnd = 0;
  for (const raw of highlights) {
    const span = decodeHighlight(raw, snippet.length, previousEnd);
    if (!span) return undefined;
    spans.push(span);
    previousEnd = span.end;
  }
  return {
    sessionId,
    ...(title === undefined ? {} : { title }),
    field: field as SessionSearchField,
    snippet,
    highlights: spans,
  };
}

/**
 * 严格解码服务端流的一帧：`matches` / `done` 之外的、缺字段的、字段类型不对的、
 * 高亮越界 / 乱序 / 重叠的，一律返回 `undefined` 由调用方整帧丢弃。
 */
export function decodeSessionSearchFrame(value: unknown): SessionSearchServerFrame | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "matches") {
    if (!Array.isArray(value.items)) return undefined;
    const items: SessionSearchHit[] = [];
    for (const raw of value.items) {
      const item = decodeHit(raw);
      if (!item) return undefined;
      items.push(item);
    }
    return { type: "matches", items };
  }
  if (value.type === "done") {
    if (
      typeof value.hasMore !== "boolean" ||
      typeof value.available !== "boolean" ||
      typeof value.complete !== "boolean"
    ) {
      return undefined;
    }
    let progress: SessionSearchProgressState | undefined;
    if (value.progress !== undefined) {
      if (!isRecord(value.progress)) return undefined;
      const state = value.progress.state;
      if (state !== "indexing" && state !== "settled" && state !== "failed") return undefined;
      progress = state;
    }
    return {
      type: "done",
      hasMore: value.hasMore,
      available: value.available,
      complete: value.complete,
      ...(progress === undefined ? {} : { progress }),
    };
  }
  return undefined;
}

/** 网关「这一部署没有这条流端点」的肯定证据（旧版 DSH 没有 `session/searchStream`）。 */
const SEARCH_ENDPOINT_GONE_CODES = new Set([
  "gateway/invocation-unavailable",
  "gateway/method-unavailable",
  "gateway/definition-unavailable",
  "gateway/service-unavailable",
]);

/**
 * 只有明确缺少路由 / 方法才算永久降级为标题筛选；传输断线、超时、5xx 与业务拒绝都不是。
 * 流帧的错误只有 `{code,message}`（不是 `DshApiError`），所以不能直接用 `endpointRemoved`。
 */
export function sessionSearchEndpointGone(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const code = typeof error.code === "string" ? error.code : "";
  // 有结构化错误码时，业务错误中的 HTTP 状态描述不代表网关缺路由。
  if (code) return SEARCH_ENDPOINT_GONE_CODES.has(code) ||
    (code.startsWith("gateway/") && /not-found|unknown|unsupported|no-such/.test(code));
  const message = typeof error.message === "string" ? error.message : "";
  return /\bHTTP (404|405)\b/.test(message);
}
