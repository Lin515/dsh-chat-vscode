import { createContext, useContext } from "react";
import type { CuaActionKind, CuaScrollDirection, TimelineTaskStatus } from "../shared/extraTools";
import type { SubCallActivity } from "../shared/ptcActivity";
import { asMessageTable, MESSAGES } from "./messages";
import type { Marker } from "./messages";
import type { ProcessActivity } from "./turnProcess";

/**
 * 界面文案：跟随 VS Code 显示语言。
 *
 * 宿主把语言标识放进 state，webview 用它选词典。只做中英两套；
 * 其余语言一律回落英文（而不是显示中文），避免出现半截翻译。
 *
 * **文案本体在 `messages.ts` 的唯一一份消息表里**（以 `@key` 标记为键，每条自带
 * 中英两份）。本文件只做三件事：
 * 1. `Texts`——给「视图字段名 → 文案」定形的接口（下面逐个成员带注释）；
 * 2. 由消息表派生出 zh / en 两份字典；
 * 3. `resolveText()`——查表 + 按冒号拆参数（宿主发来的 `@key` / `@key:arg`）。
 *
 * 于是「加一条用户可见文案」从前要改的 4 处（接口 / zh / en / switch）收成**一条**：
 * 在 `messages.ts` 的表里加一条。带参数的登记成函数、不带参数的登记成字符串，
 * 所以「把裸字符串当函数调用」由 `tsc` 拦住。
 */

export type Locale = "zh" | "en";

/**
 * 界面词典的形状（**键名即消息表的键名**：每个成员都必须在 `messages.ts` 里登记，
 * 由下面的 `DerivedDictionary` 在编译期钉住；表里多出来的只走 `@key` 的宿主文案
 * 不进这个接口）。
 *
 * 这里是文档与契约：每个成员在哪个界面出现、带什么参数。文案的**取值**不写在这里，
 * 写 `messages.ts`；`dictionaryFor()` 的返回值按本接口收窄，所以
 * `dictionaryFor("zh").copied` 这类调用点编译期仍然受约束（缺键直接报错）。
 */
export interface Texts {
  voiceInput: string;
  voiceInputCloud: string;
  voiceUnavailable: string;
  voiceStop: string;
  voiceCancel: string;
  voiceStarting: string;
  voiceCapturing: string;
  voiceWorking: string;
  voiceWorkingCloud: string;
  voiceEmpty: string;
  voiceSelectionChanged: string;
  voiceDraftConflict: string;
  voiceInsertResult: string;
  voiceDiscardResult: string;
  voiceFailed: string;
  voiceCaptureFailed: string;
  voiceLocalUnavailable: string;
  voiceBusy: string;
  readAloud: string;
  readAloudUnavailable: string;
  readAloudStop: string;
  readAloudFailed: string;
  reasoningOriginal: string;
  reasoningTranslation: string;
  reasoningTranslating: string;
  reasoningTranslationFailed: string;
  reasoningTranslationRetry: string;
  commandGoalDescription: string;
  commandPlanDescription: string;
  commandFeedbackDescription: string;
  commandCompactDescription: string;
  commandPermissionDescription: string;
  commandExportDescription: string;
  commandOpenMenu: string;
  viewHostUnresponsive: string;
  viewReloadWindow: string;
  newChat: string;
  history: string;
  openInEditor: string;
  /** 「更多操作」菜单中「在浏览器中打开」的文案。 */
  openInBrowser: string;
  /**
   * 同一入口的另一种形态：当前连的是**桌面端内置服务**时的文案
   * （打开桌面端应用窗口，而不是浏览器）。 */
  openDesktop: string;
  /** 还没连上服务器时点它的提示（`@key` 标记，宿主发）。 */
  openInBrowserOffline: string;
  /** 系统拒绝了这次打开（openExternal 返回 false）。 */
  openInBrowserFailed: string;

  emptyHint: string;

  /** 空态页：点目录那一行的 title（可以改，点了弹系统目录选择器）。 */
  workspaceChange: string;
  /** 空态页：还没选过目录时的 title（点了弹系统目录选择器）。 */
  workspaceChoose: string;
  workspaceChooseIdentity: string;
  /** 空态页：没打开文件夹也没选目录时的占位文案。 */
  workspaceNone: string;
  /** 空态页：目录那一行不可改时的 title（跟随 VS Code 打开的文件夹）。 */
  workspaceLocked: string;
  /** 空态页工作目录菜单：分组标题与「选择其他文件夹…」。 */
  dirSwitchRoot: string;
  dirOtherFolder: string;
  /** 宿主明确禁用外部目录、又没有根目录列表时的静态说明。 */
  workspacePickDisabled: string;
  /** 会话标题悬停里的目录与执行主机行。 */
  sessionDir: (path: string) => string;
  /** 会话标题悬停与顶栏主机标识：当前远端执行主机。 */
  sessionHost: (id: string) => string;
  sessionCreationDir: (path: string) => string;
  /** 预设下拉框的分组标题。 */
  agentPresetLabel: string;
  /** 预设胶囊的 title（官方 `seatHint` 同一句话）。 */
  agentPresetSeat: string;
  agentPresetHistory: string;
  /** 工具栏那枚只读预设标签的 title（带预设名）。 */
  agentPresetRunning: (name: string) => string;
  /** 预设没有发布描述时那一行的替代文案。 */
  agentPresetNoDescription: string;
  /** 切换预设被拒（`@key` 标记，宿主发）。 */
  agentPresetFailed: (reason: string) => string;
  /**
   * 随产品交付的预设的展示名与描述（逐字抄官方，见 `presetDisplay.ts`）。
   * 用户自己写的预设名不走这里。
   */
  presetStandardName: string;
  presetStandardDescription: string;
  /** 旧服内置标准模式的文案（0.4.1-alpha.1 之前）。 */
  presetStandardPreviousName: string;
  presetStandardPreviousDescription: string;
  presetChatName: string;
  presetChatDescription: string;
  presetAgentName: string;
  presetAgentDescription: string;
  /** 旧服内置 PTC 模式的文案（0.4.1-alpha.1 之前）。 */
  presetPtcName: string;
  presetPtcDescription: string;
  presetMinimalName: string;
  presetMinimalDescription: string;
  /** 旧服内置创造模式的文案（0.4.1-alpha.1 移除了内置 cordis）。 */
  presetCordisName: string;
  presetCordisDescription: string;

  placeholderFirst: string;
  placeholderFollowUp: string;
  send: string;
  sendTitle: string;
  stopTitle: string;
  /** 文件附件未就绪（上传中 / 上传失败）时发送按钮的悬停原因。 */
  sendBlockedUploading: string;
  sendBlockedUploadFailed: string;
  thinkingDepth: string;
  /** 模型按钮的悬停提示（动作口径）：「思考深度」是右侧思考强度胶囊的。 */
  selectModel: string;
  models: string;
  defaultModel: string;
  noModels: string;
  /** 模型弹层搜索框的占位文案（打开弹层即聚焦在此）。 */
  searchModels: string;
  /** 搜索过滤后一个模型都没剩下时的提示。 */
  noMatchingModels: string;
  /** 搜索框清除按钮的 title。 */
  clearModelSearch: string;
  /** 通用附件按钮（图片与普通文件同一入口）。 */
  attachFile: string;
  /** `@` 列表里目录行右侧的按钮：把整个目录作为引用载入。 */
  attachFolder: string;
  cancel: string;
  remove: string;
  /** 抽屉标题栏的「关闭」（此前是写死的中文，双语规则不允许）。 */
  close: string;
  /** 「编辑器当前选区」芯片的悬停说明（发送时自动附带为引用）。 */
  selectionChipTitle: string;

  permission: string;
  permReadOnly: string;
  permReadOnlyDesc: string;
  permWorkspaceWrite: string;
  permWorkspaceWriteDesc: string;
  permFullAccess: string;
  permFullAccessDesc: string;
  permConfirmTitle: string;
  permConfirmBody: string;
  permConfirmEnable: string;
  /**
   * 实验性自动权限档，包括启用前的风险提示。
   * 只有 DSH 装着 `dsh-experimental-auto-review`（目录里有 `auto`）时界面上才会
   * 用到它们，但词典两侧永远齐备。
   */
  permAutoReview: string;
  permAutoReviewBadge: string;
  permAutoReviewDesc: string;
  permAutoReviewTitle: string;
  permAutoReviewBody: string;
  permAutoReviewAcknowledge: string;
  permAutoReviewEnable: string;
  enterPlanMode: string;
  exitPlanMode: string;

  /** 目标条（`goal` 投影）：阶段标签与三个操作。 */
  goalActive: string;
  /** active 但进程内授权是 disarmed（官方 `phase.active.disarmed`）。 */
  goalInactive: string;
  goalPaused: string;
  goalBlocked: string;
  goalPause: string;
  goalResume: string;
  goalClear: string;
  /** 目标条的「编辑」按钮（官方 GoalBar 有内联编辑，键名 action.edit）。 */
  goalEdit: string;
  /** 内联编辑表单的保存 / 取消（官方 action.save / action.cancel）。 */
  goalSave: string;
  goalCancel: string;
  /** 目标条展开 / 收起全文（目标正文默认一行截断，悬停也能看到全文）。 */
  goalExpand: string;
  goalCollapse: string;

  /**
   * 时长口径：轮尾「用时 X」，以及运行状态的「深度求索中，用时 X」。格式与官方
   * `formatRunDuration` 一致——秒不补零、满一分钟才出现「分」、满一小时才出现「小时」
   * （zh「42秒」「1分5秒」「1小时2分3秒」/ en「42s」「1m 5s」「1h 2m 3s」）；
   * 单位词取官方 `duration.hourUnit`；中文「用时」后紧跟时长（不留空格），英文照官方
   * `chat.deepDivingFor` 用空格分隔。
   * **不能**复用界面里工具行的 `formatDuration`：那是本扩展自己的紧凑格式
   * （「1m 5s」「0.8s」），单位口径不同。
   */
  turnClock: (ms: number) => string;
  /**
   * 过程组标题（官方 `message.stepProcess.*`）：
   * - `stepProcessRunning`：运行中活动的类别文案（`thinking` 为「正在分析请求」）；
   * - `stepProcessPrepare`：准备阶段文案；
   * - `stepProcessDone`：已结束组的类别摘要词；
   * - `stepProcessThinkingNext`：已有完成工作、正在思考下一步；
   * - `stepProcessJoinTwo` / `stepProcessComma` / `stepProcessSharedPrefix` /
   *   `stepProcessMore`：多项类别摘要的连接规则；
   * - `stepProcessSeparator`：运行中类别与实时详情之间的分隔符。
   */
  stepProcessRunning: (kind: ProcessActivity) => string;
  stepProcessPrepare: (kind: ProcessActivity) => string;
  stepProcessDone: (kind: ProcessActivity) => string;
  stepProcessThinkingNext: (title: string) => string;
  stepProcessJoinTwo: (first: string, second: string) => string;
  stepProcessComma: string;
  /** 两项摘要共有的可省略前缀（中文「已」；英文没有则返回空串）。 */
  stepProcessSharedPrefix: (first: string, second: string) => string;
  stepProcessMore: (title: string) => string;
  stepProcessSeparator: string;
  /** 整轮控件文案（官方 `message.turnProcess.*`）：已完成 / 已完成，用时X（中文用时后不留空格，本扩展口径）/ 处理失败。 */
  turnProcessWorked: string;
  turnProcessTook: (duration: string) => string;
  turnProcessFailed: string;
  /** 轮尾的用时与速度（`TurnStatsView` 的展示文案）。 */
  turnRanFor: (duration: string) => string;
  /** 用时胶囊点开后的明细（官方 `message.turnTime.*`）。 */
  turnTimeTitle: string;
  turnTimeDuration: string;
  turnTimeSpeed: string;
  turnTimeTtft: string;
  /** 输出速度的值（官方 `message.tokensPerSecond`：`{tps} tok/s`）。 */
  tokensPerSecond: (tps: string) => string;
  /**
   * 首 token 用时（TTFT）。**与 `turnClock` 不同**：官方这里走
   * `formatLatencySeconds`——**十秒以内保留一位小数**、十秒以上取整（TTFT 是
   * 亚秒级的量，「1.9 秒」和「1 秒」是两回事，抹掉小数就没信息了）。
   */
  turnLatency: (ms: number) => string;

  /** 命令节点：命令名 + 参数、运行中、结果。 */
  commandRunning: string;
  commandFailed: string;
  /** 「没有这条命令」的提示（命令通道返回空结果）。 */
  unknownCommand: (line: string) => string;
  /** 命令通道调用失败（RPC 层面）的提示。 */
  commandDispatchFailed: (line: string) => string;
  /** 轮尾产出文件行的标签（与官方 `produced.label` 逐字一致）。 */
  producedLabel: string;
  /** 轮尾申报交付文件行的标签。 */
  presentedLabel: string;
  /** 改动文件卡片的标题（参数是 Host 报的完整文件数，可能大于卡片铺出来的行数）。 */
  changesCardTitle: (files: number) => string;
  /** 改动行 / 卡片标题右侧的**新增**行数（`+N`，界面上走绿色）。 */
  changesCardAdded: (added: number) => string;
  /** 改动行 / 卡片标题右侧的**删除**行数（`−N`，界面上走红色）。 */
  changesCardDeleted: (deleted: number) => string;
  /** 二进制文件（Host 没有行数）的替代文案。 */
  changesCardBinary: string;
  /** 超过 Host 捕获上限、没有对比的文件。 */
  changesCardOversized: string;
  /** 卡片折叠后「展开其余 N 个文件」的按钮文案。 */
  changesCardMore: (count: number) => string;
  /** 卡片「展开全部」按钮的无障碍标题。 */
  changesCardExpandAria: (count: number) => string;
  /** 卡片「收起」按钮的无障碍标题。 */
  changesCardCollapseAria: string;
  /** 产出文件超出展示上限时的剩余计数（也是「展开全部」按钮的文案）。 */
  producedMore: (count: number) => string;
  /** 无改动坐标的文件芯片：打开文件，是否只读由单击策略决定。 */
  openFileAria: (name: string) => string;
  /** 带改动坐标的文件芯片及改动卡片：查看该文件的改动。 */
  openChangesAria: (name: string) => string;
  /** 助手消息里图片块的无障碍文本（工具结果图片另有一份，见 `toolImageAlt`）。 */
  messageImageAlt: string;
  /** 点开原图（缩略图的悬停说明与浮层的无障碍标题）。 */
  imagePreview: string;
  /** 关闭原图浮层。 */
  imagePreviewClose: string;
  /** 图片加载失败的降级文案（外链被拦、本地文件被删、字节取不回来）。 */
  imageLoadFailed: string;
  /** 同一条降级文案，但**知道是哪一张**：参数是引用原文（本地路径或远程 URL）。 */
  imageLoadFailedAt: (path: string) => string;
  /** 工具行展开体的两段标签（官方 `row.input` / `row.output`：zh「输入/输出」、en「IN/OUT」）。 */
  toolInput: string;
  toolOutput: string;
  /**
   * IN / OUT 各那枚复制按钮的悬停说明。
   *
   * 官方通用 IN/OUT 不出复制（这是本扩展**有意多给**的入口），所以也不能借用官方的
   * 通用「复制」：同一张卡里两枚按钮读屏时得能分开听（复制输入 / 复制输出）。
   */
  toolCopyInput: string;
  toolCopyOutput: string;
  /** write 参数原文预览，不表示实际文件写入。 */
  toolWritePreview: string;
  toolWritePreviewHint: string;
  toolWritePreviewPartialHint: string;
  /** 节点悬停的「按住 Alt 单击打开可编辑的本机原件」提示（只挂在真能打开文件的节点上）。 */
  toolOpenFileHint: (alt: string) => string;
  toolOpenSkillHint: (alt: string) => string;
  /** 可点路径的无障碍/悬停说明（官方把摘要做成 fileLink，点了预览该文件）。 */
  /** 认不出的内容块的标签（官方 `message.unknownBlock` 逐字）。 */
  unknownBlock: string;
  /** 上下文条目的 per-form 正文文案（官方 `message.context.*` 逐字）。 */
  contextInstructions: string;
  contextAdded: string;
  contextUpdated: string;
  contextRemoved: string;
  contextCatalogReplaced: string;
  contextCatalogMore: (count: number) => string;
  contextSnapshotSupersedes: string;
  contextRelayFrom: (session: string) => string;
  contextRecallCounts: (retained: number, omitted: number) => string;
  contextRecallTruncated: string;
  /** 改动入口的悬停说明：默认看改动、按住 Alt 打开可编辑的本机原件。 */
  openChangesHint: (alt: string) => string;
  /** 多文件补丁目标：普通单击跳转到下方对应的改动。 */
  patchTargetJumpHint: string;
  /**
   * 清单外文件的 Ctrl/Cmd 只读副本那一档（节点行 / 文件芯片 / 本轮改动行共用）：
   * 按住 Ctrl/Cmd 单击打开只读副本。特殊类型改用 `openWithDefaultHint`，与 Alt 提示
   * 同时出现时排在前面；普通单击已能完成其中一档的入口只保留另一档提示。
   */
  readonlyCopyHint: (modifier: string) => string;
  /** 文件芯片行「展开全部」按钮的无障碍标题。 */
  filesExpandAria: (count: number) => string;
  /** 文件芯片行展开后的「收起」文案。 */
  filesCollapse: string;
  /** 文件芯片行「收起」的无障碍标题。 */
  filesCollapseAria: string;
  /**
   * 已删除芯片（文件名画删除线）的悬停说明。
   *
   * 只陈述**磁盘上没有了**这个事实——点开能做什么由芯片本身的可点外观说明，
   * 提示不再复述。**不能**说「内容找不回来了」：被跟踪的文件删除后仍在工作区改动
   * 清单里，点开对比窗口就能看到删除前的内容（见 `dsh/fileChange.ts` 的
   * `fileChangeKind` 与 `fileChange.test.ts` 的「跟踪中的删除」断言）。真正找不回
   * 时才由宿主发 `@chipFileDeleted`。
   */
  fileDeletedHint: string;
  /** 已删除芯片的无障碍标题（与 `openChangesAria` 同构，不带语言特有的括号）。 */
  deletedFileAria: (name: string) => string;
  /** 文件已删除且**内容确实找不回**时的通知（宿主 `@chipFileDeleted` 专用）。 */
  chipFileDeleted: string;
  /** 无法解析路径或确认目录时的通知（宿主 `@chipPathUnresolved` 专用）。 */
  chipPathUnresolved: string;
  /** 拖放里读不出字节的项（目录等）的通知（宿主 `@dropUnreadable:name`）。 */
  dropUnreadable: (name: string) => string;
  /** 拖放里超过大小上限的项的通知（宿主 `@dropTooLarge:name`）。 */
  dropTooLarge: (name: string) => string;
  /**
   * 图片进不了内容块、已按文件上传时的通知（宿主 `@imageTooLarge|imagePixelsTooLarge|…`）。
   *
   * 五条原因各报自己的上限（像素那条只报上限，按语言缩写）；文案的后半句在
   * `messages.ts` 里按原因分：逐图超限的副本模型也得先缩小才能看，整批超限的可以直接读。
   */
  /** 图片内联字节超上限（宿主 `@imageTooLarge:name:limit`）。 */
  imageTooLarge: (name: string, limit: number) => string;
  /** 图片的宽 × 高超上限（宿主 `@imagePixelsTooLarge:name:limit`；**不报实测像素数**）。 */
  imagePixelsTooLarge: (name: string, limit: number) => string;
  /** 图片的长边超上限（宿主 `@imageDimensionTooLarge:name:side:limit`）。 */
  imageDimensionTooLarge: (name: string, side: number, limit: number) => string;
  /** 这一条消息的图片张数已达上限（宿主 `@imageCountTooLarge:name:limit`）。 */
  imageCountTooLarge: (name: string, limit: number) => string;
  /** 这一条消息的图片总字节已达上限（宿主 `@imageBytesTooLarge:name:bytes:limit`）。 */
  imageBytesTooLarge: (name: string, bytes: number, limit: number) => string;
  /** 拖放区高亮时显示的提示（松开即添加）。 */
  dropHint: string;

  /**
   * 子代理切换（用户 2026-10-20 口径：入口在标题上）。
   *
   * `subagents` 仍是菜单的无障碍名；`subagentCount` 是标题后的计数文字（含个数）；
   * `subagentTopLevel` / `subagentSessions` 是清单两组的分组标题；`switchSession`
   * 是标题按钮的悬停提示；`sessionKind*` 是标题最左侧会话类型标识的悬停与无障碍
   * 名称；`subagentReadonly*` 是一次性子代理的只读说明（替代整个输入区）。
   */
  subagents: string;
  subagentCount: (count: number) => string;
  subagentTopLevel: string;
  subagentSessions: string;
  switchSession: (title: string) => string;
  sessionKindMain: string;
  sessionKindSubagent: string;
  subagentReadonlyTitle: string;
  subagentReadonlyBody: string;
  subagentOneShot: string;
  subagentContinuable: string;
  /** 目录里正在生成的那条子代理（`subagentRowFace` 的 `subagentRunning`；不复用 `jobRunning`）。 */
  subagentRunning: string;
  /**
   * 「服务端已收尾、结果还没被用户看过」的子代理：读作**已完成**。
   *
   * 「现在不在跑」有两种含义，由「用户已读」这一位分开：没看过是这里，看过了才是模式名
   * （`subagentContinuable` / `subagentOneShot`）。判据与整张状态表见 `webview/subagentRow.ts`。
   */
  subagentCompleted: string;
  /** 子代理计时：只有累计耗时（没有最近一轮结束时刻可证明时）。 */
  subagentTimingTotal: (duration: string) => string;
  /** 子代理计时：运行中本轮已运行时长 + 累计。 */
  subagentTimingRunning: (open: string, total: string) => string;
  /** 子代理计时：已停止，但尚无本轮的结束记录。 */
  subagentTimingStopped: (total: string) => string;
  /** 子代理计时：最近一轮结束的本地钟点 + 累计。 */
  subagentTimingEndedAt: (clock: string, total: string) => string;
  /** 子代理耗时格式（秒 / 分 / 小时 / 天；分秒补零由 `subagentTiming.ts` 负责）。 */
  durationSeconds: (seconds: number) => string;
  durationMinutes: (minutes: number, seconds: string) => string;
  durationHours: (hours: number, minutes: string) => string;
  durationDays: (days: number, hours: string) => string;
  /** 点了目录里已经不在的那条子代理（列表一闪而过时的兜底）。 */
  subagentNotFound: string;
  /** 子代理会话不收文件附件（官方硬规则）：去掉文件芯片再发。 */
  subagentFilesUnsupported: string;
  /** 轨迹面板 */
  trajectory: string;
  trajectoryEmpty: string;
  /** 轨迹视图（整页）下那颗按钮的提示：点它回到会话。 */
  backToChat: string;
  /** 后台任务面板 */
  taskCenter: string;
  jobs: string;
  jobsEmpty: string;
  jobRunning: string;
  jobStopping: string;
  jobCompleted: string;
  jobKilled: string;
  jobFailed: string;
  /** 展开 / 收起一行的无障碍标签（带任务标签）。 */
  jobExpandAria: (label: string) => string;
  jobCollapseAria: (label: string) => string;
  /** 输出开头丢了（环头被淘汰 / 续传有洞 / 超出显示上限截断）。 */
  jobOutputGap: string;
  /** 观察流中断：`detail` 是原样报错。 */
  jobOutputError: (detail: string) => string;
  /** 连流都没能开（没连接 / 没有绑定会话）。 */
  jobOutputUnavailable: string;
  /** 自动化任务（与后台任务同一个抽屉里的另一个分区；拼装口径见 `shared/schedule.ts`）。 */
  scheduleSection: string;
  scheduleEmpty: string;
  scheduleEmptyHint: string;
  scheduleLoading: string;
  /** 服务端没有这组端点（≤ 0.1.7-rc.1）——与「读到了空表」分开。 */
  scheduleUnsupported: string;
  scheduleLoadFailed: string;
  scheduleActive: string;
  scheduleInactive: string;
  scheduleUnknownStatus: string;
  scheduleNextRun: string;
  scheduleLastTarget: string;
  schedulePromptLabel: string;
  scheduleExpandAria: (title: string) => string;
  scheduleCollapseAria: (title: string) => string;
  /** 频率文本；`zone` 为空串表示与系统时区相同（那一行不名时区）。 */
  scheduleOnce: string;
  scheduleEvery: (value: number, unit: string) => string;
  /** 单位词带幅度：英文分单复数，中文不分。 */
  scheduleUnitSec: (value: number) => string;
  scheduleUnitMin: (value: number) => string;
  scheduleUnitHour: (value: number) => string;
  scheduleUnitDay: (value: number) => string;
  scheduleDaily: (time: string, zone: string) => string;
  scheduleWeekly: (weekdays: string, time: string, zone: string) => string;
  scheduleCron: (expression: string, zone: string) => string;
  scheduleWeekday1: string;
  scheduleWeekday2: string;
  scheduleWeekday3: string;
  scheduleWeekday4: string;
  scheduleWeekday5: string;
  scheduleWeekday6: string;
  scheduleWeekday7: string;
  scheduleWeekdayJoin: string;
  scheduleRelativeFuture: (value: number, unit: string) => string;
  scheduleRelativeOverdue: (value: number, unit: string) => string;
  scheduleRelativeNow: string;
  scheduleRuleLabel: string;
  scheduleRepeatLabel: string;
  scheduleRepeatOnce: string;
  scheduleRepeatEvery: string;
  scheduleRepeatDaily: string;
  scheduleRepeatWeekly: string;
  scheduleRepeatRrule: string;
  scheduleFieldRrule: string;
  schedulePaused: string;
  scheduleRepeatCron: string;
  scheduleFieldDate: string;
  scheduleFieldTime: string;
  schedulePickerEmpty: string;
  schedulePickerPreviousMonth: string;
  schedulePickerNextMonth: string;
  schedulePickerHour: string;
  schedulePickerMinute: string;
  schedulePickerSecond: string;
  schedulePickerDone: string;
  scheduleFieldZone: string;
  scheduleFieldAmount: string;
  scheduleFieldUnit: string;
  scheduleFieldWeekdays: string;
  scheduleFieldExpression: string;
  scheduleZoneSystem: (label: string) => string;
  scheduleSave: string;
  scheduleCancel: string;
  scheduleUnsaved: string;
  scheduleInactiveReadonly: string;
  /** 规则读不出来（拼不出编辑基准）时规则区只读的说明。 */
  scheduleRuleUnreadable: string;
  scheduleCronInvalid: (field: string) => string;
  scheduleRuleInvalid: string;
  scheduleDefaultWorkspace: string;
  scheduleCronFieldMinute: string;
  scheduleCronFieldHour: string;
  scheduleCronFieldDayOfMonth: string;
  scheduleCronFieldMonth: string;
  scheduleCronFieldDayOfWeek: string;
  scheduleErrConflict: string;
  scheduleErrEnded: string;
  scheduleErrNotFound: string;
  scheduleErrSubagent: string;
  scheduleErrZone: string;
  scheduleErrNotFuture: string;
  scheduleErrInterval: string;
  scheduleErrInvalid: string;
  scheduleErrInternal: string;
  scheduleErrOffline: string;
  scheduleDeleteTitle: (title: string) => string;
  scheduleDeleteConfirm: string;
  scheduleDeleteConfirmAction: string;
  scheduleDeleteFailed: string;
  scheduleDeleteNote: string;
  scheduleRecords: string;
  scheduleRecordsEmpty: string;
  scheduleRecordsLoading: string;
  scheduleRecordsMore: string;
  scheduleRecordsUnavailable: string;
  scheduleRecordsPruned: (days: number, records: number) => string;
  scheduleRecordsFailed: (detail: string) => string;
  scheduleRecordsRetry: string;
  scheduleRecordsMissing: string;
  scheduleRecordsCursorLost: string;
  scheduleRecordsOffline: string;
  scheduleRecordNoPrompt: string;
  scheduleRecordTitle: (occurrence: string, delivered: string) => string;
  /** 视图范围与筛选（同一份全局目录上的两种视图）。 */
  scheduleScopeLabel: string;
  scheduleFilterLabel: string;
  scheduleViewSession: string;
  scheduleViewAll: string;
  scheduleFilterAll: string;
  scheduleFilterActive: string;
  scheduleFilterPaused: string;
  scheduleFilterEnded: string;
  scheduleEmptyAll: string;
  scheduleEmptyFilter: string;
  scheduleEmptyAllHint: string;
  /** 手动创建。 */
  scheduleNew: string;
  scheduleCreateTitle: string;
  scheduleCreate: string;
  scheduleCreated: string;
  scheduleFieldTitle: string;
  scheduleFieldTitlePlaceholder: string;
  scheduleFieldPrompt: string;
  scheduleFieldPromptPlaceholder: string;
  scheduleFieldTarget: string;
  /** 目标为会话时的目标会话字段名（候选列表可能包含非当前会话）。 */
  scheduleFieldSession: string;
  scheduleTargetSession: string;
  scheduleTargetNewOnce: string;
  scheduleTargetNewOnceHelp: string;
  scheduleTargetNew: string;
  scheduleTargetNewHelp: string;
  scheduleFieldCwd: string;
  scheduleFieldWorkspace: string;
  scheduleTargetUngrouped: string;
  scheduleTargetWorkspaceMissing: string;
  scheduleTargetWorkspacePending: string;
  /** 投递目标为会话、但还没选中任何会话时的占位项。 */
  scheduleChooseSession: string;
  scheduleCwdDefault: string;
  scheduleNewSessionInterval: (interval: string) => string;
  scheduleNewSessionIntervalUnknown: string;
  /** 立即运行（本地确认门；不改变原计划时刻）。 */
  scheduleRunNow: string;
  scheduleRunAria: (title: string) => string;
  scheduleRunConfirmTitle: string;
  scheduleRunConfirmNote: string;
  scheduleRunConfirmAction: string;
  scheduleRunQueued: string;
  scheduleRunPending: string;
  /** 运行状态与间隔限制。 */
  scheduleExecutionActive: string;
  scheduleDeliveryFloor: (time: string) => string;
  scheduleDelete: string;
  schedulePause: string;
  scheduleResume: string;
  schedulePauseAria: (title: string) => string;
  scheduleResumeAria: (title: string) => string;
  scheduleCapabilityLegacy: string;
  scheduleCapabilityUnknown: string;
  /** 编辑（名称 / 指令 / 目标）与冲突重放。 */
  scheduleEditTitle: string;
  scheduleConflictNotice: string;
  scheduleReapply: string;
  scheduleErrUnsupported: string;
  scheduleErrStale: string;
  scheduleErrInvalidPrompt: string;
  scheduleErrInvalidTarget: string;
  scheduleErrTargetArchived: string;
  scheduleStatusActive: string;
  /** 斜杠命令 */
  commands: string;
  commandsEmpty: string;
  /** `/` 列表里标记「这条是技能，不是可执行的斜杠命令」。 */
  skillTag: string;
  /** 文件附件上传失败（芯片上给重试）。 */
  /** 上传失败且**拿不到服务端原因**时的兜底文案。 */
  uploadFailed: string;
  /**
   * 上传失败芯片的悬停说明：`reason` 是服务端/宿主给的真实原因（可能本身是
   * `@` 标记，调用方先过 `resolveText` 再进来），换行后接「点击重试」。
   */
  uploadFailedReason: (reason: string) => string;
  /** 有附件没上传成功、发送时被跳过（文件名预览 + 总个数）。 */
  uploadIncomplete: (names: string, count: number) => string;
  /** 还没有会话（连不上服务器），附件传不上去。 */
  uploadNoSession: string;
  /** 接入时没有可用会话、整批拒收的三句原因（见 controller 的 rejectIntakeWithoutSession）。 */
  attachBackendOffline: string;
  attachNeedsWorkspace: string;
  attachSessionUnavailable: string;
  /** @ 提及 */
  mentionFiles: string;
  /** @ 列表里**对话候选**那一组的标题（官方 `reference.section.sessions`）。 */
  mentionSessions: string;
  mentionEmpty: string;
  /** 编辑过的会话标题没有匹配候选时的说明。 */
  mentionSessionsEmpty: string;
  /** 仅会话候选时的键位提示，不显示目录导航。 */
  mentionSessionsHint: string;
  /**
   * 菜单空着、而且原因是**这个窗口还没有工作目录**时的说明（空态下 `/` 与 `@` 都是
   * 会话作用域的服务端目录，没有目录就没有候选）。见 `messages.ts` 同名条目。
   */
  menuNoWorkspace: string;
  /**
   * `/` 命令菜单底部的键位提示：与 `mentionHint` 同一套写法，**去掉 Tab**
   * （命令候选是平铺列表，没有可进入的目录）。见 `messages.ts` 同名条目。
   */
  commandHint: string;
  mentionHint: string;
  /** @ 列表里「返回上一层目录」那一行的无障碍标题与悬停说明。 */  mentionParent: string;
  /**
   * 目录行右侧的「Tab 进入目录」提示（官方 `reference.drill.*`：徽标写 `Tab`，
   * 文字说明「进入目录」）。Enter / 点击该行是**引用整个目录**，两者口径不同。
   */
  mentionDrill: string;
  /**
   * 「进入目录」那个键的键帽文字（官方 `reference.drill.key`，中英都是 `Tab`——
   * 键名不翻译，但按双语规则仍走词典，免得在组件里写死字符串）。
   */
  mentionDrillKey: string;
  /** 对话候选没有工作目录时的占位（官方 `reference.candidate.noCwd`）。 */
  mentionNoCwd: string;
  /**
   * 正文里 `@` 引用做成链接之后的悬停提示（`webview/mentionLinks.ts` 判种类）。
   *
   * 文件引用不给「打开这个文件」——链接外观已经说明单击能打开；目录与会话保留
   * 去向说明（资源管理器 / 新标签页），那不是从外观猜得到的。
   */
  mentionOpenSession: string;
  /**
   * 文件链接的本机原件提示（正文锚点 / 行内代码 / 已发出的 `@` 引用共用）。
   * 参数是平台 Alt 标签：macOS `Option`，其余 `Alt`。
   */
  openRealFileHint: (alt: string) => string;
  /** 清单内特殊类型文件：按住 Ctrl/Cmd 单击，用系统默认程序打开本机原件。 */
  openWithDefaultHint: (modifier: string) => string;
  openWithConfiguredHint: (modifier: string) => string;
  /** 工作区内目录的悬停说明：Ctrl/Cmd 或 Alt 直接打开系统资源管理器。 */
  folderSystemHint: (modifier: string, alt: string) => string;
  running: string;
  /** 运行状态的计时文案（时长由 `turnClock` 格式化，末尾的点由 `<Ellipsis />` 画）。 */
  runningElapsed: (duration: string) => string;
  queued: string;
  queueResume: string;
  queueRemove: string;
  /** 把排队消息取回输入框重新编辑。 */
  queueEdit: string;
  queueMediaOnly: string;
  /**
   * 队列行行首的「这条带附件」标记（`[含附件]`）。见 `messages.ts` 同名条目。
   */
  queueHasAttachment: string;
  /**
   * 发送失败那一行上的两个动作（用户 2026-09-25 口径）。
   *
   * 「重发」= 先删掉这一行再按普通发送重走一遍；「撤回」= 只删掉这一行（不把正文
   * 塞回输入框）。失败原因跟在它们后面，见 `sendFailed` 那几个宿主标记。
   */
  resend: string;
  retract: string;
  /** 宿主发来的失败原因（`@sendFailed:<detail>`）。 */
  sendFailed: (detail: string) => string;
  /** 连不上 DSH，什么都没发出去。 */
  sendNoConnection: string;
  /** 没有可发送的内容（附件表示不出来、又没有正文）。 */
  sendEmpty: string;
  /** 会话已关 / 连接断了，始终没收到服务端确认。 */
  sendUnconfirmed: string;
  runningHint: string;
  /** 队列非空时的运行提示：ESC 除了中止，还会把队首消息发出去。 */
  runningHintQueue: string;

  thinking: string;
  /** diff 行数超上限时的截断提示。 */
  diffTruncated: string;

  /** 自动载入的提示词节点：把来源映射成人类可读标签。 */
  injectedSystemPrompt: string;
  injectedRuntimeContext: string;
  injectedAgentInstructions: string;
  injectedSkillCatalog: string;
  /**
   * 上下文注入节点的**标题**（官方 `message.contextInjection` =「上下文注入」）。
   *
   * 用户 2026-09-14 要求与 Web 一致：非系统提示词的注入（插件注入、项目指令、
   * 技能目录、运行时上下文…）在 Web 上**统一**叫「上下文注入」，具体来源放在右侧。
   * 我们此前按来源各起一个名字（「插件上下文」等），标题与 Web 不一致。
   */
  injectedContext: string;
  /** 跨会话召回的标题（官方 `message.contextRecall` =「跨会话召回」）。 */
  injectedRecall: string;
  /** 自动载入节点的字数标注，如「7.0K 字符」。 */
  injectedChars: (chars: string) => string;

  approvalTitle: string;
  allow: string;
  allowAlways: string;
  reject: string;
  /** 审批卡上的「调用标识」（工具调用的 callId）。 */
  callId: (id: string) => string;
  questionHead: string;
  questionPlaceholder: string;
  submit: string;
  /**
   * 依次问答时的进度（官方 `QuestionComposer` 的分页只给一个 `N/M` 数字，
   * 这里给出带「题」的完整短语——中文没有 the 这类冠词，拼串翻不准）。
   */
  questionStep: (index: number, total: number) => string;
  /** 依次问答的上一题 / 下一题（官方 `nav.prev` / `action.next`）。 */
  questionPrev: string;
  questionNext: string;
  /** 答完收缩后的摘要（「已作答 N 题」）。 */
  questionAnswered: (count: number) => string;
  questionPartial: (answered: number, total: number) => string;
  /** 被撤回的提问（Host 取消了这次提问 / 轮次中止）的摘要（「已取消 N 题」）。 */
  questionCancelled: (count: number) => string;
  /** 自定义回答那一行的**标题**（它是个「标题 + 输入框」的组合组件）。 */
  questionCustomTitle: string;
  /** 自定义回答那一行的无障碍说明（它和普通选项一样可以选，只是带编辑框）。 */
  questionCustomAria: string;
  /**
   * 问卷记录复制载荷里的「回答」前缀（官方 `reply.answerLabel`：「回答：」/「Answer: 」）。
   * 标签自带分隔符，调用方直接接答案值，不再补冒号——中英文的标点与空格不同。
   */
  questionAnswerLabel: string;
  /** 问卷记录里没人作答的那道题（官方 `reply.skipped`：「已跳过」/「Skipped」）。 */
  questionAnswerSkipped: string;
  /**
   * 待答卡上的「放弃整组问题」（官方 `nav.cancel` 逐字）：点了不是回答，宿主回
   * `rejected` + `ASK_CANCELLED` 把整份等待收场（见 `Rows.tsx` 的 `dismiss`）。
   */
  questionDismissAll: string;
  /**
   * 计划审阅卡（`exit_plan_mode`）的文案，与官方 `dsh-client-ui-user-questions`
   * 的 `plan.*` 词条逐字对齐：条带「计划待审」+ 三个决定
   * （确认执行 / 拒绝 / 去聊天里说）。
   */
  planReviewHeader: string;
  planReviewApprove: string;
  planReviewDecline: string;
  planReviewDiscuss: string;
  /** 授权卡（`intent.kind === "approval"`）的无障碍区域名。 */
  approvalQuestionAria: string;
  /** 授权卡条带（官方 `approval.waiting`）。 */
  approvalQuestionWaiting: string;
  approvalRejectAlways: string;
  approvalRememberAllowOnly: string;
  approvalRemember: string;
  approvalRememberForApp: string;
  approvalRiskLabel: string;
  approvalRiskTitle: string;
  /** 风险说明正文，段落之间以空行分隔。 */
  approvalRiskNotice: string;

  copy: string;
  /**
   * 复制成功的 1s 里给读屏的那句话：按钮视觉上只有一枚对勾、提示层也只有对勾，
   * 这句文字只走 `sr-only` 的 live region（宿主不再发「已复制」toast）。
   */
  copied: string;
  /** 正文右键菜单第二项：把选中文字以引用块插进输入框（引用自己占整行）。 */
  quoteSelection: string;
  /** 复制图片失败（跨域图污染画布 / 剪贴板写不进去）——界面自产的提示。 */
  imageCopyFailed: string;
  /** 图片右键菜单第二项：另存到用户选的路径（宿主弹保存对话框）。 */
  imageSave: string;
  /** 原图浮层右键菜单的「复原」：缩放与拖动之后回到适配视口、居中的状态。 */
  imageReset: string;
  /** 保存图片失败（字节取不回来 / 写盘失败）。宿主发出。 */
  imageSaveFailed: string;
  stopped: string;

  connecting: string;
  connectionFailed: string;
  /** 连接条按钮：用户显式拉起一套**内部**后台（内部不存在时的主动作）。 */
  startInternal: string;
  /** 连接条按钮：连内部后台——有则接上、无则拉起（与「启动内部 DSH」同一套逻辑）。 */
  connectInternal: string;
  /** 连接条按钮：连 `dshChat.url` 那个外部地址。 */
  connectExternal: string;
  /** 连接条按钮：桌面端**不在跑**时拉起它（配了 `dshChat.desktopExecutable` 才出现）。 */
  startDesktop: string;
  /** 连接条按钮：桌面端**已在跑**，接上它内置的那套服务。 */
  connectDesktop: string;
  /** 连接条按钮：让守护进程把内部 dsh 重起一个（仅本窗口持有控制连接时出现）。 */
  restartInternal: string;
  /** 连接条（已连接但服务不回应）：内部 DSH，本窗口可以重启它。 */
  unresponsiveInternal: string;
  /** 同上：桌面端内置服务，只能由用户在桌面端里退出重开。 */
  unresponsiveDesktop: string;
  /** 同上：外部 DSH 或本窗口无权重启的内部 DSH，只能等。 */
  unresponsiveServer: string;
  /** 「连接外部 DSH」置灰时的悬停提示（没配 `dshChat.url`）。 */
  externalDisabledHint: string;
  /** 连接条：正在**拉起**一套内部后台。 */
  startingInternal: string;
  /** 连接条：正在连已经在跑的内部后台。 */
  connectingInternal: string;
  /** 连接条：正在连外部地址（带地址）。 */
  connectingExternal: (baseUrl: string) => string;
  /** 连接条：正在**拉起** DSH 桌面端（桌面端不在跑时的那一档）。 */
  startingDesktop: string;
  /** 连接条：正在连桌面端内置的那套服务。 */
  connectingDesktop: string;
  /**
   * 连接条按钮：停掉**正在进行的连接**。
   *
   * 它绑定的是"界面正在连接"（`connection === "connecting"`，含首轮连接与失败后的重连循环），
   * **不绑定 `reconnecting`**——那个字段只描述"循环还在不在跑"（见 `ChatState.reconnecting`）。
   * 用户 2026-09-15 口径：只要在连接，就得有个按钮能停下来。
   */
  stopReconnect: string;
  /** 连接条按钮：打开扩展的输出通道看原因。 */
  showLogs: string;
  /**
   * 连接条（按钮态）的**两轴**状态短语：左轴内部、右轴外部，拼成
   * 「内部 DSH：未运行 · 外部 DSH：可达」这样一行（见 `App.tsx` 的 `ConnectionBar`）。
   * 两轴各自三态：内部多一档「未配置」（`dshChat.command` 留空 = 没有那一轴）。
   */
  statusInternalRunning: string;
  statusInternalNotRunning: string;
  /** 内部那一轴不存在（没配启动命令）——与 `statusExternalUnconfigured` 同口径。 */
  statusInternalUnconfigured: string;
  statusExternalReachable: string;
  statusExternalUnreachable: string;
  statusExternalUnconfigured: string;
  /** 两轴之间的分隔符（中英都是 ` · `）。 */
  statusSeparator: string;
  /** 外部服务器要求授权时的「输入令牌」按钮。 */
  enterToken: string;
  /** 连接失败条：外部服务器要令牌，而自动获取的那个没被接受。 */
  authNeedsToken: string;
  authUnavailable: string;
  /** 连接失败条：令牌连续被拒。 */
  authTokenRejected: string;
  /** 连接失败条：连接断开，正在重连。 */
  connectionLost: string;
  /** 连接条：发起「重启内部 DSH」的窗口正在等新地址（不是被动掉线）。 */
  restartingInternal: string;
  /** 连接失败条：dsh 进程起不来（原因来自 spawn）。 */
  serverSpawnFailed: (detail: string) => string;
  /** 连接失败条：后台没能就绪（缺地址或令牌；**不再有"等超时"这一档**）。 */
  serverNotReady: string;
  /** 连接条：该地址上一次都没应答过（**仍在重试**，直到连通或用户点「停止连接」）。 */
  serverUnreachable: (baseUrl: string) => string;
  /** 连接失败条：读不到桌面端要用的本机凭据（DSH 主目录里没有会话密钥）。 */
  desktopCredentialMissing: string;
  /** 连接失败条：桌面端拒了本扩展签发的会话凭据（通常是两边 DSH 主目录不一致）。 */
  desktopCredentialRejected: string;
  /** 连接失败条：桌面端可执行文件起不来（原因来自 spawn）。 */
  desktopSpawnFailed: (detail: string) => string;
  /** 连接失败条：桌面端已拉起，但没等到它的内置服务就绪。 */
  desktopNotReady: string;
  /** 连接失败条：拉起的桌面端进程刚启动就退出（参数是退出码，拿不到时为空串）。 */
  desktopExited: (code: string) => string;
  /** 连接失败条末段：服务器日志尾部（原文照贴，不翻译）。 */
  serverLogTail: (tail: string) => string;
  /** 通知：在共享后台的窗口里执行「重启服务器」，后台已由本窗口接管重起。 */
  sharedRestarted: string;

  searchSessions: string;
  searchMore: string;
  searchLoadingMore: string;
  searchTitleOnlyError: string;
  searchRetry: string;
  searchIndexFailed: string;
  searchNoMatches: string;
  searchMoreHint: string;
  /** 历史抽屉的范围选择器（独立于归档切换）。 */
  historyScope: string;
  historyScopeRoots: string;
  /** 当前范围没有任何会话（区别于「从来没有历史对话」）。 */
  noScopedSessions: string;
  today: string;
  earlier: string;
  noSessions: string;
  untitled: string;
  runningTag: string;
  /**
   * 分支（`session/fork`）会话在历史列表里的标题前缀。
   *
   * 分支**继承源会话的标题**（官方 wire 端点没有 `increaseTitle` 字段），
   * 不前缀的话历史里就是两条一模一样的标题。带标题参数，避免在组件里拼串。
   *
   * 两种语言都用**半角冒号 + 一个空格**与标题分隔（用户口径）：
   * `分支: 标题` / `Fork: Title`。
   */
  forkedTitle: (title: string) => string;
  /**
   * 历史列表行内操作：复制该会话的 ID。
   *
   * 与归档 / 删除不同，这颗按钮**不受「运行中 / 当前会话」限制**——当前会话也要能
   * 复制自己的 ID（用户 2026-10-01 口径），所以它在每一个会话行上都存在。
   */
  copySessionId: string;
  /** 历史列表行内操作：归档（服务端从工作区移出）。 */
  archive: string;
  /** 归档视图入口按钮 / 抽屉标题。 */
  archiveList: string;
  /** 旧版本机删除的入口提示。 */
  deleteSession: string;
  deleteSessionConfirm: string;
  /** 官方永久删除的入口提示（只在该连接确认支持官方删除时出现）。 */
  deleteSessionServer: string;
  noArchivedSessions: string;
  /** 历史列表多选：每行复选框的无障碍名与悬停提示（带会话标题）。 */
  selectSession: (title: string) => string;
  /**
   * 抽屉顶部那颗**多选形态开关**（用户 2026-10-15 口径：在归档切换按钮左边，与它
   * 同一套切换制）。点开才长出复选框与批量工具条，再点一次退出。
   */
  multiSelect: string;
  /** 多选形态开关已打开时的提示（同一个按钮，文字说明这次点击会退出）。 */
  multiSelectExit: string;
  /**
   * 历史列表多选：运行中的会话与当前会话的复选框禁用时的提示。
   *
   * 这两类宿主会拒（见 controller 的 `deleteSession`），所以批量操作不能把它们选进来。
   */
  selectLocked: string;
  /**
   * 多选工具条那颗翻转按钮的两种文字：还有没选中的就显示「全选」，已经全选就是
   * 「取消全选」（用户 2026-10-15 口径）。判据在 `../sessionSelection.ts`。
   */
  selectAll: string;
  selectNone: string;
  /** 多选工具条：已选数量；二次确认删除期间由 `deleteSelectedConfirm` 顶替。 */
  selectedCount: (count: number) => string;
  /** 多选工具条三个按钮的**短标签**（完整说明分别见 `archive` / `unarchive` / `deleteSession`）。 */
  batchArchive: string;
  batchUnarchive: string;
  batchDelete: string;
  /** 恢复归档（行内按钮的提示，也是多选工具条上那颗按钮的完整说明）。 */
  unarchive: string;
  /**
   * 多选删除的二次确认：第一次点击只把工具条切到红字提示，再点一次才真的删。
   * 与行内垃圾桶同一条口径（`DELETE_ARM_MS`），只是这里要报出**影响几条**。
   */
  deleteSelectedConfirm: (count: number) => string;

  contextUsed: (percent: number, used: string, total: string) => string;
  ctxUnavailable: string;
  toolbarTokensLabel: string;
  /** 聊天页「更多操作」菜单与特殊配置入口。 */
  moreActions: string;
  extensionSettings: string;
// ---- DSH 控制面板（独立编辑器标签页，src/controlPanelUi/）----
  /** 控制面板标题，也是「更多操作」菜单条目文案。 */
  controlPanel: string;
  controlPanelSubtitle: string;
  controlPanelRefresh: string;
  controlPanelRefreshing: string;
  controlPanelRefreshHint: string;
  controlPanelSectionConnection: string;
  controlPanelSectionServices: string;
  controlPanelSectionSettings: string;
  controlPanelSectionDiagnostics: string;
  controlPanelLoading: string;
  controlPanelConnectionConnected: string;
  controlPanelConnectionConnecting: string;
  controlPanelConnectionStopped: string;
  controlPanelConnectionError: string;
  controlPanelTargetInternal: string;
  controlPanelTargetExternal: string;
  controlPanelTargetDesktop: string;
  controlPanelTargetNone: string;
  controlPanelActualAddress: string;
  controlPanelNoActualAddress: string;
  controlPanelDetail: string;
  controlPanelUnresponsive: string;
  controlPanelBusy: string;
  controlPanelOpenInBrowser: string;
  controlPanelDisconnect: string;
  controlPanelDisconnectHint: string;
  controlPanelStartAndConnect: string;
  controlPanelSwitchHere: string;
  controlPanelConnectInternal: string;
  controlPanelStopInternal: string;
  controlPanelRestartInternal: string;
  controlPanelConnectExternal: string;
  controlPanelReconnectExternal: string;
  controlPanelReconnectInternal: string;
  controlPanelSetToken: string;
  controlPanelConnectDesktop: string;
  controlPanelOpenDesktopButton: string;
  controlPanelReconnectDesktop: string;
  controlPanelUnconfigured: string;
  controlPanelNotRunning: string;
  controlPanelRunning: string;
  controlPanelChecking: string;
  controlPanelOccupied: string;
  controlPanelUnreachable: string;
  controlPanelAvailable: string;
  controlPanelNeedsAuth: string;
  controlPanelConnected: string;
  controlPanelCurrentTarget: string;
  controlPanelControlled: string;
  controlPanelInternalDescription: string;
  controlPanelExternalDescription: string;
  controlPanelDesktopDescription: string;
  controlPanelInternalRunningHint: string;
  controlPanelInternalNotRunningHint: string;
  controlPanelInternalNotConfiguredHint: string;
  controlPanelInternalNoControlHint: string;
  controlPanelExternalNotConfiguredHint: string;
  controlPanelExternalCheckingHint: string;
  controlPanelExternalOccupiedHint: string;
  controlPanelExternalUnreachableHint: string;
  controlPanelExternalAvailableHint: string;
  controlPanelExternalNeedsAuthHint: string;
  controlPanelExternalConnectedHint: string;
  controlPanelDesktopNotConfiguredHint: string;
  controlPanelDesktopConnectedHint: string;
  controlPanelDesktopRunningHint: string;
  controlPanelDesktopNotRunningHint: string;
  controlPanelConfiguredAddress: string;
  controlPanelConfiguredExecutable: string;
  controlPanelNotSet: string;
  controlPanelStopNeedsControl: string;
  controlPanelSettingsIntro: string;
  controlPanelSettingsWindowNote: string;
  controlPanelSettingsRemoteNote: string;
  controlPanelSettingAutoConnect: string;
  controlPanelSettingAutoConnectDesc: string;
  controlPanelSettingCommand: string;
  controlPanelSettingCommandDesc: string;
  controlPanelSettingCommandMultiline: string;
  controlPanelSettingUrl: string;
  controlPanelSettingUrlDesc: string;
  controlPanelSettingDesktopExecutable: string;
  controlPanelSettingDesktopExecutableDesc: string;
  controlPanelSettingIdle: string;
  controlPanelSettingIdleDesc: string;
  controlPanelSettingInternalCa: string;
  controlPanelSettingInternalCaDesc: string;
  controlPanelSettingExternalCa: string;
  controlPanelSettingExternalCaDesc: string;
  controlPanelSettingTrustSystem: string;
  controlPanelSettingTrustSystemDesc: string;
  controlPanelScopeWindow: string;
  controlPanelScopeMachine: string;
  controlPanelPending: string;
  controlPanelUnsaved: string;
  controlPanelSave: string;
  controlPanelSaving: string;
  controlPanelDiscard: string;
  controlPanelSettingsSaved: string;
  controlPanelExternalChanged: string;
  controlPanelLoadLatest: string;
  controlPanelSettingInvalidIdle: string;
  controlPanelSettingInvalidLine: string;
  controlPanelSettingInvalidType: string;
  controlPanelSettingSaveFailed: string;
  controlPanelSettingUnavailable: string;
  controlPanelSettingInvalid: string;
  controlPanelPendingCommandHint: string;
  controlPanelPendingSwitchHint: string;
  controlPanelApplyPending: string;
  controlPanelOpenNativeSettings: string;
  controlPanelDirtyCount: (count: number) => string;
  controlPanelDiagnosticsIntro: string;
  controlPanelCopyDiagnostics: string;
  controlPanelDiagnosticsCopied: string;
  controlPanelDiagnosticsCopyFailed: string;
  controlPanelViewLogs: string;
  controlPanelDiagServerState: string;
  controlPanelDiagTarget: string;
  controlPanelDiagActualAddress: string;
  controlPanelDiagOwnership: string;
  controlPanelDiagHostCount: string;
  controlPanelDiagDetail: string;
  controlPanelDiagProcesses: string;
  controlPanelDiagRendezvous: string;
  controlPanelDiagSupervisorLog: string;
  controlPanelDiagExtensionLog: string;
  controlPanelDiagLogTail: string;
  controlPanelDiagEmpty: string;
  controlPanelOwnershipSelf: string;
  controlPanelOwnershipPeer: string;
  controlPanelOwnershipExternal: string;
  controlPanelOwnershipDesktop: string;
  controlPanelOwnershipUnknown: string;
  controlPanelHostCount: (count: number) => string;
  controlPanelDiagProcessSupervisor: (pid: number) => string;
  controlPanelDiagProcessServer: (pid: number) => string;
  controlPanelDiagProcessSeparator: string;
  controlPanelDiagNone: string;
  /** 特殊配置对话框的共用标题（工具栏保留优先级 + 文件打开方式两个页签）。 */
  specialPreferencesTitle: string;
  toolbarPreferencesTitle: string;
  toolbarPreferencesIntro: string;
  toolbarPreferencesEnabled: string;
  toolbarPreferencesHidden: string;
  toolbarPreferencesNoneEnabled: string;
  toolbarPreferencesNoneHidden: string;
  toolbarPreferencesReset: string;
  toolbarPreferencesHide: string;
  toolbarPreferencesEnable: string;
  toolbarPreferencesHideItem: (name: string) => string;
  toolbarPreferencesEnableItem: (name: string) => string;
  toolbarPreferencesMoveUp: (name: string) => string;
  toolbarPreferencesMoveDown: (name: string) => string;
  /** 特殊配置的「文件打开方式」页签。 */
  filePreferencesTitle: string;
  /** 「文件打开方式」页签顶部的开关：普通单击能直接打开文件的入口是否默认打开本机原件。 */
  filePreferencesOpenRealLabel: string;
  filePreferencesOpenRealDescription: string;
  filePreferencesListTitle: string;
  /** 添加与筛选共用的输入框没有命中任何已配置类型时的提示。 */
  filePreferencesFilterNoMatch: string;
  filePreferencesNone: string;
  filePreferencesAsk: string;
  fileExtensionless: string;
  filePreferencesStatusUnavailable: string;
  filePreferencesUnavailableOption: (label: string) => string;
  /** 「添加或筛选文件类型」输入框的标题与无障碍名（添加与筛选共用同一输入框）。 */
  filePreferencesAddLabel: string;
  filePreferencesAddPlaceholder: string;
  filePreferencesAdd: string;
  filePreferencesInvalid: string;
  filePreferencesDuplicate: (extension: string) => string;
  filePreferencesRemove: (extension: string) => string;
  filePreferencesChoiceFor: (extension: string) => string;
  filePreferencesReset: string;
  fileOpenChoiceVsCode: string;
  fileOpenChoiceVsCodeReal: string;
  fileOpenChoiceExternalDefault: string;
  fileOpenChoiceExternalOther: string;
  fileOpenChoiceRevealFolder: string;
  /** 「选择打开方式」对话框标题与各选项文案。 */
  fileOpenTitle: string;
  fileOpenVsCodeReal: string;
  fileOpenVsCodeReadonly: string;
  fileOpenExternalDefault: string;
  fileOpenExternalOther: string;
  fileOpenRevealFolder: string;
  fileOpenRemember: (extension: string) => string;
  fileOpenRememberExtensionless: string;
  toolbarPreferencesEffort: string;
  toolbarPreferencesAttach: string;
  toolbarPreferencesSpeed: string;
  toolbarPreferencesPermission: string;
  toolbarPreferencesPreset: string;
  toolbarPreferencesContext: string;
  toolbarPreferencesProvider: string;
  /** 悬停上下文占用时的明细行（标签 + 数值）。 */
  ctxDetailCached: string;
  /**
   * 悬停明细里的 Token 用量行标签（用户 2026-11-20 口径：位置在缓存命中率**上方**，
   * 数值是会话累计的总数，只此一行——计费桶明细不显示）。
   */
  ctxDetailTokens: string;
  /**
   * 工具栏里**独立**的缓存命中率元素（最低优先级那一档，位置在上下文容量数值右边，
   * 形如 `98.7%HIT`）。
   *
   * 参数是**不含 `%` 的百分比文本**（算法见 `cacheHit.ts`）；中英文两份文案是
   * **同一句**（用户 2026-10-10 口径：`HIT` 通用，不做语言区分）。
   */
  ctxCacheHit: (percent: string) => string;
  ctxDetailSystem: string;
  ctxDetailTools: string;
  ctxDetailMessages: string;
  /** 速度值悬停明细（全日志会话统计），行标签与 Web「会话统计」对话框对齐。 */
  statsLlmTime: string;
  statsToolTime: string;
  statsTtft: string;
  statsSpeed: string;
  /**
   * 悬停明细的标题：**必须**说清这份明细的口径是全日志的会话统计。
   *
   * 工具栏上直接显示的那个 tps 是**最近一条助手消息**的解码窗口吞吐（逐 token
   * 变化），明细里的是**全会话累计**（Σ 输出 token ÷ Σ 解码窗口）——两者本来就
   * 不是同一个数（用户 2026-09-14 就是被这一点问住的）。标题让口径写在脸上。
   */
  statsTitle: string;
  /** Markdown 脚注区的无障碍标题（官方 `markdown.footnotes`，视觉上隐藏）。 */
  markdownFootnotes: string;
  /**
   * 模型不支持图片输入时的提示（已按文件上传的张数 + 模型名）。
   *
   * 这是**整批**原因（这一批里每一张都进不了内容块），所以汇总成一条而不是逐张发。
   */
  imageFilesUploaded: (count: number, model: string) => string;
  /** 排队消息取回编辑时，附件无法还原的提示。 */
  queueAttachmentsLost: string;
  /** 排队消息拿不到可重发内容时的提示。 */
  queueContentLost: string;
  /** 排队消息没能发出时的提示（两种收场各自在界面上看得见，见 messages.ts 的同名条目）。 */
  queueDispatchFailed: string;
  /** 续发队列的结果没能确认或明确失败（队列仍在待发送列表里，请用户检查）。 */
  queueResumeFailed: string;
  /** 已确认当前服务端没有续发队列的端点（缺路由），与业务拒绝 / 传输失败分开说明。 */
  queueResumeUnsupported: string;
  turnFailed: string;
  turnAuthFailed: string;
  turnAccountTokenInvalid: string;
  interrupted: string;
  compacted: string;
  /** 模型调用失败后自动重试（第几次 / 共几次）。 */
  llmRetry: (attempt: number, max: number) => string;
  /** 同上，但服务端没给重试上限。 */
  llmRetryAlways: (attempt: number) => string;
  unknownEvent: (type: string) => string;
  toolRead: string;
  toolWrite: string;
  toolEdit: string;
  toolRun: string;
  toolGrep: string;
  toolGlob: string;
  toolWebSearch: string;
  toolWebFetch: string;
  toolSearch: string;
  /** 官方 `TOOL_TITLE_KEYS` 里各工具的**自有标题**（不套用变体名）。 */
  toolPwsh: string;
  toolReadImage: string;
  /**
   * cordis 工具自有标题，由 TOOL_TITLE_KEYS 动态查表；缺键会露出工具 id，TS 不报错。
   * scripts/i18n.test.ts 核对两份词典；见 docs/design-messages.md。
   */
  toolInspect: string;
  toolRunCordis: string;
  toolStopCordis: string;
  toolRemoveCordis: string;
  /** `others` 变体的兜底标题（官方 `tool.title.generic`）。 */
  toolGeneric: string;
  toolCode: string;
  /** 程序调用展开体里源码行的标题（官方 `tool.title.code`）。 */
  toolSourceCode: string;
  /** `skill` 工具的自有标题（官方 `SkillRow` 的 `row.title`）。 */
  toolSkill: string;
  /** `apply_patch` 的自有标题（官方 `tool.title.applyPatch`）。 */
  toolApplyPatch: string;
  /** `present` 行的标题与状态（官方 `PresentRow` 的 `row.*`）。 */
  toolPresentTitle: string;
  toolPresentDelivering: string;
  toolPresentDelivered: string;
  toolPresentFailed: string;
  toolPresentInterrupted: string;
  /** `read_image` 图片卡每张图的尺寸（官方 `row.imageSize` / `row.imageSizeDownscaled`）。 */
  toolImageSize: (width: number, height: number, bytes: number) => string;
  toolImageSizeDownscaled: (
    width: number,
    height: number,
    originalWidth: number,
    originalHeight: number,
    bytes: number,
  ) => string;
  /** 非零退出码的标注（官方 `terminal.exitCode`）。 */
  toolExitCode: (code: number) => string;
  /** 官方显式缺少退出码（不能当作成功）。 */
  toolNoExitCode: string;
  /** 被信号杀死的标注（官方 `terminal.signal`）。 */
  toolSignal: (signal: string) => string;
  /**
   * 工具行展开区底部那颗「在轨迹里查看这次调用」（官方 `row.inspect`「查看 / Inspect」）。
   *
   * 与 `toolInspect`（`cordis_inspect` 那只工具**自己的名字**）无关：这一条是动作，
   * 点了切到轨迹视图、选中并滚到这次调用那一行。
   */
  toolInspectCall: string;
  toolInspectCallTitle: string;
  /** 工具结果里图片的替代文本。 */
  toolImageAlt: string;
  /** 运行中工具行的状态点标签（官方 `row.running`）。 */
  /** 已停止（官方 `row.stopped`：中断，不是失败）。 */
  /** 失败（官方 `row.failed`）。 */

  // ---------- 工具卡（官方 `ReadBlock` / `SearchBlock` / `TerminalBlock` / `WebBlock`）
  //
  // 有卡片时展开区**不再渲染 IN/OUT**（参数 JSON 不进界面），所以这些标签与
  // 计数文案必须齐全：读了多少行、命中多少处、退出码是多少、来源截断没有。
  /** 卡片的通用「收起」（官方 `collapse`）。 */
  toolCollapse: string;
  toolCodeBlock: string;
  toolContentSize: (kb: number) => string;
  /** 代码块长内容底部那枚居中折展箭头的无障碍名（`CodeBlock` 的 `code-block-expand`）。 */
  codeBlockExpandAria: string;
  codeBlockCollapseAria: string;
  /** 读取卡：只读了一段时的「显示 X / Y 行」（官方 `read.window`）。 */
  readWindow: (shown: number, total: number) => string;
  /** 读取卡：中间那枚展开钮的文案（官方 `read.expandRest`）。 */
  readExpandRest: (count: number) => string;
  /** 读取卡：展开钮的无障碍名（官方 `read.expandAria`）。 */
  readExpandAria: (count: number) => string;
  /** 读取卡：收起钮的无障碍名（官方 `read.collapseAria`）。 */
  readCollapseAria: string;
  /** 搜索卡：路径结果的计数（官方 `search.paths`）。 */
  searchPaths: (shown: number) => string;
  /** 搜索卡：路径结果被截断时的计数（官方 `search.paths.truncated`）。 */
  searchPathsTruncated: (shown: number, total: number) => string;
  /** 搜索卡：命中结果的计数（官方 `search.matches`）。 */
  searchMatches: (shown: number, files: number) => string;
  /** 搜索卡：命中结果被截断时的计数（官方 `search.matches.truncated`）。 */
  searchMatchesTruncated: (shown: number, total: number, files: number) => string;
  /** 搜索卡：没有结果（官方 `search.noResults`）。 */
  searchNoResults: string;
  /** 搜索卡：展开 / 收起钮的无障碍名（官方 `search.expandAria` / `collapseAria`）。 */
  searchExpandAria: (count: number) => string;
  searchCollapseAria: string;
  /** 搜索卡：展开钮的文案（官方 `search.expandRest`）。 */
  searchExpandRest: (count: number) => string;
  /** 网页搜索卡：没有结果（官方 `web.noResults`）。 */
  webNoResults: string;
  /** 纯图搜索且没有查询文本时，工具行折叠摘要（官方 `tool.webSearch.conversationImage`）。 */
  webSearchByImage: string;
  /** 网页卡：来源列表被截断（官方 `web.sourcesTruncated`）。 */
  webSourcesTruncated: string;
  /** 网页获取卡：HTTP 状态码前缀（官方 `web.http`）。 */
  webHttp: string;
  /** 网页获取卡：正文被截断（官方 `web.contentTruncated`）。 */
  webContentTruncated: string;
  /** 终端卡：运行中 / 已完成 / 失败（官方 `terminal.running` / `done` / `failed`）。 */
  terminalRunning: string;
  terminalDone: string;
  terminalFailed: string;
  /** 终端卡：没有输出（官方 `terminal.noOutput`）。 */
  terminalNoOutput: string;
  /** 终端卡：输出区的展开 / 收起钮（官方 `terminal.expandAria` / `collapseAria`）。 */
  /** 待办工具行的标题（官方 `todo.rowTitle`）。 */
  toolTodoTitle: string;
  /** 待办进度：`{done}/{total} 已完成`（官方 `todo.completed`）。 */
  toolTodoProgress: (done: number, total: number) => string;
  /** 待办详情卡抬头（官方 `todo.diff.initial` / `compare` / `unavailable`）。 */
  toolTodoDiffInitial: string;
  toolTodoDiffCompare: string;
  toolTodoDiffUnavailable: string;
  /** 待办清单无变化（官方 `todo.diff.noChanges`）。 */
  toolTodoDiffNoChanges: string;
  /** 待办差异摘要计数（官方 `todo.diff.added` / `updated` / `removed`）。 */
  toolTodoDiffAdded: (count: number) => string;
  toolTodoDiffUpdated: (count: number) => string;
  toolTodoDiffRemoved: (count: number) => string;
  /** 未变化项折叠组标题（官方 `todo.diff.unchanged`）。 */
  toolTodoDiffUnchanged: (count: number) => string;
  /** 单行差异标注（官方 `todo.diff.addedItem` / `updatedItem` / `movedItem` / `removedItem`）。 */
  toolTodoDiffAddedItem: string;
  toolTodoDiffUpdatedItem: string;
  toolTodoDiffMovedItem: string;
  toolTodoDiffRemovedItem: string;
  /** 待办项状态（官方 `detail.todo.completed` / `in_progress` / `pending`）。 */
  toolTodoDetailCompleted: string;
  toolTodoDetailInProgress: string;
  toolTodoDetailPending: string;
  /** 待办清单为空（官方 `detail.todo.empty`）。 */
  toolTodoDetailEmpty: string;
  /** 待办面板抬头：标题 + 进度（完成数 / 总数），折叠时它是唯一的进度来源。 */
  todoPanelTitle: (done: number, total: number) => string;
  /** 达到输出 token 上限、回答被截断（官方 `turn-max-tokens` 节点）。 */
  maxTokens: string;

  /** 收藏：抽屉标题与顶栏 / 更多操作入口。 */
  bookmarks: string;
  bookmarksEmpty: string;
  /** 历史列表里那枚小书签的悬停说明。 */
  sessionBookmarked: string;
  bookmarkAdd: string;
  bookmarkRemove: string;
  bookmarkOpen: string;
  bookmarkUnreachable: string;
  /** 分支：从某个回复节点创建新的并行会话。 */
  branchFromHere: string;
  /** 分支创建失败的提示。 */
  branchFailed: string;
  /** 回放中有轮尾，但服务端没有对应的已存事件。 */
  branchUnavailable: string;
  /** 这条消息还取不到分支锚点（本轮尚未收尾）。 */
  branchNoAnchor: string;
  /** 分支按钮的禁用说明（运行中不能分支）。 */
  branchRunning: string;
  /** 会话列表里「这是分支」的角标。 */
  /** 历史：把窗口外的历史**一次全部**取回来（不再按「上一条用户消息」分段）。 */
  historyMore: string;
  /** 正在取更早的历史（按钮在此期间是不可点的）。 */
  historyLoading: string;
  /** 「回到最新」胶囊：脱贴后内容继续增长时的兜底入口（点击回底并恢复贴底）。 */
  jumpToLatest: string;
  /**
   * 消息通知（宿主权威的常驻提醒，见 `docs/design-notifications.md`）。
   *
   * 顶部常驻条只画**最近一条未确认**（没有就整块不渲染、不自动消失），抽屉按最近发生
   * 顺序列出当前会话与共享的通知并逐条标出确认状态。确认是一颗写明的按钮；抽屉里
   * 没有「一键全确认」。
   */
  notifications: string;
  notificationAcknowledge: string;
  /** 顶部那条的展开入口（打开通知抽屉；也是命令「查看消息通知」的界面落点）。 */
  notificationHistory: string;
  notificationsEmpty: string;
  notificationsUnacknowledged: string;
  notificationsAcknowledged: string;
  /** 发生次数（抽屉里 1 也显示；顶部只在重复发生时报）。 */
  notificationCount: (count: number) => string;
  /** 首次发生时刻（抽屉里作为最近发生时间的 title，不占额外一行）。 */
  notificationFirstAt: (time: string) => string;
  /** 没有会话归属的通知（所有视图都看得到）。 */
  notificationShared: string;
  /** 抽屉里会话 ID 那一格的标签。 */
  notificationSession: string;
  /** 会话查找条（Ctrl+F）的 aria 标签（查找框与整条共用）。 */
  findInChat: string;
  /** 会话查找框的占位文案。 */
  findPlaceholder: string;
  /** 会话查找：上一处命中的 title（键盘提示随文案给出）。 */
  findPrev: string;
  /** 会话查找：下一处命中的 title。 */
  findNext: string;
  /** 会话查找：关闭按钮的 title。 */
  findClose: string;
  /** 右侧轮次横条：整条导航的 aria 标签（官方 chat.turnNavigation.label）。 */
  turnRailLabel: string;
  /** 轮次横条的刻度：跳到第 {turn} 轮（已加载，官方 chat.turnNavigation.jump）。 */
  turnRailJump: (turn: number) => string;
  /** 轮次横条的刻度：先取历史再跳到第 {turn} 轮（窗口外，官方 chat.turnNavigation.jumpLoad）。 */
  turnRailJumpLoad: (turn: number) => string;
  /** 轮次横条的预览卡：没有提示词可预览时的兜底标题（官方 chat.turnNavigation.turn）。 */
  turnRailTurn: (turn: number) => string;
  /** 用户消息过长时默认折叠：展开。 */
  userMessageExpand: string;
  /** 用户消息过长时默认折叠：收起。 */
  userMessageCollapse: string;
  /** 运行中发消息：这一次的手势解析出 queue 时的按钮文案（判定在 `composerSend.ts`）。 */
  sendQueue: string;
  /** 运行中发消息：这一次的手势解析出 steer 时的按钮文案。 */
  sendSteer: string;
  /** 队列行：把这条排队消息改成插话（仅运行中可用）。 */
  queueSteer: string;
  /** 插话按钮的禁用说明（非运行中）。 */
  queueSteerUnavailable: string;
  /** 插话失败（服务端拒绝）。 */
  /** 服务端给了本扩展还不认识的状态：原样说明，不猜它已完成。 */
  jobUnknown: string;

  /** 后台任务停止按钮（两段式，官方 `kill.*` 同口径） */
  /** 正常档的悬停说明，带上任务名（官方 `kill.stop`）。 */
  jobStopTitle: (label: string) => string;
  /** `armed` 档的悬停说明：第一下已按，等第二次确认。 */
  jobStopConfirm: string;
  /** `armed` 档按钮上亮出的文字（官方 `kill.confirmAction`）。 */
  jobStopConfirmAction: string;
  /** 请求没被受理时短暂亮出的一档（官方 `kill.failed`）。 */
  jobStopFailed: string;

  /** 设置：字体大小。 */

  /** 设置：界面语言。 */
  /** 运行中的工具行展开后：`运行中 · 已用 {duration}`。 */
  toolRunning: string;
  /** 运行中的工具行展开后：说明为什么现在还没有输出。 */
  toolRunningHint: string;

  /** Office 行的三个动作标题（官方 `tool.title.office*`）。 */
  toolOfficeRender: string;
  toolOfficeConvert: string;
  toolOfficeRecalculate: string;
  /** CUA 动作行的通用标题（方法缺失或无标签时）。 */
  toolCuaTitle: string;
  /** CUA 动作行失败时的短摘要。 */
  toolCuaFailed: string;
  /** CUA 动作行失败摘要：`失败：{首行原因}`。 */
  toolCuaFailedWith: (reason: string) => string;
  /** CUA 动作被中断时的摘要。 */
  toolCuaStopped: string;
  /** CUA 文本详情：给输入的文本加引号。 */
  toolCuaQuoted: (text: string) => string;
  /** CUA 斜向滚动：垂直与水平两段详情。 */
  toolCuaPair: (first: string, second: string) => string;
  /** CUA 结果图片的文字占位：宽高与字节数。 */
  toolCuaImageSize: (width: number, height: number, bytes: number) => string;
  /** CUA 滚动详情：方向与行数（英文按单复数）。 */
  toolCuaScroll: (direction: CuaScrollDirection, count: number) => string;
  /** CUA 动作标签（官方 `action.*`）。 */
  toolCuaAction: (kind: CuaActionKind) => string;
  /** Timeline 任务卡的折叠行标题。 */
  toolTimelineUpdate: string;
  /** Timeline 进度区的无障碍标签。 */
  toolTimelineProgress: string;
  /** Timeline 距上次更新任务树的间隔说明。 */
  toolTimelineGap: (duration: string) => string;
  /** Timeline 回执只列出部分任务时的静态补充说明。 */
  toolTimelineMore: (count: number) => string;
  /** Timeline 间隔时长单位。 */
  toolTimelineMinutes: string;
  toolTimelineHours: string;
  /** Timeline 任务状态标签。 */
  toolTimelineStatus: (status: TimelineTaskStatus) => string;

  // ---------- 工具详情（官方 `ToolDetails` / `DetailsRow` 对齐） ----------
  detailState: string;
  detailGoalEmpty: string;
  detailGoalActive: string;
  detailGoalDisarmed: string;
  detailGoalPaused: string;
  detailGoalBlocked: string;
  detailGoalComplete: string;
  detailGoalRounds: string;
  detailGoalReason: string;
  detailDays: (count: number) => string;
  detailHours: (count: number) => string;
  detailMinutes: (count: number) => string;
  detailSeconds: (count: number) => string;
  detailScheduleOnce: string;
  detailScheduleEvery: (interval: string) => string;
  detailScheduleWhen: string;
  detailScheduleFrequency: string;
  detailScheduleScheduled: string;
  detailScheduleOverdue: string;
  detailScheduleActive: string;
  detailSchedulePaused: string;
  detailScheduleEnded: string;
  detailScheduleEmpty: string;
  detailScheduleDeleted: string;
  detailScheduleCount: (count: number) => string;
  detailScheduleDaily: (time: string, zone: string) => string;
  detailScheduleWeekly: (days: string, time: string, zone: string) => string;
  detailScheduleCron: (expression: string, zone: string) => string;
  detailScheduleCustom: string;
  detailWeekday1: string;
  detailWeekday2: string;
  detailWeekday3: string;
  detailWeekday4: string;
  detailWeekday5: string;
  detailWeekday6: string;
  detailWeekday7: string;
  detailWeekdayJoin: string;
  detailRecordedResult: string;
  detailEmpty: string;
  detailNone: string;
  detailYes: string;
  detailNo: string;
  detailMoreInInspect: (count: number) => string;
  detailStatusRunning: string;
  detailStatusIdle: string;
  detailStatusReady: string;
  detailStatusInactive: string;
  detailStatusProvisioning: string;
  detailStatusFailed: string;
  detailStatusCorrupt: string;
  detailStatusUnsupported: string;
  detailStatusUnavailable: string;
  detailStatusCompleted: string;
  detailStatusDeleted: string;
  detailStatusKilled: string;
  detailStatusAccepted: string;
  detailStatusQueued: string;
  detailStatusExited: string;
  detailTodoPending: string;
  detailTodoInProgress: string;
  detailFieldId: string;
  detailFieldRevision: string;
  detailFieldPlatform: string;
  detailFieldProvider: string;
  detailFieldModel: string;
  detailFieldRole: string;
  detailFieldContext: string;
  detailFieldOwner: string;
  detailFieldReady: string;
  detailFieldDependencies: string;
  detailFieldWriteScopes: string;
  detailFieldWarnings: string;
  detailFieldDiagnostics: string;
  detailFieldMethods: string;
  detailFieldInputSchema: string;
  detailFieldOutputSchema: string;
  detailFieldCurrentPackage: string;
  detailFieldNextPackage: string;
  detailFieldLatestRun: string;
  detailFieldPackages: string;
  detailFieldRegistrations: string;
  detailFieldProps: string;
  detailFieldData: string;
  detailFieldSource: string;
  detailFieldContent: string;
  detailFieldMessage: string;
  detailFieldMessageId: string;
  detailFieldRoot: string;
  detailFieldPid: string;
  detailFieldType: string;
  detailFieldTime: string;
  detailFieldSeq: string;
  detailFieldTurn: string;
  detailFieldStep: string;
  detailFieldCallId: string;
  detailFieldResult: string;
  detailFieldParent: string;
  detailFieldExitCode: string;
  detailFieldSignal: string;
  detailFieldPreviousStatus: string;
  detailFieldAgent: string;
  detailFieldAgentName: string;
  detailFieldAgentDescription: string;
  detailFieldJob: string;
  detailFieldTask: string;
  detailFieldProcessGroup: string;
  detailFieldAvailability: string;
  detailFieldBestMatch: string;
  detailFieldTarget: string;
  detailFieldSurface: string;
  detailAgentsCount: (count: number) => string;
  detailJobsCount: (count: number) => string;
  detailTerminalsCount: (count: number) => string;
  detailTasksCount: (count: number) => string;
  detailTasksNextPage: (cursor: string) => string;
  detailReceiptDelivered: string;
  detailReceiptInterrupt: string;
  detailReceiptStarted: string;
  detailReceiptCancel: string;
  detailReceiptAlreadyFinished: string;
  detailReceiptSignal: string;
  detailReceiptClosed: string;
  detailReceiptClosing: string;
  detailWaitNoProgress: string;
  detailWaitTitle: string;
  detailWaitTimeout: string;
  detailWaitEnded: string;
  detailAgentReply: string;
  detailModelsTitle: string;
  detailOutputLines: (begin: string, end: string, total: string) => string;
  detailOutputTruncated: string;
  detailProvidersCount: (count: number) => string;
  detailTraceReplacedBy: string;
  detailTraceReplacementChain: string;
  detailTraceReplaces: string;
  detailTraceSources: string;
  detailTraceDerived: string;
  detailTraceAncestors: string;
  detailTraceDescendants: string;
  detailMatchesCount: (count: number) => string;
  detailMatchesCapped: string;
  detailEventNeighbors: string;
  toolTitleCreateGoal: string;
  toolTitleGetGoal: string;
  toolTitleUpdateGoal: string;
  toolTitleCreateSchedule: string;
  toolTitleListSchedules: string;
  toolTitleViewSchedule: string;
  toolTitleEditSchedule: string;
  toolTitleInspectProviders: string;
  toolTitleQueryRuntime: string;
  toolTitleReadEvent: string;
  toolTitleSearchEvents: string;
  toolTitleTraceEvent: string;
  toolTitleSearchSessions: string;
  toolTitleTraceSession: string;
  toolTitleListModels: string;
  toolTitleSubagent: string;
  toolTitleSubagentFork: string;
  toolTitleListAgents: string;
  toolTitleSendMessage: string;
  toolTitleInterruptAgent: string;
  toolTitleWaitAgent: string;
  toolTitleSpawnTeammate: string;
  toolTitleCreateTeamTask: string;
  toolTitleGetTeamTask: string;
  toolTitleUpdateTeamTask: string;
  toolTitleListTeamTasks: string;
  toolTitleListJobs: string;
  toolTitleReadJob: string;
  toolTitleKillJob: string;
  toolTitleOpenTerminal: string;
  toolTitleReadTerminal: string;
  toolTitleListTerminals: string;
  toolTitleSignalTerminal: string;
  toolTitleCloseTerminal: string;

  /** 工作区管理抽屉（WorkspacePanel）：入口、列表、编辑、目录菜单与失败提示。 */
  workspaceManage: string;
  workspaceManageCurrent: string;
  workspaceName: string;
  workspaceMainFolder: string;
  workspaceVscodePending: string;
  workspaceAdditionalCount: (count: number) => string;
  workspaceEditTitle: string;
  workspaceCreateTitle: string;
  workspaceNew: string;
  workspaceNewDisabled: string;
  workspaceSearchPlaceholder: string;
  workspaceCurrentTag: string;
  workspaceUnregistered: string;
  workspaceAddAsWorkspace: string;
  workspaceListEmpty: string;
  workspaceSearchEmpty: string;
  workspaceCurrentScopeEmpty: string;
  workspaceFolderCount: (count: number) => string;
  workspaceSessionCount: (count: number) => string;
  workspaceBack: string;
  workspaceNamePlaceholder: string;
  workspaceNameRequired: string;
  workspaceFolders: string;
  workspaceFolderActions: (path: string) => string;
  workspaceUnavailable: string;
  workspaceFolderUnavailableHint: string;
  workspaceSetMain: string;
  workspaceCopyPath: string;
  workspaceReveal: string;
  workspaceAddFolder: string;
  workspaceAddRoot: (path: string) => string;
  workspaceAddVscodeRoot: (path: string) => string;
  workspaceUndoVscodeRoot: (path: string) => string;
  workspaceAddAll: string;
  workspaceRootsToAdd: string;
  workspaceRemoteNote: string;
  workspaceLocalDisabled: string;
  workspaceEffectNote: string;
  workspaceSave: string;
  workspaceNoFolders: string;
  workspaceDiscardTitle: string;
  workspaceDiscardBody: string;
  workspaceDiscardStay: string;
  workspaceDiscardConfirm: string;
  workspaceReload: string;
  workspaceConflictChanged: string;
  workspaceConflictRemoved: string;
  workspaceItemMissing: string;
  workspaceManageUnavailable: string;
  workspaceErrStale: string;
  workspaceErrInvalid: string;
  workspaceErrUnavailable: string;
  workspaceErrDenied: string;
  workspaceErrFailed: string;
  workspaceErrExists: string;
  workspaceErrPartial: string;
  workspaceErrInstallationDirectory: string;
  workspaceListLabel: string;
  workspaceFoldersListLabel: string;
  /** PTC 程序调用行头的活动计数与运行中收起态的进度摘要。 */
  ptcSummary: (activity: SubCallActivity | undefined, total: number, failed: number) => string;
  ptcProgress: (action: string, target: string, done: number) => string;
  /** PTC 子调用行状态与详情导航。 */
  ptcStatusRunning: string;
  ptcStatusFailed: string;
  ptcStatusStopped: string;
  ptcDetailBarLabel: string;
  ptcDetailBack: string;
  ptcDetailPrev: string;
  ptcDetailNext: string;
  ptcDetailPosition: (index: number, total: number) => string;
  ptcSubListLabel: string;
}

/**
 * 只在类型层用：`T` 不是 `never` 时，实例化处编译报错并**点名**漏掉的那个键。
 *
 * `AssertNever<A | B>` 的报错会直接把 `A | B` 打出来，比「某处类型不匹配」好定位。
 */
type AssertNever<T extends never> = T;

/**
 * 编译期自检：`Texts` 的每个成员都必须在消息表里**登记**过（`Texts ⊆ MESSAGES`）。
 *
 * 加这条是因为 `derive()` 结尾那个 `as unknown as Texts` 把校验绕过去了：接口里写了
 * 而表里没写的键，`derive()` 出来的词典里就是 `undefined`，界面上渲染成一片空白
 * ——不报错、不显示 key，只有人眼盯着那个位置才发现（往接口里加一个成员却忘了在
 * `messages.ts` 登记时就是这个后果）。
 *
 * 方向是**单向**的：消息表可以多出只走 `@key` 的宿主文案（宿主发 `@key`、界面用
 * `resolveText` 直接查表，不经过 `Texts`），所以只要求 `Texts ⊆ MESSAGES`，
 * 反过来（表 ⊆ 接口）不成立也不该成立。
 */
type UnregisteredTextsKey = Exclude<keyof Texts, keyof typeof MESSAGES>;

/**
 * `derive()` 的返回类型：只有 `Texts` 的键都在表里登记过时它才是 `Texts`。
 *
 * 套一层是为了让上面那个 `UnregisteredTextsKey` **被用到**（`noUnusedLocals` 会把
 * 只声明不引用的类型别名当成错误报出来），报错点也就此落在 `derive` 的实例化处。
 */
type DerivedDictionary = AssertNever<UnregisteredTextsKey> extends never ? Texts : never;

/**
 * 由消息表派生一份词典：把每条消息的对应语言取出来（函数原样引用，不包一层，
 * 保住参数类型与 `Function.length`）。
 *
 * 返回值按 `Texts` 收窄，所以 `dictionaryFor("zh").xxx` 的调用点编译期仍然受约束；
 * 「接口里的键都在表里登记过」由上面的 `DerivedDictionary` 在编译期钉住
 * （`scripts/i18n.test.ts` 只做运行时那半边：表里每条都能解析出中英两份文案）。
 */
function derive(locale: Locale): DerivedDictionary {
  const out: Record<string, string | ((...args: never[]) => string)> = {};
  for (const key of Object.keys(MESSAGES) as Marker[]) {
    out[key] = MESSAGES[key][locale];
  }
  return out as unknown as Texts;
}

const zh: Texts = derive("zh");
const en: Texts = derive("en");

/** 表的「契约视角」：读 `argParts` / `swapArgs` 这类可选元数据时用它。 */
const TABLE = asMessageTable(MESSAGES);

const DICTIONARIES: Record<Locale, Texts> = { zh, en };

/** 把 VS Code 的语言标识归一化成我们支持的两种。 */
export function normalizeLocale(language: string | undefined): Locale {
  return language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export const TextsContext = createContext<Texts>(en);

export function useTexts(): Texts {
  return useContext(TextsContext);
}

/**
 * 当前界面语言（宿主下发的 `state.locale`，如 `zh-cn` / `en`）。
 *
 * 词典本身已经按语言分好，所以绝大多数地方用 `useTexts()` 就够；需要**按语言取一条**
 * 而不是查词典的地方才用它——服务端给的本地化文案（审批的 `displayReason`）属于这一类，
 * 它不在我们的词典里，得在渲染时按语言挑（见 `shared/localizedText.ts`）。
 * 挂在 `TextsContext` 里会让所有 `useTexts()` 调用点的类型都变，所以单独一个 context。
 */
export const LocaleContext = createContext<string | undefined>(undefined);

export function useLocale(): string | undefined {
  return useContext(LocaleContext);
}

export function dictionaryFor(locale: Locale): Texts {
  return DICTIONARIES[locale];
}

/** 极简占位符替换：`{n}`。 */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * 宿主用 `@key` / `@key:arg` 这种语言中立的标记传递文案，
 * 由界面按当前语言翻译；不以 `@` 开头的文本（如模型原始报错）原样显示。
 *
 * 连接失败条的说明是**多行**拼接的（原因 + 遗留锁提示 + 服务器日志尾部），
 * 所以按行解析：每一行各自是一个标记，不认识的 key 原样保留——这样宿主
 * 拼进日志原文也不会被误伤。
 *
 * 解析口径（**不许改**，宿主按这套口径拼参数）：
 * - `text.slice(1).split(":")`：冒号只切第一段当 key，其余**全部**是参数
 *   （参数里含冒号不会被截断，例如 Windows 路径 `C:\tools\dsh\bin`）；
 * - 表里标了 `argParts: N` 的条目按参数串里的**前 N−1 段**冒号切（缺省 1 段 = 整段给
 *   第一个形参）。两条历史口径标的是 2（`llmRetry` 的「第几次:共几次」、
 *   `uploadIncomplete` 的「个数:文件名预览」），切法与从前的 `switch` 逐字一致；
 *   图片去向那几条标 2 / 3（`<文件名>:<数字…>`，以及 `imageFilesUploaded` 的
 *   `<张数>:<模型名>`——模型名含冒号，所以它落在最后一段）；
 * - `@key`（没有冒号）时参数串为空串：`Number("")` = 0、
 *   `Number.isFinite(count) ? count : 0` 这两条缺参兜底照旧。
 */
export function resolveText(text: string, texts: Texts): string {
  if (!text.includes("@")) return text;
  return text
    .split("\n")
    .map((line) => resolveMarker(line, texts))
    .join("\n");
}

/**
 * 查表解析一行标记：**表就是那唯一一份登记**（从前这里是一个 37 个 `case` 的长
 * `switch`，加一条文案要在这台机器上再抄一遍）。
 *
 * 「不认识的 `@` 文本原样透传」靠 `text` 兜底：不在表里（或表里那条被删了）就
 * 原样返回——模型 / 服务端的原始报错就是这类。
 *
 * **切参数的口径与从前的 switch 逐字一致**（`text.slice(1).split(":")` 后，
 * `parts[0]` 是 key、`parts.slice(1).join(":")` 是参数串 `arg`）：
 * - 缺省：`arg` 整段给第一个形参（`@serverLogTail:a:b` 这种含冒号的原文不被截断）；
 * - 表里标了 `argParts: N` 的条目按 `arg` 里的**前 N−1 段**冒号再切（见 `splitArgs`：
 *   切完剩下的整段给最后一个形参），与从前逐字相同；
 * - `@key`（没有冒号）时 `arg` = ""：`Number("")` = 0、
 *   `Number.isFinite(count) ? count : 0` 这两条缺参兜底照旧（`".indexOf(":")` = -1）。
 */
/**
 * 把 `@key:` 之后那一整段参数按表里声明的段数切开（`parts` 段）。
 *
 * 切前 `parts − 1` 个冒号，**剩下的整段**给最后一个形参：含冒号的原文（Windows 路径、
 * 模型名）只会出现在最后一段，因此不被截断。缺段时补空串（`Number("")` = 0 那条缺参
 * 兜底照旧）——这与从前 `argParts: 2` 的切法逐字一致，只是把「2」泛化成了 N。
 */
function splitArgs(arg: string, parts: number): string[] {
  const out: string[] = [];
  let rest = arg;
  for (let index = 1; index < parts; index += 1) {
    const separator = rest.indexOf(":");
    out.push(separator < 0 ? rest : rest.slice(0, separator));
    rest = separator < 0 ? "" : rest.slice(separator + 1);
  }
  out.push(rest);
  return out;
}

function resolveMarker(text: string, texts: Texts): string {
  if (!text.startsWith("@")) return text;
  // 与从前 `text.slice(1).split(":")` 同一口径：冒号只切第一段当 key
  const parts = text.slice(1).split(":");
  const key = parts[0];
  if (!Object.hasOwn(MESSAGES, key)) return text;
  const entry = TABLE[key as Marker];
  const message = entry[localeKey(texts)];
  // 带参数的登记成函数、不带参数的登记成字符串：字符串那支直接返回
  // （「裸字符串当函数调用」由这张表的结构拦住）。
  if (typeof message === "string") return message;
  // 参数串 = 第一段冒号之后的**全部**内容（`@key` / `@key:` 都是 ""）。
  // 含冒号的原文整段保留，所以 Windows 路径这类参数不会被截断。
  const arg = parts.length > 1 ? parts.slice(1).join(":") : "";
  // 按表里声明的段数切（`argParts` 缺省 1 段 = 整段给第一个形参）：切前 N−1 个冒号，
  // 剩下的整段给最后一个形参——含冒号的原文（Windows 路径、模型名）因此在最后一个形参
  // 里不被截断。切完再按表里声明的 `swapArgs` 对调成函数的形参顺序。
  const parsed = splitArgs(arg, entry.argParts ?? 1);
  if (entry.swapArgs) parsed.reverse();
  // 数字形参（`llmRetry` 的「第几次 / 共几次」等）在这里转：
  // 从前那几条 `case` 里各自写的 `Number(...)` / `Number.isFinite(c) ? c : 0`
  // 就在这个位置，逐条对应见 `NUMERIC_ARG`。
  const args = convertArgs(key as Marker, parsed);
  // 逐支调用：形态与从前的 `texts.xxx(a)` / `texts.xxx(a, b)` 一一对应。
  return (message as MessageFn)(...args);
}

/**
 * 哪些标记的形参是**数字**，以及要不要走 `Number.isFinite(c) ? c : 0` 那条兜底。
 *
 * 这是「结构声明」而不是文案：从前它散在 `resolveText` 的几个 `case` 里
 * （`Number(arg)` 与 `Number.isFinite(count) ? count : 0` 两种写法）。
 */
const NUMERIC_ARG: Partial<Record<Marker, readonly ("string" | "number" | "finite")[]>> = {
  llmRetry: ["number", "number"], // 从前 `Number(attempt)` / `Number(max)`
  llmRetryAlways: ["number"],
  uploadIncomplete: ["string", "finite"], // 形参顺序是 (names, count)
  imageFilesUploaded: ["finite", "string"], // 形参顺序是 (count, model)
  // 图片去向：形参顺序就是标记里的顺序（文件名是唯一的一段文本）
  imageTooLarge: ["string", "finite"], // (name, limit)
  imagePixelsTooLarge: ["string", "finite"], // (name, limit)
  imageDimensionTooLarge: ["string", "finite", "finite"], // (name, side, limit)
  imageCountTooLarge: ["string", "finite"], // (name, limit)
  imageBytesTooLarge: ["string", "finite", "finite"], // (name, bytes, limit)
};

/** 按 `NUMERIC_ARG` 把字符串参数转成数字（缺参时 `Number("")` = 0，与从前一致）。 */
function convertArgs(key: Marker, parsed: string[]): unknown[] {
  const plan = NUMERIC_ARG[key];
  if (!plan) return parsed;
  return plan.map((rule, index) => {
    if (rule === "string") return parsed[index];
    const number = Number(parsed[index]);
    return rule === "finite" && !Number.isFinite(number) ? 0 : number;
  });
}

/**
 * 带参数的文案在表里的登记形态：`(参数…) => string`。
 *
 * 调用点传进去的是宿主发来的字符串，而各条形参有的收字符串、有的收数字
 * （`llmRetry` 的「第几次 / 共几次」），所以**转换由 `NUMERIC_ARG` / `argParts` /
 * `swapArgs` 声明**、由 `resolveMarker` 完成；这里的 `any` 就是「按那几个声明摆好
 * 位置后调用」的落点——它不做逐参数类型检查，**表本身**的形参类型才是契约
 * （`Texts` 接口由表派生，写错类型在 `messages.ts` 那一行就会报错）。
 */
/**
 * 词典函数的调用形状：形参个数由表里的 `argParts` 决定（最多四段：单边那条要同时报
 * 「长边」与「上限」），所以这里不收窄成固定的两个。
 */
type MessageFn = (...args: any[]) => string;

/** `Texts` 本身不带语言标识，而解析只能查表——用引用相等认出是哪一本词典。 */
function localeKey(texts: Texts): Locale {
  return texts === zh ? "zh" : "en";
}

/**
 * 界面当前**生效**的语言（由词典引用认出，不读宿主 / 浏览器的默认 locale）。
 *
 * 需要按语言格式化数字（分组分隔符等）的调用方用它，而不是宿主 locale 或
 * `toLocaleString()` 的缺省行为：词典已经按 `state.locale` 派生，两者必须同源。
 */
export function textsLocale(texts: Texts): Locale {
  return localeKey(texts);
}
