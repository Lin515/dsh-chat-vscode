/**
 * DSH 线上协议的线格式类型。
 *
 * 依据 docs/dsh-server-api.md（从 0.1.5-rc.1 安装产物逐字摘录）。协议没有版本
 * 协商，因此这里刻意只保留客户端真正用到的字段，并对未知事件按 `ignorable`
 * 规则降级。
 */

// ---------- 一元 RPC 信封 ----------

export interface ClientRequest {
  type: "client-request";
  rpcId: string;
  method: string;
  payload: { args: Record<string, unknown> };
}

export interface RpcError {
  code: string;
  message: string;
  details?: unknown;
}

export type ServerResponse =
  | { type: "server-response"; rpcId: string; result: { ok: true; value?: unknown } }
  | { type: "server-response"; rpcId: string; result: { ok: false; error: RpcError } };

// ---------- 多路复用流 ----------

export type RemoteStreamServerMessage =
  | { type: "item"; streamId: string; value?: unknown }
  | { type: "end"; streamId: string }
  | { type: "error"; streamId: string; error: RpcError };

// ---------- 会话事件 ----------

export interface SessionWireEvent {
  type: string;
  seq: number;
  time: number;
  data: unknown;
  ignorable?: true;
  sourceEventSeqs?: unknown;
  surfaceOp?: "append" | { op: "replace"; startSeq: number; endSeq: number };
}

export type SessionHistoryRecord = { type: "event"; event: SessionWireEvent };
export type SessionAddress =
  | { kind: "session"; sessionId: string }
  | { kind: "subagent"; parentSessionId: string; childSessionId: string; mode: "one-shot" | "continuable" };

/**
 * `session/follow` 的请求体（`SessionFollowRequest`，逐字对照契约）。
 *
 * **`assistantStream` 是字面量 `true`，不是布尔开关**（契约里写的是
 * `readonly assistantStream?: true`）。传 `false` 会被网关的边界校验**整条**拒掉：
 *
 * ```
 * gateway/input-invalid: typert gateway: session/follow: wire field "request" failed boundary validation
 * ```
 *
 * 这个类型存在的唯一理由就是让编译器拦住那一手——调用点收 `unknown`（`openStream`），
 * 写错不会报错，只会在界面上表现为「这个子代理没有可显示的内容」（2026-09-22 实测：
 * 子代理记录整条链路因此从上线起一直是空的）。
 */
export interface SessionFollowRequest {
  address: SessionAddress;
  /**
   * 请求后台激活这个会话（`0.2.2-alpha.2` 起才有，官方 Web 客户端固定传 `true`）。
   *
   * 不传就是**只读跟随**：`0.2.1-rc.3` 及更早的版本没有这个字段，follow 会顺手把
   * 准备好的会话 `promote` 成活 Agent，所以旧版不传也照样激活。网关对 `request`
   * 内的未知字段是剥离而不是拒绝，两代可以同发（见 `client.followSession`）。
   */
  activate?: boolean;
  maxMessages?: number;
  assistantStream?: true;
}

export interface SessionFollowSnapshot {
  type: "snapshot";
  header: { version: number; id: string; createdAt: number; cwd?: string; agentPreset?: string };
  cursor: number;
  records: SessionHistoryRecord[];
  hasMore: boolean;
  projections: { asOfSeq: number; values: Record<string, unknown> };
  assistantStream?: {
    revision: number;
    activeAttempt?: { attemptId: string; turn: number; step: number; nextIndex: number; stream: unknown[] };
  };
}

export type SessionFollowFrame =
  | SessionFollowSnapshot
  | { type: "event"; event: SessionWireEvent }
  | { type: "assistant-stream"; frame: AssistantStreamFrame };

export type StreamChunk =
  | { type: "block-start"; index: number; blockType: string }
  | { type: "text-delta"; index: number; text: string }
  | { type: "reasoning-delta"; index: number; text: string }
  | { type: "tool-call-delta"; index: number; id: string; name?: string; argumentsDelta: string }
  | { type: "block-end"; index: number; block: ContentBlock }
  | { type: "usage"; usage: TokenUsage }
  | { type: "finish"; reason: unknown };

export type AssistantStreamFrame =
  | { type: "start"; attemptId: string; revision: number; turn: number; step: number }
  | { type: "chunk"; attemptId: string; revision: number; index: number; time: number; chunk: StreamChunk }
  | { type: "end"; attemptId: string; revision: number; index: number; outcome: { kind: "committed"; eventType: string; seq: number } | { kind: "abandoned" } };

/**
 * `session/control` 的帧（宽形状，逐字段在消费处校验）。
 *
 * 队列走 `projection` 帧的 `key: "inbox"`，后台任务名册走 `job/list` 流；
 * 2026-09-09（提交 `72f2e71070`）之前的 `queue` / `jobs` 帧与 baseline 的
 * `queues` / `jobs` 字段已按兼容期限删除（见 `docs/dsh-compat.md`）。
 */
export interface SessionControlFrame {
  type: "baseline" | "projection";
  sessionId?: string;
  changes?: unknown;
  key?: string;
  value?: unknown;
  seq?: number;
  [key: string]: unknown;
}

// ---------- 内容块与消息 ----------

export interface ReasoningBlock { type: "reasoning"; text: string }
export interface TextBlock { type: "text"; text: string }
export interface ImageBlock { type: "image"; attachment: { attachmentId: string; mediaType: string; bytes?: number; name?: string; width?: number; height?: number } }
export interface FileBlock { type: "file"; attachment: { attachmentId: string; name: string; bytes?: number } }
/**
 * 模型发起的一次工具调用。
 *
 * 身份字段名是 **`id`**（`@deepseek-ai/dsh-llm` 的 `ToolCallBlock` 逐字如此，官方投影层
 * 一律 `String(block.id)`）。工具调用自己的 `callId` 出现在**别处**（`tool/call` 事件与
 * `tool` 角色的消息上），两者不是同一个键，别混——`dsh/trajectory.ts` 的 `callIdsOf()`
 * 曾经按 `callId` 读这个块，于是那一项在真实日志上**恒为空**（实测 58776/58776 个调用块
 * 带的是 `id`），而合成夹具恰好写的是 `callId`，所以一直是绿的。
 */
export interface ToolCallBlock { type: "tool-call"; id: string; name: string; arguments: string }
export type ContentBlock =
  | TextBlock
  | ReasoningBlock
  | ImageBlock
  | FileBlock
  | ToolCallBlock;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

/**
 * 一条会话消息的线格式（0.1.7-rc.1 的 `MessageRoleMap` 判别联合）。
 *
 * 角色面在 0.1.7-alpha.1 变了：工具结果从「role:'user' + `tool-result` 内容块」变成
 * 一等 `role:'tool'` 消息（带 `toolCallId`/`isError`），并新增 `role:'developer'`
 * （工具目录增量的 `developer/message` 事件，见 `SILENT_EVENT_TYPES`）。
 * `role` 本扩展几乎不读（判据一直是 `source.kind`），这里放宽只为形状如实。
 */
export interface WireMessage {
  id: string;
  role: "system" | "user" | "assistant" | "tool" | "developer";
  content: ContentBlock[];
  source?: { kind: string; [key: string]: unknown };
  /** 工具结果消息与它回答的调用（`role:'tool'` 时必有）。 */
  toolCallId?: string;
  /** 工具结果的失败判据（新形状把它放在消息上，旧形状放在内容块上）。 */
  isError?: boolean;
}

// ---------- $events ----------

export interface RemoteEventWaterfall {
  type: "waterfall";
  event: string;
  eventId: string;
  agentId: string;
  request: unknown;
}

export interface RemoteEventReady {
  type: "ready";
  clientId: string;
  host?: { home?: string };
}

export type RemoteEventFrame =
  | RemoteEventReady
  | RemoteEventWaterfall
  | { type: "emit"; event: string; args?: unknown[] }
  /**
   * Host 撤回某条 waterfall（另一个客户端答了 / 轮次中止 / Agent Context 释放）。
   *
   * 契约（`dsh-api-gateway` 的 `parseRemoteEventFrame` 与 `finishRemoteEvent`）：
   * 只带 `eventId`，收到后**不要回复**——请求已经结算，再回一条等于放行。
   * 网关在**结算之后**把它推给所有还没答复的投递方，所以它同时是
   * 「另一个窗口替我答了」的通知。
   */
  | { type: "cancel"; eventId: string };

export type RemoteEventOutcome =
  | { kind: "next" }
  | { kind: "result"; value?: unknown }
  | { kind: "rejected"; error: { name: string; message: string; code?: string; details?: unknown } };

// ---------- 端点参数名（严格校验，见 docs/dsh-server-api.md「端点位置参数名总表」） ----------

export const METHODS = {
  sessionList: "session/list",
  sessionCreate: "session/create",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
  /**
   * 历史分页。0.3.0-rc.4 之后的 master 移除了 `session/page`，统一改走
   * `session/events`（请求形状与 `records` / `hasMore` 回包不变）。旧名留给
   * 没升级的服务端：首次优先新名，只有「端点不在」的肯定证据才回退并记住
   * （见 `client.page`）。
   */
  sessionEvents: "session/events",
  sessionPage: "session/page",
  sessionRename: "session/rename",
  /**
   * 模型目录。0.2.3-alpha.4 起由 `session` 命名空间搬到 `models`（设置控制器的
   * Remote）：目录与部署默认模型都属于部署级、不依赖任何会话。旧名留给没升级的
   * 服务端，首次优先新名、缺路由才回退（见 `client.modelCatalog`）。
   */
  modelsCatalog: "models/catalog",
  sessionModelCatalog: "session/modelCatalog",
  sessionSelectModel: "session/selectModel",
  sessionUpdateQueue: "session/updateQueue",
  /**
   * 空闲队列续发（0.4.0-alpha.1 起）：`{request:{sessionId}}` → `{accepted:true}`。
   * 唤醒空闲 Agent 按原序消费已有 inbox，不插入新消息；已在运行或 inbox 为空时幂等。
   * 旧服务端没有这条路由——只认肯定缺路由，不能拿业务拒绝或传输失败当代际判据。
   */
  sessionResumeQueue: "session/resumeQueue",
  /**
   * 被动等待会话停稳（0.2.2-alpha.2 起）：`{request:{sessionId,timeoutMs?,afterSeq?,maxMessages?}}`
   * → `{reason:'idle'|'input-required'|'timeout', state, output}`。`idle` 是服务端复核
   * `agent.whenIdle()` 后的肯定结论；`input-required` 不是空闲。输出由 `maxMessages` 限界。
   */
  sessionWait: "session/wait",
  sessionAttachment: "session/attachment",
  /**
   * Host 桌面打开。0.2.3-alpha.4 起原生文件操作从 `session` 命名空间搬到
   * `desktopFiles`（`@deepseek-ai/dsh-api-workspace-files`），参数与结果不变：
   * `canOpen` 零形参回 boolean，`open` 收 `{request: {path, action?}}`。
   * 旧名留给没升级的服务端（见 `client.canOpenHostPath` / `openHostPath`）。
   */
  desktopFilesCanOpen: "desktopFiles/canOpen",
  desktopFilesOpen: "desktopFiles/open",
  sessionCanOpenWorkspacePath: "session/canOpenWorkspacePath",
  sessionOpenWorkspacePath: "session/openWorkspacePath",
  /** 当前目标的进程内视图（含 activation），线参数为 {agentId: sessionId}。 */
  goalGet: "goals/get",
  /** 目标条操作（官方 `GoalBar` 的 Remote）：线参数 `{agentId, ref}` 或带 `request`。 */
  goalEdit: "goals/edit",
  goalPause: "goals/pause",
  goalResume: "goals/resume",
  goalClear: "goals/clear",
  /**
   * 人的停止请求（`dsh-api-job-controller` 的 `job.kill`，0.1.7-alpha.1 起）：
   * 参数 `{request: {sessionId, jobId}}`，回 `{outcome: 'requested' | 'already-finished'}`——
   * 两个取值都算「请求已被受理」（`already-finished` 只是任务恰好先收场了），
   * 行本身的状态收敛仍靠 `job/list` 名册帧。旧服务端（≤ 0.1.6-alpha.2）没有
   * `job` 命名空间、也没有任何等价的停止端点，请求会 404——调用方把失败
   * 如实回给界面（「停止失败」一档），不做能力探测。
   */
  jobKill: "job/kill",
  /**
   * 自动化任务（`dsh-schedule` 的 `schedule` 命名空间，0.1.7-rc.2 起）。
   *
   * 五个端点各有自己的位置参数名（网关只认声明的那些字段）：
   * `catalog` 零形参、其余四个收 `{request: …}`。`update` / `delete` 在契约上还有
   * 一个可选的 `AbortSignal`，那是宿主侧的取消信号、不过线。
   *
   * 旧服务端（≤ 0.1.7-rc.1）没有这个命名空间，整个请求 404——调用方按
   * `endpointAbsent` 认出「这个部署没有自动化任务能力」，而不是当成一次失败。
   */
  scheduleCatalog: "schedule/catalog",
  scheduleHistory: "schedule/history",
  scheduleEdit: "schedule/edit",
  scheduleUpdate: "schedule/update",
  scheduleDelete: "schedule/delete",
  /**
   * 人的手动管理入口（0.2.2-rc.1 起，`@deepseek-ai/dsh-schedule` 的 Remote 描述符）：
   * 创建 `{request: ScheduleCreateRequest}`、立即执行 `{request: {id}}`、
   * 投递间隔 `deliveryLimits` **零形参**、全表 `list` `{request: {active?, limit?, offset?}}`。
   *
   * 它们与 `catalog` / `edit` 同属一个命名空间：旧服务端整个 `schedule` 命名空间都不存在，
   * 所以任何一条 404 都构成「没有这组能力」的肯定证据（`endpointAbsent`）。
   * 能力判定不能只看某一次请求失败：传输错误只说明**这次没拿到**。
   */
  scheduleCreate: "schedule/create",
  scheduleRun: "schedule/run",
  scheduleDeliveryLimits: "schedule/deliveryLimits",
  eventsResult: "$events/result",
} as const;

export const STREAMS = {
  sessionFollow: "session/follow",
  sessionControl: "session/control",
  /**
   * 某个会话看得见的后台任务名册（`dsh-api-job-controller` 的 `job.list`）。
   *
   * 0.1.7-alpha.1 起 job 从 `session/control` 的 `jobs` 帧搬到这里：帧是**整表替换**
   * （`{type:'rows', jobs}`，打开时一帧、之后每次生命周期变化一帧），所以重连后
   * 第一帧就是真值。旧服务端没有这条流，`session/control` 的 `jobs` 通道仍然读
   * （见 `dsh/controller.ts` 的 `onControlFrame`）。
   */
  jobList: "job/list",
  /**
   * 一个后台任务的**保留输出**（`dsh-api-job-controller` 的 `job.follow`）：打开时一帧
   * `opened`（带锚点偏移），之后是合并过的 `output` 批次，任务收场且环排空后
   * 最后一帧 `status`，随后流正常结束。
   *
   * 这是**非消费读**：模型自己的游标与通知状态都看不见它（人可以边跑边看，
   * 但不影响 agent 收结果）。旧服务端没有这条流——`job` 命名空间整个是
   * 0.1.7-alpha.1 才有的，所以展开旧服务端的行只会拿到一条错误，界面如实显示。
   */
  jobFollow: "job/follow",
  /**
   * 轨迹 Result 页选中工具结果的**实时观察流**（`ui-trajectory` 的
   * `toolResults.watch`，0.2.2-rc.1 起）。
   *
   * 请求体是 `{request: {sessionId, seq}}`；首帧起就是当前值，之后结果被淘汰 /
   * 会话实例离开注册表时再推 `{available:false}`。它**不是** Session 历史或投影，
   * 也不保证冷读可用——客户端只观察当前选中项，不缓存历史值。
   */
  toolResultWatch: "toolResults/watch",
  events: "$events",
} as const;

/**
 * `toolResults/watch` 的位置参数（官方 `SessionToolResultRequest`）。
 *
 * `seq` 是 durable 的 `tool/result` 事件序号，不是工具调用 id；服务端按这个序号在
 * **当前会话实例**的内存表里找值，所以换服务器 / 换会话后即使同名 id 也不能沿用。
 */
export interface SessionToolResultRequest {
  sessionId: string;
  seq: number;
}

/**
 * `toolResults/watch` 的一帧（官方 `SessionToolResultValue`）。
 *
 * `available:false` 与「值是 JSON null」严格分开：前者是清空，后者是有效结果。
 */
export type SessionToolResultValue =
  | { available: false }
  | { available: true; value: unknown };

/**
 * `job/list` 的帧（`JobListFrame`）。
 *
 * 只认 `rows`：契约里这是这条路唯一的帧类型，认不出的帧整条丢掉——把未知帧当
 * 名册用会把面板清空，而「未知」不等于「没有任务」。
 */
export interface JobListFrameWire {
  type: string;
  jobs?: unknown[];
}

/**
 * 一条后台任务的线格式（`dsh-jobs` 的 `JobView`）。
 *
 * 与旧 `session/control` 里的 `SessionJob` 字段相容（`id`/`kind`/`label`/`status`/
 * `detail`/`startedAt`/`finishedAt`），并带 `description`/`progress`/`output`/`owner`
 * 等新成员。本扩展消费 `id`/`kind`/`label`/`description`/`status`/`progress`/`detail`/
 * `startedAt`/`finishedAt`/`output`（`total` 判可展开性），`owner` 与
 * `output.spillPaths` 不消费——形状读取在 `dsh/jobView.ts`，那是唯一落点。
 */
export interface JobViewWire {
  id: string;
  kind?: string;
  label?: string;
  description?: string;
  status?: string;
  progress?: string;
  detail?: string;
  startedAt?: number;
  finishedAt?: number;
  output?: { total?: number; earliest?: number };
}

/**
 * `job/follow` 的 `opened` 帧（`JobFollowFrame` 的第一支）。
 *
 * `from` 是第一条 `output` 帧的起始偏移，`job.output.earliest` 是环里最旧的
 * 保留字节——两者一起才判得出「要看的开头已经被淘汰」（`from > earliest`，
 * 或第一次观察就直接锚在 `from > 0`）。
 */
export interface JobFollowOpenedWire {
  type: string;
  job?: { output?: { total?: number; earliest?: number } };
  from?: number;
}

/**
 * `job/follow` 的 `output` 帧：**合并过的批次**（服务端按 100ms / 64KB 合并，
 * 不必逐字节转发），`next` 是这一帧之后的续传偏移。
 */
export interface JobFollowOutputWire {
  type: string;
  chunks?: unknown[];
  next?: number;
  lossy?: true;
}

/** 输出环里的一段（`JobChunk`）：偏移只用于续传，界面只消费 `text` / `gapBefore`。 */
export interface JobChunkWire {
  at?: number;
  text?: string;
  channel?: string;
  gapBefore?: true;
}

/**
 * 自动化任务的线格式（`dsh-schedule` 的 `ScheduleCatalogEntry`）。
 *
 * 逐字段是 `unknown`：形状读取在 `dsh/scheduleView.ts` 一处完成（与 `JobViewWire`
 * 同一条纪律——那里放宽成具体类型只是因为 job 的字段是扩展自己窄化过的）。
 * 这一条带三个**只在目录里**的成员：`sessionId`（旧代的原始绑定）、`status`
 * （`active` / `paused` / `ended`，旧代是 `inactive`）、`lastDelivery`（最近一次收件箱投递）；
 * 新代另带 `target`（投递目标）、`involvedSessionIds`（相关会话）、`updatedAt`（编辑基准）、
 * `executionActive`（最近一次投递仍在目标会话里排队 / 执行）与 `deliveryFloorEndsAt`
 * （最小投递间隔的结束时刻）。
 */
export interface ScheduleCatalogEntryWire {
  id?: unknown;
  kind?: unknown;
  title?: unknown;
  prompt?: unknown;
  scheduledAt?: unknown;
  afterSeconds?: unknown;
  everySeconds?: unknown;
  time?: unknown;
  timeZone?: unknown;
  weekdays?: unknown;
  expression?: unknown;
  rrule?: unknown;
  target?: unknown;
  involvedSessionIds?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
  executionActive?: unknown;
  deliveryFloorEndsAt?: unknown;
  sessionId?: unknown;
  status?: unknown;
  lastDelivery?: unknown;
}

/**
 * `schedule/history` 的响应（`ScheduleDeliveryHistoryResult`）。
 *
 * 两支：成功那一支带 `records` 与保留口径；失败那一支带 `code`
 * （`schedule_not_found` / `delivery_cursor_not_found`）——两者都不抛错，
 * 所以调用方必须**先看 `code`**，不能拿空的 `records` 当「没有记录」。
 */
export interface ScheduleHistoryResultWire {
  id?: unknown;
  records?: unknown;
  earlierRecordsUnavailable?: unknown;
  earlierRecordsPruned?: unknown;
  retention?: unknown;
  nextBefore?: unknown;
  code?: unknown;
}

/** `schedule/update` 的响应（`ScheduleUpdateResult`）：改成了、没改成、或被拒。 */
export interface ScheduleUpdateResultWire {
  id?: unknown;
  updated?: unknown;
  record?: unknown;
  code?: unknown;
  message?: unknown;
}

/** `schedule/delete` 的响应（`ScheduleDeleteResult`）：删掉了，或本来就没有。 */
export interface ScheduleDeleteResultWire {
  id?: unknown;
  deleted?: unknown;
  code?: unknown;
}

/**
 * `schedule/deliveryLimits` 的响应（零形参的只读能力读取）。
 *
 * 唯一成员是「每次新建会话」这类投递之间的最小间隔（秒）。它**只**约束
 * `target.kind === 'new'`：`new_once` 首次建会话后复用同一个会话，不受这条间隔限制。
 * 它同时是「这个服务端有没有新代管理端点」的零副作用探针（见 `dsh/scheduleView.ts`
 * 的 `scheduleCapabilityOf`）。
 */
export interface ScheduleDeliveryLimitsWire {
  newSessionIntervalSeconds?: unknown;
}

/**
 * 任务集变化的广播（`schedule/changed`，零载荷）。
 *
 * 官方口径：客户端收到它就重取全局目录与该会话的活跃清单。本扩展只用它刷新
 * **已经读过**的会话域（从没打开过面板的会话不因此多打一次 RPC）。
 */
export const SCHEDULE_CHANGED_EVENT = "schedule/changed";

/** 会话事件里我们主动渲染的类型；其余按下面的 `SILENT_EVENT_TYPES` / `ignorable` 规则降级。 */
export const RENDERED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "turn/start",
  "turn/end",
  "step/start",
  "step/end",
  "user/message",
  "system/message",
  "assistant/message",
  "assistant/attempt",
  "tool/call",
  "tool/result",
  "session/title",
  "todo/write",
  "plan/mode",
  "goal/change",
  "model/selection",
  "permission/preset",
  "sandbox/mode",
  "deliverables/presented",
  "command/run",
  "command/done",
  "llm/retry",
  "llm/retry-started",
  "compaction/start",
  "compaction/summary",
  "compaction/end",
  "approval/policy",
  "approval/asked",
  "approval/decided",
  "request/header",
  "request/context",
  "session/end-seed",
  "agent-preset/selected",
  // 顶层轮次停止时宣告「本轮改了哪些文件」（dsh 0.1.6-alpha 新增的 log-only 事件）。
  // 渲染它不需要事件本身带内容——它只有轮号，清单由 Host 按 seq 另供，见
  // `MessageView.changes` 与 `dsh/changes.ts`。
  "workspace/changes",
]);

/**
 * 已知但**有意不渲染**的事件类型（dsh 内核的簿记类事件）。
 *
 * 和 `RENDERED_EVENT_TYPES` 的唯一区别是「渲染」还是「知情的静默」：两者都表示
 * 本客户端**认识**这个类型，因此都不该触发「不认识的事件」告警。那条告警唯一的
 * 价值是提示「内核冒出了本客户端从未见过的词汇」；一旦已知类型混进去，就退化成
 * 噪音——`agent/inbox/spliced` 每次入队/领取各来一条（新会话开场就有 3~5 条），
 * `command/*` 每次斜杠命令、`llm/retry` 每次模型重试都会命中（docs/design-messages.md）。
 *
 * 名单 = dsh-session `KNOWN_SESSION_EVENT_TYPES`（0.1.5-rc.1）减去已渲染的类型、再减去
 * `CONSUMED_EVENT_TYPES`（那些要读内容、只是不出节点）。0.1.5-rc.1 **之后**内核新增的
 * 类型逐个追加在下面，每条注明引入版本与官方出处——对齐版本时的词汇核对规矩见
 * `docs/dsh-compat.md` 的「词汇漂移」一节。
 * 其中 `llm/retry*`、`command/*` 官方 web 端是有界面的（重试提示、斜杠命令节点），
 * 这里先静默，属于待补的功能缺口，而非永久决定。`tool/ptc-dispatch*` 由适配器
 * 折进父工具行的 `subCalls`，因此归入 `CONSUMED_EVENT_TYPES`。
 */
export const SILENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  // inbox 队列簿记：插入 / 编辑 / 领取 / 取消（每条用户消息至少两条）
  "agent/inbox/spliced",
  // 上下文压缩的裁剪明细（start/summary/end 已渲染，prune 只是记账）
  "compaction/prune",
  // 图片降级决策（0.1.6-alpha.1 起）：图片超出模型路由的预算时，官方把旧图片换成
  // 「附件名 + 可读取的只读路径」的文本。它属于官方的 `MESSAGE_PROJECTION_EVENT_TYPES`
  // （会改变**模型可见**消息的那一类），效果由服务端的消息投影承担；本客户端不重放
  // 模型视图，所以只登记为已知、不解释其内容。
  "image/offload",
  // 有主任务（bash / pwsh / 子代理 / workflow）的生命周期簿记（0.2.1-alpha.3 新增，
  // 官方 `fix(jobs): persist owned job lifecycle timing in sessions`）：任务注册与结算
  // 各写一条，载荷是任务身份、时长与终态原因（`exit code: 0` 这类）。官方 web 端不为
  // 它出界面——任务抽屉读 `job/list` 流、工具行读 `tool/result`，所以这里静默即可。
  "job/registered",
  "job/settled",
  // 会话工作目录变更（0.2.1-alpha.2 新增，`dsh-working-directory` 包）：`{cwd}` 一条，
  // 官方语义是「改这条会话的工作目录，已起的进程保持原目录」。本客户端目前把 cwd 当
  // 会话的创建事实（见 `controller.ts` 的 `sessionCwds` 与 `cwdOf`），**不**跟随这条
  // 事件；登记为已知只为不误报，是否跟进 cwd 变更另作核对。
  "working-directory/change",
  // 工作区根变更（0.2.3-alpha.1 起，`dsh-working-directory` 把工作区移动记成这条，
  // 载荷 `{cwd, environment?}`）。与上一条同源同用途：本客户端不跟随目录变更，登记
  // 为已知只为不把它当成「内核冒出新词汇」。官方经 worktree 等工具移动工作区时每次
  // 都会写一条。
  "workspace-root/change",
  // 会话跟随的已保存环境（0.4.0-alpha.1 起，`@deepseek-ai/dsh-session-environment` 声明）：
  // 每轮第一步为日志里尚未记录环境的会话写一条 `{id}`（工作区默认环境；子 Agent 跟随
  // 创建者已记录的环境）。官方把它折叠成仅 Host 可见的 `environment` 投影；事件只记
  // 环境 id，目录留在工作区注册表，本身不授予权限，也不进入模型对话或聊天节点，因此
  // 登记为知情静默。
  "environment/change",
  // 行动卡片决策（0.2.3-alpha.1 起，`dsh-action-cards`）：用户在官方界面接受 / 关闭
  // 推荐卡片时记一条。官方聊天流靠 `action-cards` 投影渲染卡片本身，事件只是决策账；
  // 本客户端不出卡片，登记为已知以免每次点卡片都弹「不认识的事件」。
  "action-cards/decision",
  // 消息反馈插件
  "feedback/message-delete",
  "feedback/message-put",
  "feedback/record",
  // 钩子
  "hook/invoked",
  "hook/result",
  // 定时任务
  "schedule/change",
  // 会话日志上报回执
  "session-log-deepseek/delivery-accepted",
  // 标题生成的模型请求快照
  "session/title-llm-request",
  // 子代理描述符 / 模型选择策略
  "subagent/descriptor",
  "subagent/model-selection-policy",
  // 工具目录增量（`role:'developer'` 的消息，0.1.7-alpha.1 新增）。
  // 官方把它的内容块（`tool-addition` / `tool-removal`）标为「保留：生产者与消费者
  // 一起实现之前，provider 与 UI 都拒绝」——即这一版还没有生产者会发它。登记为已知
  // 只为不误报「不认识的事件」；真有内容进来时这里是待补的渲染缺口，不是永久决定。
  "developer/message",
  // 团队协作
  "team/mode",
  "team/member",
  "team/message/delivered",
  "team/message/queued",
  "team/task",
  // 工作流工具
  "tool-workflow/agent-end",
  "tool-workflow/agent-start",
  "tool-workflow/run-end",
  "tool-workflow/run-start",
  // web_search 的模型请求快照
  "web/deepseek-search-llm-request",
]);

/**
 * 已知、**被消费**、但不在聊天流里出节点的 durable 事件。
 *
 * 第三类是必要的：`subagent/catalog` 既不该弹「不认识的事件」告警（它很常见），
 * 也不属于「知情静默」——适配器要**读它的内容**把子代理注册进目录（见
 * `adapter.ts` 的 `onSubagentEstablished` 与 `projections.subagentFromCatalogEvent`）。
 * 把它塞进 `SILENT_EVENT_TYPES` 会让「静默」这个名字说谎（那里全是不读内容的簿记事件），
 * 塞进 `RENDERED_EVENT_TYPES` 又会让它被当成「有聊天节点」，两个都不对。
 */
export const CONSUMED_EVENT_TYPES: ReadonlySet<string> = new Set([
  // 父会话的子代理建立事实：读它注册目录（不发聊天节点）
  "subagent/catalog",
  // PTC 子派发：并入父工具行的 `subCalls`，不另建顶层工具段（官方 web 端同样挂在
  // `run_code` 行下，不单独出节点）
  "tool/ptc-dispatch",
  "tool/ptc-dispatch-start",
]);

/**
 * 本客户端是否认识这个事件类型（渲染的 ∪ 静默的 ∪ 消费的）。
 * 不认识、又没标 `ignorable` 的才需要告警，见 `adapter.ts` 的 default 分支。
 */
export function isKnownEventType(type: string): boolean {
  return RENDERED_EVENT_TYPES.has(type) || SILENT_EVENT_TYPES.has(type) || CONSUMED_EVENT_TYPES.has(type);
}
