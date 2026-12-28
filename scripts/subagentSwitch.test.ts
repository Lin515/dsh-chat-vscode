/**
 * 子代理切换的**行为级**回归（驱动真 `ChatController`，不是读源码正则）。
 *
 * 用户 2026-09-24 报障的现场：主会话 M 有子代理 A、B——从 M 进 A 时父目录快照是
 * [A, B]（官方口径）；**再从 A 切到 B 时，只剩 B 自己**，同级兄弟不可见（观感上像
 * 又下钻了一层）。根因（离线回路 2026-09-25 实证）：
 *
 * 1. 视图离开会话时域被整个回收（`bindViewToSession` → `dropViewers` →
 *    `destroyScope`）——M 的域在第一跳就没了，建 B 域时父域不在 `scopes` 里，
 *    `subagentSiblings` 只能落空，快照里只剩「兜底自己」那一行（label 还退回会话
 *    id，看起来像一串乱码名字）；
 * 2. 异步的 `fetchParentCatalog` 其实补齐了（日志「父目录（投影）2 条」），但它最后
 *    用 `syncSubagentContext(本会话id)` 通知——那条函数通知的是「正在看它的**子代理**
 *    的窗口」，看 B 的窗口永远收不到修正帧，缺陷不自愈。
 *
 * 修法：切换时把**手里的父目录**随行传给新域（`openSubagent` → `openSession` →
 * `ensureScope` 的 seed）；`refreshSubagentCatalog` 补齐共享目录后向所有直接子域
 * 下发修正的 subagent 上下文。这条兄弟切换的回归继续保留。
 *
 * 用户 2026-10-20 追加：标题清单改成**整棵多层树**，从 M 可直接点 A1（A 的下级），
 * 目标父会话必须是 A；只靠 `session/list` 的 `parentSessionId` + 自身 `subagent`
 * 身份投影也要能重建同一棵树（场景三、四）。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、
 * 无网络、无 token、亚秒级）。
 */
import assert from "node:assert";
import type { SessionScope } from "../src/dsh/scope";

process.on("unhandledRejection", (error) => {
  console.error("[subagentSwitch] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

// 动态 import：让 alias（esbuild 打包期）把 controller 依赖的 vscode 换成 stub。
const { ChatController } = await import("../src/dsh/controller");

const ID_M = "session-main";
const ID_A = "child-aaaa";
const ID_B = "child-bbbb";
const ID_A1 = "grandchild-cccc";
const LABEL_A = "子代理A";
const LABEL_B = "子代理B";
const LABEL_A1 = "子代理A1";

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}
type SubagentEntry = { id: string; label: string };
type SubagentContext = { parentSessionId?: string; parentEntries: SubagentEntry[] };
type SessionRow = {
  sessionId: string;
  updatedAt: number;
  cwd: string;
  origin?: string;
  parentSessionId?: string;
  running?: boolean;
  projections?: { asOfSeq: number; values: Record<string, unknown> };
};

/**
 * 静默假客户端：只实现本场景碰到的面（目录走 `session/projections`）。
 * `parentCatalog` 是主会话 M 的 `subagentCatalog` 投影；其它会话给空目录
 * （否则每个子代理域都会把 M 的下级当成自己的下级）。
 */
const fakeClient = (items: SessionRow[] = [], parentCatalog: SubagentEntry[] = [
  { id: ID_A, label: LABEL_A, mode: "one-shot" },
  { id: ID_B, label: LABEL_B, mode: "one-shot" },
]) => ({
  async listSessions() {
    return { items };
  },
  async request(method: string) {
    if (method === "commands/list") return [];
    return undefined;
  },
  /** 父会话（M）的 `session/projections`：subagentCatalog 投影由调用方给；其它会话为空。 */
  async sessionProjections(sessionId?: string) {
    if (sessionId !== undefined && sessionId !== ID_M) return { values: {} };
    return {
      values: {
        subagentCatalog: parentCatalog,
      },
    };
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
      map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

function makeController(items: SessionRow[] = [], parentCatalog?: SubagentEntry[]) {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  const subscription = (
    controller as never as {
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
    }
  ).subscribe((target, frame) => frames.push({ target, frame }));
  const c = controller as unknown as {
    bindView(viewId: string): void;
    openSession(viewId: string, sessionId: string, subagent?: unknown, seed?: unknown): Promise<void>;
    openSubagent(viewId: string, id: string): Promise<void>;
    refreshSessions(): Promise<void>;
    snapshotFor(viewId: string): Record<string, unknown>;
    registerSubagent(scope: unknown, entry: unknown): void;
    onEventFrame(frame: Record<string, unknown>): Promise<void>;
    deliver(sessionId: string, frame: Record<string, unknown>): void;
    setSessionUnread(sessionId: string, unread: boolean): void;
    teardownStreams(): void;
    subagentIndex: Map<string, { id: string; label?: string }>;
    leftGeneratingSessionIds: Set<string>;
    client: unknown;
    connection: string;
    scopes: Map<string, unknown>;
  };
  c.client = (parentCatalog === undefined ? fakeClient(items) : fakeClient(items, parentCatalog)) as never;
  c.connection = "connected";
  return { c, frames };
}

/** 最近一帧发给 viewId 的完整状态快照。 */
function lastState(frames: Captured[], viewId: string): Record<string, unknown> | undefined {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const { target, frame } = frames[i];
    if (target === viewId && frame.type === "state") return frame.state as Record<string, unknown>;
  }
  return undefined;
}

function subagentOf(state: Record<string, unknown> | undefined): SubagentContextViewOf {
  const sub = state?.subagent as { parentSessionId?: string; parentEntries?: SubagentEntry[] } | undefined;
  return { parentSessionId: sub?.parentSessionId, parentEntries: sub?.parentEntries ?? [] };
}
type SubagentContextViewOf = { parentSessionId?: string; parentEntries: SubagentEntry[] };

type TreeOf = {
  root: { id: string; title: string };
  nodes: { id: string; label: string; mode: string; parentSessionId: string; depth: number; unread?: boolean }[];
};

/** 帧（patch 或 state）里的子代理树。 */
function treeOf(state: Record<string, unknown> | undefined): TreeOf | undefined {
  return state?.subagentTree as TreeOf | undefined;
}

/**
 * 最近一条**真实过线的**树补丁（`patch.subagentTree`）。
 *
 * 只看内存里的 `subagentTreeOf` 会漏掉「账本算对了、最后一帧却是旧的」这类缺陷：
 * `syncSubagentActivity` 先推一帧（旧未读），随后的未读结算必须再推一帧收尾。
 */
function lastTreePatch(frames: Captured[], viewId: string): TreeOf | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId || frame.type !== "patch") continue;
    const patch = frame.patch as { subagentTree?: TreeOf | null } | undefined;
    if (patch && Object.hasOwn(patch, "subagentTree")) return patch.subagentTree ?? undefined;
  }
  return undefined;
}

const idsOf = (context: SubagentContextViewOf) => context.parentEntries.map((entry) => entry.id);
const hasBoth = (context: SubagentContextViewOf) => idsOf(context).includes(ID_A) && idsOf(context).includes(ID_B);

/** 帧（patch 或 state）里带的子代理上下文目录。 */
function entriesInFrame(frame: Record<string, unknown>): SubagentEntry[] {
  if (frame.type === "patch") {
    return (frame.patch as { subagent?: { parentEntries?: SubagentEntry[] } } | undefined)?.subagent?.parentEntries ?? [];
  }
  if (frame.type === "state") {
    return (frame.state as { subagent?: { parentEntries?: SubagentEntry[] } } | undefined)?.subagent?.parentEntries ?? [];
  }
  return [];
}

console.log("subagentSwitch: 驱动真控制器（offline stub）");

// ---------- 场景一：M → A → B（报障现场） ----------
{
  const { c, frames } = makeController();
  c.bindView("v1");
  await c.openSession("v1", ID_M);
  const mScope = c.scopes.get(ID_M);
  assert.ok(mScope, "M 的域应已建立（回路自身前提）");
  // 目录进册走真实入口 registerSubagent（durable 事件那一路的落点）
  c.registerSubagent(mScope, { id: ID_A, label: LABEL_A, mode: "one-shot", activity: "inactive" });
  c.registerSubagent(mScope, { id: ID_B, label: LABEL_B, mode: "one-shot", activity: "inactive" });
  frames.length = 0;

  await c.openSubagent("v1", ID_A);
  const hop1 = subagentOf(lastState(frames, "v1"));
  assert.ok(
    hasBoth(hop1),
    `第一跳快照下拉应是父层目录 [${ID_A}, ${ID_B}]，实际 [${idsOf(hop1).join(", ")}]`,
  );
  console.log(`  第一跳 parent=${hop1.parentSessionId} entries=[${idsOf(hop1).join(", ")}] ✓`);
  frames.length = 0;

  await c.openSubagent("v1", ID_B);
  const hop2 = subagentOf(lastState(frames, "v1"));
  console.log(
    `  第二跳 parent=${hop2.parentSessionId} entries=[${hop2.parentEntries.map((e) => `${e.label}<${e.id}>`).join(", ")}]`,
  );
  assert.ok(
    hop2.parentSessionId === ID_M,
    `第二跳层级不变深：parent 仍是主会话 ${ID_M}，实际 ${String(hop2.parentSessionId)}`,
  );
  assert.ok(
    hasBoth(hop2),
    `第二跳快照下拉仍应列出父层目录（兄弟 [${ID_A}, ${ID_B}]），实际 [${hop2.parentEntries.map((e) => `${e.label}<${e.id}>`).join(", ")}]`,
  );
  const current = hop2.parentEntries.find((entry) => entry.id === ID_B);
  assert.ok(
    current?.label === LABEL_B,
    `切换入口的显示名取目录行 label（${LABEL_B}），不退回会话 id；实际 ${String(current?.label)}`,
  );
  console.log("  M → A → B：目录随行、兄弟父会话不变、显示名同源 ✓");
}

// ---------- 场景二：恢复路径直接落到子代理页（父域不在），异步回填要能到屏 ----------
{
  const { c, frames } = makeController();
  c.bindView("v2");
  // 不清帧：假 RPC 在微任务里就落回，回填帧可能先于 await 恢复到达——
  // 断言看「整段里有没有回填 patch + 最终态」，不依赖帧的绝对时序
  await c.openSession("v2", ID_B, { parentSessionId: ID_M, mode: "one-shot" });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const subagentFrames = frames.filter(
    ({ target, frame }) => target === "v2" && entriesInFrame(frame).length > 0,
  );
  const lastEntries = subagentFrames.length ? entriesInFrame(subagentFrames[subagentFrames.length - 1].frame) : [];
  const backfilledByPatch = frames.some(
    ({ target, frame }) => target === "v2" && frame.type === "patch" && entriesInFrame(frame).some((entry) => entry.id === ID_A),
  );
  console.log(
    `  恢复路径：subagent 帧 ${subagentFrames.length} 条，最终 entries=[${lastEntries.map((e) => e.id).join(", ")}]`,
  );
  assert.ok(
    backfilledByPatch,
    "父域不在时补齐的父目录（含兄弟）必须发到看这个会话的窗口（不自愈就是报障现场）",
  );
  assert.ok(
    lastEntries.some((entry) => entry.id === ID_A) && lastEntries.some((entry) => entry.id === ID_B),
    `回填收敛后界面上的目录应是 [${ID_A}, ${ID_B}]，实际 [${lastEntries.map((e) => e.id).join(", ")}]`,
  );
  console.log("  恢复路径：回填到屏、最终态含兄弟 ✓");
}

// ---------- 场景三：多层树（用户 2026-10-20 口径） ----------
//
// M → A → A1：标题点击后的清单要同时列出 A（第 1 层，与 M 同级对齐）与 A1
// （第 2 层）。从 M 直接点 A1 也要能进——父会话是它的**真实父会话 A**，不是 M。
{
  // 这个场景只要 M 的下级 A：A 的下级 A1 由手工注册给 A 的域，避免假服务端把 B
  // 也列成 M 的下级、让树里多出一行测试没准备的节点。
  const { c, frames } = makeController([], [{ id: ID_A, label: LABEL_A, mode: "continuable" }]);
  c.bindView("v3");
  await c.openSession("v3", ID_M);
  const mScope = c.scopes.get(ID_M);
  assert.ok(mScope, "M 的域应已建立（多层树前提）");
  c.registerSubagent(mScope, { id: ID_A, label: LABEL_A, mode: "continuable", activity: "inactive" });

  await c.openSubagent("v3", ID_A);
  const aScope = c.scopes.get(ID_A);
  assert.ok(aScope, "A 的域应已建立（先注册它的下级）");
  c.registerSubagent(aScope, { id: ID_A1, label: LABEL_A1, mode: "one-shot", activity: "inactive" });

  // 回到顶层会话：此时树必须已经包含 A 与 A1（A1 是 A 的下级）
  await c.openSession("v3", ID_M);
  const top = treeOf(lastState(frames, "v3"));
  assert.ok(top, "顶层会话也要收到 subagentTree（标题入口的数据）");
  assert.strictEqual(top.root.id, ID_M, "树根是顶层会话 M");
  assert.deepStrictEqual(
    top.nodes.map((node) => `${node.id}@${String(node.depth)}<${node.parentSessionId}>`),
    [`${ID_A}@1<${ID_M}>`, `${ID_A1}@2<${ID_A}>`],
    "树节点先序、A 是第 1 层（与 M 同级）、A1 是第 2 层且父是 A",
  );

  // 从顶层直接点第 2 层：真实父会话必须是 A（点任意一层都算切换）
  frames.length = 0;
  await c.openSubagent("v3", ID_A1);
  const state = lastState(frames, "v3");
  const context = subagentOf(state);
  assert.strictEqual(context.parentSessionId, ID_A, "A1 的父会话是 A（不是顶层 M）");
  assert.strictEqual(treeOf(state)?.root.id, ID_M, "看子代理页时树根仍是顶层会话");
  const a1 = treeOf(state)?.nodes.find((node) => node.id === ID_A1);
  assert.strictEqual(a1?.label, LABEL_A1, "当前子代理在树里的显示名来自目录 / 标题账本");
  console.log("  M → A → A1：多层树、真实父会话、点任意一层可切换 ✓");
}

// ---------- 场景四：仅凭 session/list 重建多层树（不打开任何子代理） ----------
//
// 跨进程 / 别的窗口建出来的子代理只会出现在会话列表里：每一行带 `parentSessionId`
// 与自身的 `subagent` 身份投影。标题清单必须能只靠这份列表画出多层树。
{
  const cwd = "C:/work/demo";
  const rows: SessionRow[] = [
    { sessionId: ID_M, updatedAt: 1, cwd, projections: { asOfSeq: 1, values: { title: "主会话" } } },
    {
      sessionId: ID_A,
      updatedAt: 2,
      cwd,
      origin: "subagent",
      parentSessionId: ID_M,
      projections: {
        asOfSeq: 2,
        values: { subagent: { mode: "continuable", label: LABEL_A, seq: 1 }, title: "A 的标题" },
      },
    },
    {
      sessionId: ID_A1,
      updatedAt: 3,
      cwd,
      origin: "subagent",
      parentSessionId: ID_A,
      projections: {
        asOfSeq: 3,
        values: { subagent: { mode: "one-shot", label: LABEL_A1, seq: 1 } },
      },
    },
  ];
  // 这个场景只靠 `session/list` 建树：目录投影给空，免得假服务端的默认目录混进来。
  const { c } = makeController(rows, []);
  c.bindView("v4");
  await c.refreshSessions();
  await c.openSession("v4", ID_M);
  const tree = treeOf(c.snapshotFor("v4"));
  assert.strictEqual(tree?.root.id, ID_M, "列表里主会话是树根");
  assert.strictEqual(tree?.root.title, "主会话", "树根标题来自会话列表");
  assert.deepStrictEqual(
    tree?.nodes.map((node) => `${node.id}@${String(node.depth)}<${node.parentSessionId}>`),
    [`${ID_A}@1<${ID_M}>`, `${ID_A1}@2<${ID_A}>`],
    "只看 session/list 也能画出 A → A1 的多层树",
  );
  assert.strictEqual(
    tree?.nodes.find((node) => node.id === ID_A)?.label,
    LABEL_A,
    "显示名优先取自身子代理身份投影里的 label",
  );
  console.log("  session/list 单源重建多层树 ✓");
}

// ---------- 场景五：树行显示名（list-only 标题 → 后续变化 → 真 label 优先） ----------
//
// 父目录里没有这一行、也没打开子代理域时，树完全靠 `session/list`：标题账本必须
// 在**发帧那一刻**生效，且不能被后续重放写回索引（回退标题不是真 label）。
{
  const cwd = "C:/work/demo";
  const TITLE_1 = "第一条工作流标题";
  const TITLE_2 = "更新后的工作流标题";
  const LABEL = "真正的描述符名字";
  const state: SessionRow[] = [
    { sessionId: ID_M, updatedAt: 1, cwd, projections: { asOfSeq: 1, values: { title: "主会话" } } },
    {
      sessionId: ID_A,
      updatedAt: 2,
      cwd,
      origin: "subagent",
      parentSessionId: ID_M,
      projections: {
        asOfSeq: 2,
        values: { subagent: { mode: "one-shot", seq: 1 }, title: TITLE_1 },
      },
    },
  ];
  // 父目录投影不提供这个子代理（否则会从真实目录拿到描述符 label，测不到标题兜底）
  const { c, frames } = makeController(state, []);
  c.bindView("v5");
  await c.openSession("v5", ID_M);
  await c.refreshSessions();

  assert.strictEqual(
    lastTreePatch(frames, "v5")?.nodes[0]?.label,
    TITLE_1,
    "只靠 session/list 的标题账本也要让树行显示标题（不是会话 id）",
  );
  assert.strictEqual(
    c.subagentIndex.get(ID_A)?.label,
    undefined,
    "回退标题不许写进血缘索引冒充真 label",
  );

  state[1] = {
    ...state[1],
    projections: {
      asOfSeq: 3,
      values: { subagent: { mode: "one-shot", seq: 1 }, title: TITLE_2 },
    },
  };
  await c.refreshSessions();
  assert.strictEqual(
    lastTreePatch(frames, "v5")?.nodes[0]?.label,
    TITLE_2,
    "后续标题变化要在下一次发帧现算出来（索引里没有旧标题挡路）",
  );

  state[1] = {
    ...state[1],
    projections: {
      asOfSeq: 4,
      values: { subagent: { mode: "one-shot", label: LABEL, seq: 2 }, title: TITLE_1 },
    },
  };
  await c.refreshSessions();
  assert.strictEqual(
    lastTreePatch(frames, "v5")?.nodes[0]?.label,
    LABEL,
    "真 label 优先于会话标题",
  );
  assert.strictEqual(c.subagentIndex.get(ID_A)?.label, LABEL, "真 label 才进索引");
  console.log("  树行显示名：list-only 标题 / 后续变化 / 真 label 优先 ✓");
}

// ---------- 场景六：索引内节点的未读变化必须落到**最后一帧**树补丁 ----------
//
// 真实时序：`api-session/status` 先经 `syncSubagentActivity` 推一帧树（此刻未读还是
// false），随后 `settleRunningChange` 才记未读。只改内存账本不发帧的话，界面停在
// 「已完成」之前的旧树上。读后消除同样要再发一帧。
{
  const cwd = "C:/work/demo";
  const state: SessionRow[] = [
    { sessionId: ID_M, updatedAt: 1, cwd },
    {
      sessionId: ID_A,
      updatedAt: 2,
      cwd,
      origin: "subagent",
      parentSessionId: ID_M,
      projections: { asOfSeq: 2, values: { subagent: { mode: "one-shot", seq: 1 }, title: "收尾的子代理" } },
    },
  ];
  const { c, frames } = makeController(state);
  c.bindView("v6");
  await c.openSession("v6", ID_M);
  await c.refreshSessions();

  c.leftGeneratingSessionIds.add(ID_A);
  frames.length = 0;
  await c.onEventFrame({ type: "emit", event: "api-session/status", args: [ID_A, false] });
  assert.strictEqual(
    lastTreePatch(frames, "v6")?.nodes[0]?.unread,
    true,
    "完成未读结算之后必须再推一帧树，最后一帧的 unread 是 true",
  );

  frames.length = 0;
  c.setSessionUnread(ID_A, false);
  assert.strictEqual(
    lastTreePatch(frames, "v6")?.nodes[0]?.unread,
    false,
    "读后消除也要发一帧树（否则蓝点会留在标题清单里）",
  );
  console.log("  索引内节点未读：完成 true / 读后 false 的最终 wire patch 一致 ✓");
}

// ---------- 场景七：旧连接迟到的目录快照不得回填已清理的索引 ----------
//
// `refreshSubagentCatalog` 在 await 后写目录并登记血缘。
// 连接收线（清空索引）后才返回的结果必须整条丢弃；否则删掉 / 换掉的节点会从旧快照
// 里「复活」，下一次读树又把它画出来。
{
  const cwd = "C:/work/demo";
  const state: SessionRow[] = [
    { sessionId: ID_M, updatedAt: 1, cwd },
    { sessionId: ID_A, updatedAt: 2, cwd, origin: "subagent", parentSessionId: ID_M },
  ];
  const { c } = makeController(state);
  const client = c.client as unknown as {
    sessionProjections(parentId: string): Promise<unknown>;
  };
  let releaseProjections!: (value: unknown) => void;
  client.sessionProjections = () =>
    new Promise((resolve) => {
      releaseProjections = resolve;
    });

  c.bindView("v7");
  await c.openSession("v7", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  assert.ok(c.subagentIndex.has(ID_A), "前置：建域时地址已登记进索引");
  c.teardownStreams();
  assert.strictEqual(c.subagentIndex.size, 0, "连接收线清空索引");

  releaseProjections({
    values: {
      subagentCatalog: [
        { id: ID_A, mode: "one-shot", label: LABEL_A },
        { id: ID_B, mode: "one-shot", label: LABEL_B },
      ],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.strictEqual(
    c.subagentIndex.size,
    0,
    "旧连接迟到的目录快照不许把已清理的节点重新登记回血缘索引",
  );
  console.log("  旧连接迟到的目录快照不回填索引 ✓");
}

// ---------- 场景八：重开已有子代理域不把会话标题冻成真 label ----------
//
// `ensureScope` 的 existing 分支会重新登记地址。它只能登记**描述符 label**；
// 会话标题是显示名兜底，写进索引后就再也不会跟着后续标题变化更新了。
{
  const cwd = "C:/work/demo";
  const TITLE_1 = "打开时的会话标题";
  const TITLE_2 = "后来更新的会话标题";
  const state: SessionRow[] = [
    { sessionId: ID_M, updatedAt: 1, cwd },
    { sessionId: ID_A, updatedAt: 2, cwd, origin: "subagent", parentSessionId: ID_M },
  ];
  const { c, frames } = makeController(state);
  // 父目录投影不提供这个子代理（否则会从真实目录拿到描述符 label，测不到标题兜底）
  (c.client as unknown as { sessionProjections(): Promise<unknown> }).sessionProjections =
    async () => ({ values: {} });
  c.bindView("v8");
  await c.openSession("v8", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  const scope = c.scopes.get(ID_A) as {
    adapter?: { selfDescriptorLabel(): string | undefined; sessionTitle(): string | undefined };
  };
  assert.ok(scope && scope.adapter, "子代理域已建立且带适配器");
  let currentTitle = TITLE_1;
  // 只替换求职口径的两个方法，保留适配器其余能力（快照等）
  scope.adapter.selfDescriptorLabel = () => undefined;
  scope.adapter.sessionTitle = () => currentTitle;

  // 同一 scope 再次 ensureScope（真实入口：另一个窗口也打开同一子代理，existing 分支）
  await c.openSession("v8b", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  assert.strictEqual(
    c.subagentIndex.get(ID_A)?.label,
    undefined,
    "会话标题不能被登记成真 label（只有描述符 label 才有这个资格）",
  );
  assert.strictEqual(lastTreePatch(frames, "v8")?.nodes[0]?.label, TITLE_1, "树行仍按当前标题显示");

  currentTitle = TITLE_2;
  await c.refreshSessions();
  assert.strictEqual(
    lastTreePatch(frames, "v8")?.nodes[0]?.label,
    TITLE_2,
    "后续会话标题变化仍要现算到树行（旧标题不许冻在索引里）",
  );
  console.log("  重开已有域：会话标题不冒充真 label，后续标题仍更新 ✓");
}

console.log("subagentSwitch: 切换目录随行、回填到屏、多层树可切换、显示名同源、未读落帧、迟到 RPC 不回填、标题不冻结 ✓");

// ---------- 场景九～十三：目录复用（权威快照优先，HTTP 只补必要） ----------
//
// 用户口径：正常已打开会话的目录由 `session/follow` 开帧与 `session/control` baseline
// 的完整投影折叠带回；开域 / 重连 / 打开面板都不再无条件拉整份 `session/projections`。
// 只有目录没有权威结论（或父域不在）时才补，且补来的旧水位结果不许覆盖 live；同一条
// client 的 socket 自动重连（不走 `teardownStreams`）也必须让旧代次失效并重新补父目录。
//
// vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、无 token）。

interface CatalogEntry extends SubagentEntry {
  mode: "one-shot" | "continuable";
  createdAt?: number;
  activity?: "running" | "inactive";
}

interface Gate<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

const gateOf = <T>(): Gate<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** 让排队的微任务 / 定时器续体跑完（控制器里有几处 `void` 的异步链）。 */
const flush = async (rounds = 2): Promise<void> => {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** 子代理目录复用的驱动：可推 follow 开帧 / control baseline 与 live 投影帧，并计 RPC 次数。 */
function makeCatalogDriver(options: {
  items?: SessionRow[];
  projections?: (sessionId: string) => Promise<unknown>;
} = {}) {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  controller.subscribe((target, frame) => frames.push({ target, frame: frame as never }));
  const projectionCalls: string[] = [];
  const followCalls = new Map<string, number>();
  const followItems = new Map<string, (frame: Record<string, unknown>) => void>();
  let controlItem: ((frame: Record<string, unknown>) => void) | undefined;
  const client = {
    async listSessions() {
      return { items: options.items ?? [] };
    },
    async request(method: string) {
      if (method === "commands/list") return [];
      if (method === "schedule/catalog") return [];
      return undefined;
    },
    sessionProjections(sessionId: string) {
      projectionCalls.push(sessionId);
      return options.projections ? options.projections(sessionId) : Promise.resolve({ values: {} });
    },
    async scheduleCatalog() {
      return [];
    },
    async listAgentPresets() {
      return { presets: [] };
    },
    async permissionCatalog() {
      return { options: [] };
    },
    async getJson() {
      return undefined;
    },
    async settingsDescribe() {
      return { namespaces: [] };
    },
    followSession(sessionId: string, handlers: { onItem(frame: Record<string, unknown>): void }) {
      followCalls.set(sessionId, (followCalls.get(sessionId) ?? 0) + 1);
      followItems.set(sessionId, handlers.onItem);
      return { cancel() {} };
    },
    followJobs() {
      return { cancel() {} };
    },
    followControl(handlers: { onItem(frame: Record<string, unknown>): void }) {
      controlItem = handlers.onItem;
      return { cancel() {} };
    },
    openEvents() {
      return { cancel() {} };
    },
    openStream() {
      return { cancel() {} };
    },
  };
  const internals = controller as never as {
    client: unknown;
    connection: string;
    scopes: Map<string, SessionScope>;
    subagentIndex: Map<string, { parentSessionId: string; mode: string; label?: string }>;
    refreshSubagents(viewId: string): Promise<void>;
    registerSubagent(scope: unknown, entry: unknown): void;
    onConnected(): Promise<void>;
    teardownStreams(): void;
    setConnection(state: string): void;
    openSubagent(viewId: string, id: string): Promise<void>;
  };
  internals.client = client as never;
  internals.connection = "connected";
  const scope = (sessionId: string): SessionScope => {
    const value = internals.scopes.get(sessionId);
    assert.ok(value, `会话 ${sessionId} 的域应已建立（用例前提）`);
    return value;
  };
  return {
    frames,
    projectionCalls,
    followCalls,
    open: (
      viewId: string,
      sessionId: string,
      subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" },
    ) => controller.openSession(viewId, sessionId, subagent),
    close: (viewId: string) => controller.unbindView(viewId),
    menu: (viewId: string) => internals.refreshSubagents(viewId),
    enter: (viewId: string, id: string) => internals.openSubagent(viewId, id),
    disconnect: () => internals.setConnection("connecting"),
    teardown: () => internals.teardownStreams(),
    reconnect: () => {
      internals.connection = "connected";
      return internals.onConnected();
    },
    control: () => controlItem,
    /** 一份 follow 开帧（`cursor` 是开窗截点，`asOfSeq` 默认与它相等）。 */
    snapshot: (sessionId: string, cursor: number, values: Record<string, unknown>, asOfSeq = cursor): void => {
      followItems.get(sessionId)?.({
        type: "snapshot",
        header: { version: 3, id: sessionId, createdAt: 1, cwd: "C:/work/demo" },
        cursor,
        records: [],
        hasMore: false,
        projections: { asOfSeq, values },
      });
    },
    baseline: (blocks: Record<string, { asOfSeq: number; values: unknown }>) =>
      controlItem?.({ type: "baseline", value: { projections: blocks } }),
    projection: (sessionId: string, key: string, val: unknown, seq: number) =>
      controlItem?.({ type: "projection", sessionId, changes: [{ key, val }], seq }),
    register: (parentSessionId: string, entry: CatalogEntry) =>
      internals.registerSubagent(internals.scopes.get(parentSessionId), entry),
    entries: (sessionId: string) => scope(sessionId).subagentEntries,
    indexed: (id: string) => internals.subagentIndex.get(id),
    seq: (sessionId: string, key = "subagentCatalog") => scope(sessionId).projections.seqOf(key),
    siblings: (sessionId: string) => scope(sessionId).subagentSiblings,
    ready: (sessionId: string) => scope(sessionId).catalog.ready,
    siblingsReady: (sessionId: string) => scope(sessionId).parentCatalog?.ready,
    siblingsSeq: (sessionId: string) => scope(sessionId).parentCatalog?.projections.seqOf("subagentCatalog"),
  };
}

const idsOfCatalog = (entries: readonly CatalogEntry[]): string[] => entries.map((entry) => entry.id);
const catalogRow = (id: string, label: string, createdAt = 1): CatalogEntry => ({
  id,
  label,
  mode: "one-shot",
  createdAt,
});

// ⑨ 正常打开：目录由 follow 开帧带回，开域与开面板都不拉 HTTP 快照
{
  const d = makeCatalogDriver();
  await d.open("v9", ID_M);
  assert.deepStrictEqual(
    d.projectionCalls,
    [],
    "开域不再无条件拉整份目录快照（完整目录由 follow 开帧带回）",
  );
  d.snapshot(ID_M, 10, {
    subagentCatalog: [catalogRow(ID_A, LABEL_A, 1), catalogRow(ID_B, LABEL_B, 2)],
  });
  await flush();
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)).sort(), [ID_A, ID_B].sort());
  assert.strictEqual(d.ready(ID_M), true, "follow 开帧的完整目录要立即可用");
  await d.menu("v9");
  assert.deepStrictEqual(d.projectionCalls, [], "目录已权威时打开面板不再拉整份快照");
  console.log("  ⑨ 正常打开：follow 开帧即目录，开域/面板零 RPC ✓");
}

// ⑨b control baseline 同样带回完整目录时不再拉
{
  const d = makeCatalogDriver();
  await d.open("v9b", ID_M);
  d.baseline({ [ID_M]: { asOfSeq: 5, values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] } } });
  await flush();
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A]);
  assert.strictEqual(d.ready(ID_M), true);
  await d.menu("v9b");
  assert.deepStrictEqual(d.projectionCalls, [], "control baseline 已带回完整目录时不再拉");
  console.log("  ⑨b control baseline 即目录，不再拉 ✓");
}

// ⑩ 权威空数组 / 键缺失都是结论，不能按 entries.length 反推“没拿到”
{
  const d = makeCatalogDriver();
  await d.open("v10", ID_M);
  d.snapshot(ID_M, 3, { subagentCatalog: [] });
  assert.strictEqual(d.ready(ID_M), true, "权威空数组同样是结论");
  await d.menu("v10");
  assert.deepStrictEqual(d.projectionCalls, [], "空目录不需要再拉一次");
}
{
  const d = makeCatalogDriver();
  await d.open("v10b", ID_M);
  d.baseline({ [ID_M]: { asOfSeq: 5, values: { subagentCatalog: [] } } });
  assert.strictEqual(d.ready(ID_M), true, "空 baseline 同样是结论");
  await d.menu("v10b");
  assert.deepStrictEqual(d.projectionCalls, []);
}
{
  const d = makeCatalogDriver();
  await d.open("v10c", ID_M);
  // 完整块里没有这个键 = 部署没有加载子代理能力（能力缺失，不是“还没收到”）
  d.snapshot(ID_M, 4, { title: "只有标题" });
  assert.strictEqual(d.ready(ID_M), true, "完整 values 缺键 = 能力缺失，也是结论");
  await d.menu("v10c");
  assert.deepStrictEqual(d.projectionCalls, []);
  console.log("  ⑩ 权威空数组 / 缺键都不重拉 ✓");
}

// ⑩b 损坏值与不完整块不许抑制补抓
{
  const d = makeCatalogDriver();
  await d.open("v10d", ID_M);
  d.snapshot(ID_M, 4, { subagentCatalog: { broken: true } });
  assert.strictEqual(d.ready(ID_M), false, "形状损坏的目录值不能宣称权威");
  await d.menu("v10d");
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "损坏帧之后仍要补一次");
}
{
  const d = makeCatalogDriver({
    projections: async () => ({
      kind: "sequenced",
      asOfSeq: 3,
      values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] },
    }),
  });
  await d.open("v10e", ID_M);
  // 块水位与开窗截点不符：不是这次开窗的完整折叠，不能据此断定目录
  d.snapshot(ID_M, 8, { subagentCatalog: [catalogRow(ID_B, LABEL_B)], title: "有效标题" }, 7);
  assert.strictEqual(d.ready(ID_M), false, "水位与开窗截点不符的块不算完整基线");
  assert.strictEqual(d.seq(ID_M), undefined, "不完整目录不能占水位");
  assert.strictEqual(d.seq(ID_M, "title"), 7, "不影响其他键");
  await d.menu("v10e");
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "不完整块之后仍要补一次");
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A]);
  assert.strictEqual(d.seq(ID_M), 3);
  assert.strictEqual(d.ready(ID_M), true);
  console.log("  ⑩b 损坏 / 不完整块不抑制补抓 ✓");
}
{
  // 损坏值不许占住水位：否则后面一份**更低水位但可用**的快照会被 ProjectionStore
  // 拒掉，补抓永远修不好。这里用损坏的 follow 块（水位 10）+ 有序快照（水位 3）验证。
  const d = makeCatalogDriver({
    projections: async () => ({
      kind: "sequenced",
      asOfSeq: 3,
      values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] },
    }),
  });
  await d.open("v10f", ID_M);
  d.snapshot(ID_M, 10, { subagentCatalog: { broken: true } });
  assert.strictEqual(d.ready(ID_M), false);
  await d.menu("v10f");
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A], "损坏值没占住水位，低水位可用快照仍能补上");
  assert.strictEqual(d.ready(ID_M), true, "可用的有序快照落地后确立权威");
  console.log("  ⑩c 损坏值不占水位、不挡低水位补抓 ✓");
}

// 各投影入口拒绝坏身份；合法的 unknown / external 不会令整份目录失效。
{
  const invalid = [{ id: ID_A, mode: "typo" }, { id: {}, mode: "one-shot" }, null];
  const d = makeCatalogDriver({
    projections: async () => ({ kind: "sequenced", asOfSeq: 9, values: { subagentCatalog: invalid } }),
  });
  await d.open("invalid", ID_M);
  d.snapshot(ID_M, 8, { subagentCatalog: [invalid[0]] });
  d.baseline({ [ID_M]: { asOfSeq: 9, values: { subagentCatalog: [invalid[1]] } } });
  d.projection(ID_M, "subagentCatalog", [{ id: ID_A }], 10);
  await d.menu("invalid");
  assert.deepStrictEqual(d.projectionCalls, [ID_M]);
  assert.strictEqual(d.ready(ID_M), false);
  assert.strictEqual(d.seq(ID_M), undefined);
  assert.deepStrictEqual(d.entries(ID_M), []);
  d.projection(ID_M, "subagentCatalog", [{ id: ID_A, mode: "unknown" }, { id: ID_B, mode: "external" }], 1);
  assert.strictEqual(d.ready(ID_M), true);
  assert.deepStrictEqual(d.entries(ID_M).map((row) => row.mode), ["one-shot", "one-shot"]);
}

// ⑪ 没有权威目录时才补，且单飞；有序结果落地后不再拉
{
  const gate = gateOf<unknown>();
  const d = makeCatalogDriver({ projections: () => gate.promise });
  await d.open("v11", ID_M);
  const first = d.menu("v11");
  const second = d.menu("v11");
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "没有权威目录时补一次，在飞时单飞");
  gate.resolve({ kind: "sequenced", asOfSeq: 7, values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] } });
  await Promise.all([first, second]);
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A]);
  assert.strictEqual(d.ready(ID_M), true);
  await d.menu("v11");
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "有序结果落地后不再拉");
  console.log("  ⑪ 缺失才补、单飞、有序结果落地后不再拉 ✓");
}

// ⑪b 无序号缓存提示：只补缺、不覆盖已知行、不宣称权威
{
  const d = makeCatalogDriver({
    projections: async () => ({
      kind: "migration-required",
      values: {
        subagentCatalog: [catalogRow(ID_A, "缓存里的旧名字"), catalogRow(ID_B, LABEL_B, 2)],
      },
    }),
  });
  await d.open("v11b", ID_M);
  d.register(ID_M, catalogRow(ID_A, "实时名字"));
  await d.menu("v11b");
  const rows = d.entries(ID_M);
  assert.strictEqual(
    rows.find((entry) => entry.id === ID_A)?.label,
    "实时名字",
    "无序号缓存不许覆盖已知的实时行",
  );
  assert.ok(rows.some((entry) => entry.id === ID_B), "缓存提示里缺的行要补进来");
  assert.strictEqual(d.ready(ID_M), false, "缓存提示不宣称权威");
  await d.menu("v11b");
  assert.deepStrictEqual(d.projectionCalls, [ID_M, ID_M], "缓存提示不抑制下一次必要补抓");
  console.log("  ⑪b 缓存提示只补缺、不覆盖、不抑制补抓 ✓");
}

// 域内缺行，但 session/list 已经在补抓期间确认身份。两条补抓路径都不得改写它。
for (const parentFetch of [false, true]) {
  const gate = gateOf<unknown>();
  const d = makeCatalogDriver({
    items: [{
      sessionId: ID_A,
      origin: "subagent",
      parentSessionId: ID_M,
      updatedAt: 1,
      cwd: "/project",
      projections: { asOfSeq: 8, values: { subagent: { mode: "continuable", label: LABEL_A, seq: 8 } } },
    }],
    projections: () => gate.promise,
  });
  if (parentFetch) await d.open("cache", ID_A, { parentSessionId: ID_M, mode: "continuable" });
  else await d.open("cache", ID_M);
  const pending = d.menu("cache");
  await flush();
  const before = d.indexed(ID_A);
  assert.strictEqual(before?.label, LABEL_A, "前置：会话列表已补入全局索引");
  assert.strictEqual(before?.mode, "continuable");
  gate.resolve({
    kind: "migration-required",
    values: {
      subagentCatalog: [
        catalogRow(ID_A, "旧名字"), null, { id: {}, mode: "one-shot" }, { id: "bad", mode: "typo" }, catalogRow(ID_B, LABEL_B),
      ],
    },
  });
  await pending;
  assert.strictEqual(d.indexed(ID_A), before, "缓存不重写已确认的全局身份");
  const rows = parentFetch ? d.siblings(ID_A) : d.entries(ID_M);
  assert.deepStrictEqual(idsOfCatalog(rows).sort(), [ID_A, ID_B], "只合并合法行");
  assert.strictEqual(rows.find((row) => row.id === ID_A)?.mode, "continuable");
  assert.strictEqual(d.indexed(ID_B)?.parentSessionId, ID_M);
  assert.strictEqual(parentFetch ? d.siblingsReady(ID_A) : d.ready(ID_M), false);
}

// 旧代次目录与主会话标题水位必须释放，但目录行保留显示，无关投影不参与这次清理。
for (const cut of [4, 5]) {
  const d = makeCatalogDriver({
    projections: async () => ({ kind: "sequenced", asOfSeq: cut, values: { subagentCatalog: [catalogRow(ID_B, LABEL_B)] } }),
  });
  await d.open("rejected", ID_M);
  d.snapshot(ID_M, 5, { subagentCatalog: [catalogRow(ID_A, LABEL_A)], title: "旧标题", workingDirectory: "/project" });
  assert.strictEqual(d.seq(ID_M, "title"), 5);
  const previousControl = d.control();
  assert.ok(previousControl, "前置：上一代控制流已安装回调");
  if (cut === 5) d.teardown();
  await d.reconnect();
  previousControl({ type: "projection", sessionId: ID_M, seq: 12, changes: [{ key: "subagentCatalog", val: [] }] });
  assert.strictEqual(d.seq(ID_M), undefined);
  assert.strictEqual(d.seq(ID_M, "workingDirectory"), 5, "不清无关投影");
  assert.strictEqual(d.seq(ID_M, "title"), undefined, "标题要能接收新连接的较低水位");
  d.projection(ID_M, "title", "新标题", 2);
  assert.strictEqual(d.seq(ID_M, "title"), 2);
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A]);
  assert.strictEqual(d.ready(ID_M), false);
  await d.menu("rejected");
  assert.strictEqual(d.seq(ID_M), cut);
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A, ID_B]);
  await d.menu("rejected");
  assert.deepStrictEqual(d.projectionCalls, [ID_M]);
  assert.strictEqual(d.ready(ID_M), true);
}

// 缺键与空数组一样有水位，但不能把缺键伪装成空数组。
for (const source of ["follow", "baseline", "http"]) {
  const gate = gateOf<unknown>();
  const d = makeCatalogDriver({ projections: () => gate.promise });
  await d.open("missing", ID_M);
  const pending = d.menu("missing");
  if (source === "follow") d.snapshot(ID_M, 10, {});
  if (source === "baseline") d.baseline({ [ID_M]: { asOfSeq: 10, values: {} } });
  gate.resolve(source === "http" ? { asOfSeq: 10, values: {} }
    : { asOfSeq: 9, values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] } });
  await pending;
  d.projection(ID_M, "subagentCatalog", [catalogRow(ID_B, LABEL_B)], 10);
  assert.strictEqual(d.ready(ID_M), true);
  assert.strictEqual(d.seq(ID_M), undefined);
  assert.deepStrictEqual(d.entries(ID_M), []);
  assert.strictEqual(d.indexed(ID_A), undefined);
  d.projection(ID_M, "subagentCatalog", [catalogRow(ID_A, LABEL_A)], 11);
  assert.strictEqual(d.seq(ID_M), 11);
}

// ⑫ 迟到的低水位 HTTP 结果不许覆盖 live 新值
{
  const gate = gateOf<unknown>();
  const d = makeCatalogDriver({ projections: () => gate.promise });
  await d.open("v12", ID_M);
  const pending = d.menu("v12");
  // 请求在飞时 live 先到：新水位 20，目录 [ID_A]
  d.projection(ID_M, "subagentCatalog", [catalogRow(ID_A, LABEL_A)], 20);
  assert.strictEqual(d.ready(ID_M), true, "live 目录帧同样确立权威");
  gate.resolve({ kind: "sequenced", asOfSeq: 15, values: { subagentCatalog: [catalogRow(ID_B, LABEL_B)] } });
  await pending;
  await flush();
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A], "低水位 HTTP 结果不许写进目录");
  console.log("  ⑫ 迟到水位被拒、不覆盖 live ✓");
}

// ⑬ 同一条 client 的 socket 自动重连（不走 teardownStreams）：旧代次作废、父目录重新补
{
  const d = makeCatalogDriver({
    projections: async (sessionId) =>
      sessionId === ID_M
        ? { kind: "sequenced", asOfSeq: 5, values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] } }
        : { values: {} },
  });
  await d.open("v13", ID_B, { parentSessionId: ID_M, mode: "one-shot" });
  await flush();
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "父域不在时补一次父目录");
  assert.strictEqual(d.siblingsReady(ID_B), true, "有序父目录快照落地后算完整");
  await d.menu("v13");
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "父目录已完整时开面板不再拉");

  const reconnected = d.reconnect();
  assert.deepStrictEqual(
    d.projectionCalls,
    [ID_M, ID_M],
    "同 client 重连要重新补父目录（旧的一次性完整结论不许挡住）",
  );
  assert.strictEqual(d.siblingsReady(ID_B), false, "重连先让兄弟快照权威性失效");
  await reconnected;
  await flush();
  assert.strictEqual(d.siblingsReady(ID_B), true, "重连后的父目录快照重新确立完整");
  assert.strictEqual(d.followCalls.get(ID_B), 2, "同 client 重连要重开跟随流（重铺完整目录）");
  console.log("  ⑬ 同 client 重连：权威作废、父目录重补、流重开 ✓");
}

// ⑬b 重连前发出的父目录 RPC 迟到：代次已变，结果不许写进目录
{
  const gates: Gate<unknown>[] = [];
  const d = makeCatalogDriver({
    projections: () => {
      const gate = gateOf<unknown>();
      gates.push(gate);
      return gate.promise;
    },
  });
  await d.open("v13b", ID_B, { parentSessionId: ID_M, mode: "one-shot" });
  assert.strictEqual(gates.length, 1, "前置：父目录请求已发出");
  const reconnected = d.reconnect();
  assert.strictEqual(gates.length, 2, "重连要重新发父目录请求");
  gates[0].resolve({
    kind: "sequenced",
    asOfSeq: 9,
    values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] },
  });
  await flush();
  assert.deepStrictEqual(d.siblings(ID_B), [], "旧代次的父目录结果不许写进兄弟快照");
  gates[1].resolve({
    kind: "sequenced",
    asOfSeq: 10,
    values: { subagentCatalog: [catalogRow(ID_B, LABEL_B), catalogRow("child-sibling", "兄弟C")] },
  });
  await reconnected;
  await flush();
  assert.deepStrictEqual(idsOfCatalog(d.siblings(ID_B)).sort(), [ID_B, "child-sibling"].sort());
  console.log("  ⑬b 同 client 重连：迟到 RPC 按代次拒收 ✓");
}

// ⑬c 重连要清掉在飞的目录单飞表：开面板必须发**当前代次**的请求，不能复用旧任务
{
  const gates: Gate<unknown>[] = [];
  const d = makeCatalogDriver({
    projections: () => {
      const gate = gateOf<unknown>();
      gates.push(gate);
      return gate.promise;
    },
  });
  await d.open("v13c", ID_M);
  const firstMenu = d.menu("v13c");
  assert.strictEqual(gates.length, 1, "前置：第一次面板补抓已发出");
  const reconnected = d.reconnect();
  const secondMenu = d.menu("v13c");
  assert.strictEqual(gates.length, 2, "重连后开面板不能复用旧代次的在飞任务（会等于没发请求）");
  gates[0].resolve({
    kind: "sequenced",
    asOfSeq: 9,
    values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] },
  });
  await firstMenu;
  await flush();
  assert.deepStrictEqual(d.entries(ID_M), [], "旧代次结果被拒，目录保持未补状态");
  gates[1].resolve({
    kind: "sequenced",
    asOfSeq: 10,
    values: { subagentCatalog: [catalogRow(ID_B, LABEL_B)] },
  });
  await Promise.all([secondMenu, reconnected]);
  await flush();
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_B], "当前代次的请求补上目录");
  console.log("  ⑬c 同 client 重连：单飞表清空，面板重开走当前请求 ✓");
}

// 父窗口关闭后，另一窗口的子代理页复用父域最后收到的目录，不回到打开时的旧种子。
{
  const d = makeCatalogDriver();
  await d.reconnect();
  await d.open("v14-parent", ID_M);
  d.snapshot(ID_M, 5, { subagentCatalog: [catalogRow(ID_A, LABEL_A)] });
  await d.open("v14-child", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  assert.deepStrictEqual(idsOfCatalog(d.siblings(ID_A)), [ID_A]);
  d.projection(ID_M, "subagentCatalog", [catalogRow(ID_A, LABEL_A), catalogRow(ID_B, LABEL_B)], 6);
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A, ID_B]);
  d.close("v14-parent");
  await d.menu("v14-child");
  assert.deepStrictEqual(idsOfCatalog(d.siblings(ID_A)), [ID_A, ID_B]);
  assert.strictEqual(d.siblingsReady(ID_A), true);
  assert.deepStrictEqual(d.projectionCalls, [], "复用父域最后的完整目录，不补 HTTP");
}

// 同 id 重新打开必须用新域发请求；旧域结果不入库，也不删新请求的单飞登记。
{
  const gates: Gate<unknown>[] = [];
  const d = makeCatalogDriver({
    projections: () => {
      const gate = gateOf<unknown>();
      gates.push(gate);
      return gate.promise;
    },
  });
  await d.open("v15-old", ID_M);
  const oldMenu = d.menu("v15-old");
  d.close("v15-old");
  await d.open("v15-new", ID_M);
  const newMenu = d.menu("v15-new");
  assert.deepStrictEqual(d.projectionCalls, [ID_M, ID_M], "重新打开后发出新域请求");
  gates[0].resolve({ kind: "sequenced", asOfSeq: 9, values: { subagentCatalog: [catalogRow(ID_A, LABEL_A)] } });
  await oldMenu;
  assert.deepStrictEqual(d.entries(ID_M), []);
  const repeated = d.menu("v15-new");
  assert.strictEqual(gates.length, 2, "旧请求结算后仍复用新域在飞请求");
  gates[1].resolve({ kind: "sequenced", asOfSeq: 10, values: { subagentCatalog: [catalogRow(ID_B, LABEL_B)] } });
  await Promise.all([newMenu, repeated]);
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_B]);
}

const siblingAddress = { parentSessionId: ID_M, mode: "one-shot" } as const;
const fresh = [catalogRow(ID_A, LABEL_A), { ...catalogRow(ID_B, LABEL_B), mode: "continuable" }];
const freshBlock = { kind: "sequenced", asOfSeq: 10, values: { subagentCatalog: fresh } };
const staleBlock = { kind: "sequenced", asOfSeq: 8, values: { subagentCatalog: [catalogRow(ID_B, "旧身份")] } };
function gatedCatalog() {
  const gates: Gate<unknown>[] = [];
  const driver = makeCatalogDriver({ projections: () => {
    const gate = gateOf<unknown>();
    gates.push(gate);
    return gate.promise;
  } });
  return { ...driver, gates };
}

// 块本身损坏，不等于完整快照缺键。否则旧 RPC 会在水位被清掉后覆盖已确认的身份。
for (const values of [null, [], { subagentCatalog: [null] }]) {
  const d = gatedCatalog();
  await d.open("parent", ID_M);
  const pending = d.menu("parent");
  d.snapshot(ID_M, 10, freshBlock.values);
  assert.strictEqual(d.seq(ID_M), 10);
  d.baseline({ [ID_M]: { asOfSeq: 11, values } });
  d.gates[0].resolve(staleBlock);
  await pending;
  assert.strictEqual(d.seq(ID_M), 10);
  assert.strictEqual(d.indexed(ID_B)?.mode, "continuable");
}

// 同父不同子页共用一次请求。父页可在等待中开关；它的实时值优先，水位不能跟着窗口消失。
for (const live of [false, true]) {
  const d = gatedCatalog();
  await d.open("a", ID_A, siblingAddress);
  await d.open("b", ID_B, { ...siblingAddress, mode: "continuable" });
  const requests = [d.menu("a"), d.menu("b")];
  await d.open("parent", ID_M);
  requests.push(d.menu("parent"));
  assert.deepStrictEqual(d.projectionCalls, [ID_M], "两个子窗口和中途打开的父窗口只拉一次父目录");
  await flush();
  d.frames.length = 0;
  if (live) {
    d.snapshot(ID_M, 10, { ...freshBlock.values, title: "父域私有投影" });
    d.close("parent");
  }
  d.gates[0].resolve(live ? staleBlock : freshBlock);
  await Promise.all(requests);
  for (const [view, id] of [["a", ID_A], ["b", ID_B]]) {
    assert.strictEqual(d.siblingsSeq(id), 10);
    assert.strictEqual(d.siblingsReady(id), true);
    assert.deepStrictEqual(idsOfCatalog(d.siblings(id)), [ID_A, ID_B]);
    const contexts = d.frames.filter(({ target, frame }) => target === view && frame.type === "patch" && frame.patch && entriesInFrame(frame).length);
    assert.deepStrictEqual(entriesInFrame(contexts.at(-1)!.frame).map((row) => row.id).sort(), [ID_A, ID_B]);
    const node = lastTreePatch(d.frames, view)?.nodes.find((item) => item.id === ID_B);
    assert.strictEqual(node?.mode, "continuable");
    assert.strictEqual(node?.label, LABEL_B);
  }
  if (live) {
    await d.open("parent", ID_M);
    assert.strictEqual(d.seq(ID_M, "title"), undefined, "重开父域不继承其它投影");
    d.snapshot(ID_M, 8, staleBlock.values);
  } else {
    assert.ok(d.frames.some(({ target, frame }) => target === "parent" && frame.type === "subagents/list"));
  }
  assert.strictEqual(d.seq(ID_M), 10);
  assert.strictEqual(d.indexed(ID_B)?.mode, "continuable");
  assert.deepStrictEqual(idsOfCatalog(d.entries(ID_M)), [ID_A, ID_B]);
  d.close("parent");
  d.close("b");
  await d.open("b2", ID_B, siblingAddress);
  assert.strictEqual(d.indexed(ID_B)?.mode, "continuable", "后来窗口的旧种子不能覆盖目录身份");
  assert.strictEqual(d.siblingsSeq(ID_B), 10);
  assert.deepStrictEqual(d.projectionCalls, [ID_M]);
}

// 父域可在发起后关闭，最后一名子窗口仍能接收。缓存、损坏和失败都保留重试资格。
{
  const d = gatedCatalog();
  await d.open("p", ID_M);
  const pending = d.menu("p");
  await d.open("a", ID_A, siblingAddress);
  await d.open("b", ID_B, siblingAddress);
  d.close("p");
  d.gates[0].resolve({ kind: "migration-required", asOfSeq: 99, values: staleBlock.values });
  await pending;
  assert.deepStrictEqual(idsOfCatalog(d.siblings(ID_A)), [ID_B]);
  assert.strictEqual(d.siblingsSeq(ID_B), undefined);
  assert.strictEqual(d.siblingsReady(ID_A), false);
  const failed = [d.menu("a"), d.menu("b")];
  d.gates[1].reject(new Error("临时失败"));
  await Promise.all(failed);
  const broken = d.menu("a");
  d.gates[2].resolve({ asOfSeq: 100, values: { subagentCatalog: [null] } });
  await broken;
  assert.strictEqual(d.siblingsSeq(ID_A), undefined);
  const retry = d.menu("a");
  d.close("a");
  d.gates[3].resolve(freshBlock);
  await retry;
  assert.strictEqual(d.siblingsSeq(ID_B), 10);
  assert.strictEqual(d.indexed(ID_B)?.mode, "continuable");
  assert.deepStrictEqual(d.projectionCalls, [ID_M, ID_M, ID_M, ID_M]);
}

// 旧请求即便先于 connected 回调返回也不能写回；菜单在断线期不发目录请求。
{
  const d = gatedCatalog();
  await d.open("a", ID_A, siblingAddress);
  d.disconnect();
  d.gates[0].resolve(freshBlock);
  await flush();
  await d.menu("a");
  assert.deepStrictEqual(d.projectionCalls, [ID_M]);
  assert.deepStrictEqual(d.siblings(ID_A), []);
  await d.reconnect();
  d.gates[1].resolve(staleBlock);
  await flush();
  assert.strictEqual(d.siblingsSeq(ID_A), 8);
}

// 进入子会话期间关闭发起窗口：共享请求仍服务另一个读者，但不能重新绑回已关闭的窗口。
{
  const d = gatedCatalog();
  await d.open("a", ID_A, siblingAddress);
  await d.open("a2", ID_A, siblingAddress);
  const entering = d.enter("a", ID_B);
  await flush();
  d.close("a");
  d.frames.length = 0;
  d.gates[0].resolve(freshBlock);
  await entering;
  assert.strictEqual(d.siblingsSeq(ID_A), 10);
  assert.strictEqual(d.followCalls.has(ID_B), false);
  assert.strictEqual(lastState(d.frames, "a"), undefined);
}

console.log("subagentSwitch: 目录复用、断线重连、同父窗口共享请求与身份、失效后重试 ✓");
