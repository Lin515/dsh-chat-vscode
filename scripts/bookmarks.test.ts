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
import type { MessageView, Segment } from "../src/shared/chat";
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
  segments: [{ id: `${id}-t`, kind: "text", text } as Segment],
  ...patch,
});

try {
  // ---------- 1. 存储 ----------
  {
    assert.strictEqual(bookmarkPreview("## 结论\n\n- **要点** 用 `npm test`，见 [说明](docs/a.md)\n"), "结论 要点 用 npm test，见 说明");
    const long = bookmarkPreview("字".repeat(500));
    assert.ok(long.length <= 160 && long.endsWith("…"), "预览有上限");

    assert.strictEqual(bookmarkOf(reply("a:1", "答", { streaming: true }), "标题", 1), undefined, "生成中不收");
    assert.strictEqual(bookmarkOf(reply("a:1", "  "), "标题", 1), undefined, "没有正文不收");
    assert.strictEqual(bookmarkOf({ id: "u:3", role: "user", ts: 1, text: "问", segments: [] }, "标题", 1), undefined);
    assert.deepStrictEqual(bookmarkOf(reply("a:1", "答", { endedAt: 200 }), "标题", 300), {
      preview: "答", ts: 200, addedAt: 300, title: "标题",
    });

    const storage = memento();
    const entry = (preview: string) => ({ preview, ts: 1, addedAt: 1 });
    for (const id of ["a:10", "a:2:2", "a:2"]) await writeBookmark(storage, "s1", id, entry(id));
    await writeBookmark(storage, "s10", "a:1", entry("别的会话"));
    assert.deepStrictEqual(
      loadBookmarks(storage, "s1").map((item) => item.messageId),
      ["a:2", "a:2:2", "a:10"],
      "按轮次与段号的数值排序，且不混入 id 前缀相同的会话",
    );
    storage.map.set(`${BOOKMARK_KEY_PREFIX}s1:a:5`, { preview: 1 });
    storage.map.set(`${BOOKMARK_KEY_PREFIX}s1:坏`, entry("坏"));
    storage.map.set(`${BOOKMARK_KEY_PREFIX}s1:a:6`, null);
    assert.strictEqual(loadBookmarks(storage, "s1").length, 3, "形状不对的条目跳过");
    assert.deepStrictEqual([...bookmarkedSessionIds(storage)].sort(), ["s1", "s10"], "有收藏的会话各算一次");
    await writeBookmark(storage, "s1", "a:2", undefined);
    assert.strictEqual(loadBookmarks(storage, "s1").length, 2, "取消 = 删键");
    await forgetBookmarks(storage, "s1");
    assert.deepStrictEqual(storage.keys(), [`${BOOKMARK_KEY_PREFIX}s10:a:1`], "只清被删会话自己的键");

    const corrupt = memento();
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:a:1`, { preview: 1, ts: 1 });
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:a:2`, { preview: "x", ts: Infinity });
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:a:bad`, entry("坏键"));
    assert.deepStrictEqual(loadBookmarks(corrupt, "s"), []);
    assert.strictEqual(bookmarkedSessionIds(corrupt).has("s"), false, "仅有坏记录时历史列表不显示书签");
    corrupt.map.set(`${BOOKMARK_KEY_PREFIX}s:a:3:2`, entry("有效"));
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
      handle(message: Record<string, unknown>, viewId: string): Promise<void>;
    };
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
    adapter.snapshotMessages = () => [reply("a:1", "第一条回答"), reply("a:2", "在写", { streaming: true })];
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
    const request = { type: "setBookmark", sessionId: "session-a", messageId: "a:1" };
    global.update = failBookmarks;
    await c.handle({ ...request, on: true }, "v1");
    assert.deepStrictEqual(nativeErrors.splice(0), ["Failed to save bookmark changes: storage offline"]);
    assert.strictEqual(lastPatch(), undefined, "收藏失败不回成功帧");
    assert.deepStrictEqual(listFlags(), [], "收藏失败不点亮历史标记");
    global.update = update;

    await c.handle({ ...request, on: true }, "v1");
    assert.deepStrictEqual(listFlags(), [true], "第一条收藏让历史列表带上标记");
    await c.handle({ ...request, on: true }, "v1");
    assert.strictEqual(listFlags().length, 1, "已经有收藏时不重发列表");
    assert.deepStrictEqual(lastPatch(), [{ messageId: "a:1", preview: "第一条回答", ts: 100 }]);
    assert.strictEqual(
      (global.map.get(`${BOOKMARK_KEY_PREFIX}session-a:a:1`) as { title: string }).title,
      "会话甲",
      "会话标题一并存下，供跨对话列表用",
    );
    assert.strictEqual(c.snapshotFor("v1").bookmarks?.length, 1, "切回会话 / 重载时快照带着收藏");

    await c.handle({ ...request, messageId: "a:2", on: true }, "v1");
    await c.handle({ ...request, messageId: "a:9", on: true }, "v1");
    await c.handle({ ...request, on: true }, "nobody");
    assert.strictEqual(loadBookmarks(global, "session-a").length, 1, "生成中、不存在的消息与未绑窗口都不写");

    // 同一窗口已经从甲切到乙，两条会话都有 a:1。迟到的取消不能删乙，收藏也不能覆盖乙。
    const other = c.ensureScope("session-b");
    assert.ok(other);
    other.adapter.snapshotMessages = () => [reply("a:1", "会话乙的回答")];
    await writeBookmark(global, "session-b", "a:1", { preview: "乙原收藏", ts: 2, addedAt: 2 });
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
      { ...request, messageId: ["a:1"], on: false },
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

    await writeBookmark(global, "session-a", "a:1", { preview: "x", ts: 1, addedAt: 1 });
    c.viewSessions.delete("v1");
    await c.deleteSession("session-a");
    assert.deepStrictEqual(loadBookmarks(global, "session-a"), [], "删除会话时一并清掉");

    c.sessions = [{ id: "session-b", title: "会话乙", updatedAt: 2, running: false }];
    for (const id of ["a:1", "a:2"]) {
      await writeBookmark(global, "session-b", id, { preview: "x", ts: 1, addedAt: 1 });
    }
    global.update = failBookmarks;
    await c.deleteSession("session-b");
    assert.deepStrictEqual(c.sessions, [], "清理失败不撤销会话删除");
    assert.deepStrictEqual(nativeErrors.splice(0), ["Failed to clear bookmarks for the deleted session: storage offline"],
      "同一会话多条收藏清理失败只提示一次");
  }
  console.log("bookmarks: 宿主写入、回帧、快照与删除清理 ✓");

  // ---------- 3. 接线 ----------
  {
    const app = readFileSync(join(process.cwd(), "src", "webview", "App.tsx"), "utf8");
    assert.ok(/state\.panel === "bookmarks" \? \(\s*<BookmarksPanel/.test(app), "收藏抽屉要渲染出来");
    assert.ok(/bookmarked=\{bookmarkedIds\.has\(row\.message\.id\)\}/.test(app), "轮尾按钮要知道自己是否已收藏");
    assert.ok(/hasBookmarks && shown\.has\("bookmarks"\)/.test(app), "没有收藏时标题栏不占位置");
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
    await dom.window.eval(`${bundled.outputFiles[0]!.text}\nBookmarksTests.run()`);
  } finally {
    dom.window.close();
  }
  console.log("bookmarks: 轮尾按钮、收藏抽屉与跳转 ✓");
} finally {
  rmSync(home, { recursive: true, force: true });
}
process.exit(0);
