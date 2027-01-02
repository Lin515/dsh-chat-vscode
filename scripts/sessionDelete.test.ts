/**
 * 会话永久删除与列表增删事件的宿主回归（真 `ChatController`，offline stub）。
 *
 * 覆盖官方 `workspace/deleteSession`（DSH 0.4.1-alpha.2 起）与旧版本机删除的分流：
 * 1. 能力来自完整 `workspace/follow` 基线的 `capabilities.sessionDelete`：`server` / `none`；
 *    没有能力字段且连接是本窗口内部 / 桌面端后台才算旧版 `local`，外部连接即使是回环也拒绝；
 *    未收到基线的未知代际同样拒绝，不猜旧版；
 * 2. 官方成功回包只在首项是请求会话 id 时采信，并按整份 `deletedSessionIds` 清理列表、
 *    收藏、未读、通知与子代理账本；坏形状 / 首项不符整份拒绝并拉权威列表；
 * 3. `session/not-found` 只清理请求目标；busy / failed / 不支持只提示并拉权威列表；
 * 4. 换连接后迟到的成功 / 失败回执不得改动新连接；
 * 5. `api-session/added` / `api-session/removed` 只在 `server` / `none` 生效；旧版与未知代际
 *    整条忽略；新版移除清理已知会话的终结状态，但不写跨连接的删除黑名单；
 * 6. 同一会话连点删除只发一次请求；旧版本机删除只在自建临时目录上验证，不扫真实会话。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、无 token）。
 */
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DshApiError, DshClient } from "../src/dsh/client";
import { loadBookmarks, writeBookmark } from "../src/dsh/bookmarkStore";
import type { Attachment } from "../src/shared/chat";
import { nativeErrors, resetWarnings, warningCalls } from "./vscodeTestStub";

// 旧版本机删除会按家目录拼 `~/.dsh/sessions`：把家目录换到自建空目录，绝不碰真实会话。
const home = mkdtempSync(join(tmpdir(), "dsh-session-delete-home-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

process.on("unhandledRejection", (error) => {
  console.error("[sessionDelete] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");

const ROOT = "session-delete-root";
const CHILD = "session-delete-child";
const SIDE = "session-delete-side";
const FORK = "session-delete-fork";
const OTHER = "session-delete-other";
const ADDED = "session-delete-added";
const BLANK = "session-delete-blank";
/** 夹具工作目录按宿主平台算绝对路径。 */
const CWD = join(tmpdir(), "session-delete-ws");

interface Row {
  sessionId: string;
  cwd?: string;
  blank?: boolean;
  updatedAt?: number;
  running?: boolean;
  origin?: string;
  parentSessionId?: string;
  projections?: { kind: "cached" | "sequenced"; asOfSeq: number; values: Record<string, unknown> };
}

interface UploadResult {
  receiptId: string;
  file: { attachmentId: string; name: string; bytes: number };
}

type EchoEntry = { requestId: string; status: "sending" | "failed" };

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

const row = (sessionId: string, extra: Partial<Row> = {}): Row => ({
  sessionId,
  cwd: CWD,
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

const fakeServer = (externalUrl?: string) => ({
  externalUrl,
  activeBaseUrl: externalUrl,
  commandConfigured: true,
  onHeartbeat() {},
  freshToken() {
    return undefined;
  },
  dispose() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});

function fakeClient(seed: Row[]) {
  const rows = seed.map((item) => ({ ...item }));
  const calls: string[] = [];
  const deleteCalls: string[] = [];
  const uploadCalls: { sessionId: string; name: string }[] = [];
  let listCalls = 0;
  let deleteImpl: (sessionId: string) => Promise<unknown> = async (sessionId) => {
    const at = rows.findIndex((item) => item.sessionId === sessionId);
    if (at < 0) return { deletedSessionIds: [] };
    rows.splice(at, 1);
    return { deletedSessionIds: [sessionId] };
  };
  let uploadImpl = async (_sessionId: string, bytes: Uint8Array, name: string): Promise<UploadResult> => ({
    receiptId: `rcpt-${name}`,
    file: { attachmentId: `sha256:${name}`, name, bytes: bytes.byteLength },
  });
  return {
    rows,
    calls,
    deleteCalls,
    uploadCalls,
    get listCalls() {
      return listCalls;
    },
    setDelete(impl: (sessionId: string) => Promise<unknown>) {
      deleteImpl = impl;
    },
    setUpload(
      impl: (sessionId: string, bytes: Uint8Array, name: string) => Promise<UploadResult>,
    ) {
      uploadImpl = impl;
    },
    async listSessions() {
      listCalls += 1;
      calls.push("session/list");
      return { items: rows.map((item) => ({ ...item })) };
    },
    async deleteSession(sessionId: string) {
      deleteCalls.push(sessionId);
      calls.push(`delete:${sessionId}`);
      return await deleteImpl(sessionId);
    },
    async uploadFile(sessionId: string, bytes: Uint8Array, name: string) {
      uploadCalls.push({ sessionId, name });
      calls.push(`upload:${name}`);
      return await uploadImpl(sessionId, bytes, name);
    },
    async request(method: string) {
      calls.push(method);
      if (method === "commands/list") return [];
      if (method === "agentPresets/list") return { presets: [] };
      if (method === "session/projections") return { values: {} };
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
  sessionDeleteCapability: string;
  readonly sessionDeleteMode: "server" | "local" | "none" | undefined;
  sessions: { id: string; title?: string; running: boolean; blank?: boolean }[];
  historySessions: { id: string; running: boolean; blank?: boolean }[];
  deletedSessionIds: Set<string>;
  removedSessionIds: Set<string>;
  sessionCwds: Map<string, string>;
  sessionTitles: Map<string, unknown>;
  sessionPresets: Map<string, string>;
  archivedSessionIds: Set<string>;
  pendingStatuses: Map<string, boolean>;
  leftGeneratingSessionIds: Set<string>;
  subagentActivityAt: Map<string, number>;
  subagentSettlementsPending: Set<string>;
  subagentIndex: Map<string, unknown>;
  subagentSessionIds: Set<string>;
  subagentRunning: Map<string, boolean>;
  subagentTitles: Map<string, unknown>;
  unreadSessionIds: Set<string>;
  engagedSessions: Set<string>;
  viewSessions: Map<string, string | undefined>;
  notifications: {
    enqueue(input: Record<string, unknown>): unknown;
    visible(sessionId: string | undefined): { text: string }[];
    pendingCount(): number;
  };
  findSessionDir(sessionId: string): string | undefined;
  onWorkspaceFrame(frame: unknown): void;
  onEventFrame(frame: unknown): Promise<void>;
  refreshSessions(): Promise<void>;
  adoptClient(client: unknown): void;
  deleteSession(sessionId: string): Promise<void>;
  openSession(viewId: string, sessionId: string): Promise<void>;
  bindView(viewId: string): void;
  drafts: Map<string, string>;
  pendingMessages: Map<string, EchoEntry[]>;
  attachments: {
    list(key: string | undefined): readonly Attachment[];
    add(key: string, attachments: readonly Attachment[]): void;
    detach(key: string, requestId: string): readonly Attachment[] | undefined;
    release(key: string): void;
    lease(requestId: string): readonly Attachment[] | undefined;
    start(key: string, id: string, sessionId: string | undefined, source: { kind: "bytes"; bytes: Uint8Array }): void;
    releaseLease(requestId: string): void;
  };
}

interface Harness {
  c: Internals;
  client: ReturnType<typeof fakeClient>;
  frames: Captured[];
  state: ReturnType<typeof fakeMemento>;
  workspace: ReturnType<typeof fakeMemento>;
  findSessionDirCalls: number;
}

type Capability = "server" | "none" | "legacy" | "unknown";

function makeHarness(
  seed: Row[],
  options: { target?: "internal" | "external" | "desktop"; externalUrl?: string; state?: Record<string, unknown> } = {},
): Harness {
  const state = fakeMemento(options.state);
  const workspace = fakeMemento();
  const controller = new ChatController(
    fakeServer(options.externalUrl) as never,
    () => undefined,
    state as never,
    workspace as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  (
    controller as unknown as { subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown }
  ).subscribe((target, frame) => frames.push({ target, frame }));
  const c = controller as unknown as Internals;
  const client = fakeClient(seed);
  const h: Harness = { c, client, frames, state, workspace, findSessionDirCalls: 0 };
  c.client = client as never;
  c.connection = "connected";
  c.target = { kind: options.target ?? "internal", mayStart: false };
  c.findSessionDir = () => {
    h.findSessionDirCalls += 1;
    return undefined;
  };
  return h;
}

/** 通过完整 `workspace/follow` 基线建立能力；`unknown` 故意什么都不发。 */
function setCapability(h: Harness, mode: Capability): void {
  if (mode === "unknown") return;
  const value: Record<string, unknown> = { items: [], archivedSessionIds: [] };
  if (mode !== "legacy") {
    value.environments = [];
    value.capabilities = { sessionDelete: mode === "server" };
  }
  h.c.onWorkspaceFrame({ type: "baseline", value });
}

async function setup(
  seed: Row[],
  options: {
    capability?: Capability;
    target?: "internal" | "external" | "desktop";
    externalUrl?: string;
    state?: Record<string, unknown>;
  } = {},
): Promise<Harness> {
  const h = makeHarness(seed, options);
  await h.c.refreshSessions();
  setCapability(h, options.capability ?? "unknown");
  return h;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const fileAttachment = (name: string): Attachment => ({
  id: `att:${name}`,
  kind: "file",
  name,
  path: join(tmpdir(), name),
});

const echoEntry = (requestId: string, status: "sending" | "failed") => ({
  requestId,
  ts: 1,
  text: requestId,
  attachments: [],
  status,
  ...(status === "failed" ? { error: "@sendFailed:stub" } : {}),
});

/** 把某一枚草稿附件移进提交租约（模拟提交已发生、回显仍引用租约里的活条目）。 */
function leaseFor(h: Harness, key: string, requestId: string, name: string): void {
  h.c.attachments.add(key, [fileAttachment(name)]);
  assert.ok(h.c.attachments.detach(key, requestId), `${requestId}: 前置提交租约存在`);
}

function resetReports(): void {
  resetWarnings();
  nativeErrors.length = 0;
}

function idsOf(rows: { id: string }[]): string[] {
  return rows.map((item) => item.id);
}

function emit(h: Harness, event: string, args: unknown[]): Promise<void> {
  return h.c.onEventFrame({ type: "emit", event, args });
}

const addedSummary = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  sessionId,
  updatedAt: 5,
  cwd: CWD,
  running: false,
  blank: false,
  agentAvailable: true,
  ...extra,
});

async function seedUserState(h: Harness, ids: string[]): Promise<void> {
  for (const id of ids) {
    await writeBookmark(h.state as never, id, "m-1", { turn: 1, preview: id, ts: 1, addedAt: 1 });
    h.c.notifications.enqueue({ sessionId: id, level: "info", kind: "k", text: `@for:${id}` });
    h.c.unreadSessionIds.add(id);
    h.state.map.set(`unread:${id}`, true);
  }
  h.c.notifications.enqueue({ level: "info", kind: "k", text: "@shared" });
}

const busyText = "The session is still in use and cannot be deleted. Try again later.";
const unsupportedText = "This DSH server does not support deleting sessions.";
const noCapabilityText = "This connection cannot delete sessions.";

// 客户端只把目标 id 交给 Host，关联集合由 Host 决定。
{
  const calls: unknown[] = [];
  const receiver = { request: async (...args: unknown[]) => { calls.push(args); } } as unknown as DshClient;
  await DshClient.prototype.deleteSession.call(receiver, ROOT);
  assert.deepStrictEqual(calls, [["workspace/deleteSession", { request: { sessionId: ROOT } }]]);
}

for (const capability of ["server", "legacy"] as const) {
  const h = await setup([row(ROOT, { running: true })], { capability, target: "desktop" });
  assert.strictEqual(h.c.sessionDeleteMode, capability === "server" ? "server" : "local");
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.deleteCalls.length, 0, "运行中不请求删除");
  assert.strictEqual(h.findSessionDirCalls, 0, "运行中不查找本机日志");
}

// ---------- 一、官方成功：按回包首项校验并按整份 id 清理关联状态 ----------
{
  resetReports();
  const stateSeed: Record<string, unknown> = {};
  for (const id of [ROOT, CHILD, SIDE, FORK, OTHER, ADDED]) stateSeed[`unread:${id}`] = true;
  const h = await setup(
    [
      row(ROOT),
      row(CHILD, { origin: "subagent", parentSessionId: ROOT, running: true }),
      row(SIDE, { origin: "side", parentSessionId: ROOT }),
      row(FORK, { parentSessionId: ROOT }),
      row(OTHER),
      row(ADDED),
    ],
    { capability: "server", state: stateSeed },
  );
  await seedUserState(h, [ROOT, CHILD, SIDE, FORK, OTHER]);
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "前置：请求会话在列表中");
  assert.ok(h.c.subagentIndex.has(CHILD), "前置：子代理已进血缘索引");
  assert.ok(h.c.sessionCwds.has(SIDE), "前置：侧边对话有权威 cwd 账本");
  h.c.subagentActivityAt.set(CHILD, 100);
  h.c.subagentSettlementsPending.add(CHILD);
  h.client.setDelete(async () => ({ deletedSessionIds: [ROOT, CHILD, SIDE] }));
  await h.c.deleteSession(ROOT);
  assert.deepStrictEqual(h.client.deleteCalls, [ROOT], "只对请求会话发一次官方删除");
  assert.ok(!idsOf(h.c.sessions).includes(ROOT), "请求会话离开活动列表");
  assert.ok(!idsOf(h.c.historySessions).includes(ROOT), "请求会话离开历史列表");
  assert.ok(!idsOf(h.c.sessions).includes(CHILD) && !idsOf(h.c.historySessions).includes(CHILD), "关联子代理不再列为会话");
  assert.ok(!idsOf(h.c.sessions).includes(SIDE) && !idsOf(h.c.historySessions).includes(SIDE), "关联侧边对话不再列为会话");
  assert.ok(idsOf(h.c.sessions).includes(FORK) && idsOf(h.c.sessions).includes(OTHER), "未被回包列出的分支与无关会话保留");
  for (const id of [ROOT, CHILD, SIDE]) {
    assert.ok(h.c.removedSessionIds.has(id), `${id}: 本次连接内暂时隐藏`);
    assert.ok(!h.c.deletedSessionIds.has(id), `${id}: 官方删除不写持久化的本机删除黑名单`);
    assert.ok(!h.c.sessionCwds.has(id), `${id}: 权威 cwd 账本清理`);
    assert.deepStrictEqual(loadBookmarks(h.state as never, id), [], `${id}: 收藏清理`);
    assert.strictEqual(h.c.unreadSessionIds.has(id), false, `${id}: 未读集合清理`);
    assert.strictEqual(h.state.map.has(`unread:${id}`), false, `${id}: 未读持久键清理`);
    assert.deepStrictEqual(h.c.notifications.visible(id).map((item) => item.text), ["@shared"], `${id}: 只留共享通知`);
  }
  assert.ok(!h.c.subagentIndex.has(CHILD), "关联子代理血缘索引清理");
  assert.ok(!h.c.subagentActivityAt.has(CHILD), "关联子代理排序时间清理");
  assert.ok(!h.c.subagentSettlementsPending.has(CHILD), "关联子代理待收尾证据清理");
  assert.ok(!h.c.subagentSessionIds.has(CHILD), "关联子代理提及集合清理");
  assert.ok(!h.c.subagentRunning.has(CHILD), "关联子代理状态清理");
  for (const id of [FORK, OTHER]) {
    assert.strictEqual(loadBookmarks(h.state as never, id).length, 1, `${id}: 无关收藏保留`);
    assert.strictEqual(h.c.unreadSessionIds.has(id), true, `${id}: 无关未读保留`);
    assert.strictEqual(h.state.map.get(`unread:${id}`), true, `${id}: 无关未读持久键保留`);
  }
  assert.strictEqual(h.c.notifications.pendingCount(), 3, "只保留分支、无关会话与共享的三条通知");
  // 服务端权威列表不再列出后，临时隐藏标记才退掉。
  h.client.rows.splice(0, h.client.rows.length, row(FORK), row(OTHER), row(ADDED));
  await h.c.refreshSessions();
  for (const id of [ROOT, CHILD, SIDE]) {
    assert.ok(!h.c.removedSessionIds.has(id), `${id}: 权威列表确认消失后退掉临时隐藏`);
  }
  console.log("  官方成功：首项校验与请求 / 关联会话的全链路清理 ✓");
}

// ---------- 二、官方成功回包首项不是请求 id：整份拒绝并拉权威列表 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(CHILD, { origin: "subagent", parentSessionId: ROOT }), row(FORK)], { capability: "server" });
  await seedUserState(h, [ROOT, CHILD, FORK]);
  h.client.setDelete(async () => ({ deletedSessionIds: [CHILD, ROOT] }));
  const listBefore = h.client.listCalls;
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "首项不符要拉权威列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "不得把请求会话当作已删");
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "不得按坏回包推断其他会话");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "不得清掉请求会话的收藏");
  assert.strictEqual(h.c.notifications.pendingCount(), 4, "不得收掉任何会话的通知");
  assert.ok(!h.c.removedSessionIds.has(ROOT), "不得记入临时隐藏");
  assert.ok(!h.c.deletedSessionIds.has(ROOT), "不得写持久删除集合");
  assert.ok(nativeErrors.some((line) => line.includes("invalid workspace/deleteSession response")), "坏回包要报删除失败");
  assert.strictEqual(warningCalls.length, 0, "坏回包不当作 busy / 不支持");
  console.log("  官方成功首项不是请求 id：整份拒绝并刷新 ✓");
}

// ---------- 三、坏回包矩阵：缺字段 / 非数组 / 空集合 / 重复 / 坏成员 / 缺请求 id ----------
{
  const badResponses: { name: string; value: unknown }[] = [
    { name: "undefined", value: undefined },
    { name: "null", value: null },
    { name: "非对象", value: "deleted" },
    { name: "缺字段", value: {} },
    { name: "非数组", value: { deletedSessionIds: ROOT } },
    { name: "空集合", value: { deletedSessionIds: [] } },
    { name: "重复 id", value: { deletedSessionIds: [ROOT, ROOT] } },
    { name: "非字符串成员", value: { deletedSessionIds: [ROOT, 1] } },
    { name: "空字符串成员", value: { deletedSessionIds: [ROOT, ""] } },
    { name: "缺请求 id", value: { deletedSessionIds: [FORK] } },
  ];
  for (const { name, value } of badResponses) {
    resetReports();
    const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
    await seedUserState(h, [ROOT]);
    h.client.setDelete(async () => value);
    const listBefore = h.client.listCalls;
    await h.c.deleteSession(ROOT);
    assert.strictEqual(h.client.listCalls, listBefore + 1, `${name}: 坏回包拉权威列表`);
    assert.ok(h.c.sessions.some((item) => item.id === ROOT), `${name}: 不得清掉请求会话`);
    assert.ok(h.c.sessions.some((item) => item.id === FORK), `${name}: 不得清掉其他会话`);
    assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, `${name}: 不得清掉收藏`);
    assert.strictEqual(h.c.notifications.pendingCount(), 2, `${name}: 不得清掉通知`);
    assert.ok(!h.c.removedSessionIds.has(ROOT), `${name}: 不得记临时隐藏`);
    assert.ok(!h.c.deletedSessionIds.has(ROOT), `${name}: 不得写持久删除集合`);
    assert.ok(nativeErrors.some((line) => line.includes("invalid workspace/deleteSession response")), `${name}: 要报坏回包`);
    assert.strictEqual(warningCalls.length, 0, `${name}: 不当作 busy / 不支持`);
  }
  console.log("  坏回包矩阵：整份拒绝并刷新 ✓");
}

// ---------- 四、session/not-found：只清理请求目标，不推断关联会话 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(CHILD, { origin: "subagent", parentSessionId: ROOT }), row(FORK)], { capability: "server" });
  await seedUserState(h, [ROOT, CHILD, FORK]);
  h.client.setDelete(async () => {
    throw new DshApiError("session/not-found", "HTTP 404: session gone");
  });
  await h.c.deleteSession(ROOT);
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), "已消失的请求会话从列表移除");
  assert.ok(h.c.removedSessionIds.has(ROOT), "请求会话记入本连接临时隐藏");
  assert.ok(!h.c.deletedSessionIds.has(ROOT), "not-found 不写持久删除集合");
  assert.deepStrictEqual(loadBookmarks(h.state as never, ROOT), [], "请求会话的收藏清理");
  assert.strictEqual(h.c.notifications.visible(ROOT).map((item) => item.text).join(","), "@shared", "请求会话的通知清理");
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "不推断关联会话：同父分支保留");
  assert.strictEqual(loadBookmarks(h.state as never, FORK).length, 1, "不推断关联会话：分支收藏保留");
  assert.strictEqual(h.c.notifications.visible(FORK).some((item) => item.text === `@for:${FORK}`), true, "分支通知保留");
  assert.ok(h.c.sessionCwds.has(CHILD), "不推断关联会话：子代理 cwd 账本保留");
  assert.strictEqual(loadBookmarks(h.state as never, CHILD).length, 1, "不推断关联会话：子代理收藏保留");
  assert.strictEqual(h.c.notifications.visible(CHILD).some((item) => item.text === `@for:${CHILD}`), true, "子代理通知保留");
  assert.strictEqual(nativeErrors.length, 0, "not-found 不报错误");
  assert.strictEqual(warningCalls.length, 0, "not-found 不弹警告");
  console.log("  session/not-found：只清理请求目标 ✓");
}

// ---------- 五、busy / 不支持 / failed：提示并拉权威列表，不清理本地行 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
  await seedUserState(h, [ROOT]);
  h.client.setDelete(async () => {
    throw new DshApiError("workspace/session-delete-busy", "busy");
  });
  let listBefore = h.client.listCalls;
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "busy 后拉权威列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "busy 不清会话行");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "busy 不清收藏");
  assert.strictEqual(h.c.notifications.pendingCount(), 2, "busy 不清通知");
  assert.ok(!h.c.removedSessionIds.has(ROOT) && !h.c.deletedSessionIds.has(ROOT), "busy 不记任何删除标记");
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [busyText], "busy 只给一条明确警告");
  assert.strictEqual(nativeErrors.length, 0, "busy 不走错误提示");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  h.client.setDelete(async () => {
    throw new DshApiError("session/delete-unsupported", "unsupported");
  });
  const listBefore = h.client.listCalls;
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "不支持后拉权威列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "不支持不清会话行");
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [unsupportedText], "不支持给明确警告");
  assert.strictEqual(nativeErrors.length, 0, "不支持不走错误提示");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  await seedUserState(h, [ROOT]);
  h.client.setDelete(async () => {
    throw new DshApiError("workspace/session-delete-failed", "partially failed", { remainingSessionIds: [ROOT] });
  });
  const listBefore = h.client.listCalls;
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.listCalls, listBefore + 1, "failed 后拉权威列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "failed 不按剩余 id 推断删除集合");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "failed 不清收藏");
  assert.strictEqual(h.c.notifications.pendingCount(), 2, "failed 不清通知");
  assert.ok(!h.c.removedSessionIds.has(ROOT) && !h.c.deletedSessionIds.has(ROOT), "failed 不记删除标记");
  assert.strictEqual(warningCalls.length, 0, "failed 不当作 busy");
  assert.ok(nativeErrors.some((line) => line.startsWith("Failed to delete the session")), "failed 报删除失败");
  console.log("  busy / 不支持 / failed：只提示并刷新 ✓");
}

// ---------- 六、换连接：旧连接的迟到成功 / 失败回执都不得改动新连接 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
  await seedUserState(h, [ROOT]);
  let settle!: (value: unknown) => void;
  h.client.setDelete(() => new Promise((resolve) => { settle = resolve; }));
  const pending = h.c.deleteSession(ROOT);
  await tick();
  assert.strictEqual(h.client.deleteCalls.length, 1, "前置：旧连接已发出删除请求");
  const next = fakeClient([row(ROOT), row(FORK)]);
  h.c.adoptClient(next as never);
  assert.strictEqual(h.c.sessionDeleteMode, undefined, "换连接后删除能力回到未知");
  await h.c.refreshSessions();
  settle({ deletedSessionIds: [ROOT] });
  await pending;
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "旧连接迟到的成功不得清掉新连接的会话");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "旧连接迟到的成功不得清掉新连接收藏");
  assert.strictEqual(h.c.notifications.pendingCount(), 2, "旧连接迟到的成功不得清掉通知");
  assert.ok(!h.c.removedSessionIds.has(ROOT) && !h.c.deletedSessionIds.has(ROOT), "旧连接迟到成功不得记删除标记");
  assert.strictEqual(next.deleteCalls.length, 0, "旧回执不被转发给新连接");
  assert.strictEqual(nativeErrors.length, 0, "迟到成功不报错");
}
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
  let fail!: (error: unknown) => void;
  h.client.setDelete(() => new Promise((_resolve, reject) => { fail = reject; }));
  const pending = h.c.deleteSession(ROOT);
  await tick();
  const next = fakeClient([row(ROOT), row(FORK)]);
  h.c.adoptClient(next as never);
  await h.c.refreshSessions();
  fail(new DshApiError("workspace/session-delete-busy", "late busy"));
  await pending;
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "旧连接迟到的失败不得改动新连接列表");
  assert.strictEqual(warningCalls.length, 0, "旧连接迟到的 busy 不得提示新连接");
  assert.strictEqual(nativeErrors.length, 0, "旧连接迟到的失败不得报错");
  console.log("  换连接：旧连接迟到回执隔离 ✓");
}

// ---------- 七、added / removed：只在新代际生效，旧版与未知代际全部忽略 ----------
for (const capability of ["server", "none"] as const) {
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability });
  await seedUserState(h, [ROOT]);
  await writeBookmark(h.state as never, OTHER, "m-x", { turn: 1, preview: "other", ts: 1, addedAt: 1 });
  await emit(h, "api-session/removed", [OTHER]);
  assert.strictEqual(loadBookmarks(h.state as never, OTHER).length, 1, "陌生 id 不清本地收藏");
  await h.c.onEventFrame({ type: "emit", event: "api-session/removed", args: { 0: ROOT } });
  await emit(h, "api-session/removed", [ROOT, OTHER]);
  await emit(h, "api-session/added", [addedSummary(ADDED), ROOT]);
  assert.ok(!h.c.sessions.some(item => item.id === ADDED), "非单项摘要不新增历史行");
  assert.ok(h.c.sessions.some(item => item.id === ROOT), "畸形删除广播不清会话");
  await emit(h, "api-session/added", [addedSummary(ROOT, { agentAvailable: false })]);
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "释放 Agent 不能清除持久历史收藏");
  await emit(h, "api-session/removed", [ROOT]);
  assert.strictEqual(h.c.sessionDeleteMode, capability, `${capability}: 能力模式正确`);
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), `${capability}: removed 从活动列表隐藏`);
  assert.ok(!h.c.historySessions.some((item) => item.id === ROOT), `${capability}: removed 从历史列表隐藏`);
  assert.ok(h.c.removedSessionIds.has(ROOT), `${capability}: removed 记入本连接临时隐藏`);
  assert.ok(!h.c.deletedSessionIds.has(ROOT), `${capability}: removed 不写持久删除集合`);
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 0, `${capability}: removed 清除已删会话收藏`);
  assert.strictEqual(h.c.notifications.pendingCount(), 1, `${capability}: removed 保留共享通知`);
  assert.strictEqual(h.state.map.has(`unread:${ROOT}`), false, `${capability}: removed 清理未读`);
  // 权威列表仍列出它时，临时隐藏不能提前退掉。
  await h.c.refreshSessions();
  assert.ok(h.c.removedSessionIds.has(ROOT), `${capability}: 权威列表仍列出时保留临时隐藏`);
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), `${capability}: 临时隐藏期间旧列表不把它显示回来`);
  assert.ok(!h.c.sessionCwds.has(ROOT), "旧快照不能恢复被删会话的 cwd");
  // 服务端权威列表不再列出后才退掉隐藏标记。
  h.client.rows.splice(0, h.client.rows.length, row(FORK));
  await h.c.refreshSessions();
  assert.ok(!h.c.removedSessionIds.has(ROOT), `${capability}: 权威列表确认消失后退掉隐藏`);
  // 新端 added：按官方真实的 running / blank boolean 恢复并清掉隐藏标记。
  await emit(h, "api-session/added", [addedSummary(ROOT, { running: true, blank: true })]);
  const back = h.c.sessions.find((item) => item.id === ROOT);
  assert.ok(back, `${capability}: added 恢复会话行`);
  assert.strictEqual(back?.running, true, `${capability}: added 的 running 按官方值落下列表`);
  assert.strictEqual(back?.blank, false, `${capability}: 正在运行的会话即使回包 blank=true 也不按空壳展示`);
  assert.ok(!h.c.removedSessionIds.has(ROOT), `${capability}: added 清掉临时隐藏`);
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 0, `${capability}: added 不复活已删除的收藏`);
  // 释放态的 added：agentAvailable / running / blank 都按官方 boolean 落档。
  await emit(h, "api-session/added", [addedSummary(ROOT, { running: false, blank: false, agentAvailable: false })]);
  const released = h.c.sessions.find((item) => item.id === ROOT);
  assert.strictEqual(released?.running, false, `${capability}: 释放态 added 的 running 落下`);
  assert.strictEqual(released?.blank, false, `${capability}: 释放态 added 的 blank 落下`);
  await emit(h, "api-session/added", [addedSummary(BLANK, { running: false, blank: true, agentAvailable: false })]);
  const blankShell = h.c.sessions.find((item) => item.id === BLANK);
  assert.strictEqual(blankShell?.running, false, `${capability}: 空壳 added 的 running 为 false`);
  assert.strictEqual(blankShell?.blank, true, `${capability}: 未运行的 blank=true 按空壳落下列表`);
  const missingAgent = { ...addedSummary(ADDED) } as Record<string, unknown>;
  delete missingAgent.agentAvailable;
  const malformed: { name: string; summary: Record<string, unknown> }[] = [
    { name: "缺 agentAvailable", summary: missingAgent },
    { name: "非 boolean agentAvailable", summary: addedSummary(ADDED, { agentAvailable: "true" }) },
    { name: "缺 running", summary: { ...addedSummary(ADDED), running: undefined } },
    { name: "缺 blank", summary: { ...addedSummary(ADDED), blank: undefined } },
  ];
  for (const { name, summary } of malformed) {
    await emit(h, "api-session/added", [summary]);
    assert.ok(!h.c.sessions.some((item) => item.id === ADDED), `${capability}: ${name} 的 added 整帧丢弃`);
    assert.ok(!h.c.historySessions.some((item) => item.id === ADDED), `${capability}: ${name} 的 added 不进历史`);
    assert.ok(!h.c.sessionCwds.has(ADDED), `${capability}: ${name} 的 added 不写 cwd 账本`);
  }
}
console.log("  server / none：removed 隐藏与 added 恢复 ✓");

// ---------- 七a、在途列表与 added 竞态：旧快照不得盖掉新建 / 释放摘要 ----------
/** 只挂起这一次刷新；下一次仍走正常列表，可独立控制多份响应的返回顺序。 */
function holdRefresh(h: Harness) {
  const gate = deferred<{ items: Row[] }>();
  const saved = h.client.listSessions;
  h.client.listSessions = () => gate.promise;
  const done = h.c.refreshSessions();
  h.client.listSessions = saved;
  return { done, resolve: (items: Row[]) => gate.resolve({ items }), reject: gate.reject };
}

{
  const viewOf = (h: Harness, id: string) => h.c.sessions.find(item => item.id === id);
  resetReports();
  const h = await setup([row(ROOT, { running: true })], { capability: "server" });
  const calls = h.client.listCalls;
  const old = holdRefresh(h);
  await emit(h, "api-session/added", [addedSummary(ADDED, {
    updatedAt: 9,
    projections: { kind: "sequenced", asOfSeq: 3, values: { title: "新会话", agentPreset: "new-preset" } },
  })]);
  await emit(h, "api-session/added", [addedSummary(ROOT, {
    updatedAt: 9,
    running: false,
    agentAvailable: false,
    projections: { kind: "cached", asOfSeq: 7, values: { title: "释放后标题", agentPreset: "released-preset" } },
  })]);
  await emit(h, "api-session/added", [addedSummary(FORK, { cwd: undefined })]);
  assert.strictEqual(h.client.listCalls, calls, "在途期间不因 added 另发列表请求");
  old.resolve([
    { ...row(ROOT, { running: true, cwd: join(CWD, "stale") }),
      projections: { kind: "sequenced", asOfSeq: 10, values: { title: "旧标题", agentPreset: "old-preset" } } },
    row(FORK),
  ]);
  await old.done;
  assert.ok(viewOf(h, ADDED), "在途列表返回后，期间新建的会话不消失");
  assert.strictEqual(viewOf(h, ADDED)?.title, "新会话", "新建会话的标题不被旧列表覆盖");
  assert.strictEqual(h.c.sessionPresets.get(ADDED), "new-preset", "新建会话的预设不被旧列表覆盖");
  assert.strictEqual(h.c.sessionCwds.get(ADDED), CWD, "新建会话的 cwd 不被旧列表抹掉");
  assert.ok(h.c.historySessions.some((item) => item.id === ADDED), "新建会话进入历史列表");
  assert.strictEqual(viewOf(h, ROOT)?.running, false, "释放态 running=false 不被旧列表的 true 覆盖");
  assert.strictEqual(viewOf(h, ROOT)?.title, "释放后标题", "释放摘要的标题不被旧列表覆盖");
  assert.strictEqual(h.c.sessionPresets.get(ROOT), "released-preset", "释放摘要的预设不被旧列表覆盖");
  assert.strictEqual(h.c.sessionCwds.get(ROOT), CWD, "释放行的 cwd 保持");
  assert.ok(viewOf(h, FORK), "缺目录摘要未能新建行时，仍采纳列表里对应的完整行");
  console.log("  在途列表：added 新建 / 释放叠加且其他行照常更新 ✓");

  // 后续权威列表仍能收敛：保护只属于那一份在途列表，不留下常驻覆盖。
  await h.c.refreshSessions();
  assert.ok(!viewOf(h, ADDED), "后续权威列表不再列出时，新建会话照常移除");
  assert.ok(!h.c.sessions.some((item) => item.id === FORK), "后续权威列表照常移除缺席行");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  const old = holdRefresh(h);
  old.resolve([row(ROOT)]);
  // 列表已经 resolve、但 refreshSessions 的续体还没跑：此刻到达的 added 仍必须受保护。
  queueMicrotask(() => { void emit(h, "api-session/added", [addedSummary(ADDED)]); });
  await old.done;
  await tick();
  assert.ok(h.c.sessions.some((item) => item.id === ADDED), "resolve 与采纳续体之间到达的 added 不丢");
  console.log("  在途列表：resolve 后、续体前的 added 仍受保护 ✓");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  const first = holdRefresh(h);
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  const second = holdRefresh(h);
  second.resolve([row(ROOT), row(FORK), row(ADDED)]);
  await second.done;
  first.resolve([row(ROOT)]);
  await first.done;
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "后发列表已采纳时，先发旧快照整份丢弃");
  assert.ok(h.c.sessions.some((item) => item.id === ADDED), "先发旧快照迟到不删已采纳的新会话");
  assert.strictEqual(h.c.sessions.filter((item) => item.id === ROOT).length, 1, "并发列表不重复生成行");
  console.log("  多份在途列表：请求水位丢弃迟到旧快照 ✓");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  const old = holdRefresh(h);
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  old.reject(new Error("list failed"));
  await old.done;
  assert.ok(h.c.sessions.some((item) => item.id === ADDED), "列表失败时在途 added 仍留在实时列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "列表失败不丢原有行");
  await h.c.refreshSessions();
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), "失败后的权威新列表仍可收敛");
  console.log("  在途列表失败：added 保留且后续列表收敛 ✓");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  const old = holdRefresh(h);
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  await emit(h, "api-session/removed", [ADDED]);
  old.resolve([row(ROOT), row(ADDED)]);
  await old.done;
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), "在途期间删除的会话不被旧快照或 added 叠回复活");
  assert.ok(!h.c.sessionCwds.has(ADDED), "被删会话的 cwd 不被旧快照恢复");
  console.log("  在途列表：删除优先于旧快照 ✓");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  const old = holdRefresh(h);
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  const next = fakeClient([row(ROOT), row(FORK)]);
  h.c.adoptClient(next as never);
  await h.c.refreshSessions();
  old.resolve([row(ROOT)]);
  await old.done;
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), "换连接后旧客户端的在途列表不把 added 带进新列表");
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "新连接的权威列表保持");
  console.log("  在途列表：换线后旧响应隔离 ✓");
}

// ---------- 七b、其他窗口删除后，本窗口停在已删会话上的视图解绑 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
  h.c.bindView("v2");
  await h.c.openSession("v2", ROOT);
  assert.strictEqual(h.c.viewSessions.get("v2"), ROOT, "前置：本窗口视图停在待删会话上");
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.deleteCalls.length, 0, "本窗口正在查看时不能发起删除");
  await emit(h, "api-session/removed", [ROOT]);
  assert.notStrictEqual(h.c.viewSessions.get("v2"), ROOT, "其他窗口删除后本窗口解绑该会话视图");
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), "解绑后该会话不在列表");
  console.log("  其他窗口删除：本窗口视图解绑 ✓");
}

for (const capability of ["legacy", "unknown"] as const) {
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability });
  await emit(h, "api-session/removed", [ROOT]);
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), `${capability}: removed 不删持久列表行`);
  assert.ok(h.c.historySessions.some((item) => item.id === ROOT), `${capability}: removed 不删历史行`);
  assert.ok(!h.c.removedSessionIds.has(ROOT), `${capability}: removed 不记临时隐藏`);
  await emit(h, "api-session/added", [addedSummary(ROOT, { running: true, blank: true })]);
  const existing = h.c.sessions.find((item) => item.id === ROOT);
  assert.ok(existing, `${capability}: added 不丢已有行`);
  assert.strictEqual(existing?.running, false, `${capability}: added 不改已有行的 running`);
  assert.strictEqual(existing?.blank, false, `${capability}: added 不改已有行的 blank`);
  await emit(h, "api-session/added", [addedSummary(ADDED, { running: true })]);
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), `${capability}: added 不新增持久列表行`);
  assert.ok(!h.c.historySessions.some((item) => item.id === ADDED), `${capability}: added 不新增历史行`);
  assert.ok(!h.c.sessionCwds.has(ADDED), `${capability}: added 不写 cwd 账本`);
}
console.log("  legacy / unknown：added 与 removed 整条忽略 ✓");

// ---------- 八、能力分流：unknown / none / legacy 外部回环都不删本机日志 ----------
// 同一条工作区流不会中途变成旧版，替换帧缺字段不能授予本机删除权限。
for (const capability of ["server", "none", "unknown"] as const) {
  const h = await setup([row(ROOT)], { capability, target: "internal" });
  h.c.onWorkspaceFrame({ type: "replace", value: { items: [], archivedSessionIds: [], environments: [] } });
  assert.strictEqual(h.c.sessionDeleteMode, undefined, `${capability}: 缺能力的替换帧不能降级本机删除`);
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.findSessionDirCalls, 0);
  assert.strictEqual(h.client.deleteCalls.length, 0);
}
for (const value of [
  { items: [] },
  { items: [], archivedSessionIds: [null] },
  { items: [{ workspaceId: "ws" }], archivedSessionIds: [] },
  ...["   ", "relative/workspace", "C:relative", "/work\0space"].flatMap(path => {
    const items = [{ workspaceId: "ws", path, sessionIds: [ROOT] }];
    return [
      { items, archivedSessionIds: [] },
      { items, archivedSessionIds: [], capabilities: { sessionDelete: true } },
    ];
  }),
  { items: [null], environments: [], archivedSessionIds: [], capabilities: { sessionDelete: true } },
]) {
  const h = await setup([row(ROOT)], { capability: "unknown", target: "desktop" });
  h.c.onWorkspaceFrame({ type: "baseline", value });
  assert.strictEqual(h.c.sessionDeleteMode, undefined, "残缺基线不能开启本机或官方删除");
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.findSessionDirCalls, 0);
  assert.strictEqual(h.client.deleteCalls.length, 0);
}
for (const path of [CWD, "/work/project", "C:\\work\\project", "\\\\host\\share\\project"]) {
  const h = await setup([row(ROOT)], { capability: "legacy", target: "internal" });
  const items = [{ workspaceId: "ws", path, sessionIds: [ROOT] }];
  h.c.onWorkspaceFrame({ type: "replace", value: { items, archivedSessionIds: [] } });
  assert.strictEqual(h.c.sessionDeleteMode, "local", "完整的旧版替换帧保留本机路径");
}
{
  const badCapabilities: { name: string; capabilities: unknown }[] = [
    { name: "null", capabilities: null },
    { name: "数组", capabilities: [] },
    { name: "字符串", capabilities: "server" },
    { name: "缺 sessionDelete", capabilities: {} },
    { name: "非 boolean sessionDelete", capabilities: { sessionDelete: "false" } },
    { name: "数字 sessionDelete", capabilities: { sessionDelete: 1 } },
  ];
  for (const { name, capabilities } of badCapabilities) {
    resetReports();
    const h = await setup([row(ROOT)], { capability: "server", target: "internal" });
    h.c.onWorkspaceFrame({
      type: "replace",
      value: { items: [], environments: [], archivedSessionIds: [], capabilities },
    });
    assert.strictEqual(h.c.sessionDeleteMode, undefined, `${name}: 坏 capabilities 视 unknown`);
    await h.c.deleteSession(ROOT);
    assert.deepStrictEqual(warningCalls.map((call) => call.message), [noCapabilityText], `${name}: 明确拒绝删除`);
    assert.strictEqual(h.client.deleteCalls.length, 0, `${name}: 不得发官方删除请求`);
    assert.strictEqual(h.findSessionDirCalls, 0, `${name}: 不得回退本机删除`);
    assert.ok(h.c.sessions.some((item) => item.id === ROOT), `${name}: 不清列表行`);
  }
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "unknown", target: "internal" });
  h.c.onWorkspaceFrame({ type: "baseline", value: { capabilities: { sessionDelete: true } } });
  assert.strictEqual(h.c.sessionDeleteMode, undefined, "缺 items 的坏完整帧视 unknown");
  await h.c.deleteSession(ROOT);
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [noCapabilityText], "坏完整帧明确拒绝删除");
  assert.strictEqual(h.client.deleteCalls.length, 0, "坏完整帧不得发官方删除请求");
  assert.strictEqual(h.findSessionDirCalls, 0, "坏完整帧不得回退本机删除");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "坏完整帧不清列表行");
}
{
  resetReports();
  const dir = join(home, "sessions", "ws", ROOT);
  mkdirSync(dir, { recursive: true });
  const h = await setup([row(ROOT)], { capability: "unknown", target: "internal" });
  await writeBookmark(h.state as never, ROOT, "m-1", { turn: 1, preview: "x", ts: 1, addedAt: 1 });
  h.c.findSessionDir = () => {
    h.findSessionDirCalls += 1;
    return dir;
  };
  assert.strictEqual(h.c.sessionDeleteMode, undefined, "未收到基线时模式未知");
  await h.c.deleteSession(ROOT);
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [noCapabilityText], "未知代际明确拒绝删除");
  assert.strictEqual(h.findSessionDirCalls, 0, "未知代际不得查找本机日志目录");
  assert.strictEqual(h.client.deleteCalls.length, 0, "未知代际不得猜测官方删除请求");
  assert.strictEqual(existsSync(dir), true, "未知代际不得删本机日志目录");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "未知代际不清列表行");
  assert.ok(!h.c.deletedSessionIds.has(ROOT), "未知代际不写持久删除集合");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "未知代际不清收藏");
}
{
  resetReports();
  const dir = join(home, "sessions", "ws", ROOT);
  mkdirSync(dir, { recursive: true });
  const h = await setup([row(ROOT)], { capability: "legacy", target: "external", externalUrl: "http://127.0.0.1:41001" });
  await writeBookmark(h.state as never, ROOT, "m-1", { turn: 1, preview: "x", ts: 1, addedAt: 1 });
  h.c.findSessionDir = () => {
    h.findSessionDirCalls += 1;
    return dir;
  };
  assert.strictEqual(h.c.sessionDeleteMode, "none", "旧版外部回环连接不具备本机删除能力");
  await h.c.deleteSession(ROOT);
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [noCapabilityText], "旧版外部回环明确拒绝删除");
  assert.strictEqual(h.findSessionDirCalls, 0, "旧版外部回环不得查找本机日志目录");
  assert.strictEqual(h.client.deleteCalls.length, 0, "旧版外部回环不得发官方删除请求");
  assert.strictEqual(existsSync(dir), true, "旧版外部回环不得删本机日志目录");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "旧版外部回环不清列表行");
  assert.ok(!h.c.deletedSessionIds.has(ROOT), "旧版外部回环不写持久删除集合");
  assert.strictEqual(loadBookmarks(h.state as never, ROOT).length, 1, "旧版外部回环不清收藏");
  // 旧版 / 未知代际连列表增删事件也全部忽略，避免外部 Host 借 removed 移除本机持久数据。
  await emit(h, "api-session/removed", [ROOT]);
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "旧版外部回环忽略 removed");
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), "旧版外部回环忽略 added");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "none", target: "internal" });
  assert.strictEqual(h.c.sessionDeleteMode, "none", "能力声明 false 时为 none");
  await h.c.deleteSession(ROOT);
  assert.deepStrictEqual(warningCalls.map((call) => call.message), [noCapabilityText], "none 明确拒绝删除");
  assert.strictEqual(h.client.deleteCalls.length, 0, "none 不得发官方删除请求");
  assert.strictEqual(h.findSessionDirCalls, 0, "none 不得回退本机删除");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "none 不清列表行");
}
console.log("  unknown / none / legacy 外部回环：拒绝删除且不碰本机日志 ✓");

// ---------- 九、旧版本机删除仍只在本窗口内部连接上操作自建临时目录 ----------
{
  resetReports();
  const dir = join(home, "sessions", "ws", ROOT);
  mkdirSync(dir, { recursive: true });
  const h = await setup([row(ROOT), row(FORK)], { capability: "legacy", target: "internal" });
  await writeBookmark(h.state as never, ROOT, "m-1", { turn: 1, preview: "x", ts: 1, addedAt: 1 });
  await writeBookmark(h.state as never, FORK, "m-1", { turn: 1, preview: "y", ts: 1, addedAt: 1 });
  h.c.findSessionDir = (sessionId: string) => {
    h.findSessionDirCalls += 1;
    return sessionId === ROOT ? dir : undefined;
  };
  assert.strictEqual(h.c.sessionDeleteMode, "local", "旧版本窗口内部连接保留本机安全删除路径");
  await h.c.deleteSession(ROOT);
  assert.strictEqual(existsSync(dir), false, "旧版本机路径删除自建临时日志目录");
  assert.strictEqual(h.client.deleteCalls.length, 0, "旧版本机路径不发官方删除请求");
  assert.ok(h.c.deletedSessionIds.has(ROOT), "旧版本机路径写持久删除集合");
  assert.ok(!h.c.removedSessionIds.has(ROOT), "旧版本机路径不写仅本连接隐藏集合");
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), "旧版本机路径清理活动列表");
  assert.deepStrictEqual(loadBookmarks(h.state as never, ROOT), [], "旧版本机路径清理收藏");
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "旧版本机路径不动其他会话");
  assert.strictEqual(loadBookmarks(h.state as never, FORK).length, 1, "旧版本机路径不动其他收藏");
  // 旧版内部连接上的 removed / added 同样忽略，列表行只由权威刷新维护。
  await emit(h, "api-session/removed", [FORK]);
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "旧版内部连接忽略 removed");
  await emit(h, "api-session/added", [addedSummary(ADDED)]);
  assert.ok(!h.c.sessions.some((item) => item.id === ADDED), "旧版内部连接忽略 added");
  // 本机只删了磁盘记录，旧服务进程仍把会话列在内存中的完整列表里。
  assert.ok(h.client.rows.some(item => item.sessionId === ROOT));
  await h.c.refreshSessions();
  assert.ok(!h.c.sessionCwds.has(ROOT), "旧版列表不得重建已删目录账本");
  assert.ok(h.c.sessionCwds.has(FORK), "未删会话仍按列表更新");
  console.log("  旧版本机删除：临时目录清理与事件忽略 ✓");
}

// ---------- 十、同一会话连点只发一次请求 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "server" });
  const gates: { resolve: (value: unknown) => void }[] = [];
  h.client.setDelete(() => new Promise((resolve) => { gates.push({ resolve }); }));
  const first = h.c.deleteSession(ROOT);
  const second = h.c.deleteSession(ROOT);
  await tick();
  for (const gate of gates) gate.resolve({ deletedSessionIds: [ROOT] });
  await Promise.all([first, second]);
  assert.strictEqual(h.client.deleteCalls.length, 1, "同一会话连点只发一次删除请求");
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), "请求完成后会话离开列表");
  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.client.deleteCalls.length, 1, "成功后再点已不存在的会话也不重复请求");
  console.log("  同会话连点：只发一次请求 ✓");
}

// ---------- 十一、删除会话键上的草稿 / 附件 / 已终结回显租约，保留在飞提交与其它会话 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER)], { capability: "server" });
  h.c.drafts.set(ROOT, "删除会话键上的残留草稿");
  h.c.drafts.set(OTHER, "未删会话草稿");
  leaseFor(h, ROOT, "echo-failed", "failed.txt");
  leaseFor(h, ROOT, "echo-sending", "sending.txt");
  h.c.pendingMessages.set(ROOT, [
    echoEntry("echo-failed", "failed"),
    echoEntry("echo-sending", "sending"),
  ]);
  h.c.attachments.add(ROOT, [fileAttachment("draft.txt")]);
  leaseFor(h, OTHER, "echo-other", "other-failed.txt");
  h.c.pendingMessages.set(OTHER, [echoEntry("echo-other", "failed")]);
  h.c.attachments.add(OTHER, [fileAttachment("other-draft.txt")]);

  const gate = deferred<UploadResult>();
  h.client.setUpload(() => gate.promise);
  h.c.attachments.add(ROOT, [fileAttachment("late.txt")]);
  h.c.attachments.start(ROOT, "att:late.txt", ROOT, { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) });
  await tick();
  assert.strictEqual(h.client.uploadCalls.length, 1, "前置：删除前已有一轮在飞上传");

  await h.c.deleteSession(ROOT);
  assert.strictEqual(h.c.drafts.has(ROOT), false, "删除会话键上的草稿一并清掉");
  assert.strictEqual(h.c.attachments.list(ROOT).length, 0, "删除会话键上的可见附件草稿一并释放");
  assert.strictEqual(h.c.attachments.lease("echo-failed"), undefined, "已终结失败回显的附件租约释放");
  assert.ok(h.c.attachments.lease("echo-sending"), "在飞提交的附件租约不被误释放");
  assert.deepStrictEqual(
    (h.c.pendingMessages.get(ROOT) ?? []).map((echo) => echo.requestId),
    ["echo-sending"],
    "已终结回显清掉，在飞回显保留",
  );
  assert.strictEqual(h.c.drafts.get(OTHER), "未删会话草稿", "未删会话的草稿保留");
  assert.deepStrictEqual(
    h.c.attachments.list(OTHER).map((attachment) => attachment.name),
    ["other-draft.txt"],
    "未删会话的附件草稿保留",
  );
  assert.ok(h.c.attachments.lease("echo-other"), "未删会话的失败回显租约保留");
  assert.deepStrictEqual(
    (h.c.pendingMessages.get(OTHER) ?? []).map((echo) => echo.requestId),
    ["echo-other"],
    "未删会话的回显保留",
  );

  gate.resolve({
    receiptId: "late",
    file: { attachmentId: "sha256:late.txt", name: "late.txt", bytes: 3 },
  });
  await tick();
  await tick();
  assert.strictEqual(h.c.attachments.list(ROOT).length, 0, "迟到上传不复活已删会话的附件草稿");
  assert.strictEqual(
    h.state.map.has("attachmentTarget:sha256:late.txt"),
    false,
    "迟到上传不记已删会话附件的本机目标",
  );
  console.log("  删除会话键残留：清理草稿 / 附件 / 已终结回显租约，保留在飞提交与其它会话 ✓");
}

// ---------- 十二、其他窗口删除时，已打开窗口的草稿与附件搬回窗口键 ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER)], { capability: "server" });
  h.c.bindView("v2");
  await h.c.openSession("v2", ROOT);
  assert.strictEqual(h.c.viewSessions.get("v2"), ROOT, "前置：窗口停在待删会话上");
  leaseFor(h, ROOT, "view-failed", "view-failed.txt");
  h.c.pendingMessages.set(ROOT, [echoEntry("view-failed", "failed")]);
  h.c.drafts.set(ROOT, "已打开窗口尚未发送的草稿");
  h.c.attachments.add(ROOT, [fileAttachment("moved.txt")]);

  await emit(h, "api-session/removed", [ROOT]);
  assert.notStrictEqual(h.c.viewSessions.get("v2"), ROOT, "视图解绑");
  assert.strictEqual(h.c.drafts.has(ROOT), false, "已删会话键上不留草稿副本");
  assert.strictEqual(h.c.drafts.get("v2"), "已打开窗口尚未发送的草稿", "草稿搬回窗口键并保留");
  assert.strictEqual(h.c.attachments.list(ROOT).length, 0, "已删会话键上不留附件副本");
  assert.deepStrictEqual(
    h.c.attachments.list("v2").map((attachment) => attachment.name),
    ["moved.txt"],
    "附件草稿搬回窗口键并保留",
  );
  assert.strictEqual(h.c.attachments.lease("view-failed"), undefined, "已终结回显租约释放");
  assert.strictEqual(h.c.pendingMessages.has(ROOT), false, "已终结回显随会话键清掉");
  console.log("  其他窗口删除：窗口草稿与附件搬回窗口键，不随会话键回收 ✓");
}

// ---------- 十三、旧版本机删除走公共终结清理（目录 / 预设 / 状态 / 草稿 / 回显 / 收藏） ----------
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER)], { capability: "legacy", target: "internal" });
  await seedUserState(h, [ROOT, OTHER]);
  h.c.drafts.set(ROOT, "旧版待删草稿");
  h.c.drafts.set(OTHER, "旧版未删草稿");
  leaseFor(h, ROOT, "legacy-failed", "legacy-failed.txt");
  leaseFor(h, ROOT, "legacy-sending", "legacy-sending.txt");
  h.c.pendingMessages.set(ROOT, [
    echoEntry("legacy-failed", "failed"),
    echoEntry("legacy-sending", "sending"),
  ]);
  h.c.attachments.add(ROOT, [fileAttachment("legacy-draft.txt")]);
  h.c.attachments.add(OTHER, [fileAttachment("legacy-other.txt")]);
  for (const id of [ROOT, OTHER]) {
    h.c.sessionCwds.set(id, CWD);
    h.c.sessionPresets.set(id, `preset-${id}`);
    h.c.sessionTitles.set(id, { title: id });
    h.c.engagedSessions.add(id);
    h.c.pendingStatuses.set(id, false);
    h.c.leftGeneratingSessionIds.add(id);
    h.c.archivedSessionIds.add(id);
    h.c.subagentSessionIds.add(id);
    h.c.subagentRunning.set(id, false);
    h.c.subagentTitles.set(id, id);
    h.c.subagentActivityAt.set(id, 100);
    h.c.subagentSettlementsPending.add(id);
  }
  await h.c.deleteSession(ROOT);
  assert.ok(h.c.deletedSessionIds.has(ROOT), "旧版仍写持久删除集合");
  assert.ok(!h.c.removedSessionIds.has(ROOT), "旧版不写仅本连接隐藏集合");
  assert.ok(!idsOf(h.c.sessions).includes(ROOT), "旧版清理活动列表");
  assert.ok(!idsOf(h.c.historySessions).includes(ROOT), "旧版清理历史列表");
  assert.ok(idsOf(h.c.sessions).includes(OTHER), "旧版保留其它会话行");
  for (const key of [
    "sessionCwds", "sessionPresets", "sessionTitles", "engagedSessions", "pendingStatuses",
    "leftGeneratingSessionIds", "archivedSessionIds", "subagentSessionIds", "subagentRunning",
    "subagentTitles", "subagentActivityAt", "subagentSettlementsPending", "unreadSessionIds",
  ] as const) {
    assert.ok(!h.c[key].has(ROOT), `旧版清理已删会话的 ${key}`);
    assert.ok(h.c[key].has(OTHER), `旧版保留未删会话的 ${key}`);
  }
  assert.strictEqual(h.state.map.has(`unread:${ROOT}`), false, "旧版清理未读持久键");
  assert.strictEqual(h.state.map.get(`unread:${OTHER}`), true, "旧版不动未删会话未读持久键");
  assert.deepStrictEqual(h.c.notifications.visible(ROOT).map((item) => item.text), ["@shared"], "旧版清理该会话通知");
  assert.strictEqual(h.c.notifications.pendingCount(), 2, "旧版只留未删会话与共享通知");
  assert.deepStrictEqual(loadBookmarks(h.state as never, ROOT), [], "旧版清理会话收藏");
  assert.strictEqual(loadBookmarks(h.state as never, OTHER).length, 1, "旧版不动未删会话收藏");
  assert.strictEqual(h.c.drafts.has(ROOT), false, "旧版删除清掉会话键上的草稿");
  assert.strictEqual(h.c.drafts.get(OTHER), "旧版未删草稿", "旧版不动未删会话草稿");
  assert.strictEqual(h.c.attachments.list(ROOT).length, 0, "旧版删除释放会话键上的附件草稿");
  assert.deepStrictEqual(
    h.c.attachments.list(OTHER).map((attachment) => attachment.name),
    ["legacy-other.txt"],
    "旧版不动未删会话附件",
  );
  assert.strictEqual(h.c.attachments.lease("legacy-failed"), undefined, "旧版释放已终结回显租约");
  assert.ok(h.c.attachments.lease("legacy-sending"), "旧版保留在飞提交租约");
  assert.deepStrictEqual(
    (h.c.pendingMessages.get(ROOT) ?? []).map((echo) => echo.requestId),
    ["legacy-sending"],
    "旧版清掉已终结回显、保留在飞回显",
  );
  console.log("  旧版本机删除：公共终结清理与保留未删会话 / 在飞提交 ✓");
}

// ---------- 十四、删除引起的成员移除 upsert 不放大为整份 session/list ----------
function setDeletionWorkspace(h: Harness, sessionIds: string[]): void {
  h.c.onWorkspaceFrame({
    type: "baseline",
    value: {
      items: [{ workspaceId: "ws-delete", path: CWD, sessionIds }],
      archivedSessionIds: [],
      environments: [],
      capabilities: { sessionDelete: true },
    },
  });
}

// 删除在途：成员移除帧先到，不能抢先触发一次全量列表。
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, FORK]);
  await tick();
  assert.strictEqual(h.c.sessionDeleteMode, "server", "前置：工作区基线建立官方删除能力");
  const listBefore = h.client.listCalls;
  const gate = deferred<unknown>();
  h.client.setDelete(() => gate.promise);
  const pending = h.c.deleteSession(ROOT);
  await tick();
  assert.deepStrictEqual(h.client.deleteCalls, [ROOT], "前置：删除请求已发出");
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore, "删除在途的成员移除 upsert 不触发 session/list");
  gate.resolve({ deletedSessionIds: [ROOT] });
  await pending;
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT), "删除回包仍清理本地列表");
  assert.strictEqual(h.client.listCalls, listBefore, "删除完成后不为这次成员移除补发 session/list");
  console.log("  删除在途：成员移除 upsert 不触发全量列表 ✓");
}

// 回包先到、upsert 后到：已记入本连接删除集合的成员移除同样不重拉。
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, FORK]);
  await tick();
  const listBefore = h.client.listCalls;
  await h.c.deleteSession(ROOT);
  assert.ok(h.c.removedSessionIds.has(ROOT), "前置：删除回包已记入本连接临时隐藏");
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore, "回包后的已删成员移除 upsert 不触发 session/list");
  console.log("  回包后：已删成员移除 upsert 不触发全量列表 ✓");
}

// 同一批删除 N 条：每个 upsert 只移除各自在途的已删会话，整批零次额外列表。
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, OTHER, FORK]);
  await tick();
  const listBefore = h.client.listCalls;
  const gates = new Map<string, (value: unknown) => void>();
  h.client.setDelete((sessionId) => new Promise((resolve) => { gates.set(sessionId, resolve); }));
  const first = h.c.deleteSession(ROOT);
  const second = h.c.deleteSession(OTHER);
  await tick();
  assert.deepStrictEqual([...gates.keys()].sort(), [ROOT, OTHER].sort(), "前置：两条删除请求都在途");
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [OTHER, FORK] },
  });
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore, "批删在途的两条成员移除 upsert 都不触发 session/list");
  gates.get(ROOT)!({ deletedSessionIds: [ROOT] });
  gates.get(OTHER)!({ deletedSessionIds: [OTHER] });
  await Promise.all([first, second]);
  assert.ok(!h.c.sessions.some((item) => item.id === ROOT || item.id === OTHER), "批删回包清理两条已删会话");
  assert.ok(h.c.sessions.some((item) => item.id === FORK), "未删除的成员保留");
  assert.strictEqual(h.client.listCalls, listBefore, "批删 N 条只清理本地，不产生额外 session/list");
  console.log("  批删 N 条：成员移除 upsert 不触发全量列表 ✓");
}

// 不是本窗口已知的删除（其他窗口发起 / 注册表自身变化）仍要重算全量列表。
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, FORK]);
  await tick();
  const listBefore = h.client.listCalls;
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 1, "来路不明的成员移除仍拉一次权威列表");
}
{
  resetReports();
  const h = await setup([row(ROOT)], { capability: "server" });
  setDeletionWorkspace(h, [ROOT]);
  await tick();
  const listBefore = h.client.listCalls;
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [ROOT, FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 1, "成员新增仍重算全量列表");
}
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, OTHER, FORK]);
  await tick();
  const listBefore = h.client.listCalls;
  const gate = deferred<unknown>();
  h.client.setDelete(() => gate.promise);
  const pending = h.c.deleteSession(ROOT);
  await tick();
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 1, "同时移除未在删除中的成员仍要拉权威列表");
  gate.resolve({ deletedSessionIds: [ROOT] });
  await pending;
}
console.log("  非在途移除 / 成员新增仍触发权威列表 ✓");

// 成员移除帧先被收下，随后删除失败：失败路径仍拉一次权威列表。
{
  resetReports();
  const h = await setup([row(ROOT), row(FORK)], { capability: "unknown" });
  setDeletionWorkspace(h, [ROOT, FORK]);
  await tick();
  const listBefore = h.client.listCalls;
  const gate = deferred<never>();
  h.client.setDelete(() => gate.promise);
  const pending = h.c.deleteSession(ROOT);
  await tick();
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-delete", path: CWD, sessionIds: [FORK] },
  });
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore, "删除在途的成员移除不提前拉列表");
  gate.reject(new DshApiError("workspace/session-delete-busy", "busy"));
  await pending;
  assert.strictEqual(h.client.listCalls, listBefore + 1, "删除失败仍拉一次权威列表");
  assert.ok(h.c.sessions.some((item) => item.id === ROOT), "失败后会话行保留");
  console.log("  删除在途成员移除 + 失败：失败路径仍校验权威列表 ✓");
}

// 并发批删失败：在飞刷新期间的失败共用一趟尾随刷新，不再每个失败各拉一份全量列表。
{
  resetReports();
  const h = await setup([row(ROOT), row(OTHER), row(FORK)], { capability: "server" });
  await tick();
  const originalList = h.client.listSessions;
  let hold = false;
  const gates: { resolve: (value: { items: Row[] }) => void }[] = [];
  h.client.listSessions = () => {
    if (hold) {
      void originalList();
      return new Promise((resolve) => { gates.push({ resolve }); });
    }
    return originalList();
  };
  const rejects: ((error: unknown) => void)[] = [];
  h.client.setDelete(() => new Promise((_resolve, reject) => { rejects.push(reject); }));
  const first = h.c.deleteSession(ROOT);
  const second = h.c.deleteSession(OTHER);
  const third = h.c.deleteSession(FORK);
  await tick();
  assert.strictEqual(h.client.deleteCalls.length, 3, "前置：三条删除请求都在途");
  const listBefore = h.client.listCalls;
  hold = true;
  rejects[0]!(new DshApiError("workspace/session-delete-busy", "busy"));
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 1, "首个失败立即拉权威列表");
  assert.strictEqual(gates.length, 1, "前置：第一趟刷新被测试闸住");
  rejects[1]!(new DshApiError("workspace/session-delete-busy", "busy"));
  rejects[2]!(new DshApiError("workspace/session-delete-busy", "busy"));
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 1, "在飞刷新期间的失败不各自重发");
  hold = false;
  gates[0]!.resolve({ items: [row(ROOT), row(OTHER), row(FORK)] });
  await Promise.all([first, second, third]);
  await tick();
  assert.strictEqual(h.client.listCalls, listBefore + 2, "三条失败合并为一趟在飞加一趟尾随刷新");
  console.log("  并发失败：刷新合并为在飞 + 尾随 ✓");
}

console.log("\nsessionDelete: all assertions passed");
