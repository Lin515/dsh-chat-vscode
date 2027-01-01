import { useCallback, useMemo, useReducer } from "react";
import type { TrajectoryModel } from "../shared/trajectory";
import type {
  ChatState,
  ChangesSummaryView,
  CommandView,
  FileRefView,
  MessageView,
  ScheduleDeliveryView,
  ScheduleHistoryRetention,
  Segment,
  SessionRefView,
  SessionSummaryView,
  ContextWindowView,
  ContextOccupancyView,
} from "../shared/chat";
import { executionDirectory } from "../shared/chat";
import type { HostToWebview, SelectionContextView } from "../shared/ipc";
import { DEFAULT_TOOLBAR_PREFERENCE, type ToolbarPreference } from "../shared/toolbarPreference";
import { DEFAULT_FILE_OPEN_PREFERENCE, type FileOpenPreference } from "../shared/fileOpen";
import type { WorkspaceResult } from "../shared/workspaceManagement";
import { mergeWirePatch } from "../shared/wire";
import { changesSummaryKey } from "../shared/changesSummary";
import {
  applyObservedFailed,
  applyObservedOpened,
  applyObservedOutput,
  jobObserveStart,
  type JobObserved,
} from "./jobObserve";

/**
 * webview 侧状态归约：把宿主的增量帧合并成可渲染的聊天状态。
 *
 * 增量帧（message/delta）只改动单条消息的单个段落，避免每来一个 token 就
 * 重建整棵消息树，这是流式渲染保持流畅的关键。
 */

/**
 * 右侧抽屉当前显示的页面。
 *
 * 写成**允许名单**（`as const` 数组派生联合类型）：`ui/openPanel` 是宿主发来的字符串，
 * 界面必须只接受登记过的值，未知值一律忽略——见 `isPanelKind`。
 */
export const PANEL_KINDS = ["none", "history", "jobs", "trajectory", "notifications", "workspaces", "bookmarks"] as const;

export type PanelKind = (typeof PANEL_KINDS)[number];

/** 宿主帧里的 `panel` 是不是登记过的抽屉：守卫用，不做任何强转。 */
export function isPanelKind(value: string): value is PanelKind {
  return (PANEL_KINDS as readonly string[]).includes(value);
}

export interface AppState extends ChatState {
  /** 会话列表（历史抽屉内容）。 */
  sessions: SessionSummaryView[];
  /** 归档会话列表（历史抽屉的归档视图）。 */
  archivedSessions: SessionSummaryView[];
  panel: PanelKind;
  /** 模态偏好可叠在任意抽屉上；关掉后仍回到原页面。 */
  toolbarPreferencesOpen: boolean;
  /** 宿主同步的工具栏偏好，与会话快照无关。 */
  toolbarPreference: ToolbarPreference;
  /** 宿主同步的文件打开偏好（启用的文件类型、已记住的方式与当前可用方式）。 */
  fileOpenPreference: FileOpenPreference;
  commands: CommandView[];
  fileRefs: {
    /** 查询归属；切会话时不接收另一条会话的迟到结果。 */
    sessionId?: string;
    query: string;
    items: FileRefView[];
    sessions: SessionRefView[];
    /**
     * 宿主对**这一块**的判定：它本身已经是一条能引用到内容的引用（见 `shared/ipc.ts`
     * 的 `files/list`）。`true` 时列表整块不弹。
     *
     * 与 `query` 是**同一批**：`query` 说明这次判定与候选属于哪一次查询，界面据此
     * 判断「判定还没到」（那时宁可先不弹，否则光标一进已有引用就闪一下列表）。
     */
    resolved: boolean;
    /**
     * 这次的**执行目录**（`files/list` 帧下发的候选基准；空串 = 没有）。
     *
     * 候选里的相对路径、以及界面自己合成的「上一层」行（`../`、盘根回工作区那种空
     * path），只有配上它才能算出完整绝对路径（悬停标题用，见 `pathDisplay.ts` 的
     * `resolveDisplayPath`）。
     */
    cwd: string;
    /** 这次候选所属的执行主机句柄；空串 = 本机（旧宿主不发）。 */
    hostId: string;
  };
  /**
   * 轨迹账本（宿主折叠后下发，见 `src/dsh/trajectory.ts`）。
   *
   * **不是**从消息流派生的：官方轨迹是对同一份 durable 事件的**另一套折叠**
   * （系统提示词 / 上下文 / 压缩 / 子工具这些在聊天流里根本不出行），
   * 所以必须由宿主单独推。`undefined` = 还没取过（面板打开时请求）。
   */
  trajectory?: TrajectoryModel;
  /** 最近一次 `request/context` 事件给出的上下文窗口。 */
  contextWindow?: ContextWindowView;
  /** 当前会话的上下文占用（dsh web 客户端 `context-occupancy` 投影的等价输出）。 */
  contextOccupancy?: ContextOccupancyView;
  /**
   * 改动文件清单的缓存，键 = `changesSummaryKey(sessionId, seq)`。
   *
   * `null` = Host **明确说没有**这份清单（Host 重启过 / Session 已释放），界面据此
   * 不显示卡片、也不再来问；**键不存在** = 还没问过（卡片渲染时发 `requestChanges`）。
   * 两者必须分开，所以这张表的值类型是 `ChangesSummaryView | null`。
   */
  changesSummaries?: Record<string, ChangesSummaryView | null>;
  /**
   * 界面自产的「引用到输入框」请求（会话正文右键菜单的「引用」）。
   *
   * 与宿主下发的 `insertRequest`（`insertToken` 那条路）是**同一件事的两个来源**：
   * 那条把宿主给的路径 / 引用 token 插到光标处，这条把选中文字以**引用块**插进去。
   * 两条都按自增 id 去重——只比对内容的话，连续两次引用同一段文字只会生效一次。
   * 它只活在界面侧，所以不放进 `ChatState`。
   */
  quoteRequest?: { id: number; text: string };
  /**
   * 编辑器「当前选区」芯片（宿主 `ui/selectionContext` 推送，只投递给最近活动的
   * 窗口）。
   *
   * `undefined` = 不显示。宿主按编辑器操作和目标对话投递，切换目标时清除旧芯片，
   * 即使编辑器里仍选着原文也不搬到新对话。发送 / 点 × 只收起对应的投递，单纯把
   * 焦点移回同一对话或重载页面不会复活。它只活在界面侧，不进 `ChatState`。
   */
  selectionContext?: SelectionContextView;
  /**
   * 最近一条停止请求的结算（宿主 `jobs/killResult` 帧的落点，后台任务面板消费）。
   *
   * 只活在界面侧（宿主快照 / patch 里没有这个字段），所以不放进 `ChatState`。
   * **每次结算都换新对象**（同一行连续两次失败也是两帧）——面板按引用相等识别
   * 「来了一条新结算」，把状态机推进到 `failed` / 维持 `pending`。
   */
  jobKill?: { jobId: string; ok: boolean };
  /**
   * 后台任务实时输出的累积（键 = 任务 id），只活在界面侧。
   *
   * 条目在**展开时**建、在**收起 / 关面板 / 换会话**时删：删掉才是对的——宿主那边
   * 收起即取消观察流，重新展开会从服务端环里最旧的保留字节重新锚起，留着旧文本
   * 会把同一段输出接两遍。累积口径在 `jobObserve.ts`（纯函数）。
   */
  jobOutputs?: Record<string, JobObserved>;
  /**
   * 自动化任务的执行记录（键 = 任务 id），只活在界面侧。
   *
   * 按需读取：详情里的「执行记录」第一次展开时向宿主发一次 `scheduleHistory`，
   * 「加载更早」按游标续页。宿主回帧带 `mode`（replace / append），界面不自己推断
   * ——同一时刻可能有一前一后两次请求在飞。
   */
  scheduleHistory?: Record<string, ScheduleHistoryState>;
  /**
   * 最近一次自动化任务变更的结算（宿主 `schedules/result` 帧的落点）。
   *
   * 与 `jobKill` 同一条纪律：**每次结算都换新对象**（同一行连着两次失败也是两帧），
   * 详情区按引用相等识别「来了一条新结算」，把保存 / 投递等待态推进到失败并
   * 显示对应文案。
   *
   * `opId` 是界面发请求时带的操作标识（宿主原样回显）：行组件用它把**迟到帧**
   * 排除掉——用户已经翻篇的那次操作的结算，不该结算新界面上的同一行。
   */
  scheduleResult?: {
    op: "update" | "delete" | "create" | "run" | "active";
    id?: string;
    opId?: number;
    ok: boolean;
    code?: string;
  };
  /**
   * 投递限制（`schedule/deliveryLimits` 的零形参只读读取）。
   *
   * 只有目标为 `new`（每次新建会话）时才需要它；`unsupported` = 旧代没有这个端点，
   * 界面不显示说明（不是失败）。`error` 与 `unsupported` 分开：前者这次没拿到。
   */
  scheduleLimits?: { newSessionIntervalSeconds?: number; unsupported?: boolean; error?: string };
  /** 宿主通过 images/scope 通知的客户端身份；同名会话换连接时也须作废限制缓存。 */
  hostConnectionId?: string | null;
  /** 工作区管理的直达目标；缺省由面板按 VS Code 打开的根决定是否直接编辑。 */
  workspaceManageId?: string;
  /** 最近一帧工作区管理回执；只在抽屉打开时保留，单在途请求由抽屉自己配对 requestId。 */
  workspaceResult?: WorkspaceResult;
}

/** 一条任务的执行记录（界面侧累积，见 `AppState.scheduleHistory`）。 */
export interface ScheduleHistoryState {
  records: ScheduleDeliveryView[];
  /** 更早一页的排他游标（`schedule/history` 的 `nextBefore`）；没有 = 到头了。 */
  nextBefore?: string;
  /** 更早的记录**可能**没有（旧记录没有指令快照）——不是「被裁掉了」。 */
  unavailable: boolean;
  /** 确实被服务端的保留窗口裁掉过（只有这一位配显示保留口径）。 */
  pruned: boolean;
  retention?: ScheduleHistoryRetention;
  /** 这一次读取还没落定（界面据此显示「正在读取」）。 */
  loading: boolean;
  /** 至少成功读过一页（空历史与「还没读过」由它分开）。 */
  loaded: boolean;
  /** 服务端明确说这次读不到（`schedule_not_found` / 游标失效）。 */
  code?: string;
  /** 宿主没能发起这次读取（未连接 / 没有绑定会话）。 */
  hostUnavailable?: boolean;
  /** 服务端 / 传输层的原样报错（不翻译）。 */
  error?: string;
  /**
   * 这一份记录最后一次被哪一次请求结算（请求侧的操作标识）。
   *
   * 迟到的旧页（例如「加载更早」的响应在用户刷新之后才回来）不许接进新列表：
   * reducer 按它丢弃比现有记录更早的帧。
   */
  opId?: number;
}

export const initialState: AppState = {
  connection: "connecting",
  // 语言起步值：`navigator.language`（webview 里跟随 VS Code 显示语言，与宿主
  // `readLanguage()` 的 auto 分支同源）。它只撑「首帧快照到来之前」的渲染——
  // 此前是 undefined，词典归一化落英文，自动连接期间整个界面都是英文；宿主
  // 首帧会带上权威值（`dshChat.language` 固定选择优先），到了即覆盖。
  locale: typeof navigator !== "undefined" ? navigator.language : undefined,
  messages: [],
  // 乐观回显起步为空表：宿主首帧快照会带上权威值（见 `shared/chat.ts` 的
  // `pendingMessages`），这里只是「快照还没到」时的空档
  pendingMessages: [],
  running: false,
  queueItems: [],
  attachments: [],
  draft: "",
  models: [],
  todos: [],
  subagentEntries: [],
  jobs: [],
  schedules: [],
  sessions: [],
  archivedSessions: [],
  panel: "none",
  toolbarPreferencesOpen: false,
  toolbarPreference: DEFAULT_TOOLBAR_PREFERENCE,
  fileOpenPreference: DEFAULT_FILE_OPEN_PREFERENCE,
  commands: [],
  fileRefs: { query: "", items: [], sessions: [], resolved: false, cwd: "", hostId: "" },
};

function replaceSegment(message: MessageView, segment: Segment): MessageView {
  const index = message.segments.findIndex((s) => s.id === segment.id);
  if (index < 0) return { ...message, segments: [...message.segments, segment] };
  const segments = message.segments.slice();
  segments[index] = segment;
  return { ...message, segments };
}

function appendDelta(message: MessageView, segmentId: string, delta: string): MessageView {
  const index = message.segments.findIndex((s) => s.id === segmentId);
  if (index < 0) {
    // 段落尚未建立（例如取消了再重来）：按纯文本补一个
    return {
      ...message,
      segments: [...message.segments, { kind: "text", id: segmentId, text: delta, streaming: true }],
    };
  }
  const segment = message.segments[index];
  if (segment.kind !== "text" && segment.kind !== "thinking") return message;
  const segments = message.segments.slice();
  segments[index] = { ...segment, text: segment.text + delta, streaming: true } as Segment;
  return { ...message, segments };
}

/** 去掉表里的一个键（键不在时原样返回，保住引用相等以免白重渲染）。 */
function withoutKey<T>(table: Record<string, T> | undefined, key: string): Record<string, T> | undefined {
  if (!table || !(key in table)) return table;
  const next = { ...table };
  delete next[key];
  return next;
}

function upsertMessage(messages: MessageView[], message: MessageView): MessageView[] {  const index = messages.findIndex((m) => m.id === message.id);
  if (index < 0) return [...messages, message];
  const next = messages.slice();
  next[index] = message;
  return next;
}

/** 只改动目标消息，保持其余消息引用不变。 */
function mapMessage(
  state: AppState,
  messageId: string,
  update: (message: MessageView) => MessageView,
): AppState {
  const index = state.messages.findIndex((m) => m.id === messageId);
  if (index < 0) return state;
  const next = update(state.messages[index]);
  if (next === state.messages[index]) return state;
  const messages = state.messages.slice();
  messages[index] = next;
  return { ...state, messages };
}

/**
 * 把一批完整子调用增量并入根工具；定位失败、越界或替换 id 不符时原样返回消息，
 * 不在部分校验后改动任何子项。未替换的子项与其余段落、消息都保留原引用。
 */
function mergeSubCalls(message: MessageView, frame: Extract<HostToWebview, { type: "message/subCalls" }>): MessageView {
  const segment = message.segments.find(s => s.id === frame.segmentId);
  if (segment?.kind !== "tool") return message;
  const { index, insert, subCalls: incoming } = frame;
  const current = segment.tool.subCalls ?? [];
  if (!Number.isSafeInteger(index) || index < 0 || index > current.length ||
      typeof insert !== "boolean" || !Array.isArray(incoming) || !incoming.length ||
      incoming.some(sub => typeof sub?.id !== "string" || !sub.id)) return message;
  if (!insert && incoming.some((sub, offset) => current[index + offset]?.id !== sub.id)) return message;

  const subCalls = current.slice();
  subCalls.splice(index, insert ? 0 : incoming.length, ...incoming);
  return replaceSegment(message, { ...segment, tool: { ...segment.tool, subCalls } });
}

export type Action =
  | HostToWebview
  | { type: "ui/setPanel"; panel: PanelKind }
  | { type: "ui/closeToolbarPreferences" }
  | { type: "ui/setDraft"; text: string }
  /** 界面自产的「引用到输入框」（右键菜单）：文本已经是当前语言的成品，不走 `@key`。 */
  | { type: "ui/quoteText"; text: string }
  /**
   * 用户点掉「当前选区」芯片（或发送后界面自己收起）：仅收起匹配 id 的投递。
   * App 另行把同一个 id 通知宿主；reducer 只负责界面显示。
   */
  | { type: "ui/selectionDismiss"; id: number }
  /**
   * 展开一行后台任务：铸造这一轮的观察代号并清空旧累积（见 `AppState.jobOutputs`）。
   *
   * 界面自己发而不是等宿主：`watchId` 必须**先**进状态，宿主回带的帧才有号可对
   * （`jobObserve.ts` 的守卫），所以它和 `post({type:"observeJob"})` 是同一个手势里
   * 前后脚的两件事。
   */
  | { type: "ui/jobObserve"; jobId: string; watchId: number }
  /** 收起一行（或关面板）：释放这条观察的累积；重新展开会重新锚起。 */
  | { type: "ui/jobClose"; jobId: string }
  /**
   * 请求一条自动化任务的执行记录（打开详情的记录区 / 刷新 / 加载更早）。
   *
   * 与 `ui/jobObserve` 同一个道理：界面先自己把「正在读取」置上，再发请求——
   * 等宿主回帧才动状态的话，那一段往返里详情区会显示上一次的结论（或空态）。
   * `reset` 是「这一下从第一页重读」（打开详情、刷新），据此丢掉旧游标。
   */
  | { type: "ui/scheduleHistoryRequest"; id: string; reset?: boolean; opId?: number };

/** 两路候选都要核对当前执行主机，不能只与尚未刷新的上一批候选比较。 */
function matchesFileQueryScope(state: AppState, action: Extract<Action, { type: "files/list" | "files/sessions" }>): boolean {
  if (action.hostId !== state.workingDirectoryHost?.id) return false;
  if (action.sessionId === undefined) return !state.workingDirectoryHost;
  if (action.sessionId !== state.session?.id) return false;
  return (!state.workingDirectoryHost && state.workingDirectory === undefined) || action.cwd === executionDirectory(state);
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "state": {
      // 过线帧里可选字段的「空」是 null（`shared/wire.ts`），合并时折回 undefined
      const merged = mergeWirePatch(state, action.state);
      // 换了会话（含「新建对话」）：整份快照里**没有**轨迹模型（它只在
      // `listTrajectory` 时现折，见 `shared/ipc.ts`），旧账本必须立刻丢掉——
      // 否则轨迹视图会拿上一个会话的记录充数，直到新的一帧回来。
      // 判据要「先前有会话 + id 变了」：首帧从「还没有会话」绑到 s1 时不能清，
      // 那一帧本身就是全量快照（清掉等于把随帧来的账本一起扔了）。
      const switched = state.session !== undefined && merged.session?.id !== state.session.id;
      const generationChanged =
        state.workspace?.management?.generation !== merged.workspace?.management?.generation;
      const lostManagement =
        state.panel === "workspaces" && merged.workspace?.management === undefined;
      return {
        ...merged,
        panel: lostManagement ? "none" : state.panel,
        ...(generationChanged || lostManagement
          ? { workspaceResult: undefined, workspaceManageId: undefined }
          : {}),
        ...(switched ? { trajectory: undefined } : {}),
        // 清单缓存同理：键里带会话 id，理论上不会串，但换会话后旧会话那些条目再也
        // 用不上（一张会话几十轮就是几十条），跟着一起丢掉
        ...(switched ? { changesSummaries: undefined } : {}),
        // 实时输出的累积也一样：换会话后旧任务的条目再也不会被渲染（面板读的是新
        // 会话的名册），而键是全局唯一的任务 id，留着就是一堆谁也用不上的文本
        ...(switched ? { jobOutputs: undefined } : {}),
        // 自动化任务的执行记录与结算同理：任务 id 全局唯一，换会话后旧条目再也不会
        // 被渲染（面板读的是新会话的任务清单）
        ...(switched ? { scheduleHistory: undefined } : {}),
        ...(switched ? { scheduleResult: undefined } : {}),
        ...(switched ? { scheduleLimits: undefined } : {}),
      };
    }

    case "images/scope":
      if (state.hostConnectionId === action.connectionId) return state;
      return { ...state, hostConnectionId: action.connectionId, scheduleLimits: undefined };

    case "patch": {
      const merged = mergeWirePatch(state, action.patch);
      const generationChanged =
        state.workspace?.management?.generation !== merged.workspace?.management?.generation;
      const lostManagement =
        state.panel === "workspaces" && merged.workspace?.management === undefined;
      return {
        ...merged,
        ...(lostManagement ? { panel: "none" as const } : {}),
        ...(generationChanged || lostManagement
          ? { workspaceResult: undefined, workspaceManageId: undefined }
          : {}),
      };
    }

    case "message/upsert": {
      // 流式中的助手消息可能没有 changesVersion 语义，直接整条替换
      return { ...state, messages: upsertMessage(state.messages, action.message) };
    }

    case "message/remove":
      // 整条消息消失（审批卡结算之后那条只剩空壳的助手消息）。按 id 去掉，找不到就
      // 原样返回：宿主与界面的产物版本不一致时，这一帧不该牵连别的行。
      return {
        ...state,
        messages: state.messages.filter((message) => message.id !== action.messageId),
      };

    case "messages/reset":
      return { ...state, messages: action.messages };

    case "changes/summary": {
      // 只收**当前会话**的清单：切会话瞬间在途的那一帧不能落进新会话的表里
      // （帧本身带 sessionId，就是为这一下）
      if (state.session?.id !== action.sessionId) return state;
      return {
        ...state,
        changesSummaries: {
          ...state.changesSummaries,
          [changesSummaryKey(action.sessionId, action.seq)]: action.summary,
        },
      };
    }

    case "message/append":
      return mapMessage(state, action.messageId, (m) => ({
        ...m,
        segments: [...m.segments, action.segment],
      }));

    case "message/delta":
      return mapMessage(state, action.messageId, (m) =>
        appendDelta(m, action.segmentId, action.delta),
      );

    case "message/segment":
      return mapMessage(state, action.messageId, (m) => replaceSegment(m, action.segment));

    case "message/subCalls":
      return mapMessage(state, action.messageId, (m) => mergeSubCalls(m, action));

    case "sessions":
      return { ...state, sessions: action.sessions };

    case "archivedSessions":
      return { ...state, archivedSessions: action.sessions };

    case "models":
      return { ...state, models: action.groups, model: action.current ?? state.model };

    case "todos":
      return { ...state, todos: action.todos };

    case "subagents/list":
      return { ...state, subagentEntries: action.entries };

    case "jobs/list":
      return { ...state, jobs: action.jobs };

    case "jobs/killResult":
      // 一条停止请求的结算：面板把「请求中」推进到失败 / 等名册收场（jobsKill.ts）。
      // 故意整对象替换（不按 jobId 合并）：连着两次失败的结算也要各推进一次状态机。
      return { ...state, jobKill: { jobId: action.jobId, ok: action.ok } };

    case "jobs/opened":
    case "jobs/output":
    case "jobs/observeFailed": {
      // 实时输出：三个累积口径都是纯函数（`jobObserve.ts`），**拿不到条目或代号
      // 对不上就原样返回**——帧不该让界面上冒出一个没人展开的条目（那是泄漏），
      // 也不该把另一轮观察的字节接进这一轮。
      const entry = state.jobOutputs?.[action.jobId];
      const next =
        action.type === "jobs/opened"
          ? applyObservedOpened(entry, action)
          : action.type === "jobs/output"
            ? applyObservedOutput(entry, action)
            : applyObservedFailed(entry, action);
      if (!next) return state;
      return { ...state, jobOutputs: { ...state.jobOutputs, [action.jobId]: next } };
    }

    case "schedules/history": {
      // 一条执行记录的回帧。`mode` 由**宿主**给（`replace` = 最新一页 / 刷新，
      // `append` = 加载更早的那一页）：界面不自己按「这次请求带没带游标」推断——
      // 同一时刻可能有一前一后两次请求在飞，按请求侧的记忆拼会把两页接反。
      const previous = state.scheduleHistory?.[action.id];
      // 回帧必须与**最近一次请求**的操作标识相等：更小的是迟到帧（刷新先回来、旧的
      // 「加载更早」后到），更大的在单体发号器下不可能是这次请求的答案（请求一定先于
      // 回帧登记）——两种都整帧丢掉，否则旧页会接进新列表、记录倒着长。旧宿主不回
      // `opId` 时退回按 id 收下。
      if (action.opId !== undefined && previous?.opId !== undefined && action.opId !== previous.opId) return state;
      const replacing = action.mode === "replace";
      const failed = action.error !== undefined || action.hostUnavailable === true;
      const entry: ScheduleHistoryState = {
        // 读取失败时**保留旧记录**（半个列表比一张空表更接近事实），只有成功的那一页
        // 才替换 / 追加
        records: failed
          ? (previous?.records ?? [])
          : replacing
            ? action.records
            : [...(previous?.records ?? []), ...action.records],
        nextBefore: failed ? previous?.nextBefore : action.nextBefore,
        unavailable: action.earlierRecordsUnavailable,
        pruned: action.earlierRecordsPruned,
        retention: action.retention ?? previous?.retention,
        loading: false,
        loaded: failed ? (previous?.loaded ?? false) : true,
        code: action.code,
        hostUnavailable: action.hostUnavailable,
        error: action.error,
        ...(action.opId === undefined
          ? (previous?.opId === undefined ? {} : { opId: previous.opId })
          : { opId: action.opId }),
      };
      return { ...state, scheduleHistory: { ...state.scheduleHistory, [action.id]: entry } };
    }

    case "schedules/result":
      // 每次结算都换新对象（同 `jobs/killResult`）：同一行连着两次失败也要各推进一次
      // 详情区的状态机。删除成功时顺手丢掉那条执行记录——任务已经不存在了。
      return {
        ...state,
        scheduleResult: {
          op: action.op,
          ...(action.id === undefined ? {} : { id: action.id }),
          ...(action.opId === undefined ? {} : { opId: action.opId }),
          ok: action.ok,
          ...(action.code === undefined ? {} : { code: action.code }),
        },
        ...(action.op === "delete" && action.ok && action.id !== undefined
          ? { scheduleHistory: withoutKey(state.scheduleHistory, action.id) }
          : {}),
      };

    case "schedules/limits":
      return {
        ...state,
        scheduleLimits: {
          ...(action.newSessionIntervalSeconds === undefined
            ? {}
            : { newSessionIntervalSeconds: action.newSessionIntervalSeconds }),
          ...(action.unsupported === true ? { unsupported: true } : {}),
          ...(action.error === undefined ? {} : { error: action.error }),
        },
      };

    case "trajectory": {
      // 宿主发的是一整段 JSON 字符串（不是逐键 patch）：
      // 轨迹模型里 `startedAt: null` / `timeSeconds: null` 是**有意义的空值**，
      // 而宿主→webview 的帧过一遍 JSON.stringify，值为 `undefined` 的键会被整条
      // 丢掉（见 `shared/wire.ts`）。整体过字符串就绕开了这套逐键折回语义。
      let model: TrajectoryModel | undefined;
      try {
        model = JSON.parse(action.json) as TrajectoryModel;
      } catch {
        return state;
      }
      return { ...state, trajectory: model };
    }

    case "commands/list":
      return { ...state, commands: action.commands };

    case "files/list":
      if (!matchesFileQueryScope(state, action)) return state;
      // 只换**文件**那一半：对话候选还在路上（它要扫全部会话日志，慢得多），先把
      // 上一批留在屏上——官方的 `@` 菜单就是 stale-while-revalidate
      // （`ui-input-trigger` 的 `menuReduce`：新一代替换之前，旧条目继续渲染）。
      // 这一帧也是界面认「这是哪一次查询」的锚（见下面的 `files/sessions`），
      // 以及「这一块本身已经能引用到内容」的判定落点（`resolved`，见 `shared/ipc.ts`）。
      // 旧宿主不发 `resolved`：按 `false` 收（退回「一律弹列表」的旧行为）。
      // `cwd` 同理：没有时界面显示原样的相对路径（悬停完整路径解析不了就不解析）。
      return {
        ...state,
        fileRefs: {
          ...state.fileRefs,
          sessionId: action.sessionId,
          query: action.query,
          items: action.items,
          ...(action.sessionId !== state.fileRefs.sessionId || (action.cwd ?? "") !== state.fileRefs.cwd ||
            (action.hostId ?? "") !== state.fileRefs.hostId ? { sessions: [] } : {}),
          resolved: action.resolved === true,
          cwd: action.cwd ?? "",
          hostId: action.hostId ?? "",
        },
      };

    case "files/sessions":
      // 属于**别的查询**的对话候选直接丢（敲字快时后到的那一批）：收下就会渲染出
      // 「文件是这一层的、对话是上一层筛出来的」这种混合列表。
      if (action.query !== state.fileRefs.query || !matchesFileQueryScope(state, action)) return state;
      if (action.sessionId !== undefined && (
        action.sessionId !== state.fileRefs.sessionId ||
        (action.cwd ?? "") !== state.fileRefs.cwd ||
        (action.hostId ?? "") !== state.fileRefs.hostId
      )) return state;
      return {
        ...state,
        fileRefs: { ...state.fileRefs, sessions: action.sessions },
      };

    case "ui/insertText": {
      // 同样用自增 id：连续两次插入同一段文本也要各插一次
      const previous = state.insertRequest?.id ?? 0;
      return { ...state, insertRequest: { id: previous + 1, text: action.text } };
    }

    case "ui/quoteText": {
      // 与 `ui/insertText` 同一套去重口径（见 AppState.quoteRequest）
      const previous = state.quoteRequest?.id ?? 0;
      return { ...state, quoteRequest: { id: previous + 1, text: action.text } };
    }

    case "ui/selectionContext": {
      // `null` = 宿主明确说「没有选区了」（清空值过线必须用 null，见 AGENTS.md）。
      // 已经是空的再收到清空帧就不换引用，避免无意义的重渲染。
      if (action.context !== null) return { ...state, selectionContext: action.context };
      if (state.selectionContext === undefined) return state;
      return withoutSelectionContext(state);
    }

    case "ui/selectionDismiss":
      if (state.selectionContext?.id !== action.id) return state;
      return withoutSelectionContext(state);

    case "ui/setPanel":
      if (action.panel === "workspaces" && !state.workspace?.management) return state;
      return {
        ...state,
        panel: action.panel,
        workspaceManageId: undefined,
        workspaceResult: undefined,
      };

    case "ui/openWorkspaceManage":
      if (!state.workspace?.management) return state;
      return {
        ...state,
        panel: "workspaces",
        workspaceManageId: action.workspaceId,
        workspaceResult: undefined,
      };

    case "workspace/result":
      if (state.panel !== "workspaces") return state;
      return { ...state, workspaceResult: action };

    case "ui/jobObserve": {
      // 展开：**覆盖**同 id 的旧条目（`jobObserveStart` 是空的）——上一轮的文本必须
      // 丢掉，否则新流从环头重发的字节会接在旧尾巴后面，同一段输出出现两遍
      return {
        ...state,
        jobOutputs: { ...state.jobOutputs, [action.jobId]: jobObserveStart(action.watchId) },
      };
    }

    case "ui/jobClose": {
      if (!state.jobOutputs || !(action.jobId in state.jobOutputs)) return state;
      const jobOutputs = { ...state.jobOutputs };
      delete jobOutputs[action.jobId];
      return { ...state, jobOutputs };
    }

    case "ui/scheduleHistoryRequest": {
      // 先把「正在读取」置上再发请求（见 Action 注释）。`reset` 从第一页重读：
      // 旧游标此刻已经不能用了，留着它会让「加载更早」接着一个过期的位置取。
      const previous = state.scheduleHistory?.[action.id];
      // 请求侧的操作标识**只增不减**：行重挂 / 卡片重开之后若有一个更旧的请求动作
      // 落到这里，退回去的号码会让随后到达的旧回帧被当成当前这次。
      const opId =
        action.opId === undefined
          ? previous?.opId
          : previous?.opId === undefined || action.opId > previous.opId
            ? action.opId
            : previous.opId;
      const entry: ScheduleHistoryState = action.reset === true || !previous
        ? {
            records: action.reset === true ? [] : (previous?.records ?? []),
            unavailable: false,
            pruned: false,
            loading: true,
            loaded: previous?.loaded ?? false,
            ...(opId === undefined ? {} : { opId }),
          }
        : {
            ...previous,
            loading: true,
            error: undefined,
            hostUnavailable: undefined,
            code: undefined,
            ...(opId === undefined ? {} : { opId }),
          };
      return { ...state, scheduleHistory: { ...state.scheduleHistory, [action.id]: entry } };
    }

    case "toolbar/preference":
      return { ...state, toolbarPreference: action.preference };

    case "fileOpen/preference":
      return { ...state, fileOpenPreference: action.preference };

    case "ui/openPanel":
      if (action.panel === "toolbar-preferences") {
        return state.toolbarPreferencesOpen ? state : { ...state, toolbarPreferencesOpen: true };
      }
      // 除独立模态外只认登记过的抽屉；未知值忽略。
      if (!isPanelKind(action.panel)) return state;
      if (action.panel === "workspaces") {
        if (!state.workspace?.management) return state;
        return {
          ...state,
          panel: "workspaces",
          workspaceManageId: undefined,
          workspaceResult: undefined,
        };
      }
      return {
        ...state,
        panel: action.panel,
        ...(state.panel === "workspaces"
          ? { workspaceManageId: undefined, workspaceResult: undefined }
          : {}),
      };

    case "ui/closeToolbarPreferences":
      return state.toolbarPreferencesOpen ? { ...state, toolbarPreferencesOpen: false } : state;

    case "ui/setDraft":
      return { ...state, draft: action.text };

    default:
      return state;
  }
}

/**
 * 去掉「当前选区」芯片那一帧（`undefined` = 键不存在，区别于 `null` 过线语义）。
 *
 * 浅拷贝后 delete：不用解构 rest 的写法是避开 `noUnusedLocals` 对弃用变量的
 * 纠缠——两种写法生成的对象一样，这里选不费一个标识符的那种。
 */
function withoutSelectionContext(state: AppState): AppState {
  const next = { ...state };
  delete next.selectionContext;
  return next;
}

export function useAppState() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const stableDispatch = useCallback(dispatch, [dispatch]);
  return useMemo(() => ({ state, dispatch: stableDispatch }), [state, stableDispatch]);
}
