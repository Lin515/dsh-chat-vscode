/**
 * 自动化任务「创建目录」候选通道的**行为级**回归。
 *
 * 驱真 `ChatController`（offline vscode stub + 假 client），只看它实际发出的
 * `scheduleProjects` patch 与 `snapshotFor` 的整份状态；不读源码正则，也不起 React。
 *
 * 覆盖：
 * 1. `workspace/follow` 的 baseline / upsert / remove / order；
 * 2. **已注册但没有任何会话**的 Workspace 仍是候选；
 * 3. 标题更新与清空（upsert 是整行替换，缺标题必须退回路径）；
 * 4. `[]`（注册表明确为空）与 `null`（没有权威注册表 / 连接清理）分开；
 * 5. 旧供 / 旧世代迟到回调不写回当前候选；
 * 6. 换会话不丢部署级候选；换连接不复活旧候选；
 * 7. webview 专用 store 的 state / patch / null / images-scope 行为（假 window + 真 bridge）。
 *
 * 运行：私有用 `.agent` 里的 esbuild 配置打包本文件后执行；父代理负责登记到
 * `esbuild.scripts.mjs`。vscode 依赖由 alias 指到 `scripts/vscodeTestStub.ts`。
 */
import assert from "node:assert";
import * as vscode from "vscode";
import type { ScheduleItemView, SessionSummaryView, WorkspaceView } from "../src/shared/chat";
import { scheduleCreateDraft, scheduleEditorDraft, scheduleForSession, schedulePatchOf } from "../src/shared/schedule";
import type { SessionWorkspaceMembership } from "../src/dsh/sessionWorkspaceMembership";
import { jobsEntrySignal } from "../src/webview/activity";
import { scheduleDraftTargetUnavailable, schedulePickerSessions } from "../src/webview/scheduleDestination";
import { workspaceListRows } from "../src/webview/workspaceEditor";

process.on("unhandledRejection", (error) => {
  console.error("[scheduleProjects] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

/** 假 window：bridge 在导入期挂 `message` 监听，store 的测试据此注入宿主帧。 */
const messageListeners: ((event: { data: unknown }) => void)[] = [];
(globalThis as unknown as { window: unknown }).window = {
  addEventListener(type: string, listener: (event: { data: unknown }) => void) {
    if (type === "message") messageListeners.push(listener);
  },
};

const { jsonSafeFrame } = await import("../src/shared/wire");
const { ChatController } = await import("../src/dsh/controller");
const { SessionScope } = await import("../src/dsh/scope");

const DIR_A = "C:\\work\\alpha";
const DIR_B = "C:\\work\\beta";

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

interface StreamRecord {
  endpoint: string;
  callbacks: { onItem(value: unknown): void };
  cancelled: boolean;
}

/** 假服务端：会话列表包含同目录的不同归属，workspace 流由测试手动推。 */
function fakeClient() {
  const calls: string[] = [];
  const streams: StreamRecord[] = [];
  return {
    calls,
    streams,
    catalog: [] as unknown[],
    async scheduleCatalog() {
      calls.push("schedule/catalog");
      return this.catalog;
    },
    async scheduleCreate() { calls.push("schedule/create"); return {}; },
    async scheduleEditPatch() { calls.push("schedule/edit"); return {}; },
    async scheduleRun() { calls.push("schedule/run"); return {}; },
    async scheduleDelete() { calls.push("schedule/delete"); return {}; },
    updates: [] as unknown[][],
    async scheduleUpdate(...args: unknown[]) {
      calls.push("schedule/update");
      this.updates.push(args);
      return {};
    },
    async listSessions() {
      calls.push("session/list");
      return {
        items: [
          { sessionId: "s1", cwd: DIR_A, updatedAt: 1, running: false, blank: false },
          { sessionId: "loose", cwd: DIR_A, updatedAt: 1, running: false, blank: false },
          // 注册归属优先：s2 的历史 cwd 恰巧仍是 A，并不意味着能命中工作区 A。
          { sessionId: "s2", cwd: DIR_A, updatedAt: 1, running: false, blank: false },
        ],
      };
    },
    async request(method: string) {
      calls.push(method);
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
    /** `workspace/follow` 的唯一打开入口：记下回调，测试按世代手动投递。 */
    openStream(endpoint: string, _args: unknown, callbacks: StreamRecord["callbacks"]) {
      const record: StreamRecord = { endpoint, callbacks, cancelled: false };
      streams.push(record);
      return {
        cancel() {
          record.cancelled = true;
        },
      };
    },
  };
}

const fakeServer = () => ({
  externalUrl: undefined,
  commandConfigured: true,
  onHeartbeat() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});

const fakeMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

interface ControllerInternals {
  client: unknown;
  connection: string;
  viewSessions: Map<string, string>;
  scopes: Map<string, InstanceType<typeof SessionScope>>;
  sessionMembership: SessionWorkspaceMembership;
  loadSchedules(scope: InstanceType<typeof SessionScope>): Promise<void>;
  refreshSessions(): Promise<void>;
  refreshWorkspace(): void;
  handle: InstanceType<typeof ChatController>["handle"];
  openWorkspaceStream(): void;
  teardownStreams(): void;
  snapshotFor(viewId: string): Record<string, unknown>;
}

function makeHarness() {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  controller.subscribe((target, frame) => frames.push({ target, frame: frame as unknown as Record<string, unknown> }));
  const c = controller as unknown as ControllerInternals;
  const client = fakeClient();
  c.client = client as never;
  c.connection = "connected";
  return { c, client, frames };
}

/** 最近一次带 `scheduleProjects` 的 patch（`undefined` = 还没发过）。 */
function lastSchedulePatch(frames: Captured[]): Record<string, unknown> | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index].frame as {
      type?: string;
      patch?: Record<string, unknown>;
    };
    if (frame.type === "patch" && frame.patch && Object.prototype.hasOwnProperty.call(frame.patch, "scheduleProjects")) {
      return frame;
    }
  }
  return undefined;
}

/** 最近一次 patch 里的候选（`undefined` 是清空意图本身，调用方按需用 `hasOwn` 区分「没发过」）。 */
function latestProjects(frames: Captured[]): unknown {
  return lastSchedulePatch(frames)?.patch?.scheduleProjects;
}

/** 最近一次候选表（只接受数组；清空 / 没发过返回 undefined）。 */
function latestProjectList(frames: Captured[]): { path: string; title?: string }[] | undefined {
  const value = latestProjects(frames);
  return Array.isArray(value) ? (value as { path: string; title?: string }[]) : undefined;
}

/** 取一帧 patch 的过线形态（宿主清空的 `undefined` 必须看 `null`）。 */
function patchWire(frame: Record<string, unknown> | undefined): { patch?: { scheduleProjects?: unknown } } {
  if (frame === undefined) return {};
  return jsonSafeFrame(frame as never) as unknown as { patch?: { scheduleProjects?: unknown } };
}

/** 快照字段的**过线形态**（顶层 undefined 在 `jsonSafeFrame` 里变 null）。 */
function snapshotWire(c: ControllerInternals, viewId = "v1"): Record<string, unknown> {
  const frame = jsonSafeFrame({
    type: "state",
    state: c.snapshotFor(viewId) as never,
  } as never) as unknown as { state: Record<string, unknown> };
  return frame.state;
}

function settle(): Promise<void> {
  // `refreshSessions` 是 `void` 的异步链；给微任务两拍即可落定，断言不依赖它。
  return Promise.resolve().then(() => Promise.resolve());
}

// ---------- 1. baseline：注册零会话的目录 + 标题；snapshot 也带 ----------
{
  const { c, client, frames } = makeHarness();
  c.openWorkspaceStream();
  assert.equal(client.streams.length, 1);
  assert.equal(client.streams[0].endpoint, "workspace/follow");

  client.streams[0].callbacks.onItem({
    type: "baseline",
    value: {
      items: [
        { workspaceId: "ws-a", path: DIR_A, title: "工作区 A", sessionIds: [] },
        { workspaceId: "ws-b", path: DIR_B, title: "", sessionIds: [] },
      ],
      archivedSessionIds: [],
    },
  });
  await settle();

  assert.deepEqual(
    latestProjects(frames),
    [
      { workspaceId: "ws-a", path: DIR_A, title: "工作区 A" },
      { workspaceId: "ws-b", path: DIR_B },
    ],
    "已注册但零会话的 Workspace 也是候选；空标题退回路径",
  );
  assert.deepEqual(
    snapshotWire(c).scheduleProjects,
    [
      { workspaceId: "ws-a", path: DIR_A, title: "工作区 A" },
      { workspaceId: "ws-b", path: DIR_B },
    ],
    "首帧快照与增量 patch 带同一份候选",
  );

  // 标题更新：upsert 是整行替换
  client.streams[0].callbacks.onItem({
    type: "upsert",
    workspace: { workspaceId: "ws-b", path: DIR_B, title: "改名后", sessionIds: [] },
  });
  assert.deepEqual(latestProjectList(frames)?.[1], { workspaceId: "ws-b", path: DIR_B, title: "改名后" }, "upsert 更新标题");

  // 标题清空：缺 title 必须清掉旧值（否则界面一直显示别人刚改掉的旧名）
  client.streams[0].callbacks.onItem({
    type: "upsert",
    workspace: { workspaceId: "ws-b", path: DIR_B, sessionIds: [] },
  });
  assert.deepEqual(latestProjectList(frames)?.[1], { workspaceId: "ws-b", path: DIR_B }, "upsert 缺 title 时清空标题、退回路径");

  // order：候选顺序跟注册表（官方 Workspace 列表口径）
  client.streams[0].callbacks.onItem({ type: "order", workspaceIds: ["ws-b", "ws-a"] });
  assert.deepEqual(
    latestProjectList(frames)?.map((project) => project.path),
    [DIR_B, DIR_A],
    "order 帧重排候选",
  );

  // remove：整条消失
  client.streams[0].callbacks.onItem({ type: "remove", workspaceId: "ws-a" });
  assert.deepEqual(latestProjects(frames), [{ workspaceId: "ws-b", path: DIR_B }], "remove 去掉候选");
}

// ---------- 2. 未支持端点 / 注册表为空 / 连接清理：null 与 [] 分开 ----------
{
  const { c, client, frames } = makeHarness();
  // 旧服务端没有 workspace 流（或还没到 baseline）：没有权威注册表，不能编一份空表。
  c.openWorkspaceStream();
  assert.equal(snapshotWire(c).scheduleProjects, null, "未知注册表过线为 null");
  assert.equal(lastSchedulePatch(frames), undefined, "未知注册表不发候选 patch");

  client.streams[0].callbacks.onItem({ type: "baseline", value: { items: [], archivedSessionIds: [] } });
  assert.deepEqual(latestProjects(frames), [], "baseline 明确为空 = []（不是 null）");
}

// ---------- 3. 空表快照 / teardown 的 null 清空 —— 单独一组，避免上面注释误导 ----------
{
  const { c, client, frames } = makeHarness();
  c.openWorkspaceStream();
  client.streams[0].callbacks.onItem({ type: "baseline", value: { items: [], archivedSessionIds: [] } });
  assert.deepEqual(snapshotWire(c).scheduleProjects, [], "注册表明确为空时快照是 []");
  c.teardownStreams();
  assert.equal(
    Object.prototype.hasOwnProperty.call(lastSchedulePatch(frames)?.patch ?? {}, "scheduleProjects"),
    true,
    "teardown 必须发一帧清空",
  );
  assert.equal(latestProjects(frames), undefined, "宿主清空意图是 undefined");
  assert.equal(patchWire(lastSchedulePatch(frames)).patch?.scheduleProjects, null, "过线清空是 null");
  assert.equal(snapshotWire(c).scheduleProjects, null, "清理后快照过线为 null");
}

// ---------- 4. 旧世代迟到回调：换流后旧 baseline 不写回 ----------
{
  const { c, client, frames } = makeHarness();
  c.openWorkspaceStream();
  const first = client.streams[0];
  first.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-a", path: DIR_A, title: "A", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.deepEqual(latestProjects(frames), [{ workspaceId: "ws-a", path: DIR_A, title: "A" }]);

  // 新开一条流（reconnect / 新连接）：旧流的回调即使已经排队，也必须被世代号丢掉。
  c.openWorkspaceStream();
  const second = client.streams[1];
  frames.length = 0;
  first.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-old", path: "C:\\work\\old", title: "旧", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.equal(lastSchedulePatch(frames), undefined, "旧世代 baseline 不发 patch");
  assert.deepEqual(snapshotWire(c).scheduleProjects, [{ workspaceId: "ws-a", path: DIR_A, title: "A" }], "旧世代 baseline 不写快照");

  // 新世代正常落地：之后的旧世代仍然无效。
  second.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-b", path: DIR_B, title: "B", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.deepEqual(latestProjects(frames), [{ workspaceId: "ws-b", path: DIR_B, title: "B" }]);
  first.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-old", path: "C:\\work\\old", title: "旧", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.deepEqual(latestProjects(frames), [{ workspaceId: "ws-b", path: DIR_B, title: "B" }], "新世代落地后旧世代仍不得复活");

  // 换连接（teardown）再开一条：teardown 之后旧连接任何回调都不许写回。
  c.teardownStreams();
  const afterTeardown = lastSchedulePatch(frames);
  assert.equal(patchWire(afterTeardown).patch?.scheduleProjects, null);
  frames.length = 0;
  second.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-old", path: "C:\\work\\old", title: "旧", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.equal(lastSchedulePatch(frames), undefined, "teardown 后旧流回调被丢弃");
  assert.equal(snapshotWire(c).scheduleProjects, null, "teardown 后旧流回调不写快照");

  // 新连接的新流：先给新候选，再让旧两条流补发，都不得覆盖。
  c.openWorkspaceStream();
  const third = client.streams[2];
  third.callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-c", path: "C:\\work\\gamma", title: "C", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.deepEqual(latestProjects(frames), [{ workspaceId: "ws-c", path: "C:\\work\\gamma", title: "C" }]);
  first.callbacks.onItem({ type: "baseline", value: { items: [{ workspaceId: "x", path: "C:\\work\\x", sessionIds: [] }] } });
  second.callbacks.onItem({ type: "baseline", value: { items: [{ workspaceId: "y", path: "C:\\work\\y", sessionIds: [] }] } });
  assert.deepEqual(
    latestProjects(frames),
    [{ workspaceId: "ws-c", path: "C:\\work\\gamma", title: "C" }],
    "换连接后旧候选不得复活",
  );
}

// ---------- 4b. workspaceId 目标能力：只认当前连接的新代 baseline，断线 / 新流即清零 ----------
{
  const { c, client, frames } = makeHarness();
  c.openWorkspaceStream();
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, false, "未收到 baseline 时不允许 workspaceId");
  // 新版 baseline：environments + defaultEnvironmentId；同目录两个工作区都保留。
  client.streams[0].callbacks.onItem({
    type: "baseline",
    value: {
      items: [
        { workspaceId: "ws-a", path: DIR_A, title: "同名", sessionIds: [], defaultEnvironmentId: "env-a", updatedAt: "2026-01-01T00:00:00Z" },
        { workspaceId: "ws-b", path: DIR_A, title: "同名", sessionIds: [], defaultEnvironmentId: "env-b", updatedAt: "2026-01-01T00:00:00Z" },
      ],
      environments: [],
      archivedSessionIds: [],
    },
  });
  await settle();
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, true, "新版 baseline 确认 workspaceId 能力");
  assert.equal(latestProjects(frames)?.length, 2, "同目录同名工作区都保留");
  // 队列续发能力也会广播；只取实际更新候选的 patch，不要求它恰好最后到。
  const latestRegistry = () => frames.flatMap(({ frame }) => {
    const { patch } = frame as { patch?: Record<string, unknown> };
    return patch && "scheduleProjects" in patch ? [patch] : [];
  }).at(-1);
  assert.equal(latestRegistry()?.scheduleWorkspaceTargets, true, "能力与候选同一 patch 下发");
  client.streams[0].callbacks.onItem({ type: "upsert", workspace: { workspaceId: "ws-a", path: DIR_B, title: "A", sessionIds: [], defaultEnvironmentId: "env-a" } });
  client.streams[0].callbacks.onItem({ type: "order", workspaceIds: ["ws-b", "ws-a"] });
  client.streams[0].callbacks.onItem({ type: "remove", workspaceId: "ws-a" });
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, true, "增量帧不清能力");
  c.openWorkspaceStream();
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, false, "新流未收到 baseline 前清零");
  assert.equal(
    latestRegistry()?.scheduleWorkspaceTargets,
    false,
    "新流清零以 patch 下发",
  );
  client.streams[1].callbacks.onItem({
    type: "baseline",
    value: { items: [], environments: [], archivedSessionIds: [] },
  });
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, true, "空工作区的新版 baseline 仍是肯定证据");
  c.teardownStreams();
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, false, "连接清理清零能力");
  // 旧版 baseline（无 environments / defaultEnvironmentId）不得开启。
  c.openWorkspaceStream();
  client.streams[2].callbacks.onItem({
    type: "baseline",
    value: { items: [{ workspaceId: "old", path: DIR_A, title: "旧", sessionIds: [] }], archivedSessionIds: [] },
  });
  assert.equal(snapshotWire(c).scheduleWorkspaceTargets, false, "旧版 baseline 保持 cwd 目标");
  const workspace = { workspaceId: "a", path: DIR_A, sessionIds: [] };
  for (const [defaultEnvironmentId, supported] of [["   ", false], ["env-a", true]] as const) {
    client.streams[2].callbacks.onItem({
      type: "replace",
      value: { items: [{ ...workspace, defaultEnvironmentId }], archivedSessionIds: [] },
    });
    assert.equal(snapshotWire(c).scheduleWorkspaceTargets, supported, "无环境列表时只认有效的默认环境 ID");
  }
}

// ---------- 5. 切会话不丢部署级候选（快照按窗口现算，候选与会话无关） ----------
{
  const { c, client } = makeHarness();
  c.openWorkspaceStream();
  client.streams[0].callbacks.onItem({
    type: "baseline",
    value: {
      items: [
        { workspaceId: "ws-a", path: DIR_A, title: "A", sessionIds: [] },
        { workspaceId: "ws-b", path: DIR_B, title: "B", sessionIds: [] },
      ],
      archivedSessionIds: [],
    },
  });
  c.viewSessions.set("v1", "s1");
  c.viewSessions.set("v2", "s2");
  const first = snapshotWire(c, "v1").scheduleProjects;
  const second = snapshotWire(c, "v2").scheduleProjects;
  assert.deepEqual(first, second, "两个不同会话的窗口拿到同一份部署级候选");
  assert.deepEqual(first, [
    { workspaceId: "ws-a", path: DIR_A, title: "A" },
    { workspaceId: "ws-b", path: DIR_B, title: "B" },
  ]);
}

// ---------- 6. 显式根 / 有效主目录 / 权威成员、创建编辑门禁与入口灯 ----------
{
  const { c, client, frames } = makeHarness();
  const workspace = vscode.workspace as unknown as { workspaceFolders?: { uri: { fsPath: string } }[] };
  const oldFolders = workspace.workspaceFolders;
  const setRoots = (...roots: string[]) => { workspace.workspaceFolders = roots.map((fsPath) => ({ uri: { fsPath } })); };
  const updatedAt = "2026-01-01T00:00:00.000Z";
  const registered = (workspaceId: string, path: string, sessionIds: string[]) => ({
    workspaceId, path, sessionIds, title: "同名", defaultEnvironmentId: `env-${workspaceId}`, updatedAt,
  });
  const environment = (workspaceId: string, paths: string[], version = updatedAt) => ({
    environmentId: `env-${workspaceId}`, updatedAt: version, resources: paths.map((path) => ({ kind: "dir", path })),
  });
  const task = (id: string, target: unknown, active = false) => ({
    id, kind: "every", everySeconds: 300, scheduledAt: "2027-01-01T00:00:00.000Z", title: id,
    prompt: "check", status: active ? "active" : "paused", target, involvedSessionIds: ["s1"], updatedAt,
  });
  const send = (frame: unknown) => client.streams[0].callbacks.onItem(frame);
  const visible = () => snapshotWire(c).schedules as ScheduleItemView[];
  const picker = (currentId: string) => {
    const state = snapshotWire(c);
    const latest = frames.findLast(({ frame }) => frame.type === "patch" &&
      Object.hasOwn(frame.patch as object, "scheduleSessionIds"));
    const ids = (latest?.frame.patch as { scheduleSessionIds?: string[] })?.scheduleSessionIds;
    assert.deepEqual(ids ?? null, state.scheduleSessionIds, "增量与首帧使用相同的投递范围");
    const rows = frames.findLast(({ frame, target }) => frame.type === "sessions" && target === "v1")?.frame.sessions as SessionSummaryView[];
    const current = { id: currentId, title: "当前会话", updatedAt: 0, running: false, cwd: DIR_A };
    return schedulePickerSessions(rows, current, current.title, "未命名", (state.workspace as WorkspaceView).roots, ids);
  };
  const ids = (items: readonly ScheduleItemView[]) => items.map((item) => item.id).sort();
  const lastTasks = () => frames.filter(({ target }) => target === "v1").flatMap(({ frame }) => {
    const patch = frame.patch as { schedules?: ScheduleItemView[] } | undefined;
    return patch?.schedules ? [patch.schedules] : [];
  }).at(-1) ?? [];
  const assertCandidates = (...expected: string[]) => {
    const state = snapshotWire(c);
    const view = state.workspace as WorkspaceView;
    assert(view.management);
    const managed = workspaceListRows(view.management, view.roots, "").flatMap(
      (row) => row.kind === "workspace" ? [row.workspace.workspaceId] : [],
    );
    assert.deepEqual(managed, expected);
    assert.deepEqual((state.scheduleProjects as { workspaceId: string }[]).map((row) => row.workspaceId), expected);
  };
  try {
    setRoots(DIR_A, "C:\\unregistered");
    c.viewSessions.set("v1", "s1");
    const scope = new SessionScope("s1");
    scope.creationCwd = DIR_A;
    c.scopes.set("s1", scope);
    c.openWorkspaceStream();
    const alpha = registered("alpha", DIR_A, ["s1"]);
    const beta = registered("beta", DIR_B, ["s2"]);
    const duplicate = registered("duplicate", DIR_A, []);
    send({ type: "baseline", value: {
      items: [alpha, beta, duplicate],
      environments: [environment("alpha", [DIR_A]), environment("beta", [DIR_B, DIR_A]), environment("duplicate", [DIR_A])],
      archivedSessionIds: [],
    } });
    await c.refreshSessions();
    client.catalog = [
      task("alpha-new", { kind: "new", create: { workspaceId: "alpha" } }),
      task("alpha-new-once", { kind: "new_once", sessionId: "reserve-a", create: { workspaceId: "alpha" } }),
      task("alpha-session", { kind: "session", sessionId: "s1" }),
      task("beta-new", { kind: "new", create: { workspaceId: "beta" } }, true),
      task("beta-new-once", { kind: "new_once", sessionId: "reserve-b", create: { workspaceId: "beta" } }, true),
      task("beta-session", { kind: "session", sessionId: "s2" }, true),
      task("unknown-project", { kind: "new", create: { workspaceId: "missing" } }),
      task("unknown-session", { kind: "session", sessionId: "missing" }),
      task("default-creation", { kind: "new_once", sessionId: "reserved-without-session" }),
      task("default-bound", { kind: "new_once", sessionId: "s2" }),
      task("loose-path", { kind: "new", create: { cwd: DIR_A } }),
      task("outside-path", { kind: "new", create: { cwd: DIR_B } }),
      task("loose-session", { kind: "session", sessionId: "loose" }),
      { id: "legacy", sessionId: "s1", kind: "every", everySeconds: 300, scheduledAt: "2027-01-01T00:00:00.000Z", status: "paused", title: "legacy", prompt: "check" },
    ];
    await c.loadSchedules(scope);
    assertCandidates("alpha", "duplicate");
    const inAlpha = ["alpha-new", "alpha-new-once", "alpha-session", "default-creation", "legacy", "loose-path", "loose-session"];
    assert.deepEqual(ids(visible()), inAlpha);
    assert.deepEqual(ids(lastTasks()), inAlpha);
    assert.deepEqual(ids(scheduleForSession(lastTasks(), "s1")), inAlpha);
    assert.equal(jobsEntrySignal([], lastTasks()), "off", "只有范围外任务活跃时不亮灯");
    assert.equal(scope.schedules.length, client.catalog.length, "宿主保留全量目录与原始冲突基线");
    assert.deepEqual(picker("s2").map((row) => row.id).sort(), ["loose", "s1"], "即使当前会话的旧目录命中，也不能补回范围外的正式成员");
    assert.equal(scheduleDraftTargetUnavailable(scheduleCreateDraft({ target: "session", sessionId: "s2" }), picker("s1"), [], true), true);

    const timing = { kind: "every", every_seconds: 300 };
    const target = { kind: "new", create: { workspaceId: "beta" } };
    await c.handle({ type: "createSchedule", request: { title: "test", prompt: "test", timing, target } }, "v1");
    await c.handle({ type: "editSchedule", id: "alpha-new", expectedUpdatedAt: updatedAt, patch: { target } }, "v1");
    await c.handle({ type: "editSchedule", id: "alpha-new", expectedUpdatedAt: updatedAt,
      patch: { target: { kind: "session", sessionId: "s2" } } }, "v1");
    assert(!client.calls.includes("schedule/create") && !client.calls.includes("schedule/edit"));
    const results = frames.filter(({ frame }) => frame.type === "schedules/result").map(({ frame }) => frame.code);
    assert.deepEqual(results, ["invalid_target", "invalid_target", "invalid_target"], "迟到的创建和编辑不提交隐藏的落点");

    send({ type: "environment", environment: environment("beta", [DIR_A], "2026-01-02T00:00:00.000Z") });
    assertCandidates("alpha", "beta", "duplicate");
    assert.deepEqual(ids(lastTasks()), [...inAlpha, "beta-new", "beta-new-once", "beta-session", "default-bound"].sort());
    assert.equal(jobsEntrySignal([], lastTasks()), "pending");
    assert(picker("s1").some((row) => row.id === "s2"), "环境主目录移入，立即允许投递");
    send({ type: "environmentRemoved", environmentId: "env-beta" });
    assertCandidates("alpha", "duplicate");
    assert.deepEqual(ids(lastTasks()), inAlpha);
    assert(!picker("s1").some((row) => row.id === "s2"), "环境主目录移出，不必等列表重读");

    // 仅改名称、改投回可见目标、暂停恢复、删除和立即运行都必须检查原任务。
    const job = { id: "beta-session", expectedUpdatedAt: updatedAt };
    await c.handle({ type: "editSchedule", ...job, patch: { title: "迟到" }, opId: 1 }, "v1");
    await c.handle({ type: "editSchedule", ...job, patch: { target: { kind: "session", sessionId: "s1" } }, opId: 2 }, "v1");
    await c.handle({ type: "setScheduleActive", ...job, active: false, opId: 3 }, "v1");
    await c.handle({ type: "setScheduleActive", ...job, active: true, opId: 4 }, "v1");
    await c.handle({ type: "deleteSchedule", ...job, opId: 5 }, "v1");
    await c.handle({ type: "runSchedule", id: job.id, opId: 6 }, "v1");

    // 成员增量在 session/list 返回前已经生效；历史 cwd 相同不应使工作区身份粘住。
    send({ type: "upsert", workspace: { ...beta, sessionIds: [] } });
    send({ type: "upsert", workspace: { ...alpha, sessionIds: ["s1", "s2"] } });
    assert.deepEqual(ids(lastTasks()), [...inAlpha, "beta-session", "default-bound"].sort());
    send({ type: "upsert", workspace: alpha });
    send({ type: "upsert", workspace: beta });
    assert.deepEqual(ids(lastTasks()), inAlpha);

    setRoots(DIR_B);
    c.refreshWorkspace();
    await c.handle({ type: "updateSchedule", id: "legacy", change: { kind: "every", every_seconds: 600 }, opId: 7 }, "v1");
    const rejected = frames.filter(({ frame }) => frame.type === "schedules/result" && frame.opId !== undefined);
    assert.deepEqual(rejected.map(({ frame }) => [frame.op, frame.opId, frame.ok, frame.code]),
      ["update", "update", "active", "active", "delete", "run", "update"].map((op, i) => [op, i + 1, false, "invalid_target"]));
    assert.deepEqual(client.calls.filter((call) => call.startsWith("schedule/")), ["schedule/catalog"], "范围外操作逐次结算且不调用服务端");
    assertCandidates("beta");
    assert.deepEqual(ids(lastTasks()), ["beta-new", "beta-new-once", "beta-session", "default-bound", "default-creation", "outside-path"]);
    c.sessionMembership.beginCreate("beta", undefined)("loose");
    c.refreshWorkspace();
    assert(ids(lastTasks()).includes("loose-session"), "创建回执先于成员帧时，按临时归属而不是历史目录投影");
    assert(picker("loose").some((row) => row.id === "loose"));
    send({ type: "upsert", workspace: { ...alpha, sessionIds: ["s1", "loose"] } });
    assert(!ids(lastTasks()).includes("loose-session"), "正式成员覆盖临时归属");
    assert(!picker("loose").some((row) => row.id === "loose"));
    setRoots();
    c.refreshWorkspace();
    assertCandidates("alpha", "beta", "duplicate");
    assert.equal(lastTasks().length, client.catalog.length, "没有显式根时仍是全局清单");
    assert.equal(client.calls.filter((call) => call === "schedule/catalog").length, 1, "环境与根变化不重读任务目录");
    assert.equal(snapshotWire(c).scheduleSessionIds, null, "移除显式根时清除会话范围限制");
    const change = { kind: "every" as const, every_seconds: 600 };
    await c.handle({ type: "updateSchedule", id: "legacy", change }, "v1");
    assert.deepEqual(client.updates, [["s1", "legacy", {
      id: "legacy", kind: "every", everySeconds: 300, scheduledAt: "2027-01-01T00:00:00.000Z", title: "legacy", prompt: "check",
    }, change, undefined]], "恢复可见后旧代请求携带原规则，而不是编辑后的值");
    const original = visible().find((row) => row.id === "outside-path")!;
    const draft = { ...scheduleEditorDraft(original), target: "new_once" as const };
    assert.equal(scheduleDraftTargetUnavailable(draft, [], [], true, original.target), false, "未分组目录不必在候选内");
    assert.equal(scheduleDraftTargetUnavailable({ ...draft, cwd: DIR_A }, [], [], true, original.target), true, "不放行另选的未知目录");
    const built = schedulePatchOf(draft, original);
    assert("patch" in built);
    assert.deepEqual(built.patch.target, { kind: "new_once", create: { cwd: DIR_B } });
    await c.handle({ type: "editSchedule", id: original.id, expectedUpdatedAt: updatedAt, patch: built.patch }, "v1");
    assert.equal(client.calls.filter((call) => call === "schedule/edit").length, 1, "合法的目录切换投递方式可实际提交");
  } finally {
    workspace.workspaceFolders = oldFolders;
    c.teardownStreams();
  }
}

// ---------- 7. 当前会话标题回退、失去工作区的草稿只读提交 ----------
{
  const current = { id: "s1", title: "标题栏", updatedAt: 0, running: false };
  const untitled = [{ ...current, title: "  " }];
  const fallback = "未命名对话";
  assert.equal(schedulePickerSessions([], current, current.title, fallback)[0]?.title, current.title);
  assert.equal(schedulePickerSessions(untitled, current, current.title, fallback)[0]?.title, current.title);
  assert.equal(untitled[0].title, "  ", "不改写历史候选原行");
  assert.equal(schedulePickerSessions([{ ...current, title: current.id }], current, current.title, fallback)[0]?.title, current.title);
  assert.equal(schedulePickerSessions([{ ...current, title: "旧标题" }], current, current.title, fallback)[0]?.title, current.title);
  const pending = { ...current, title: "" };
  assert.equal(schedulePickerSessions([{ ...current, title: "列表标题" }], pending, "", fallback)[0]?.title, "列表标题");
  assert.equal(schedulePickerSessions([], pending, "", fallback)[0]?.title, fallback);
  assert.equal(schedulePickerSessions([{ ...current, title: current.id }], pending, "", fallback)[0]?.title, fallback);
  const draft = scheduleCreateDraft({ workspaceId: "beta" });
  assert.equal(scheduleDraftTargetUnavailable(draft, [], [{ workspaceId: "beta", path: DIR_B }], true), false);
  assert.equal(scheduleDraftTargetUnavailable(draft, [], [{ workspaceId: "alpha", path: DIR_B }], true), true);
  assert.equal(draft.workspaceId, "beta", "同路径的可见工作区不能替换失效的草稿身份");
}

// ---------- 8. webview store：state / patch / null / images-scope ----------
{
  const store = await import("../src/webview/scheduleProjects");
  const deliver = (frame: unknown): void => {
    for (const listener of messageListeners) listener({ data: frame });
  };
  const snapshot = () => store.scheduleProjectsSnapshot();
  assert.equal(snapshot().projects, undefined, "初始没有权威注册表");

  deliver({ type: "state", state: { scheduleProjects: [{ path: DIR_A, title: "A" }] } });
  assert.deepEqual(snapshot().projects, [{ path: DIR_A, title: "A" }], "state 快照落地");

  const version = snapshot().version;
  deliver({ type: "patch", patch: { schedules: [] } });
  assert.equal(snapshot().version, version, "patch 缺键时不动候选");
  assert.deepEqual(snapshot().projects, [{ path: DIR_A, title: "A" }]);

  deliver({ type: "patch", patch: { scheduleProjects: null } });
  assert.equal(snapshot().projects, undefined, "null 清空（不是空表）");

  deliver({ type: "patch", patch: { scheduleProjects: [] } });
  assert.deepEqual(snapshot().projects, [], "[] 是注册表明确为空");

  deliver({ type: "patch", patch: { scheduleProjects: [{ path: DIR_B, title: "B" }] } });
  // 首帧 scope 只记认、不清（快照可能已经带着同一条连接的候选）
  deliver({ type: "images/scope", connectionId: "c1" });
  assert.deepEqual(snapshot().projects, [{ path: DIR_B, title: "B" }], "首帧 images/scope 不清候选");
  // 连接换代：上一条连接的候选必须清掉，等新 baseline
  deliver({ type: "images/scope", connectionId: "c2" });
  assert.equal(snapshot().projects, undefined, "执行世界换代清空候选");

  deliver({ type: "patch", patch: { scheduleProjects: [{ path: DIR_A, title: "A" }] } });
  deliver({ type: "state", state: {} });
  assert.equal(snapshot().projects, undefined, "旧宿主 state 没有该键时按未知清空，不沿用上一页");
  assert.equal(snapshot().workspaceTargets, false, "旧宿主 state 没有能力位时按不支持处理");
  deliver({
    type: "state",
    state: { scheduleProjects: [{ workspaceId: "ws-a", path: DIR_A, title: "A" }], scheduleWorkspaceTargets: true },
  });
  assert.equal(snapshot().workspaceTargets, true, "state 快照落地能力位");
  deliver({ type: "patch", patch: { scheduleWorkspaceTargets: false } });
  assert.equal(snapshot().workspaceTargets, false, "只带能力位的 patch 也生效");
  assert.deepEqual(snapshot().projects, [{ workspaceId: "ws-a", path: DIR_A, title: "A" }], "能力位 patch 不清候选");
  deliver({ type: "patch", patch: { scheduleWorkspaceTargets: true } });
  deliver({ type: "images/scope", connectionId: "c3" });
  assert.equal(snapshot().workspaceTargets, false, "换连接清空能力位");
  assert.equal(snapshot().projects, undefined, "换连接清空候选");
}

console.log("scheduleProjects: 宿主 baseline / upsert / remove / order ✓");
console.log("scheduleProjects: 零会话项 / 标题更新与清空 / [] vs null ✓");
console.log("scheduleProjects: 旧世代迟到帧 / teardown / 换连接不复活 ✓");
console.log("scheduleProjects: 切会话不丢部署级候选 ✓");
console.log("scheduleProjects: 根目录 / 环境 / 成员范围、入口灯与迟到目标门禁 ✓");
console.log("scheduleProjects: 当前会话标题回退、失效草稿保留原工作区 ID ✓");
console.log("scheduleProjects: webview store state / patch / images-scope ✓");
console.log("\nscheduleProjects: all assertions passed");
