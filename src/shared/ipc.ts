import type { AttachmentKind, ChatState, ChangesSummaryView, HistoryScope, MessageView, ModelSelectionView, ProviderGroupView, ScheduleDeliveryView, ScheduleHistoryRetention, ScheduleTimingChangeView, Segment, SessionSummaryView, TodoView } from "./chat";
import type {
  CommandView,
  FileRefView,
  JobItemView,
  SessionRefView,
  SubagentView,
  ToolCallView,
} from "./chat";
import type { ToolbarPreference, ToolbarPreferenceAction } from "./toolbarPreference";
import type {
  FileOpenChoice,
  FileOpenPreference,
  FileOpenPreferenceAction,
  FileOpenPrompt,
  OpenWith,
} from "./fileOpen";
import type { SessionSearchArchived, SessionSearchResultFrame } from "./sessionSearch";
import type { FileLinkInfo } from "./fileLinkInfo";

/**
 * 宿主 ↔ webview 消息协议。
 *
 * 宿主持有权威状态；webview 只是一面镜子，通过增量帧更新（避免每来一个
 * token 就重发整棵消息树）。
 */

/**
 * 过线后的状态形状。
 *
 * 宿主发帧前会把「清空」表达成 `null`（`shared/wire.ts`：VS Code 的 webview
 * 消息走 `JSON.stringify`，`undefined` 值的键会被丢掉），所以界面上必须接受
 * `null` 并在合并时把它折回「这个键不存在」。
 */
export type WirePatch = { [K in keyof ChatState]?: ChatState[K] | null };
export type WireState = { [K in keyof ChatState]: ChatState[K] | null };

/**
 * 一条 `workspace/changes` 清单里某个文件的坐标。
 *
 * `openFile` 带上它时，宿主优先打开**本轮快照**的对比（`/api/changes.diff`）；
 * 拿不到时按执行世界普通打开，不回退本机 Git。`index` 是 Host 清单里的**原始下标**（折叠只
 * 影响界面铺几行，不重排服务端的 `files`），`turn` 只用于对比窗口的标题。
 */
export interface ChangeCoordinates {
  /** 宣告本轮改动的事件 seq。 */
  seq: number;
  /** 文件在 `files` 里的下标。 */
  index: number;
  /** 被汇总的轮号（标题里的「第 N 轮」）。 */
  turn: number;
}

/** 唯一允许 webview 直接调用的 VS Code 命令；宿主失联时仍须能由用户发起。 */
export const RELOAD_WINDOW_COMMAND = "workbench.action.reloadWindow";

/**
 * 输入框「编辑器当前选区」芯片的一帧（`ui/selectionContext` 的载荷）。
 *
 * 由宿主按**目标窗口的会话执行目录**算出（评审 2026-11-24 第 1、5 条），界面只负责
 * 展示并在发送时把 `token` 和投递 `id` 分笔传回（宿主在命令识别之后自己拼接，见
 * `send` 帧的 `autoReference` / `autoReferenceId`）：
 * - `token`：**显示与发送共用同一个值**（评审 2026-11-24 设计建议），单行、带空格的
 *   路径都按实际发送形态（`@src/a.ts#L12`、`@"my file.txt#L12-L40"`）；
 * - `preview`：选区原文预览（已截断、归一换行），芯片悬停时看，原文不翻译。
 */
export interface SelectionContextView {
  /** 宿主为选区投递生成的标识：不同对话或不同投递即使 token 一样也不能混用。 */
  id: number;
  /** 发送时附带的 `@` 引用 token，也是芯片上显示的那串（整文件 `@src/a.ts` / 选区带行号）。 */
  token: string;
  /** 选区原文预览（悬停显示；空串 = 选区只有空白），原文不翻译。 */
  preview: string;
}

export type HostToWebview =
  | import("./workspaceManagement").WorkspaceResult
  | import("./mediaFeatures").MediaFrame
  /** 只投递给发起打开的视图；null 撤回未完成的选择。 */
  | { type: "ui/fileOpenPrompt"; prompt: FileOpenPrompt | null }
  /** webview 通信探测的回执，不进入会话状态。 */
  | { type: "view/pong"; id: number }
  /** 首次连接时的一次性全量快照。 */
  | { type: "state"; state: WireState }
  /** 状态中非消息字段的局部更新。 */
  | { type: "patch"; patch: WirePatch }
  /** 新增或整体替换一条消息。 */
  | { type: "message/upsert"; message: MessageView }
  /**
   * 把一条消息从列表里去掉（`messageId` 不存在时是空操作）。
   *
   * 目前唯一的发射点是审批卡结算（`SessionAdapter.dropApprovalCard`）：审批卡常常
   * **独占一条助手消息**（宿主为它新建的那条），摘掉那一段之后整条消息就什么都不剩了，
   * 留着会在界面上留一行空行。不走 `messages/reset` 整份重发：那会让界面把整个消息
   * 列表重渲染一遍（列表没有虚拟滚动），而这件事每次审批只发生一次、只涉及一条消息。
   */
  | { type: "message/remove"; messageId: string }
  /** 整体替换消息列表（切换会话、回放历史）。 */
  | { type: "messages/reset"; messages: MessageView[] }
  /** 在消息尾部追加一个段落。 */
  | { type: "message/append"; messageId: string; segment: Segment }
  /** 追加流式文本（text / thinking 段落）。 */
  | { type: "message/delta"; messageId: string; segmentId: string; delta: string }
  /** 整体替换某个段落（工具状态变化、审批结果等）。 */
  | { type: "message/segment"; messageId: string; segment: Segment }
  /**
   * 程序执行清单的连续增量。index 为先序清单中的零基位置；新增时可连同刚挂接的
   * 后代一起插入，更新时按原位置等长替换同 ID 的完整子项，不合并可选字段。
   */
  | { type: "message/subCalls"; messageId: string; segmentId: string; index: number; insert: boolean; subCalls: ToolCallView[] }
  /** 会话列表（历史抽屉）。 */
  | { type: "sessions"; sessions: SessionSummaryView[] }
  /**
   * 一条 `workspace/changes` 宣告的改动清单（`/api/changes.summary` 的结果）。
   *
   * `summary: null` = Host **明确说没有**这份清单（404：Host 重启过、Session 已
   * 释放）。它必须与「还没问过」区分开，所以走独立帧而不是 `patch`——`patch` 里
   * `null` 的语义是「清空这个键」（见 `shared/wire.ts`），界面就再也分不出
   * 「问过了、没有」与「还没问」了。
   */
  | { type: "changes/summary"; sessionId: string; seq: number; summary: ChangesSummaryView | null }
  /** 归档会话列表（历史抽屉的归档视图）。 */
  | { type: "archivedSessions"; sessions: SessionSummaryView[] }
  /** 模型目录。 */
  | { type: "models"; groups: ProviderGroupView[]; current?: ModelSelectionView }
  /** 待办清单。 */
  | { type: "todos"; todos: TodoView[] }
  /** 子代理目录（标题旁导航的清单）。 */
  | { type: "subagents/list"; entries: SubagentView[] }
  /** 后台任务清单（任务面板）。 */
  | { type: "jobs/list"; jobs: JobItemView[] }
  /**
   * 一条停止请求的结算（`killJob` 的回帧）。
   *
   * `ok: true` = 服务端受理了（`requested` / `already-finished`）——界面停在
   * 「请求中」，行状态由名册帧推成 `stopping` / `killed` 后自然收场；
   * `ok: false` = 请求没被受理（没连接、没绑定会话、404 / `job/not-found` 等），
   * 界面亮一小段「停止失败」。**每次结算都要发**，连失败也一样——它是界面
   * 唯一能用来结束「请求中」的信号。
   */
  | { type: "jobs/killResult"; jobId: string; ok: boolean }
  /**
   * 一条后台任务的实时输出**观察流已开**（`job/follow` 的 `opened` 锚点）。
   *
   * `from` 是第一条输出帧的起点、`earliest` 是环里最旧的保留字节：界面用这一对
   * 判「要看的开头是不是已经被淘汰」（`from < earliest`，或第一次观察就直接锚在
   * `from > 0`），判据在 `webview/jobObserve.ts`。
   */
  | { type: "jobs/opened"; jobId: string; watchId: number; from: number; earliest: number }
  /**
   * 一段实时输出（服务端已合并过的批次，不是逐字节）。
   *
   * `gapBefore` 是宿主折算好的「这段之前丢过字节」：服务端的 `lossy` 与
   * 任一 chunk 自己的 `gapBefore` 对界面是同一件事，折算在 `dsh/jobView.ts`。
   */
  | { type: "jobs/output"; jobId: string; watchId: number; text: string; gapBefore: boolean }
  /**
   * 观察流**终态失败**（流被服务端拒绝、连接已断且不再重开、宿主没能开流）。
   *
   * `detail` 缺席 = 宿主连流都没能开（没连接 / 没有绑定会话），界面显示一句
   * 概括文案；给了 `detail` 就是服务端 / 传输层的原样报错，界面套模板显示、
   * **不翻译**（模型与服务端的原始报错一律原样露出）。
   */
  | { type: "jobs/observeFailed"; jobId: string; watchId: number; detail?: string }
  /**
   * 一页自动化任务的**执行记录**（`schedule/history`，`Schedules.tsx` 的详情消费）。
   *
   * `mode` 由**宿主**决定（它知道这一帧是回应哪一次请求）：`replace` = 这一帧是
   * 最新一页（打开详情 / 刷新），`append` = 这是「加载更早」追加的一页。界面不自己
   * 推断——同一时刻可能有一前一后两次请求在飞，按请求侧的记忆拼会把两页接反。
   *
   * 三种「没有记录」必须分开（与 `scheduleView.ts` 的读取口径一致）：
   * - `hostUnavailable: true` = 宿主**连问都没能问出去**（未连接 / 没有绑定会话）；
   * - `code` 给了 = 服务端明确说这次读不到（`schedule_not_found` / 游标失效）；
   * - `error` 给了 = **这次没拿到**（连接、传输、服务端错误），界面保留旧记录并给重试；
   * - 三者都没有且 `records` 为空 = 成功读到的空历史。
   *
   * `unavailable` 与 `pruned` 也是两件事：前者是「更早的可能没有」（旧记录没有指令
   * 快照），后者才是「确实被裁掉过」——只有后者配显示保留口径。
   */
  | {
      type: "schedules/history";
      id: string;
      opId?: number;
      mode: "replace" | "append";
      records: ScheduleDeliveryView[];
      nextBefore?: string;
      earlierRecordsUnavailable: boolean;
      earlierRecordsPruned: boolean;
      retention?: ScheduleHistoryRetention;
      code?: string;
      /** 服务端 / 传输层的原样报错（不翻译）。 */
      error?: string;
      /** 宿主没能发起这次读取（未连接 / 没有绑定会话）。 */
      hostUnavailable?: boolean;
    }
  /**
   * 一次自动化任务变更的结算（更新 / 删除 / 创建 / 立即执行 / 暂停恢复）。
   *
   * 与 `jobs/killResult` 同一条纪律：**每次请求都要回一帧**（连失败也一样），
   * 界面的「保存中 / 正在投递」只认它收场。`ok: false` 时 `code` 是服务端的稳定
   * 错误码（`schedule_conflict` / `schedule_ended` / `schedule_execution_pending` /
   * `invalid_rule` / …），文案由界面按语言给。
   *
   * `opId` 是界面在请求里带的**操作标识**（同一次面板里的自增号），宿主原样回显：
   * 迟到的帧可能属于已经翻篇的那次操作（用户换了行、换了会话、连了另一台服务端），
   * 界面按它决定「这一帧还算不算当前这件事」。旧宿主不发这一位时按 `undefined` 处理。
   */
  | {
      type: "schedules/result";
      op: "update" | "delete" | "create" | "run" | "active";
      /** 创建还没有 id（服务端生成了它才回帧）；其余操作必带。 */
      id?: string;
      opId?: number;
      ok: boolean;
      code?: string;
    }
  /**
   * 投递限制（`schedule/deliveryLimits` 的零形参只读读取，按需拉取）。
   *
   * 只有 `target.kind === 'new'`（每次新建会话）受这条间隔约束；`unknown: true` = 这个
   * 服务端没有该端点（旧代），界面不显示这行说明，也不把它当成读取失败。
   */
  | {
      type: "schedules/limits";
      newSessionIntervalSeconds?: number;
      /** 旧代没有这个端点（明确证据），区别于 `error`（这次没拿到）。 */
      unsupported?: boolean;
      /** 这次没拿到（连接 / 传输 / 服务端错误）；`undefined` 的两个时间都无从显示。 */
      error?: string;
    }
  /** 斜杠命令目录（输入框输入 / 时弹出）。 */
  | { type: "commands/list"; commands: CommandView[] }
  /**
   * `@` 候选的**文件那一半**（输入框输入 @ 时弹出）。
   *
   * 与对话候选分成两条帧，因为两个源在服务端的成本差三个数量级：文件那一半是
   * 一次 `readdir`（本机实测 0.1ms），对话候选要扫**全部**会话日志
   * （`sessionReferenceResolver/candidates` → `sessionQuery.listSessions` →
   * 逐个会话 stat + 读头部，本机 339 条会话实测 130ms 以上）。合成一条帧就是
   * 「切进一个只有几个文件的目录，却要等一次全语料扫描」——用户报的
   * 「@ 列表切换目录感觉慢」正是它。官方的 `@` 源同样是两个 source 各自结算
   * （`dsh-client-ui-input-trigger` 的 `source-settled`），界面按同一口径合并。
   *
   * `resolved` 是**这一块自己**的状态，不是这次查询的结果：`true` = 光标所在那个 `@`
   * 块本身已经是一条能引用到内容的引用（路径在盘上 / 对话引用指向的会话还在），于是
   * 界面整块不弹列表、宿主也不去查（`items` 必为空表）。判据见
   * `controller.mentionResolves`，用户 2026-10-11 口径：**已经能引用到内容就不弹，
   * 否则就要弹**。浏览入口（裸 `@`、以 `/` 或 `\` 结尾的路径）恒为 `false`——那种形态
   * 的意思就是「进去看这一层」。缺省（旧宿主不发这一位）按 `false` 处理，退回
   * 「一律弹列表」的旧行为。
   *
   * `sessionId` 与 `cwd` 是这次查询的归属与**执行目录**（服务器列候选的根）：界面拿它把候选路径与
   * 自己合成的「上一层」行解析成完整绝对路径，做悬停标题（见 `webview/pathDisplay.ts`
   * 的 `resolveDisplayPath`）。没有会话工作目录时整位不出现，界面退回显示原样的相对
   * 路径。
   */
  | { type: "files/list"; query: string; items: FileRefView[]; resolved?: boolean; cwd?: string; sessionId?: string; hostId?: string }
  /**
   * `@` 候选的**对话那一半**（`sessionReferenceResolver/candidates`）。
   *
   * `query` 说明这一批候选**属于哪一次查询**：界面只收与当前文件列表同属一次查询的
   * 那一批，晚到的旧批次直接丢——否则会渲染出「文件是这一层的、对话是上一层筛出来的」
   * （宿主侧更早就作废了旧查询，见 `controller.queryFiles` 的作废口径）。
   */
  | { type: "files/sessions"; query: string; sessions: SessionRefView[]; cwd?: string; sessionId?: string; hostId?: string }
  /** 执行世界连接换代；页面就绪时补发，断开时明确发 null。 */
  | { type: "images/scope"; connectionId: string | null }
  /**
   * 正文里本地图片引用的解析结果（`resolveImages` 的回帧）。
   *
   * 键是**引用原文**（`out/chart.png` 这样），值是 data URL；读不到的不在表里。
   * 请求号、连接与会话原样回带：换范围时界面结算旧请求并清缓存，迟到帧不能
   * 按同名路径写进新范围（同一会话在另一条连接里也属于另一套执行世界）。
   */
  | { type: "images/resolved"; requestId: number; connectionId: string | null; sessionId: string; urls: Record<string, string> }
  /**
   * 文件链接悬停用的目标信息（`resolveFileLinks` 的回帧）。
   *
   * 键是正文里的原始路径拼写，值由宿主按该窗口会话的执行世界解析并 stat 得出。
   * 请求号、连接与会话原样回带；界面按范围缓存，换范围时作废旧请求。
   */
  | {
      type: "fileLinks/resolved";
      requestId: number;
      connectionId: string | null;
      sessionId: string;
      items: Record<string, FileLinkInfo>;
    }
  /**
   * 把一段文本插到输入框的**光标处**（不是替换整个草稿）。
   *
   * 用途：最后兜底——选了读不出来的文件、或模型不收图片时，把
   * `"C:\path"` 这样带引号的路径放进用户正在写的话里，而不是塞成附件芯片。
   * （目录不走这里：目录是 `@dir/` 引用芯片。）
   */
  | { type: "ui/insertText"; text: string }
  /**
   * 编辑器「当前选区」芯片（`dshChat.autoSelection`）。
   *
   * 宿主只投递给**最近活动的窗口**（评审 2026-11-24 第 1 条：芯片反映编辑器状态，
   * 但后台窗口不该重新显示同一引用；切换目标清除旧选区，不转交给新对话）；
   * `context: null` 表示撤下芯片。与 `ui/insertText`（把 token 写进草稿）互补：
   * 这条链**完全不碰草稿**，界面只在发送时把引用及投递标识与正文分笔传回。
   */
  | { type: "ui/selectionContext"; context: SelectionContextView | null }
  /**
   * 轨迹账本（宿主折叠后下发）。
   *
   * 整段 **JSON 字符串**而不是结构化对象：轨迹模型里 `startedAt: null` /
   * `timeSeconds: null` 是有意义的空值，而宿主→webview 的帧过 `JSON.stringify`
   * 时会**丢掉值为 `undefined` 的键**（见 `shared/wire.ts`）。整体过字符串就绕开了
   * 逐键折回那套语义，也不必在 `wire.ts` 里逐个登记轨迹字段。
   */
  | { type: "trajectory"; json: string }
  /**
   * 轨迹「Result」页选中的工具结果（`toolResults/watch` 的一帧）。
   *
   * **不是** `patch`：它只服务当前选中结果这一格，不能进会话状态机（`ChatState`），
   * 否则切会话 / 重连时会被当成一份要持久化的状态。`available:false` 是**清空值**的
   * 唯一表达；`available:true` 必须带 `value`，其中 `null` / `false` / `0` / `""` /
   * 空对象都是**有效结果**，不能用 `undefined` 或 truthiness 判空。
   */
  | TrajectoryResultFrame
  /** 与会话无关的底栏显示偏好，由宿主初始化和同步。 */
  | { type: "toolbar/preference"; preference: ToolbarPreference }
  /**
   * 文件打开偏好（启用类型、已记住方式与当前平台可用方式）。
   *
   * 宿主在 `ready` 与打开特殊配置面板时下发；动作成功后广播所有视图，失败或无效动作
   * 只向发起视图回发权威值。
   */
  | { type: "fileOpen/preference"; preference: FileOpenPreference }
  /** 让界面打开某个右侧抽屉（命令面板入口用，如「DSH: 历史对话」）。 */
  | { type: "ui/openPanel"; panel: string }
  /** 仅首次打开时发送；已有工作区抽屉时宿主直接聚焦其所在视图。 */
  | { type: "ui/openWorkspaceManage"; workspaceId?: string }
  /**
   * 历史抽屉的全文搜索结果（专用帧，不进 `ChatState`）。
   * 宿主已按窗口当前权威范围与归档筛选；`searchId` 只认当前那一条。
   */
  | SessionSearchResultFrame;

/**
 * 一帧选中的工具结果。
 *
 * `value` 只在 `available:true` 时出现；`available:false` 表示「当前不可用 / 已释放」，
 * 不携带值（避免用 `undefined` 表达清空——过线时会被 JSON 丢掉）。
 */
export interface TrajectoryResultFrame {
  type: "trajectory/result";
  seq: number;
  watchId: number;
  available: boolean;
  value?: unknown;
}

/** 同一扩展宿主内按面板种类分别定位已打开的聊天视图。 */
export type SharedPanel = "workspaces" | "toolbar-preferences";

export type WebviewToHost =
  | import("./workspaceManagement").WorkspaceRequest
  | import("./mediaFeatures").MediaRequest
  /** 只探测这张页面到扩展宿主的消息通道，不触发连接或会话动作。 */
  | { type: "view/ping"; id: number }
  /** 用户实际操作本窗口：仅视图宿主消费，不进入控制器的消息分派。 */
  | { type: "view/activity" }
  /** webview 加载完成，请求首帧状态。 */
  | { type: "ready" }
  /** 申请修改底栏显示偏好；宿主按当前偏好应用动作，不接受整份覆盖。 */
  | { type: "toolbar/change"; action: ToolbarPreferenceAction }
  /**
   * 申请修改文件打开偏好；宿主逐字段验形状后按当前权威状态应用动作，不接受整份覆盖。
   * 成功才广播，失败或无效动作只回发权威帧。
   */
  | { type: "fileOpen/change"; action: FileOpenPreferenceAction }
  | { type: "panel/open"; panel: "workspaces"; workspaceId?: string }
  | { type: "panel/open"; panel: "toolbar-preferences" }
  | { type: "panel/closed"; panel: SharedPanel }
  /** 在 VS Code 设置中打开本扩展的配置页（固定命令，界面不传命令名）。 */
  | { type: "openExtensionSettings" }
  /**
   * 打开 DSH 控制面板（固定命令 `dshChat.showControlPanel`，界面不传命令名）。
   *
   * 旧版这里只有「显示诊断信息」（`showDiagnostics`）：诊断已并入控制面板的
   * 诊断区，菜单入口也由独立的「诊断信息」改为「DSH 控制面板」。诊断命令仍保留，
   * 由命令面板聚焦面板的诊断区（不再经聊天 webview 发帧）。
   */
  | { type: "showControlPanel" }
  /**
   * 确认一条消息通知（用户明确知悉，不表示问题已解决）。
   *
   * `count` 是界面**当时**渲染出来的发生次数：宿主只用它判断这次点击看到的是不是
   * 最新那一份（见 `dsh/notificationQueue.ts` 的 `acknowledge`），界面不自己改本地
   * 列表——确认后由宿主的镜像帧同步到所有视图。
   */
  | { type: "acknowledgeNotification"; id: string; count: number }
  /**
   * 界面本地复制图片失败（`webview/imageClipboard.ts`）：唯一的入队入口。
   *
   * - `sessionId` 是**复制动作发起那一刻**这个窗口绑定的会话（未绑定为空）；宿主校验
   *   它与窗口此刻的绑定一致才入队——复制是耗时动作，发起后用户可能已经切走。
   *   （`requestId` 则是在这次复制**失败落定、即将 post 那一刻**递增，手势时只捕获归属。）
   * - `requestId` 是这个 webview 里单调递增的**请求号**（每次真实失败 +1）。宿主按
   *   「每窗口水位」拒绝重复投递（同一号第二次到达是空操作），与 durable `seq` 的
   *   水位互不相干。界面页面重建时它从头开始，宿主在 `ready` 时清掉水位。
   */
  | { type: "reportImageCopyFailure"; sessionId?: string; requestId: number }
  /**
   * 发送一条消息。
   *
   * `gesture` 是**手势**，不是模式（官方 `ComposerSubmitGesture`）：
   * - 缺省 / `"enter"`：主发送按钮与回车（同一个手势）；
   * - `"accelerated"`：Cmd/Ctrl+Enter，以及按住 Cmd/Ctrl 点主发送按钮
   *   （按钮与键盘同一条判据：按事件当下的修饰键）。
   *
   * 两者最终发到服务端的 `session/prompt.mode` 由宿主按
   * `ui-conversation.busyEnter` + 是否正在运行解析（官方 `resolveSubmitMode`：
   * 运行中主手势用设置值、加速手势用**相反**值；空闲恒 queue）。
   * 界面不自己算——它不知道「发出去的那一刻 agent 还在不在跑」。
   *
   * **不带附件**：草稿附件的权威是宿主账本（界面那份只是它的投影），发送时宿主按
   * 窗口键取账本里那一份。以前这里回传整份 `Attachment[]`，而图片附件带着完整的
   * `dataUrl`——同一串 base64 于是要从 webview 再走一趟单程（几 MB，2026-10-13）。
   *
   * `autoReference` 是「编辑器当前选区」芯片的引用 token，与正文**分两笔过线**
   * （评审 2026-11-24 第 3 条）：宿主先按命令目录识别 `/xxx`，只给普通消息附加——
   * 引用先拼进正文会让 `/compact` 判不成命令、给带参数的命令多塞一份引用文本。
   */
  | { type: "send"; text: string; gesture?: "enter" | "accelerated"; autoReference?: string; autoReferenceId?: number }
  /**
   * 用户点掉了「当前选区」芯片（或发送后界面收起）：通知宿主撤下并记住「用户已
   * 收起」（评审 2026-11-24 第 2 条）。只撤下 `id` 对应的那次投递，不能撤掉后来的新选区。
   */
  | { type: "selectionContextDismiss"; id: number }
  /**
   * **撤回**一条发送失败的回显：把那一行删掉。
   *
   * 不把正文塞回输入框（用户 2026-09-25 口径）：失败的那条消息**留在原地**，
   * 要重发就点它旁边的「重发」。
   */
  | { type: "retractPending"; requestId: string }
  /**
   * **重发**一条发送失败的回显：先撤回（删掉那一行），再按普通发送重走一遍。
   *
   * 这是失败消息唯一的再发路径——它不在会话内容里（宿主账本之外没有任何地方引用它），
   * 所以「后续会话继续」永远不会把它带上。连点两次是安全的：第二下找不到那条回显，
   * 宿主直接不做。
   */
  | { type: "resendPending"; requestId: string }
  /** 停止当前生成。 */
  | { type: "stop" }
  /** 取消一条排队中（尚未发送）的消息。 */
  | { type: "queueRemove"; id: string }
  /** 把一条排队中（尚未发送）的消息取回输入框重新编辑。 */
  | { type: "queueEdit"; id: string }
  /**
   * 把一条**排队中**的消息改成插话发送（`session/updateQueue` + `{kind:'steer'}`）。
   *
   * 与 `send` 的 `mode:"steer"` 不是一回事：那条是「新消息直接以 steer 投递」，
   * 这条是把**已经在队列里**的那一条改成插话。服务端要求 agent 正在运行，
   * 否则回 `session/steer-unavailable`（官方把它当静默 no-op）。
   */
  | { type: "queueSteer"; id: string }
  /**
   * 空闲时手动续发服务端已有的排队消息（`session/resumeQueue`）。
   *
   * 不提交新消息、不摘队列、不清草稿与附件；宿主只在已确认的新代连接、空闲、队列
   * 非空且不是只读子代理时执行。已在续发中重复点击是空操作。
   */
  | { type: "queueResume"; sessionId: string }
  /** 新建会话。 */
  | { type: "newSession" }
  /**
   * 更改**新会话的工作目录**（空态页那一行，只在 VS Code 没有打开文件夹时可用）。
   *
   * 宿主打开目录选择器；选定后这个目录成为新会话的 cwd——已绑定的那个空白会话
   * 会在新目录里**重建**（会话 header 的 cwd 是创建事实，改不了）。
   */
  | { type: "pickWorkspace" }
  /**
   * 多根工作区里把**新会话的根目录**换成 `path`（输入栏目录胶囊，只在空会话时有效）。
   * `path` 必须是当前工作区的根目录之一，宿主逐个核对。
   */
  | { type: "switchRoot"; path: string; workspaceId?: string }
  /**
   * 「选择其他文件夹…」：宿主打开目录选择器，选中的目录（可以不在工作区里）成为新会话的落脚点
   * （只对空会话有效；不注册成服务端工作区，重载窗口后失效）。
   */
  | { type: "pickOtherRoot" }
  /**
   * 切换本窗口历史抽屉的只读视图范围（`HistoryScope`）。
   *
   * 只改这个窗口看哪一段历史：不注册服务端工作区、不建 / 不换会话、不改新会话默认目录，
   * 也不影响其他窗口。宿主逐字段校验；无效或目标已经不可用的范围整条拒绝。
   */
  | { type: "historyScope"; scope: HistoryScope }
  /**
   * 开始一次历史全文搜索（`session/searchStream`）。`searchId` 由界面单调铸造，
   * 新号会取消本窗口上一条；宿主按窗口的 `history` 权威范围 / 归档过滤后才回帧。
   */
  | { type: "searchSessions"; searchId: number; query: string; archived: SessionSearchArchived }
  /** 续下一页（`expanded` + `seen` + `continuation` 由宿主累积与拼装）。 */
  | { type: "moreSearchSessions"; searchId: number }
  /** 取消本窗口那条搜索（换词 / 关抽屉）；旧号不能取消新搜索。 */
  | { type: "cancelSearch"; searchId: number }
  /** 选择只作用于打开菜单时的会话；null 表示尚未绑定会话。 */
  | { type: "setAgentPreset"; id: string; sessionId: string | null }
  /** 切换到某个会话。 */
  | {
      type: "openSession";
      sessionId: string;
      /**
       * 会话是**子代理**时的地址：子代理不进会话列表、只能用子代理地址打开
       * （`session/follow` 的 subagent 地址是鉴权的一部分）。面包屑返回父会话、
       * 切到兄弟子代理、以及恢复路径都带它；普通会话没有这个字段。
       */
      subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" };
    }
  /** 请求会话列表。 */
  | { type: "listSessions" }
  /**
   * 请求轨迹账本（宿主折好之后回一帧 `trajectory`）。
   *
   * 按需请求而不是每个事件都推：账本能到几百行，流式期间每帧重算再整份下发
   * 是白烧。面板打开时请求一次，之后「一轮结束」时再请求一次（见 App 的接线）。
   */
  | { type: "listTrajectory" }
  /**
   * 订阅当前选中结果的**实时值**（`toolResults/watch`）。
   *
   * 只服务轨迹的 Result 页；`watchId` 是界面在本页生命周期内单调递增的观察号，宿主
   * 原样回带。宿主的每视图只保留**一个**观察：同一视图再发一次就是换观察，旧流立即
   * 释放；迟到的旧 `watchId` 帧不许覆盖新观察。
   *
   * 不带 `sessionId`：宿主从**该视图当前绑定的会话**取；未绑定 / 已切走时回
   * `available:false`，不会把旧会话的观察挂到新会话上。
   */
  | { type: "watchTrajectoryResult"; seq: number; watchId: number }
  /** 释放一次结果观察（关闭 Result 页 / 组件卸载）。旧 `watchId` 是空操作。 */
  | { type: "unwatchTrajectoryResult"; watchId: number }
  /** 归档会话（服务端 workspace/archiveSession：从工作区分组移出，可再找回）。 */
  | { type: "archiveSession"; sessionId: string }
  /**
   * 批量归档选中的会话。宿主在选中集恰好覆盖同一工作区的全部未归档会话时走
   * `workspace/archiveAllSessions`（一次落盘），其余情况逐条 `workspace/archiveSession`。
   */
  | { type: "archiveSessions"; sessionIds: string[] }
  /** 恢复归档会话（服务端 workspace/unarchiveSession：移回工作区分组）。 */
  | { type: "unarchiveSession"; sessionId: string }
  /**
   * 批量恢复归档：宿主对选中项逐条调用 `workspace/unarchiveSession`，
   * 收齐整批后统一重发列表并合并兜底刷新。
   */
  | { type: "unarchiveSessions"; sessionIds: string[] }
  /** 用户确认删除；由宿主按当前连接能力决定删除路径。 */
  | { type: "deleteSession"; sessionId: string }
  /**
   * 加载更早的历史（`session/events`，旧服务端回退 `session/page`）。
   *
   * **两档语义**（与官方 `loadOlder` / `loadThrough` 同构，判据在宿主侧）：
   * - 不带 `targetSeq`：单页档，取一页就停——会话页与轨迹视图的「加载更早」按钮；
   * - 带 `targetSeq`：到目标档，循环取到窗口覆盖该 seq 为止——轮次横条上那些
   *   「未加载」的刻点，取完再落位到那一轮。
   */
  | { type: "loadMore"; targetSeq?: number }
  /** 切换模型 / 思考深度。 */
  | { type: "setModel"; provider: string; model: string; reasoningEffort?: string }
  /** Ctrl + 滚轮缩放界面：走几步字号（正 = 放大，每步 1px），宿主算出新值并保存。 */
  | { type: "zoomFontSize"; steps: number }
  /** 切换权限模式。 */
  | { type: "setPermission"; permission: string }
  /**
   * 目标条操作（官方 `GoalBar` 的 `goals/pause|resume|clear|edit` Remote）。
   *
   * 不走 `/goal` 命令通道：命令会在对话里留下 `command/run` 节点，而官方这些按钮
   * 只改目标、不产生聊天记录。`ref` 是目标当前的 `{id, revision}`，用于服务端 CAS。
   */
  | {
      type: "goalAction";
      action: "pause" | "resume" | "clear" | "edit";
      ref: { id: string; revision: number };
      objective?: string;
    }
  /**
   * 执行一条斜杠命令（`commands/execute`）。
   *
   * 界面里的「按钮化命令」（进入 / 退出计划模式）走这里，不走会话 prompt：
   * `/plan` 这类命令**必须**经命令通道，把它拼进消息正文服务端不认（实测见
   * `scripts/planCommandProbe.ts`）。权限切换由宿主的 `setPermission` 走这里；
   * 目标条操作改走 `goalAction` 的目标 Remote，不写 `/goal` 命令节点。
   */
  | { type: "runCommand"; line: string }
  /** 审批工具调用。 */
  | { type: "answerApproval"; requestId: string; approved: boolean; always?: boolean }
  /** 回答模型提问。 */
  | { type: "answerQuestion"; requestId: string; answers: { id: string; selected: string[]; custom?: string }[] }
  /**
   * **撤回**一次还在等的提问（用户主动关掉，不是回答）。
   *
   * 服务端的编码是 `rejected` + `UserQuestionError`/`ASK_CANCELLED`
   * （`dsh-api-gateway` 的 `parseRemoteEventRejection` 只认这三个键），
   * 与「答完了」是两种结算——`exit_plan_mode` 的「去聊天里说」正走这条：
   * 它让等待方带着「用户想直接说话」的语义收场，而不是收到一份答案。
   */
  | { type: "cancelQuestion"; requestId: string }
  /** 选择文件 / 文件夹加入上下文（图片按图片发送，其余文件上传，目录做引用）。 */
  | { type: "addFiles" }
  /**
   * 拖放 / 粘贴进来的文件。**只有字节和文件名，没有路径**——这是 webview 的能力边界，
   * 不是偷懒：VS Code 不把拖拽的资源注入 webview 的 `DataTransfer`
   * （既没有 `ResourceURLs`，也没有 `text/uri-list`），而 `File.path` 自 Electron 32
   * 起已被移除（本机 VS Code 用 Electron 42），webview 侧的 `window.vscode` 也只有
   * `acquireVsCodeApi`、拿不到 `webUtils.getPathForFile`。字节因此是**唯一**通道
   * （粘贴这条路为什么也走字节、以及 `Ctrl+V` 在桌面版是怎么被 VS Code 接管又补发的，
   * 见 `webview/attachIntake.ts` 的文件头）。
   *
   * `base64` 而不是 `Uint8Array`：webview → 宿主的消息不保证是结构化克隆
   * （`Uint8Array` 过一遍 JSON 会烂成 `{"0":…}`），base64 在两种序列化下都对。
   * 代价是 4/3 体积，所以调用方在**读字节之前**先按 `ATTACH_BYTES_LIMIT` 拦掉超大文件。
   *
   * `unreadable` / `tooLarge` 是这一批里**没进来**的名字：目录（`File` 读字节会抛
   * IO 错误）/ 0 字节 / 超限文件。宿主据此明确提示，而不是静默丢弃——提示文案按
   * `source` 分「拖放 / 粘贴」两套措辞（只影响措辞，准入判据完全相同）。
   *
   * **拖放不支持文件夹**：VS Code 不把 OS 路径交给 webview（pre 脚本只转发
   * `shiftKey`、宿主只切换 iframe 的 `pointer-events`、Electron 32+ 又移除了
   * `File.path`），所以拖进来的目录只能落成 `unreadable`。粘贴那条路另有宿主侧的
   * 系统剪贴板真路径（`dsh/clipboardPaths.ts`），目录在那里才成得了 `@dir/` 引用。
   *
   * `mimeType` 是浏览器声明的类型（`File.type`）：宿主**优先**按它判图片（官方
   * 同样按 MIME 判定，见 `dsh/attachments.ts` 的 `imageMediaTypeForEntry`），
   * 拿不到（旧帧 / 空串）才退回文件名后缀。
   *
   * `source` 缺省当 `"drop"`（旧帧只有拖放这一条路）。
   */
  | {
      type: "attachBytes";
      source?: "drop" | "paste";
      files: { name: string; mimeType?: string; base64: string }[];
      unreadable: string[];
      tooLarge: string[];
    }
  /** 重传一个上传失败的文件附件。 */
  | { type: "retryUpload"; id: string }
  /**
   * 从某条助手消息**创建分支**：以该轮为界开一个新会话，原会话不动。
   *
   * `messageId` 是视图里的消息 id（`a:<turn>`），宿主换算出 `atSeq` 边界——
   * 契约要求是 `turn/end` 的 seq（在开放轮里锚定会被拒绝，而不是往前裁剪）。
   */
  | { type: "branchFrom"; messageId: string }
  /** 按服务端原始消息 id 收藏 / 取消收藏；轮号、预览与时刻由宿主从自己的消息里取。 */
  | { type: "setBookmark"; sessionId: string; messageId: string; on: boolean }
  | { type: "removeAttachment"; id: string }
  /** 更新草稿（宿主侧保留，重载后不丢）。 */
  | { type: "setDraft"; text: string }
  /**
   * 在编辑器中打开一个文件目标（正文链接、工具行或附件之外的普通文件）。
   *
   * `path` 是引用上的原样拼写；宿主按当前执行目录（缺失时用创建目录）解析，由执行世界确认目标。
   * 仅查看本轮改动时发送 `diff: true` 和 `changes` 坐标，按
   * Host 记录的轮次快照取对比。直接打开不请求对比；有坐标时仍保留它来定位目标。
   *
   * `line` 是导航参数（正整数，非法时忽略），不构成另一个文件身份。`link` 标记按
   * 文件链接契约打开：按动作时的执行目录解析相对引用，缺失时回退创建目录，并允许
   * `openWith` 生效。正文与辅助 Markdown、直接打开按钮、文件芯片与补丁目标都发送它，
   * 错误提示也统一使用链接口径。
   *
   * `real` 请求在 VS Code 中编辑文件，与 `diff` 同时出现时优先。本机普通文件使用
   * `file:` 打开原件；无法编辑时提示并回退只读虚拟资源。另选执行主机时不打开。
   * 外部程序只打开本机原件，不可用时只提示 `@externalFileUnavailable`，不创建临时副本。
   *
   * `openWith` 由所有真正打开文件的入口按同一份文件链接分派发送（正文与辅助
   * Markdown、直接打开按钮、改动入口 / 补丁目标中打开文件的修饰键档）：
   * - `"choose"`：无 Ctrl/Cmd 且未按 Alt 时发送（含清单外）。清单内固定只发这一轴
   *   （不带 `real`），宿主按最终解析并 stat 的路径复用可用偏好或提供选择；清单外按
   *   普通单击偏好决定是否与 `real` 同现：VS Code 档据此选择编辑文件或只读副本，外部
   *   程序档只开通过校验的原件。
   * - `"default"`：仅清单内且按住 Ctrl/Cmd（含与 Alt 组合）时发送，直接用系统默认
   *   程序打开通过本机校验的原件；此时宿主忽略 `real`。
   * 按住 Alt 只发送 `real`、不带 `openWith`，直接请求 VS Code 编辑文件，绕开记忆、
   * 询问与外部选择（清单外同时按 Ctrl/Cmd 时同样只请求编辑文件）。
   * 看改动 / 跳转 diff 的普通单击不发送 `openWith`；同一入口里真正打开文件的修饰键档
   * 仍按上述分派。
   *
   * `openDirectoryInOS` 仅在最终目标 stat 为目录时生效：普通单击在工作区内由 VS Code
   * 资源管理器定位，工作区外直接以系统资源管理器打开；按住 Ctrl/Cmd 或 Alt 时由界面
   * 带上此标记，工作区内也直接以系统资源管理器打开。目标是普通文件时忽略。
   */
  | {
      type: "openFile";
      path: string;
      diff?: boolean;
      line?: number;
      link?: true;
      real?: true;
      openWith?: OpenWith;
      openDirectoryInOS?: true;
      changes?: ChangeCoordinates;
    }
  /** 只响应本视图的待选请求，不接受界面重传文件路径。选择 null 表示取消。 */
  | { type: "fileOpenDecision"; requestId: number; choice: FileOpenChoice | null; remember: boolean }
  /**
   * 在**文件管理器中定位**一个目录（用户消息里 `@目录` 引用点开时走这条）。
   *
   * `path` 与 `openFile` 同一口径；宿主解析并验证映射后才展开，验证不了就明确
   * 告知，不能落到本机同名目录。不复用 `openFile`：文件与目录是两种动作。
   *
   * `openDirectoryInOS` 为真表示按住 Ctrl/Cmd 或 Alt：直接以系统资源管理器打开目录，
   * 不经过 VS Code 资源管理器定位。普通单击在工作区内定位到 VS Code 资源管理器，
   * 工作区外直接以系统资源管理器打开。
   */
  | { type: "revealPath"; path: string; openDirectoryInOS?: true }
  /**
   * 在编辑器中**打开一枚附件**（输入框芯片、消息里的附件、用户消息里的图片缩略图）。
   *
   * 界面只交它手上有的**身份**（`path` / 账本 `id` / durable `attachmentId`），
   * 由宿主在附件账本与执行世界中解析可打开的对象；界面不猜路径，也不读磁盘或服务端
   * 存储。都解析不到时明确提示（`@attachmentUnavailable`），不静默。
   *
   * `kind` 决定 durable 句柄是否值得向服务端换取字节；`name` 是落临时副本时的展示名，
   * `mediaType` 只在名字给不出扩展名时补充。副本只声明为副本，不冒充执行世界原件。
   *
   * `bytes` / `width` / `height` 是 0.2.2-alpha.2 起 `session/attachment` 的入参：
   * 新服务端按**完整图片引用**校验存储对象，只有 id 会被拒。界面从芯片上原样交回，
   * 宿主只拿它拼请求，不据此裁决任何身份。
   */
  | {
      type: "openAttachment";
      name: string;
      kind: AttachmentKind;
      path?: string;
      id?: string;
      attachmentId?: string;
      mediaType?: string;
      bytes?: number;
      width?: number;
      height?: number;
    }
  /**
   * 用**系统默认程序**打开一条外链（正文里 `[说明](https://…)` 这类链接）。
   *
   * webview 自己没有开浏览器的能力，而让 `<a>` 自己导航会把整个聊天界面换掉。
   * 只认 http / https / mailto（界面的白名单与宿主这一层各判一次，见
   * `webview/fileLinks.ts` 的 `externalLinkUrl`）：模型输出不可信，多认一个
   * scheme 就等于多开一条宿主动作。
   */
  | { type: "openExternal"; url: string }
  /**
   * 请求一条 `workspace/changes` 宣告的改动清单。
   *
   * **按需**（卡片真要渲染时）而不是事件到达即推：清单要经一次 HTTP 往返，而用户
   * 完全可能在等待期间切走再切回来——那时推的帧已经丢了。按需请求能把缺的补回来，
   * 宿主侧按 `seq` 做 fetch-once 缓存（见 controller 的 `loadChangesSummary`）。
   */
  | { type: "requestChanges"; sessionId: string; seq: number }
  /**
   * **预热**一条改动文件的对比（悬停 / 聚焦改动卡片行时发出）。
   *
   * 只取数、不打开任何编辑器：宿主按 `(连接, 会话, seq, index)` 缓存，用户真正点击
   * 时直接命中，省掉 `GET /api/changes.diff` 与 Host 现算对比的那一段等待。
   *
   * 宿主合并同坐标的在途请求、结果按坐标缓存，重复发送不会重复取数；界面仍按
   * 卡片生命周期去重（同一行一次生命周期只发一帧），避免多打点。会话按
   * **发起悬停的窗口**取（不是这条帧里另带一个 id），切走窗口后迟到的请求也只会
   * 落进它自己的缓存。
   */
  | { type: "prefetchChanges"; seq: number; index: number }
  /**
   * 在编辑器区**新开一个**聊天面板（新的标签页）。
   *
   * `sessionId` 缺省时新面板跟着**当前窗口**的会话（「更多操作」菜单里的「在编辑器中
   * 打开」就是这个语义，仅侧栏与辅助栏会话显示）；带上时新面板打开**那一条**会话——
   * 用户消息里的 `@会话` 引用走这条：
   * 用户 2026-10-10 的口径是「新开一个会话标签打开该会话」，不是把当前窗口切过去
   * （后者是 `openSession` 的行为）。宿主落到 `dshChat.openInEditor` 命令上，那条命令
   * 经 `chatView.openPanel(sessionId)` 建面板并 `openSession` 绑上新窗口。
   */
  | { type: "openInEditor"; sessionId?: string }
  /** 复制到剪贴板（webview 里 navigator.clipboard 受限，交给宿主）。 */
  | { type: "copy"; text: string }
  /**
   * 把会话里的一张图**另存**到用户选的路径（图片右键菜单的「保存」）。
   *
   * 界面只交**图片地址原文**（`data:` / `https:`）：webview 读不了磁盘、弹不了系统
   * 对话框，它的 CSP（`default-src 'none'`）也 fetch 不了外链图。宿主负责解析字节
   * （data URL 直接解码、外链拉一次）、弹保存对话框、写盘（见 `dsh/imageFiles.ts`）。
   *
   * `name` 是界面从 `<img alt>` 摘来的**建议文件名**，可能为空、也可能根本不是
   * 文件名（无障碍文案「消息里的图片」就是这种）——宿主只当建议，最终扩展名按
   * 真实媒体类型定。
   *
   * 复制图片**不走这条**：那条路在界面里就能完成（canvas 转 PNG + `ClipboardItem`），
   * 见 `webview/imageClipboard.ts`。
   */
  | { type: "saveImage"; src: string; name?: string }
  | { type: "showLogs" }
  | { type: "restartInternal" }
  /**
   * 「启动内部 DSH」：**用户显式**要求一套内部后台可用（按钮态里内部不在时的主动作）。
   *
   * 与「连接内部 DSH」**同一套逻辑**（没有就起、有就接上）；两者的差别只在界面按两轴状态
   * 给的措辞。只有「连接外部 DSH」不走这条——外部目标从来不由扩展拉起。
   */
  | { type: "startInternal" }
  /** 「连接内部 DSH」：有就接上、没有就起一套（与「启动内部 DSH」同一套逻辑）。 */
  | { type: "connectInternal" }
  /**
   * 「连接外部 DSH」：去连 `dshChat.url`（外部地址，默认 URL 与显式配置同一口径）。
   *
   * 地址没配时界面上这枚按钮是置灰的（点击不会到宿主），连接失败只进日志与连接条。
   */
  | { type: "connectExternal" }
  /**
   * 「启动 DSH 桌面端」：**用户显式**要求桌面端内置的那套服务可用（按钮态里认人没找到它时的主动作）。
   *
   * 与「连接 DSH 桌面端」**同一套逻辑**（没有就拉起、有就接上）；两者的差别只在界面按认人
   * 结论给的措辞。扩展**不关停**桌面端：它的进程生死归它自己（见 `docs/design-desktop.md`）。
   */
  | { type: "startDesktop" }
  /** 「连接 DSH 桌面端」：有就接上、没有就拉起一个（与「启动 DSH 桌面端」同一套逻辑）。 */
  | { type: "connectDesktop" }
  /**
   * 「停止连接」：停掉**正在进行的连接**（中止在途那一轮 + 关掉自动重连）。
   *
   * 界面在**任何**连接中的状态都会给这个按钮（`connection === "connecting"`），
   * 不限于"重连循环在跑"——用户 2026-09-15 口径。后台不动，可随时再点连接按钮。
   */
  | { type: "stopReconnect" }
  /** 输入 / 替换外部服务器的访问令牌（服务端要求授权时使用）。 */
  | { type: "setToken" }
  /**
   * 用**系统默认浏览器**打开这个 dsh web（带启动令牌）。
   *
   * 刻意不做「打开到指定会话」：Web UI 没有任何 URL 深链——它唯一读查询串的地方是
   * fixture 测试开关（官方 `dsh-client-connection` 的 `fixtureOptionsFromLocation`），
   * 会话选择存在浏览器本地的持久单元（`dsh.sessions.current`），外部指定不了；
   * 而且启动令牌换 cookie 是 `303 → 裸 /`，附带的查询串本来就会被丢掉。
   */
  | { type: "openInBrowser" }
  /**
   * 打开 **DSH 桌面端应用**（拉起它，已在跑则聚焦已有窗口）。
   *
   * 顶栏那颗「打开」按钮的另一种形态：当前连的是桌面端内置服务时用它顶替
   * `openInBrowser`——那套服务对浏览器是关着的（只认自己按进程生成的启动令牌，见
   * `docs/design-desktop.md`「浏览器访问」），在浏览器里打开只会得到一页 401。
   * 界面按 `ChatState.desktopConnected` 二分；这颗动作**不动连接**。
   */
  | { type: "openDesktop" }
  /** 刷新当前会话的子代理目录（标题旁导航打开 / 悬停时）。 */
  | { type: "listSubagents" }
  /**
   * 进入某个子代理的对话（**会话级切换**，与官方 Web 的 `openSession(address)` 同构）：
   * 窗口整个绑到子代理会话上，消息流 / 输入框都换成它的。
   */
  | { type: "openSubagent"; id: string }
  /** 请求后台任务清单。 */
  | { type: "listJobs" }
  /**
   * 停止一条后台任务（两段式按钮的第二下；`job/kill`，见 `dsh/client.killJob`）。
   *
   * 宿主**总是**回一帧 `jobs/killResult`（连不上、没绑定会话、请求失败都算
   * `ok: false`）——界面的「请求中」状态靠它收场，不回帧按钮会永远转下去。
   */
  | { type: "killJob"; jobId: string }
  /**
   * 展开一行后台任务：开始观察它的实时输出（`job/follow`）。
   *
   * `watchId` 由**界面**铸造、宿主原样回带：一条观察流可能被重开（断线重连、
   * 收起后再点开），而两轮的在途帧会在界面上交错——带上这个号，界面只认自己
   * 当前那一个，旧流的残余帧一律丢掉（判据在 `webview/jobObserve.ts`）。
   *
   * 宿主**不一定回帧**：正常路径由 `jobs/opened` 起头；开不了流时必须回一帧
   * `jobs/observeFailed`（否则展开区永远停在「还没有输出」）。
   */
  | { type: "observeJob"; jobId: string; watchId: number }
  /**
   * 收起（或关面板 / 行离开名册）：释放这次观察。
   *
   * 观察流是**按窗口**跟踪的（同一时刻只有一行是展开的），所以释放即取消——
   * 界面上没有第二个人在看，留着流只是白占一条 socket 多路复用通道。
   */
  | { type: "unobserveJob"; jobId: string }
  /**
   * 请求自动化任务的**全局目录**（打开后台任务抽屉时发）。
   *
   * 宿主据此读一次零形参的 `schedule/catalog`，把**整份目录**落到会话字段
   * （`schedules` / `schedulesStatus` / `schedulesCapability` 的 patch）——**不是**
   * 一条专用帧：那样会绕开「切会话要清哪些键」的唯一登记表（见 `dsh/sessionView.ts`）。
   * 「本会话」只是界面上的派生过滤（`scheduleForSession`）：全局视图与全局操作因此
   * 不必再打第二次请求，也不会被当前会话过滤拦住。
   */
  | { type: "listSchedules" }
  /**
   * 请求一条自动化任务的执行记录（打开详情 / 刷新 / 翻更早一页）。
   *
   * 带 `before` 就是「加载更早」那一页（游标是上一页最旧的 messageId，排他）；
   * 宿主按它决定回帧的 `mode`。宿主**总是**回一帧 `schedules/history`。
   * `opId` 是这次读取的标识：迟到的旧页不许结算新详情（见 `schedules/history` 的注释）。
   */
  | { type: "scheduleHistory"; id: string; before?: string; opId?: number }
  /**
   * 改一条自动化任务的运行时间（旧代 `schedule/update` 的比较并交换）。
   *
   * 界面只交**任务 id** 与新的运行时间：旧代的 `expected`（编辑开始时读到的完整规则）
   * 与原始会话绑定都由宿主按读取时留下的原文拼——界面那份视图模型已经把拼写丢了
   * （见 `dsh/scope.ts` 的 `scheduleExpected`）。宿主**总是**回一帧 `schedules/result`。
   */
  | { type: "updateSchedule"; id: string; change: ScheduleTimingChangeView; opId?: number }
  /**
   * 新代的一次原子编辑（`schedule/edit` 的 update 分支）。
   *
   * `patch` 只带**真正改过的**字段（`title` / `prompt` / `timing` / `target` / `active`），
   * 由界面按 `schedulePatchOf` 装配；`expectedUpdatedAt` 是**用户开始编辑时**看到的
   * 那个 `updatedAt`（不是宿主现读的），宿主原样转交、缺失时发 `null`。宿主**总是**
   * 回一帧带同一 `opId` 的 `schedules/result`。
   */
  | {
      type: "editSchedule";
      id: string;
      patch: Record<string, unknown>;
      expectedUpdatedAt: string | null;
      opId?: number;
    }
  /**
   * 手动创建一条任务（`schedule/create`）。
   *
   * 请求体由界面按 `scheduleCreateRequestOf` 装配（`title` / `prompt` / `timing` /
   * `target`）；宿主逐字段验形状后再转发。宿主**总是**回一帧 `schedules/result`。
   */
  | { type: "createSchedule"; request: Record<string, unknown>; opId?: number }
  /**
   * 立即投递一次（`schedule/run`）——**不是**一次计划变更。
   *
   * 界面必须先在本地取得用户的明确确认（它会向目标会话投递消息、可能消耗模型 token），
   * 宿主只负责转发与结算；不消耗、也不移动原来的计划时刻。宿主**总是**回一帧
   * 带同一 `opId` 的 `schedules/result`。
   */
  | { type: "runSchedule"; id: string; opId?: number }
  /**
   * 暂停 / 恢复（新代 `schedule/edit` 的 `patch.active`）。
   *
   * 旧代没有这个能力，宿主按 `schedulesCapability` 判为 `legacy` 时直接回失败帧，
   * 不去试一个不存在的端点。
   */
  | { type: "setScheduleActive"; id: string; active: boolean; expectedUpdatedAt: string | null; opId?: number }
  /**
   * 读取投递限制（`schedule/deliveryLimits`，零形参只读）。
   *
   * 只有目标为 `new`（每次新建会话）时界面才需要它；旧代没有这个端点，宿主回
   * `unsupported: true`，界面不显示说明。
   */
  | { type: "scheduleLimits" }
  /**
   * 删除一条自动化任务（新代 `schedule/edit` 的 delete 分支，旧代 `schedule/delete`）。
   *
   * 硬删：任务行与投递记录一起没。新代带上用户开始操作时看到的 `expectedUpdatedAt`
   * （缺失时发 `null`）；界面只交任务 id。宿主**总是**回一帧 `schedules/result`。
   */
  | { type: "deleteSchedule"; id: string; expectedUpdatedAt?: string | null; opId?: number }
  /** 请求斜杠命令目录。 */
  | { type: "listCommands" }
  /** 查询文件引用候选（@ 提及）。 */
  | { type: "queryFiles"; query: string; sessionOnly?: boolean }
  /**
   * 解析正文里的**本地图片引用**（`![](out/chart.png)`）。
   *
   * webview 读不了磁盘，只能把引用原文交给宿主：相对引用按当前执行目录（缺失时用创建目录）解析、
   * 绝对路径原样，经受认证的执行世界读取（Host 报告媒体类型）后读成 data URL
   * 回帧（见 `dsh/localImages.ts`）。
   */
  | { type: "resolveImages"; requestId: number; connectionId: string | null; sessionId: string; paths: string[] }
  /**
   * 解析文件链接的悬停目标信息（只读 stat，不打开任何目标）。
   *
   * 路径口径与 `openFile` 的 `link: true` 一致：相对拼写按当前执行目录解析，
   * 再在执行世界 stat；宿主回 `fileLinks/resolved`。请求号、连接与会话用于拒绝
   * 迟到帧，换范围时界面结算旧请求。
   */
  | { type: "resolveFileLinks"; requestId: number; connectionId: string | null; sessionId: string; paths: string[] };
