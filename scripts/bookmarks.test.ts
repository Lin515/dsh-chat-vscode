/**
 * 按对话收藏回答的回归：存储口径（`dsh/bookmarkStore.ts`）、宿主写入与回帧（真
 * `ChatController`，offline stub）、界面列表与跳转（`scripts/bookmarksBrowser.tsx`，jsdom）。
 *
 * 不连接 DSH、不发真实消息。
 */
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageView } from "../src/shared/chat";
import { readingTarget } from "../src/shared/readingTarget";
import type { SessionHistoryRecord } from "../src/dsh/protocol";
import {
  BOOKMARK_KEY_PREFIX,
  bookmarkedSessionIds,
  bookmarkOf,
  bookmarkPreview,
  forgetBookmarks,
  loadBookmarks,
  writeBookmark,
} from "../src/dsh/bookmarkStore";

// 删除会话那条路会扫 `~/.dsh/sessions`：把家目录换成空目录，测试不碰真实会话
const home = mkdtempSync(join(tmpdir(), "dsh-bookmarks-"));
process.env.USERPROFILE = home;
process.env.HOME = home;

const memento = () => {
  const map = new Map<string, unknown>();
  return {
    map,
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback) as never,
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, JSON.parse(JSON.stringify(value)));
    },
    keys: () => [...map.keys()],
  };
};

const reply = (id: string, text: string, patch: Partial<MessageView> = {}): MessageView => ({
  id,
  role: "assistant",
  ts: 100,
  segments: [{ id: `${id}-t`, kind: "text", text, readingMessageId: "reply:after" }],
  ...patch,
});

try {
  // 首帧从插话后的回答开始。补齐同一轮后，原来的 a:1 会变成 a:1:2。
  const { SessionAdapter } = await import("../src/dsh/adapter");
  const records: SessionHistoryRecord[] = [];
  const add = (type: string, data: unknown) => {
    const seq = records.length;
    records.push({ type: "event", event: { type, seq, time: 100 + seq, data } });
  };
  const answer = (step: number, id: string, text: string) => add("assistant/message", {
    turn: 1, step, message: { id, role: "assistant", content: [{ type: "text", text }] },
  });
  add("turn/start", { turn: 1 });
  answer(0, "before", "插话前");
  add("agent/inbox/spliced", { target: "next-step", start: 0, inserted: [{ id: "more" }] });
  add("agent/inbox/spliced", { target: "next-step", start: 0, removedCount: 1, inserted: [] });
  add("user/message", { id: "more", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "补充" }] });
  const cut = records.length;
  answer(1, "reply:after", "插话后");
  add("turn/end", { turn: 1, reason: { kind: "done" } });
  const replay = new SessionAdapter(() => {});
  const cursor = records.length - 1;
  replay.applyFrame({
    type: "snapshot", header: { version: 4, id: "session-a", createdAt: 100 }, cursor, hasMore: true,
    records: records.slice(cut), projections: { asOfSeq: cursor, values: {} },
  });
  const partial = replay.snapshotMessages();
  replay.prependRecords(records.slice(0, cut), false);
  const full = replay.snapshotMessages();
  const identities = (messages: MessageView[]) => messages
    .filter((item) => item.role === "assistant").map((item) => [item.id, readingTarget(item)]);
  assert.deepStrictEqual(identities(partial), [["a:1", "reply:after"]]);
  assert.deepStrictEqual(identities(full), [["a:1", "before"], ["a:1:2", "reply:after"]]);

  // ---------- 1. 存储 ----------
  {
    assert.strictEqual(bookmarkPreview("## 结论\n\n- **要点** 用 `npm test`，见 [说明](docs/a.md)\n"), "结论 要点 用 npm test，见 说明");
    const long = bookmarkPreview("字".repeat(500));
    assert.ok(long.length <= 160 && long.endsWith("…"), "预览有上限");

    assert.strictEqual(bookmarkOf(reply("a:1", "答", { streaming: true }), "标题", 1), undefined, "生成中不收");
    assert.strictEqual(bookmarkOf(reply("a:1", "  "), "标题", 1), undefined, "没有正文不收");
    assert.strictEqual(bookmarkOf({ id: "u:3", role: "user", ts: 1, text: "问", segments: [] }, "标题", 1), undefined);
    assert.deepStrictEqual(bookmarkOf(reply("a:1", "答", { endedAt: 200 }), "标题", 300), {
      turn: 1, preview: "答", ts: 200, addedAt: 300, title: "标题",
    });

    const frozen = reply("a:1", "前文");
    frozen.segments.push({ id: "tail", kind: "text", text: "定格正文" });
    assert.strictEqual(bookmarkOf(frozen, "标题", 1), undefined, "尾部正文未持久化，不回退到前文");
    const storage = memento();
    const entry = (preview: string, turn = 1, ts = 1) => ({ preview, turn, ts, addedAt: 1 });
    await writeBookmark(storage, "s1", "ten", entry("十", 10));
    await writeBookmark(storage, "s1", "two:a:2", entry("乙", 2, 3));
    await writeBookmark(storage, "s1", "two", entry("甲", 2, 2));
    await writeBookmark(storage, "s10", "two", entry("别的会话"));
    await writeBookmark(storage, "s1:two", "a:2", entry("会话名含冒号"));
    assert.deepStrictEqual(
      loadBookmarks(storage, "s1").map((item) => item.messageId),
      ["two", "two:a:2", "ten"],
      "按轮次和回答时间排序，原始 id 含冒号也不混入其他会话",
    );
    assert.deepStrictEqual([...bookmarkedSessionIds(storage)].sort(), ["s1", "s10", "s1:two"]);
    await writeBookmark(storage, "s1", "two", undefined);
    assert.strictEqual(loadBookmarks(storage, "s1").length, 2, "取消 = 删键");
    await forgetBookmarks(storage, "s1");
    assert.deepStrictEqual(loadBookmarks(storage, "s1"), []);
    assert.deepStrictEqual([...bookmarkedSessionIds(storage)].sort(), ["s10", "s1:two"], "只清被删会话自己的键");

    const corrupt = memento();
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}%:reply`, entry("损坏的转义"));
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}%73:reply`, entry("非规范会话键"));
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:a:1`, { preview: "旧行号", ts: 1, addedAt: 1 });
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:empty`, null);
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:preview`, { ...entry("x"), preview: 1 });
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:time`, entry("x", 1, Infinity));
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:turn`, entry("x", -1));
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s: `, entry("坏键"));
    assert.deepStrictEqual(loadBookmarks(corrupt, "s"), []);
    assert.strictEqual(bookmarkedSessionIds(corrupt).size, 0, "仅有坏记录时历史列表不显示书签");
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:reply:3`, entry("有效"));
    assert.strictEqual(loadBookmarks(corrupt, "s").length, 1);
    assert.strictEqual(bookmarkedSessionIds(corrupt).has("s"), true, "坏记录不遮蔽有效收藏");
  }
  console.log("bookmarks: 存储口径、预览、排序与清理 ✓");

  // ---------- 2. 宿主：写入、回帧、快照、删除会话 ----------
  {
    const { ChatController } = await import("../src/dsh/controller");
    const global = memento();
    const controller = new ChatController(
      {
        externalUrl: undefined,
        commandConfigured: true,
        onHeartbeat() {},
        snapshot: () => ({ status: { info: undefined }, supervisorAlive: false }),
      } as never,
      () => undefined,
      global as never,
      memento() as never,
      { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
    );
    const frames: { target: string; frame: Record<string, unknown> }[] = [];
    const c = controller as unknown as {
      client: unknown;
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
      ensureScope(sessionId: string): { adapter: { snapshotMessages(): MessageView[] } } | undefined;
      viewSessions: Map<string, string>;
      sessions: { id: string; title: string; updatedAt: number; running: boolean }[];
      snapshotFor(viewId: string): { bookmarks?: unknown[] };
      deleteSession(sessionId: string): Promise<void>;
      /** 旧版本机删除路径：显式确认旧代际，且只在本窗口内部连接上开放。 */
      sessionDeleteCapability: string;
      target: { kind: string };
      /** 离线台不扫真实 `~/.dsh/sessions`：目录查找钉成不存在，只验证列表与收藏清理。 */
      findSessionDir(sessionId: string): string | undefined;
      handle(message: Record<string, unknown>, viewId: string): Promise<void>;
    };
    c.sessionDeleteCapability = "legacy";
    c.target = { kind: "internal" };
    c.findSessionDir = () => undefined;
    c.subscribe((target, frame) => frames.push({ target, frame }));
    c.sessions = [{ id: "session-a", title: "会话甲", updatedAt: 1, running: false }];
    c.client = new Proxy({}, {
      get: (_target, name) => String(name).startsWith("follow")
        ? () => ({ cancel() {} })
        : async () => undefined,
    });
    const scope = c.ensureScope("session-a");
    assert.ok(scope);
    c.viewSessions.set("v1", "session-a");
    const { adapter } = scope;
    adapter.snapshotMessages = () => partial;
    const bookmarkPatches = () => frames
      .filter((item) => item.target === "v1" && item.frame.type === "patch")
      .map((item) => (item.frame.patch as { bookmarks?: { messageId: string }[] }).bookmarks)
      .filter((value) => value !== undefined);
    const lastPatch = () => bookmarkPatches().at(-1);

    const listFlags = () => frames
      .filter((item) => item.frame.type === "sessions")
      .map((item) => (item.frame.sessions as { bookmarked?: boolean }[])[0]?.bookmarked);
    const { nativeErrors } = await import("./vscodeTestStub");
    const update = global.update;
    const failBookmarks = async (key: string, value: unknown) => {
      if (key.startsWith(BOOKMARK_KEY_PREFIX)) throw new Error("storage offline");
      await update(key, value);
    };
    const request = { type: "setBookmark", sessionId: "session-a", messageId: "reply:after" };
    global.update = failBookmarks;
    await c.handle({ ...request, on: true }, "v1");
    assert.deepStrictEqual(nativeErrors.splice(0), ["Failed to save bookmark changes: storage offline"]);
    assert.strictEqual(lastPatch(), undefined, "收藏失败不回成功帧");
    assert.deepStrictEqual(listFlags(), [], "收藏失败不点亮历史标记");
    global.update = update;

    await c.handle({ ...request, on: true }, "v1");
    assert.deepStrictEqual(listFlags(), [true], "第一条收藏让历史列表带上标记");
    const saved = [{ messageId: "reply:after", turn: 1, preview: "插话后", ts: 106 }];
    assert.deepStrictEqual(lastPatch(), saved);
    adapter.snapshotMessages = () => full;
    await c.handle({ ...request, on: true }, "v1");
    assert.strictEqual(listFlags().length, 1, "已经有收藏时不重发列表");
    assert.deepStrictEqual(lastPatch(), saved, "补历史后同一请求仍收藏原回答，不覆盖成插话前的正文");
    assert.strictEqual(
      (global.map.get(`${BOOKMARK_KEY_PREFIX}session-a:reply:after`) as { title: string }).title,
      "会话甲",
      "会话标题一并存下，供跨对话列表用",
    );
    assert.strictEqual(c.snapshotFor("v1").bookmarks?.length, 1, "切回会话 / 重载时快照带着收藏");

    await c.handle({ ...request, messageId: "a:1", on: true }, "v1");
    adapter.snapshotMessages = () => [reply("a:2", "在写", { streaming: true })];
    const beforeStreaming = bookmarkPatches().length;
    await c.handle({ ...request, on: true }, "v1");
    assert.strictEqual(bookmarkPatches().length, beforeStreaming, "流式回答不回收藏帧");
    await c.handle({ ...request, messageId: "a:9", on: true }, "v1");
    await c.handle({ ...request, on: true }, "nobody");
    assert.strictEqual(loadBookmarks(global, "session-a").length, 1, "生成中、不存在的消息与未绑窗口都不写");

    // 同一窗口已经从甲切到乙，两条会话都有 reply:after。迟到的取消不能删乙，收藏也不能覆盖乙。
    const other = c.ensureScope("session-b");
    assert.ok(other);
    other.adapter.snapshotMessages = () => [reply("a:1", "会话乙的回答")];
    await writeBookmark(global, "session-b", request.messageId, { turn: 1, preview: "乙原收藏", ts: 2, addedAt: 2 });
    c.viewSessions.set("v1", "session-b");
    const beforeStale = bookmarkPatches().length;
    await c.handle({ ...request, on: false }, "v1");
    assert.strictEqual(loadBookmarks(global, "session-b")[0]?.preview, "乙原收藏");
    await c.handle({ ...request, on: true }, "v1");
    assert.strictEqual(loadBookmarks(global, "session-b")[0]?.preview, "乙原收藏");
    assert.strictEqual(bookmarkPatches().length, beforeStale, "迟到的请求不发送收藏补丁");
    c.viewSessions.set("v1", "session-a");
    await forgetBookmarks(global, "session-b");

    const beforeInvalid = bookmarkPatches().length;
    for (const invalid of [
      request,
      { ...request, on: "false" },
      { ...request, on: null },
      { ...request, sessionId: undefined, on: false },
      { ...request, messageId: [request.messageId], on: false },
      { ...request, messageId: "  ", on: true },
      { ...request, messageId: "u:1", on: false },
    ]) {
      await c.handle(invalid, "v1");
    }
    assert.strictEqual(bookmarkPatches().length, beforeInvalid, "畸形帧不得触发收藏更新");
    assert.strictEqual(loadBookmarks(global, "session-a").length, 1, "缺少开关等非法请求不得取消收藏");

    adapter.snapshotMessages = () => [];
    global.update = failBookmarks;
    await c.handle({ ...request, on: false }, "v1");
    assert.deepStrictEqual(nativeErrors.splice(0), ["Failed to save bookmark changes: storage offline"]);
    assert.strictEqual(lastPatch()?.length, 1, "取消失败仍显示原收藏");
    global.update = update;
    await c.handle({ ...request, on: false }, "v1");
    assert.deepStrictEqual(listFlags(), [true, false], "取消最后一条后标记消失");
    assert.deepStrictEqual(lastPatch(), [], "没加载进窗口的收藏也能取消");

    await writeBookmark(global, "session-a", request.messageId, { turn: 1, preview: "x", ts: 1, addedAt: 1 });
    c.viewSessions.delete("v1");
    await c.deleteSession("session-a");
    assert.deepStrictEqual(loadBookmarks(global, "session-a"), [], "删除会话时一并清掉");

    c.sessions = [{ id: "session-b", title: "会话乙", updatedAt: 2, running: false }];
    for (const id of ["one", "two"]) {
      await writeBookmark(global, "session-b", id, { turn: 1, preview: "x", ts: 1, addedAt: 1 });
    }
    global.update = failBookmarks;
    await c.deleteSession("session-b");
    assert.deepStrictEqual(c.sessions, [], "清理失败不撤销会话删除");
    assert.deepStrictEqual(nativeErrors.splice(0), ["Failed to clear bookmarks for the deleted session: storage offline"],
      "同一会话多条收藏清理失败只提示一次");
  }
  console.log("bookmarks: 宿主写入、回帧、快照与删除清理 ✓");

  // ---------- 2b. 广播共享一次收藏扫描 ----------
  {
    const { ChatController } = await import("../src/dsh/controller");
    const global = memento();
    let scans = 0;
    const readKeys = global.keys;
    global.keys = () => {
      scans += 1;
      return readKeys();
    };
    const controller = new ChatController(
      {
        externalUrl: undefined,
        commandConfigured: true,
        onHeartbeat() {},
        snapshot: () => ({ status: { info: undefined }, supervisorAlive: false }),
      } as never,
      () => undefined,
      global as never,
      memento() as never,
      { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
    );
    const frames: { target: string; frame: Record<string, unknown> }[] = [];
    type Row = { id: string; title: string; updatedAt: number; running: boolean; cwd: string };
    const c = controller as unknown as {
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
      bindView(viewId: string): void;
      sessions: Row[];
      historySessions: Row[];
      client: unknown;
      historySearches: {
        start(viewId: string, request: { searchId: number; query: string; archived: string }): void;
        cancelAll(): void;
      };
      emitSessionLists(): void;
      emitHistoryViews(): void;
      snapshotFor(viewId: string): { history?: { sessions: { id: string; bookmarked?: boolean }[] } };
    };
    c.subscribe((target, frame) => frames.push({ target, frame }));
    c.bindView("v1");
    c.bindView("v2");
    const row = (id: string, title: string): Row => ({ id, title, updatedAt: 1, running: false, cwd: "/tmp/work" });
    c.sessions = [row("session-a", "会话甲"), row("session-b", "会话乙"), row("session-c", "会话丙")];
    c.historySessions = c.sessions.map((item) => ({ ...item }));
    await writeBookmark(global, "session-a", "reply:after", { turn: 1, preview: "甲收藏", ts: 1, addedAt: 1 });
    // 会话丙只有损坏记录：缺少轮号，不能点亮历史书签。
    global.map.set(`${BOOKMARK_KEY_PREFIX}session-c:broken`, { preview: "坏记录", ts: 1, addedAt: 1 });
    const flags = (rows: readonly { id: string; bookmarked?: boolean }[]) =>
      rows.map((item) => [item.id, item.bookmarked]);
    const historyFrames = () => frames.filter((item) => {
      if (item.frame.type !== "patch") return false;
      return (item.frame.patch as { history?: unknown }).history !== undefined;
    });
    const historyRows = (item: { frame: Record<string, unknown> }) =>
      (item.frame.patch as { history: { sessions: { id: string; bookmarked?: boolean }[] } }).history.sessions;

    // 全文搜索也会随列表广播刷新范围，但只消费会话 ID，无须另查收藏。
    let streams = 0;
    c.client = { openStream() { streams++; return { cancel() {} }; } };
    c.historySearches.start("v1", { searchId: 1, query: "收藏", archived: "exclude" });
    c.historySearches.start("v2", { searchId: 2, query: "收藏", archived: "only" });
    assert.strictEqual(streams, 2, "两个窗口均有进行中的全文搜索");
    frames.length = 0;
    scans = 0;
    c.emitSessionLists();
    assert.strictEqual(scans, 1, "同一轮广播的普通列表与 history 共用一次收藏扫描");
    const listFrames = frames.filter((item) => item.frame.type === "sessions");
    assert.deepStrictEqual(
      new Set(listFrames.map((item) => item.target)),
      new Set(["v1", "v2"]),
      "两个窗口都收到普通列表",
    );
    assert.deepStrictEqual(
      new Set(historyFrames().map((item) => item.target)),
      new Set(["v1", "v2"]),
      "两个窗口都收到 history",
    );
    for (const item of listFrames) {
      assert.deepStrictEqual(
        flags(item.frame.sessions as { id: string; bookmarked?: boolean }[]),
        [["session-a", true], ["session-b", false], ["session-c", false]],
        "普通列表按有效收藏点亮",
      );
    }
    for (const item of historyFrames()) {
      assert.deepStrictEqual(
        flags(historyRows(item)),
        [["session-a", true], ["session-b", false], ["session-c", false]],
        "history 与普通列表共用同一份有效集合",
      );
    }

    // 独立入口每次都现读：前一轮的集合不能缓存到下一轮。
    await writeBookmark(global, "session-b", "other", { turn: 1, preview: "乙收藏", ts: 2, addedAt: 2 });
    frames.length = 0;
    scans = 0;
    c.emitHistoryViews();
    assert.strictEqual(scans, 1, "独立 history 广播现读一次收藏");
    assert.deepStrictEqual(
      new Set(historyFrames().map((item) => item.target)),
      new Set(["v1", "v2"]),
      "独立 history 广播发给两个窗口",
    );
    for (const item of historyFrames()) {
      assert.strictEqual(
        historyRows(item).find((entry) => entry.id === "session-b")?.bookmarked,
        true,
        "独立入口看到上一轮之后新增的收藏，不沿用陈旧集合",
      );
    }
    c.historySearches.cancelAll();
    c.client = undefined;
    await writeBookmark(global, "session-c", "third", { turn: 1, preview: "丙收藏", ts: 3, addedAt: 3 });
    assert.strictEqual(
      c.snapshotFor("v2").history?.sessions.find((entry) => entry.id === "session-c")?.bookmarked,
      true,
      "首帧快照独立现读收藏，不沿用广播缓存",
    );
  }
  console.log("bookmarks: 广播共享一次扫描、独立入口不留陈旧缓存 ✓");

  // ---------- 3. 接线 ----------
  {
    const app = readFileSync(join(process.cwd(), "src", "webview", "App.tsx"), "utf8");
    assert.ok(/state\.panel === "bookmarks" \? \(\s*<BookmarksPanel/.test(app), "收藏抽屉要渲染出来");
    assert.ok(/bookmarkedIds=\{bookmarkedIds\}/.test(app), "轮尾按钮要知道自己是否已收藏");
    assert.ok(/hasBookmarks && shown\.has\("bookmarks"\)/.test(app), "没有收藏时标题栏不占位置");
    assert.ok(
      /useTurnRailNav\(\{[\s\S]*?connected: state\.connection === "ready",\s*loadThrough,/.test(app),
      "轮次导航按当前连接就绪状态限制未加载收藏补载",
    );
    assert.ok(
      /const reached = navigateToMessage\(bookmark\);\s*if \(reached\) closePanel\(\);/.test(app),
      "跳转失败时不关闭收藏抽屉，保留到不了的提示",
    );
  }

  // ---------- 4. 界面（jsdom） ----------
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const { build } = require("esbuild") as typeof import("esbuild");
  const bundled = await build({
    absWorkingDir: process.cwd(),
    entryPoints: [join(process.cwd(), "scripts", "bookmarksBrowser.tsx")],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "BookmarksTests",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://bookmarks.test.invalid/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  try {
    dom.window.eval(`
      globalThis.__posted = [];
      globalThis.acquireVsCodeApi = () => ({
        postMessage(message) { globalThis.__posted.push(message); },
        setState() {},
      });
    `);
    await dom.window.eval(`${bundled.outputFiles[0]!.text}\nBookmarksTests.run`)(partial, full);
  } finally {
    dom.window.close();
  }
  console.log("bookmarks: 轮尾按钮、收藏抽屉与跳转 ✓");
} finally {
  rmSync(home, { recursive: true, force: true });
}
process.exit(0);
