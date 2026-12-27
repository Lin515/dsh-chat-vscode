/** 图片执行世界的宿主行为回归；只驱动真控制器方法和 fake transport，不启动 DSH。 */
import assert from "node:assert/strict";
import { ChatController } from "../src/dsh/controller";
import { EMPTY_FILE_OPEN_PREFERENCE } from "../src/dsh/fileOpenPreferences";
import { createFileOpenPreferenceStore, createToolbarPreferenceStore } from "../src/dsh/preferenceStore";
import { HostFileAccess } from "../src/dsh/remoteFiles";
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
  scopeOfView(viewId: string): {
    sessionId: string;
    workingDirectory?: string;
    workingDirectoryHost?: { readonly id: string; readonly cwd: string };
    executionHostGeneration?: number;
  };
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
function fakeClient(gate?: { entered: ReturnType<typeof deferred>; released: ReturnType<typeof deferred> }) {
  let reads = 0;
  let mediaReads = 0;
  const paths: string[] = [];
  const locations: { method: string; path: string | undefined; hostId: string | undefined }[] = [];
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
        gate?.entered.resolve();
        if (gate) await gate.released.promise;
        return {
          absolutePath: "/world/chart.png", version: "v1", bytes: 3, offset: 0,
          data: new Uint8Array([1, 2, 3]), eof: true,
        };
      }
      assert.equal(_method, "workspaceFiles/stat");
      return { absolutePath: "/world/chart.png", version: "v1", bytes: 3 };
    },
    async getBytes() {
      mediaReads++;
      gate?.entered.resolve();
      if (gate) await gate.released.promise;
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
const scope = { sessionId: "s1", workingDirectory: "/execution" as string | undefined };
c.scopeOfView = () => scope;
c.sessionCwds = new Map([["s1", "/creation"]]);
c.sessions = [];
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
let response = frames.at(-1) as ImageFrame;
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
await c.handle({ ...request, requestId: 2, connectionId: firstAccess.connectionId }, "v1");
assert.equal(second.reads, reads, "旧连接请求不得在新执行世界读取");
assert.equal(frames.at(-2)?.type, "images/scope");
response = frames.at(-1) as ImageFrame;
assert.equal(response.connectionId, firstAccess.connectionId);
assert.deepEqual(response.urls, {});
await c.handle({ ...request, requestId: 3, sessionId: "other" }, "v1");
assert.equal(second.reads, reads, "旧会话请求不得读取当前会话");
assert.deepEqual((frames.at(-1) as ImageFrame).urls, {});
console.log("image-scope-host: 请求/回帧绑定连接与会话，旧范围不读取 ✓");
const beforeMalformed = frames.length;
for (const invalid of [
  { ...request, requestId: 0 },
  { ...request, paths: [1] },
  { ...request, connectionId: 7 },
  { ...request, sessionId: null },
]) await c.handle(invalid as unknown as WebviewToHost, "v1");
assert.equal(frames.length, beforeMalformed, "畸形请求不进入图片解析或回帧");
assert.equal(second.reads, reads);
console.log("image-scope-host: 请求号、路径与范围字段逐字段验形状 ✓");

const gate = { entered: deferred(), released: deferred() };
c.adoptClient(fakeClient(gate));
const pendingId = c.hostFiles!.connectionId;
const pending = c.handle({ ...request, requestId: 4, connectionId: pendingId }, "v1");
await gate.entered.promise;
c.adoptClient(fakeClient());
gate.released.resolve();
await pending;
response = frames.at(-1) as ImageFrame;
assert.equal(response.requestId, 4);
assert.equal(response.connectionId, pendingId);
assert.deepEqual(response.urls, {}, "迟到结果只结算原请求，不能泄漏旧图片字节");
console.log("image-scope-host: 在途换代后原请求结算但不回旧字节 ✓");

// 远端执行主机：带 hostId 走 workspaceFiles/readBytes，不调用本机 /api/file；A→B→A 迟到丢弃。
{
  const remoteClient = fakeClient();
  c.adoptClient(remoteClient);
  const remoteAccess = c.hostFiles!;
  scope.workingDirectoryHost = { id: "build", cwd: "/execution" };
  scope.executionHostGeneration = (scope.executionHostGeneration ?? 0) + 1;
  await c.handle({ ...request, requestId: 5, connectionId: remoteAccess.connectionId }, "v1");
  let response = frames.at(-1) as ImageFrame;
  assert.equal(response.requestId, 5);
  assert.equal(response.urls["chart.png"], "data:image/png;base64,AQID", "远端执行主机按主机字节返回图片");
  const statCall = remoteClient.locations.find((item) => item.method === "workspaceFiles/stat");
  const bytesCall = remoteClient.locations.find((item) => item.method === "workspaceFiles/readBytes");
  assert.equal(statCall?.hostId, "build", "远端图片 stat 带显式主机");
  assert.equal(statCall?.path, "/execution/chart.png");
  assert.equal(bytesCall?.hostId, "build", "远端图片字节沿用同一主机");
  assert.equal(bytesCall?.path, "/world/chart.png", "远端图片字节按 stat 的规范绝对路径读取");
  assert.equal(remoteClient.mediaReads, 0, "远端图片不调用只服务 Host 本机的 /api/file");

  const gate = { entered: deferred(), released: deferred() };
  c.adoptClient(fakeClient(gate));
  const gatedAccess = c.hostFiles!;
  const pending = c.handle({ ...request, requestId: 6, connectionId: gatedAccess.connectionId }, "v1");
  await gate.entered.promise;
  scope.workingDirectoryHost = { id: "other", cwd: "/execution" };
  scope.executionHostGeneration += 1;
  scope.workingDirectoryHost = { id: "build", cwd: "/execution" };
  scope.executionHostGeneration += 1;
  gate.released.resolve();
  await pending;
  response = frames.at(-1) as ImageFrame;
  assert.equal(response.requestId, 6);
  assert.deepEqual(response.urls, {}, "A→B→A 同 cwd 回到原主机，迟到字节也因世代不同被丢弃");
  scope.workingDirectoryHost = undefined;
  scope.executionHostGeneration += 1;
}
console.log("image-scope-host: 远端 hostId 图片走二进制 RPC，A→B→A 迟到结果丢弃 ✓");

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
