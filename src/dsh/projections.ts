/**
 * 投影值的形状解析（纯函数，便于离线断言）。
 *
 * 抽出来的理由很直接：`goal` 与 `subagentCatalog` 两个 bug 都是**形状读错**——
 * 按猜测的字段写、没有契约核对、也没有断言，于是「恒为空」这种失败在界面上
 * 表现为「这个功能没有」，而不是报错（docs/design-projections.md
 * 形状解析是这一层里最容易错、又最容易测的部分，所以从控制器里挪出来单测。
 */
import {
  AUTO_REVIEW_PRESET,
  type ChatState,
  type GoalActivation,
  type GoalView,
  type SubagentTimingView,
  type SubagentView,
  type TodoView,
} from "../shared/chat";

/** workingDirectory 的线格式是 string | null；不按本机平台拒绝远端绝对路径。 */
export function workingDirectoryFromProjection(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * `goal` 投影 → 目标条数据。
 *
 * 线格式是**嵌套**的（`GoalProjection`，`dsh-goal/lib/types/types.d.ts`）：
 * ```
 * { goal: { id, revision, objective, phase, blockedReason?, maxGoalRounds },
 *   roundsStarted, createdAt, updatedAt }
 * ```
 * 注意轮次计数在**外层**：`roundsStarted` 不属于 `goal` 本体。
 * 没有目标时投影值是 `null`。
 */
export function goalFromProjection(value: unknown): GoalView | undefined {
  const projection = value as { goal?: unknown; roundsStarted?: unknown } | null | undefined;
  const goal = projection?.goal as
    | {
        id?: unknown;
        revision?: unknown;
        objective?: unknown;
        phase?: unknown;
        blockedReason?: { message?: unknown } | null;
        maxGoalRounds?: unknown;
      }
    | null
    | undefined;
  if (!goal || typeof goal.objective !== "string" || !goal.objective) return undefined;
  const phase = goal.phase;
  return {
    id: typeof goal.id === "string" ? goal.id : undefined,
    revision: typeof goal.revision === "number" ? goal.revision : undefined,
    objective: goal.objective,
    // 词表外的 phase 一律当 active：界面有标签可显示，不至于整条不渲染
    phase: phase === "paused" || phase === "blocked" || phase === "complete" ? phase : "active",
    rounds: typeof projection?.roundsStarted === "number" ? projection.roundsStarted : 0,
    maxRounds: typeof goal.maxGoalRounds === "number" ? goal.maxGoalRounds : undefined,
    blockedReason:
      typeof goal.blockedReason?.message === "string" ? goal.blockedReason.message : undefined,
  };
}

/**
 * 一条 goal 的**进程内**续跑授权（官方 `GoalActivationChanged['goal']` 与
 * `GoalView` 里那三个字段的交集）。
 *
 * `id` / `revision` 是身份：只有它们与当前目标一致时这份授权才算数
 * （官方 `GoalDock` 的 `next.id === goalId && next.revision === revision`）。
 */
export interface GoalActivationSnapshot {
  readonly id: string;
  readonly revision: number;
  readonly activation: GoalActivation;
}

/** 词表外的值一律不认（**不降级成 armed**）。 */
function goalActivationValue(value: unknown): GoalActivation | undefined {
  return value === "armed" || value === "disarmed" ? value : undefined;
}

/**
 * `goals/get` 的返回值（官方 `GoalView | undefined`）→ 续跑授权要的三个字段。
 *
 * 这里只取身份与 `activation`：目标本体仍以 `goal` 投影为权威（投影是 durable 的，
 * RPC 是进程内视图）。形状认不出（没有目标 / 字段缺失 / 词表外）一律 `undefined`
 * ——不知道就不下结论，目标条不会因此显示暂停或恢复。
 */
export function goalActivationFromView(value: unknown): GoalActivationSnapshot | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const view = value as { id?: unknown; revision?: unknown; activation?: unknown };
  const activation = goalActivationValue(view.activation);
  if (activation === undefined) return undefined;
  if (typeof view.id !== "string" || !view.id) return undefined;
  if (typeof view.revision !== "number" || !Number.isFinite(view.revision)) return undefined;
  return { id: view.id, revision: view.revision, activation };
}

/**
 * `goal/activation-changed` 的 emit 参数 → 一条归一化事件。
 *
 * 契约（`dsh-goal` 的 `GoalActivationChanged`）：
 * `{sessionId, goal?: {id, revision, activation}}`。`goal` 缺席表示「当前没有目标」，
 * 调用方据此清掉快照；`goal` 在但形状认不出时整条不采纳（返回 `undefined`），
 * **不能**当成清空——那会把一次坏帧变成「没有授权」的假结论。
 */
export function goalActivationEventFromArgs(
  args: readonly unknown[],
): { readonly sessionId: string; readonly goal?: GoalActivationSnapshot } | undefined {
  const payload = args[0];
  if (payload === null || typeof payload !== "object") return undefined;
  const wire = payload as { sessionId?: unknown; goal?: unknown };
  if (typeof wire.sessionId !== "string" || !wire.sessionId) return undefined;
  if (!("goal" in wire) || wire.goal === undefined) return { sessionId: wire.sessionId };
  const goal = goalActivationFromView(wire.goal);
  if (goal === undefined) return undefined;
  return { sessionId: wire.sessionId, goal };
}

/**
 * 官方 activation source 的 `activeRef`：只有 durable 阶段是 `active`、且身份完整的
 * 目标才去读进程内授权（paused / blocked / complete 的状态由 phase 本身表达）。
 */
export function activeGoalRef(goal: GoalView | undefined): { readonly id: string; readonly revision: number } | undefined {
  if (!goal || goal.phase !== "active") return undefined;
  if (typeof goal.id !== "string" || !goal.id) return undefined;
  if (typeof goal.revision !== "number" || !Number.isFinite(goal.revision)) return undefined;
  return { id: goal.id, revision: goal.revision };
}

/**
 * 把 activation 快照并进目标条数据；判据与官方 `GoalDock` 逐字一致
 * （`id` 与 `revision` 都相等才采用）。
 *
 * 不匹配、或快照缺席时**明确去掉** `activation`（连同目标数据里上一次合并留下的
 * 旧值）：界面据此既不给 Pause 也不给 Resume，而不是拿上一版授权继续显示。
 */
export function mergeGoalActivation(
  goal: GoalView | undefined,
  snapshot: GoalActivationSnapshot | undefined,
): GoalView | undefined {
  if (!goal) return undefined;
  const rest: GoalView = { ...goal };
  // 先清掉上一版合并留下的授权：不匹配 / 没有快照 = 不知道，不能沿用
  delete rest.activation;
  if (snapshot !== undefined && goal.id === snapshot.id && goal.revision === snapshot.revision) {
    return { ...rest, activation: snapshot.activation };
  }
  return rest;
}

/**
 * `plan` 投影 → 「计划模式是否生效」。
 *
 * 投影是 `{ active, pending }`（`dsh-plan-mode/lib/types/types.d.ts`）：
 * `active` 是**已落日志**的状态（最后一条 `plan/mode`），`pending` 表示有一次
 * `/plan` 选择指向与 `active` 不同的目标、且还没有 `plan/mode` 记录它。
 * 所以**生效**状态是 `pending ? !active : active`（等价于 `active !== pending`）。
 *
 * 只读 `active` 会在**轮次进行中**点「进入计划模式」时立刻出错：那一刻服务端返回
 * 「Entering plan mode (applies from the next step).」，`active` 仍为 false，于是
 * 按钮看起来毫无反应——用户会再点一次，而契约里对同一目标重复选择是 no-op。
 * 官方 chip 用的就是这个表达式（`dsh-client-ui-plan/lib/client.js:47`）。
 */
export function planModeFromProjection(value: unknown): boolean {
  const projection = value as { active?: unknown; pending?: unknown } | null | undefined;
  const active = Boolean(projection?.active);
  const pending = Boolean(projection?.pending);
  return pending ? !active : active;
}

/** 目录整值验形与缓存逐行补缺共用；不能把任意值强转成会话 id 或只读身份。 */
export function isSubagentCatalogRow(value: unknown): value is {
  id: string;
  mode: "continuable" | "one-shot" | "unknown" | "external";
  createdAt?: number;
  label?: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { id, mode, createdAt, label } = value as Record<string, unknown>;
  return typeof id === "string" && id.trim().length > 0
    && (mode === "continuable" || mode === "one-shot" || mode === "unknown" || mode === "external")
    && (createdAt === undefined || Number.isFinite(createdAt))
    && (label === undefined || typeof label === "string");
}

/**
 * `subagentCatalog` 投影 → 子代理列表。
 *
 * 投影值是 `SubagentCatalogEntry[]` = `{id, createdAt, mode, label?}`——**没有**
 * `kind`/`activity`（驻留状态由 `api-session/status` 中继补）。
 *
 * 本函数只读目录字段；驻留状态由后续合流保留，不能从投影缺值猜「正在运行」。
 * `createdAt` 照收（判定时间并列时的先后判据，见 `SubagentView.createdAt`）。
 *
 * @param value 投影值（数组）。
 */
export function subagentCatalogFromProjection(value: unknown): SubagentCatalogEntryView[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isSubagentCatalogRow).map((child) => {
    const id = child.id;
    return {
      id,
      ...(child.createdAt === undefined ? {} : { createdAt: child.createdAt }),
      label: child.label || id,
      // unknown / external 是契约内的模式，但都不能作为可继续的会话。
      mode: child.mode === "continuable" ? "continuable" : "one-shot",
    };
  });
}

/** 投影目录一条（**没有** `activity`：投影里根本没这个字段）。 */
export type SubagentCatalogEntryView = Pick<SubagentView, "id" | "createdAt" | "label" | "mode">;

/**
 * `subagent` 投影 → 这一条会话**自己的子代理身份**。
 *
 * 契约（`SubagentIdentityProjection`）：`{mode:'one-shot', label?, seq}` 或
 * `{mode:'continuable', label, seq}`。它回答「这条会话属于哪一级子代理」，而父链
 * 来自 `session/list` 每一行的 `parentSessionId`——两者合起来，宿主不必打开每一条
 * 子代理会话就能画出多层树。
 *
 * `mode` 认不出时按 one-shot：拿它去 follow 不会被鉴权拒绝，反过来会
 * （与 `subagentCatalogFromProjection` 同一条保守护栏）。
 */
export function subagentIdentityFromProjection(
  value: unknown,
): { label?: string; mode: SubagentView["mode"] } | undefined {
  const identity = value as { mode?: unknown; label?: unknown } | null | undefined;
  if (!identity || typeof identity !== "object") return undefined;
  const label = typeof identity.label === "string" && identity.label ? identity.label : undefined;
  return {
    ...(label ? { label } : {}),
    mode: identity.mode === "continuable" ? "continuable" : "one-shot",
  };
}

/**
 * `subagentTiming` 投影 → 界面要的耗时边界。
 *
 * 契约（`SubagentTimingProjection`）：
 * ```
 * { settledMs, active?: { since, through }, lastTurnCompleted?, lastTurnEndedAt? }
 * ```
 * 只收本扩展用的三个字段：`lastTurnCompleted` 不参与状态（见 `SubagentTimingView`）。
 * 逐字段验形状，**坏字段丢掉而不是让整条计时消失**：`settledMs` 是承重字段
 * （没有它就不知道已结束轮次的累计），`active` / `lastTurnEndedAt` 各自独立可选。
 *
 * `lastTurnEndedAt` **缺失是正常形态**：0.3.0-rc.1 之前的 v3 冷检查点没有这个字段，
 * 界面因此只显示累计耗时，绝不拿会话语义上的 `updatedAt` 冒充「最近一轮结束」。
 */
export function subagentTimingFromProjection(value: unknown): SubagentTimingView | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as { settledMs?: unknown; active?: unknown; lastTurnEndedAt?: unknown };
  const settledMs = raw.settledMs;
  if (typeof settledMs !== "number" || !Number.isFinite(settledMs) || settledMs < 0) return undefined;
  const active = ((): SubagentTimingView["active"] => {
    if (!raw.active || typeof raw.active !== "object" || Array.isArray(raw.active)) return undefined;
    const { since, through } = raw.active as { since?: unknown; through?: unknown };
    if (typeof since !== "number" || !Number.isFinite(since) || since < 0) return undefined;
    if (typeof through !== "number" || !Number.isFinite(through) || through < 0) return undefined;
    return { since, through };
  })();
  const lastTurnEndedAt = typeof raw.lastTurnEndedAt === "number"
    && Number.isFinite(raw.lastTurnEndedAt) && raw.lastTurnEndedAt >= 0
    ? raw.lastTurnEndedAt
    : undefined;
  return {
    settledMs,
    ...(active === undefined ? {} : { active }),
    ...(lastTurnEndedAt === undefined ? {} : { lastTurnEndedAt }),
  };
}

/** 两条计时边界是否逐字段相同（宿主账本与目录行的等价判据）。 */
export function sameSubagentTiming(
  left: SubagentTimingView | undefined,
  right: SubagentTimingView | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  if (left.settledMs !== right.settledMs) return false;
  if (left.lastTurnEndedAt !== right.lastTurnEndedAt) return false;
  if ((left.active === undefined) !== (right.active === undefined)) return false;
  if (left.active === undefined || right.active === undefined) return true;
  return left.active.since === right.active.since && left.active.through === right.active.through;
}

/**
 * 计时变化在**当前显示**上是否可观察。
 *
 * 运行中那一档以「当前时刻」为终点，`active.through` 不参与显示（官方
 * `activityDuration` 同口径）；跳过这类只前进 `through` 的帧，避免每次日志事件
 * 都重推整份目录。已停止的行读 `through`（中断上界），任何字段变化都要重推。
 */
export function subagentTimingDisplayChanged(
  previous: SubagentTimingView | undefined,
  next: SubagentTimingView,
  running: boolean,
): boolean {
  if (previous === undefined) return true;
  if (previous.settledMs !== next.settledMs) return true;
  if (previous.lastTurnEndedAt !== next.lastTurnEndedAt) return true;
  if ((previous.active === undefined) !== (next.active === undefined)) return true;
  if (previous.active === undefined || next.active === undefined) return false;
  if (previous.active.since !== next.active.since) return true;
  return !running && previous.active.through !== next.active.through;
}

/**
 * `subagent/catalog` **durable 事件** → 目录一条（子代理「注册」的形状读取）。
 *
 * 这是第三种形状，别和上面两种混：
 * ```
 * { version: 0, childId, childCreatedAt, mode, label? }   // SubagentCatalogEvent
 * ```
 * 父会话在子级建立成功时追加它（`dsh-subagent` 的 `establishCatalogChild`），
 * 所以**跟随流里就能拿到**——不必等投影快照。
 *
 * 两条纪律：
 * - 版本不在已知的 0 / 1 / 2 / 3 内或 `childId` 空 → `undefined`（认不出的版本**不猜**，留给投影与状态中继）；
 * - **不设 `activity`**：事件里没有这个字段，状态由 `api-session/status` 中继给。
 *
 * `childCreatedAt` 照收成 `createdAt`（判定时间并列时的先后判据，见 `SubagentView.createdAt`）。
 */
export function subagentFromCatalogEvent(value: unknown): SubagentView | undefined {
  const event = value as { version?: unknown; childId?: unknown; childCreatedAt?: unknown; mode?: unknown; label?: unknown } | null | undefined;
  if (!event || ![0, 1, 2, 3].some((version) => event.version === version)) return undefined;
  const id = typeof event.childId === "string" ? event.childId : "";
  if (!id) return undefined;
  return {
    id,
    ...(typeof event.childCreatedAt === "number" && Number.isFinite(event.childCreatedAt)
      ? { createdAt: event.childCreatedAt }
      : {}),
    label: typeof event.label === "string" && event.label ? event.label : id,
    mode: event.mode === "continuable" ? "continuable" : "one-shot",
  };
}

/**
 * 把一条目录**并入**列表（注册语义：只增不删）。
 *
 * 各来源（durable 事件 / 投影 / 状态中继）都走这里，区别只在 activity：
 * 同 id 时更新 `label`/`mode` 并**保留已知的 `activity`**（新来源没带状态时不能把
 * 已知结论抹成「不知道」）；新 id 追加到末尾，顺序就是发现顺序。
 * `unread`（宿主账本上的「用户已读」位）与 `createdAt` 同一条纪律——新来源没带就不覆盖
 * 已知值（状态中继与投影都没有 `createdAt`，并入时不该把事件给的创建时刻抹掉）。
 *
 * 为什么不是整表替换：子代理会话只增不删，而各来源的**完整度不同**——进程外
 * provider 不写 `subagent/catalog`，投影里就没有它们；拿投影整表替换会把状态中继
 * 刚拿到的驻留行丢掉。
 */
export function upsertSubagent(entries: readonly SubagentView[], entry: SubagentView): SubagentView[] {
  const index = entries.findIndex((item) => item.id === entry.id);
  if (index < 0) return [...entries, entry];
  const next = entries.slice();
  const previous = entries[index]!;
  next[index] = {
    ...previous,
    ...entry,
    ...(entry.activity === undefined && previous.activity !== undefined
      ? { activity: previous.activity }
      : {}),
    ...(entry.unread === undefined && previous.unread !== undefined ? { unread: previous.unread } : {}),
    ...(entry.timing === undefined && previous.timing !== undefined ? { timing: previous.timing } : {}),
  };
  return next;
}

/**
 * 两条目录行在**界面上**是否等价（判据是 `upsertSubagent` 合并之后的生效值）。
 *
 * 不能逐字段直接比：新来源没带的 `activity` / `unread` / `createdAt` 会被 `upsertSubagent`
 * 用旧值补齐，直接比会得出「有变化」——于是同一条 `subagent/catalog` 每次重放（重连、
 * 加载更早的历史）都白推一帧、白记一行日志（见 `controller.mergeSubagentEntries`）。
 */
export function sameSubagentRow(previous: SubagentView, next: SubagentView): boolean {
  return (
    previous.label === next.label &&
    previous.mode === next.mode &&
    (next.createdAt ?? previous.createdAt) === previous.createdAt &&
    (next.activity ?? previous.activity) === previous.activity &&
    (next.unread ?? previous.unread) === previous.unread &&
    sameSubagentTiming(next.timing ?? previous.timing, previous.timing)
  );
}

/**
 * 一条子代理的驻留状态变化（`api-session/status` 中继）→ 新的列表。
 *
 * 与 `upsertSubagent` 分开是**有意的**：状态是**就地覆盖**的一条，不碰 label/mode；
 * 找不到这个 id 就原样返回（那说明它不是本会话已注册的子代理，不动手）。
 * 官方同款见 `dsh-api-session-controller` 客户端的 `updateCatalogActivity`。
 *
 * 返回 `changed: false` **不等于这条状态被丢掉了**：调用方（`controller`）在这之前
 * 已经把它记进宿主账本 `subagentRunning`，目录行稍后登记时由那里回填——所以「状态
 * 先到、目录后到」也不会永久丢状态（见 `controller.mergeSubagentEntries`）。
 */
export function withSubagentActivity(
  entries: readonly SubagentView[],
  childSessionId: string,
  running: boolean,
): { entries: SubagentView[]; changed: boolean } {
  const activity = running ? ("running" as const) : ("inactive" as const);
  const index = entries.findIndex((item) => item.id === childSessionId);
  if (index < 0 || entries[index]!.activity === activity) return { entries: [...entries], changed: false };
  const next = entries.slice();
  next[index] = { ...entries[index]!, activity };
  return { entries: next, changed: true };
}

/**
 * 一条子代理的「用户已读」变化（宿主账本 `unreadSessionIds`）→ 新的列表。
 *
 * 与 `withSubagentActivity` 同形：就地覆盖一条、不碰 label/mode，找不到这个 id 就
 * 原样返回（登记时另有回填，见 `controller.decorateSubagent`）。
 *
 * 为什么要单独一条：`unread` 不像 `running` 那样有别的帧顺带带着它——目录的各来源
 * （事件 / 投影 / 状态中继）都没有这一位，不看它的话界面上那句「已完成」永远不会变成
 * 「可继续 / 一次性」，直到下一次目录刷新。
 */
export function withSubagentUnread(
  entries: readonly SubagentView[],
  childSessionId: string,
  unread: boolean,
): { entries: SubagentView[]; changed: boolean } {
  const index = entries.findIndex((item) => item.id === childSessionId);
  if (index < 0 || entries[index]!.unread === unread) return { entries: [...entries], changed: false };
  const next = entries.slice();
  next[index] = { ...entries[index]!, unread };
  return { entries: next, changed: true };
}

/**
 * 一条子代理的计时变化（宿主账本与投影帧）→ 新的列表。
 *
 * 与 `withSubagentActivity` / `withSubagentUnread` 同形：就地覆盖一条、不碰
 * label/mode/activity，找不到这个 id 就原样返回（登记时另有回填，见
 * `controller.decorateSubagent`）。计时不是状态：这条路径不改排序，也不发状态帧。
 */
export function withSubagentTiming(
  entries: readonly SubagentView[],
  childSessionId: string,
  timing: SubagentTimingView | undefined,
): { entries: SubagentView[]; changed: boolean } {
  const index = entries.findIndex((item) => item.id === childSessionId);
  if (index < 0 || sameSubagentTiming(entries[index]!.timing, timing)) {
    return { entries: [...entries], changed: false };
  }
  const next = entries.slice();
  const { timing: _previous, ...rest } = entries[index]!;
  next[index] = timing === undefined ? rest : { ...rest, timing };
  return { entries: next, changed: true };
}

// ---------------------------------------------------------------------------
// 其余投影形状读取；这里只解析，写 scope 与发帧由 projectionIngest 登记表派发。
// 按 docs/dsh-server-api.md「投影」构造离线断言，防止猜形状后静默恒为空。
// 当前消费面以登记表为准，不以历史 API 摘录的键数为准。
// ---------------------------------------------------------------------------

/** 形状里的数字：给了有限数就取它，否则用兜底值（与搬出来之前的 `numberOr` 逐字一致）。 */
function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 形状里的可选数字：不是有限数就是「没有」。**不折成 0**——0 与缺失是两回事。 */
function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * `permissions` 投影 → 当前权限预设。
 *
 * 契约：`{options: PresetOption[]; currentValue: string}`。**只读 `currentValue`**：
 * `options` 至今没有消费点（界面上的权限胶囊读的是 `SessionScope.permission` 一路），
 * 解析一份没人用的目录只会攒出「解析了但既没人用」的死代码——那正是 `turnOutline`
 * 曾经的处境（审计里点名的「最差的状态」）。
 */
export function permissionFromProjection(value: unknown): string | undefined {
  const current = (value as { currentValue?: unknown } | null | undefined)?.currentValue;
  return typeof current === "string" && current ? current : undefined;
}

/**
 * `permissionPresets/catalog`（`PermissionCatalog`）→ 这个部署有没有实验性的
 * **Auto review** 档。
 *
 * 契约（`⟨P⟩\dsh-permission-presets\lib\types\types.d.ts`）：
 * `{options: PresetOption[]; defaultOptions: PresetOption[]; defaultPreset: string}`。
 * 判据取 `options` 里有没有 {@link AUTO_REVIEW_PRESET}：
 *
 * - 官方的 `catalog()` 由 `names` 推出 `options`，而 `names` = 配置表里的预设 +
 *   **在世时的 `auto`**（`PermissionPresetService.names`；`registerAuto()` 由
 *   `dsh-experimental-auto-review` 在自己的 effect 里调）。Auto 集成卸下时
 *   `auto` 从 `options` 消失，官方还会把停在 `auto` 上的会话打回
 *   `danger-full-access`；
 * - **不看 `defaultOptions`**：那是「新会话默认值」的白名单，永远只列配置表
 *   （`auto` 不能被设为部署默认）。
 *
 * 形状认不出（没有 `options`、不是数组、元素不是对象）一律按「没有」处理：
 * 拿不到肯定证据就不把那一档摆上界面。
 */
export function permissionCatalogHasAuto(value: unknown): boolean {
  const options = (value as { options?: unknown } | null | undefined)?.options;
  if (!Array.isArray(options)) return false;
  return options.some((option) => (option as { value?: unknown } | null | undefined)?.value === AUTO_REVIEW_PRESET);
}

/**
 * `agentPreset` 投影 → 日志记录的预设 id。`null` 不代表活 Agent 没有组装预设。
 *
 * 官方注释强调 *"Reconstruction reads the `agentPreset` Session projection, never
 * the header alone."*——创建时的 header 只是**起始**事实，空白会话换过预设之后
 * header 不会变，所以界面标签必须读投影（见 `dsh/agent-presets` 的 session.ts）。
 */
export function agentPresetFromProjection(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/**
 * `agentPresets/list` 的 roster → 界面要的那个目录（纯函数，离线可断言）。
 *
 * 契约（`AgentPresetRoster`，当前形态）：
 * ```
 * { presets: { id, isDefault, name?, description?, broken? }[] }
 * ```
 * 「哪几个是随产品交付的内置预设」不是服务端字段：内置预设**不发布 `name`**，判定在
 * 客户端（见 `webview/presetDisplay.ts` 的 `isBuiltInPresetOption`，与官方
 * `isBuiltInPreset` 同口径）。旧的 `trust` 与 roster 的 `modeSelectionEnabled` 都已按
 * 兼容期限删除（见 `docs/dsh-compat.md`）。
 *
 * **选择可见性**不在协议里：服务端只回目录，客户端自己决定
 * 要不要显示选择入口（官方前端的判据是「代码工作工具」开关，宿主持久化在 `ui-settings`
 * 命名空间）。所以第二个参数就是客户端这一侧的许可，由调用方从设置命名空间读出来传进来
 * ——判据仍然只有这一处实现，界面不自己判第二次。
 *
 * 三条口径：
 * - **坏掉的预设不进目录**（`broken` 非空）：它组装不出会话，列进去只会把
 *   「这个预设不可用」这件事推迟到一次失败的会话上（官方 `presetOptions` 同口径）；
 * - **选择入口是否出现只看客户端偏好**（`ui-settings.enabled`）；
 * - 不允许选择时目录给空表——界面据此什么都不渲染（可选性与目录合成一件事）。
 *
 * 形状认不出（没给目录 / `presets` 不是数组）一律按「没有」处理，不猜，也不拿客户端
 * 偏好去把一份看不出形状的东西说成「可选」。
 */
export function agentPresetsFromList(
  value: unknown,
  /** 客户端这一侧的许可（宿主 `ui-settings.enabled`）。缺省 / 读不到时按「允许」。 */
  hostSelectionEnabled = true,
): NonNullable<ChatState["agentPresets"]> {
  const roster = (value ?? {}) as { presets?: unknown };
  const rows = Array.isArray(roster.presets) ? roster.presets : [];
  const options: NonNullable<ChatState["agentPresets"]>["options"] = [];
  if (!Array.isArray(roster.presets)) return { options, selectable: false };
  const selectable = hostSelectionEnabled;
  if (!selectable) return { options, selectable };
  for (const row of rows) {
    const preset = row as {
      id?: unknown;
      isDefault?: unknown;
      name?: unknown;
      description?: unknown;
      broken?: unknown;
    };
    const id = typeof preset.id === "string" ? preset.id : "";
    // id 是承重字段（选中、切换、展示兜底都用它），没有就整条丢弃
    if (!id) continue;
    if (typeof preset.broken === "string" && preset.broken) continue;
    options.push({
      id,
      ...(typeof preset.name === "string" && preset.name ? { name: preset.name } : {}),
      ...(typeof preset.description === "string" && preset.description
        ? { description: preset.description }
        : {}),
      ...(preset.isDefault === true ? { isDefault: true } : {}),
    });
  }
  return { options, selectable };
}

/** `todos` 投影 → 待办列表。契约：`TodoItem[] | null`（`null` 与 `[]` 同义）。 */
export function todosFromProjection(value: unknown): TodoView[] {
  const items = Array.isArray(value) ? value : [];
  return items.map((todo, index) => {
    const item = todo as { id?: string; content?: string; text?: string; status?: string };
    return {
      id: String(item?.id ?? index),
      // `content` 是当前字段，`text` 是更早服务端的拼写；都给不出就是空串
      content: String(item?.content ?? item?.text ?? ""),
      status:
        item?.status === "completed"
          ? ("completed" as const)
          : item?.status === "in_progress"
            ? ("in_progress" as const)
            : ("pending" as const),
    };
  });
}

/**
 * `contextPressure` 投影 → 三个可选数字。
 *
 * `usedTokens = projectedTokens ?? pressureTokens`（分子**不含 output**，且
 * `projectedTokens` 会跟着压缩下降）——那是消费者（占用条）的口径，这里只负责把三个
 * 水位原样取出来，缺哪个就是哪个缺失。
 */
export function contextPressureFromProjection(value: unknown): {
  pressureTokens?: number;
  projectedTokens?: number;
  contextWindow?: number;
} {
  const pressure = (value ?? {}) as Record<string, unknown>;
  return {
    pressureTokens: optionalNumber(pressure.pressureTokens),
    projectedTokens: optionalNumber(pressure.projectedTokens),
    contextWindow: optionalNumber(pressure.contextWindow),
  };
}

/**
 * `tokenUsage` 投影 → 全日志累计的四桶。
 *
 * 四桶**互不重叠**（`reasoning` 已含在 `outputTokens` 里）；缺字段补 0，所以这个键
 * 永远给得出一个完整对象（不会「解析失败」）。
 */
export function tokenUsageFromProjection(value: unknown): NonNullable<ChatState["tokenUsage"]> {
  const usage = (value ?? {}) as {
    uncachedInputTokens?: unknown;
    outputTokens?: unknown;
    cacheReadTokens?: unknown;
    cacheWriteTokens?: unknown;
  };
  return {
    uncachedInputTokens: numberOr(usage.uncachedInputTokens, 0),
    outputTokens: numberOr(usage.outputTokens, 0),
    cacheReadTokens: numberOr(usage.cacheReadTokens, 0),
    cacheWriteTokens: numberOr(usage.cacheWriteTokens, 0),
  };
}

/**
 * `turnOutline` 投影 → 轮次大纲。
 *
 * 形状**逐字按契约**（`dsh-session-turn-outline` 的 `TurnOutlineEntry`）：
 * `{turn, seq, prompt, response}`。容忍度与官方 `outlineEntry` 同口径：`turn`/`seq`
 * 是**承重字段**（没有它们横条既画不出记号也跳不了），坏了就整条丢弃；两段预览只是
 * 装饰，类型不对退化成空串。
 */
export function turnOutlineFromProjection(value: unknown): NonNullable<ChatState["turnOutline"]> {
  const rounds = Array.isArray(value) ? value : [];
  return rounds.flatMap((round) => {
    const item = round as { turn?: unknown; seq?: unknown; prompt?: unknown; response?: unknown };
    const turn = numberOr(item.turn, -1);
    const seq = numberOr(item.seq, -1);
    if (!Number.isSafeInteger(turn) || turn < 0) return [];
    if (!Number.isSafeInteger(seq) || seq < 0) return [];
    return [
      {
        turn,
        seq,
        prompt: typeof item.prompt === "string" ? item.prompt : "",
        response: typeof item.response === "string" ? item.response : "",
      },
    ];
  });
}

/**
 * `imageLimits` 投影 → 图片准入上限。
 *
 * 六个字段里 `mediaTypes` 仍未消费（服务端只接受 png/jpeg/webp/gif，本扩展的
 * `IMAGE_MEDIA_TYPES` 与它同表，没有第二个消费点）；其余五项全部解析：
 * `maxImageBytes` 是**内联**上限（超了不内联，改为正文里的 `@` 引用），`maxImagePixels` /
 * `maxImageDimension` / `maxImagesPerMessage` / `maxMessageImageBytes` 是**准入**
 * 上限（超了当场拒收，见 `attachments.ts` 的 `planIntake`）。
 */
export function imageLimitsFromProjection(value: unknown): NonNullable<ChatState["imageLimits"]> {
  const limits = (value ?? {}) as {
    maxImagesPerMessage?: unknown;
    maxImageBytes?: unknown;
    maxMessageImageBytes?: unknown;
    maxImagePixels?: unknown;
    maxImageDimension?: unknown;
  };
  return {
    maxImagesPerMessage: numberOr(limits.maxImagesPerMessage, 0) || undefined,
    maxImageBytes: numberOr(limits.maxImageBytes, 0) || undefined,
    maxMessageImageBytes: numberOr(limits.maxMessageImageBytes, 0) || undefined,
    maxImagePixels: numberOr(limits.maxImagePixels, 0) || undefined,
    maxImageDimension: numberOr(limits.maxImageDimension, 0) || undefined,
  };
}

/** `title` 投影 → 会话标题。契约：`string | null`；空串与 `null` 同义（没有标题）。 */
export function titleFromProjection(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/**
 * `contextBreakdown` 投影 → 上下文构成。
 *
 * `{systemTokens, toolsTokens, messageTokens}`：启发式估算，是**构成占比**，不与占用
 * 分子相加。三个字段**全有或全无**——缺一个就不给（半份构成画出来的占比是错的）。
 */
export function contextBreakdownFromProjection(value: unknown): NonNullable<ChatState["contextBreakdown"]> | undefined {
  const bd = value as { systemTokens?: unknown; toolsTokens?: unknown; messageTokens?: unknown } | null;
  if (
    bd &&
    typeof bd.systemTokens === "number" &&
    typeof bd.toolsTokens === "number" &&
    typeof bd.messageTokens === "number"
  ) {
    return {
      systemTokens: bd.systemTokens,
      toolsTokens: bd.toolsTokens,
      messageTokens: bd.messageTokens,
    };
  }
  return undefined;
}

/**
 * `sessionStats` 投影 → 全日志墙钟统计。
 *
 * 八个字段里 `llmMs` / `toolMs` 是承重的（缺了这份统计没有意义），其余缺失补 0。
 */
export function sessionStatsFromProjection(value: unknown): NonNullable<ChatState["sessionStats"]> | undefined {
  const st = value as {
    turns?: number;
    steps?: number;
    llmMs?: number;
    toolMs?: number;
    ttftMs?: number;
    ttftSteps?: number;
    decodeMs?: number;
    decodeTokens?: number;
  } | null;
  if (st && typeof st.llmMs === "number" && typeof st.toolMs === "number") {
    return {
      turns: st.turns ?? 0,
      steps: st.steps ?? 0,
      llmMs: st.llmMs,
      toolMs: st.toolMs,
      ttftMs: st.ttftMs ?? 0,
      ttftSteps: st.ttftSteps ?? 0,
      decodeMs: st.decodeMs ?? 0,
      decodeTokens: st.decodeTokens ?? 0,
    };
  }
  return undefined;
}

/**
 * `modelSelection` 投影里**选中的那一份**（`next ?? lastUsed`）的原始标识。
 *
 * 只是 wire 上的三个字段，还没有查目录——展示名、上下文窗口、是否收图由控制器补
 * （见 `controller.applyModelSelectionProjection`）。
 */
export interface ModelSelectionDecoded {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/**
 * `modelSelection` 投影 → **原始选择**（还没查目录）。
 *
 * 契约：`{lastUsed: ModelSelection|null; next: ModelSelection|null}`，生效值是
 * `next ?? lastUsed`（`next` 是「下一轮生效」的待提交值）。
 *
 * 「provider 有、model 缺」这种半截选择按**没有选择**处理——与下游
 * `applyModelSelectionProjection` 的判据一致（那边缺任一就走「退回部署默认」）。
 */
export function modelSelectionFromProjection(value: unknown): ModelSelectionDecoded | undefined {
  const selection = value as
    | {
        lastUsed?: { provider?: string; model?: string; reasoningEffort?: string } | null;
        next?: { provider?: string; model?: string; reasoningEffort?: string } | null;
      }
    | null
    | undefined;
  const used = selection?.next ?? selection?.lastUsed;
  if (!used?.provider || !used.model) return undefined;
  return {
    provider: used.provider,
    model: used.model,
    reasoningEffort: used.reasoningEffort || undefined,
  };
}
