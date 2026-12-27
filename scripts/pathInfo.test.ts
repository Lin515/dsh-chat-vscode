/**
 * 文件链接悬停目标信息的范围与回帧断言（Node 侧，真模块 + 假桥）。
 *
 * 覆盖：
 * 1. 范围未齐不发请求；同一路径在途去重；
 * 2. 回帧只写本次问过的路径，缓存命中不再请求；
 * 3. 切换执行目录 / 工作区根 / 会话 / 连接时清缓存，旧范围的迟到帧被拒收；
 * 4. 坏形状回帧按 unavailable 缓存，避免反复请求；
 * 5. 版本号与订阅在范围、回帧变化时通知。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";

type Handler = (event: unknown) => void;

const windowListeners: Handler[] = [];
(globalThis as { window?: unknown }).window = {
  addEventListener: (type: string, handler: Handler) => {
    if (type === "message") windowListeners.push(handler);
  },
  removeEventListener: () => {},
};

interface SentResolve {
  type: "resolveFileLinks";
  requestId: number;
  connectionId: string | null;
  sessionId: string;
  paths: string[];
}

const sent: SentResolve[] = [];
(globalThis as { acquireVsCodeApi?: unknown }).acquireVsCodeApi = () => ({
  postMessage: (message: SentResolve) => sent.push(message),
  getState: () => undefined,
  setState: () => {},
});

const { lookupFileLinkInfo, fileLinkInfoVersion, subscribeFileLinkInfo } =
  await import("../src/webview/pathInfo");

const push = (frame: unknown): void => {
  for (const handler of windowListeners) handler({ data: JSON.parse(JSON.stringify(frame)) });
};
const settle = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
};
const lastRequest = (): SentResolve => {
  const request = sent[sent.length - 1];
  assert.ok(request, "应当已经向宿主发过 resolveFileLinks");
  return request;
};
const setScope = (connectionId: string | null, session: string): void => {
  push({ type: "images/scope", connectionId });
  push({
    type: "state",
    state: {
      session: session ? { id: session, cwd: "/work/a" } : null,
      workingDirectory: "/work/a",
      workspace: { roots: [{ path: "/work", name: "work" }] },
    },
  });
};
let notified = 0;
subscribeFileLinkInfo(() => {
  notified += 1;
});

// ---------- 1. 范围未齐：不发请求 ----------
{
  const beforeSent = sent.length;
  const beforeVersion = fileLinkInfoVersion();
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined);
  await settle();
  assert.strictEqual(sent.length, beforeSent, "范围未齐不向宿主发请求");
  assert.strictEqual(fileLinkInfoVersion(), beforeVersion);
}
console.log("pathInfo: 范围未齐不发请求 ✓");

// ---------- 2. 批量去重、回帧缓存与只认本次路径 ----------
{
  const versionBefore = fileLinkInfoVersion();
  const notifiedBefore = notified;
  setScope("c1", "s1");
  assert.ok(fileLinkInfoVersion() > versionBefore, "范围变化要通知订阅者");
  assert.ok(notified > notifiedBefore);

  const beforeSent = sent.length;
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined);
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "在途路径再次查询不重复入队");
  await settle();
  assert.strictEqual(sent.length, beforeSent + 1, "同一路径只发一条请求");
  const request = lastRequest();
  assert.deepStrictEqual(
    { connectionId: request.connectionId, sessionId: request.sessionId, paths: request.paths },
    { connectionId: "c1", sessionId: "s1", paths: ["docs"] },
  );

  const versionBeforeResponse = fileLinkInfoVersion();
  push({
    type: "fileLinks/resolved",
    requestId: request.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: {
      docs: { kind: "directory", inWorkspace: true },
      extra: { kind: "file" },
    },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "directory", inWorkspace: true });
  assert.ok(fileLinkInfoVersion() > versionBeforeResponse, "回帧写入缓存后要通知订阅者");

  const beforeCached = sent.length;
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "directory", inWorkspace: true });
  await settle();
  assert.strictEqual(sent.length, beforeCached, "缓存命中不再问宿主");

  assert.strictEqual(lookupFileLinkInfo("extra"), undefined, "回帧里多带的路径不写缓存");
  await settle();
  const extraRequest = lastRequest();
  assert.deepStrictEqual(extraRequest.paths, ["extra"], "多带的路径没有缓存，查询时单独请求");
  push({
    type: "fileLinks/resolved",
    requestId: extraRequest.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: { extra: { kind: "file" } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("extra"), { kind: "file" });
}
console.log("pathInfo: 去重、缓存命中、只认本次路径 ✓");

// ---------- 3. 目录 / 工作区 / 会话 / 连接变化清缓存并拒收迟到帧 ----------
{
  const stale = lastRequest();
  push({ type: "patch", patch: { workingDirectory: "/work/b" } });
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "换执行目录后旧结果不再命中");
  await settle();
  const fresh = lastRequest();
  assert.notStrictEqual(fresh.requestId, stale.requestId);
  assert.deepStrictEqual(fresh.paths, ["docs"]);
  push({
    type: "fileLinks/resolved",
    requestId: stale.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: { docs: { kind: "file" } },
  });
  await settle();
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "旧目录请求的迟到帧被拒收");
  push({
    type: "fileLinks/resolved",
    requestId: fresh.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: { docs: { kind: "directory", inWorkspace: false } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "directory", inWorkspace: false });

  push({ type: "patch", patch: { workspace: { roots: [{ path: "/other", name: "other" }] } } });
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "工作区根变化后重新探测目录归属");
  await settle();
  const workspaceRequest = lastRequest();
  push({
    type: "fileLinks/resolved",
    requestId: workspaceRequest.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: { docs: { kind: "directory", inWorkspace: true } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "directory", inWorkspace: true });

  push({ type: "images/scope", connectionId: "c2" });
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "连接换代后旧缓存失效");
  await settle();
  const connectionRequest = lastRequest();
  assert.strictEqual(connectionRequest.connectionId, "c2");
  push({
    type: "fileLinks/resolved",
    requestId: connectionRequest.requestId,
    connectionId: "c1",
    sessionId: "s1",
    items: { docs: { kind: "file" } },
  });
  await settle();
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "连接不匹配的迟到帧被拒收");
  await settle();
  const retry = lastRequest();
  assert.notStrictEqual(retry.requestId, connectionRequest.requestId, "拒收后重新询问");
  push({
    type: "fileLinks/resolved",
    requestId: retry.requestId,
    connectionId: "c2",
    sessionId: "s1",
    items: { docs: { kind: "file" } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "file" });

  push({ type: "state", state: { session: { id: "s2", cwd: "/work/a" } } });
  assert.strictEqual(lookupFileLinkInfo("docs"), undefined, "会话变化后旧缓存失效");
  await settle();
  const sessionRequest = lastRequest();
  assert.strictEqual(sessionRequest.sessionId, "s2");
  push({
    type: "fileLinks/resolved",
    requestId: sessionRequest.requestId,
    connectionId: "c2",
    sessionId: "s2",
    items: { docs: { kind: "directory", inWorkspace: true } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("docs"), { kind: "directory", inWorkspace: true });
}
console.log("pathInfo: 换目录 / 工作区 / 连接 / 会话清缓存并拒收迟到帧 ✓");

// ---------- 4. 坏形状回帧负缓存，避免每帧重问 ----------
{
  assert.strictEqual(lookupFileLinkInfo("bad"), undefined);
  await settle();
  const request = lastRequest();
  push({
    type: "fileLinks/resolved",
    requestId: request.requestId,
    connectionId: "c2",
    sessionId: "s2",
    items: { bad: { kind: "weird" } },
  });
  await settle();
  assert.deepStrictEqual(lookupFileLinkInfo("bad"), { kind: "unavailable" });
  const before = sent.length;
  assert.deepStrictEqual(lookupFileLinkInfo("bad"), { kind: "unavailable" });
  await settle();
  assert.strictEqual(sent.length, before, "坏回帧也要负缓存，不能反复请求");
}
console.log("pathInfo: 坏回帧按 unavailable 负缓存 ✓");

console.log("\npathInfo: all assertions passed");
