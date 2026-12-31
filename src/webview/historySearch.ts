/**
 * 历史抽屉的全文搜索：webview 侧状态机、结果合并与摘录渲染。
 *
 * 界面只在这里持有一条搜索：`bind({query, archived, connected})` 是唯一的输入口。
 * 150ms 去抖后铸新 `searchId` 发 `searchSessions`；换词 / 换归档 / 断线 / 卸载先发
 * `cancelSearch` 再换号，宿主回来的 `search/result` 只认当前号与当前查询——迟到的旧流 /
 * 旧连接帧一律丢弃。结果列表仍只是「当前权威列表 + 宿主回帧」的派生视图（见
 * `mergeHistorySearchRows`），不把临时搜索状态写进 `ChatState`。
 */
import { useEffect, useSyncExternalStore } from "react";
import type { SessionSummaryView } from "../shared/chat";
import type { HostToWebview, WebviewToHost } from "../shared/ipc";
import { post as postToHost, subscribe as subscribeHost } from "./bridge";
import {
  SESSION_SEARCH_DEBOUNCE_MS,
  normalizeSessionSearchQuery,
  type SessionSearchArchived,
  type SessionSearchField,
  type SessionSearchHighlightSpan,
  type SessionSearchHit,
  type SessionSearchResultFrame,
} from "../shared/sessionSearch";

export interface HistorySearchSnapshot {
  /** 已绑定的查询（规范化后）；空串 = 当前没有搜索。 */
  readonly query: string;
  readonly archived: SessionSearchArchived;
  /** 已绑定但还没收到宿主第一帧（去抖计时中或等待回帧）。 */
  readonly pending: boolean;
  readonly view?: Readonly<SessionSearchResultFrame>;
}

const EMPTY_SNAPSHOT: HistorySearchSnapshot = { query: "", archived: "exclude", pending: false };

/** 只有明确失败才提示重试；结果不完整本身不是错误。 */
export function historySearchFailure(view: HistorySearchSnapshot["view"]): "request" | "index" | undefined {
  if (view?.status === "error") return "request";
  if (view?.status === "ready" && !view.complete && view.progress === "failed") return "index";
  return undefined;
}

/** 可注入的端口：生产用 `bridge`，测试用假实现 + 手动时钟。 */
export interface HistorySearchPorts {
  post(message: WebviewToHost): void;
  subscribe(listener: (message: HostToWebview) => void): () => void;
  setTimeout?(callback: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
}

export interface HistorySearchController {
  getSnapshot(): HistorySearchSnapshot;
  subscribe(listener: () => void): () => void;
  /** 绑定当前输入；`undefined` = 抽屉关闭 / 卸载（取消在途搜索与计时器）。 */
  bind(input: { query: string; archived: SessionSearchArchived; connected: boolean } | undefined): void;
  /** 用户点「加载更多」：已有结果时续下一页。 */
  more(): void;
  /** 搜索请求或索引失败时用户主动重试：同查询立刻铸新号重新搜。 */
  retry(): void;
  dispose(): void;
}

let nextHistorySearchId = 0;

class Controller implements HistorySearchController {
  private snapshot: HistorySearchSnapshot = EMPTY_SNAPSHOT;
  private readonly listeners = new Set<() => void>();
  private readonly off: () => void;
  private timer: unknown;
  private hasTimer = false;
  private issued: number | undefined;
  private boundKey: string | undefined;
  private connected = false;
  private query = "";
  private archived: SessionSearchArchived = "exclude";
  private disposed = false;

  constructor(private readonly ports: HistorySearchPorts) {
    this.off = ports.subscribe((message) => this.onMessage(message));
  }

  readonly getSnapshot = (): HistorySearchSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly bind = (
    input: { query: string; archived: SessionSearchArchived; connected: boolean } | undefined,
  ): void => {
    if (this.disposed) return;
    const connected = input?.connected === true;
    const query = connected && input ? normalizeSessionSearchQuery(input.query) : undefined;
    const archived: SessionSearchArchived = input?.archived === "only" ? "only" : "exclude";
    const key = query === undefined ? undefined : `${archived}\u0000${query}`;
    if (key !== undefined && key === this.boundKey) return;
    // 换词 / 换归档 / 断线 / 释放：旧号立刻作废，旧视图结果不跨请求保留。
    this.clearTimer();
    this.cancelIssued();
    this.boundKey = key;
    this.connected = connected;
    this.query = query ?? "";
    this.archived = archived;
    if (key === undefined) {
      this.setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    this.setSnapshot({ query: this.query, archived, pending: true });
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.hasTimer = false;
      this.issue();
    }, SESSION_SEARCH_DEBOUNCE_MS);
    this.hasTimer = true;
  };

  readonly more = (): void => {
    if (this.disposed) return;
    const view = this.snapshot.view;
    if (!view || view.searchId !== this.issued) return;
    if (view.status !== "ready" || !view.hasMore || view.loadingMore) return;
    this.setSnapshot({ ...this.snapshot, view: { ...view, loadingMore: true } });
    this.ports.post({ type: "moreSearchSessions", searchId: view.searchId });
  };

  readonly retry = (): void => {
    if (this.disposed || !this.connected || this.boundKey === undefined) return;
    this.clearTimer();
    this.cancelIssued();
    this.setSnapshot({ query: this.query, archived: this.archived, pending: true });
    this.issue();
  };

  readonly dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTimer();
    this.cancelIssued();
    this.boundKey = undefined;
    this.off();
    this.listeners.clear();
  };

  private issue(): void {
    if (this.disposed || !this.connected || this.boundKey === undefined) return;
    const searchId = ++nextHistorySearchId;
    this.issued = searchId;
    this.ports.post({
      type: "searchSessions",
      searchId,
      query: this.query,
      archived: this.archived,
    });
  }

  private cancelIssued(): void {
    if (this.issued === undefined) return;
    this.ports.post({ type: "cancelSearch", searchId: this.issued });
    this.issued = undefined;
  }

  private onMessage(message: HostToWebview): void {
    if (this.disposed || message.type !== "search/result") return;
    // 代际隔离：只认当前号、当前查询与当前归档的那一帧，旧流 / 旧连接迟到帧整帧丢弃。
    if (this.issued === undefined || message.searchId !== this.issued) return;
    if (message.query !== this.query || message.archived !== this.archived) return;
    if (
      !Array.isArray(message.items) ||
      typeof message.hasMore !== "boolean" ||
      typeof message.complete !== "boolean" ||
      typeof message.loadingMore !== "boolean"
    ) {
      return;
    }
    if (
      message.status !== "loading" &&
      message.status !== "ready" &&
      message.status !== "unavailable" &&
      message.status !== "error"
    ) {
      return;
    }
    this.setSnapshot({ query: this.query, archived: this.archived, pending: false, view: message });
  }

  private setTimer(callback: () => void, ms: number): unknown {
    return this.ports.setTimeout
      ? this.ports.setTimeout(callback, ms)
      : globalThis.setTimeout(callback, ms);
  }

  private clearTimer(): void {
    if (!this.hasTimer) return;
    this.hasTimer = false;
    const timer = this.timer;
    this.timer = undefined;
    if (this.ports.clearTimeout) this.ports.clearTimeout(timer);
    else globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>);
  }

  private setSnapshot(next: HistorySearchSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

}

/** 造一个独立的搜索控制器（测试注入假端口；生产用模块底部的 singleton）。 */
export function createHistorySearchController(ports: HistorySearchPorts): HistorySearchController {
  return new Controller(ports);
}

// 生产端口：bridge 的浏览器监听模块加载即挂上；测试只注入假端口即可。
const shared = createHistorySearchController({ post: postToHost, subscribe: subscribeHost });

export function useHistorySearch(input: {
  query: string;
  archived: SessionSearchArchived;
  connected: boolean;
}): { snapshot: HistorySearchSnapshot; more(): void; retry(): void } {
  const { query, archived, connected } = input;
  useEffect(() => {
    shared.bind({ query, archived, connected });
    return () => {
      shared.bind(undefined);
    };
  }, [query, archived, connected]);
  const snapshot = useSyncExternalStore(shared.subscribe, shared.getSnapshot, shared.getSnapshot);
  return { snapshot, more: shared.more, retry: shared.retry };
}

/* -------------------------------------------------------------------------- */
/* 合并与摘录（纯函数）                                                        */
/* -------------------------------------------------------------------------- */

export interface HistorySearchRow {
  session: SessionSummaryView;
  /** 正文命中（标题命中的本地行不带；`field === "title"` 的回帧也不显示摘录）。 */
  hit?: SessionSearchHit;
}

/**
 * 合并本地即时标题匹配与宿主的正文命中：
 * 1. 本地标题命中按原列表顺序在前，保证输入即搜、不等网络；
 * 2. 宿主命中按服务端排序接在后面，只保留当前列表里存在的会话（界面侧兜底权威范围），
 *    以 sessionId 去重；已在本地标题行出现的会话不重复显示、也不再带摘录。
 */
export function mergeHistorySearchRows(
  source: readonly SessionSummaryView[],
  localMatches: readonly SessionSummaryView[],
  hits: readonly SessionSearchHit[],
): HistorySearchRow[] {
  const byId = new Map(source.map((session) => [session.id, session]));
  const seen = new Set<string>();
  const rows: HistorySearchRow[] = [];
  for (const session of localMatches) {
    if (seen.has(session.id) || !byId.has(session.id)) continue;
    seen.add(session.id);
    rows.push({ session });
  }
  for (const hit of hits) {
    if (seen.has(hit.sessionId)) continue;
    const session = byId.get(hit.sessionId);
    if (!session) continue;
    seen.add(hit.sessionId);
    rows.push({ session, hit });
  }
  return rows;
}

/** 摘录渲染的最小片段：`mark` = 该段要高亮（React 文本节点，不拼 HTML）。 */
export interface SnippetPart {
  text: string;
  mark: boolean;
}

/** 把一段 JSON 转义序列还原成它显示的那个字符；认不出的（含单独 `\`）显示为空格。 */
const JSON_ESCAPES: Readonly<Record<string, string>> = { '"': '"', "\\": "\\", "/": "/" };

function displayedUnit(source: string): string {
  if (source.startsWith("\\u")) return String.fromCharCode(Number.parseInt(source.slice(2), 16));
  const escaped = source.length === 2 && source.startsWith("\\") ? JSON_ESCAPES[source[1] as string] : undefined;
  return escaped ?? " ";
}

interface ReadableText {
  readonly text: string;
  /** 原串偏移 → 显示串偏移（落在转义 / 空白串里时取它的起点）。 */
  readonly from: readonly number[];
  /** 原串偏移 → 显示串偏移（落在转义 / 空白串里时取它的终点）。 */
  readonly to: readonly number[];
}

/**
 * 摘录显示成读者看到的样子：连续空白折成一个空格；`tool-call` 文本里索引存的是 JSON
 * 参数，再把 `\n` `\t` `\uXXXX` 之类还原。整段一次转换，并保留偏移映射让高亮跟着走。
 * （与官方 `SearchResultItem` 的 `readable` 同口径。）
 */
function readable(text: string, field: SessionSearchField): ReadableText {
  const units =
    field === "tool-call"
      ? /(?:\s|\\[nrt])+|\\(?:u[0-9a-fA-F]{4}|["\\/])/gu
      : /\s+/gu;
  let shown = "";
  const from: number[] = [];
  const to: number[] = [];
  let cursor = 0;
  const copy = (until: number): void => {
    for (; cursor < until; cursor += 1) {
      from.push(shown.length);
      to.push(shown.length);
      shown += text[cursor] as string;
    }
  };
  for (const unit of text.matchAll(units)) {
    copy(unit.index);
    const source = unit[0];
    const start = shown.length;
    shown += displayedUnit(source);
    from.push(start);
    to.push(start);
    for (let index = 1; index < source.length; index += 1) {
      from.push(start);
      to.push(shown.length);
    }
    cursor = unit.index + source.length;
  }
  copy(text.length);
  from.push(shown.length);
  to.push(shown.length);
  return { text: shown, from, to };
}

const SNIPPET_LEAD_CHARS = 16;
const NON_WORD = /^[^\p{L}\p{N}\p{M}_]*$/u;
const PHRASE_GAP = 3;

/** 最长的一段「相邻或只隔几个非词字符」的连续命中起点：摘录从那里附近开始，不先展示冷门旧命中。 */
function leadingMatch(text: string, ranges: readonly { start: number; end: number }[]): number {
  let best = { start: ranges[0]?.start ?? 0, length: 0 };
  let run = best;
  let previousEnd = -Infinity;
  for (const { start, end } of ranges) {
    const joins = start - previousEnd <= PHRASE_GAP && NON_WORD.test(text.slice(previousEnd, start));
    run = joins ? { start: run.start, length: run.length + end - start } : { start, length: end - start };
    if (run.length > best.length) best = run;
    previousEnd = end;
  }
  return best.start;
}

/**
 * 把正文摘录转成安全文本片段（纯文本 + 命中的 `<mark>` 片段）：
 * - 只接受落在原摘录内的升序且不重叠的高亮（其余跳过）；
 * - 过长前导裁到最长命中串前 16 个 UTF-16 单位、不劈开代理对，前面补省略号；
 * - 返回普通对象数组，组件只渲染文本节点，不用 `dangerouslySetInnerHTML`。
 */
export function highlightedSnippetParts(
  snippet: string,
  highlights: readonly SessionSearchHighlightSpan[],
  field: SessionSearchField,
): SnippetPart[] {
  const shown = readable(snippet, field);
  const ranges: { start: number; end: number }[] = [];
  let previousEnd = 0;
  for (const { start, end } of highlights) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
    if (start < previousEnd || start < 0 || end <= start || end > snippet.length) continue;
    ranges.push({ start: shown.from[start] as number, end: shown.to[end] as number });
    previousEnd = end;
  }
  const first = leadingMatch(shown.text, ranges);
  let cursor = first > SNIPPET_LEAD_CHARS ? first - SNIPPET_LEAD_CHARS : 0;
  const unit = shown.text.charCodeAt(cursor);
  if (cursor > 0 && unit >= 0xdc00 && unit <= 0xdfff) cursor -= 1;
  const parts: SnippetPart[] = cursor === 0 ? [] : [{ text: "…", mark: false }];
  for (const { start, end } of ranges) {
    if (start < cursor || end <= start) continue;
    if (start > cursor) parts.push({ text: shown.text.slice(cursor, start), mark: false });
    parts.push({ text: shown.text.slice(start, end), mark: true });
    cursor = end;
  }
  if (cursor < shown.text.length) parts.push({ text: shown.text.slice(cursor), mark: false });
  return parts;
}
