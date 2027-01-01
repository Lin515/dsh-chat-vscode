/** 正文图片与文件链接执行世界的宿主行为回归；不启动 DSH。 */
import assert from "node:assert/strict";
import { ChatController } from "../src/dsh/controller";
import { EMPTY_FILE_OPEN_PREFERENCE } from "../src/dsh/fileOpenPreferences";
import { createFileOpenPreferenceStore, createToolbarPreferenceStore } from "../src/dsh/preferenceStore";
import type { HostFileAccess } from "../src/dsh/remoteFiles";
import { SessionScope } from "../src/dsh/scope";
import type { SelectionContext } from "../src/dsh/selectionContext";
import { createTrajectoryResultWatchManager } from "../src/dsh/trajectoryResultWatch";
import type { HostToWebview, WebviewToHost } from "../src/shared/ipc";
import { DEFAULT_TOOLBAR_PREFERENCE } from "../src/shared/toolbarPreference";

type ImageFrame = Extract<HostToWebview, { type: "images/resolved" }>;
interface Harness {
  client?: object;
  hostFiles?: HostFileAccess;
  hostFileConnections: Map<string, HostFileAccess>;
  selection: Pick<SelectionContext, "executionWorldChanged" | "replay">;
  listeners: Set<(target: string, frame: HostToWebview) => void>;
  viewSessions: Map<string, string>;
  viewBindings: Map<string, number>;
  scopes: Map<string, SessionScope>;
  readyViews: Set<string>;
  toolbarPreferenceStore: ReturnType<typeof createToolbarPreferenceStore>;
  fileOpenPreferenceStore: ReturnType<typeof createFileOpenPreferenceStore>;
  copyFailureWatermarks: Map<string, number>;
  trajectoryResults: ReturnType<typeof createTrajectoryResultWatchManager>;
  pendingNotificationsOpen: boolean;
  viewKinds: Map<string, string>;
  pendingPanelOpens: Map<string, string>;
  sessionCwds: Map<string, string>;
  sessions: [];
  state: { keys(): string[] };
  log(message: string): void;
  snapshotFor(viewId: string): object;
  resumeRestoreHint(viewId: string): Promise<void>;
  hasRestorePending(viewId: string): boolean;
  adoptClient(client: object | undefined): void;
  handle(message: WebviewToHost, viewId: string): Promise<void>;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
function fakeClient(gate?: {
  stage: "stat" | "bytes";
  entered: ReturnType<typeof deferred>;
  released: ReturnType<typeof deferred>;
  error?: string;
}) {
  let reads = 0;
  let mediaReads = 0;
  const paths: string[] = [];
  const locations: { method: string; path: string | undefined; hostId: string | undefined }[] = [];
  const pause = async (stage: "stat" | "bytes") => {
    if (gate?.stage !== stage) return;
    gate.entered.resolve();
    await gate.released.promise;
    if (gate.error) throw { code: gate.error };
  };
  return {
    get reads() { return reads; },
    get mediaReads() { return mediaReads; },
    paths,
    locations,
    async request(_method: string, params: { location?: { path?: string; hostId?: string }; path?: unknown }) {
      assert.equal("path" in params, false, "0.4.0-alpha.2 起不再发送平铺 path");
      assert.equal(typeof params.location?.path, "string", "路径放在 location.path");
      paths.push(params.location!.path!);
      locations.push({ method: _method, path: params.location?.path, hostId: params.location?.hostId });
      reads++;
      if (_method === "workspaceFiles/readBytes") {
        await pause("bytes");
        return {
          absolutePath: "/world/chart.png", version: "v1", bytes: 3, offset: 0,
          data: new Uint8Array([1, 2, 3]), eof: true,
        };
      }
      assert.equal(_method, "workspaceFiles/stat");
      await pause("stat");
      return { absolutePath: "/world/chart.png", version: "v1", bytes: 3 };
    },
    async getBytes() {
      mediaReads++;
      await pause("bytes");
      return { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
    },
  };
}
// 跳过构造器的后台依赖，但不替换被测的 adoptClient/handle/emit 方法。
const c = Object.create(ChatController.prototype) as Harness;
const frames: HostToWebview[] = [];
c.listeners = new Set([(_target, frame) => frames.push(frame)]);
c.hostFileConnections = new Map();
c.viewSessions = new Map([["v1", "s1"]]);
c.viewBindings = new Map([["v1", 1]]);
const scope = new SessionScope("s1");
scope.workingDirectory = "/execution";
c.scopes = new Map([["s1", scope]]);
c.sessionCwds = new Map([["s1", "/creation"]]);
c.sessions = [];
c.state = { keys: () => [] };
c.log = () => {};
// 本夹具没有编辑器选区，只补齐构造器原本提供的自动引用协作者。
c.selection = { executionWorldChanged() {}, replay() {} };
const first = fakeClient();
c.adoptClient(first);
const firstAccess = c.hostFiles!;
assert.equal(frames.at(-1)?.type, "images/scope");
assert.equal((frames.at(-1) as { connectionId: string }).connectionId, firstAccess.connectionId);
const count = frames.length;
c.adoptClient(first);
assert.equal(frames.length, count, "相同客户端不重复换代");
c.adoptClient(undefined);
assert.equal(firstAccess.isClosed, true);
assert.equal((frames.at(-1) as { connectionId: null }).connectionId, null);
const second = fakeClient();
c.adoptClient(second);
const secondId = c.hostFiles!.connectionId;
assert.notEqual(secondId, firstAccess.connectionId);
console.log("image-scope-host: 换连接/断开广播范围，相同client不重复换代 ✓");

const request: Extract<WebviewToHost, { type: "resolveImages" }> = {
  type: "resolveImages", requestId: 1, connectionId: secondId, sessionId: "s1", paths: ["chart.png"],
};
await c.handle(request, "v1");
const response = frames.at(-1) as ImageFrame;
assert.equal(response.urls["chart.png"], "data:image/png;base64,AQID");
assert.equal(response.connectionId, secondId);
assert.equal(response.sessionId, "s1");
assert.equal(second.paths.at(-1), "/execution/chart.png");
scope.workingDirectory = "/next";
await c.handle(request, "v1");
assert.equal(second.paths.at(-1), "/next/chart.png", "每次请求读取最新执行目录");
scope.workingDirectory = undefined;
await c.handle(request, "v1");
assert.equal(second.paths.at(-1), "/creation/chart.png", "缺执行目录回退创建目录");
const reads = second.reads;
const unavailable = { "chart.png": { kind: "unavailable" } };
const imagePayload = (stale: boolean) => ({ urls: stale ? {} : { "chart.png": "data:image/png;base64,AQID" } });
for (const type of ["resolveImages", "resolveFileLinks"] as const) {
  const replyType = type === "resolveImages" ? "images/resolved" : "fileLinks/resolved";
  const unresolved = type === "resolveImages" ? imagePayload(true) : { items: unavailable };
  for (const scope of [
    { requestId: 2, connectionId: firstAccess.connectionId, sessionId: "s1" },
    { requestId: 3, connectionId: secondId, sessionId: "other" },
  ]) {
    const before = frames.length;
    await c.handle({ type, ...scope, paths: request.paths }, "v1");
    assert.equal(second.reads, reads, "旧范围请求不得在当前执行世界读取");
    assert.deepEqual(frames.slice(before), [
      { type: "images/scope", connectionId: secondId },
      { type: replyType, ...scope, ...unresolved },
    ], `${type}：入口范围过期先补当前连接、再结算原请求`);
  }
  const beforeMalformed = frames.length;
  for (const invalid of [
    { ...request, type, requestId: 0 },
    { ...request, type, paths: [1] },
    { ...request, type, connectionId: 7 },
    { ...request, type, sessionId: null },
  ]) await c.handle(invalid as WebviewToHost, "v1");
  assert.equal(frames.length, beforeMalformed, "畸形请求不进入解析或回帧");
  assert.equal(second.reads, reads);
}
console.log("image-scope-host: 图片与文件链接按原范围结算入口旧请求，畸形请求不回帧 ✓");

// 远端执行主机：带 hostId 走 workspaceFiles/readBytes，不调用本机 /api/file。
{
  const remoteClient = fakeClient();
  c.adoptClient(remoteClient);
  const remoteAccess = c.hostFiles!;
  scope.workingDirectoryHost = { id: "build", cwd: "/execution" };
  scope.executionHostGeneration += 1;
  await c.handle({ ...request, requestId: 5, connectionId: remoteAccess.connectionId }, "v1");
  const response = frames.at(-1) as ImageFrame;
  assert.equal(response.requestId, 5);
  assert.equal(response.urls["chart.png"], "data:image/png;base64,AQID", "远端执行主机按主机字节返回图片");
  const statCall = remoteClient.locations.find((item) => item.method === "workspaceFiles/stat");
  const bytesCall = remoteClient.locations.find((item) => item.method === "workspaceFiles/readBytes");
  assert.equal(statCall?.hostId, "build", "远端图片 stat 带显式主机");
  assert.equal(statCall?.path, "/execution/chart.png");
  assert.equal(bytesCall?.hostId, "build", "远端图片字节沿用同一主机");
  assert.equal(bytesCall?.path, "/world/chart.png", "远端图片字节按 stat 的规范绝对路径读取");
  assert.equal(remoteClient.mediaReads, 0, "远端图片不调用只服务 Host 本机的 /api/file");

}
console.log("image-scope-host: 远端 hostId 图片走二进制 RPC ✓");

const scenarios = [
  { label: "当前范围" },
  { label: "视图重绑原会话", invalidate: () => c.viewBindings.set("v1", c.viewBindings.get("v1")! + 1) },
  { label: "同会话重建域", invalidate: () => c.scopes.set("s1", new SessionScope("s1")) },
  { label: "在途换线", invalidate: () => c.adoptClient(fakeClient()) },
  { label: "同 cwd 主机 A→B→A", invalidate: () => {
    const original = scope.workingDirectoryHost;
    scope.workingDirectoryHost = { id: "other", cwd: "/execution" };
    scope.executionHostGeneration += 1;
    scope.workingDirectoryHost = original;
    scope.executionHostGeneration += 1;
  } },
];
let nextRequestId = 6;
for (const type of ["resolveImages", "resolveFileLinks"] as const) {
  for (const { label, invalidate } of scenarios) {
    for (const error of [undefined, "workspace-file/not-found", "workspace-file/host-not-authorized"]) {
      const gate = { stage: type === "resolveImages" ? "bytes" : "stat", entered: deferred(), released: deferred(), error } as const;
      c.scopes.set("s1", scope);
      c.adoptClient(fakeClient(gate));
      const originalScope = { requestId: nextRequestId++, connectionId: c.hostFiles!.connectionId, sessionId: "s1" };
      const pending = c.handle({ type, ...originalScope, paths: request.paths }, "v1");
      await Promise.race([
        gate.entered.promise,
        pending.then(() => assert.fail(`${type}：应进入受控的执行世界读取`)),
      ]);
      invalidate?.();
      // 只观察完成帧；连接变更本身已先广播 images/scope。
      const before = frames.length;
      gate.released.resolve();
      await pending;
      const replyType = type === "resolveImages" ? "images/resolved" : "fileLinks/resolved";
      const outdated = invalidate !== undefined;
      const payload = type === "resolveImages" ? imagePayload(outdated || error !== undefined) : {
        items: outdated || error === "workspace-file/host-not-authorized" ? unavailable : {
          "chart.png": { kind: error ? "missing" : "file" },
        },
      };
      assert.deepEqual(frames.slice(before), [{ type: replyType, ...originalScope, ...payload }],
        `${type}：${label}，返回 ${error ?? "成功"}`);
    }
  }
}
scope.workingDirectoryHost = undefined;
scope.executionHostGeneration += 1;
console.log("image-scope-host: 图片与文件链接在重绑、重建域、换线、同 cwd 主机 A→B→A 后按原请求结算 ✓");

// 该夹具绕过构造器；补齐 ready 使用的偏好初值和真实结果观察器。
const emptyPreferenceStorage = { get: () => undefined, update: async () => undefined };
c.toolbarPreferenceStore = createToolbarPreferenceStore(emptyPreferenceStorage, DEFAULT_TOOLBAR_PREFERENCE);
c.fileOpenPreferenceStore = createFileOpenPreferenceStore(emptyPreferenceStorage, EMPTY_FILE_OPEN_PREFERENCE);
c.trajectoryResults = createTrajectoryResultWatchManager();
c.readyViews = new Set();
c.copyFailureWatermarks = new Map();
c.pendingNotificationsOpen = false;
c.viewKinds = new Map();
c.pendingPanelOpens = new Map();
c.snapshotFor = () => ({});
c.resumeRestoreHint = async () => {};
c.hasRestorePending = () => true;
const start = frames.length;
await c.handle({ type: "ready" }, "v1");
assert.equal(frames[start].type, "images/scope");
assert.equal((frames[start] as { connectionId: string }).connectionId, c.hostFiles!.connectionId);
assert.equal(frames[start + 1].type, "state");
console.log("image-scope-host: ready在快照前补发当前连接范围 ✓");
c.adoptClient(undefined);
