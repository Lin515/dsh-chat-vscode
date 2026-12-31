/**
 * `session/searchStream` 的纯契约与 webview 搜索状态机回归（离线，无真实 DSH / 网络 / token）。
 *
 * 覆盖：
 * 1. 查询规范化：trim、拒绝 NUL、500 UTF-16 上限；输入清洗不劈开代理对；
 * 2. 严格解码：字段 / 闭集 / 高亮升序、不重叠、不越界；坏帧整帧丢弃；
 * 3. 端点缺失判据只认网关「方法不在」，网络错误不算；
 * 4. webview 控制器：150ms 去抖、同查询不重发、换词 / 换归档先取消旧号并换新号、
 *    旧 searchId / 旧查询帧丢弃、加载更多与重试只认当前号、断线重发、释放取消；
 * 5. 匹配合并去重与正文摘录的安全文本 / 高亮（含 tool-call JSON 转义与偏移映射）。
 */
import assert from "node:assert";
import {
  SESSION_SEARCH_DEBOUNCE_MS,
  SESSION_SEARCH_QUERY_MAX,
  clampSessionSearchQuery,
  decodeSessionSearchFrame,
  normalizeSessionSearchQuery,
  sessionSearchEndpointGone,
  type SessionSearchResultFrame,
} from "../src/shared/sessionSearch";
import type { HostToWebview, WebviewToHost } from "../src/shared/ipc";
import type { SessionSummaryView } from "../src/shared/chat";
import {
  createHistorySearchController,
  highlightedSnippetParts,
  historySearchFailure,
  mergeHistorySearchRows,
} from "../src/webview/historySearch";

// ---------- 查询规范化 / 清洗 ----------

assert.equal(normalizeSessionSearchQuery("  needle \n"), "needle");
assert.equal(normalizeSessionSearchQuery("   "), undefined);
assert.equal(normalizeSessionSearchQuery("a\0b"), undefined, "NUL 必须拒绝，不能悄悄留着");
assert.equal(normalizeSessionSearchQuery(42), undefined);
assert.equal(normalizeSessionSearchQuery("x".repeat(SESSION_SEARCH_QUERY_MAX)), "x".repeat(500));
assert.equal(normalizeSessionSearchQuery("x".repeat(SESSION_SEARCH_QUERY_MAX + 1)), undefined);

assert.equal(clampSessionSearchQuery("a\0b"), "ab");
const emoji = "😀";
const straddle = "a".repeat(SESSION_SEARCH_QUERY_MAX - 1) + emoji; // 501 个 UTF-16 码元
const clamped = clampSessionSearchQuery(straddle);
assert.equal(clamped.length, SESSION_SEARCH_QUERY_MAX - 1, "不能把代理对截成半个");
assert.equal(clamped, "a".repeat(SESSION_SEARCH_QUERY_MAX - 1));

// ---------- 严格解码 ----------

const validHit = {
  sessionId: "s1",
  title: "Title",
  field: "response",
  snippet: "hello needle world",
  highlights: [{ start: 6, end: 12 }],
};
assert.deepEqual(decodeSessionSearchFrame({ type: "matches", items: [validHit] }), {
  type: "matches",
  items: [validHit],
});
assert.deepEqual(
  decodeSessionSearchFrame({ type: "done", hasMore: true, available: true, complete: false, progress: { state: "indexing" } }),
  { type: "done", hasMore: true, available: true, complete: false, progress: "indexing" },
);
assert.equal(decodeSessionSearchFrame({ type: "done", hasMore: false, available: true, complete: true }).type, "done");

const badFrames: unknown[] = [
  null,
  [],
  { type: "unknown" },
  { type: "matches" },
  { type: "matches", items: "nope" },
  { type: "matches", items: [{ ...validHit, field: "system" }] },
  { type: "matches", items: [{ ...validHit, sessionId: "" }] },
  { type: "matches", items: [{ ...validHit, title: 7 }] },
  { type: "matches", items: [{ ...validHit, highlights: [{ start: 0, end: 99 }] }] },
  { type: "matches", items: [{ ...validHit, highlights: [{ start: 8, end: 4 }] }] },
  { type: "matches", items: [{ ...validHit, highlights: [{ start: 0, end: 10 }, { start: 5, end: 8 }] }] },
  { type: "matches", items: [{ ...validHit, highlights: [{ start: 0, end: 3 }, { start: 3, end: 5 }].map(() => ({ start: 1.5, end: 3 })) }] },
  { type: "matches", items: [{ ...validHit, highlights: undefined }] },
  { type: "done", hasMore: true, available: true },
  { type: "done", hasMore: 1, available: true, complete: true },
  { type: "done", hasMore: false, available: true, complete: true, progress: { state: "later" } },
];
for (const frame of badFrames) {
  assert.equal(decodeSessionSearchFrame(frame), undefined, `坏帧必须整帧拒绝：${JSON.stringify(frame)}`);
}
assert.deepEqual(
  decodeSessionSearchFrame({ type: "done", hasMore: false, available: true, complete: true, progress: undefined }),
  { type: "done", hasMore: false, available: true, complete: true },
);

assert.equal(sessionSearchEndpointGone({ code: "gateway/invocation-unavailable" }), true);
assert.equal(sessionSearchEndpointGone({ code: "gateway/method-unavailable" }), true);
assert.equal(sessionSearchEndpointGone({ code: "gateway/unsupported-route" }), true);
assert.equal(sessionSearchEndpointGone(new Error("POST 失败：HTTP 404")), true);
assert.equal(sessionSearchEndpointGone({ code: "session/not-found", message: "HTTP 404" }), false);
assert.equal(sessionSearchEndpointGone({ code: "gateway/internal", message: "HTTP 405" }), false);
assert.equal(sessionSearchEndpointGone({ code: "stream/socket-closed", message: "HTTP 503" }), false, "网络错误不能永久降级");
assert.equal(sessionSearchEndpointGone({ code: "gateway/internal", message: "index unreadable" }), false);
assert.equal(sessionSearchEndpointGone({ code: "gateway/cancelled" }), false);

// ---------- webview 搜索控制器：去抖 / 代际 / 取消 ----------

function manualClock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout(fn: () => void, ms: number) {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id: unknown) {
      timers.delete(id as number);
    },
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let picked: [number, { at: number; fn: () => void }] | undefined;
        for (const entry of timers) {
          if (entry[1].at > target) continue;
          if (!picked || entry[1].at < picked[1].at) picked = entry;
        }
        if (!picked) break;
        timers.delete(picked[0]);
        now = picked[1].at;
        picked[1].fn();
      }
      now = target;
    },
  };
}

const posted: WebviewToHost[] = [];
const clock = manualClock();
let pushToWebview: ((message: HostToWebview) => void) | undefined;
const controller = createHistorySearchController({
  post: (message) => posted.push(message),
  subscribe: (listener) => {
    pushToWebview = listener;
    return () => {
      if (pushToWebview === listener) pushToWebview = undefined;
    };
  },
  setTimeout: clock.setTimeout,
  clearTimeout: clock.clearTimeout,
});
const postSearch = () => posted.filter((m) => m.type === "searchSessions");
const postCancel = () => posted.filter((m) => m.type === "cancelSearch");
const push = (message: Record<string, unknown>) => pushToWebview?.(message as never);

controller.bind({ query: "  needle  ", archived: "exclude", connected: true });
assert.equal(postSearch().length, 0, "去抖期内不能发请求");
clock.advance(SESSION_SEARCH_DEBOUNCE_MS - 1);
assert.equal(postSearch().length, 0);
clock.advance(1);
assert.equal(postSearch().length, 1);
const first = postSearch()[0];
assert.deepEqual(first, { type: "searchSessions", searchId: 1, query: "needle", archived: "exclude" });
assert.equal(controller.getSnapshot().pending, true);

// 不同 searchId / 不同查询 / 不同归档的回帧一律丢弃。
push({ type: "search/result", searchId: 99, query: "needle", archived: "exclude", status: "ready", items: [], hasMore: false, complete: true, loadingMore: false });
assert.equal(controller.getSnapshot().view, undefined, "旧 searchId 帧必须丢弃");
push({ type: "search/result", searchId: 1, query: "other", archived: "exclude", status: "ready", items: [], hasMore: false, complete: true, loadingMore: false });
assert.equal(controller.getSnapshot().view, undefined, "查询不匹配的帧必须丢弃");

const hit = { sessionId: "s1", field: "prompt" as const, snippet: "needle in body", highlights: [{ start: 0, end: 6 }] };
push({ type: "search/result", searchId: 1, query: "needle", archived: "exclude", status: "ready", items: [hit], hasMore: true, complete: true, loadingMore: false });
assert.equal(controller.getSnapshot().pending, false);
assert.deepEqual(controller.getSnapshot().view?.items, [hit]);
assert.equal(controller.getSnapshot().view?.hasMore, true);

// 同查询（只多了空白）不重发也不取消。
controller.bind({ query: "needle ", archived: "exclude", connected: true });
assert.equal(postSearch().length, 1);
assert.equal(postCancel().length, 0);

// 加载更多：只认当前号且不重复点；宿主 loadingMore 回帧前先乐观置位。
controller.more();
controller.more();
assert.deepEqual(posted.filter((m) => m.type === "moreSearchSessions"), [
  { type: "moreSearchSessions", searchId: 1 },
]);
assert.equal(controller.getSnapshot().view?.loadingMore, true);

// 换归档：先取消旧号，再等新的去抖后铸新号发 only。
controller.bind({ query: "needle", archived: "only", connected: true });
assert.deepEqual(postCancel().at(-1), { type: "cancelSearch", searchId: 1 });
assert.equal(postSearch().length, 1, "新请求要等去抖");
clock.advance(SESSION_SEARCH_DEBOUNCE_MS);
assert.equal(postSearch().length, 2);
assert.deepEqual(postSearch().at(-1), { type: "searchSessions", searchId: 2, query: "needle", archived: "only" });
push({ type: "search/result", searchId: 1, query: "needle", archived: "exclude", status: "ready", items: [hit], hasMore: false, complete: true, loadingMore: false });
assert.equal(controller.getSnapshot().view, undefined, "旧代迟到帧不能落到新归档上");
const partial: SessionSearchResultFrame = {
  type: "search/result", searchId: 2, query: "needle", archived: "only", status: "ready",
  items: [hit], hasMore: false, complete: false, loadingMore: false,
};
push({ ...partial, progress: "indexing" });
assert.equal(controller.getSnapshot().view?.complete, false);
assert.equal(controller.getSnapshot().view?.progress, "indexing");
assert.equal(historySearchFailure(controller.getSnapshot().view), undefined, "正在索引时不提示");
assert.equal(historySearchFailure(partial), undefined, "没有进度不代表失败");
assert.equal(historySearchFailure({ ...partial, progress: "settled" }), undefined);
assert.equal(historySearchFailure({ ...partial, status: "unavailable" }), undefined);
assert.equal(historySearchFailure({ ...partial, status: "loading", progress: "failed" }), undefined);
assert.equal(historySearchFailure({ ...partial, complete: true, progress: "failed" }), undefined);
assert.equal(historySearchFailure({ ...partial, status: "error" }), "request");
push({ ...partial, progress: "failed" });
assert.equal(historySearchFailure(controller.getSnapshot().view), "index");
assert.deepEqual(controller.getSnapshot().view?.items, [hit], "索引失败仍保留已有命中");

// 重试：取消旧号并立刻以同查询铸新号（不等去抖）。
controller.retry();
assert.deepEqual(postCancel().at(-1), { type: "cancelSearch", searchId: 2 });
assert.equal(postSearch().length, 3);
assert.equal(postSearch().at(-1)?.searchId, 3);

// 断线：取消当前号、清视图且不重发；重连（connected true）后按当前查询重新发起新号。
controller.bind({ query: "needle", archived: "only", connected: false });
assert.deepEqual(postCancel().at(-1), { type: "cancelSearch", searchId: 3 });
assert.equal(controller.getSnapshot().view, undefined);
let count = postSearch().length;
clock.advance(SESSION_SEARCH_DEBOUNCE_MS * 2);
assert.equal(postSearch().length, count, "断线期间不发搜索");
controller.bind({ query: "needle", archived: "only", connected: true });
clock.advance(SESSION_SEARCH_DEBOUNCE_MS);
count = postSearch().length;
assert.ok(count === 4, "重连后重发当前查询");
assert.ok((postSearch().at(-1)?.searchId ?? 0) > 3, "重连后的搜索号必须更新");

// 释放：取消当前号并清空。
controller.bind(undefined);
assert.deepEqual(postCancel().at(-1), { type: "cancelSearch", searchId: 4 });
assert.equal(controller.getSnapshot().view, undefined);
assert.equal(postSearch().length, 4);
controller.dispose();

// ---------- 合并去重 / 摘录安全文本与高亮 ----------

const session = (id: string, title: string): SessionSummaryView =>
  ({ id, title, updatedAt: 1, running: false, blank: false } as SessionSummaryView);
const source = [session("a", "Needle title"), session("b", "Other"), session("c", "Third")];
const merged = mergeHistorySearchRows(source, [source[0] as SessionSummaryView], [
  { sessionId: "a", field: "response", snippet: "dup", highlights: [] },
  { sessionId: "b", field: "response", snippet: "body needle", highlights: [{ start: 5, end: 11 }] },
  { sessionId: "outside", field: "prompt", snippet: "not visible", highlights: [] },
]);
assert.deepEqual(merged.map((row) => row.session.id), ["a", "b"]);
assert.equal(merged[0]?.hit, undefined, "已在本地标题命中里的会话不重复带摘录");
assert.equal(merged[1]?.hit?.sessionId, "b");
assert.deepEqual(mergeHistorySearchRows(source, [], []), [], "无本地命中且无回帧时为空，等待由界面状态决定");

const parts = highlightedSnippetParts("hello needle <script>alert(1)</script>", [
  { start: 6, end: 12 },
], "response");
assert.deepEqual(parts, [
  { text: "hello ", mark: false },
  { text: "needle", mark: true },
  { text: " <script>alert(1)</script>", mark: false },
]);
assert.equal(parts.map((part) => part.text).join(""), "hello needle <script>alert(1)</script>");

// 越界 / 乱序高亮被跳过，不抛错也不切错文本。
const guarded = highlightedSnippetParts("abc", [
  { start: 0, end: 2 },
  { start: 1, end: 3 },
  { start: -1, end: 2 },
  { start: 2, end: 9 },
], "response");
assert.equal(guarded.map((part) => part.text).join(""), "abc");
assert.deepEqual(guarded.filter((part) => part.mark), [{ text: "ab", mark: true }]);

// tool-call 的 JSON 转义还原并按显示偏移高亮：原串 `a\\nb`（显示为 a b）命中 "b"。
const toolSnippet = "a\\nneedle";
const escaped = highlightedSnippetParts(toolSnippet, [{ start: 3, end: 9 }], "tool-call");
assert.equal(escaped.map((part) => part.text).join(""), "a needle");
assert.deepEqual(escaped.filter((part) => part.mark), [{ text: "needle", mark: true }]);

// 长前导裁剪：在最长的命中串前 16 个 UTF-16 单位处截，前补省略号。
const longText = "x".repeat(80) + "NEEDLE" + "tail";
const trimmed = highlightedSnippetParts(longText, [{ start: 80, end: 86 }], "response");
const shown = trimmed.map((part) => part.text).join("");
assert.ok(shown.startsWith("…"));
assert.ok(shown.includes("NEEDLE"));
assert.deepEqual(trimmed.filter((part) => part.mark), [{ text: "NEEDLE", mark: true }]);
assert.ok(shown.endsWith("NEEDLEtail"), "只裁前导，命中后的文本原样交给行钳制");

console.log("[sessionSearch] OK");
