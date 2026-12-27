/**
 * 宿主侧历史全文搜索（`HistorySearchManager`）行为级回归：离线假流，无真实 DSH / 网络 / token。
 *
 * 覆盖：
 * 1. 请求形状：`{request:{query,archived}}`，trim、拒绝 NUL / 超长 / 非法归档（不开流）；
 * 2. 权威范围 + 归档过滤后才发帧；原始命中与 `seen` 保留范围外项；
 * 3. 续页：`expanded:true` + `seen` 累积全部服务端命中 + `continuation:true`；
 * 4. 首窗全在范围外：自动续页直到有范围内命中；连续空页到上限停下时仍保留 `hasMore` 与可续页入口；
 * 5. 严格解码坏帧整帧丢弃；`available:false` / 端点缺失降级标题，网络错误不永久降级；
 * 6. 取消 / 换号 / 视图释放 / 断线 / 换客户端与迟到回调的代际隔离；
 * 7. 范围变化 refresh 后重滤并在范围内为空但服务端还有更多时继续；索引不完整状态透传。
 */
import assert from "node:assert";
import {
  SESSION_SEARCH_NO_PROGRESS_LIMIT,
  type SessionSearchArchived,
  type SessionSearchHit,
  type SessionSearchResultFrame,
} from "../src/shared/sessionSearch";
import { HistorySearchManager } from "../src/dsh/historySearch";

interface Callbacks {
  onItem(value: unknown): void;
  onEnd?(): void;
  onError?(error: { code: string; message: string }): void;
}

interface FakeStream {
  endpoint: string;
  args: unknown;
  callbacks: Callbacks;
  cancelled: boolean;
}

function fakeClient() {
  const opened: FakeStream[] = [];
  return {
    opened,
    openStream(endpoint: string, args: unknown, callbacks: Callbacks) {
      const stream: FakeStream = { endpoint, args, callbacks, cancelled: false };
      opened.push(stream);
      return {
        cancel() {
          stream.cancelled = true;
        },
      };
    },
  };
}

const HIT = (sessionId: string, overrides: Partial<SessionSearchHit> = {}): SessionSearchHit => ({
  sessionId,
  field: "response",
  snippet: `snippet ${sessionId}`,
  highlights: [],
  ...overrides,
});

const DONE = (hasMore: boolean, overrides: Record<string, unknown> = {}) => ({
  type: "done",
  hasMore,
  available: true,
  complete: true,
  ...overrides,
});

function harness() {
  const client = fakeClient();
  const scope: Record<string, Record<SessionSearchArchived, Set<string>>> = {};
  const frames: SessionSearchResultFrame[] = [];
  const logs: string[] = [];
  const manager = new HistorySearchManager({
    scopeIds: (_viewId, archived) => scope["v1"]?.[archived] ?? new Set<string>(),
    emit: (_viewId, frame) => {
      if (frame.type === "search/result") frames.push(frame);
    },
    log: (line) => logs.push(line),
    client: () => client,
  });
  const setScope = (archived: SessionSearchArchived, ids: string[]) => {
    scope["v1"] = scope["v1"] ?? { exclude: new Set(), only: new Set() };
    scope["v1"][archived] = new Set(ids);
  };
  setScope("exclude", ["a", "b"]);
  setScope("only", ["z"]);
  const last = () => frames.at(-1) as SessionSearchResultFrame;
  const opened = () => client.opened;
  return { manager, client, frames, logs, setScope, last, opened };
}

/** 喂一批命中并收尾一页。 */
function deliver(stream: FakeStream, items: unknown[], done: unknown = DONE(false)): void {
  if (items.length > 0) stream.callbacks.onItem({ type: "matches", items });
  stream.callbacks.onItem(done);
}

// ---------- 1. 请求形状 / 拒绝非法查询 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "  needle  ", archived: "exclude" });
  assert.equal(h.opened().length, 1);
  assert.equal(h.opened()[0]?.endpoint, "session/searchStream");
  assert.deepEqual(h.opened()[0]?.args, { request: { query: "needle", archived: "exclude" } });
  assert.equal(h.last().status, "loading");
  assert.equal(h.last().searchId, 1);
  for (const bad of ["a\0b", "x".repeat(501), "   ", 42]) {
    const before = h.opened().length;
    h.manager.start("v1", { searchId: 10, query: bad, archived: "exclude" });
    assert.equal(h.opened().length, before, `非法查询不能开流：${JSON.stringify(bad)}`);
  }
  const before = h.opened().length;
  h.manager.start("v1", { searchId: 11, query: "ok", archived: "include" });
  assert.equal(h.opened().length, before, "归档只接受 exclude / only");
  h.manager.start("v1", { searchId: 0, query: "ok", archived: "exclude" });
  assert.equal(h.opened().length, before, "searchId 必须是正整数");
  h.manager.cancelAll();
}

// ---------- 2 / 3. 范围过滤 + seen 累积 + 续页 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "needle", archived: "exclude" });
  const first = h.opened()[0]!;
  // 范围外命中先到：不发给界面，但要进 seen；界面此刻只看到 loading、没有终态。
  first.callbacks.onItem({ type: "matches", items: [HIT("outside", { snippet: "out" })] });
  assert.deepEqual(h.last().items, []);
  assert.equal(h.last().status, "loading");
  first.callbacks.onItem(DONE(true));
  // 首窗全在范围外 → 自动续页（不误报无结果），带 expanded + seen + continuation。
  assert.equal(h.opened().length, 2);
  assert.deepEqual(h.opened()[1]?.args, {
    request: {
      query: "needle",
      archived: "exclude",
      expanded: true,
      seen: ["outside"],
      continuation: true,
    },
  });
  assert.equal(h.last().status, "loading");
  assert.equal(h.last().hasMore, true);
  // 范围外 + 范围内混合的批次：只回范围内项，但 seen 里两项都记。
  deliver(h.opened()[1]!, [HIT("outside"), HIT("a", { snippet: "has needle" })], DONE(true));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a"]);
  assert.equal(h.last().status, "ready");
  assert.equal(h.last().hasMore, true);
  assert.equal(h.opened().length, 2, "已有范围内命中后不自动续页，等用户点加载更多");
  h.manager.more("v1", 1);
  assert.equal(h.opened().length, 3);
  assert.deepEqual(h.opened()[2]?.args, {
    request: {
      query: "needle",
      archived: "exclude",
      expanded: true,
      seen: ["outside", "a"],
      continuation: true,
    },
  });
  // 续页期间旧结果仍在，loadingMore=true；重复 more 不再开流。
  assert.equal(h.last().loadingMore, true);
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a"]);
  h.manager.more("v1", 1);
  assert.equal(h.opened().length, 3);
  deliver(h.opened()[2]!, [HIT("b"), HIT("a")], DONE(false));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a", "b"]);
  assert.equal(h.last().hasMore, false);
  assert.equal(h.last().status, "ready");
  h.manager.more("v1", 1);
  assert.equal(h.opened().length, 3, "服务端说没有更多后 more 是空操作");
  h.manager.cancelAll();
}

// ---------- 2b. 归档 only 只回归档列表 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 3, query: "needle", archived: "only" });
  deliver(h.opened()[0]!, [HIT("a"), HIT("z")], DONE(false));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["z"]);
  h.manager.cancelAll();
}

// ---------- 4. 连续无进展上限：到上限停下时 hasMore 仍在，不会说成无结果 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "needle", archived: "exclude" });
  for (let page = 1; page <= SESSION_SEARCH_NO_PROGRESS_LIMIT; page += 1) {
    assert.equal(h.opened().length, page, `第 ${page} 页应当已自动打开`);
    deliver(h.opened()[page - 1]!, [HIT(`outside-${page}`)], DONE(true));
  }
  assert.equal(h.opened().length, SESSION_SEARCH_NO_PROGRESS_LIMIT, "连续空页到上限后停止自动续页");
  assert.equal(h.last().status, "ready");
  assert.equal(h.last().hasMore, true, "仍有更多：界面应显示加载更多而不是无结果");
  assert.deepEqual(h.last().items, []);
  // 用户手动加载更多：重新给预算，继续用累积的 seen。
  h.manager.more("v1", 1);
  assert.equal(h.opened().length, SESSION_SEARCH_NO_PROGRESS_LIMIT + 1);
  const args = h.opened().at(-1)?.args as { request: { seen: string[]; expanded: boolean; continuation: boolean } };
  assert.equal(args.request.expanded, true);
  assert.equal(args.request.continuation, true);
  assert.equal(args.request.seen.length, SESSION_SEARCH_NO_PROGRESS_LIMIT);
  deliver(h.opened().at(-1)!, [HIT("a")], DONE(false));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a"]);
  h.manager.cancelAll();
}

// ---------- 5. 严格解码 / available:false / 端点缺失 / 网络错误 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "needle", archived: "exclude" });
  const stream = h.opened()[0]!;
  const before = h.frames.length;
  // 坏帧（高亮重叠）整帧丢弃，不落地、不抛异常。
  stream.callbacks.onItem({
    type: "matches",
    items: [{ sessionId: "a", field: "response", snippet: "abcd", highlights: [{ start: 0, end: 3 }, { start: 2, end: 4 }] }],
  });
  assert.equal(h.frames.length, before, "坏帧不能产生新回帧");
  // 未收到 done 就 end：按错误处理且保留已到的合法结果。
  stream.callbacks.onItem({ type: "matches", items: [HIT("a")] });
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a"]);
  stream.callbacks.onEnd?.();
  assert.equal(h.last().status, "error");
  assert.equal(h.last().hasMore, false);
  // 网络 / 流提前结束不是永久降级：下一次搜索照常开新流。
  h.manager.start("v1", { searchId: 2, query: "needle", archived: "exclude" });
  assert.equal(h.opened().length, 2);
  const second = h.opened()[1]!;
  deliver(second, [], DONE(false, { available: false }));
  assert.equal(h.last().status, "unavailable");
  assert.deepEqual(h.last().items, [], "available:false 不发送命中，界面只剩标题筛选");
  assert.equal(h.last().hasMore, false);
  // available:false 也不置永久标志（不是 endpointGone）：下一次查询仍会再问一次。
  h.manager.start("v1", { searchId: 3, query: "needle", archived: "exclude" });
  assert.equal(h.opened().length, 3);
  const third = h.opened()[2]!;
  third.callbacks.onError?.({ code: "gateway/invocation-unavailable", message: "no active Remote method exports this endpoint" });
  assert.equal(h.last().status, "unavailable");
  assert.equal(h.last().complete, true);
  // 端点缺失已确认：同连接的新查询直接降级，不再开流。
  h.manager.start("v1", { searchId: 4, query: "needle", archived: "exclude" });
  assert.equal(h.opened().length, 3);
  assert.equal(h.last().status, "unavailable");
  assert.equal(h.last().searchId, 4);
  // 换客户端后重新尝试。
  h.manager.clientChanged();
  h.manager.start("v1", { searchId: 5, query: "needle", archived: "exclude" });
  assert.equal(h.opened().length, 4);
  h.opened()[3]!.callbacks.onError?.({ code: "session/not-found", message: "HTTP 404: needle" });
  assert.equal(h.last().status, "error", "业务错误文案不能禁用搜索端点");
  assert.ok(h.logs.every(line => !line.includes("needle")), "错误日志不记录查询原文");
  h.manager.cancelAll();
}

// ---------- 6. 取消 / 换号 / 释放 / 断线 / 迟到回调隔离 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "needle", archived: "exclude" });
  const old = h.opened()[0]!;
  h.manager.start("v1", { searchId: 2, query: "needle", archived: "exclude" });
  assert.equal(old.cancelled, true, "新号要取消旧流");
  const current = h.opened()[1]!;
  const framesAfterNew = h.frames.length;
  old.callbacks.onItem({ type: "matches", items: [HIT("a")] });
  old.callbacks.onItem(DONE(false));
  assert.equal(h.frames.length, framesAfterNew, "旧流迟到帧不能改写新搜索");
  assert.equal(h.last().searchId, 2);
  h.manager.cancel("v1", 1);
  assert.equal(current.cancelled, false, "旧号的 cancel 不能取消新搜索");
  h.manager.cancel("v1", 2);
  assert.equal(current.cancelled, true);
  current.callbacks.onItem({ type: "matches", items: [HIT("a")] });
  current.callbacks.onItem(DONE(false));
  assert.equal(h.frames.length, framesAfterNew, "已取消搜索的迟到帧不能落地");

  // 断线 cancelAll 取消在途；视图释放也取消。
  h.manager.start("v1", { searchId: 3, query: "needle", archived: "exclude" });
  const third = h.opened().at(-1)!;
  h.manager.cancelAll();
  assert.equal(third.cancelled, true);
  h.manager.start("v1", { searchId: 4, query: "needle", archived: "exclude" });
  const fourth = h.opened().at(-1)!;
  h.manager.release("v1");
  assert.equal(fourth.cancelled, true);
  fourth.callbacks.onError?.({ code: "gateway/internal", message: "late" });
  assert.equal(h.last().searchId, 4);
  assert.notEqual(h.last().status, "error", "释放后的迟到错误不能落地");
}

// ---------- 7. 权威范围 refresh：重滤 + 范围内变空时继续；索引不完整透传 ----------
{
  const h = harness();
  h.manager.start("v1", { searchId: 1, query: "needle", archived: "exclude" });
  deliver(h.opened()[0]!, [HIT("a"), HIT("b", { snippet: "needle b" })], DONE(true));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a", "b"]);
  const count = h.frames.length;
  h.manager.refreshAll();
  assert.equal(h.frames.length, count, "可见范围未变时不重复下发全部命中");
  // 范围变成只有 c（当前已到命中都不在范围内）→ 重滤为空并自动续页。
  h.setScope("exclude", ["c"]);
  h.manager.refresh("v1");
  assert.deepEqual(h.last().items, []);
  assert.equal(h.opened().length, 2, "范围变化后当前可见为空且 hasMore → 继续翻页");
  deliver(h.opened()[1]!, [HIT("c")], DONE(false));
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["c"]);
  // 范围变成 a/b 后历史命中重新可见（无需重新请求），并透传 complete / progress。
  h.setScope("exclude", ["a", "b", "c"]);
  h.manager.refresh("v1");
  assert.deepEqual(h.last().items.map((item) => item.sessionId), ["a", "b", "c"]);
  h.manager.start("v1", { searchId: 2, query: "needle", archived: "exclude" });
  deliver(h.opened().at(-1)!, [HIT("a")], DONE(false, { complete: false, progress: { state: "indexing" } }));
  assert.equal(h.last().complete, false);
  assert.equal(h.last().progress, "indexing");
  h.manager.cancelAll();
  h.manager.start("v1", { searchId: 3, query: "needle", archived: "exclude" });
  deliver(h.opened().at(-1)!, [], DONE(false, { complete: false, progress: { state: "failed" } }));
  assert.equal(h.last().complete, false);
  assert.equal(h.last().progress, "failed");
}

console.log("[historySearch] OK");
