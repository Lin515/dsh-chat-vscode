/**
 * 批量归档与归档后列表兜底刷新（真 `ChatController`，offline stub）。
 *
 * 覆盖：
 * 1. 客户端 `workspace/archiveAllSessions` 线形状；
 * 2. 选中集恰好覆盖同一工作区的全部未归档会话时一次归档（含已归档成员、无关工作区不受影响），
 *    本地未读 / 子代理 / 离开标记按选中项清理；
 * 3. 只选一部分、跨工作区、未分组、同目录多工作区都退回逐条 `archiveSession`；
 * 4. 旧服务端缺端点（HTTP 404）在当前连接记住并回退逐条，业务拒绝 `workspace/sessions-active` /
 *    `workspace/not-found` 也回退逐条；无法确认未执行的错误不重发；
 * 5. 换连接后丢弃迟到回执并重新协商批量端点；
 * 6. 归档 / 恢复归档后的列表兜底刷新在同一批内合并成一次 `session/list`。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、无 token）。
 */
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DshApiError, DshClient } from "../src/dsh/client";
import { nativeErrors, resetWarnings } from "./vscodeTestStub";

process.on("unhandledRejection", (error) => {
  console.error("[sessionArchive] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");

const CWD_A = join(tmpdir(), "session-archive-a");
const CWD_B = join(tmpdir(), "session-archive-b");
const WS_A = "ws-a";
const WS_B = "ws-b";

interface Row {
  sessionId: string;
  cwd?: string;
  blank?: boolean;
  updatedAt?: number;
  running?: boolean;
  origin?: string;
  parentSessionId?: string;
}

interface WorkspaceRow {
  workspaceId: string;
  path: string;
  sessionIds: string[];
}

const row = (sessionId: string, cwd: string, extra: Partial<Row> = {}): Row => ({
  sessionId,
  cwd,
  blank: false,
  updatedAt: 1,
  running: false,
  ...extra,
});

const fakeMemento = (seed: Record<string, unknown> = {}) => {
  const map = new Map<string, unknown>(Object.entries(seed));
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

const fakeServer = () => ({
  externalUrl: undefined,
  commandConfigured: true,
  onHeartbeat() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});

function fakeClient(seed: Row[]) {
  const rows = seed.map((item) => ({ ...item }));
  const calls: string[] = [];
  const archiveCalls: string[] = [];
  const archiveAllCalls: string[] = [];
  const unarchiveCalls: string[] = [];
  let listCalls = 0;
  let archiveAllImpl: (workspaceId: string) => Promise<unknown> = async () => ({
    archivedSessionIds: [],
    newlyArchivedSessionIds: [],
  });
  let unarchiveImpl: (sessionId: string) => Promise<unknown> = async () => ({ archivedSessionIds: [] });
  return {
    rows,
    calls,
    archiveCalls,
    archiveAllCalls,
    unarchiveCalls,
    get listCalls() {
      return listCalls;
    },
    setArchiveAll(impl: (workspaceId: string) => Promise<unknown>) {
      archiveAllImpl = impl;
    },
    setUnarchive(impl: (sessionId: string) => Promise<unknown>) {
      unarchiveImpl = impl;
    },
    async listSessions() {
      listCalls += 1;
      calls.push("session/list");
      return { items: rows.map((item) => ({ ...item })) };
    },
    async archiveSession(sessionId: string) {
      archiveCalls.push(sessionId);
      calls.push(`archive:${sessionId}`);
      return { archivedSessionIds: [sessionId] };
    },
    async archiveAllSessions(workspaceId: string) {
      archiveAllCalls.push(workspaceId);
      calls.push(`archiveAll:${workspaceId}`);
      return await archiveAllImpl(workspaceId);
    },
    async unarchiveSession(sessionId: string) {
      unarchiveCalls.push(sessionId);
      calls.push(`unarchive:${sessionId}`);
      return await unarchiveImpl(sessionId);
    },
    async request(method: string) {
      calls.push(method);
      if (method === "agentPresets/list") return { presets: [] };
      if (method === "session/projections") return { values: {} };
      if (method === "commands/list") return [];
      if (method === "fileReferences/list") return [];
      if (method === "sessionReferenceResolver/candidates") return [];
      if (method === "skills/list") return { skills: [] };
      return undefined;
    },
    async sessionProjections() {
      return { values: {} };
    },
    async getJson() {
      return undefined;
    },
    async settingsDescribe() {
      return { namespaces: [] };
    },
    followSession() {
      return { cancel() {} };
    },
    followJobs() {
      return { cancel() {} };
    },
    followControl() {
      return { cancel() {} };
    },
    openStream() {
      return { cancel() {} };
    },
    openEvents() {
      return { cancel() {} };
    },
  };
}

interface Internals {
  client: unknown;
  connection: string;
  target: { kind: string; mayStart: boolean };
  connectionGeneration: number;
  workspaces: WorkspaceRow[];
  archivedSessionIds: Set<string>;
  unreadSessionIds: Set<string>;
  leftGeneratingSessionIds: Set<string>;
  subagentRunning: Map<string, boolean>;
  subagentActivityAt: Map<string, number>;
  subagentSettlementsPending: Set<string>;
  subagentIndex: Map<string, unknown>;
  archiveAllSessionsAvailable: boolean | undefined;
  bindView(viewId: string): void;
  onWorkspaceFrame(frame: unknown): void;
  refreshSessions(): Promise<void>;
  handle(message: Record<string, unknown>, viewId: string): Promise<void>;
  adoptClient(client: unknown): void;
  archiveSession(sessionId: string): Promise<void>;
  unarchiveSession(sessionId: string): Promise<void>;
}

interface Harness {
  c: Internals;
  client: ReturnType<typeof fakeClient>;
  state: ReturnType<typeof fakeMemento>;
  frames: { target: string; frame: Record<string, unknown> }[];
}

async function setup(
  seed: Row[],
  options: { workspaces?: WorkspaceRow[]; archived?: string[]; state?: Record<string, unknown> } = {},
): Promise<Harness> {
  const state = fakeMemento(options.state);
  const workspaceState = fakeMemento();
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    state as never,
    workspaceState as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: { target: string; frame: Record<string, unknown> }[] = [];
  (
    controller as unknown as {
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
    }
  ).subscribe((target, frame) => frames.push({ target, frame }));
  const c = controller as unknown as Internals;
  const client = fakeClient(seed);
  c.client = client;
  c.connection = "connected";
  c.target = { kind: "internal", mayStart: false };
  c.workspaces = (options.workspaces ?? []).map((item) => ({
    ...item,
    sessionIds: [...item.sessionIds],
  }));
  c.archivedSessionIds = new Set(options.archived ?? []);
  c.bindView("v1");
  await c.refreshSessions();
  return { c, client, state, frames };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function resetReports(): void {
  resetWarnings();
  nativeErrors.length = 0;
}

// 客户端只递 workspaceId，请求体只有 request.workspaceId。
{
  const calls: unknown[] = [];
  const receiver = { request: async (...args: unknown[]) => { calls.push(args); } } as unknown as DshClient;
  await DshClient.prototype.archiveAllSessions.call(receiver, WS_A);
  assert.deepStrictEqual(calls, [["workspace/archiveAllSessions", { request: { workspaceId: WS_A } }]]);
}

// ---------- 一、选中集 = 同一工作区全部未归档会话：一次 archiveAllSessions ----------
{
  resetReports();
  const h = await setup(
    [row("a1", CWD_A), row("a2", CWD_A), row("a3", CWD_A), row("b1", CWD_B)],
    {
      workspaces: [
        { workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2", "a3"] },
        { workspaceId: WS_B, path: CWD_B, sessionIds: ["b1"] },
      ],
      archived: ["a3"],
      state: { "unread:a1": true, "unread:a2": true, "unread:b1": true },
    },
  );
  h.c.unreadSessionIds.add("a1");
  h.c.unreadSessionIds.add("a2");
  h.c.unreadSessionIds.add("b1");
  h.c.leftGeneratingSessionIds.add("a1");
  h.c.subagentRunning.set("a2", true);
  h.c.subagentActivityAt.set("a2", 100);
  h.c.subagentSettlementsPending.add("a2");
  h.c.subagentIndex.set("a2", { parent: "a1" });
  const listBefore = h.client.listCalls;
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [WS_A], "覆盖同一工作区全部未归档会话时只发一次批量归档");
  assert.deepStrictEqual(h.client.archiveCalls, [], "不退回逐条归档");
  assert.deepStrictEqual([...h.c.archivedSessionIds].sort(), ["a1", "a2", "a3"], "选中项进入本地归档集合，原已归档项保留");
  assert.deepStrictEqual(h.c.archivedSessionIds.has("b1"), false, "无关工作区的会话不受影响");
  assert.strictEqual(h.c.unreadSessionIds.has("a1"), false, "归档清掉选中项的未读集合");
  assert.strictEqual(h.c.unreadSessionIds.has("a2"), false);
  assert.strictEqual(h.state.map.has("unread:a1"), false, "未读持久键同步删除");
  assert.strictEqual(h.c.unreadSessionIds.has("b1"), true, "无关会话未读保留");
  assert.strictEqual(h.c.leftGeneratingSessionIds.has("a1"), false, "离开标记清理");
  assert.strictEqual(h.c.subagentRunning.has("a2"), false, "子代理运行状态清理");
  assert.strictEqual(h.c.subagentActivityAt.has("a2"), false, "子代理排序时间清理");
  assert.strictEqual(h.c.subagentSettlementsPending.has("a2"), false, "子代理待收尾证据清理");
  assert.strictEqual(h.c.subagentIndex.has("a2"), false, "子代理血缘索引清理");
  assert.strictEqual(h.client.listCalls, listBefore, "兜底刷新在 500ms 后才发");
  await sleep(620);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "批量归档成功只补一次列表刷新");
  assert.strictEqual(nativeErrors.length, 0, "成功不报错");
  console.log("  整工作区一次归档与本地清理 ✓");
}

// ---------- 二、只选一部分 / 跨工作区 / 未分组 / 同目录多工作区：逐条回退 ----------
{
  resetReports();
  const h = await setup(
    [row("a1", CWD_A), row("a2", CWD_A), row("b1", CWD_B), row("loose", CWD_A)],
    {
      workspaces: [
        { workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] },
        { workspaceId: WS_B, path: CWD_B, sessionIds: ["b1"] },
      ],
    },
  );
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [], "只选工作区一部分时不能整工作区归档");
  assert.deepStrictEqual(h.client.archiveCalls, ["a1"], "只归档选中的那一条");
  assert.strictEqual(h.c.archivedSessionIds.has("a2"), false, "未选中的同工作区会话保持未归档");

  h.client.archiveCalls.length = 0;
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a2", "b1"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [], "跨工作区不整工作区归档");
  assert.deepStrictEqual(h.client.archiveCalls.sort(), ["a2", "b1"], "跨工作区的选中项逐条发出");

  h.client.archiveCalls.length = 0;
  await h.c.handle({ type: "archiveSessions", sessionIds: ["loose"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [], "未分组会话不整工作区归档");
  assert.deepStrictEqual(h.client.archiveCalls, ["loose"]);

  // 同一目录可以是多个工作区的起点；选中集必须由唯一工作区记账。
  const sameDir = await setup(
    [row("a1", CWD_A), row("a2", CWD_A)],
    {
      workspaces: [
        { workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] },
        { workspaceId: WS_B, path: CWD_A, sessionIds: ["a2"] },
      ],
    },
  );
  await sameDir.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
  assert.deepStrictEqual(sameDir.client.archiveAllCalls, [], "同目录的两个工作区不能合成一次批量归档");
  assert.deepStrictEqual(sameDir.client.archiveCalls.sort(), ["a1", "a2"]);
  console.log("  非整工作区选择逐条回退 ✓");
}

// ---------- 三、坏请求形状与重复项 ----------
{
  resetReports();
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }],
  });
  await h.c.handle({ type: "archiveSessions", sessionIds: [] }, "v1");
  await h.c.handle({ type: "archiveSessions", sessionIds: "a1" }, "v1");
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", 7] }, "v1");
  assert.deepStrictEqual(h.client.calls.filter((call) => call.startsWith("archive")), [], "空 / 非数组 / 非字符串成员整条拒绝");
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a1"] }, "v1");
  assert.deepStrictEqual(h.client.archiveCalls, ["a1"], "重复 id 去重后只归档一次");
  console.log("  坏形状拒绝与重复项去重 ✓");
}

// ---------- 四、旧服务端缺端点：记住并逐条回退；新连接重新协商 ----------
{
  resetReports();
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A), row("b1", CWD_B)], {
    workspaces: [
      { workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] },
      { workspaceId: WS_B, path: CWD_B, sessionIds: ["b1"] },
    ],
  });
  h.client.setArchiveAll(async () => {
    throw new Error("workspace/archiveAllSessions 失败：HTTP 404");
  });
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [WS_A], "首次尝试批量端点");
  assert.deepStrictEqual(h.client.archiveCalls.sort(), ["a1", "a2"], "缺路由后逐条归档");
  assert.deepStrictEqual([...h.c.archivedSessionIds].sort(), ["a1", "a2"], "逐条成功后本地集合完整");
  assert.strictEqual(nativeErrors.length, 0, "缺端点不当作错误提示");
  assert.strictEqual(h.c.archiveAllSessionsAvailable, false, "缺路由的肯定证据在当前连接记住");
  h.client.archiveCalls.length = 0;
  await h.c.handle({ type: "archiveSessions", sessionIds: ["b1"] }, "v1");
  assert.deepStrictEqual(h.client.archiveAllCalls, [WS_A], "同一连接不再试探批量端点");
  assert.deepStrictEqual(h.client.archiveCalls, ["b1"], "后续整工作区选择也直接逐条");

  const next = fakeClient([row("a1", CWD_A), row("a2", CWD_A)]);
  h.c.adoptClient(next as never);
  h.c.connection = "connected";
  h.c.workspaces = [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }];
  h.c.archivedSessionIds = new Set();
  await h.c.refreshSessions();
  assert.strictEqual(h.c.archiveAllSessionsAvailable, undefined, "换客户端后回到未知");
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
  assert.deepStrictEqual(next.archiveAllCalls, [WS_A], "新连接重新尝试批量端点");
  assert.deepStrictEqual(next.archiveCalls, [], "新版成功后不再逐条");
  console.log("  缺端点回退记忆与换连接重试 ✓");
}

// ---------- 五、服务端写前拒绝：sessions-active / workspace-not-found 逐条回退；其他错误不重发 ----------
{
  resetReports();
  for (const code of ["workspace/sessions-active", "workspace/not-found"]) {
    const h = await setup([row("a1", CWD_A), row("a2", CWD_A)], {
      workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }],
    });
    h.client.setArchiveAll(async () => {
      throw new DshApiError(code, "refused before write");
    });
    await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
    assert.strictEqual(h.client.archiveAllCalls.length, 1, `${code}: 批量端点只调用一次`);
    assert.deepStrictEqual(h.client.archiveCalls.sort(), ["a1", "a2"], `${code}: 写前拒绝后逐条归档`);
    assert.strictEqual(nativeErrors.length, 0, `${code}: 不当作失败提示`);
    assert.notStrictEqual(h.c.archiveAllSessionsAvailable, false, `${code}: 不关闭批量端点`);
  }
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }],
  });
  resetReports();
  h.client.setArchiveAll(async () => {
    throw new Error("storage exploded");
  });
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1", "a2"] }, "v1");
  assert.strictEqual(h.client.archiveAllCalls.length, 1);
  assert.deepStrictEqual(h.client.archiveCalls, [], "结果未知的失败不得逐条重发");
  assert.strictEqual(h.c.archivedSessionIds.size, 0, "失败不改本地归档集合");
  assert.ok(nativeErrors.some((line) => line.startsWith("Failed to archive the session")), "其他失败报归档错误");
  console.log("  写前拒绝回退与其他失败不重发 ✓");
}

// ---------- 六、换连接：迟到的批量回执不改新连接 ----------
{
  resetReports();
  const h = await setup([row("a1", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] }],
  });
  const pendingResult = deferred<unknown>();
  h.client.setArchiveAll(() => pendingResult.promise);
  const pending = h.c.handle({ type: "archiveSessions", sessionIds: ["a1"] }, "v1");
  await tick();
  assert.strictEqual(h.client.archiveAllCalls.length, 1, "前置：旧连接已发出批量请求");
  const next = fakeClient([row("a1", CWD_A)]);
  h.c.adoptClient(next as never);
  h.c.connection = "connected";
  h.c.workspaces = [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] }];
  h.c.archivedSessionIds = new Set();
  await h.c.refreshSessions();
  pendingResult.resolve({ archivedSessionIds: ["a1"], newlyArchivedSessionIds: ["a1"] });
  await pending;
  assert.strictEqual(h.c.archivedSessionIds.has("a1"), false, "迟到成功不得写新连接归档集合");
  assert.deepStrictEqual(next.archiveCalls, [], "迟到成功不转发给新连接");
  assert.strictEqual(nativeErrors.length, 0, "迟到成功不报错");
  console.log("  换连接迟到回执隔离 ✓");
}

// ---------- 七、归档 / 恢复后的兜底刷新在同一批内合并 ----------
{
  resetReports();
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }],
  });
  const listBefore = h.client.listCalls;
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a1"] }, "v1");
  await h.c.handle({ type: "archiveSessions", sessionIds: ["a2"] }, "v1");
  await h.c.unarchiveSession("a1");
  assert.strictEqual(h.client.listCalls, listBefore, "合并后的刷新尚未到期");
  await sleep(620);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "多次归档 / 恢复只补一次 session/list");
  console.log("  归档刷新合并为一次 ✓");
}

const sessionListFrames = (h: Harness): number =>
  h.frames.filter(({ frame }) => frame.type === "sessions").length;

// ---------- 八、批量恢复归档：逐条 RPC、整批一次广播与兜底刷新 ----------
{
  resetReports();
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2"] }],
    archived: ["a1", "a2"],
  });
  await tick();
  const framesBefore = sessionListFrames(h);
  const listBefore = h.client.listCalls;
  const gates = new Map<string, () => void>();
  h.client.setUnarchive((sessionId) => new Promise((resolve) => {
    gates.set(sessionId, () => resolve({ archivedSessionIds: [] }));
  }));
  const pending = h.c.handle({ type: "unarchiveSessions", sessionIds: ["a1", "a2", "a1"] }, "v1");
  await tick();
  assert.deepStrictEqual([...gates.keys()].sort(), ["a1", "a2"], "去重后逐条调用官方恢复端点");
  h.c.onWorkspaceFrame({ type: "archived", archivedSessionIds: ["a2"] });
  h.c.onWorkspaceFrame({ type: "archived", archivedSessionIds: [] });
  await tick();
  assert.strictEqual(sessionListFrames(h), framesBefore, "批量恢复在途：归档帧只更新账本，不逐帧广播");
  assert.strictEqual(h.c.archivedSessionIds.size, 0, "前置：权威归档集合同步到空");
  gates.get("a1")!();
  gates.get("a2")!();
  await pending;
  await tick();
  assert.strictEqual(sessionListFrames(h), framesBefore + 1, "收批后只重发一次会话列表");
  assert.deepStrictEqual([...h.c.archivedSessionIds], [], "本地归档集合保持为空");
  assert.strictEqual(h.client.listCalls, listBefore, "兜底刷新尚未到期");
  await sleep(620);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "整批只补一次 session/list");
  console.log("  批量恢复：逐条 RPC、整批一次广播与兜底刷新 ✓");
}

// 部分失败：成功项退掉、失败项保留，仍只在收批后广播一次并报失败。
{
  resetReports();
  const h = await setup([row("a1", CWD_A), row("a2", CWD_A), row("a3", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1", "a2", "a3"] }],
    archived: ["a1", "a2", "a3"],
  });
  await tick();
  const framesBefore = sessionListFrames(h);
  const listBefore = h.client.listCalls;
  h.client.setUnarchive(async (sessionId) => {
    if (sessionId === "a2") throw new Error("restore failed");
    return { archivedSessionIds: [] };
  });
  await h.c.handle({ type: "unarchiveSessions", sessionIds: ["a1", "a2", "a3"] }, "v1");
  assert.deepStrictEqual([...h.c.archivedSessionIds], ["a2"], "成功项退出归档集合，失败项保留");
  assert.strictEqual(
    nativeErrors.filter((line) => line.startsWith("Failed to restore the session")).length,
    1,
    "失败项各报一次恢复失败",
  );
  assert.strictEqual(sessionListFrames(h), framesBefore + 1, "部分失败也只在收批后广播一次");
  await sleep(620);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "部分失败整批只补一次 session/list");
  console.log("  批量恢复部分失败：成功项生效、失败项保留、只广播一次 ✓");
}

// 请求形状校验：空集与坏成员整条拒绝，不发 RPC、不改归档账本。
{
  resetReports();
  const h = await setup([row("a1", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] }],
    archived: ["a1"],
  });
  await tick();
  const framesBefore = sessionListFrames(h);
  await h.c.handle({ type: "unarchiveSessions", sessionIds: [] }, "v1");
  await h.c.handle({ type: "unarchiveSessions", sessionIds: "a1" }, "v1");
  await h.c.handle({ type: "unarchiveSessions", sessionIds: ["a1", 7] }, "v1");
  await h.c.handle({ type: "unarchiveSessions", sessionIds: ["   "] }, "v1");
  assert.strictEqual(h.client.unarchiveCalls.length, 0, "空集与坏形状不发恢复请求");
  assert.strictEqual(h.c.archivedSessionIds.has("a1"), true, "坏形状不改本地归档集合");
  assert.strictEqual(sessionListFrames(h), framesBefore, "坏形状不广播列表");
  console.log("  批量恢复请求形状：空集 / 坏成员整条拒绝 ✓");
}

// 换连接：迟到的批量恢复回执不写新连接的归档集合，也不安排新连接的刷新。
{
  resetReports();
  const h = await setup([row("a1", CWD_A)], {
    workspaces: [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] }],
    archived: ["a1"],
  });
  await tick();
  const gate = deferred<unknown>();
  h.client.setUnarchive(() => gate.promise);
  const pending = h.c.handle({ type: "unarchiveSessions", sessionIds: ["a1"] }, "v1");
  await tick();
  const next = fakeClient([row("a1", CWD_A)]);
  h.c.adoptClient(next as never);
  h.c.connection = "connected";
  h.c.workspaces = [{ workspaceId: WS_A, path: CWD_A, sessionIds: ["a1"] }];
  h.c.archivedSessionIds = new Set(["a1"]);
  await h.c.refreshSessions();
  const nextListBefore = next.listCalls;
  gate.resolve({ archivedSessionIds: [] });
  await pending;
  await sleep(620);
  assert.strictEqual(h.c.archivedSessionIds.has("a1"), true, "迟到成功不得写新连接的归档集合");
  assert.deepStrictEqual(next.unarchiveCalls, [], "迟到成功不转发给新连接");
  assert.strictEqual(next.listCalls, nextListBefore, "迟到成功不安排新连接的兜底刷新");
  assert.strictEqual(nativeErrors.length, 0, "迟到成功不报错");
  console.log("  批量恢复换连接：迟到回执隔离 ✓");
}

console.log("sessionArchive.test: ok");
