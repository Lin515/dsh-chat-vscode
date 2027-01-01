import type {
  ChatState,
  JobItemView,
  ModelChoiceView,
  ModelSelectionView,
  QueuedMessageView,
  ScheduleItemView,
  SubagentView,
  TodoView,
} from "../shared/chat";
import type { SessionAdapter } from "./adapter";
import { ProjectionStore } from "./projectionStore";
import type { QueueOrigin } from "./queueView";

/**
 * 目录的寿命长于单个窗口或域：父域和每个直接子域引用同一对象，最后一个读者离开即释放。
 * 只有父域在时才有完整投影表；父域回收时仅带走目录这一行，重开父域仍沿用它的水位。
 */
export class SubagentCatalog {
  entries: SubagentView[] = [];
  /** 当前连接收到完整目录（含空数组或缺键）；零星事件和无水位缓存不算。 */
  ready = false;
  /** 完整快照缺键同样有截止点，但不能伪造一个已安装的投影键。 */
  absentAt: number | undefined;
  pending: Promise<void> | undefined;
  projections = new ProjectionStore();

  constructor(readonly sessionId: string) {}

  detach(): void {
    const previous = this.projections;
    this.projections = new ProjectionStore();
    const key = "subagentCatalog";
    if (previous.has(key)) this.projections.apply(key, previous.get(key), previous.seqOf(key));
  }

  /**
   * 换连接后，行仍供显示，但旧值、水位与在途请求均不能参与新连接的决策。
   *
   * `subagentTiming` 要**连值带水位**一起作废，不能只作废计时账本：新连接的 baseline
   * 与跟随开帧常常重放**同一个**截止水位，而 `ProjectionStore` 的口径是
   * 「lower-or-equal seq loses」——留着这一行，那份重放就被判成陈旧帧、投影效果不派发，
   * 计时账本就再也没人回填，随后一份更低 `asOfSeq` 的 `session/list` 还会把显示盖回更早的值。
   * 作废之后重放能真正落地并派发，新连接由此重新确立计时；它只影响本键，目录行照旧保留供显示。
   */
  invalidate(): void {
    this.ready = false;
    this.absentAt = undefined;
    this.projections.forget("subagentCatalog");
    this.projections.forget("subagentTiming");
    this.pending = undefined;
  }
}

/**
 * 一个被窗口打开的**会话域**。
 *
 * 控制器曾是单会话总控（`currentSessionId` + 一个 `adapter` + 一条 follow 流 +
 * 一套投影/队列/运行状态）。支持多窗口后，每个窗口要能开**不同的会话**，
 * 所有「当前会话」绑定的状态都搬到这里——每个会话一个域，互不干扰。
 * 控制器只保留跨会话共享的全局态（连接、会话列表、模型目录、设置……）。
 *
 * 域内产生的帧（适配器回放、队列、投影……）只发给**绑定到该会话的窗口**，
 * 不再广播给所有窗口（见控制器的 `deliver`）；全局帧（连接、会话列表……）
 * 走 `emitAll`。
 *
 * 域的生命周期：窗口首次绑定该会话时惰性创建（建 follow 流）；最后一个
 * 绑定的窗口解绑时回收（会话本身在服务端继续存活，重新打开时重新跟随、
 * 重新推快照，一切状态从服务端重算）。
 */
export class SessionScope {
  /**
   * 会话是**子代理**时的地址（普通会话没有它）。
   *
   * `session/follow` / 历史分页（`session/events`）要用子代理地址打开（地址是宿主鉴权的一部分，
   * `mode` 必须是子代理的真实模式）；发消息与停止分别走 `subagents/prompt` 与
   * `subagents/interruptByParent`。官方把同样的信息建模在客户端 Session 的
   * `address` 上（`dsh-api-session-controller`）。
   */
  subagentAddress: { parentSessionId: string; mode: "one-shot" | "continuable" } | undefined;

  readonly sessionId: string;
  /** 创建或认领空壳时的目录证据；会话名册尚未返回该 ID 时才用。 */
  creationCwd: string | undefined;

  /** 本会话的视图模型（消息流与粘性显示值）。socket 重连时整个重建。 */
  adapter: SessionAdapter | undefined;
  /** `session/follow` 流句柄（每会话一条，remote.mux 上多路复用）。 */
  followHandle: { cancel(): void } | undefined;
  /**
   * `job/list` 流句柄（每会话一条，0.1.7-alpha.1 起的后台任务名册通道）。
   *
   * 与 `session/control` 的 `jobs` 帧是**两条同源通道**：新服务端走这条流，
   * 旧服务端只有控制流那条（见 `controller.onControlFrame`）。两条都读、都写同一个
   * `jobs` 字段，所以哪条先到都对。
   */
  jobsHandle: { cancel(): void } | undefined;

  /** 本会话是否正在生成（由适配器的 running patch 帧同步）。 */
  running = false;
  /** 本轮的起点（`turn/start` 的事件时刻，官方 `startTime`）；与 `running` 同源更新，空闲即清。 */
  runStartedAt: number | undefined = undefined;
  /**
   * 本会话是否有一页更早的历史正在取（`loadMore` 的并发闸门）。
   *
   * 界面那边靠宿主发的 `historyLoading` 帧去重，但帧要一个来回才到——用户滚到顶时
   * 一秒能来几十个滚动事件，闸门放在宿主侧才真正「一次只飞一页」（否则同一页会被
   * 并发请求多次，白白重折一遍历史）。
   */
  historyLoading = false;
  /**
   * 本会话是否有一条**轨迹 schema 回补**链正在跑（`sendTrajectory` 的并发闸门）。
   *
   * 与 `historyLoading` 同一个道理，但它**不发帧**：轨迹面板在运行中每 3 秒发一次
   * `listTrajectory`，没有这道闸门就会并发好几条回补链（各自从头判一次锚点、各自取页，
   * 同一个 `beforeSeq` 被请求多次）。回补是机会性的，界面不需要知道它在跑。
   */
  trajectoryBackfilling = false;
  /** 排队中的消息（`inbox` 投影；旧服务端是 session/control 的队列帧）。 */
  queueItems: QueuedMessageView[] = [];
  /** 队列项 id → 它的原始输入（每次队列帧到达时按 rpcId 重建）。 */
  readonly queueOrigin = new Map<string, QueueOrigin>();

  /**
   * 本会话的**投影值存储**（`key → {value, seq}`，契约见 `dsh/projectionStore.ts`）。
   *
   * 它是这个域里所有投影键的权威表：谁的值算数、块里没带的键要不要清，都由它按
   * 「higher seq wins」判。下面的 `todos` / `goal` / `planMode`… 是它**解析后的视图缓存**
   * （唯一写入者是 `dsh/projectionIngest.ts` 派发的效果），读点保持不变。
   */
  readonly projections: ProjectionStore;

  /** 会话内投影：待办 / 子代理目录 / 后台任务 / 目标条 / 计划模式 / 权限。 */
  todos: TodoView[] = [];
  readonly catalog: SubagentCatalog;
  /** 子代理页读取的父目录（兄弟行，含自己）。父窗口关闭不改变引用。 */
  parentCatalog: SubagentCatalog | undefined;
  get subagentEntries(): SubagentView[] {
    return this.catalog.entries;
  }
  get subagentSiblings(): SubagentView[] {
    return this.parentCatalog?.entries ?? [];
  }
  jobs: JobItemView[] = [];
  /**
   * 自动化任务的**全局目录**（`schedule/catalog` 的整份视图模型）。
   *
   * 与 `jobs` 并列而不是合并：两者的生命周期与操作完全不同（任务行有停止按钮与
   * 实时输出，自动化任务有运行时间编辑、执行记录与删除），合成一条列表就得在每一处
   * 再按种类分叉。面板把它们放在同一个抽屉里的两个分区（见 `Schedules.tsx`）。
   *
   * 这里存**全部**任务而不是本会话过滤后的子集：「本会话」是界面上的派生视图
   * （`scheduleForSession`），全局视图与全局操作直接用整份目录——否则就要维护两份
   * 互相打脸的「权威」。
   */
  schedules: ScheduleItemView[] = [];
  /**
   * 服务端代际（新代有创建 / 立即执行 / 暂停恢复 / 目标编辑；旧代只有查看、改时间与删除）。
   *
   * 判据见 `dsh/scheduleView.ts` 的 `scheduleCapabilityOf`：目录非空按形状判，空目录
   * 用零形参只读的 `schedule/deliveryLimits` 探一次；只有明确的 `endpointAbsent` 才是
   * 旧代，传输失败只能是 `unknown`。
   */
  schedulesCapability: "modern" | "legacy" | "unknown" | undefined;
  /** 每次新建会话的最小投递间隔（秒）；只在目标是 `new` 时展示。 */
  newSessionIntervalSeconds: number | undefined;
  /**
   * 自动化任务目录的**读取代号**（每次 `loadSchedules` 自增）。
   *
   * 同一域可能同时有两次读取在飞（面板打开时的正式读 + `schedule/changed` 的后台
   * 刷新，或一次变更之后的重读）：先发的旧读晚回来，**不许**覆盖后发那次已经落地的
   * 结果——否则界面会退回变更之前的目录。成功、失败与空目录探针的每条 await 之后
   * 都比对这个号。
   */
  schedulesEpoch = 0;
  /**
   * 每条自动化任务的**编辑基准**（键 = 任务 id，值 = 目录原文里那份完整规则）。
   *
   * `schedule/update` 是「比较并交换」：提交的 `expected` 必须与读到的规则完全一致。
   * 视图模型是给界面看的、已经丢掉了原始拼写，所以基准只留在这里——界面只回任务
   * id 与新的运行时间，别的一律由宿主按这份原文拼。新代走 `updatedAt`：那份基准是
   * 用户开始编辑时看到的版本，由界面随请求带回，宿主不在这张表里现读。
   */
  readonly scheduleExpected = new Map<string, Record<string, unknown>>();
  /**
   * 自动化任务的读取状态：`loading` = 正在读，`ready` = 读到了（可能是空表），
   * `unsupported` = 这个部署没有那组端点（≤ 0.1.7-rc.1），`error` = 这次没拿到。
   * `undefined` = 还没问过。
   *
   * 界面不许在这四态之外显示空态文案：把「还没问过」「读不到」都说成「没有自动化
   * 任务」，就是把一个没查证的问题当成了结论。
   */
  schedulesStatus: "loading" | "ready" | "unsupported" | "error" | undefined;
  /**
   * 这个域的自动化任务**被看过**（面板打开过）。
   *
   * 与 `schedulesStatus` 分开：状态说的是「上次读取的结果」，这一位说的是「有没有
   * 人在等这份数据」。用户在**断开**时打开面板时状态会落成 `error`，而断线重连后
   * 要重读的正是这些域（`onConnected`）——只看状态会把「没连上过」的域漏掉。
   */
  schedulesWanted = false;
  goal: ChatState["goal"];
  planMode = false;
  permission: string | undefined;
  /**
   * 本会话运行的 agent 预设（`agentPreset` 投影；空会话换过预设后 header 不再代表它）。
   *
   * 初值由 `reuseOrCreateBlank` 从 `session/create` 的返回值补上（投影帧要晚一点才到），
   * 之后由投影帧与切换成功的返回值接管。
   */
  agentPreset: string | undefined;
  agentPresetChoice: ChatState["agentPresetChoice"];
  /** 同一跟随流上的空壳认领（「+」复用或失效预设修复），改选和发送等待同一笔。 */
  blankAdoption?: Promise<void>;
  /** 仅作显示的活 Agent 身份，按跟随流隔离；请求在途时也占位去重。 */
  composedPreset?: { generation: number; id?: string };
  /**
   * 在途那一笔预设切换的**身份**，只用于判断「回来的这一笔还算不算数」。
   *
   * 服务端在 `agentPresets/select` 内部就 append `agent-preset/selected`，跟随流的
   * `agentPreset` 投影帧常常**先于** HTTP 回执到达；投影一到，这一份身份就作废
   * （见 `applyAgentPresetProjection`），迟到的成功回执于是不会覆盖更新的投影值。
   * 它**不**承载「用户最后想要哪一档」——那是 `presetQueued`，不随同会话投影清掉。
   */
  presetSelection?: { generation: number };
  /**
   * 排队等着补发的**末次目标**。
   *
   * 一笔 RPC 还在路上时用户又点了别的档，宿主不并发发出第二笔（服务端记序不保证等于
   * 用户点序），只把新的目标记在这里；前一笔结算（成功或失败）后再比一次「当前生效值
   * vs 排队目标」，不同才补发（见 `selectAgentPreset`）。
   *
   * 与 `presetSelection` 分开存放：同会话的 `agentPreset` 投影到达只作废在途身份，
   * **不清**这里——投影说的是服务端已经应用了什么，用户还没发出去的那一档仍然要发。
   * 连接换代、域回收、被锁定与开始生成时才作废（那几种情况下补发已无意义或不被允许）。
   */
  presetQueued?: { generation: number; id: string };
  /** 当前执行目录；只由 workingDirectory 投影更新，不改创建目录与工作区归属。 */
  workingDirectory: string | undefined;
  /** 当前远端执行主机与它的目录；undefined 表示在本机执行。 */
  workingDirectoryHost: { readonly id: string; readonly cwd: string } | undefined;
  /**
   * 当前域内执行主机选择的世代号。每次值变化（含 A → B → A、清空、同 cwd 换主机）
   * 都递增；异步文件结果据此识别其间发生过的切换，不只看当前 hostId 或目录。
   */
  executionHostGeneration = 0;

  /**
   * 本会话下一轮将用的模型（`modelSelection` 投影，新会话没有选择时是部署默认）。
   * 不同会话各自独立——`session/selectModel` 按会话生效。
   */
  model: ModelSelectionView | undefined;
  /** UI 切换模型时只记到这里，下次发送前才真正 selectModel（与旧单值同机制）。 */
  pendingModel: ModelSelectionView | undefined;
  /** 用户刚选的模型（只供界面画切换分界，见 `ModelChoiceView`）；换域即清。 */
  modelChoice: ModelChoiceView | undefined;

  /** 粘性投影值：上下文构成 / 会话统计 / 全日志用量 / 轮次导航 / 图片准入。 */
  contextBreakdown: ChatState["contextBreakdown"];
  sessionStats: ChatState["sessionStats"];
  tokenUsage: ChatState["tokenUsage"];
  turnOutline: ChatState["turnOutline"];
  imageLimits: ChatState["imageLimits"];

  /** 命令目录（`commands/list`）：把手打的 `/xxx` 路由到命令通道。 */
  readonly commandCatalog = new Map<string, { hint?: string }>();

  /**
   * 命令目录**取过一次了**（成功与失败都算）。
   *
   * `beginSend` 靠它区分「目录里没有这条命令」与「目录还没到」：后者不画乐观回显，等
   * `send` 用处理好的目录确认它不是命令之后再补——空态第一条 `/xxx` 正是这一类，而判据
   * **不能**再靠「有没有域」（空态窗口现在一进来就绑在真会话上，见 `newSession`）。
   */
  commandsLoaded = false;

  /** 当前绑定到本会话的窗口数（归零时控制器回收整个域）。 */
  viewers = 0;

  constructor(sessionId: string, catalog = new SubagentCatalog(sessionId)) {
    this.sessionId = sessionId;
    this.catalog = catalog;
    this.projections = catalog.projections;
  }
}
