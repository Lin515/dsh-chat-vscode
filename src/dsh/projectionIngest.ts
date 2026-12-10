/**
 * 投影摄入：**一个投影键一条登记** —— 形状读取（纯）+ 效果（控制器给的实现），
 * 以及三个调用点的入口（跟随开帧 / `session/control` 的 baseline / `projection` 增量帧）。
 *
 * ## 为什么是一张表而不是「读取表 + 控制器里的 switch」
 *
 * 这个仓库为「同一件事登记两处」付过两次代价：`@key` 的 `MARKERS` 清单（漏一处用户就看到
 * 裸 key）与 `serverExited` / `switchingServer` 那两条死文案。投影键若也拆成「读取表一处、
 * 效果 switch 一处」，就是第三次——而加一个键本来只需要**一条**。
 *
 * 于是：`ProjectionHandlers` 用映射类型把 16 个键写成必填，控制器实现它（少一个键
 * **编译不过**），`READERS` 同表提供解析。两条信息在同一个文件里对齐，加键时改一处。
 *
 * ## 分工
 *
 * - `ProjectionStore`（`dsh/projectionStore.ts`）：这个值**算不算数**（水位、清空），不认识键。
 * - `READERS`（本文件 + `dsh/projections.ts`）：线格式 → 视图值，纯函数，不认识控制器。
 * - `ProjectionHandlers`（控制器实现）：写 `SessionScope` 字段 + 发帧。它要发帧、要提交索引、
 *   要模型目录、要异步读设置——这些能力一个都不进 interface，全在控制器自己的闭包里。
 *
 * ## 清空（「能力缺失」）怎么落到界面
 *
 * `seed` / `truncate` 会清掉键，被清掉的键**同样派发一次**：`store.get` 是 `undefined`，
 * 读取器给出各自的「没有」（`todos` → `[]`、`goal` → `undefined`），且 `present` 为
 * `false`。所以每个效果都要自己回答「这个键没有值时该显示什么」——契约那句
 * 「a key the store has never seen reads `undefined` (capability absent)」的落地方式。
 * 注意有些键的口径是**刻意保留**（`contextPressure` 拿不到就保留旧值，占用条常驻），
 * 那类判断写在效果里，不在 store 里。
 */
import type { ChatState, GoalView, TodoView } from "../shared/chat";
import type { SessionFollowFrame } from "./protocol";
import type { SessionScope } from "./scope";
import type { ProjectionBlockWire } from "./projectionStore";
import {
  agentPresetFromProjection,
  contextBreakdownFromProjection,
  contextPressureFromProjection,
  goalFromProjection,
  imageLimitsFromProjection,
  modelSelectionFromProjection,
  permissionFromProjection,
  planModeFromProjection,
  sessionStatsFromProjection,
  subagentCatalogFromProjection,
  titleFromProjection,
  todosFromProjection,
  tokenUsageFromProjection,
  turnOutlineFromProjection,
  workingDirectoryFromProjection,
  type ModelSelectionDecoded,
  type SubagentCatalogEntryView,
} from "./projections";

/**
 * 每个投影键解析出来的**视图值**（`READERS` 的函数签名就是它逐键对应的那一列）。
 *
 * 两个键的解码**故意留在效果那一半**，因此这里是透传/半成品：
 * - `inbox` → 原样透传：折算成队列项要查「这项是谁提交的」（`submissions` 索引），
 *   那是控制器知识，见 `controller.ingestInboxProjection`；
 * - `subagentCatalog` → 只有投影自己的字段（目录条），与已注册条目**并入**（保留 `activity`）
 *   是效果那一半的事，见 `controller.mergeSubagentEntries` 与 `projections.upsertSubagent`。
 */
export interface ProjectionViewMap {
  /** `inbox` 投影的原始值（两条队列通道之一，折算见 `dsh/queueView.ts`）。 */
  inbox: unknown;
  /** `modelSelection`：`next ?? lastUsed` 取出的原始选择（不含目录查找）。 */
  modelSelection: ModelSelectionDecoded | undefined;
  /** `permissions`：当前权限预设（`options` 没有消费点，不解析）。 */
  permissions: string | undefined;
  /** `plan`：生效状态 = `pending ? !active : active`。 */
  plan: boolean;
  /** `todos`：待办列表（`null` / 坏值 → 空表）。 */
  todos: TodoView[];
  /** `contextPressure`：三个可选水位。 */
  contextPressure: ReturnType<typeof contextPressureFromProjection>;
  /** `tokenUsage`：四桶累计（永远给得出完整对象）。 */
  tokenUsage: NonNullable<ChatState["tokenUsage"]>;
  /** `turnOutline`：轮次大纲（承重字段坏的整条丢弃）。 */
  turnOutline: NonNullable<ChatState["turnOutline"]>;
  /** `imageLimits`：图片准入上限。 */
  imageLimits: NonNullable<ChatState["imageLimits"]>;
  /** `title`：会话标题（没有就是 `undefined`）。 */
  title: string | undefined;
  /** `contextBreakdown`：上下文构成（三字段全有或全无）。 */
  contextBreakdown: NonNullable<ChatState["contextBreakdown"]> | undefined;
  /** `sessionStats`：全日志墙钟统计（`llmMs`/`toolMs` 是承重字段）。 */
  sessionStats: NonNullable<ChatState["sessionStats"]> | undefined;
  /** `subagentCatalog`：投影目录条（与已注册条目的并入见 `controller.mergeSubagentEntries`）。 */
  subagentCatalog: SubagentCatalogEntryView[];
  /** `goal`：目标条数据（嵌套形状，轮次计数在外层）。 */
  goal: GoalView | undefined;
  /** `agentPreset`：本会话运行的预设 id（空会话可以换，换过之后 header 不再代表它）。 */
  agentPreset: string | undefined;
  /** 当前执行目录；缺失 / null 清空，绝不写回 header.cwd。 */
  workingDirectory: string | undefined;
}

/** 本扩展**消费**的投影键。契约里其余的键（`schedule` / `subagent` …）不在这里。 */
export type ProjectionKey = keyof ProjectionViewMap;

/**
 * 这个投影值**从哪条路进来**的。
 *
 * 效果那一半需要它来区分「真实变化」与「快照 / baseline 重铺」：执行目录就是活例
 * ——follow 开帧、控制流 baseline 与重连都会重发同一批值，把它们当变化会让用户
 * 每次重开 / 重连都收到一条与本机无关的提醒（见 `controller.applyWorkingDirectoryProjection`）。
 * 清空（`present === false`）同样可能是 baseline 缺键造成的，所以判据不能只看值。
 */
export type ProjectionSource = "snapshot" | "baseline" | "live";

/**
 * 每个键的**效果**：写 `SessionScope` 的字段、发帧。
 *
 * 映射类型 ⇒ 少一个键编译不过；这就是「加一个投影键 = 改一处」的强制手段。
 *
 * 三个参数要分清楚：
 * - `value` 是该键解析后的视图值；
 * - `present` 是**这个键此刻在不在 store 里**（`false` = 能力缺失／被 baseline 清掉了）；
 * - `source` 是这次派发的来路（见 `ProjectionSource`）。
 *
 * `present` 必须单独给：读取器对「没有值」的容忍度各不相同——`todos` 给空表、
 * `tokenUsage` 给四个 0（它本来永远给得出完整对象），后者照原样发出去就成了
 * 「用量显示为 0」而不是「用量未知」。哪个键「没有值」时该清空、该保留、该回落默认，
 * 只有效果那一半答得出来。
 */
export type ProjectionHandlers = {
  [K in ProjectionKey]: (
    scope: SessionScope,
    value: ProjectionViewMap[K],
    present: boolean,
    source: ProjectionSource,
  ) => void;
};

/**
 * 键 → 形状读取器。**纯函数**：只吃线格式的原始值，不碰控制器、不碰 scope。
 * 有依赖的那两处（`inbox` 的提交索引、`subagentCatalog` 与 RPC 行的合并）在效果那一半。
 */
const READERS: { [K in ProjectionKey]: (value: unknown) => ProjectionViewMap[K] } = {
  inbox: (value) => value,
  modelSelection: modelSelectionFromProjection,
  permissions: permissionFromProjection,
  plan: planModeFromProjection,
  todos: todosFromProjection,
  contextPressure: contextPressureFromProjection,
  tokenUsage: tokenUsageFromProjection,
  turnOutline: turnOutlineFromProjection,
  imageLimits: imageLimitsFromProjection,
  title: titleFromProjection,
  contextBreakdown: contextBreakdownFromProjection,
  sessionStats: sessionStatsFromProjection,
  subagentCatalog: subagentCatalogFromProjection,
  goal: goalFromProjection,
  agentPreset: agentPresetFromProjection,
  workingDirectory: workingDirectoryFromProjection,
};

/**
 * 本扩展消费的全部投影键（运行时形态）。
 *
 * 断言用它跟**契约那份清单**对拍（`scripts/projectionIngest.test.ts`）：契约里新增一个
 * 客户端可见的键时，这张表要么补上、要么在测试里显式登记「有意不消费」——不允许静默漏掉。
 */
export const PROJECTION_KEYS = Object.keys(READERS) as ProjectionKey[];

/** 这个键本扩展认不认（不认的键仍然会进 store，只是没有效果）。 */
export function isProjectionKey(key: string): key is ProjectionKey {
  return Object.hasOwn(READERS, key);
}

/** 一个键的原始值 → 视图值。未知键返回 `undefined`。 */
export function readProjection(key: string, value: unknown): unknown {
  return isProjectionKey(key) ? READERS[key](value) : undefined;
}

/**
 * 派发一个键的效果：**从 store 读最终值**再解析。
 *
 * 「读 store 而不是读传进来的参数」是有意的：baseline 那条路上（先 truncate 再 seed）
 * 同一个键可能先被清掉再被重新播种，读最终状态能保证**只派发一次、且派发的是终值**。
 */
function dispatch(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  key: ProjectionKey,
  source: ProjectionSource,
): void {
  const value = READERS[key](scope.projections.get(key)) as never;
  handlers[key](scope, value, scope.projections.has(key), source);
}

/**
 * 一个投影值进来（`projection` 增量帧，或跟随开帧里的某一个键）。
 *
 * 未知键**照样入 store**（store 不认识键，只认水位），但不派发效果——「插件没加载 =
 * 能力缺失，不是错误」，这条口径与改造前一致。
 *
 * @param seq 线格式带的水位；拿不到就传 `undefined`（见 `ProjectionStore.apply`）
 * @returns 这个值是否被接受（陈旧/重放的帧返回 `false`）
 */
export function ingestProjection(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  key: string,
  value: unknown,
  seq?: number,
): boolean {
  // 形状坏的目录值**不入库**：让它占住 key 的水位，会让后面一份更低水位但可用的
  // 快照永远被拒，补抓也就永远修不好。坏值按「这一帧没有回答目录」处理。
  if (key === "subagentCatalog" && !isUsableSubagentCatalog(value)) return false;
  if (!scope.projections.apply(key, value, seq)) return false;
  // 实时帧的 `subagentCatalog` 是整份目录值（不是增量补丁）：形状可用就说明目录已权威，
  // 后续面板打开不必再补抓。坏形状不置位——不能让一份损坏的帧压掉必要的补抓。
  if (key === "subagentCatalog" && isUsableSubagentCatalog(value)) scope.subagentCatalogReady = true;
  if (isProjectionKey(key)) dispatch(handlers, scope, key, "live");
  return true;
}

/** 同一水位的一批变更先全部入库，再派发效果；新数组存在时不再读取旧单键载荷。 */
export function ingestProjectionFrame(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  frame: { changes?: unknown; key?: unknown; value?: unknown; seq?: number },
): void {
  if (frame.changes !== undefined) {
    if (!Array.isArray(frame.changes)) return;
    const touched = new Set<ProjectionKey>();
    for (const change of frame.changes) {
      if (!change || typeof change !== "object" || typeof change.key !== "string" || !("val" in change)) continue;
      // 坏的目录值不入库（见 `ingestProjection` 的同一条理由）
      if (change.key === "subagentCatalog" && !isUsableSubagentCatalog(change.val)) continue;
      if (!scope.projections.apply(change.key, change.val, frame.seq)) continue;
      if (change.key === "subagentCatalog" && isUsableSubagentCatalog(change.val)) {
        scope.subagentCatalogReady = true;
      }
      if (isProjectionKey(change.key)) touched.add(change.key);
    }
    for (const key of touched) dispatch(handlers, scope, key, "live");
  } else if (typeof frame.key === "string") {
    ingestProjection(handlers, scope, frame.key, frame.value, frame.seq);
  }
}

/** baseline 块里的 `values`（形状不对就是空的）。 */
function blockValues(block: ProjectionBlockWire | undefined): Record<string, unknown> {
  return block?.values && typeof block.values === "object"
    ? (block.values as Record<string, unknown>)
    : {};
}

/** 块里的截止水位；不是有限数就是「没有」（此时一律不做新旧比较、也不清空）。 */
function blockCut(block: ProjectionBlockWire | undefined): number | undefined {
  return typeof block?.asOfSeq === "number" && Number.isFinite(block.asOfSeq) ? block.asOfSeq : undefined;
}

/**
 * `subagentCatalog` 的线值是否**形状可用**：数组，且每一项至少带一个非空字符串 id。
 *
 * 这是「能不能拿它回答目录」的最低门槛。`subagentCatalogFromProjection` 对坏数组是
 * 宽容的（读不出 id 就当空串），但那种宽容只适合渲染兜底，不能用来宣称「目录已权威」。
 *
 * 控制器在判断 HTTP 快照能不能算「有序完整值」时用的是同一个门槛。
 */
export function isUsableSubagentCatalog(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const id = (entry as { id?: unknown }).id;
      return typeof id === "string" && id.length > 0;
    })
  );
}

/**
 * 一张**当前会话的完整投影快照**是否足以回答子代理目录（从而抑制补抓）。
 *
 * 判据比「收到过一块 values」严格：
 * - `values` 必须是对象（数组 / null 是坏形状，不能当完整基线）；
 * - 块必须带**截止水位**（`asOfSeq` 是有限数）——没有它就是局部提示；
 * - 跟随开帧还要求水位与开窗 `cursor` 相等（契约：开帧投影块截至开窗截点）。不相等
 *   说明它不是那次开窗的完整折叠，不能据此断定「目录就是这个」；
 * - `subagentCatalog` 要么**缺键**（能力缺失，本身就是权威结论），要么是形状可用的
 *   数组。存在但形状损坏的键不抑制补抓。
 */
function completeSnapshotAnswersCatalog(
  block: ProjectionBlockWire | undefined,
  cursor?: number,
): boolean {
  const values = block?.values;
  const cut = blockCut(block);
  if (!values || typeof values !== "object" || Array.isArray(values) || cut === undefined) return false;
  if (cursor !== undefined && cut !== cursor) return false;
  if (!Object.hasOwn(values, "subagentCatalog")) return true;
  return isUsableSubagentCatalog((values as Record<string, unknown>).subagentCatalog);
}

/**
 * 去掉块里**形状不可用**的 `subagentCatalog`，其余键原样保留。
 *
 * 坏值既不能入库（会占住水位、挡住后面可用的低水位快照），也不能被当成「能力缺失」
 * 去清掉已有的权威行。没有坏值时返回原块（调用方可以按引用判断有没有剔除）。
 */
function blockWithoutBrokenCatalog(block: ProjectionBlockWire | undefined): ProjectionBlockWire | undefined {
  const values = block?.values;
  if (!values || typeof values !== "object" || Array.isArray(values)) return block;
  if (!Object.hasOwn(values, "subagentCatalog")) return block;
  if (isUsableSubagentCatalog((values as Record<string, unknown>).subagentCatalog)) return block;
  const next = { ...(values as Record<string, unknown>) };
  delete next.subagentCatalog;
  return { ...block, values: next };
}

/**
 * **跟随开帧**的 `projections` 块：逐个键 `apply`（水位 = 块的 `asOfSeq`）。
 *
 * 与下面 baseline 那条路的差别是**有意照抄官方**的：跟随开帧的官方做法就是逐键
 * `store.apply(key, values[key], block.asOfSeq)`（`manager.js` 的 snapshot 分支），
 * **不清空**块里没带的键。
 *
 * 跟随开帧的 `projections` 是该会话的**完整**折叠（`history/controller.ts` 的
 * `projections(observation)`），所以块到达即确立子代理目录的权威性——包括「键缺失 /
 * 空数组」这两个结论。`cursor` 传开帧的日志截点，用来核对块确实是那次开窗的完整值。
 *
 * @returns 被改动的键
 */
export function ingestFollowSnapshot(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  block: ProjectionBlockWire | undefined,
  cursor?: number,
): ProjectionKey[] {
  if (completeSnapshotAnswersCatalog(block, cursor)) scope.subagentCatalogReady = true;
  const snapshot = blockWithoutBrokenCatalog(block);
  const cut = blockCut(snapshot);
  const touched: ProjectionKey[] = [];
  for (const [key, value] of Object.entries(blockValues(snapshot))) {
    if (scope.projections.apply(key, value, cut) && isProjectionKey(key)) touched.push(key);
  }
  for (const key of touched) dispatch(handlers, scope, key, "snapshot");
  return touched;
}

/**
 * **`session/control` 的替换型 baseline**：`truncate` + `seed`，块里没带的键清掉。
 *
 * 官方的顺序是 `truncate(asOfSeq)` → `seed({asOfSeq, values})`：
 * - `truncate` 先丢掉比这个 cut **新**的行——它们描述的是 Host 在持久化之前丢掉的进程
 *   状态，留着会永远压过重算出来的低水位值（换服务器时尤其重要）；
 * - `seed` 再按同一个 cut 落地块里的值、清掉块里没带且不新的行。
 *
 * 拿不到 `asOfSeq` 时**退化成逐键 apply、不清空**（没有「截至哪一刻」这个前提，
 * 清空就是凭猜动手）——真实 baseline 到底带不带它，见 `scripts/projectionSeqProbe.ts`。
 *
 * @returns 被改动或被清掉的键
 */
export function ingestControlBaseline(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  block: ProjectionBlockWire | undefined,
): ProjectionKey[] {
  const cut = blockCut(block);
  if (cut === undefined) return ingestFollowSnapshot(handlers, scope, block);
  // 控制流 baseline 按会话分键、每块是该会话的完整投影集合：与跟随开帧同一条权威判据。
  if (completeSnapshotAnswersCatalog(block)) scope.subagentCatalogReady = true;
  const sanitized = blockWithoutBrokenCatalog(block);
  // 坏目录值不参加替换：它既不许入库占水位，也不许让 seed 把已有的可用行当成
  // 「切点上缺失」清掉。先记下旧行，seed 之后原样放回（水位一起回填）。
  const previousCatalog =
    sanitized === block
      ? undefined
      : { value: scope.projections.get("subagentCatalog"), seq: scope.projections.seqOf("subagentCatalog") };
  const touched = new Set<string>([
    ...scope.projections.truncate(cut),
    ...scope.projections.seed(sanitized),
  ]);
  if (previousCatalog && previousCatalog.value !== undefined && isUsableSubagentCatalog(previousCatalog.value)) {
    scope.projections.apply("subagentCatalog", previousCatalog.value, previousCatalog.seq);
  }
  const keys = [...touched].filter(isProjectionKey);
  for (const key of keys) dispatch(handlers, scope, key, "baseline");
  return keys;
}

/**
 * 一个**替换型单键快照**（`session/projections` 的有序结果）：与实时帧共用同一套水位
 * 判断，`seq` 更低或相等的旧结果被丢弃，不会覆盖 live。
 *
 * 与跟随开帧的整块不同，这里只提交一个键，所以 `source` 记为 `snapshot`（效果那一半
 * 目前不区分来源，但语义要留对）。形状不可用的 `subagentCatalog` 不置权威位。
 *
 * @returns 这个值是否被接受（陈旧结果返回 `false`）
 */
export function ingestProjectionSnapshot(
  handlers: ProjectionHandlers,
  scope: SessionScope,
  key: string,
  value: unknown,
  seq: number,
): boolean {
  if (key === "subagentCatalog" && !isUsableSubagentCatalog(value)) return false;
  if (!scope.projections.apply(key, value, seq)) return false;
  if (key === "subagentCatalog" && isUsableSubagentCatalog(value)) scope.subagentCatalogReady = true;
  if (isProjectionKey(key)) dispatch(handlers, scope, key, "snapshot");
  return true;
}

/**
 * 跟随开帧的处理顺序：**先让适配器回放历史记录，再铺开投影值**。
 *
 * 顺序反了会让历史里最后一个事件把折叠值覆盖回旧状态——`plan` 是活例：轮次进行中发出的
 * `/plan` 只留下 `pending`，日志里没有对应的 `plan/mode`，回放末尾那条旧的 `plan/mode`
 * 会把界面上的计划模式关掉，每次重开会话都复现。
 *
 * 抽成函数只为**可断言**：以前这条顺序只能靠正则去 `controller.ts` 里比两个 `indexOf` 的
 * 大小（`scripts/projections.test.ts`），而那是「测试面是文件字符」的典型——换行、提取、
 * 改名都会打碎它，失败信息还指向错误的方向。
 */
export function replayFollowSnapshot(
  frame: SessionFollowFrame | undefined,
  adapter: { applyFrame(frame: SessionFollowFrame): void },
  applyProjections: (block: ProjectionBlockWire | undefined) => void,
): void {
  adapter.applyFrame(frame as SessionFollowFrame);
  if (frame?.type === "snapshot") applyProjections(frame.projections);
}
