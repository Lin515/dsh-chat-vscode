/**
 * 投影形状的回归防线（`goal` 与 `subagentCatalog`）。
 *
 * 两个 bug 的共同点：**形状读错**，而且失败方式是「恒为空」而不是报错——
 * 界面上看起来只是「这个功能没有」，没人会去查（docs/design-projections.md
 * 这两段解析现在抽成纯函数（`src/dsh/projections.ts`），本文件按官方契约逐字
 * 构造投影值来钉住形状。
 *
 * 契约来源：
 * - `@deepseek-ai/dsh-goal/lib/types/types.d.ts` 的 `GoalProjection`；
 * - `@deepseek-ai/dsh-subagent/lib/types/projection-types.d.ts` 的
 *   `SubagentCatalogEntry`；
 * - `@deepseek-ai/dsh-subagent/lib/types/control-types.d.ts` 的 `SubagentListEntry`；
 * - `@deepseek-ai/dsh-subagent` 的 `dsh-subagent/catalog` 模块：`subagent/catalog`
 *   事件的 `SubagentCatalogEvent`（注册那条路的形状，与上面两种**都不一样**）。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import {
  activeGoalRef,
  agentPresetFromProjection,
  agentPresetsFromList,
  contextBreakdownFromProjection,
  contextPressureFromProjection,
  goalActivationEventFromArgs,
  goalActivationFromView,
  goalFromProjection,
  mergeGoalActivation,
  imageLimitsFromProjection,
  modelSelectionFromProjection,
  permissionCatalogHasAuto,
  permissionFromProjection,
  planModeFromProjection,
  sessionStatsFromProjection,
  subagentCatalogFromProjection,
  subagentFromCatalogEvent,
  titleFromProjection,
  todosFromProjection,
  tokenUsageFromProjection,
  turnOutlineFromProjection,
  upsertSubagent,
  withSubagentActivity,
} from "../src/dsh/projections";
import { replayFollowSnapshot } from "../src/dsh/projectionIngest";
import { goalBarActions, goalRefOf, type GoalActivation, type GoalView } from "../src/shared/chat";
import type { WebviewToHost } from "../src/shared/ipc";

// ---------- 0. plan：生效状态要算上 pending，不是裸 active ----------
//
// 契约（`dsh-plan-mode/lib/types/types.d.ts`）：`active` 是**已落日志**的状态，
// `pending` 表示有一次 `/plan` 选择指向与 active 不同的目标、还没被 `plan/mode` 记录。
//
// 端到端实测到的那条路径：**轮次进行中**点「进入计划模式」，服务端返回
// 「Entering plan mode (applies from the next step).」，投影是
// `{active:false, pending:true}`。只读 `active` 会读成「没进入」→ 按钮看起来没反应，
// 用户再点一次，而契约里对同一目标重复选择是 no-op。
{
  // 四种组合的生效值：pending ? !active : active
  assert.strictEqual(planModeFromProjection({ active: false, pending: false }), false, "不在计划模式");
  assert.strictEqual(planModeFromProjection({ active: true, pending: false }), true, "已在计划模式");
  assert.strictEqual(
    planModeFromProjection({ active: false, pending: true }),
    true,
    "轮次进行中刚发出 /plan：已生效（下个 step 起），裸 active 在这里是 false",
  );
  assert.strictEqual(
    planModeFromProjection({ active: true, pending: true }),
    false,
    "轮次进行中刚发出 /plan off：已生效退出",
  );
  // 缺字段/坏值一律按「未生效」处理，不猜
  assert.strictEqual(planModeFromProjection(undefined), false);
  assert.strictEqual(planModeFromProjection(null), false);
  assert.strictEqual(planModeFromProjection({}), false);
  assert.strictEqual(planModeFromProjection({ active: "yes", pending: 0 }), true, "真值按布尔语义");

  // 官方 chip 的表达式就是这一条：`plan.pending ? !plan.active : plan.active`
  const official = (plan: { active: boolean; pending: boolean }) =>
    plan.pending ? !plan.active : plan.active;
  for (const plan of [
    { active: false, pending: false },
    { active: true, pending: false },
    { active: false, pending: true },
    { active: true, pending: true },
  ]) {
    assert.strictEqual(
      planModeFromProjection(plan),
      official(plan),
      `与官方表达式不一致：${JSON.stringify(plan)}`,
    );
  }
}
console.log("projections: plan 生效状态 = pending ? !active : active（与官方一致） ✓");

// ---------- 0b. 快照必须先回放记录、再铺投影（**行为断言**） ----------
//
// 投影是「截至 asOfSeq 的折叠结果」，永远比记录里的历史事件新。反过来先铺投影、
// 再回放记录，历史里最后一个事件会把折叠值覆盖回旧状态——`plan` 就是活例：
// 一次轮次进行中发出的 `/plan` 只留下 `pending`，日志里没有对应的 `plan/mode`，
// 于是回放末尾那条旧的 `plan/mode` 会把界面上的计划模式关掉。
//
// 这条顺序以前只能靠正则去 `controller.ts` 里比两个 `indexOf` 的大小（同一个手法
// 也出现在 styles.test.ts）。那是「测试面是文件字符」：换行、提取成具名函数、包一层
// try 都会打碎它，而失败信息指向的是「找不到 onItem 回调」，不是「顺序错了」。
// 现在顺序住在一个可以被直接调用的函数里（`replayFollowSnapshot`）。
{
  const calls: string[] = [];
  const adapter = { applyFrame: () => calls.push("replay") };
  const snapshot = {
    type: "snapshot",
    cursor: 7,
    records: [],
    hasMore: false,
    projections: { asOfSeq: 7, values: { plan: { active: true, pending: false } } },
  };
  replayFollowSnapshot(snapshot as never, adapter, () => calls.push("projections"));
  assert.deepStrictEqual(
    calls,
    ["replay", "projections"],
    "跟随开帧必须先回放记录、再铺投影：反过来历史事件会覆盖折叠值（plan 的 pending 会丢）",
  );

  // 只有开帧才铺投影：增量帧没有 `projections` 块，硬铺只会把状态清成空
  calls.length = 0;
  replayFollowSnapshot({ type: "event" } as never, adapter, () => calls.push("projections"));
  assert.deepStrictEqual(calls, ["replay"], "事件帧只回放，不铺投影");

  // 帧形状残缺（webview 侧来的东西不可信）也不能抛：`undefined` 只回放
  calls.length = 0;
  replayFollowSnapshot(undefined, adapter, () => calls.push("projections"));
  assert.deepStrictEqual(calls, ["replay"], "残缺帧不该抛，也不该铺投影");
}
console.log("projections: 快照先回放记录、再铺投影（行为断言） ✓");

// ---------- 1. goal：嵌套形状（目标本体在 goal 里，轮次计数在外层） ----------
//
// 官方 GoalProjection 的逐字形状。**扁平读是本文件要防的那个 bug**：
// 扁平读时 `objective` 取不到 → 目标条永远不渲染。
{
  const wire = {
    goal: {
      id: "g-1",
      revision: 3,
      objective: "把审计第一批改完",
      phase: "active",
      maxGoalRounds: 8,
    },
    roundsStarted: 2,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
  };
  const view = goalFromProjection(wire);
  assert.ok(view, "嵌套的 goal 投影必须能读出来（扁平读会得到 undefined）");
  assert.strictEqual(view.objective, "把审计第一批改完");
  assert.strictEqual(view.phase, "active");
  assert.strictEqual(view.rounds, 2, "轮次计数来自**外层** roundsStarted");
  assert.strictEqual(view.maxRounds, 8);
  assert.strictEqual(view.id, "g-1");
  assert.strictEqual(view.revision, 3);

  // 反向断言：把外层计数错当成 goal.rounds 会读到 undefined → 0，这里明确钉住来源
  assert.notStrictEqual(
    (wire.goal as { roundsStarted?: number }).roundsStarted,
    2,
    "roundsStarted 不该在 goal 本体里——它在外层，两者位置不能互换",
  );
}
console.log("projections: goal 按嵌套形状读取，轮次取外层 roundsStarted ✓");

// ---------- 2. goal：没有目标 / 清空 ----------

assert.strictEqual(goalFromProjection(null), undefined, "投影为 null = 没有目标");
assert.strictEqual(goalFromProjection(undefined), undefined);
assert.strictEqual(goalFromProjection({ goal: null, roundsStarted: 0 }), undefined);
assert.strictEqual(goalFromProjection({ goal: { objective: "" } }), undefined, "空目标不渲染");
assert.strictEqual(goalFromProjection({ goal: {} }), undefined);
console.log("projections: goal 为空/被清空时返回 undefined ✓");

// ---------- 3. goal：四个 phase 与 blockedReason ----------

{
  const withPhase = (phase: string) =>
    goalFromProjection({ goal: { objective: "x", phase, maxGoalRounds: 4 }, roundsStarted: 0 });
  assert.strictEqual(withPhase("active")?.phase, "active");
  assert.strictEqual(withPhase("paused")?.phase, "paused");
  assert.strictEqual(withPhase("blocked")?.phase, "blocked");
  assert.strictEqual(withPhase("complete")?.phase, "complete");
  // 词表外的值不能让整条不渲染：退回 active，至少有标签可显示
  assert.strictEqual(withPhase("wat")?.phase, "active");

  const blocked = goalFromProjection({
    goal: {
      objective: "x",
      phase: "blocked",
      maxGoalRounds: 4,
      blockedReason: { code: "same-condition", message: "同一条件连续 3 轮" },
    },
    roundsStarted: 3,
  });
  assert.strictEqual(blocked?.blockedReason, "同一条件连续 3 轮");
}
console.log("projections: goal 的四态词表+未知值降级+blockedReason ✓");

// ---------- 3b. goal 的进程内 activation：缺失不猜 armed ----------
//
// 0.2.2-rc.1 的 goal 状态 = durable `GoalProjection` + **进程内** `activation`。
// 投影里没有这一位（`dsh-goal/lib/types/types.d.ts` 的注释写明它从不持久化），
// 官方只能从 `goals/get`（`GoalView.activation`）与 `goal/activation-changed`
// 广播取，并用 `GoalDock` 的 `id + revision` 相等判据决定用不用。恢复会话 / fork
// 都会新建 agent，服务端在这一刻把 activation 置 `disarmed`——这一位丢了，目标条
// 就会把「已暂停」画成「进行中」，而且没有恢复入口。
{
  const activeGoal = goalFromProjection({
    goal: { id: "g-1", revision: 3, objective: "x", phase: "active", maxGoalRounds: 8 },
    roundsStarted: 1,
  });
  assert.ok(activeGoal);

  // 投影本身不带 activation：不能从它猜
  assert.strictEqual(activeGoal.activation, undefined, "GoalProjection 没有 activation");

  // 没有读到 / 形状坏：保持「不知道」，不降级成 armed
  assert.strictEqual(goalActivationFromView(undefined), undefined);
  assert.strictEqual(goalActivationFromView(null), undefined);
  assert.strictEqual(goalActivationFromView({ id: "g-1", revision: 3 }), undefined, "缺 activation");
  assert.strictEqual(
    goalActivationFromView({ id: "g-1", revision: 3, activation: "idle" }),
    undefined,
    "词表外的值不能猜成 armed",
  );
  const disarmed = { id: "g-1", revision: 3, activation: "disarmed" as const };
  assert.deepStrictEqual(
    goalActivationFromView({ id: "g-1", revision: 3, activation: "disarmed" }),
    disarmed,
  );

  // 合并判据 = 官方 GoalDock 的 id/revision 相等
  const merged = mergeGoalActivation(activeGoal, disarmed);
  assert.strictEqual(merged?.activation, "disarmed");
  assert.strictEqual(merged?.objective, "x", "合并只动 activation，不碰投影字段");
  assert.strictEqual(merged?.rounds, 1);
  assert.strictEqual(merged?.phase, "active");
  assert.deepStrictEqual(activeGoalRef(merged), { id: "g-1", revision: 3 });

  // revision 变了（编辑 / 暂停 / 恢复都会 +1）：上一版授权不许沿用
  const bumped = goalFromProjection({
    goal: { id: "g-1", revision: 4, objective: "x", phase: "active", maxGoalRounds: 8 },
    roundsStarted: 1,
  });
  assert.strictEqual(mergeGoalActivation(bumped, disarmed)?.activation, undefined, "revision 不匹配 = 未知");
  assert.strictEqual(mergeGoalActivation(activeGoal, undefined)?.activation, undefined);

  // 目标不再是 active 时没有可读的 ref（paused / blocked 由 phase 表达）
  assert.strictEqual(
    activeGoalRef(goalFromProjection({ goal: { id: "g-1", revision: 4, objective: "x", phase: "paused", maxGoalRounds: 8 }, roundsStarted: 1 })),
    undefined,
  );
  assert.strictEqual(activeGoalRef(undefined), undefined);

  // 目标条动作：active+armed → pause；active+disarmed → resume；active+未知 → 都不给
  assert.deepStrictEqual(goalBarActions(merged), { pause: false, resume: true });
  assert.deepStrictEqual(goalBarActions(activeGoal), { pause: false, resume: false });
  assert.deepStrictEqual(
    goalBarActions(mergeGoalActivation(activeGoal, { id: "g-1", revision: 3, activation: "armed" })),
    { pause: true, resume: false },
  );
  const paused = goalFromProjection({
    goal: { id: "g-1", revision: 4, objective: "x", phase: "paused", maxGoalRounds: 8 },
    roundsStarted: 1,
  });
  assert.deepStrictEqual(goalBarActions(paused), { pause: false, resume: true });
  // 目标条操作（与 activeGoalRef 不同）：paused 也能取 CAS 身份；缺 id / revision 就不给
  assert.deepStrictEqual(goalRefOf(activeGoal), { id: "g-1", revision: 3 });
  assert.deepStrictEqual(goalRefOf(paused), { id: "g-1", revision: 4 });
  assert.strictEqual(goalRefOf(undefined), undefined);
  assert.strictEqual(goalRefOf({ objective: "x", phase: "active", rounds: 0 }), undefined);
  assert.strictEqual(goalRefOf({ id: "g-1", objective: "x", phase: "active", rounds: 0 }), undefined);
  const complete = goalFromProjection({
    goal: { id: "g-1", revision: 4, objective: "x", phase: "complete", maxGoalRounds: 8 },
    roundsStarted: 1,
  });
  assert.deepStrictEqual(goalBarActions(complete), { pause: false, resume: false }, "complete 整条不渲染");

  // 与官方 GoalBar 的判据逐字对照（active 一行，三档授权）
  const officialPause = (phase: GoalView["phase"], activation?: GoalActivation) =>
    phase === "active" && activation === "armed";
  const officialResume = (phase: GoalView["phase"], activation?: GoalActivation) =>
    phase !== "active" || activation === "disarmed";
  for (const activation of [undefined, "armed", "disarmed"] as const) {
    const snapshot = activation === undefined ? undefined : { id: "g-1", revision: 3, activation };
    const actions = goalBarActions(mergeGoalActivation(activeGoal, snapshot));
    assert.strictEqual(actions.pause, officialPause("active", activation), `pause / ${activation}`);
    assert.strictEqual(actions.resume, officialResume("active", activation), `resume / ${activation}`);
  }

  // `goal/activation-changed` 的 emit 参数（`{sessionId, goal?}`）
  assert.deepStrictEqual(
    goalActivationEventFromArgs([{ sessionId: "s-1", goal: { id: "g-1", revision: 3, activation: "disarmed" } }]),
    { sessionId: "s-1", goal: { id: "g-1", revision: 3, activation: "disarmed" } },
  );
  assert.deepStrictEqual(
    goalActivationEventFromArgs([{ sessionId: "s-1" }]),
    { sessionId: "s-1" },
    "goal 缺席 = 当前没有目标（清账本）",
  );
  assert.strictEqual(
    goalActivationEventFromArgs([{ sessionId: "s-1", goal: { id: "g-1", revision: 3, activation: "weird" } }]),
    undefined,
    "有 goal 但形状坏：整条不采纳，不能当成清空",
  );
  assert.strictEqual(goalActivationEventFromArgs([]), undefined);
  assert.strictEqual(goalActivationEventFromArgs([{ goal: {} }]), undefined);
  assert.strictEqual(goalActivationEventFromArgs([null]), undefined);

  // 完整离线生命周期：恢复会话（disarmed 广播）→ 目标条给「恢复」；
  // 用户恢复后 revision+1 且 armed → 给「暂停」。
  let lifecycle = mergeGoalActivation(activeGoal, undefined);
  assert.deepStrictEqual(goalBarActions(lifecycle), { pause: false, resume: false });
  const restored = goalActivationEventFromArgs([
    { sessionId: "s-1", goal: { id: "g-1", revision: 3, activation: "disarmed" } },
  ]);
  lifecycle = mergeGoalActivation(activeGoal, restored?.goal);
  assert.deepStrictEqual(goalBarActions(lifecycle), { pause: false, resume: true });
  const resumedGoal = goalFromProjection({
    goal: { id: "g-1", revision: 4, objective: "x", phase: "active", maxGoalRounds: 8 },
    roundsStarted: 1,
  });
  lifecycle = mergeGoalActivation(resumedGoal, { id: "g-1", revision: 4, activation: "armed" });
  assert.deepStrictEqual(goalBarActions(lifecycle), { pause: true, resume: false });
}
console.log("projections: goal 的进程内 activation（goals/get + 事件 + id/revision 判据）✓");

// ---------- 3c. goal activation 的完整生命周期（真控制器 + 假客户端） ----------
//
// 纯函数正确不代表接线正确：投影到达时读一次 `goals/get`、广播到达时直接采信、
// revision 变化时旧授权作废、非 active 不读——这几条都由 controller 接起来，这里
// 用离线控制器逐条钉住（vscode 由构建 alias 换成 stub，无网络、无 token）。
{
  const { ChatController } = await import("../src/dsh/controller");
  const { DshClient } = await import("../src/dsh/client");
  // 检查真正的 RPC 包装，而不只让假客户端自己声明“参数对了”。不构造客户端、不联网。
  const rpcCalls: unknown[] = [];
  const receiver = { request(method: string, args: unknown) { rpcCalls.push([method, args]); return Promise.resolve(undefined); } };
  await DshClient.prototype.getGoal.call(receiver as unknown as DshClient, "wire-session");
  assert.deepStrictEqual(rpcCalls, [["goals/get", { agentId: "wire-session" }]]);
  rpcCalls.length = 0;
  const wireRef = { id: "g-1", revision: 3 };
  await DshClient.prototype.goalPause.call(receiver as unknown as DshClient, "wire-session", wireRef);
  await DshClient.prototype.goalResume.call(receiver as unknown as DshClient, "wire-session", wireRef);
  await DshClient.prototype.goalClear.call(receiver as unknown as DshClient, "wire-session", wireRef);
  await DshClient.prototype.goalEdit.call(receiver as unknown as DshClient, "wire-session", wireRef, "new goal");
  assert.deepStrictEqual(rpcCalls, [
    ["goals/pause", { agentId: "wire-session", ref: wireRef }],
    ["goals/resume", { agentId: "wire-session", ref: wireRef }],
    ["goals/clear", { agentId: "wire-session", ref: wireRef }],
    ["goals/edit", { agentId: "wire-session", ref: wireRef, request: { objective: "new goal" } }],
  ]);
  const VIEW = "view-goal";
  const SESSION = "session-goal";

  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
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
  const state: { goal: unknown; calls: { method: string; args: Record<string, unknown> }[] } = {
    goal: undefined,
    calls: [],
  };
  const client = {
    async getGoal(sessionId: string) {
      state.calls.push({ method: "goals/get", args: { agentId: sessionId } });
      return state.goal;
    },
    async goalPause(sessionId: string, ref: { id: string; revision: number }) {
      state.calls.push({ method: "goals/pause", args: { agentId: sessionId, ref } });
      return undefined;
    },
    async goalResume(sessionId: string, ref: { id: string; revision: number }) {
      state.calls.push({ method: "goals/resume", args: { agentId: sessionId, ref } });
      return undefined;
    },
    async goalClear(sessionId: string, ref: { id: string; revision: number }) {
      state.calls.push({ method: "goals/clear", args: { agentId: sessionId, ref } });
      return undefined;
    },
    async goalEdit(sessionId: string, ref: { id: string; revision: number }, objective: string) {
      state.calls.push({ method: "goals/edit", args: { agentId: sessionId, ref, request: { objective } } });
      return undefined;
    },
    async listSessions() {
      return { items: [] };
    },
    async request(method: string, args: Record<string, unknown>) {
      state.calls.push({ method, args });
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
  };

  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: { target: string; frame: Record<string, unknown> }[] = [];
  controller.subscribe((target, frame) => frames.push({ target, frame: frame as never }));
  const internals = controller as unknown as {
    client: unknown;
    connection: string;
    scopes: Map<string, unknown>;
    applyGoalProjection(scope: unknown, value: unknown, present: boolean): void;
    onEventFrame(frame: Record<string, unknown>): Promise<void>;
  };
  internals.client = client;
  internals.connection = "connected";
  await controller.openSession(VIEW, SESSION);
  const scope = internals.scopes.get(SESSION);
  assert.ok(scope, "离线控制器必须为会话建出域");

  /** 最近一帧（patch 或 state）里过线的 goal。会话帧的投递目标是**窗口 id**。 */
  const wiredGoal = (): GoalView | undefined => {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const { target, frame } = frames[index];
      if (target !== VIEW) continue;
      const payload = (frame.type === "patch" ? frame.patch : frame.type === "state" ? frame.state : undefined) as
        | { goal?: GoalView | null }
        | undefined;
      if (payload && Object.hasOwn(payload, "goal")) return payload.goal ?? undefined;
    }
    return undefined;
  };
  const goalAt = (revision: number) =>
    goalFromProjection({
      goal: { id: "g-1", revision, objective: "x", phase: "active", maxGoalRounds: 8 },
      roundsStarted: 1,
    });

  // ① 打开 active 目标：投影先到、RPC 返回「没有目标」→ 授权保持未知（不猜 armed）
  internals.applyGoalProjection(scope, goalAt(3), true);
  assert.strictEqual(wiredGoal()?.activation, undefined, "投影本身不带 activation");
  assert.ok(
    state.calls.some((call) => call.method === "goals/get" && call.args.agentId === SESSION),
    "active 目标到达时必须读一次 goals/get（参数名就是 agentId）",
  );
  await tick();
  assert.strictEqual(wiredGoal()?.activation, undefined, "RPC 没有目标时不写成 armed");
  assert.deepStrictEqual(goalBarActions(wiredGoal()), { pause: false, resume: false });

  // ② 恢复会话后服务端广播 disarmed：目标条立刻变成「已暂停 + 恢复」
  await internals.onEventFrame({
    type: "emit",
    event: "goal/activation-changed",
    args: [{ sessionId: SESSION, goal: { id: "g-1", revision: 3, activation: "disarmed" } }],
  });
  assert.strictEqual(wiredGoal()?.activation, "disarmed");
  assert.deepStrictEqual(goalBarActions(wiredGoal()), { pause: false, resume: true });

  // ③ 坏形状的广播：不写结论、也不清掉已知授权
  const framesBeforeBad = frames.length;
  await internals.onEventFrame({
    type: "emit",
    event: "goal/activation-changed",
    args: [{ sessionId: SESSION, goal: { id: "g-1", revision: 3, activation: "weird" } }],
  });
  assert.strictEqual(frames.length, framesBeforeBad, "坏形状不推帧");
  assert.strictEqual(wiredGoal()?.activation, "disarmed", "坏形状不能当成清空");

  // ④ 用户恢复目标：revision 前进先到，旧授权作废；RPC 带回 armed 后才给暂停
  state.goal = {
    id: "g-1",
    revision: 4,
    objective: "x",
    phase: "active",
    maxGoalRounds: 8,
    roundsStarted: 1,
    createdAt: 1,
    updatedAt: 2,
    activation: "armed",
  };
  internals.applyGoalProjection(scope, goalAt(4), true);
  assert.strictEqual(wiredGoal()?.activation, undefined, "revision 变了，上一版授权不许沿用");
  await tick();
  assert.strictEqual(wiredGoal()?.activation, "armed");
  assert.deepStrictEqual(goalBarActions(wiredGoal()), { pause: true, resume: false });

  // ⑤ paused / blocked 不读 activation（phase 本身已经表达状态）
  state.calls.length = 0;
  internals.applyGoalProjection(
    scope,
    goalFromProjection({
      goal: { id: "g-1", revision: 5, objective: "x", phase: "paused", maxGoalRounds: 8 },
      roundsStarted: 1,
    }),
    true,
  );
  await tick();
  assert.strictEqual(wiredGoal()?.activation, undefined);
  assert.ok(
    !state.calls.some((call) => call.method === "goals/get"),
    "非 active 目标不读 activation（官方 activeRef 同款）",
  );

  // ⑥ 目标条操作走 goals/* Remote，不写 /goal 命令节点
  state.calls.length = 0;
  const actionRef = { id: "g-1", revision: 5 };
  await controller.handle({ type: "goalAction", action: "pause", ref: actionRef }, VIEW);
  await controller.handle({ type: "goalAction", action: "resume", ref: actionRef }, VIEW);
  await controller.handle({ type: "goalAction", action: "clear", ref: actionRef }, VIEW);
  await controller.handle({ type: "goalAction", action: "edit", ref: actionRef, objective: "  new goal  " }, VIEW);
  // 坏 ref 与空 objective 不发出请求
  await controller.handle({ type: "goalAction", action: "pause", ref: { id: "", revision: 5 } }, VIEW);
  await controller.handle({ type: "goalAction", action: "edit", ref: actionRef, objective: "   " }, VIEW);
  assert.deepStrictEqual(state.calls, [
    { method: "goals/pause", args: { agentId: SESSION, ref: actionRef } },
    { method: "goals/resume", args: { agentId: SESSION, ref: actionRef } },
    { method: "goals/clear", args: { agentId: SESSION, ref: actionRef } },
    { method: "goals/edit", args: { agentId: SESSION, ref: actionRef, request: { objective: "new goal" } } },
  ]);
  assert.ok(
    !state.calls.some((call) => call.method === "commands/execute"),
    "目标条按钮不通过 /goal 命令通道，不能在聊天流里留下命令节点",
  );
}
console.log("projections: goal activation 生命周期（真控制器：投影/广播/revision/非 active）✓");

// ---------- 3d. activation 账本的回收与迟到读隔离（真控制器 + 假客户端） ----------
//
// 复审问题：activation 的读取代号表原本按**会话 id** 建，`forgetGoalActivation` 只递增、
// 从不删条目，域回收后仍给每个会话留一条索引（长期存活的扩展宿主里只增不减）。若改成
// 直接删表重置计数，同一会话重开、域重建后旧读的迟到 `endpointAbsent` 会被当成新读的
// 失败，把全局 `goalActivationUnavailable` 永久置上——那会让新连接上的目标条再也不重试。
//
// 修法是「域对象作键 + 全局单调号」：条目的寿命跟着域对象（`WeakMap`），目标不再 active /
// 域销毁时删除；号只增不减，所以删除后也不可能与旧读撞号。成功与失败都以「号 + 域身份 +
// 客户端身份」三重守卫。本节逐条钉住清理与迟到回写。
{
  const { ChatController } = await import("../src/dsh/controller");
  const VIEW = "view-goal-epoch";
  const VIEW2 = "view-goal-epoch-2";
  const SESSION = "session-goal-epoch";
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  interface Gate<T> {
    promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
  }
  const gate = <T>(): Gate<T> => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  /** 每次 `goals/get` 都挂起，由测试决定它带回什么（用来制造在飞读）。 */
  const makeClient = () => {
    const reads: { sessionId: string; gate: Gate<unknown> }[] = [];
    return {
      reads,
      async getGoal(sessionId: string) {
        const pending = gate<unknown>();
        reads.push({ sessionId, gate: pending });
        return pending.promise;
      },
      async listSessions() {
        return { items: [] };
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
    };
  };
  type FakeClient = ReturnType<typeof makeClient>;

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

  const makeController = async (view: string) => {
    const controller = new ChatController(
      fakeServer() as never,
      () => undefined,
      fakeMemento() as never,
      fakeMemento() as never,
      { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
    );
    const frames: { target: string; frame: Record<string, unknown> }[] = [];
    controller.subscribe((target, frame) => frames.push({ target, frame: frame as never }));
    const internals = controller as unknown as {
      client: FakeClient | undefined;
      connection: string;
      scopes: Map<string, { sessionId: string }>;
      goalActivations: Map<string, unknown>;
      goalActivationEpochs: { has(key: unknown): boolean };
      goalActivationUnavailable: boolean;
      applyGoalProjection(scope: unknown, value: unknown, present: boolean): void;
      onEventFrame(frame: Record<string, unknown>): Promise<void>;
    };
    const client = makeClient();
    internals.client = client;
    internals.connection = "connected";
    await controller.openSession(view, SESSION);
    const scope = internals.scopes.get(SESSION);
    assert.ok(scope, "离线控制器必须为会话建出域");
    return { controller, client, frames, internals, scope };
  };

  const activeGoal = (revision: number) =>
    goalFromProjection({
      goal: { id: "g-1", revision, objective: "x", phase: "active", maxGoalRounds: 8 },
      roundsStarted: 1,
    });
  const pausedGoal = (revision: number) =>
    goalFromProjection({
      goal: { id: "g-1", revision, objective: "x", phase: "paused", maxGoalRounds: 8 },
      roundsStarted: 1,
    });

  const wiredActivation = (frames: { target: string; frame: Record<string, unknown> }[], view: string) => {
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const { target, frame } = frames[index];
      if (target !== view) continue;
      const payload = (frame.type === "patch" ? frame.patch : frame.type === "state" ? frame.state : undefined) as
        | { goal?: GoalView | null }
        | undefined;
      if (payload && Object.hasOwn(payload, "goal")) return payload.goal?.activation;
    }
    return undefined;
  };
  const sessionIndexed = (h: Awaited<ReturnType<typeof makeController>>) =>
    h.internals.goalActivationEpochs.has(SESSION);
  const scopeIndexed = (h: Awaited<ReturnType<typeof makeController>>, scope: unknown) =>
    h.internals.goalActivationEpochs.has(scope);

  // ① 目标不是 active：授权与代号索引都必须清掉（旧实现每遇到非 active 都会补一条会话索引）
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, pausedGoal(2), true);
    assert.strictEqual(h.internals.goalActivations.has(SESSION), false, "非 active 不保留授权账本");
    assert.strictEqual(sessionIndexed(h), false, "不活跃会话不得留下按会话 id 的索引");
    assert.strictEqual(scopeIndexed(h, h.scope), false, "没有在飞读的域上也不留代号");
    h.controller.unbindView(VIEW);
  }

  // ② 在飞读的代号按域对象存；域销毁后账本与索引一起回收（旧实现只递增、不清索引）
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    assert.strictEqual(h.client.reads.length, 1, "active 目标必须读一次 goals/get");
    assert.strictEqual(sessionIndexed(h), false, "在飞读的代号按域对象存，不按会话 id 建索引");
    assert.strictEqual(scopeIndexed(h, h.scope), true, "在飞读必须持有自己的代号");

    h.client.reads[0].gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW), "armed");

    const oldScope = h.scope;
    h.controller.unbindView(VIEW);
    assert.strictEqual(h.internals.scopes.size, 0, "最后一个观察者离开后域必须回收");
    assert.strictEqual(h.internals.goalActivations.has(SESSION), false, "销毁时清授权账本");
    assert.strictEqual(sessionIndexed(h), false, "销毁时不得保留按会话 id 的索引");
    assert.strictEqual(scopeIndexed(h, oldScope), false, "旧域对象上也不留代号");
  }

  // ③ 同 id 重开：旧域迟到的成功不许写进新域（域身份守卫）
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    const oldScope = h.scope;
    const oldRead = h.client.reads[0];
    h.controller.unbindView(VIEW);
    assert.strictEqual(scopeIndexed(h, oldScope), false);
    h.controller.bindView(VIEW2);
    await h.controller.openSession(VIEW2, SESSION);
    const newScope = h.internals.scopes.get(SESSION);
    assert.ok(newScope && newScope !== oldScope, "重开必须建出新的域对象");
    h.internals.applyGoalProjection(newScope, activeGoal(3), true);
    assert.strictEqual(h.client.reads.length, 2, "新域会重新读一次");

    oldRead.gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW2), undefined, "旧域迟到的成功不许写进新域");

    h.client.reads[1].gate.resolve({ id: "g-1", revision: 3, activation: "disarmed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW2), "disarmed", "新域自己的读照常生效");
    h.controller.unbindView(VIEW2);
  }

  // ③b 同 id 重开：旧域迟到的 endpointAbsent 也不许关掉新域 / 新连接的通道
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    const oldRead = h.client.reads[0];
    h.controller.unbindView(VIEW);
    const nextClient = makeClient();
    h.internals.client = nextClient;
    h.controller.bindView(VIEW2);
    await h.controller.openSession(VIEW2, SESSION);
    const newScope = h.internals.scopes.get(SESSION);
    assert.ok(newScope);
    h.internals.applyGoalProjection(newScope, activeGoal(3), true);
    assert.strictEqual(nextClient.reads.length, 1);

    oldRead.gate.reject(new Error("goals/get 失败：HTTP 404"));
    await tick();
    assert.strictEqual(h.internals.goalActivationUnavailable, false, "旧域迟到的失败不许污染全局端点结论");
    nextClient.reads[0].gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW2), "armed", "新连接上的读照常生效");
    h.controller.unbindView(VIEW2);
  }

  // ③c 同一域里的 ABA：作废不能把计数清零后复用（旧读 A 与目标重激活后的新读 B 同号）
  //
  // 目标 paused 再恢复时，A 与 B 的 id / revision 可以完全相同；若作废只是 delete 并按
  // 域从 0 重新计数，A 迟到的 armed 会冒充 B 的代号，把 B 刚读到的 disarmed 顶掉。
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    const readA = h.client.reads[0];
    h.internals.applyGoalProjection(h.scope, pausedGoal(3), true);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    assert.strictEqual(h.client.reads.length, 2, "目标重新 active 必须起一条新的读");
    const readB = h.client.reads[1];

    readB.gate.resolve({ id: "g-1", revision: 3, activation: "disarmed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW), "disarmed");

    readA.gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(
      wiredActivation(h.frames, VIEW),
      "disarmed",
      "旧的 A 读不许冒充重新激活后的 B 读（清零复用计数会让两者同号）",
    );
    h.controller.unbindView(VIEW);
  }

  // ④ 换连接：旧客户端迟到的 endpointAbsent 不许把新连接的目标条永久关掉（客户端身份守卫）
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    const oldRead = h.client.reads[0];
    const nextClient = makeClient();
    h.internals.client = nextClient;
    oldRead.gate.reject(new Error("goals/get 失败：HTTP 404"));
    await tick();
    assert.strictEqual(
      h.internals.goalActivationUnavailable,
      false,
      "旧连接迟到的 endpointAbsent 不许把全局 goalActivationUnavailable 置上",
    );
    // 新连接照常重试：同一条 active 目标会再读一次并采信新结果
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    assert.strictEqual(nextClient.reads.length, 1, "新连接必须能重新读 goals/get");
    nextClient.reads[0].gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW), "armed");
    h.controller.unbindView(VIEW);
  }

  // ⑤ 权威广播作废在飞读：迟到的旧读不许把刚到的 disarmed 顶回 armed
  {
    const h = await makeController(VIEW);
    h.internals.applyGoalProjection(h.scope, activeGoal(3), true);
    const read = h.client.reads[0];
    await h.internals.onEventFrame({
      type: "emit",
      event: "goal/activation-changed",
      args: [{ sessionId: SESSION, goal: { id: "g-1", revision: 3, activation: "disarmed" } }],
    });
    assert.strictEqual(wiredActivation(h.frames, VIEW), "disarmed");
    read.gate.resolve({ id: "g-1", revision: 3, activation: "armed" });
    await tick();
    assert.strictEqual(wiredActivation(h.frames, VIEW), "disarmed", "权威广播之后迟到的旧读不许覆盖新值");
    h.controller.unbindView(VIEW);
  }
}
console.log("projections: activation 账本按域回收，迟到成功/失败不跨域与连接回写 ✓");

// ---------- 4. subagentCatalog 投影：没有 kind/activity ----------
//
// 这是第二个 bug 的核心：投影值是 `{id, createdAt, mode, label?}`，
// 用 RPC 行的 `kind === "child"` 过滤会让目录**恒为空**。
{
  const wire = [
    { id: "s-1", createdAt: 1, mode: "continuable", label: "调研契约" },
    { id: "s-2", createdAt: 2, mode: "one-shot" },
  ];
  const list = subagentCatalogFromProjection(wire);
  assert.strictEqual(list.length, 2, "投影条目必须全部保留（按 kind 过滤会得到空数组）");
  assert.deepStrictEqual(
    list.map((item) => [item.id, item.mode, item.label, item.createdAt]),
    [
      ["s-1", "continuable", "调研契约", 1],
      ["s-2", "one-shot", "s-2", 2],
    ],
    "投影的 createdAt 也要收下（判定时间并列时的先后判据，见 SubagentView.createdAt）",
  );
  // 投影不带 activity：不知道就不下发，界面据此不画状态点（而不是猜「正在运行」）。
  // 解析出来的这一条**根本没有这个键**，activity 只能由 RPC 或状态中继补上
  assert.ok(!("activity" in list[0]), "投影解析结果里不该凭空多出一个 activity");
  assert.ok(
    !("kind" in (wire[0] as object)),
    "投影条目里根本没有 kind 字段——这正是旧过滤必然为空的原因",
  );
}
console.log("projections: subagentCatalog 投影保留全部条目，不按 kind 过滤 ✓");

// ---------- 5. 注册语义：并入（不整表替换），activity 保留 ----------
//
// 目录有两种来源（`subagent/catalog` durable 事件、`subagentCatalog` 投影），
// **完整度不同**：进程外 provider 不写 catalog 事实，投影里就没有那些子代理，状态中继
// 也会带来目录之外的行。所以两路都是**并入**——整表替换会让另一路刚拿到的行丢掉一次。
{
  // 5.1 新 id 追加在末尾：顺序就是发现顺序（面板按它渲染）
  const base = [{ id: "s-1", label: "A", mode: "continuable" as const }];
  const grown = upsertSubagent(base, { id: "s-2", label: "B", mode: "one-shot" });
  assert.deepStrictEqual(grown.map((item) => item.id), ["s-1", "s-2"]);
  assert.strictEqual(base.length, 1, "并入必须是纯函数：不改原数组");

  // 5.2 同 id 更新 label/mode，且**保留已知 activity**（新来源没带状态时不能抹成不知道）
  const known = [
    { id: "s-1", label: "旧名", mode: "one-shot" as const, activity: "running" as const },
    { id: "s-9", label: "只有 RPC 才知道的子代理", mode: "one-shot" as const, activity: "inactive" as const },
  ];
  const merged = upsertSubagent(known, { id: "s-1", label: "新名", mode: "continuable" });
  assert.strictEqual(merged.length, 2, "并入不会删掉别的来源带来的行（s-9 必须留着）");
  assert.deepStrictEqual(
    merged.map((item) => [item.id, item.label, item.mode, item.activity]),
    [
      ["s-1", "新名", "continuable", "running"],
      ["s-9", "只有 RPC 才知道的子代理", "one-shot", "inactive"],
    ],
    "同 id 更新 label/mode 并保留 activity",
  );

  // 5.3 `createdAt` 同一条纪律：旧 RPC 行没有这个字段，它并入时不许抹掉事件给的创建时刻
  //（创建时刻参与并列判据，抹掉就等于顺序退回「数组是怎么攒起来的」）
  const dated = upsertSubagent(
    [{ id: "s-1", label: "A", mode: "one-shot" as const, createdAt: 7 }],
    { id: "s-1", label: "A", mode: "one-shot" },
  );
  assert.strictEqual(dated[0]?.createdAt, 7, "新来源没带 createdAt 时保留已知值");
}
console.log("projections: 目录按 id 并入，保留 activity，不整表替换 ✓");

// ---------- 5b. subagent/catalog durable 事件 → 目录一条（注册这条路的形状） ----------
//
// 契约（`dsh-subagent` 的 `SubagentCatalogEvent`，与投影条目**不是**一个形状）：
// `{version: 0|1|2|3, childId, childCreatedAt, mode, label?, name?}`。父会话在子级建立成功时追加它，
// 所以跟随流里就有——不再依赖「点开面板」那一下 RPC。
{
  assert.deepStrictEqual(
    subagentFromCatalogEvent({ version: 0, childId: "s-1", childCreatedAt: 1, mode: "continuable", label: "调研契约" }),
    // `createdAt` 照收：判定时间并列时的先后判据（见 SubagentView.createdAt）
    { id: "s-1", createdAt: 1, label: "调研契约", mode: "continuable" },
  );
  // one-shot 的 label 可省 → 退回 id（与另两种来源同口径）
  assert.deepStrictEqual(
    subagentFromCatalogEvent({ version: 0, childId: "s-2", childCreatedAt: 2, mode: "one-shot" }),
    { id: "s-2", createdAt: 2, label: "s-2", mode: "one-shot" },
  );
  // 没有 childCreatedAt 就不带这个键（缺值不等于 0：0 会被当成「最老」参与并列判据）
  assert.strictEqual(
    "createdAt" in subagentFromCatalogEvent({ version: 0, childId: "s-6", mode: "one-shot" })!,
    false,
    "事件没给创建时刻时不许补一个 0",
  );
  // 词表外的 mode 一律当 one-shot：拿它去 follow 不会被鉴权拒绝，反过来会
  assert.strictEqual(
    subagentFromCatalogEvent({ version: 0, childId: "s-3", mode: "future-mode" })?.mode,
    "one-shot",
  );
  // **不猜**：版本认不出、childId 缺失就当没有（交给 RPC 那条完整路兜）
  for (const version of [1, 2, 3]) {
    assert.deepStrictEqual(
      subagentFromCatalogEvent({ version, childId: "named", childCreatedAt: 3, mode: "continuable", name: "reviewer", label: "审阅" }),
      { id: "named", createdAt: 3, label: "审阅", mode: "continuable" },
    );
    assert.equal(subagentFromCatalogEvent({ version, childId: "external", mode: "external" })?.mode, "one-shot");
  }
  for (const version of [4, "3", null, undefined]) {
    assert.strictEqual(subagentFromCatalogEvent({ version, childId: "s-4", mode: "one-shot" }), undefined);
  }
  assert.strictEqual(subagentFromCatalogEvent({ version: 0, mode: "one-shot" }), undefined);
  assert.strictEqual(subagentFromCatalogEvent(null), undefined);
  // 事件里没有 activity：不知道就不下发（与投影同口径）
  assert.strictEqual(subagentFromCatalogEvent({ version: 0, childId: "s-5", mode: "one-shot" })?.activity, undefined);
}
console.log("projections: subagent/catalog 事件的形状与不猜口径 ✓");

// ---------- 5c. 状态中继：只改匹配那一条的 activity ----------
//
// 官方同款（`dsh-api-session-controller` 客户端的 `updateCatalogActivity`）：
// `api-session/status` 对每个 agent 都发，子代理也在内——状态点与头部按钮的呼吸
// 就是靠这条在「不点开面板」时也正确。
{
  const entries = [
    { id: "s-1", label: "A", mode: "continuable" as const, activity: "inactive" as const },
    { id: "s-2", label: "B", mode: "one-shot" as const, activity: "running" as const },
  ];
  const up = withSubagentActivity(entries, "s-1", true);
  assert.strictEqual(up.changed, true);
  assert.deepStrictEqual(up.entries.map((item) => item.activity), ["running", "running"]);
  assert.strictEqual(entries[0].activity, "inactive", "必须纯函数：不改原数组");
  // 值没变就不算变化（否则每次状态中继都会白刷一帧面板）
  assert.strictEqual(withSubagentActivity(up.entries, "s-1", true).changed, false);
  // 不是本会话已注册的子代理 → 不动手
  assert.strictEqual(withSubagentActivity(entries, "s-unknown", true).changed, false);
}
console.log("projections: 状态中继只改匹配那一条，且按 changed 判据发帧 ✓");

// ---------- 6. 子代理目录的两个来源：mode 取值必须同口径 ----------

{
  // 打开子代理时按 mode 选 address.mode，硬编码 continuable 会被宿主以
  // `subagent/unauthorized` 拒绝。旧 RPC 通道已删除后只剩投影与事件两路，两者
  // 对同一个 mode 的折算必须一致。
  assert.deepStrictEqual(
    subagentCatalogFromProjection([{ id: "s-9", mode: "one-shot" }]).map((item) => item.mode),
    ["one-shot"],
  );
  assert.deepStrictEqual(
    subagentFromCatalogEvent({ version: 0, childId: "s-9", mode: "one-shot" })?.mode,
    "one-shot",
    "durable 事件那一路的 mode 与投影同口径",
  );
  // 投影没有 activity：不能从缺值猜「正在运行」
  const [entry] = subagentCatalogFromProjection([{ id: "s-10", mode: "continuable" }]);
  assert.strictEqual(entry?.activity, undefined, "投影不提供驻留状态");
}
console.log("projections: 投影与事件两路的 mode 同口径 ✓");

// ---------- 7. 其余投影键的形状（2026-09-19 从 controller.applyProjection 搬进来） ----------
//
// 每个值都按契约构造（`docs/dsh-server-api.md`「投影」一节的键表），断言的是「线格式 →
// 视图值」这一层；效果（写哪个 scope 字段、发哪一帧）在 `scripts/projectionIngest.test.ts`。
//
// 形状读错可能不报错而恒为空；见 docs/design-projections.md 的目标与子代理形状规则。

// 7.1 permissions：只读 currentValue（options 没有消费点，不解析）
{
  assert.strictEqual(
    permissionFromProjection({
      options: [{ value: "read-only", name: "只读" }],
      currentValue: "workspace-write",
    }),
    "workspace-write",
  );
  assert.strictEqual(permissionFromProjection({ currentValue: "" }), undefined, "空串 = 没有权限信息");
  assert.strictEqual(permissionFromProjection({ options: [] }), undefined);
  assert.strictEqual(permissionFromProjection(null), undefined);
}
console.log("projections: permissions 只取 currentValue ✓");

// 7.1b 权限目录：Auto review 档在不在（`permissionPresets/catalog`）
//
// 契约：`{options: PresetOption[]; defaultOptions: PresetOption[]; defaultPreset: string}`。
// 判据只看 `options` 里有没有 `value === 'auto'`：
// - 官方的 `names` = 配置表 + **在世时的 `auto`**（`registerAuto()`），所以目录就是
//   「这个部署现在有没有这一档」的权威结论；
// - `defaultOptions` 是「新会话默认值」的白名单，**永远不含 `auto`**——把它当判据会
//   在真正的 Auto 部署上漏掉这一档（那正是 `agentPresetsFromList` 那次踩过的坑：
//   拿一个不是给这条判据用的字段去判）。
{
  const autoOption = { value: "auto", name: "Auto review", description: "无沙箱运行…" };
  const configured = [
    { value: "workspace-write", name: "workspace-write" },
    { value: "danger-full-access", name: "danger-full-access" },
  ];
  assert.strictEqual(
    permissionCatalogHasAuto({ options: [...configured, autoOption], defaultOptions: configured, defaultPreset: "workspace-write" }),
    true,
    "options 里有 auto = 这个部署开着 Auto review 集成",
  );
  assert.strictEqual(
    permissionCatalogHasAuto({ options: configured, defaultOptions: configured, defaultPreset: "workspace-write" }),
    false,
    "options 里没有 auto = 没有这一档",
  );
  assert.strictEqual(
    permissionCatalogHasAuto({ options: [], defaultOptions: [...configured, autoOption] }),
    false,
    "只出现在 defaultOptions 里不算（那不是这条判据的字段）",
  );
  // 形状认不出 / 服务端没给目录：按「没有」处理（按肯定证据写）
  assert.strictEqual(permissionCatalogHasAuto(undefined), false);
  assert.strictEqual(permissionCatalogHasAuto(null), false);
  assert.strictEqual(permissionCatalogHasAuto({}), false);
  assert.strictEqual(permissionCatalogHasAuto({ options: "auto" }), false);
  assert.strictEqual(permissionCatalogHasAuto({ options: [null, 7, "auto"] }), false, "元素不是对象时不猜");
}
console.log("projections: permissionPresets/catalog 的 auto 判据 ✓");

// 7.2 todos：`content` / `text` 两种拼写、状态词表、坏值兜底
{
  const view = todosFromProjection([
    { id: "t1", content: "写文档", status: "in_progress" },
    { id: "t2", text: "跑测试", status: "completed" },
    { content: "没有 id 也没有状态" },
    { id: "t4", content: "词表外的状态", status: "cancelled" },
  ]);
  assert.deepStrictEqual(view, [
    { id: "t1", content: "写文档", status: "in_progress" },
    { id: "t2", content: "跑测试", status: "completed" },
    { id: "2", content: "没有 id 也没有状态", status: "pending" },
    { id: "t4", content: "词表外的状态", status: "pending" },
  ]);
  assert.deepStrictEqual(todosFromProjection(null), [], "契约允许 null（= 没有待办）");
  assert.deepStrictEqual(todosFromProjection("坏了"), []);
}
console.log("projections: todos 形状与状态词表 ✓");

// 7.3 contextPressure：三个水位各自可选（缺哪个就是哪个缺失，**不折成 0**）
{
  assert.deepStrictEqual(
    contextPressureFromProjection({ pressureTokens: 19206, projectedTokens: 19844, contextWindow: 65536 }),
    { pressureTokens: 19206, projectedTokens: 19844, contextWindow: 65536 },
  );
  assert.deepStrictEqual(
    contextPressureFromProjection({ contextWindow: 65536 }),
    { pressureTokens: undefined, projectedTokens: undefined, contextWindow: 65536 },
    "实测分子后到：先只有分母时分子必须是 undefined，不是 0",
  );
  assert.deepStrictEqual(contextPressureFromProjection({ pressureTokens: "19206" }).pressureTokens, undefined);
  assert.deepStrictEqual(contextPressureFromProjection(undefined), {
    pressureTokens: undefined,
    projectedTokens: undefined,
    contextWindow: undefined,
  });
}
console.log("projections: contextPressure 三个水位各自可选 ✓");

// 7.4 tokenUsage：四桶互不重叠，坏值补 0（这个键永远给得出完整对象）
{
  assert.deepStrictEqual(
    tokenUsageFromProjection({
      uncachedInputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
    }),
    { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
  );
  assert.deepStrictEqual(tokenUsageFromProjection({ outputTokens: 2 }), {
    uncachedInputTokens: 0,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
}
console.log("projections: tokenUsage 四桶 ✓");

// 7.5 turnOutline：承重字段（turn/seq）坏了整条丢弃，两段预览坏了退化成空串
{
  const view = turnOutlineFromProjection([
    { turn: 0, seq: 12, prompt: "问", response: "答" },
    { turn: 1, seq: 40, prompt: 42, response: null },
    { seq: 60, prompt: "缺 turn", response: "x" },
    { turn: 3, prompt: "缺 seq", response: "x" },
    { turn: -1, seq: 70, prompt: "坏 turn", response: "x" },
    { turn: 4, seq: 2.5, prompt: "非整数 seq", response: "x" },
  ]);
  assert.deepStrictEqual(
    view,
    [
      { turn: 0, seq: 12, prompt: "问", response: "答" },
      { turn: 1, seq: 40, prompt: "", response: "" },
    ],
    "只有带合法 turn+seq 的条目留下；预览字段类型不对就是空串",
  );
  assert.deepStrictEqual(turnOutlineFromProjection(null), []);
}
console.log("projections: turnOutline 承重字段与预览的容忍度 ✓");

// 7.6 imageLimits：0 与缺失同义（不能当成「零字节上限」）；五项都要解析出来
{
  assert.deepStrictEqual(
    imageLimitsFromProjection({
      maxImageBytes: 8388608,
      maxImagesPerMessage: 24,
      maxMessageImageBytes: 209715200,
      maxImagePixels: 64000000,
      maxImageDimension: 8192,
    }),
    {
      maxImagesPerMessage: 24,
      maxImageBytes: 8388608,
      maxMessageImageBytes: 209715200,
      maxImagePixels: 64000000,
      maxImageDimension: 8192,
    },
    "像素与单边也要解析：接入时的预检靠它们（过去只解析三个，超限只能在提交后被服务端拒）",
  );
  assert.deepStrictEqual(imageLimitsFromProjection({ maxImageBytes: 0 }), {
    maxImagesPerMessage: undefined,
    maxImageBytes: undefined,
    maxMessageImageBytes: undefined,
    maxImagePixels: undefined,
    maxImageDimension: undefined,
  });
}
console.log("projections: imageLimits 上限取值 ✓");

// 7.7 title：`null` / 空串 / 非字符串都是「没有标题」
{
  assert.strictEqual(titleFromProjection("部署默认模型"), "部署默认模型");
  assert.strictEqual(titleFromProjection(null), undefined);
  assert.strictEqual(titleFromProjection(""), undefined);
  assert.strictEqual(titleFromProjection(42), undefined);
}
console.log("projections: title 取值 ✓");

// 7.8 contextBreakdown：三个字段**全有或全无**（半份构成画出来的占比是错的）
{
  assert.deepStrictEqual(
    contextBreakdownFromProjection({ systemTokens: 1, toolsTokens: 2, messageTokens: 3 }),
    { systemTokens: 1, toolsTokens: 2, messageTokens: 3 },
  );
  assert.strictEqual(contextBreakdownFromProjection({ systemTokens: 1, toolsTokens: 2 }), undefined);
  assert.strictEqual(contextBreakdownFromProjection(null), undefined);
}
console.log("projections: contextBreakdown 全有或全无 ✓");

// 7.9 sessionStats：`llmMs` / `toolMs` 承重，其余缺失补 0
{
  assert.deepStrictEqual(sessionStatsFromProjection({ turns: 3, steps: 9, llmMs: 1200, toolMs: 300 }), {
    turns: 3,
    steps: 9,
    llmMs: 1200,
    toolMs: 300,
    ttftMs: 0,
    ttftSteps: 0,
    decodeMs: 0,
    decodeTokens: 0,
  });
  assert.strictEqual(sessionStatsFromProjection({ turns: 3, steps: 9 }), undefined);
}
console.log("projections: sessionStats 承重字段 ✓");

// 7.10 modelSelection：`next ?? lastUsed`；半截选择按「没有选择」处理
{
  assert.deepStrictEqual(
    modelSelectionFromProjection({
      lastUsed: { provider: "p", model: "m1" },
      next: { provider: "p", model: "m2", reasoningEffort: "high" },
    }),
    { provider: "p", model: "m2", reasoningEffort: "high" },
    "胶囊显示「下一次会用什么」，所以 next 优先",
  );
  assert.deepStrictEqual(modelSelectionFromProjection({ lastUsed: { provider: "p", model: "m1" }, next: null }), {
    provider: "p",
    model: "m1",
    reasoningEffort: undefined,
  });
  assert.strictEqual(
    modelSelectionFromProjection({ lastUsed: null, next: null }),
    undefined,
    "新会话的投影**存在**但没有选择——这正是「套部署默认」的判据，不能与「投影缺失」混为一谈",
  );
  assert.strictEqual(modelSelectionFromProjection({ next: { provider: "p" } }), undefined);
  assert.strictEqual(modelSelectionFromProjection(undefined), undefined);
}
console.log("projections: modelSelection 取 next ?? lastUsed ✓");

// 7.11 subagentCatalog 的纯解析（与 RPC 列表的合并见第 6 节）
{
  const entries = subagentCatalogFromProjection([
    { id: "s-1", mode: "continuable", label: "A" },
    { id: "s-2", mode: "one-shot" },
  ]);
  assert.deepStrictEqual(entries, [
    { id: "s-1", label: "A", mode: "continuable" },
    { id: "s-2", label: "s-2", mode: "one-shot" },
  ]);
  assert.ok(!("activity" in entries[0]), "投影里没有 activity——它是 RPC 行的字段（第 4 节的 bug 就是这个）");
}
console.log("projections: subagentCatalog 纯解析（无 activity）✓");

// 7.12 agentPreset：`string | null`，空串与 null 同义（= 这个部署没有组装预设）
{
  assert.strictEqual(agentPresetFromProjection("standard"), "standard");
  assert.strictEqual(agentPresetFromProjection(null), undefined, "null = 没有预设，界面据此不渲染下拉框");
  assert.strictEqual(agentPresetFromProjection(""), undefined);
  assert.strictEqual(agentPresetFromProjection(42), undefined);

  // 7.13 旧服 agentPresets/list 的 roster：没有新字段、也没有 ui-agent-preset 设置命名空间
  //
  // 旧服仍按原来的 ui-settings.enabled 控制选择入口，列出全部健康预设（含当时内置的
  // cordis）；返回 legacy: true，界面据此用上一版内置文案。
  assert.deepStrictEqual(
    agentPresetsFromList({
      presets: [
        { id: "standard", isDefault: true, name: "标准模式", description: "完整编码 agent" },
        { id: "broken-one", isDefault: false, broken: "composition cannot be read" },
        { id: "minimal", isDefault: false },
        { id: "cordis", isDefault: false },
        { id: "chat", isDefault: false },
      ],
    }),
    {
      options: [
        { id: "standard", name: "标准模式", description: "完整编码 agent", isDefault: true },
        { id: "minimal" },
        { id: "cordis" },
        { id: "chat" },
      ],
      selectable: true,
      legacy: true,
    },
    "旧服：坏掉的预设滤掉，聊天模式与内置 cordis 照旧列出",
  );
  const oldRoster = { presets: [{ id: "standard", isDefault: true }] };
  assert.deepStrictEqual(
    agentPresetsFromList(oldRoster),
    { options: [{ id: "standard", isDefault: true }], selectable: true, legacy: true },
    "旧服缺省（读不到客户端偏好）按允许",
  );
  assert.deepStrictEqual(
    agentPresetsFromList(oldRoster, true),
    { options: [{ id: "standard", isDefault: true }], selectable: true, legacy: true },
  );
  assert.deepStrictEqual(
    agentPresetsFromList(oldRoster, false),
    { options: [], selectable: false, legacy: true },
    "旧服关掉选择入口 = 目录给空表",
  );
  assert.deepStrictEqual(
    agentPresetsFromList({ presets: [{ id: "standard", isDefault: true }], modeSelectionEnabled: false }, true),
    { options: [{ id: "standard", isDefault: true }], selectable: true, legacy: true },
    "modeSelectionEnabled 已随兼容期限删除，不再影响目录",
  );
  assert.deepStrictEqual(
    agentPresetsFromList({
      presets: [{ name: "没有 id" }, { id: 7 }, { id: "ok", name: 42, description: null }],
    }),
    { options: [{ id: "ok" }], selectable: true, legacy: true },
    "id 是承重字段；其余字段类型不对按「没有」处理",
  );

  // 7.14 新代 roster（0.4.1-alpha.1 起）：旧服字段不再是判据；内置聊天默认隐藏，
  // 只有 chatEnabled === true 或它是默认模式才进菜单；隐藏项移进 unavailable 供历史回显。
  const newRoster = {
    presets: [
      { id: "ptc", isDefault: true },
      { id: "chat" },
      { id: "custom", name: "我的模式", description: "只跑测试" },
    ],
    legacyEnabled: false,
    legacyIds: ["standard", "cordis"],
    unavailable: {
      standard: { id: "standard" },
      cordis: { id: "standard" },
      minimal: { id: "minimal" },
      brokenMeta: { id: 7 },
    },
  };
  assert.deepStrictEqual(
    agentPresetsFromList(newRoster, { chatSettingPresent: true }),
    {
      options: [
        { id: "ptc", isDefault: true },
        { id: "custom", name: "我的模式", description: "只跑测试" },
      ],
      selectable: true,
      unavailable: {
        chat: { id: "chat" },
        standard: { id: "standard" },
        cordis: { id: "standard" },
        minimal: { id: "minimal" },
      },
      chatEnabled: false,
      legacyEnabled: false,
      legacyIds: ["standard", "cordis"],
    },
    "新代：内置聊天未启用又不作默认时隐藏；Host 的 unavailable 保留且坏条目丢弃",
  );
  assert.deepStrictEqual(
    agentPresetsFromList(newRoster, { chatEnabled: true, chatSettingPresent: true }),
    {
      options: [
        { id: "ptc", isDefault: true },
        { id: "chat" },
        { id: "custom", name: "我的模式", description: "只跑测试" },
      ],
      selectable: true,
      unavailable: {
        standard: { id: "standard" },
        cordis: { id: "standard" },
        minimal: { id: "minimal" },
      },
      chatEnabled: true,
      legacyEnabled: false,
      legacyIds: ["standard", "cordis"],
    },
    "新代：chatEnabled === true 时内置聊天进菜单",
  );
  assert.deepStrictEqual(
    agentPresetsFromList(
      { presets: [{ id: "ptc" }, { id: "chat", isDefault: true }] },
      { chatSettingPresent: true, chatEnabled: false },
    ),
    {
      options: [{ id: "ptc" }, { id: "chat", isDefault: true }],
      selectable: true,
      chatEnabled: true,
    },
    "默认模式是内置聊天时即使偏好关闭也保留（官方 visibleModes 同口径）",
  );
  const customChat = { presets: [{ id: "ptc", isDefault: true }, { id: "chat", name: "Custom chat" }] };
  assert.deepStrictEqual(
    agentPresetsFromList(customChat, { chatSettingPresent: true }),
    {
      options: [{ id: "ptc", isDefault: true }, { id: "chat", name: "Custom chat" }],
      selectable: true,
    },
    "具名自定义 chat 不算内置聊天，不受 chatEnabled 过滤",
  );
  assert.deepStrictEqual(
    agentPresetsFromList(newRoster, { selectionEnabled: false, chatSettingPresent: true }),
    agentPresetsFromList(newRoster, { chatSettingPresent: true }),
    "新代不再用 ui-settings.enabled 控制预设选择",
  );
  // 只有新字段、没有 chatSettingPresent 也判为新代（例如设置插件未部署但 roster 已是新形状）
  assert.deepStrictEqual(
    agentPresetsFromList({ presets: [{ id: "ptc", isDefault: true }, { id: "chat" }], legacyIds: ["standard"] }),
    {
      options: [{ id: "ptc", isDefault: true }],
      selectable: true,
      unavailable: { chat: { id: "chat" } },
      chatEnabled: false,
      legacyIds: ["standard"],
    },
  );
  // 形状认不出（没给目录 / 坏值）一律按「没有」处理
  assert.deepStrictEqual(agentPresetsFromList(undefined), { options: [], selectable: false });
  assert.deepStrictEqual(agentPresetsFromList({ presets: "坏了" }), { options: [], selectable: false });
  assert.deepStrictEqual(agentPresetsFromList(undefined, true), { options: [], selectable: false });
}
console.log("projections: agentPreset 投影 + 新旧 roster 目录（坏预设、聊天可见性与 unavailable）✓");


// ---------- 8. GoalBar 内联编辑：冻结原 ref / 正文，按身份隔离草稿 ----------
//
// 复审问题：点击编辑只存了 draft 字符串，保存时才用 `goalRefOf(goal)` 取**最新**
// revision；别的窗口先提交使 revision 增长后，本窗保存会把它刚写的新正文覆盖掉。
// 这里用 jsdom + 真实 React DOM 驱动生产 `GoalBar`，只观察真正发出的目标帧。
{
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://goal-edit.test.invalid/",
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.Event = dom.window.Event;
  globals.KeyboardEvent = dom.window.KeyboardEvent;
  globals.MessageEvent = dom.window.MessageEvent;
  globals.MutationObserver = dom.window.MutationObserver;
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globals.requestAnimationFrame = (callback: FrameRequestCallback): number =>
    setTimeout(() => callback(Date.now()), 0) as unknown as number;
  globals.cancelAnimationFrame = (handle: number): void => clearTimeout(handle);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  dom.window.Range.prototype.getBoundingClientRect = () => new dom.window.DOMRect();

  const frames: Extract<WebviewToHost, { type: "goalAction" }>[] = [];
  globals.acquireVsCodeApi = () => ({
    postMessage(frame: unknown) {
      if ((frame as { type?: unknown }).type === "goalAction") {
        frames.push(frame as Extract<WebviewToHost, { type: "goalAction" }>);
      }
    },
    setState() {},
  });

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { GoalBar } = await import("../src/webview/components/Composer");
  const { TextsContext, dictionaryFor } = await import("../src/webview/texts");
  const texts = dictionaryFor("zh");

  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  const render = (goal: GoalView | undefined, sessionId: string | undefined): void => {
    act(() => {
      root.render(
        React.createElement(
          TextsContext.Provider,
          { value: texts },
          React.createElement(GoalBar, { goal, sessionId }),
        ),
      );
    });
  };
  const button = (title: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => item.title === title);
    assert.ok(found, `找不到按钮：${title}`);
    return found;
  };
  const input = (): HTMLInputElement | null =>
    container.querySelector<HTMLInputElement>("input.goal-edit-input");
  const click = (element: Element): void => {
    act(() => {
      (element as HTMLElement).click();
    });
  };
  const type = (value: string): void => {
    const element = input();
    assert.ok(element, "编辑输入框应当存在");
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(setter, "输入框 value setter 可用");
    act(() => {
      setter.call(element, value);
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.strictEqual(input()?.value, value, "输入的草稿应当回显在输入框里");
  };
  const goalAt = (revision: number, over: Partial<GoalView> = {}): GoalView => ({
    id: "g-1",
    revision,
    objective: "旧目标",
    phase: "active",
    rounds: 1,
    maxRounds: 8,
    activation: "armed",
    ...over,
  });

  // ① 编辑期间同 id 的 revision / 正文都前进：草稿与占位符不变，保存仍发原 ref。
  render(goalAt(1), "s-1");
  click(button(texts.goalEdit));
  type("本窗修改");
  render(goalAt(2, { objective: "别窗新提交" }), "s-1");
  assert.strictEqual(input()?.value, "本窗修改", "别窗的投影不覆盖本窗正在编辑的草稿");
  assert.strictEqual(input()?.placeholder, "旧目标", "占位符冻结为进入编辑时的正文");
  click(button(texts.goalSave));
  assert.strictEqual(input(), null, "保存后退出编辑态");
  assert.deepStrictEqual(
    frames,
    [{ type: "goalAction", action: "edit", ref: { id: "g-1", revision: 1 }, objective: "本窗修改" }],
    "保存必须使用进入编辑时冻结的 ref（revision 1），而不是最新 revision 2",
  );

  // ② 正常编辑：重新点编辑拿当前最新正文与 ref，Enter 保存并 trim。
  frames.length = 0;
  click(button(texts.goalEdit));
  assert.strictEqual(input()?.value, "别窗新提交", "重新进入编辑读当前最新正文");
  type("  重新编辑后的目标  ");
  act(() => {
    input()!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  assert.strictEqual(input(), null, "Enter 保存后退出编辑态");
  assert.deepStrictEqual(
    frames,
    [{ type: "goalAction", action: "edit", ref: { id: "g-1", revision: 2 }, objective: "重新编辑后的目标" }],
    "正常编辑使用进入时的当前 ref，正文 trim 后提交",
  );

  // ③ 切换会话 / 目标 id：旧草稿随子组件卸载丢弃，切回原会话 / 原 id 也不复活。
  frames.length = 0;
  const current = goalAt(2, { objective: "别窗新提交" });
  click(button(texts.goalEdit));
  type("A 的草稿");
  render(goalAt(2, { objective: "会话 B 目标" }), "s-B");
  assert.strictEqual(input(), null, "切到别的会话（目标 id 相同）不显示旧草稿");
  render(current, "s-1");
  assert.strictEqual(input(), null, "切回原会话也不恢复旧草稿");
  click(button(texts.goalEdit));
  type("A 的草稿");
  render(goalAt(2, { id: "g-2", objective: "目标 B" }), "s-1");
  assert.strictEqual(input(), null, "目标 id 变化时不把旧草稿带进新目标");
  render(current, "s-1");
  assert.strictEqual(input(), null, "切回原目标 id 也不恢复旧草稿");
  assert.deepStrictEqual(frames, [], "身份变化丢弃旧草稿，不发出任何目标请求");

  // ④ pause / resume / clear 不经过编辑快照，仍使用操作发生时的最新 ref。
  frames.length = 0;
  render(goalAt(3), "s-1");
  click(button(texts.goalPause));
  render(goalAt(4, { phase: "paused", activation: undefined }), "s-1");
  click(button(texts.goalResume));
  render(goalAt(5, { phase: "blocked", activation: undefined }), "s-1");
  click(button(texts.goalClear));
  assert.deepStrictEqual(
    frames,
    [
      { type: "goalAction", action: "pause", ref: { id: "g-1", revision: 3 } },
      { type: "goalAction", action: "resume", ref: { id: "g-1", revision: 4 } },
      { type: "goalAction", action: "clear", ref: { id: "g-1", revision: 5 } },
    ],
    "pause / resume / clear 继续使用操作发生时的最新 ref",
  );

  act(() => {
    root.unmount();
  });
  container.remove();
  dom.window.close();
}
console.log("projections: GoalBar 编辑冻结 ref / 正文，正常保存且身份隔离（真实 React DOM）✓");

console.log("\nprojections: all assertions passed");
