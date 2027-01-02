/**
 * 子代理目录的**显示顺序**（纯函数 + 驱动真 `ChatController` 的行为回归）。
 *
 * 用户 2026-10-13 口径：标题右侧「N 个子代理 ▾」下拉里的行**始终**按「用户消息最新的，
 * 或者 agent 轮次结果正文最新的」时间从上到下排；两类消息同等对待（谁新谁在前，不设
 * 优先级）；**agent 的过程消息不在判定条目内**（否则生成中每来一条事件就重排一次，用户
 * 要的就是「避免反复刷新」）。
 *
 * 判定条目的两个来源（见 `src/dsh/subagentOrder.ts` 与 `controller.subagentActivityAt`）：
 *
 * - **用户消息**：`session/list` 行的 `updatedAt`——服务端 `sessionListMetadata.lastPromptAt`
 *   与创建时刻取新，也就是「最后一条人类消息」，agent 的产出不改它；实时来路是
 *   `api-session/activity`（`updatedAt` 与前者同取那次 `user/message` 的 `event.time`）；
 * - **一轮收尾**：宿主亲历的 `api-session/status` 由 running 转 false。服务端没有下发
 *   「最后一条助手消息的时间」这种字段（投影与摘要都只有 `lastPromptAt`），所以这一半取
 *   收尾那一刻；「重连后打底的一条 false」不是亲历的收尾，不算判定条目。
 *
 * 本文件逐条钉住：
 *
 * - ① 纯函数：按判定时间从新到旧、不改动入参数组、并列按创建时刻、没有时间证据的排最后；
 * - ② `session/list` 的用户消息时间一到手，目录就按它排（不是发现顺序）；
 * - ③ 一轮收尾把那一行提到最前；**开轮**（running 转 true）不改顺序；
 * - ④ 进子代理再退出来（父域被回收、目录靠重放重建）先后不变——「在跑」不是排序依据，
 *   用户消息最旧的那一行不会被提到前面；
 * - ⑤ 没收尾证据的 `false`（没亲历过 true）不触发重排；
 * - ⑥ 列表 false 穿插不抹掉 status true，重复 false 不续写，收尾后进出顺序一致；
 * - ⑦ 新账本清理覆盖权威消失 / 普通化 / 删除 / 归档 / 连接收线；
 * - ⑧ 列表 true 不制造亲历开轮，连接切代挡住旧在途列表；
 * - ⑨ 在途旧快照的缺席不清请求期间新到 / 更新的 status 证据，后续权威清理仍生效；
 * - ⑩ 完整列表缺席裁剪不误删等待期新注册的后代 / 兄弟；
 * - ⑪ 并发完整列表按已采纳水位整份拒收先发后到的旧快照；
 * - ⑫ helper 返回与调用者续体之间的收线空档；
 * - ⑬ 旧列表的「普通会话」行不能抹掉等待期间的新 catalog 身份；
 * - ⑭ 用户消息的实时中继让顺序当场跟上；
 * - ⑮ 在途列表的缺席不能清掉请求期间新到的**计时帧**：排序时间与待结算证据一起保住、
 *   收尾 false 仍能补记；等待期没有任何实时证据时旧列表照旧裁剪；列表里 id 仍在时行为
 *   不变（不重复推目录帧）。判定「等待期实时证据」只此一处
 *   （`controller.noteSubagentLiveEvidence`），status 中继 / 计时帧 / 用户消息中继共用。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、无 token）。
 */
import assert from "node:assert";
import { orderSubagentEntries } from "../src/dsh/subagentOrder";
import type { SubagentView } from "../src/shared/chat";

process.on("unhandledRejection", (error) => {
  console.error("[subagentOrder] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

// 动态 import：让 alias（esbuild 打包期）把 controller 依赖的 vscode 换成 stub。
const { ChatController } = await import("../src/dsh/controller");

const ID_M = "session-main";
const ID_A = "child-aaaa";
const ID_B = "child-bbbb";
const ID_C = "child-cccc";
const ID_A1 = "grandchild-aaaa1";
/** 会话行的工作目录（中性虚构名，别写本机路径）。 */
const CWD = "C:/work/demo";

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

/** 目录行（只列本场景断言用到的字段）。 */
interface Entry {
  id: string;
  label: string;
  activity?: "running" | "inactive";
}

/** `session/list` 的原始行（只列本场景用到的字段）。 */
interface SummaryRow {
  sessionId: string;
  updatedAt: number;
  cwd?: string;
  origin?: string;
  parentSessionId?: string;
  running?: boolean;
}

const parentRow = (): SummaryRow => ({ sessionId: ID_M, updatedAt: 1, cwd: CWD });
/** 子代理行：`updatedAt` 就是服务端的「最后一条人类消息」。 */
const childRow = (id: string, updatedAt: number): SummaryRow => ({
  sessionId: id,
  updatedAt,
  cwd: CWD,
  origin: "subagent",
  parentSessionId: ID_M,
});

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 静默假客户端：只实现本场景碰到的面；`subagents/list` 按新版口径不存在（HTTP 404）。 */
const fakeClient = (state: { items: SummaryRow[] }) => ({
  async listSessions() {
    return { items: state.items };
  },
  async archiveSession() {},
  async deleteSession(sessionId: string) {
    // 官方删除后旧列表仍可能残留该行：保留它，验证账本不被残留行 / 迟到 status 复活。
    return { deletedSessionIds: [sessionId] };
  },
  async request(method: string) {
    if (method === "commands/list") return [];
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
});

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
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

/** 一台被驱动起来的控制器 + 它发出的帧。 */
function makeDriver(state: { items: SummaryRow[] }) {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  controller.subscribe((target, frame) =>
    frames.push({ target, frame: frame as unknown as Record<string, unknown> }),
  );
  const internals = controller as never as {
    client: unknown;
    connection: string;
    scopes: Map<string, {
      adapter?: { applyEvent(event: unknown): void };
      catalog: { sessionId: string; entries: Entry[] };
    }>;
    applySubagentCatalogProjection(scope: unknown, value: unknown[], present: boolean): void;
    onEventFrame(frame: Record<string, unknown>): Promise<void>;
    openSubagent(viewId: string, id: string): Promise<void>;
    subagentActivityAt: Map<string, number>;
    subagentSettlementsPending: Set<string>;
    subagentTimings: Map<string, SubagentTimingView>;
    subagentListLiveIds: Set<Set<string>>;
    subagentIndex: Map<string, { id: string; parentSessionId: string; label?: string; createdAt?: number }>;
    sessionCwds: Map<string, string>;
    noteSubagentIndex(parentSessionId: string, entry: SubagentView): void;
    onControlFrame(frame: Record<string, unknown>): void;
    refreshSubagentTitles(): Promise<void>;
    teardownStreams(): void;
    archiveSession(sessionId: string): Promise<void>;
    deleteSession(sessionId: string): Promise<void>;
    /** 当前连接确认走官方服务端删除（不是未知代际）。 */
    sessionDeleteCapability: string;
    onWorkspaceFrame(frame: unknown): void;
    sessions: { id: string; running: boolean }[];
    findSessionDir(sessionId: string): undefined;
  };
  internals.client = fakeClient(state) as never;
  internals.connection = "connected";
  internals.sessionDeleteCapability = "server";
  let seq = 100;
  return {
    frames,
    internals,
    open: (viewId: string, sessionId: string, subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" }) =>
      controller.openSession(viewId, sessionId, subagent),
    /** 点目录里的一行：真实的「进子代理」入口（会话级切换）。 */
    enter: (viewId: string, id: string) => internals.openSubagent(viewId, id),
    refresh: () => controller.refreshSessions(),
    /** 菜单打开 / 收尾防抖走的那份列表（同一套索引裁剪与在途候选保护）。 */
    titles: () => internals.refreshSubagentTitles(),
    /** 首帧快照（`state` 帧的取值来源）：目录顺序也要与 `subagents/list` 帧同一个。 */
    snapshot: (viewId: string) =>
      controller.snapshotFor(viewId) as unknown as {
        subagentEntries?: Entry[];
        subagentTree?: { nodes: { id: string }[] };
        subagent?: { parentEntries?: Entry[] };
      },
    /**
     * 父会话日志里的 `subagent/catalog` durable 事件（`refreshSessions` 之外的第二条目录
     * 来路，重放时走的就是它）。
     */
    catalog: (parentId: string, childId: string) => {
      seq += 1;
      internals.scopes.get(parentId)?.adapter?.applyEvent({
        type: "subagent/catalog",
        seq,
        time: seq * 1000,
        data: { version: 0, childId, childCreatedAt: seq * 1000, mode: "one-shot" },
      });
    },
    /** `api-session/status` 中继（`args = [sessionId, running]`）。 */
    status: (sessionId: string, running: boolean) =>
      internals.onEventFrame({ type: "emit", event: "api-session/status", args: [sessionId, running] }),
    /** `api-session/activity` 中继（`args = [sessionId, updatedAt]`，用户消息的实时来路）。 */
    activity: (sessionId: string, updatedAt: number) =>
      internals.onEventFrame({ type: "emit", event: "api-session/activity", args: [sessionId, updatedAt] }),
  };
}

/** 最近一条发给 viewId 的目录列表帧的 id 序列。 */
function lastIds(frames: Captured[], viewId: string): string[] | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId || frame.type !== "subagents/list") continue;
    return (frame.entries as Entry[]).map((entry) => entry.id);
  }
  return undefined;
}

/** 最近一帧里**子代理页**手上那份父目录（`ChatState.subagent.parentEntries`）。 */
function lastParentIds(frames: Captured[], viewId: string): string[] | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId) continue;
    const source = (frame.type === "patch" ? frame.patch : frame.type === "state" ? frame.state : undefined) as
      | { subagent?: { parentEntries?: Entry[] } }
      | undefined;
    const parentEntries = source?.subagent?.parentEntries;
    if (parentEntries) return parentEntries.map((entry) => entry.id);
  }
  return undefined;
}

type TreeView = {
  root: { id: string };
  nodes: { id: string; label: string; unread?: boolean; parentSessionId: string }[];
};

/** 最近一帧**真实过线**的树补丁（`patch.subagentTree`，不是内存里现算的那份）。 */
function lastTree(frames: Captured[], viewId: string): TreeView | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId || frame.type !== "patch") continue;
    const patch = frame.patch as { subagentTree?: TreeView | null } | undefined;
    if (patch && Object.hasOwn(patch, "subagentTree")) return patch.subagentTree ?? undefined;
  }
  return undefined;
}

const view = (id: string, createdAt?: number): SubagentView => ({
  id,
  label: id,
  mode: "one-shot",
  ...(createdAt === undefined ? {} : { createdAt }),
});
const idsOf = (entries: readonly SubagentView[]) => entries.map((entry) => entry.id);

console.log("subagentOrder: 判定时间排序（纯函数 + 真控制器）");

// ---------- ① 纯函数 ----------
{
  const at = new Map([
    [ID_A, 100],
    [ID_B, 300],
    [ID_C, 200],
  ]);
  const input = [view(ID_A), view(ID_B), view(ID_C)];
  assert.deepStrictEqual(
    idsOf(orderSubagentEntries(input, at)),
    [ID_B, ID_C, ID_A],
    "按判定时间从新到旧（用户消息与 agent 收尾两类同等对待，不设优先级）",
  );
  assert.deepStrictEqual(
    idsOf(input),
    [ID_A, ID_B, ID_C],
    "纯函数：不改动入参数组（调用方手里那份目录还要给别的读取用）",
  );
  assert.deepStrictEqual(
    idsOf(orderSubagentEntries(input, new Map())),
    [ID_A, ID_B, ID_C],
    "并列（含都没有时间证据）时保持发现顺序——什么都不猜",
  );
  assert.deepStrictEqual(
    idsOf(
      orderSubagentEntries(
        [view(ID_A, 10), view(ID_B, 30), view(ID_C, 20)],
        new Map([
          [ID_A, 500],
          [ID_B, 500],
          [ID_C, 500],
        ]),
      ),
    ),
    [ID_B, ID_C, ID_A],
    "判定时间并列时按创建时刻排（更晚建的在前）——先后因此不取决于数组是怎么攒起来的",
  );
  assert.deepStrictEqual(
    idsOf(orderSubagentEntries([view(ID_A), view(ID_C)], new Map([[ID_C, 5]]))),
    [ID_C, ID_A],
    "没有时间证据的行排在最后",
  );
  console.log("  ① 纯函数：从新到旧、并列按创建时刻、不改入参 ✓");
}

// ---------- ② 用户消息时间定序 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300), childRow(ID_C, 200)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  // 目录按**发现顺序** A → B → C 进册（durable 事件那一路），排序不能是它
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);

  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "目录按 session/list 的用户消息时间排（不是发现顺序）",
  );
  console.log("  ② 用户消息最新的在前 ✓");
}

// ---------- ③ 一轮收尾把那一行提到最前；开轮不算 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300), childRow(ID_C, 200)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_C, ID_A], "前置：初始顺序按用户消息时间");

  await d.status(ID_A, true);
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "开轮（running 转 true）不是判定条目：顺序不动（生成中不许反复刷新）",
  );

  await d.status(ID_A, false);
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_A, ID_B, ID_C],
    "一轮收尾是判定条目：那一行按收尾时刻提到最前",
  );
  console.log("  ③ 收尾提最前、开轮不动 ✓");
}

// ---------- ④ 进子代理再退出来：先后不变，「在跑」不是排序依据 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300), childRow(ID_C, 200)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);
  // A 的用户消息最旧、而它正在跑：排序只看判定时间，不看驻留状态
  await d.status(ID_A, true);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_C, ID_A], "前置：在跑的那一行仍在最后");

  await d.enter("v1", ID_B);
  assert.deepStrictEqual(
    lastParentIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "子代理页的父目录快照与父页面同一个顺序",
  );

  // 退回主会话：视图离开时子代理域被回收，主会话域的目录靠 durable 事件重放重建
  await d.open("v1", ID_M);
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "进子代理再退出来先后不变——「在跑」不许把用户消息最旧的那一行提到前面",
  );
  // 三个生产者必须给同一个先后：`subagents/list` 帧、会话状态片段的 `subagentEntries`
  // （退回主会话时发的是它）、子代理页的父目录快照。少一处排序，后到的那一帧就会把
  // 界面上的先后改回去
  assert.deepStrictEqual(
    d.snapshot("v1").subagentEntries?.map((entry) => entry.id),
    [ID_B, ID_C, ID_A],
    "会话状态片段里的目录顺序与 subagents/list 帧一致",
  );
  console.log("  ④ 进出子代理：顺序只由判定时间决定（三个生产者一致）✓");
}

// ---------- ⑤ 没收尾证据的 false 不算判定条目 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300), childRow(ID_C, 200)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);

  // 没亲历过 true（重连后打底的那条 false / 迟到的同名 false）：不是一次收尾
  await d.status(ID_A, false);
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "没亲历过的 false 不改判定时间（否则重连就会把陈旧的子代理提到最前）",
  );
  await tick(1000);
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_C, ID_A],
    "收尾后的防抖标题刷新同样不改顺序（它的 session/list 没有新的用户消息）",
  );
  console.log("  ⑤ 非亲历的 false 不重排 ✓");
}

// ---------- ⑥ 列表 false 不抹掉亲历 true；重复 false 不续写时间 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  const originalNow = Date.now;
  let now = 1000;
  Date.now = () => now;
  try {
    await d.status(ID_A, true);
    state.items[1].running = false;
    await d.refresh();
    assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_A], "列表 false 不是收尾：过程不重排");
    await d.status(ID_A, false);
    assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B], "列表 false 不抹掉已亲历 true 的收尾证据");
    now = 2000;
    await d.status(ID_B, true);
    await d.status(ID_B, false);
    now = 3000;
    await d.status(ID_A, false);
    assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_A], "同名迟到 false 不能重复刷新排序");
    await d.enter("v1", ID_A);
    assert.deepStrictEqual(lastParentIds(d.frames, "v1"), [ID_B, ID_A], "收尾后进入子代理仍保留顺序");
    await d.open("v1", ID_M);
    d.catalog(ID_M, ID_A);
    d.catalog(ID_M, ID_B);
    assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_A], "父域回收重建不丢亲历收尾排序");
    assert.deepStrictEqual(d.snapshot("v1").subagentEntries?.map((entry) => entry.id), [ID_B, ID_A], "三生产者排序一致");
  } finally {
    Date.now = originalNow;
  }
  console.log("  ⑥ 列表穿插、重复 false 与收尾后进出一致 ✓");
}

// ---------- ⑦ 新账本生命周期：权威消失 / 普通化 / 删除 / 归档 / 连接收线 ----------
for (const cleanup of ["absent", "ordinary", "delete", "archive", "workspaceArchive", "workspaceReplace", "teardown"] as const) {
  const state = { items: [parentRow(), childRow(ID_A, 100)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  await d.status(ID_A, true);
  await d.status(ID_A, false);
  await d.status(ID_A, true);
  assert.ok(d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 前置有排序时间`);
  assert.ok(d.internals.subagentSettlementsPending.has(ID_A), `${cleanup}: 前置有待收尾证据`);
  assert.ok(d.internals.subagentIndex.has(ID_A), `${cleanup}: 前置有血缘索引`);
  if (cleanup === "absent" || cleanup === "ordinary") {
    state.items = cleanup === "absent" ? [parentRow()] : [parentRow(), { sessionId: ID_A, updatedAt: 100 }];
    await d.refresh();
  } else if (cleanup === "delete") {
    // 离线删除路径：仅注入缺目录与可删列表，不读取 / 删除本机会话日志。
    d.internals.findSessionDir = () => undefined;
    d.internals.sessions.push({ id: ID_A, running: false });
    await d.internals.deleteSession(ID_A);
  } else if (cleanup === "archive") {
    await d.internals.archiveSession(ID_A);
  } else if (cleanup === "workspaceArchive") {
    d.internals.onWorkspaceFrame({ type: "archived", archivedSessionIds: [ID_A] });
  } else if (cleanup === "workspaceReplace") {
    // `replace` 在**增量位**上带完整值（官方 `acceptIncrement` 的 `case 'replace'` → `replaceBaseline`）：
    // 归档集合整份替换，与 `archived` 增量同一条清理路径，不许漏。
    d.internals.onWorkspaceFrame({ type: "replace", value: { items: [], archivedSessionIds: [ID_A] } });
  } else {
    d.internals.teardownStreams();
  }
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 清理排序时间`);
  assert.ok(!d.internals.subagentSettlementsPending.has(ID_A), `${cleanup}: 清理待收尾证据`);
  assert.ok(!d.internals.subagentIndex.has(ID_A), `${cleanup}: 清理血缘索引`);
  await d.status(ID_A, false);
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 迟到 false 不复活收尾时间`);
  if (cleanup === "delete" || cleanup === "archive" || cleanup === "workspaceArchive" || cleanup === "workspaceReplace") {
    await d.refresh();
    await d.status(ID_A, true);
    await d.status(ID_A, false);
    assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 服务端残留行 / status 不复活排序账本`);
    assert.ok(!d.internals.subagentSettlementsPending.has(ID_A), `${cleanup}: 服务端残留行 / status 不复活待结算账本`);
    assert.ok(!d.internals.subagentIndex.has(ID_A), `${cleanup}: 服务端残留行 / status 不复活血缘索引`);
  }
}
console.log("  ⑦ 新账本七条清理路径与迟到帧 ✓");

// ---------- ⑧ 连接切代挡住旧在途列表；列表 true 不制造亲历开轮 ----------
{
  const state = { items: [parentRow(), { ...childRow(ID_A, 100), running: true }] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  await d.status(ID_A, false);
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_A), 100, "列表 true 不是亲历开轮：初次 status false 不记收尾");
  let release!: (value: { items: SummaryRow[] }) => void;
  d.internals.client = { listSessions: () => new Promise((resolve) => { release = resolve; }) };
  const inflight = d.refresh();
  d.internals.teardownStreams();
  release({ items: state.items });
  await inflight;
  assert.strictEqual(d.internals.subagentActivityAt.size, 0, "连接收线后旧列表响应不能重建排序账本");
  assert.strictEqual(d.internals.subagentSettlementsPending.size, 0, "连接收线后亲历证据保持清空");
  assert.strictEqual(d.internals.subagentIndex.size, 0, "连接收线后旧列表响应不能回填血缘索引");
}
console.log("  ⑧ 重连打底与在途列表切代 ✓");

// ---------- ⑨ 在途旧列表的缺席不能清掉请求期间新到 / 更新的 status 证据 ----------
for (const route of ["sessions", "titles"] as const) for (const existing of [false, true]) {
  const state = { items: [parentRow(), childRow(ID_B, 300), ...(existing ? [childRow(ID_A, 100)] : [])] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  if (existing) await d.status(ID_A, true);
  let release!: (value: { items: SummaryRow[] }) => void;
  const client = d.internals.client;
  d.internals.client = { listSessions: () => new Promise((resolve) => { release = resolve; }) };
  const inflight = route === "sessions" ? d.refresh() : d.internals.refreshSubagentTitles();
  assert.strictEqual(d.internals.subagentListLiveIds.size, 1, "已登记在途列表的实时保护集");
  await d.status(ID_A, true);
  release({ items: [parentRow(), childRow(ID_B, 300)] });
  await inflight;
  assert.strictEqual(d.internals.subagentListLiveIds.size, 0, "响应后回收实时保护集");
  assert.ok(d.internals.subagentSettlementsPending.has(ID_A), `${route}/${existing}: 旧快照缺席不清请求期间的 status true`);
  assert.ok(d.internals.subagentIndex.has(ID_A), `${route}/${existing}: 旧快照缺席不清请求期间有 status 的索引节点`);
  await d.status(ID_A, false);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B], "亲历收尾仍重排");
  // 下一份没有穿插实时更新的完整列表仍能清理，不能把保护变成永久豁免。
  d.internals.client = client;
  state.items = [parentRow(), childRow(ID_B, 300)];
  await d.refresh();
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), "后续权威缺席清理仍生效");
  assert.ok(!d.internals.subagentIndex.has(ID_A), "后续权威缺席也清理索引");
}
console.log("  ⑨ 在途旧快照不清实时新证据，后续权威清理仍生效 ✓");

// ---------- ⑩ 完整列表缺席清理索引：旧父节点不误删等待期新注册的后代 ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  assert.ok(d.internals.subagentIndex.has(ID_A), "前置：列表里的子代理已进索引");

  let release!: (value: { items: SummaryRow[] }) => void;
  d.internals.client = { listSessions: () => new Promise((resolve) => { release = resolve; }) };
  const inflight = d.refresh();
  // 等待期间实时事实：旧父节点 A 下新登记了 A1，顶层又新登记了 C
  d.internals.noteSubagentIndex(ID_A, { id: ID_A1, label: ID_A1, mode: "one-shot" });
  d.internals.noteSubagentIndex(ID_M, { id: ID_C, label: ID_C, mode: "one-shot" });

  // 旧快照整份缺席：A 被裁剪，但等待期新注册的后代 / 兄弟不是这次请求的候选
  release({ items: [parentRow()] });
  await inflight;
  assert.ok(!d.internals.subagentIndex.has(ID_A), "完整列表缺席 → 旧父节点退掉");
  assert.ok(d.internals.subagentIndex.has(ID_A1), "清理旧父节点不许误删等待期新注册的后代");
  assert.ok(d.internals.subagentIndex.has(ID_C), "清理旧节点不许误删等待期新注册的兄弟");
  assert.deepStrictEqual(
    lastTree(d.frames, "v1")?.nodes.map((node) => node.id) ?? [],
    [ID_C],
    "树收敛到等待期新注册的兄弟（旧父节点已退）",
  );

  // 下一份没有穿插实时更新的完整列表仍能清掉它们（保护不是永久豁免）
  d.internals.client = { listSessions: async () => ({ items: [parentRow()] }) };
  await d.refresh();
  assert.ok(!d.internals.subagentIndex.has(ID_A1), "后续权威缺席清理新后代");
  assert.ok(!d.internals.subagentIndex.has(ID_C), "后续权威缺席清理新兄弟");
}
console.log("  ⑩ 完整列表缺席裁剪：旧父不误杀等待期新节点 ✓");

// ---------- ⑪ 并发完整列表：先发后到的旧快照整份拒收（两个方向） ----------
{
  const state = { items: [parentRow(), childRow(ID_A, 100)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  assert.ok(d.internals.subagentIndex.has(ID_A), "前置：索引里有 child");

  let releaseOlder!: (value: { items: SummaryRow[] }) => void;
  let releaseNewer!: (value: { items: SummaryRow[] }) => void;
  let calls = 0;
  d.internals.client = {
    listSessions: () =>
      new Promise((resolve) => {
        if (calls === 0) releaseOlder = resolve;
        else releaseNewer = resolve;
        calls += 1;
      }),
  };
  const older = d.refresh();
  const newer = d.refresh();
  // 后发的新列表先回：child 已不在 → 完成清理
  releaseNewer({ items: [parentRow()] });
  await newer;
  assert.ok(!d.internals.subagentIndex.has(ID_A), "后发列表的缺席先完成裁剪");
  assert.deepStrictEqual(lastTree(d.frames, "v1")?.nodes.map((node) => node.id) ?? [], [], "树已收敛");

  // 先发的旧列表迟到且仍含 child：整份拒收，不能重建幽灵节点，也不能改标题 / running
  releaseOlder({ items: [parentRow(), childRow(ID_A, 100)] });
  await older;
  assert.ok(!d.internals.subagentIndex.has(ID_A), "先发后到的旧快照不许复活已删除节点");
  assert.deepStrictEqual(lastTree(d.frames, "v1")?.nodes.map((node) => node.id) ?? [], [], "最后一帧树仍是空");
}
console.log("  ⑪ 并发列表按已采纳水位拒收旧快照 ✓");

// 两份列表顺序返回。旧列表既可能更新已有行，也可能首次带回子代理；二者都不是实时事实。
for (const route of ["refresh", "titles"] as const) {
  for (const timed of [false, true]) {
    const d = makeDriver({ items: [parentRow(), childRow(ID_A, 100)] });
    await d.open("v1", ID_M);
    await d.refresh();
    const replies: ((value: { items: SummaryRow[] }) => void)[] = [];
    d.internals.client = { listSessions: () => new Promise(resolve => replies.push(resolve)) };
    const older = d[route]();
    const newer = d.refresh();
    const row = (id: string) => ({
      ...childRow(id, 200),
      ...(timed ? { projections: { asOfSeq: 12, values: { subagentTiming: { settledMs: 1234 } } } } : {}),
    });
    replies[0]({ items: [parentRow(), row(ID_A), row(ID_B), row(ID_C)] });
    await older;
    for (const id of [ID_A, ID_B, ID_C]) {
      assert.ok(d.internals.subagentIndex.has(id));
      assert.strictEqual(d.internals.subagentTimings.has(id), timed);
    }
    // 真正的实时中继仍须保护等待期节点。
    await d.status(ID_C, true);
    replies[1]({ items: [parentRow()] });
    await newer;
    const label = `${route}, timing=${timed}`;
    assert.deepStrictEqual(d.snapshot("v1").subagentTree?.nodes.map(n => n.id), [ID_C], `${label}：树只保留有实时证据的节点`);
    for (const id of [ID_A, ID_B]) {
      assert.ok(!d.internals.subagentIndex.has(id), `${label}：裁掉 ${id} 的索引`);
      assert.ok(!d.internals.subagentActivityAt.has(id), `${label}：裁掉 ${id} 的排序时间`);
      assert.ok(!d.internals.subagentTimings.has(id), `${label}：裁掉 ${id} 的计时`);
    }
    assert.strictEqual(d.internals.subagentActivityAt.get(ID_C), 200);
    assert.strictEqual(d.internals.subagentTimings.has(ID_C), timed);
  }
}
console.log("  先发先到的完整列表不保护后发列表中缺席的子代理 ✓");

// ---------- ⑫ helper 已判定 → 调用者续体恢复之间的收线空档 ----------
//
// `listSessionsForSubagentOrder` 返回时 `applied` 还是 true，但调用者要等一个微任务
// 才恢复。这中间可能已经收线 / 采纳了更新的列表；只信布尔快照会把旧结果写回
// cwd / 会话列表。调用者必须按**当前** generation 与已采纳序号复查。
{
  const state = { items: [parentRow(), childRow(ID_A, 100)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  assert.strictEqual(d.internals.sessionCwds.size, 2, "前置：cwd 账本已由完整列表建立");

  let release!: (value: { items: SummaryRow[] }) => void;
  const rawList = new Promise<{ items: SummaryRow[] }>((resolve) => { release = resolve; });
  d.internals.client = { listSessions: () => rawList };
  const inflight = d.refresh();
  // 关键时序：rawList 的 await 续体（helper）先恢复，然后这个回调收线，
  // 最后才是 refreshSessions 的续体。旧实现会在这之后把旧快照写回。
  void rawList.then(() => d.internals.teardownStreams());
  release({ items: state.items });
  await inflight;

  assert.strictEqual(d.internals.sessionCwds.size, 0, "收线空档里的旧快照不许重建 cwd 账本");
  assert.strictEqual(d.internals.subagentIndex.size, 0, "收线空档里的旧快照不许回填血缘索引");
  assert.ok(!d.internals.subagentIndex.has(ID_A), "旧节点不复活");
}
console.log("  ⑫ helper 返回与调用者续体之间的收线空档拒收旧快照 ✓");

// ---------- ⑬ 旧列表的「普通会话」行不能抹掉等待期间的新 catalog 身份 ----------
//
// 候选保护不能只覆盖被清理节点的后代：如果这一条本身在等待期间已经收到新事实
// （catalog / status），它已从候选里摘除，旧快照说它「不再是子代理」同样不能生效。
{
  const state = { items: [parentRow(), childRow(ID_A, 100)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  assert.ok(d.internals.subagentIndex.has(ID_A), "前置：child 已是子代理");

  let release!: (value: { items: SummaryRow[] }) => void;
  d.internals.client = { listSessions: () => new Promise((resolve) => { release = resolve; }) };
  const inflight = d.refresh();
  // 等待期间实时目录重新确认了它的子代理身份（同一 id 的新事实）
  d.internals.noteSubagentIndex(ID_M, { id: ID_A, label: "更新的目录名字", mode: "one-shot" });

  // 旧快照把它写成普通会话：不许按这一行删索引（候选保护必须包含节点自身）
  release({ items: [parentRow(), { sessionId: ID_A, updatedAt: 100, cwd: CWD }] });
  await inflight;
  assert.ok(d.internals.subagentIndex.has(ID_A), "旧列表的普通行不能抹掉等待期的新 catalog 身份");

  // 没有穿插实时事实的下一份权威列表仍可纠正（保护不是永久豁免）
  d.internals.client = { listSessions: async () => ({ items: [parentRow(), { sessionId: ID_A, updatedAt: 100, cwd: CWD }] }) };
  await d.refresh();
  assert.ok(!d.internals.subagentIndex.has(ID_A), "后续权威普通行仍能纠正索引");
}
console.log("  ⑬ 旧普通行不删等待期新目录身份（候选含节点自身）✓");

// ---------- ⑭ 用户消息的实时中继：顺序当场跟上，打开清单不再等一次列表 ----------
//
// 用户 2026-10-24 报的现场：菜单打开一秒后行才按「最后消息时间」排好。成因是「用户消息」
// 那一半只从 `session/list` 读，而打开清单那一下才会拉一整份（约一秒）。`api-session/activity`
// 是服务端在每条用户消息落盘时发的实时来路，收到就记进账本并重推目录 / 树。
{
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300), childRow(ID_C, 200)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  d.catalog(ID_M, ID_C);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B, ID_C, ID_A], "前置：按列表里的用户消息时间排");

  // A 又来了一条用户消息（服务端 event.time = 500）：不必点开清单，顺序当场翻到前面
  await d.activity(ID_A, 500);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B, ID_C], "activity 中继当场重排");
  assert.deepStrictEqual(
    lastTree(d.frames, "v1")?.nodes.map((node) => node.id) ?? [],
    [ID_A, ID_B, ID_C],
    "标题清单的树同源跟上",
  );

  // 打开标题清单时那趟整份列表回来：账本已经是同一时间，打开就是对的、不跳位
  state.items[1].updatedAt = 500;
  await d.titles();
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B, ID_C], "菜单刷新不再改顺序（一打开就是对的）");

  // 较旧的 activity 不回退时间；普通会话的用户消息不进子代理排序账本
  await d.activity(ID_A, 50);
  await d.activity(ID_M, 900);
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_A), 500, "较旧的时间不回退");
  assert.ok(!d.internals.subagentActivityAt.has(ID_M), "普通会话不进子代理排序账本");
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B, ID_C], "顺序不动");

  // 目录事实还没到也一样：初始任务先落盘（activity 先到）、`subagent/catalog` 后到。
  // 时间不许丢，否则这一行登记后仍要等菜单那次整份列表才排到位。
  await d.activity(ID_A1, 900);
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_A1), 900, "未登记的子代理也先记下时间（登记时直接用）");
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B, ID_C], "行还没登记，目录不动");
  d.catalog(ID_M, ID_A1);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A1, ID_A, ID_B, ID_C], "登记时直接用已记下的时间排");
}
console.log("  ⑭ 用户消息实时重排、目录后到也不丢时间、菜单打开不跳位 ✓");

// ---------- ⑮ 在途列表的缺席不能清掉请求期间新到的计时帧 ----------
//
// 缺陷现场：`noteSubagentTiming` 此前只把 id 从血缘索引候选里摘掉，排序候选照旧被裁。
// 于是一份缺 A 的在途列表返回后，A 的节点与计时都还在树上，`subagentActivityAt` 与
// `subagentSettlementsPending` 却被 `clearSubagentOrder` 删掉：顺序从 A、B 翻成 B、A，
// 紧接着的 status false 也补不记收尾。判据现在收敛到 `noteSubagentLiveEvidence`，
// 两套候选一起保护（计时帧与 status 中继同一性质）。
{
  // 对照组 1：等待期**没有**任何实时证据 → 旧列表照旧裁掉缺席的 id（不许把生命周期
  // 消失也保护住）。
  const state = { items: [parentRow(), childRow(ID_A, 200), childRow(ID_B, 150)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  await d.status(ID_A, true);
  assert.ok(d.internals.subagentSettlementsPending.has(ID_A), "分组 1 前置：A 有待结算证据");

  let releaseQuiet!: (value: { items: SummaryRow[] }) => void;
  d.internals.client = { listSessions: () => new Promise((resolve) => { releaseQuiet = resolve; }) };
  const quiet = d.refresh();
  releaseQuiet({ items: [parentRow(), childRow(ID_B, 150)] });
  await quiet;
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), "等待期没有实时证据：旧列表照旧清排序时间");
  assert.ok(!d.internals.subagentSettlementsPending.has(ID_A), "等待期没有实时证据：旧列表照旧清待结算证据");
  assert.ok(!d.internals.subagentIndex.has(ID_A), "等待期没有实时证据：旧列表照旧清血缘索引");
  assert.deepStrictEqual(
    lastIds(d.frames, "v1"),
    [ID_B, ID_A],
    "排序时间被清后 A 落在最后（目录行本身来自 catalog 重放，生命周期由索引 / 计时账本裁决）",
  );

  // 对照组 2：等待期来了计时帧，但**列表里这条 id 仍在** → 行为与今天一致：顺序不动，
  // 列表回来不重复推目录帧，计时照常进账本。
  {
    const state2 = { items: [parentRow(), childRow(ID_A, 200), childRow(ID_B, 150)] };
    const d2 = makeDriver(state2);
    await d2.open("v1", ID_M);
    await d2.refresh();
    d2.catalog(ID_M, ID_A);
    d2.catalog(ID_M, ID_B);
    await d2.status(ID_A, true);
    const directoryFrames = () =>
      d2.frames.filter(({ target, frame }) => target === "v1" && frame.type === "subagents/list").length;

    let releaseKept!: (value: { items: SummaryRow[] }) => void;
    const client = d2.internals.client;
    d2.internals.client = { listSessions: () => new Promise((resolve) => { releaseKept = resolve; }) };
    const kept = d2.refresh();
    d2.internals.onControlFrame({
      type: "projection",
      sessionId: ID_A,
      seq: 40,
      changes: [{ key: "subagentTiming", val: { settledMs: 888 } }],
    });
    const afterFrame = directoryFrames();
    releaseKept({ items: [parentRow(), childRow(ID_A, 200), childRow(ID_B, 150)] });
    await kept;
    d2.internals.client = client;
    assert.deepStrictEqual(d2.internals.subagentTimings.get(ID_A), { settledMs: 888 }, "计时帧照常进账本");
    assert.strictEqual(d2.internals.subagentActivityAt.get(ID_A), 200, "排序时间仍取列表行，不被计时帧改写");
    assert.ok(d2.internals.subagentSettlementsPending.has(ID_A), "开轮证据不受列表刷新影响");
    assert.deepStrictEqual(lastIds(d2.frames, "v1"), [ID_A, ID_B], "列表里 id 仍在：顺序不变");
    assert.strictEqual(directoryFrames(), afterFrame, "列表里 id 仍在：回来时不重复推目录帧");
  }

  // 主场景：等待期间的计时帧是更新的存活证据 → 排序时间、待结算证据与计时都保住，
  // 紧接着的收尾 false 仍能补记判定时间并重排。
  {
    const state3 = { items: [parentRow(), childRow(ID_A, 200), childRow(ID_B, 150), childRow(ID_C, 3000)] };
    const d3 = makeDriver(state3);
    await d3.open("v1", ID_M);
    await d3.refresh();
    d3.catalog(ID_M, ID_A);
    d3.catalog(ID_M, ID_B);
    d3.catalog(ID_M, ID_C);
    assert.deepStrictEqual(lastIds(d3.frames, "v1"), [ID_C, ID_A, ID_B], "主场景前置：按用户消息时间排");
    await d3.status(ID_A, true);
    assert.ok(d3.internals.subagentSettlementsPending.has(ID_A), "主场景前置：A 有待结算证据");

    const originalNow = Date.now;
    let now = 5000;
    Date.now = () => now;
    try {
      let releaseLive!: (value: { items: SummaryRow[] }) => void;
      const client = d3.internals.client;
      d3.internals.client = { listSessions: () => new Promise((resolve) => { releaseLive = resolve; }) };
      const inflight = d3.refresh();
      assert.strictEqual(d3.internals.subagentListLiveIds.size, 1, "已登记在途列表的实时保护集");
      d3.internals.onControlFrame({
        type: "projection",
        sessionId: ID_A,
        seq: 30,
        changes: [{ key: "subagentTiming", val: { settledMs: 777 } }],
      });
      releaseLive({ items: [parentRow(), childRow(ID_B, 150), childRow(ID_C, 3000)] });
      await inflight;

      assert.strictEqual(
        d3.internals.subagentActivityAt.get(ID_A),
        200,
        "计时帧是等待期的实时存活证据：排序时间不许被旧列表裁掉",
      );
      assert.ok(d3.internals.subagentSettlementsPending.has(ID_A), "待结算证据同样保住（两本账同一个判定）");
      assert.deepStrictEqual(d3.internals.subagentTimings.get(ID_A), { settledMs: 777 }, "计时账本照旧保留（节点还在树上）");
      assert.deepStrictEqual(lastIds(d3.frames, "v1"), [ID_C, ID_A, ID_B], "旧快照的缺席已过期：顺序不变");

      // 收尾那一刻仍能补记（缺陷版本里这一步丢的是整条证据）
      now = 6000;
      await d3.status(ID_A, false);
      assert.strictEqual(d3.internals.subagentActivityAt.get(ID_A), 6000, "收尾 false 仍能补记判定时间");
      assert.ok(!d3.internals.subagentSettlementsPending.has(ID_A), "收尾证据一次性消费（不重复结算）");
      assert.deepStrictEqual(lastIds(d3.frames, "v1"), [ID_A, ID_C, ID_B], "补记的收尾时间真的参与排序");

      // 保护不是永久豁免：下一份没有任何实时证据的完整列表仍照旧清理缺席的 id
      d3.internals.client = client;
      state3.items = [parentRow(), childRow(ID_B, 150), childRow(ID_C, 3000)];
      await d3.refresh();
      assert.ok(!d3.internals.subagentActivityAt.has(ID_A), "后续权威缺席照旧清排序时间");
      assert.ok(!d3.internals.subagentIndex.has(ID_A), "后续权威缺席照旧清血缘索引");
      assert.strictEqual(d3.internals.subagentTimings.get(ID_A), undefined, "后续权威缺席照旧清计时");
      await d3.status(ID_A, false);
      assert.ok(!d3.internals.subagentActivityAt.has(ID_A), "迟到 false 不复活已清理的排序时间");
    } finally {
      Date.now = originalNow;
    }
  }
}
console.log("  ⑮ 在途列表保护计时帧：两本账同进退、收尾可补记、无证据仍裁剪、在场不重推 ✓");

// ---------- ⑯ 新建子代理在登记时按创建时刻打底：打开清单前已排好，清单刷新不再改顺序 ----------
//
// 缺陷现场：DSH 0.2.3-alpha.1 起，子代理的初始委派任务是 `agent-message`，服务端不再为
// 它发 `api-session/activity`，`session/list` 的 `lastPromptAt` 也不计入它。登记时排序
// 账本没有这一条 → 新子代理排在旧子代理后面；打开标题清单那趟 `session/list` 才把
// `updatedAt`（= `createdAt`）写进账本 → 当场跳到最前。
{
  const state = { items: [parentRow(), childRow(ID_B, 300)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_B);
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_B], "前置：旧子代理 B 的判定时间是 300");

  // A 建立：目录事件带 childCreatedAt（makeDriver.catalog 按 seq 递增）→ 登记即写进账本
  d.catalog(ID_M, ID_A);
  const createdAtA = d.internals.subagentIndex.get(ID_A)?.createdAt;
  assert.strictEqual(typeof createdAtA, "number", "A 的目录事实带创建时刻");
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_A), createdAtA, "登记时即把创建时刻记进排序账本");
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B], "不依赖 session/list：A 一登记就排到最前");

  // 打开标题清单那趟 session/list 回来：updatedAt 等于 createdAt，不再是更新的时间，不重排
  state.items.push(childRow(ID_A, createdAtA));
  await d.titles();
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_A, ID_B], "打开清单后顺序不变");
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_A), createdAtA, "同值的清单时间不改写账本");

  // 投影路径同一条漏斗：`subagentCatalog` 投影新增的行拿到 createdAt 也当场打底
  d.internals.onControlFrame({
    type: "projection",
    sessionId: ID_M,
    seq: 500,
    changes: [{
      key: "subagentCatalog",
      val: [{ id: ID_C, createdAt: 200000, mode: "one-shot", label: ID_C }],
    }],
  });
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_C), 200000, "投影登记的行也以 createdAt 打底");
  assert.deepStrictEqual(lastIds(d.frames, "v1"), [ID_C, ID_A, ID_B], "投影新行 C 同样当场排好，不依赖清单刷新");
}
console.log("  ⑯ 新建子代理登记即按创建时刻打底，打开清单不再跳位 ✓");

// ---------- ⑰ 已归档 / 已删除子代理的目录重放不能重新打底排序时间 ----------
//
// 归档 / 删除会清掉排序时间与血缘索引，但父会话目录里的行还留着（标题树按账本过滤）。
// `subagent/catalog` 事件重放与 `subagentCatalog` 投影重放都会再进 `mergeSubagentEntries`；
// 打底必须与 `noteSubagentIndex` 使用同一删除 / 归档判据，也不能挡住新子代理正常打底。
for (const cleanup of ["archive", "delete"] as const) {
  const state = { items: [parentRow(), childRow(ID_A, 100), childRow(ID_B, 300)] };
  const d = makeDriver(state);
  await d.open("v1", ID_M);
  await d.refresh();
  d.catalog(ID_M, ID_A);
  d.catalog(ID_M, ID_B);
  assert.ok(d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 前置 A 有排序时间`);
  if (cleanup === "archive") {
    await d.internals.archiveSession(ID_A);
  } else {
    d.internals.findSessionDir = () => undefined;
    d.internals.sessions.push({ id: ID_A, running: false });
    await d.internals.deleteSession(ID_A);
  }
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 清理后无排序时间`);
  assert.ok(!d.internals.subagentIndex.has(ID_A), `${cleanup}: 清理后无血缘索引`);

  // 第一路：父会话日志里的 `subagent/catalog` durable 事件重放（真适配器 → registerSubagent）。
  d.catalog(ID_M, ID_A);
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 目录事件重放不重填排序时间`);
  assert.ok(!d.internals.subagentIndex.has(ID_A), `${cleanup}: 目录事件重放不重填血缘索引`);

  // 第二路：`subagentCatalog` 投影重放（控制器的投影入口）。
  const scope = d.internals.scopes.get(ID_M)!;
  d.internals.applySubagentCatalogProjection(
    scope,
    [{ id: ID_A, createdAt: 900000, mode: "one-shot", label: ID_A }],
    true,
  );
  assert.ok(!d.internals.subagentActivityAt.has(ID_A), `${cleanup}: 投影重放不重填排序时间`);
  assert.ok(!d.internals.subagentIndex.has(ID_A), `${cleanup}: 投影重放不重填血缘索引`);

  // 同一批投影里的正常新子代理仍按创建时刻打底：守卫不能误伤新行。
  d.internals.applySubagentCatalogProjection(
    scope,
    [{ id: ID_C, createdAt: 900000, mode: "one-shot", label: ID_C }],
    true,
  );
  assert.strictEqual(d.internals.subagentActivityAt.get(ID_C), 900000, `${cleanup}: 未归档新子代理仍正常打底`);
  assert.ok(d.internals.subagentIndex.has(ID_C), `${cleanup}: 未归档新子代理仍进血缘索引`);
  assert.strictEqual(lastIds(d.frames, "v1")?.[0], ID_C, `${cleanup}: 新子代理仍按创建时刻排到最前`);
}
console.log("  ⑰ 归档 / 删除后的目录事件与投影重放不重填排序时间 ✓");

console.log("\nsubagentOrder: all assertions passed");
