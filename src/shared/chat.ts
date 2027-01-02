/**
 * 视图模型：宿主与 webview 共用的聊天状态形状。
 *
 * 这一层刻意与 DSH 线协议解耦：宿主里的协议适配器（src/dsh/*）负责把
 * session/* 事件流翻译成这里的结构，webview 只认这套结构渲染。
 * 好处是界面代码不随服务端协议变动，协议变更只影响适配器。
 */

import type {
  CatalogEntry,
  InstructionChange,
  RecalledSession,
  SnapshotSection,
} from "./injectedSource";
import type { TodoChanges } from "./todoChanges";
import type { DetailsView } from "./toolDetails";
import type { ExtraToolView } from "./extraTools";
import type { CollapseTiming, FoldedReplies, TranscriptViewMode } from "./transcriptView";

/**
 * 界面可见的连接状态。
 *
 * `stopped` 与 `error` 的区别是**要不要用户动手**（2026-09-18 重新划界）：
 * - `stopped` = **按钮态**：没连、也没在试（关掉自动连接、用户点过停止、内部那套不在）
 *   → 界面按两轴探测结论给「启动内部 DSH」/「连接内部 DSH」/「连接外部 DSH」；
 * - `error` = **需要用户动作的失败**（启动类：spawn 失败；认证类：要令牌/令牌被拒）
 *   → 界面显示原因 + 同一组按钮，**不自动重试**。
 *
 * 连接类失败（地址连不上、socket 断）**不进这两档**：它留在 `connecting` 里一轮轮重试
 * （没有自动停止的时间限制，只由用户点「停止连接」结束）。
 */
export type ConnectionState = "connecting" | "ready" | "error" | "stopped";

/**
 * 本轮连接目标。自动选路优先连接可达的外部 DSH。
 *
 * 判定与"粘性"（自动路径选一次就不再换）见 `dsh/connectTarget.ts` 与
 * `docs/design-supervisor.md`「选路与粘性目标」；桌面端那一支见 `docs/design-desktop.md`。
 */
export type DshTarget = "internal" | "external" | "desktop";

/** 外部轴的探测结论（连接条右半句"外部 DSH：…"）。 */
export type ExternalState = "unconfigured" | "reachable" | "unreachable";

/** 连接阶段：正在**拉起**一套内部 DSH，还是正在**连**已有的那一个。 */
export type ConnectPhase = "starting" | "connecting";

/**
 * 附件种类。
 *
 * 与官方客户端的两条路一一对应（见 `dsh/references.ts` 的文件头说明）：
 * - `image`：图片按内容块发送（官方同样内联图片字节）；
 * - `file`：**上传**后拿 `receiptId` 发送，不再内联正文。
 *
 * **没有 `selection` / `reference` / `context`**：编辑器选区、文件、目录**一律走
 * `@` 引用**（用户 2026-09-14 口径：「不论是目录、文件、文件某行，均以 @ 引用形式
 * 而不是附件形式添加」）——引用是宿主把 token 插进输入框**正文**的，不经过附件
 * 列表，所以附件里不该有"引用芯片"这种形态（曾经有过，2026-09-21 删掉：那条线
 * 没有任何生产方，见 docs/design-attachments.md）。
 */
export type AttachmentKind = "file" | "image";

/** 文件附件的上传生命周期（官方 `DraftFileUpload`）。 */
export type UploadState =
  | { status: "uploading"; loaded: number; total?: number }
  | { status: "ready"; receiptId: string }
  | { status: "error"; message: string };

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  /** 文件/目录的绝对路径（图片没有）。 */
  path?: string;
  /** 展示名：优先相对工作区的路径。 */
  name: string;
  /** 图片的 data URL。 */
  dataUrl?: string;
  /** 图片字节数。 */
  bytes?: number;
  /**
   * 附件的 **durable 句柄**（`sha256:…`）：服务端附件存储里的内容身份。
   *
   * 图片与文件**都有**，只是来的路不同：
   * - 图片：用户消息里的图片块落盘时已经是不透明引用（发送时内联的 base64 由服务端
   *   `admitPromptContent` 提升掉），所以想看回放里的图只能拿它去换字节——与助手 /
   *   工具图片同一条 `session/attachment` 通道；
   * - 文件：上传回执里的 `file.attachmentId` 就是内容摘要（见
   *   `docs/dsh-server-api.md` 的 `FileAttachmentRef`），上传成功后落在芯片上，
   *   回放的消息里由内容块给出。
   *
   * 两个消费方：回放图片换字节（`hydrateUserMedia`），以及「单击打开附件」按
   * 内容身份找回本地那一份（宿主 `dsh/attachmentOpen.ts` 的索引）。
   */
  attachmentId?: string;
  /**
   * 图片的媒体类型（由句柄给出，**别按文件名猜**）。
   *
   * 服务端会归一化图片格式：实测用户发的是 `.png` 而句柄里是 `image/jpeg`，
   * 按扩展名拼 data URL 会得到一个浏览器认不出 MIME 的 data URL。
   */
  mediaType?: string;
  /** 图片固有宽高：字节到达前按它预留位置，避免图加载完把消息顶一下。 */
  width?: number;
  height?: number;
  /** 该文件附件的上传状态（`kind === "file"` 时）。 */
  upload?: UploadState;
}

/**
 * 工具行的状态。
 *
 * `stopped` 是官方 `ToolRowState` 的第四态：工具调用被**中断**（`turn/end` 因
 * abort 收场时，官方为所有未结算的调用**合成**一个 `error.code === 'interrupted'`
 * 的结果）。它与 `error` 的区别不只是颜色——中断不是工具的失败，界面用警告色而非
 * 错误色，且不该把结果文本渲染成报错。
 */
export type ToolStatus = "pending" | "running" | "ok" | "error" | "stopped";

/** diff 的一行：上下文 / 新增 / 删除。 */
export interface DiffLineView {
  kind: "context" | "add" | "del";
  text: string;
}

/**
 * 一个 diff 段。
 *
 * 来源有两条：服务端 `tool/result.meta.diffs` 的 hunk（edit/write 工具自带
 * 3 行上下文的成对文本），或工具参数里的 `old_string` / `new_string`
 * （结果还没回来时先给个预览）。两者都归一成这里的行序列。
 */
export interface DiffHunkView {
  /** 文件路径（工具参数里的原样字符串）。 */
  path?: string;
  lines: DiffLineView[];
  /** 新增 / 删除的行数，界面用 `+N −M` 展示。 */
  added: number;
  removed: number;
  /** 行数超上限被截断（界面给一行省略提示）。 */
  truncated?: boolean;
}

/** 编辑类节点的 diff 排版：自适应（按容器宽度）/ 固定单栏 / 固定双栏。 */
export type DiffLayout = "auto" | "unified" | "split";

/**
 * 文件芯片的改动种类（只问 Host 执行世界的当前存在性，见 dsh/fileChange.ts）。
 *
 * 执行世界只能证明**当前不是普通文件**，不能证明它变过：
 * - `deleted`：Host 明确回 `workspace-file/not-found`（`FileNotFound`）→ 芯片名画
 *   删除线，点击尝试打开旧内容。
 *
 * **不据本机 git 标 [新增] / 已改动**：没有经过验证的本机映射，产物清单里的路径
 * 不等于本机仓库里的同一个文件。也**不再有 gone**：写后删的净效果为零，无法由
 * 执行世界证明，这类路径与其它路径一样只按当前存在性显示。
 */
export type FileChangeKind = "deleted";

/**
 * 一张**还在等用户回答**的审批卡。
 *
 * 它只有这一种形态：允许 / 拒绝 / 撤回之后，这张卡**整段从消息流里消失**
 * （`SessionAdapter.dropApprovalCard`）。官方把审批做成输入区上的待办面板
 * （`dsh-client-ui-approval` 的 `ApprovalPanel` 挂在 `conversation.composer` 槽上），
 * 答完面板就不见了、会话记录里没有这一笔——本扩展此前把它折成消息里的一段，
 * 于是答完之后那张卡还留在流里（只有重载会话才看不见，因为审批不是 durable 事件）。
 * 工具行与工具结果不受影响，照旧留在记录里。
 */
export interface ApprovalView {
  requestId: string;
  toolName: string;
  reason?: string;
  /**
   * 服务端给的**本地化展示文案**（`ApprovalRequestEvent.displayReason`，0.1.7-rc.2 起）。
   *
   * 与 `reason` 是两回事：`reason` 是要落审计的原文（英文），这一份**只用于展示**、
   * 不改写日志。界面按当前语言取一条（`pickLocalizedText`），取不到就退回 `reason`。
   */
  displayReason?: Record<string, string>;
  /** 待执行的参数预览（命令行/文件路径等）。 */
  detail?: string;
  /** 是否允许「始终允许」。 */
  allowAlways?: boolean;
  /**
   * 这次审批针对的**工具调用 id**（`approval/request` 与 `approval/asked` 都带它）。
   *
   * 用途只有一个：把会话日志里的 `approval/asked {id, callId}` 与随后那条
   * `approval/decided {id, outcome}` 对回本窗口这张卡（另一个窗口答的审批，
   * 本窗口只能从会话日志知道结果，见 `adapter.applyEvent`）。
   * asker 没给 callId 时缺失，那种情况按「本会话唯一在等的审批」兜底。
   */
  callId?: string;
}

export interface ToolCallView {
  id: string;
  /** 原始工具名，如 read / edit / pwsh / grep。 */
  name: string;
  /** 人类可读的一行标题，如「读取 package.json」。 */
  title: string;
  /** 次要说明（路径、命令摘要），单行标题里过长会被省略。 */
  detail?: string;
  /**
   * 完整、未截断的「在做什么」（命令原文 / 完整路径 / 查询串）。
   *
   * `detail` 会被标题的省略号截掉，构建这类长命令看不全；展开区用它显示原文。
   */
  command?: string;
  /**
   * 读取类工具本次读到的行号区间。
   *
   * 只读了一段时界面把它缀在文件名后（`…/controller.ts:100-120`），
   * 让用户一眼看出模型是看了整个文件还是只扫了一段。整篇读取时不下发。
   *
   * 刻意与 `detail` 分开、而不是拼进字符串：`detail` 是从**右侧**省略的，
   * 把行号拼在末尾会在窄侧栏被截掉，正好丢掉这个信息。
   */
  readLines?: { start: number; end: number };
  /**
   * 这次调用对应的**工程文件打开目标**（`shared/toolPath.toolRowFilePath`）。
   *
   * 只放官方 `FILE_PATH_VARIANTS` 认出来的文件路径：URL、命令行、查询串都不算。
   * 已结算且记录值为绝对路径时是记录目标；旧结果 / 成功根调用可能是相对参数拼写，
   * 由宿主 `openFile` 按权威 cwd 解析。运行中、失败、嵌套调用的相对参数不成为目标。
   */
  filePath?: string;
  /**
   * `apply_patch` 补丁行点名的文件目标（官方 `toolRowModel` 的 `fileTargets`）。
   *
   * 只在补丁含多个文件或移动时出现；每个目标的 `filePath` 只在可安全打开时给出
   * （绝对参数，或成功结算的根调用），删除与移动的源路径不可打开。多文件 / 移动
   * 的整行摘要因此没有单一打开目标，由展开体逐个列出这些目标。
   */
  fileTargets?: ToolFileTargetView[];
  /**
   * 嵌套调用（PTC 子调用）的父调用 id；根调用的 `tool/call` 没有这个字段。
   *
   * 判据（工具行 / 终端目录 / 产物登记）要一直拿到它：相对参数在嵌套调用里不是
   * 历史打开目标，子调用也不能被重新计成根产物。
   */
  parentCallId?: string;
  /**
   * 归属这个 `run_code` 根调用的实际子调用（PTC 子派发）。
   *
   * 无子调用时省略；有则按首次挂接顺序平铺列出全部后代（先序：父在子前），
   * 每项的 `id` 是 `subCallId`，`parentCallId` 保留事件里的父调用 id，
   * 嵌套关系由此重建。子调用复用同一套工具行 / 卡片 / diff 投影，但不产生
   * 独立顶层工具段，也不登记根产物。
   */
  subCalls?: ToolCallView[];
  /**
   * `skill` 工具加载的技能名（参数里的 `name`）。
   *
   * 技能文件路径**不在**这里：它只能来自服务端 `skills/list` 的 `path`（文件系统
   * provider 给绝对 `SKILL.md` 路径），界面用当前会话的技能目录查它；查不到就不给
   * 可点击反馈，绝不按名字拼本机路径。
   */
  skillName?: string;
  status: ToolStatus;
  /** 原始参数载荷（流式期逐 delta 累积，durable 事件到达后重新摘要）。界面不直接渲染。 */
  input?: string;
  /** 结果文本。 */
  output?: string;
  /**
   * 编辑类工具的结构化 diff（edit / str_replace / write）。
   *
   * 展开时优先渲染它而不是 `output` 的确认句；结果带 `meta.diffs` 时以它为准，
   * 否则用参数里的 old/new 文本兜底（运行中就能看到将要改什么；成功结算仍保留
   * 该预览，edit 失败 / 中断且没有真实结果 diff 时则不挂参数推导的 diff）。
   */
  diff?: DiffHunkView[];
  /** 图片结果（data URL）。 */
  images?: string[];
  /**
   * 终端类结果的退出状态（`parseExitStatus` 的产物）。
   *
   * 结果正文里那行 `[exit code: N]` 已被剥掉，改由这两个字段承载；界面据此把
   * 非零退出呈现为失败（bash/pwsh 工具**故意**不把非零退出标成 isError）。
   */
  exitCode?: number | null;
  signal?: string;
  /** 该工具产生的可交付文件。 */
  files?: { path: string; description?: string }[];
  /**
   * 展开区要渲染的**卡片**（官方 `ToolRow` 的 `card` 槽位）。
   *
   * 官方对一类工具**不用通用 IN/OUT 两段**，而是画一张按工具语义折好的卡：
   * 读取给「行号 + 内容」、搜索给「文件 + 命中行」、终端给「命令 + 输出 + 退出码」、
   * 网页给「答案 + 来源」、`run_code` 给代码块。这就是用户 2026-09-16 报的
   * 「工具不需要显示 agent 的完整具体输入内容」——**有卡片就不渲染 IN/OUT**，
   * 参数 JSON 不再出现在展开区（官方同一条规则：`card !== null` 时 `bodyText` 为 null）。
   *
   * 拿不到权威元数据时（例如 `read` 的结果没带 `meta`）一律不给卡片，退回通用
   * IN/OUT——宁可难看，也不要凭猜测编一张缺内容的卡。
   */
  card?: ToolCardView;
  /**
   * 纯图搜索（官方 `searchesByConversationImage`）：调用的唯一输入是会话里的图片，
   * 没有可显示的查询文本。界面用当前语言折出「按图片搜索」摘要。
   */
  searchByImage?: true;
  /** 成功且可识别的结构化详情，保留语言无关的标签与时间。 */
  details?: DetailsView;
  /** Office、桌面动作与时间线的专用投影；缺失时沿用通用输入输出。 */
  extra?: ExtraToolView;
  /**
   * `todo_write` 的进度摘要（官方 `TodoRow`）：`{done}/{total} 已完成 · 正在做 X`。
   *
   * 只给数字与正文，文案由界面按当前语言渲染（与工具行动词同一条口径）。
   */
  todo?: { done: number; total: number; active?: string; extra?: number };
  /**
   * `todo_write` 相对上一份 durable 待办清单的差异（官方 `TodoRow` 的详情卡）。
   *
   * 只在成功结算、参数通过官方 `todosDetail` 校验时由适配器附带；运行中、失败、
   * 中断或参数不可识别时缺席，界面继续走通用 IN/OUT。载荷语言中立，文案在
   * `TodoChanges` 组件里按当前界面语言渲染。
   */
  todoChanges?: TodoChanges;
  /**
   * `ask_user_question` 节点的**问卷**：题目与答案的**唯一 durable 来源**。
   *
   * 题目取自调用参数、答案取自工具结果，两份都在会话日志里——所以刷新/重载/重连后
   * 记录照样折得回来（此前问卷只由 waterfall 建卡，而 waterfall 不是 durable 事件，
   * 重载后节点整个消失）。界面上它就是那张「已答完 / 已取消」的问卷记录卡，
   * 不再单独开一个节点（见 `webview/components/Message.tsx` 的 `renderSegment`）。
   *
   * 只在**已收场**（`answered` / `cancelled`）时下发：等待回答时输入区接管的是那条
   * `question` 段，工具行照旧画「运行中」。`requestId` 这里填的是**工具调用 id**——
   * 只作稳定标识，记录态没有任何可交互的出口（不是 waterfall 的 eventId）。
   */
  question?: QuestionView;
  startedAt?: number;
  endedAt?: number;
  /** 用户手动折叠状态；undefined 表示按运行状态自动决定。 */
  open?: boolean;
}

/** 图片搜索来源附带的图片地址（官方 `WebSourceImage` 的展示字段）。 */
export interface WebSourceImageView {
  /** 图片地址；没有 https 缩略图时按此地址加载。 */
  url: string;
  /** 缩小后的缩略图地址；仅 https 时使用。 */
  thumbnailUrl?: string;
  /** 图片替代文本。 */
  alt?: string;
}

/** 网页搜索结果里的一条来源（官方 `WebBlock` 的 source）。 */
export interface WebSourceView {
  url: string;
  title?: string;
  snippet?: string;
  publishedAt?: string;
  /** 图片搜索命中的图片；带图片的来源在卡里画成缩略图格。 */
  image?: WebSourceImageView;
}

/** 补丁行里一个文件目标（官方 `ToolRowFileTarget`）。 */
export interface ToolFileTargetView {
  /** 补丁文件头在原始输入里的 1 基行号，用来标识同一次调用里的文件操作。 */
  id: number;
  /** 移动的源路径（显示用；移动完成后源文件不再存在）。 */
  from?: string;
  /** 要显示并打开的目标路径（移动时是目标路径）。 */
  label: string;
  /** 可打开的目标路径；删除或不能打开参数路径时缺席。 */
  filePath?: string;
}

/** `read_image` 卡里一张图的权威尺寸与引用（来自结果内容块）。 */
export interface ToolImageCardRef {
  attachmentId?: string;
  mediaType?: string;
  name?: string;
  bytes: number;
  width: number;
  height: number;
  /** 图片存储层缩放前的原始尺寸（仅被缩小过时给出）。 */
  originalDimensions?: { width: number; height: number };
}

/**
 * 展开区的工具卡（官方 `tool.call.toolview` 各卡片的数据投影）。
 *
 * 只放**语言中立**的数据：标签、计数文案、空态文案都由界面按当前语言渲染
 * （官方在渲染层用 `t("read.window")` 这类 key 拼，本扩展对应 `webview/texts.ts`）。
 */
export type ToolCardView =
  | {
      kind: "read";
      /** 卡片横幅上的路径（原样，界面按「保住文件名」的规则省略前段）。 */
      label: string;
      /** 本次读到的行（工具给的权威行号 + 正文）。 */
      lines: { number: number; text: string }[];
      /** 文件总行数（`lines.length < totalLines` 时横幅显示「显示 X / Y 行」）。 */
      totalLines: number;
      /** 语法高亮语言（工具认出来时给）。 */
      lang?: string;
    }
  | {
      kind: "search";
      shape: "matches";
      files: { path: string; matches: { lineNumber: number; line: string }[] }[];
      /** 命中总数（截断前）。 */
      total: number;
      truncated: boolean;
      /** 结果被截断时正文里那条「完整结果在哪」的说明。 */
      recovery?: string;
    }
  | {
      kind: "search";
      shape: "paths";
      paths: string[];
      total: number;
      truncated: boolean;
      recovery?: string;
    }
  | {
      kind: "terminal";
      /** 命令行原文（可多行）。 */
      command: string;
      /**
       * 目录标签（`terminalCwdOf` 的产物）：已结算优先记录 `meta.cwd` 原样，旧根
       * shell 调用按创建目录回退；运行中 / 嵌套只给请求里的绝对 `workdir`。界面只
       * 显示末段（见官方 `xm()`）。
       */
      cwd?: string;
      /** 去掉退出标记之后的输出。运行中为空。 */
      output: string;
      exitCode?: number | null;
      signal?: string;
      /** 运行中：只画命令与「运行中」，不画输出区。 */
      running?: boolean;
    }
  | {
      kind: "web_search";
      answer?: string;
      sources: WebSourceView[];
      truncated: boolean;
    }
  | { kind: "web_fetch"; url: string; statusCode: number; truncated: boolean }
  | { kind: "code"; code: string }
  | {
      /** `read_image` 的图片卡（官方 `imageCardModel`）：结果侧才出现。 */
      kind: "image";
      /** 工具记录/回退给出的解析后路径（原样，不缩短）。 */
      path: string;
      /** 结果内容块里的图片引用，按结果顺序。 */
      images: ToolImageCardRef[];
      /** 除模型侧信封外的额外文本块（例如 post-execute 钩子追加的文字）。 */
      extraText?: string;
    }
  | {
      /** `present` 的交付结果正文（官方 `PresentRow` 的可展开原始结果）。 */
      kind: "present";
      /** 内容块拍平后的结果文本；空内容失败时回退为 `name: code`。 */
      details: string;
    };

export interface QuestionOption {
  label: string;
  description?: string;
}

/**
 * 题目的**展示意图**（`AskUserQuestionIntent` 的界面投影）。
 *
 * 线格式里 `intent` 是「这道题该用哪种界面画」的声明，只换布局、不改可达的答案：
 * - `plan-review`：`exit_plan_mode` 拿计划正文当 `detail` 来征求确认；
 * - `approval`：调用方要求一次**有明确动作**的授权（Computer Use 的应用 / 系统输入），
 *   卡片用服务端点名的动作标签作答，不接受自由文本（见 `webview/approvalQuestion.ts`）。
 */
export interface QuestionIntentView {
  kind: string;
  /** 意图点名的「批准」选项 label（判定必须逐字等于它，见 `planReviewOf`）。 */
  approve?: string;
  /** `approval` 意图点名的拒绝 label。 */
  reject?: string;
  /**
   * `approval` 意图的可选记忆选项（0.3.0-alpha.1 起）：
   * 勾选后按按钮方向分别回 `approve` / `reject`。缺席时不推断有效期。
   */
  remember?: { approve: string; reject: string };
  /**
   * 旧版（≤ 0.2.3-alpha.4）的单一持久允许 label。
   *
   * 旧契约没有「持久拒绝」这一方向，所以它只能承担 remember 的允许一侧；
   * 新代同时给出 `remember` 时以新字段为准（见 `questionIntentFromWire`）。
   */
  always?: string;
  /**
   * 目标标识（应用名等）：只用于让人认出「这是哪个应用」，**不是**授权身份。
   *
   * 图标字段刻意不过线：远端图标会引入一次界面无法控制的网络请求，卡片只显示名字。
   */
  subject?: { name: string };
  /** 调用方给的本地化展示文案；字段缺失时退回未本地化的原文。 */
  display?: {
    question: Record<string, string>;
    detail?: Record<string, string>;
    approve?: Record<string, string>;
  };
}

export interface QuestionItemView {
  id: string;
  header?: string;
  question: string;
  /**
   * 题目的**补充正文**（markdown）。
   *
   * 此前被适配器整个丢掉，界面上只剩一句问句：`exit_plan_mode` 的**计划正文**
   * 正是走这个字段（`detail`），丢了就等于「审批一张看不见内容的计划」。
   */
  detail?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
  intent?: QuestionIntentView;
}

/** 一道题的回答（`AskUserQuestionAnswerItem` 的界面投影）。 */
export interface QuestionAnswerView {
  /** 选中的选项 label（单选 + 自定义文本时为空数组，官方口径）。 */
  selected: string[];
  /** 自由文本「其它」答案。 */
  custom?: string;
}

export interface QuestionView {
  requestId: string;
  items: QuestionItemView[];
  /**
   * `waiting`：正在等回答（卡片接管输入区）。
   * `answered`：已答完（本窗口提交、另一个窗口提交、或会话监听判定完成了）。
   * `cancelled`：请求被撤回（Host 取消了这次提问 / 轮次被中止），**没人回答过**。
   *
   * 后两者都表示「不再是待处理交互」——输入区据此把位置让出来（见
   * `pendingInteraction.resolveInteractions` 的 `takenOver`：只有 `waiting` 的段才进集合）。
   */
  state: "waiting" | "answered" | "cancelled";
  /**
   * 用户提交的回答，按问题 id 归档。
   *
   * **展开记录要显示「用户当时选了什么」只能靠它**：卡片自己的本地 state 在
   * 重挂载（换会话回来、另一个窗口答的）时是空的（用户 2026-09-15 报的就是
   * 「答完的问题展开后没有显示用户的回答」）。
   */
  answers?: Record<string, QuestionAnswerView>;
}

/** 上下文注入条目里按 form 各自解析出来的结构化字段（见 `shared/injectedSource.ts`）。 */
export interface InjectedSourceView {
  changes?: InstructionChange[];
  entries?: CatalogEntry[];
  sections?: SnapshotSection[];
  senderSessionId?: string;
  references?: RecalledSession[];
}

/**
 * 一条**自动载入**的提示词内容（系统提示词 / 插件注入 / 项目指令 / 技能目录…）。
 *
 * 这些不是用户输入，但确实进入了模型上下文：服务端把它们作为
 * `system/message` 事件，或作为 `source.kind !== 'user'` 的 `user/message`
 * 事件发出来。此前全部被丢弃，用户看不到「模型到底被喂了什么」。
 *
 * 只带语言中立字段，标签由界面按当前语言渲染。
 */
export interface InjectedView {
  /** 来源大类：`system-prompt` / `runtime-context` / `plugin:<包名>` / `agent-instructions` / `skill-catalog` / 其它。 */
  sourceKind: string;
  /** 插件名（从 `plugin:<包名>` 的 kind 里取出），如 `dsh-mcp-manager`。 */
  plugin?: string;
  /** 注入形式（`source.form`）：`instructions` / `snapshot` / `catalog` / `recall` / `mcp-status`… */
  form?: string;
  /** 内容文本。 */
  text: string;
  /**
   * `source` 里的**结构化字段**（按 form 各自解析，见 `shared/injectedSource.ts`）。
   *
   * 官方的上下文条目是按 form 分派正文的：指令列出「哪个文件 + 已新增/已更新/已移除」、
   * 目录列出条目、快照列出分节、回忆给出「保留 N 条 · 省略 M 条」。这些字段此前被我们
   * 整个丢掉，界面上只剩一段文字。形状不合预期时**整项不填**，退回「正文 + 原样字段」。
   */
  source?: InjectedSourceView;
}

/**
 * 助手消息里的一个显示段。
 *
 * 外面套一层 `{ step?: number }`：**该段所属的 step**（轮内从 0 起），供轮级统计与
 * 时序判断使用。**连续过程折叠不看 step**：一轮里只有**最后那段正文**留在流里，其余
 * 一切折进按钮（按最后那段正文切成前后两段、各判阈值），所以历史里缺 `step/start` 时
 * 同样折得对（见 `webview/turnProcess.ts`）。
 * 正文的 `readingMessageId` 只来自 durable 助手消息；流式定格不合成这个 ID。
 */
export type Segment = { step?: number } & (
  | { kind: "text"; id: string; text: string; streaming?: boolean; readingMessageId?: string }
  | { kind: "thinking"; id: string; text: string; streaming?: boolean; durationMs?: number; open?: boolean }
  | { kind: "tool"; id: string; tool: ToolCallView }
  | { kind: "approval"; id: string; approval: ApprovalView }
  | { kind: "question"; id: string; question: QuestionView }
  | { kind: "injected"; id: string; injected: InjectedView }
  | { kind: "command"; id: string; command: CommandRunView }
  /**
   * 助手消息里的图片块（模型输出或工具回带的图）。
   *
   * 契约里 `assistant/message` 的 `content` 是完整的内容块联合
   * （`text | reasoning | image | file | tool-call | tool-result`），此前适配器只折叠
   * text/reasoning，**图片块被静默丢弃**——模型给你看一张图，界面上什么都没有。
   * `images` 是已经换成 data URL 的字节（句柄 → `session/attachment` 的 RPC 由控制器
   * 完成），加载中会是空数组（宁可不占位，也不要先闪一个碎图图标）。
   */
  | { kind: "images"; id: string; images: string[] }
  | { kind: "notice"; id: string; level: "info" | "warn" | "error"; text: string }
  /**
   * **认不出的内容块**（官方渲染链的 default 分支：`JsonBlock` + 「未知内容块」）。
   *
   * 此前适配器只认 text/reasoning/image，其余块**整块消失**——模型给的东西在界面上
   * 连痕迹都没有。现在按官方口径留一条 JSON 记录：`type` 是块类型、`json` 是内容
   * （超长会截断，见适配器里的上限）。`file` 块也走这里——官方同样没给它专属分支。
   */
  | { kind: "unknown"; id: string; type: string; json: string }
);

/**
 * 一轮的用时与速度（官方的 turn-time）：轮尾操作条上那枚「用时 X」胶囊 + 点开的明细。
 *
 * - `ranForMs`：本轮总用时 = `turn/end` 的时刻 − 本段开始时刻（与官方
 *   `runMs = turn.end.time - turn.start.time` 同口径）。**同轮被插话切成多段时**
 *   是「本段」的用时（官方没有分段概念，这是本扩展自己的机制）。
 * - `tokensPerSecond`：解码吞吐 = 各 step 的输出 token 之和 ÷ 各 step 解码窗口之和
 *   （官方 `stats.decodeTokens / (stats.decodeMs / 1e3)` 的同一个算法）。
 * - `ttftMs`：**本轮第一步**的首 token 用时（官方 `firstStepTtftMs`）。
 */
export interface TurnStatsView {
  ranForMs: number;
  tokensPerSecond?: number;
  ttftMs?: number;
}

export interface UsageView {  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  /** 缓存读取 token（provider cacheRead），缓存命中率分子。 */
  cacheReadTokens?: number;
  /**
   * 缓存写入 token（provider cacheWrite）。**单独留一份**，与 `cachedTokens` 并存：
   * 后者是两个缓存桶的合并值（占用/压力的复算用得上），而线格式契约里 prompt 侧是
   * **三个互不重叠的桶**（未缓存输入 / 缓存读 / 缓存写），分开留着才看得出哪一桶缺了
   * ——缺桶与会话命中率的分母有关（见 `webview/cacheHit.ts` 的 `billedInputTokens`）。
   */
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /**
   * 服务端给的全量（prompt 侧三桶 + output）。**没有就是没有**，不在这里按
   * `inputTokens + outputTokens` 补一个——线格式里 `inputTokens` 只是未缓存输入，
   * 补出来的总账会漏掉两个缓存桶（见 `dsh/adapter.ts` 的 `toUsage`）。
   */
  totalTokens?: number;
  /** 上下文窗口上限（用于上下文占用条）。 */
  contextWindow?: number;
  /**
   * 输出 token 生成速度（tok/s）：该消息所在 step 的 decode 窗口速度，
   * `outputTokens / (首个 token delta → 最终消息)`，对齐 dsh web 客户端
   * `turn-metrics` 的 decode 吞吐口径（不含 prefill/工具等待）。
   * 仅当该 step 同时有 timing 和 usage 时才计算。
   */
  tokensPerSecond?: number;
}

/** 上下文占用（dsh web 客户端 `context-occupancy` 投影的输出形状）。 */
export interface ContextOccupancyView {
  percent: number;
  usedTokens: number;
  contextWindow: number;
}

export interface DeliverableView {
  /** Host 规范化后的交付路径（执行世界里的目标，不是展示用的相对拼写）。 */
  path: string;
  description?: string;
}

/**
 * 一次**成功的第一方变更调用**登记的产物。
 *
 * 与官方 `DeliverablesTurnData.produced` 同构：同一目标被多次写入会留下多条操作
 * （每条带自己的结算 `seq` 与轮次），展示层才按 `path` 首次出现去重。`argumentPath`
 * 只在「记录值覆盖了参数拼写」时保留，是正文行内代码别名唯一匹配的来源之一。
 */
export interface ProducedFileView {
  /** 登记的目标路径；旧结果没有记录值时可能是相对的参数拼写。 */
  path: string;
  /** 发生覆盖时保留的原始参数拼写（别名）；与 `path` 相同时省略。 */
  argumentPath?: string;
  /** 登记这次产物的 `tool/result` 事件 seq。 */
  seq: number;
  /** 所属轮次；无法确定时省略。 */
  turn?: number;
}

/**
 * 一条 `workspace/changes` 宣告的改动清单里的一项。
 *
 * 形状照抄 Host 的 `WorkspaceChangedFile`（`dsh-workspace-changes/lib/types`），
 * 经认证路由 `/api/changes.summary` 原样取回（见 `dsh/changes.ts` 的校验）。
 */
export interface ChangedFileView {
  /** 会话工作目录内的相对路径；目录之外是绝对路径（点击时按会话 cwd 解析）。 */
  path: string;
  /**
   * 展示路径：工作目录内为相对路径，仓库内位于工作目录之上的为 `../` 路径，
   * 家目录下的为 `~` 路径，其余为绝对路径。**Host 已按它排好序**，界面照序铺。
   */
  display: string;
  /** 新增行数；二进制或过大文件为 0。 */
  added: number;
  /** 删除行数；二进制或过大文件为 0。 */
  deleted: number;
  /** git 报为二进制、或某一侧含 NUL 字节：没有行数，界面显示「二进制」。 */
  binary?: boolean;
  /** 某一侧超过 Host 的字节上限：没有行数与对比，界面显示「过大」。 */
  oversized?: boolean;
}

/**
 * Host 为一条 `workspace/changes` 宣告提供的**本轮改动清单**。
 *
 * **不在会话日志里**：事件本身只带轮号，清单与逐文件对比留在 Host 内存中，按
 * `workspaceChanges.summary(sessionId, seq)` 提供。所以 Host 重启过、或 Session
 * 已释放（打开旧会话）时就没有这份清单——官方 web 端在那时同样**不显示卡片**，
 * 而不是显示一张空卡。
 */
export interface ChangesSummaryView {
  turn: number;
  /**
   * 该轮**开始时的目录**（Host 的规范化记录根），`files[].path` 相对它解析。
   *
   * 0.2.3-alpha.1 起 Host 随清单一起下发；旧 Host 没有这个字段（`undefined`），
   * 消费方按原规则回退会话创建目录。**根不是当前执行目录**：会话可以在这一轮之后
   * 切到别处，历史轮次的清单必须按它自己的记录根解析。
   */
  cwd?: string;
  /** Host 上限内的改动文件，已按 `display` 排好序。 */
  files: ChangedFileView[];
  /** 完整改动文件数，含被上限截掉、没进 `files` 的那些。 */
  total: number;
  /** 全部改动文件的增删行合计，同样含被截掉的那些。 */
  added: number;
  deleted: number;
}

/**
 * 助手消息 id 里的轮号与段号：`a:5` → `{ turn: 5, part: 1 }`；
 * `a:5:2`（插话切分的第二段）→ `{ turn: 5, part: 2 }`；其余 id → undefined。
 */
export function assistantTurnPart(id: string): { turn: number; part: number } | undefined {
  const match = /^a:(\d+)(?::(\d+))?$/.exec(id);
  if (!match) return undefined;
  return { turn: Number(match[1]), part: match[2] === undefined ? 1 : Number(match[2]) };
}

export interface MessageView {
  id: string;
  role: "user" | "assistant";
  /**
   * 消息出现的时刻：用户消息 = 落盘时刻；助手消息 = **本轮开始**的时刻。
   *
   * 助手消息轮尾那个时钟显示的是 `endedAt`（完成时刻），不是这个值——见 `endedAt`。
   */
  ts: number;
  /**
   * 助手消息**停止生成**的时刻（用户消息没有这个键）。
   *
   * 官方把轮尾时钟挂在轮次收场上（`TurnTailNodeView` 的 `closing.time` 取自
   * `turn/end` 事件），所以助手消息末尾显示的是「这轮什么时候答完」，而不是
   * 「什么时候开始处理」——长回答下这两者能差出几十分钟。
   *
   * 写入时机两处（见 `dsh/adapter.ts`）：轮次结束收尾该轮每一段；运行中插话把轮
   * 切成多段时，被切断的那一段在插话落盘那一刻收尾。取不到（跟随窗口从一轮中间
   * 开始、生成中）时界面回落到 `ts`。
   */
  endedAt?: number;
  /** 用户消息正文（助手正文在 segments 里）。 */
  text?: string;
  /**
   * 这条用户消息里**被服务端折成 `@标题`** 的对话引用（`MessageSessionRef`）。
   *
   * 用户在 `@` 列表里选一条历史对话时，插进正文的是官方那条规范 token
   * （`@[标题](dsh-session:…)`，见 `SessionRefView.mention`）。服务端在消息进入模型前
   * 把它换成被引用会话的快照，**顺带把落盘正文里的 token 折成可读的 `@标题`**
   * （`dsh-session-reference` 的 `parseSessionReferenceText` 在 `agent/pre-step` 里跑，
   * 而 `agent-loop` 随后就把这份 decision 原样追加成 durable 事件）——所以落盘的
   * 用户消息里**没有会话 id**，只有标题文字。
   *
   * 会话 id 只留在紧随其后的那条**召回事件**里（`source.references[]`，官方
   * `ReferenceLabelProjector` 也是按这个「召回紧跟被引用的消息」的约定把标签挂回消息
   * 节点的：官方挂 `referenceLabels`，我们额外带上 `sessionId`，因为本扩展的引用要能
   * 点开）。界面据此把 `@标题` 认成会话引用而不是文件引用（见 `webview/mentionLinks.ts`）。
   *
   * 认不出召回形状时整个键缺省——那时 `@标题` 按形状当普通引用（官方 `projectUserText`
   * 的「按形状」那一档），不猜。
   */
  sessionRefs?: MessageSessionRef[];
  segments: Segment[];
  attachments?: Attachment[];
  streaming?: boolean;
  /**
   * 这条用户消息对应的**提交身份**（durable `user/message` 的 `source.rpcId`）。
   *
   * 乐观回显靠它与真实行配对：界面按它去重（同一条不画两遍）并给两边的 React 行
   * **同一个 key**（`p:<rpcId>`），于是 durable 行落位时 React 复用同一个 DOM 节点、
   * 不卸载重建（用户 2026-09-25 报的「消息闪一下」有一半来自这里）。
   * 助手消息没有它。
   */
  rpcId?: string;
  /**
   * 这条用户消息是否是从 `next-step` 领取的插话（官方 Steering）。
   *
   * 插话与普通排队输入不会取消「下次输入时收起」的延后折叠例外；它也不开启新的
   * 交互段。普通用户输入缺省不带此键。
   */
  steering?: boolean;
  /**
   * **只对乐观回显行有意义**的发送状态（真实行没有这个键）。
   *
   * - `sending`：已经交给宿主，等它落地（等 durable `user/message` 的承认）；
   * - `failed`：没发出去。行**留在对话流里**（气泡错误色 + 重发 / 撤回 + 原因）。
   *
   * 只有「已经发出去」的那一类才会有这个键——排队 / 插话中的消息还没发出去，
   * 它们唯一的去处是输入框上方的排队区（见 `PendingMessageView`）。
   */
  sendState?: "sending" | "failed";
  /** 失败原因（`sendState === "failed"`）：`@key:arg` 标记或服务端原文，界面 `resolveText`。 */
  sendError?: string;
  /**
   * 轮尾的用时与速度（`turn/end` 时写入，见 `TurnStatsView`）。
   *
   * 只在**轮次结束后**才有值：轮次进行中算不出总用时，也不该显示。
   */
  turnStats?: TurnStatsView;
  model?: string;
  /**
   * **本 step** 的用量：上下文占用条与输出速度（tok/s）读它。
   *
   * 「本 step」是要紧的：一轮里多个 step 时它只反映最后一个 step。界面上那枚缓存命中率
   * **不读它**——那是会话累计口径（`tokenUsage` 投影），官方「本轮用量」对话框则是
   * **整轮累加**（`@deepseek-ai/dsh-token-meter` 的 `deriveTurnTokenUsage`）：三个数
   * 各有各的范围，谁也不能拿来当另一个用。
   */
  usage?: UsageView;
  deliverables?: DeliverableView[];
  /**
   * 本轮**产生**的文件（成功的 write / edit / str_replace_editor 调用）。
   *
   * 与 `deliverables`（`present` 工具的显式申报）是两回事：官方也分开算——
   * 这是从工具调用与结算结果推导的，不依赖模型记得在正文里点名
   * （`dsh-client-ui-deliverables` 的 `producedForClosing`）。界面在轮尾列出它们。
   *
   * 每条是**一次操作**而不是一个去重后的路径：同一文件先写后改会留下两条，参数
   * 别名（`argumentPath`）也不能因为展示去重而丢掉——正文行内代码的唯一匹配要用它。
   */
  produced?: ProducedFileView[];
  /**
   * 本轮**改动文件卡片**的坐标：该轮最新一条 `workspace/changes` 宣告。
   *
   * 卡片内容不在这条事件里（它的 `data` 只有轮号）：宿主持有坐标后按 `seq` 去
   * Host 读清单（`/api/changes.summary`），界面按 `seq` 查表（见
   * `webview/state.ts` 的 `changesSummaries`）。同一轮后来的宣告**替代**先前的
   * （官方 `DeliverablesTurnData.changes` 同口径），所以这里直接覆盖。
   */
  changes?: { turn: number; seq: number };
  /** 出错时的提示文本。 */
  error?: string;
}

/**
 * 一条**已经按下发送、还没被服务端承认**的用户消息（乐观回显）。
 *
 * 官方对应物是 `ISession.beginSubmission` 塞进会话快照的 `PendingSubmission`
 * （`dsh-api-session-controller`）：点击那一刻同步进状态，界面先画出来，等 durable
 * `user/message` 的 `source.rpcId` 回来再收回。没有它，用户消息要等
 * 「拉起后台 → 建会话 → prompt → 服务端落盘 → follow 流推事件」整条链走完才出现
 * （第一条消息最慢，冷启动时是秒级）。
 *
 * **只收「已经发出去」的那一类**（用户 2026-09-25 口径）：按下发送那一刻 agent 空闲 =
 * 这一次会立刻 `session/prompt`，那一条就该即刻出现在对话流里。**运行中发送（排队 /
 * 插话）不进这个账本**——它还没发出去，唯一的去处是输入框上方的排队区，而那里由服务端
 * 的队列名册驱动（`syncQueue` 那条老路径，本次一个字没动）。于是「这条画在哪」不需要
 * 一个字段来表达：账本里的每一条都进对话流。
 *
 * 它**不并进** `messages`：未承认的回显没有轮次，混进去会给轮次横条的锚点归属
 * 造出一个假锚点（见 `webview/turnRail.ts` 的 `collectLoadedTurns`）。
 */
export interface PendingMessageView {
  /**
   * 本次提交的 requestId。
   *
   * 它是回显与真实消息的**唯一关联身份**：durable `user/message` 的
   * `source.rpcId` 带回的就是它。
   */
  requestId: string;
  /** 客户端墙上时钟（消息气泡上的时间）。 */
  ts: number;
  /** 正文原文（拼引用之前的用户输入，与宿主 `submissions` 里记的那份同源）。 */
  text: string;
  /** 附件（与草稿芯片同形：图片带 `dataUrl`、文件带上传状态）。 */
  attachments: Attachment[];
  /**
   * 生命周期状态：
   * - `sending`：已交给宿主，还没听说受理（等 durable 承认）；
   * - `failed`：没发出去。**行留在对话流里**（气泡红色 + 重发 / 撤回 + 原因），
   *   它不进会话内容，也不参与后续任何 prompt——唯一的再发路径是那颗「重发」。
   */
  status: "sending" | "failed";
  /**
   * 失败原因（`status === "failed"`）。
   *
   * `@key:arg` 标记（宿主发的通用原因，界面按当前语言翻译）或服务端 / 传输层的
   * 原始报错（原样露出，不翻译）。
   */
  error?: string;
  /**
   * 落位锚点：提交那一刻对话流里**最后一条 durable 行的 id**（当时还没有任何行、或没有
   * 会话时为 `undefined`）。
   *
   * 只给失败行用。`sending` 那条的落位跟着「真实行将来落在哪」（`pendingInsertIndex`），
   * 而失败那条的**真实行永远不会来**——没有锚点的话，后一轮开始后它会被一路排到会话
   * 最底部（用户 2026-10-16 报的现场）。锚点行不在当前窗口（翻页翻掉了、换了窗口）时
   * 退回那条判据。
   */
  anchor?: string;
}

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoView {
  id: string;
  content: string;
  status: TodoStatus;
}

export interface SessionSummaryView {
  id: string;
  title: string;
  updatedAt: number;
  cwd?: string;
  running: boolean;
  /**
   * 「我离开时它正在生成，等我回来它已经生成完毕」：历史列表里标题显示蓝色，与运行中同色。
   * 宿主维护（controller 的 `unreadSessionIds` 与 `leftGeneratingSessionIds`：离开时记标记，
   * 收尾时兑现），打开会话即清除。会话在别处跑完、而本窗口从没打开过它，不算未读。
   */
  unread?: boolean;
  /** 这条会话里有收藏的回答：历史列表画一枚小书签（见 `dsh/bookmarkStore.ts`）。 */
  bookmarked?: boolean;
  blank?: boolean;
  /**
   * 这条**空壳**此刻正被本宿主的某个会话窗口当作用前会话（「在用」，不是独占）。
   *
   * 空壳由窗口共享（用户 2026-11-02 口径）：两个窗口同时停在同一条空壳上同样是「在用」。
   * 只对空壳有意义——内容会话被别的窗口打开是既定的共享形态，不构成删除障碍，所以宿主
   * 只给 `blank === true` 的行算这一位（见 controller 的 `occupiedBlank`）。它是**运行期**
   * 状态，按当下绑定现算，不落盘。
   */
  occupied?: boolean;
  /**
   * 源会话 id：分支（`session/fork`）出来的会话带它，列表里靠标题前缀
   * （`texts.forkedTitle` 的「分支: 」）与普通会话区分——**同级的行**，不缩进
   * （用户 2026-09-19 口径）。
   *
   * 注意**不能**用「有没有它」判断该不该显示——子代理会话也有它，
   * 但子代理另有 `origin: 'subagent'`（见 `dsh/sessionList.ts`）。
   */
  parentSessionId?: string;
}

/**
 * 通知队列里的一条（宿主 → 界面的镜像项，见 `docs/design-notifications.md`）。
 *
 * 只有宿主会铸造 / 合并 / 确认；界面拿到的是**某一刻的列表**，确认时把 `id` 与当时
 * 渲染出来的 `count` 一起回给宿主（迟到的一次点击不该吞掉它之后又发生的那次，
 * 见 `dsh/notificationQueue.ts` 的 `acknowledge`）。
 */
export interface NotificationView {
  /** 稳定 id（确认按它定位）。 */
  id: string;
  /** 归属会话；缺省 = 共享通知（所有视图都看得到）。 */
  sessionId?: string;
  level: "error" | "warn" | "info";
  /** 语言中立标记（`@key:arg`），界面按当前语言翻译。 */
  text: string;
  /** 合并进来的实际发生次数（> 1 时界面要显示次数）。 */
  count: number;
  firstAt: number;
  lastAt: number;
  acknowledged: boolean;
}

export interface ModelEffortView {
  id: string;
  name: string;
}

export interface ModelOptionView {
  id: string;
  name: string;
  description?: string;
  efforts?: ModelEffortView[];
  defaultEffort?: string;
  /** 上下文窗口上限，用于占用条。 */
  contextWindow?: number;
  /** 该模型是否接受图片输入（目录里的 input 模态）。 */
  acceptsImage?: boolean;
}

export interface ProviderGroupView {
  id: string;
  name: string;
  models: ModelOptionView[];
}

export interface ModelSelectionView {
  provider: string;
  model: string;
  /** 展示用名称，如「DeepSeek-V4-Pro」。 */
  label: string;
  reasoningEffort?: string;
  efforts?: ModelEffortView[];
  /** 该模型的上下文窗口上限，用于占用条。 */
  contextWindow?: number;
  /** 该模型是否接受图片输入（目录里的 input 模态）。 */
  acceptsImage?: boolean;
}

/** 目标生命周期（`GoalSnapshot.phase` 词表，逐字取自 `dsh-goal`）。 */
export type GoalPhase = "active" | "paused" | "blocked" | "complete";

/**
 * 目标续跑授权（官方的**进程内**状态，从不持久化）。
 *
 * 值域逐字取自 `dsh-goal` 的 `GoalActivation`（0.2.2-rc.1）。`GoalProjection` 里
 * 没有它——投影只反映 durable 阶段；要拿它只能读 `goals/get`（`GoalView`）或收
 * `goal/activation-changed` 事件。缺失 = 还不知道，界面**不得**按 `armed` 猜。
 */
export type GoalActivation = "armed" | "disarmed";

/**
 * 目标条的数据（`goal` 投影的**嵌套**形状）。
 *
 * 线格式是
 * `{ goal: { id, revision, objective, phase, blockedReason?, maxGoalRounds },
 *    roundsStarted, createdAt, updatedAt }`
 * ——目标本体嵌在 `goal` 里，轮次计数却在**外层**。
 * 早先按扁平的 `{objective, phase, rounds, maxRounds}` 读，于是
 * `goal?.objective` 恒 undefined、状态恒被清空（docs/design-projections.md）。
 */
export interface GoalView {
  id?: string;
  revision?: number;
  objective: string;
  phase: GoalPhase;
  /** 已开始的轮次数（外层 `roundsStarted`）。 */
  rounds: number;
  /** 轮次上限（`goal.maxGoalRounds`；契约里是必填字段）。 */
  maxRounds?: number;
  /** 仅在 `phase === "blocked"` 时给出。 */
  blockedReason?: string;
  /**
   * 进程内续跑授权（官方 `GoalView.activation`）。
   *
   * 只在 id / revision 与这条目标一致时才有值（官方 `GoalDock` 的匹配判据）；
   * 其余时候缺席 = 还不知道，目标条据此既不给暂停也不给恢复。
   */
  activation?: GoalActivation;
}

/**
 * 目标条操作使用的 CAS 身份（官方 `goals/pause|resume|clear|edit` 的 `ref`）。
 *
 * 只有 `id` 与 `revision` 都完整时才能交给目标 Remote；缺任一项就当作暂时拿不到
 * 身份，不发请求，避免猜一个 revision 覆盖掉别的窗口刚改过的目标。
 */
export interface GoalRefView {
  readonly id: string;
  readonly revision: number;
}

/** 从目标条数据取 CAS 身份；身份不完整时返回 undefined。 */
export function goalRefOf(goal: GoalView | undefined): GoalRefView | undefined {
  if (!goal) return undefined;
  if (typeof goal.id !== "string" || !goal.id) return undefined;
  if (typeof goal.revision !== "number" || !Number.isFinite(goal.revision)) return undefined;
  return { id: goal.id, revision: goal.revision };
}

/**
 * 目标条两个动作的**唯一判据**，逐字取自官方 `GoalBar`：
 * - `pause`：`phase === 'active' && activation === 'armed'`；
 * - `resume`：`phase !== 'active' || activation === 'disarmed'`；
 * - complete 整条不渲染（官方 GoalBar 与本地同一条早退），两个动作都算无。
 *
 * 授权**未知**时 active 目标两个都是 false——不把「还没读到」当成 armed，
 * 也不给一个点了会被服务端拒绝的恢复按钮。
 */
export function goalBarActions(goal: GoalView | undefined): { readonly pause: boolean; readonly resume: boolean } {
  if (!goal || goal.phase === "complete") return { pause: false, resume: false };
  return {
    pause: goal.phase === "active" && goal.activation === "armed",
    resume: goal.phase !== "active" || goal.activation === "disarmed",
  };
}

/**
 * 当前窗口正在查看**子代理会话**时的上下文（普通会话没有这个字段）。
 *
 * 官方把「正在看子代理」建模成**会话地址**（`SubagentAddress`）：会话视图整个换成
 * 子代理的对话，消息流、生成状态、队列全部来自子代理会话本身。标题上的切换清单
 * 读的是整棵 `SubagentTreeView`；这里保留地址本身（恢复 / 发送 / 停止 / 只读判定）
 * 与直接父目录快照（进入时随行的兄弟种子）。
 */
export interface SubagentContextView {
  /** 直接父会话 id：面包屑 / 恢复地址 / 发送与停止路由都以它为权威。 */
  parentSessionId: string;
  /** 直接父会话标题（还没有标题时退回父会话 id）。 */
  parentTitle: string;
  /**
   * 生命周期模式。`one-shot` 的对话是**只读**记录（官方 `SubagentReadOnlyComposer`
   * 的选举：一次性子代理永远只读）；`continuable` 才有输入框。
   */
  mode: "one-shot" | "continuable";
  /**
   * 父会话的直接子代理目录（含当前这个）。
   *
   * 切换清单改画整棵 `subagentTree` 之后，它仍保留：进入子代理时随行的父目录
   * 种子、恢复路径回填，以及「当前这一层的兄弟有哪些」。父会话域不在时至少含
   * 当前这一个（它的地址必须成立，否则根本进不来）。
   */
  parentEntries: SubagentView[];
}

/** 一条子代理（子代理目录一行）。
 *
 * 三个来源的字段集**不一样**，别互相套用：
 * - `subagentCatalog` **投影**返回 `SubagentCatalogEntry`：`{id, createdAt, mode,
 *   label?}`——**没有 `kind`/`activity`**（0.1.7-alpha.1 起 `mode` 还多一个 `unknown`）；
 * - `subagent/catalog` **durable 事件**：`{version, childId, childCreatedAt, mode, label?}`；
 * - 0.1.7-alpha.1 之前还有一条 `subagents/list` RPC（`SubagentListEntry`：
 *   `{kind:'child'|'diagnostic', id, activity, hasChildren, mode, label?}`），
 *   该端点在新版已删除——`activity` 现在由 `api-session/status` 中继补齐。
 *
 * 早先把 RPC 行的过滤（`kind === "child"`）套在投影上，于是面板每次刷新都被
 * 清空（docs/design-projections.md）。
 */
export interface SubagentView {
  id: string;
  /**
   * 父会话记下这条「子代理建立」事实的时刻（epoch ms）。
   *
   * 两个来源带它：`subagentCatalog` 投影的 `createdAt`（`SubagentCatalogEntry`）与
   * `subagent/catalog` durable 事件的 `childCreatedAt`；旧 `subagents/list` RPC 行没有，
   * 没有就是 `undefined`。
   *
   * 用途有两处：新子代理登记时、排序账本还没有这一条时，宿主把它记作**起始判定时间**
   * （见 `controller.mergeSubagentEntries`；DSH 0.2.3-alpha.1 起初始委派任务不再发
   * `api-session/activity`，不能等打开清单的 `session/list` 才补；已有判定时间不覆盖），
   * 以及判定时间并列时决定先后（见 `dsh/subagentOrder.ts`）。同一毫秒建出来的一批子代理
   * 会并列——那时若按「数组是怎么攒起来的」排，父会话域的目录与子代理页的父目录快照可能
   * 给出两个顺序，进出子代理就会看到先后变了。带上创建时刻，先后对所有来源都是同一个。
   */
  createdAt?: number;
  /**
   * 界面上的显示名。**宿主下发前已经解析过**：目录来源给了真 label 就用它；只给了
   * 会话 id（workflow 派发的子代理没有描述符 label）时按「当前打开时的描述符 label →
   * 会话标题 → 会话 id」兜底，界面不必自己再猜（判据见 `controller` 的
   * `resolveSubagentDisplay` 与标题账本 `subagentTitles`）。
   */
  label: string;
  /**
   * 生命周期模式。打开子代理对话时必须原样带上：硬编码 `continuable` 会被
   * 宿主以 `subagent/unauthorized` 拒绝 one-shot 子代理。
   */
  mode: "one-shot" | "continuable";
  /**
   * 是否驻留。
   *
   * 三个来源都没有这个字段（0.1.7-alpha.1 之前由 `subagents/list` RPC 给，
   * 之后由 `api-session/status` 中继补）：刷新时保留已知值、未知就**不下发**——
   * 界面据此渲染「生成中」还是静止档，而不是猜一个「正在运行」。
   *
   * 宿主侧的唯一账本是 `controller.subagentRunning`：`session/list` 的原始行与
   * `api-session/status` 中继都往里写，目录行**登记时**再由它回填——两条路径的
   * 到达顺序因此不再决定成败（见 `mergeSubagentEntries`）。
   */
  activity?: "running" | "inactive";
  /**
   * 用户**还没读过**这条子代理的结果。
   *
   * 与 `activity` 同一条纪律：目录的三个来源都给不出这一位，它是宿主账本
   * （`controller.unreadSessionIds`，判据与「生成完毕未读」完全同源：离开时它正在
   * 生成、收尾时记未读，打开它的会话即清）的现算值，登记时回填、变化时重发。
   *
   * 界面用它把「服务端已收尾、结果还没被看过」与「看过之后的静止态」分开
   * （见 `webview/subagentRow.ts`）：前者读作**已完成**，后者读作模式名
   * （可继续 / 一次性）。
   */
  unread?: boolean;
  /**
   * 子代理的**累计耗时与最近一轮边界**（`subagentTiming` 投影已消费字段）。
   *
   * 宿主账本来自两条权威来路：`session/list` 每行的 `projections.values.subagentTiming`
   * （未打开的子代理会话也能拿到计时）与已打开子代理域自己的投影帧；两者按
   * `asOfSeq` / 投影水位取新，不重算、不猜状态。字段缺失 = 这一版没有这项能力
   * （`lastTurnEndedAt` 是 0.3.0-rc.1 才补的可选字段，旧版只有 `settledMs`），
   * 界面只显示能证明的部分。
   *
   * 界面按原始边界现算耗时：运行中用当前时刻，已停止的 `active` 只到 `through`
   * （被中断的未结束轮次），绝不用更新的会话元数据补齐。它不参与状态、Token 与排序。
   */
  timing?: SubagentTimingView;
}

/**
 * `subagentTiming` 投影里本扩展消费的字段。
 *
 * 官方口径（`dsh-subagent` 的 `SubagentTimingProjection`）：`settledMs` 是子代理
 * 自己有描述符之后已结束轮次的累计耗时；`active` 是尚未 `turn/end` 的那一轮
 * 的同一切面边界（`through` 只随已折叠事件前进）；`lastTurnEndedAt` 是最近一个
 * 已结束轮的结束时刻。`lastTurnCompleted` **有意不消费**：本扩展的「已完成 /
 * 可继续」由宿主已读账本与驻留状态决定，计时只补时长。
 */
export interface SubagentTimingView {
  settledMs: number;
  active?: { since: number; through: number };
  lastTurnEndedAt?: number;
}

/**
 * 子代理树的根：当前窗口所在会话的**顶层会话**。
 *
 * 用户 2026-10-20 口径：切换入口在标题上，展开的清单先列顶层会话、再列它下面的
 * 子代理树。正在看顶层会话时根就是它自己；正在看子代理时根是它的最上层祖先。
 */
export interface SubagentTreeRootView {
  id: string;
  /** 顶层会话标题（还没有标题时退回会话 id，界面再按语言兜底）。 */
  title: string;
  running: boolean;
}

/**
 * 子代理树的一行（先序展开的扁平节点）。
 *
 * `depth` 从 1 起：**由顶层会话直接调用的子代理就是第 1 层，与顶层会话行同级对齐**；
 * 更深一层 `depth + 1`，界面按它缩进。树里保留 `parentSessionId`，界面据此计算
 * 「当前会话一共有多少子代理」以及避免把祖先 / 兄弟认错。
 */
export interface SubagentTreeNodeView extends SubagentView {
  parentSessionId: string;
  depth: number;
}

/**
 * 当前窗口所在会话所属的**子代理树**（顶层会话 + 先序扁平节点）。
 *
 * 宿主现算、随会话状态片段下发：树可以在同一个顶层会话的不同子代理页之间复用，
 * 所以它不放在 `SubagentContextView`（那里的地址只描述当前这一条子代理）。
 * 普通会话没有子代理、且它自己也不是子代理时，这个键缺省。
 */
export interface SubagentTreeView {
  root: SubagentTreeRootView;
  nodes: SubagentTreeNodeView[];
}

/**
 * 一条斜杠命令的执行记录。
 *
 * 由会话日志里的 `command/run` ↔ `command/done` 按 `commandId` 配对折出：
 * 官方 web 端把它渲染成持久节点（两个事件都是**日志事件**，不是模型表层），
 * 这样任何入口发出的命令都有可见结果——包括命令面板上的按钮。
 */
export interface CommandRunView {
  commandId: string;
  /** 命令名（不含前导斜杠）。 */
  name: string;
  /** 命令名之后的原始参数（`command/run` 的 `args`，前导空白含在内）。 */
  args?: string;
  state: "running" | "ok" | "error";
  /** 处理器给出的结果文案；成功时也可能没有。 */
  text?: string;
}

/** 官方 `SessionJob.status` 的五态（`dsh-api-session-controller` 的线上契约）。 */
export type JobStatus = "running" | "stopping" | "completed" | "killed" | "failed";

export interface JobItemView {
  id: string;
  kind: string;
  label: string;
  /**
   * 服务端提供的人类可读说明（官方 `JobView.description`）。
   *
   * 非空时用作任务行标题及相关操作的提示名；没有时回退 `label`，再回退 `id`
   * （`dsh/jobView.ts` 已把空 `label` 折成 `id`）。它不替代原始命令：展开区的
   * 命令头与复制内容仍使用 `label`。
   */
  description?: string;
  /**
   * 五态之一，也可能是**服务端将来新增的状态**。
   *
   * 这里刻意保留原字符串、不折成已知值：以前未知状态被兜底成 `"completed"`，
   * 于是服务端一加新状态（比如 `paused`）界面就显示「已完成」——一个与事实相反
   * 的**肯定结论**。界面按查表 + 兜底渲染（未知 → 原样显示、不猜色调）。
   * 类型写成 `JobStatus | (string & {})`：既保留自动补全，又接受任意字符串。
   */
  status: JobStatus | (string & {});
  /**
   * 生产者的**实时进度行**（`3/10`、当前阶段），收场时服务端自己清空。
   *
   * 与 `detail` 是同一个位置的两代值（官方 `jobDetail(job) = progress ?? detail`）：
   * 在跑的看进度、收场的看终态原因，界面按这个顺序取，不两个都画。
   */
  progress?: string;
  /**
   * 输出环的绝对坐标（契约里的 `output`）：`total` 是下一条 chunk 的起始偏移
   * （没写过输出就是 0），`earliest` 是还在环里的最旧字节。
   *
   * 界面只用它判**这一行值不值得展开**（官方 `isObservable`：live 恒可展开，
   * 已结束的要有保留输出）——拿不到这两个数就不给展开入口，不猜「可能有输出」。
   * 契约里的 `spillPaths` 不消费（那是溢出文件的说明，本扩展没有对应入口）。
   */
  output?: { total: number; earliest: number };
  detail?: string;
  startedAt: number;
  finishedAt?: number;
}

/**
 * 自动化任务（DSH `schedule`）的规则种类。
 *
 * 服务端把「一次性」拆成两支：`after`（创建时给的相对延迟）与 `at`（绝对时刻）。
 * 两者都只存 UTC 目标、**不存创建时的时区**；`every` 是固定间隔（不是日历规则），
 * `daily` / `weekly` / `cron` 才带隐含时区的墙上时钟。种类身份属于服务端，这里原样
 * 保留（见 `dsh/scheduleView.ts` 的收窄）。
 */
export type ScheduleKind = "after" | "at" | "every" | "daily" | "weekly" | "cron" | "rrule";

/** 任务状态（官方 `ScheduleCatalogEntry.status`；旧代只有 `active` / `inactive`）。 */
export type ScheduleStatus = "active" | "paused" | "ended" | "inactive" | (string & {});

/**
 * 投递目标（官方 `ScheduleTarget` 的界面投影）。
 *
 * - `session`：每次投递都进同一个已存在的会话；
 * - `new_once`：第一次投递新建一个会话，之后都投给它（`sessionId` 是预留的会话 id）；
 * - `new`：每次投递都新建一个会话（没有被复用的目标会话，`sessionId` 只在有过投递时出现）。
 */
export interface ScheduleTargetView {
  kind: "session" | "new_once" | "new" | (string & {});
  /** 这条任务的投递落点（官方 `taskSessionId` 口径；没有时为 `undefined`）。 */
  sessionId?: string;
  /**
   * `new` / `new_once` 的创建工作区（`target.create.workspaceId`，0.4.0-alpha.1 起）。
   *
   * 与 `cwd` 互斥：有它时会话归入该工作区；`cwd` 在新版只表示不属于任何工作区的目录。
   * 旧服务端没有这个字段，旧任务仍只有 `cwd`。
   */
  workspaceId?: string;
  /** `new` / `new_once` 的创建目录（`target.create.cwd`）；用来判断「目录改过没有」。 */
  cwd?: string;
  /**
   * `new` / `new_once` 的创建预设（`target.create.agentPreset`）。
   *
   * 不显示，只在目录未改时原样带回：编辑一次名称就把用户选的预设丢掉，是
   * 一次静默的数据丢失（官方 `draftTarget` 同口径）。
   */
  agentPreset?: string;
}

/**
 * 注册的 Workspace（`workspace/follow` 的 `WorkspaceView` 投影），供自动化任务的
 * 「创建目录」候选使用。
 *
 * 为什么需要它：`session/list` 只带已经创建过会话的 `cwd`，已登记但还没有会话的
 * Workspace 从会话列表里根本看不到；注册表才是官方 `projectChoices` 的来源。
 */
export interface ScheduleProjectView {
  /** 注册 Workspace 的稳定身份（`WorkspaceView.workspaceId`）；新版目标以它为准。 */
  workspaceId?: string;
  /** 注册 Workspace 的规范路径（`WorkspaceView.path`）。 */
  path: string;
  /**
   * 用户可读标题（`WorkspaceView.title`）。
   *
   * 旧服务端 / 旧帧可能没有；缺失时界面按路径显示，不编一个标题。
   */
  title?: string;
}

/**
 * 一条自动化任务（`schedule/catalog` 的一条，宿主已收窄）。
 *
 * 服务端把「规则」与「投递状态」放在同一条记录上（`ScheduleCatalogEntry` =
 * `ScheduleRecord` + `target` + `involvedSessionIds` + `status` + 可选 `updatedAt` /
 * `executionActive` / `deliveryFloorEndsAt` / `lastDelivery`）。界面要的正是这两半：
 * 规则用来显示频率、也是编辑时的比较基准；状态与最近一次投递用来显示「已结束」。
 *
 * **指令正文（`prompt`）也在里面**：官方详情页把完整指令显示出来，而这段文字只由
 * 服务端持有——界面自己截不出来。它属于这个任务的展示内容，不进会话正文。
 */
export interface ScheduleItemView {
  id: string;
  /**
   * 任务的投递落点（不是「归谁管」）。
   *
   * 旧代目录把它当原始绑定（编辑 / 删除都按它走），所以旧代仍按旧字段读；
   * 新代按 `target` 的 `taskSessionId` 口径折算（见 `scheduleTargetView`），`new` 目标
   * 首次投递前可以是空串。**归属**判据是 `involvedSessionIds`，两者不要混用。
   */
  sessionId: string;
  /** 新代目录：目标与投递相关的会话集合（创建 / 编辑 / 目标会话），不是投递目标本身。 */
  involvedSessionIds?: string[];
  /** 新代使用全局 edit/history API。 */
  api?: "edit";
  /** 新代目录的编辑基准（乐观并发）；旧代没有。 */
  updatedAt?: string;
  /** 新代的投递目标（旧代没有，按 `sessionId` 归到 `session`）。 */
  target?: ScheduleTargetView;
  /** 新代：最近一次投递仍在目标会话里排队或执行（`new` 目标不设这一位）。 */
  executionActive?: boolean;
  /** 新代：最小投递间隔结束时刻（未来才有这一位；这之前手动执行会被拒）。 */
  deliveryFloorEndsAt?: string;
  /** 新代：创建时刻。 */
  createdAt?: string;
  rrule?: string;
  /** 任务名（创建时必填，最多 120 字符）；界面**一律**用它命名任务。 */
  title: string;
  /** 到点要送进目标会话的指令正文。 */
  prompt: string;
  kind: ScheduleKind | (string & {});
  /**
   * `active` = 还会触发；`paused` = 用户暂停；`ended` = 已结束（一次性任务投递后、
   * 或服务端停用它）；旧代的 `inactive` 与 `ended` 同义。
   *
   * 与 `JobItemView.status` 同一条纪律：**保留原字符串、不折成已知值**——服务端将来
   * 多一个状态时，界面按原样显示，不猜成「启用中」。
   */
  status: ScheduleStatus;
  /** 已提交的下一次目标（`ended` / `paused` 时是最后一次），RFC3339 UTC。 */
  scheduledAt: string;
  /** `kind: 'after'` 的原始延迟秒数。 */
  afterSeconds?: number;
  /** `kind: 'every'` 的固定间隔秒数（服务端保证 ≥ 60）。 */
  everySeconds?: number;
  /** `daily` / `weekly` 存的本地墙上时间（`HH:mm:ss.SSS`）。 */
  time?: string;
  /** `daily` / `weekly` / `cron` 的规则时区（IANA）；其余种类没有。 */
  timeZone?: string;
  /** `weekly` 的 ISO 星期集合（1 = 周一，唯一升序）。 */
  weekdays?: number[];
  /** `cron` 的**规范**五段表达式（服务端存的就是规范化后的文本）。 */
  expression?: string;
  /**
   * 最近一次已确认的收件箱投递。
   *
   * 它只说明「消息进了收件箱」，**不是**模型执行完成（官方口径）。界面显示的
   * 时间就是这一次的发生时刻；`messageId` 不是给人看的东西，不消费。
   */
  lastDelivery?: { scheduledAt: string; deliveredAt: string };
  /**
   * 这条任务的规则能不能当编辑基准（`false` = 读不出完整规则，只能看）。
   *
   * 服务端的 `schedule/update` 是「比较并交换」，提交的 `expected` 必须与它存的规则
   * 完全一致；词表外的种类、或墙钟规则缺字段时**拼不出**这份基准，界面就该只读——
   * 让用户改半天再被拒（`schedule_conflict`）比一开始就说明白差得多。
   * 缺省（`undefined`）当作可编辑：宿主是唯一会设 `false` 的地方。
   */
  editable?: boolean;
}

/**
 * 一条已保存的投递记录（`schedule/history` 的记录）。
 *
 * `prompt` 是**当时真正发出去的那份指令**：任务后来改过指令时，旧记录仍是旧文本；
 * 更老的记录没有这一位（服务端补不出来），那时**不许**拿当前指令顶替。
 */
export interface ScheduleDeliveryView {
  scheduledAt: string;
  deliveredAt: string;
  prompt?: string;
}

/**
 * 运行时间编辑提交的一档（`ScheduleTimingChange` 的线格式）。
 *
 * `at` 用**本地日期时间 + 显式时区**这一支（`LocalAtInput`）：一次性的目标只存 UTC
 * 时刻，编辑时用哪个时区解释由用户选的那一档决定。其余各档与创建时的选择器同形。
 */
export type ScheduleTimingChangeView =
  | { kind: "at"; at: { date: string; time: string; time_zone: string } }
  | { kind: "every"; every_seconds: number }
  | { kind: "daily"; daily: { time: string; time_zone: string } }
  | { kind: "weekly"; weekly: { time: string; time_zone: string; weekdays: number[] } }
  | { kind: "cron"; cron: { expression: string; time_zone: string } }
  | { kind: "rrule"; rrule: string };

/**
 * 一条任务当前的读取状态（供 `schedule/history` 的响应与界面空态判据共用）。
 *
 * 服务端把「这次读到的记录」与「历史被裁剪的两种事实」分开返回，界面也必须分开：
 * `earlierRecordsUnavailable` 是「更早的可能没有」，`earlierRecordsPruned` 才是
 * 「确实被删过」——只有后者才显示保留口径的说明。
 */
export interface ScheduleHistoryRetention {
  /** 服务端保留窗口（天）。 */
  days: number;
  /** 每个任务最多保留多少条记录。 */
  records: number;
}

/**
 * 排队中（尚未发送）的消息。
 *
 * 两种线格式都折到这里（见 `dsh/queueView.ts`）：当前服务端是 `inbox` 投影的
 * `next-turn` / `next-step` 两列，旧服务端是 `SessionQueuedItem` 的
 * `placement`（`queued` / `steering` / `context`，后者是插件注入的环境上下文，
 * 不算用户消息，宿主不下发）。
 */
export interface QueuedMessageView {
  /** 消息 id；取消 / 重新编辑时经 session/updateQueue 带回。 */
  id: string;
  /**
   * 提交这批内容时客户端铸造的 requestId（当前服务端在 inbox 消息的
   * `source.rpcId` 上，旧服务端是 `SessionQueuedItem.rpcId`）。
   * 用于把队列项对回用户原始输入——线上正文含内联的文件上下文，不是原样。
   */
  rpcId?: string;
  /** 消息文本内容：优先用户原始输入，取不到才退回线上文本。 */
  text: string;
  /** 已恢复的附件数量（有原始记录时）。 */
  attachments?: number;
  /** 是否携带图片/文件等附件（文本为空时界面用「附件」占位）。 */
  hasMedia?: boolean;
  /** `queued`（排队等待）或 `steering`（中途插话）。 */
  placement: "queued" | "steering";
}

/** 斜杠命令描述符（commands/list）。 */
export interface CommandView {
  /** 官方插件身份；本地化不能仅凭命令名覆盖同名自定义命令。 */
  definitionId?: string;
  /** 技能提供方发布的指令文件；虚拟技能可以不提供。 */
  skillPath?: string;
  name: string;
  description: string;
  hint?: string;
  /**
   * 这条其实是**技能**而非斜杠命令（来自 `skills/list`）。
   *
   * 技能没有 `commands/execute` 处理器：选中它只是把名字写进正文（用户照着
   * 点名让模型调起），所以界面要标出来，别让用户以为回车就会执行。
   */
  skill?: boolean;
}

/** 文件引用候选（fileReferences/list）。 */
export interface FileRefView {
  path: string;
  kind: "file" | "directory";
  /**
   * 界面自己插入的「返回上一层目录」行（不是服务端给的候选）。
   *
   * 只在 `@` 查询已经进入某个子目录时才有：它的 `path` 是**上一层目录**的
   * 拼写（工作区根目录是空串），选中它就回到那一层。服务端从不产出这个标记。
   */
  parent?: boolean;
}

/**
 * 对话引用候选（`sessionReferenceResolver/candidates`）。
 *
 * 官方的 `@` 源是**文件与对话共用同一个列表**（`dsh-client-ui-reference` 的
 * `candidates()` 并行取 `fileReferences.list` 与
 * `sessionReferenceResolver.candidates`，按 `section.files` / `section.sessions`
 * 分两组渲染）。选中一条就是把 `mention`（`@[标题](dsh-session:…)`）插进正文——
 * 服务端在用户消息进入模型前把它换成被引用会话的快照，客户端不做任何读取。
 */
export interface SessionRefView {
  sessionId: string;
  /** 候选标题（最近一次会话标题，没有标题时是会话 id）。 */
  label: string;
  /** 规范 mention token（`@[label](dsh-session:…)`），插入正文用。 */
  mention: string;
  /** 源会话的工作目录（没记录时缺失）。 */
  cwd?: string;
  /** `cwd` 与**当前会话**的工作目录相同（服务端算好的，客户端不比较路径）。 */
  sameWorkspace?: boolean;
  /** 源会话时间（服务端候选给的是创建时间，epoch ms）；仅用于列表显示。 */
  updatedAt?: number;
}

/**
 * 一条**已经发出去**的对话引用在消息正文里的身份（见 `MessageView.sessionRefs`）。
 *
 * 正文里留下的是折叠后的 `@label`；点开要用的是 `sessionId`。两者都来自紧随消息的
 * 召回事件（`source.references[]`），不是从正文里猜的。
 */
export interface MessageSessionRef {
  /** 正文里那个 `@label` 的标题文字（服务端折出来的原文，未转义）。 */
  label: string;
  /** 被引用会话的 id；召回记录里缺这个字段时只做显示、不做成链接。 */
  sessionId?: string;
}

/** 上下文窗口的权威值来源（由服务端 `request/context` 事件给出）。 */
export interface ContextWindowView {
  tokens: number;
  /** 该上下文窗口属于哪个模型（模型 id）。 */
  model: string;
}

/**
 * 新会话落在哪个工作目录（空态页上的那一行提示）。
 *
 * `locked` 为真表示**跟随 VS Code 打开的文件夹**，界面上不可改——那是用户自己
 * 在 VS Code 里选定的项目，扩展不提供第二个口径。没有打开文件夹时目录由扩展
 * 记录（`newSessionCwd`），界面可以改。
 */
export interface WorkspaceView {
  /** 支持多目录的 DSH 连接才提供。 */
  management?: import("./workspaceManagement").WorkspaceManagement;
  /** 绝对路径（新会话的 cwd）。 */
  path: string;
  /** 旧界面用的锁定标记；有 `roots` 时，是否显示选择器及候选由根目录清单决定。 */
  locked: boolean;
  /**
   * VS Code 工作区的全部根目录（打开着文件夹时给出）。`path` 是当前的新会话目标，
   * 可以是其中之一，也可以是用户「选择其他文件夹…」选的工作区外目录。空态目录选择器用它列候选。
   * 没打开文件夹时缺省。
   */
  roots?: DirectoryOption[];
  /**
   * 能不能打开系统目录选择器选一个**工作区外**的目录（「选择其他文件夹…」）。
   *
   * 缺省（老宿主）时界面只在 `roots` 缺席且 `locked` 为假时退回 `pickWorkspace`。宿主明确禁用
   * （例如远端窗口里的系统选择器只能给出**本地**路径，而执行世界不在本机）时设为 false，
   * 界面只列工作区根，不给这条入口。
   */
  canPickOther?: boolean;
}

/**
 * 当前会话选定的执行主机与它的目录（官方 `workingDirectoryHost` 投影）。
 *
 * 它是**另一个路径空间**：`cwd` 只能交给执行世界解释，绝不能拿来查扩展宿主的本机
 * 文件系统或冒充会话创建目录。`null` / 缺失表示在本机执行。
 */
export interface WorkingDirectoryHostView {
  /** 执行主机句柄（只展示，不做主机选择或管理）。 */
  readonly id: string;
  /** 执行主机上的绝对目录（保留原拼写）。 */
  readonly cwd: string;
}

/** 一个可选的目录（输入栏目录胶囊 / 历史范围选择器）。 */
export interface DirectoryOption {
  /** 绝对路径（执行世界的拼写，原样展示）。 */
  path: string;
  /** 展示名：目录末段（根目录的文件夹名）。 */
  name: string;
}

/**
 * 历史抽屉的**只读视图范围**。
 *
 * 默认（`current`）跟随当前窗口：绑定会话的创建目录，或新会话页上预选的新目录；无根、未绑定
 * 且未选目录时列出全部可恢复会话。`roots` 看全部 VS Code 根，`directory` 只能选显式根。
 * 当前目录变化或所选根失效后恢复 `current`；手选目录等于当前目录时也回到 `current`。
 * 刷新同一目录与归档切换不重置显式范围。
 *
 * 浏览范围只是一次读取：不注册服务端工作区、不建会话、不改默认口径、不影响别的窗口。
 */
export type HistoryScope =
  | { kind: "current" }
  | { kind: "roots" }
  | { kind: "directory"; path: string };

/**
 * 一个窗口的历史抽屉内容。
 *
 * 宿主按窗口各算一份（`ChatState.history`）：`sessions` / `archivedSessions` 已经按 `scope`
 * 收窄，旧的顶层 `sessions` / `archivedSessions` 帧仍按原口径服务其他消费者（jobs 等），
 * 不受这里的范围影响。
 */
export interface HistoryDirectoryView {
  /** 这一份实际用的范围（无效 / 过期范围会折回 `current`）。 */
  scope: HistoryScope;
  /**
   * 这个窗口此刻的当前目录（`historyCurrentCwd` 的真实结果），界面据此在多根下拉里自动匹配，
   * 不从列表第一行推断。没有目录证据时省略这个键（`history` 整体替换，不会残留上一份）。
   */
  currentCwd?: string;
  /** VS Code 工作区显式包含的根目录；至少两个根时才可切换历史范围。 */
  roots: DirectoryOption[];
  /** 这一份列表是否跨了不止一个目录（界面据此提示「混合目录」）。 */
  mixedDirectories: boolean;
  /** 未归档会话（时间顺序与归档规则沿用旧列表）。 */
  sessions: SessionSummaryView[];
  /** 归档会话。 */
  archivedSessions: SessionSummaryView[];
}

/** 一个可选的 agent 预设（roster 一行的界面形态，`broken` 的已在宿主侧滤掉）。 */
export interface AgentPresetOptionView {
  /** 预设 id，同时也是没有展示名时的标签。 */
  id: string;
  /**
   * 预设发布的展示名。
   *
   * **随产品交付的预设不发布它**：`name` 缺席正是「内置」的判据（官方
   * `isBuiltInPreset`），内置预设（0.4.1-alpha.1 起为 standard / chat / ptc / minimal，
   * 内置 cordis 已移除）的名字与描述由客户端按当前语言给；用户自己写的预设用发布的
   * 名字，作者写下的字不翻译。
   */
  name?: string;
  /** 一句话说明这个预设是干什么的。 */
  description?: string;
  /** 没有指定预设时，服务端组装的默认预设就是它。 */
  isDefault?: boolean;
}

/**
 * 部署提供的 agent 预设目录（空态页上那个下拉框）。
 *
 * 值来自 `agentPresets/list`（roster），跟会话无关，所以走外观态那一半。
 */
export interface AgentPresetsView {
  /** 可选预设（roster 顺序，坏掉的已滤掉）。 */
  options: AgentPresetOptionView[];
  /**
   * 这一链路上是否允许选择预设。
   *
   * 新代服务端已按 `legacyEnabled` 等声明筛选可选项；`dsh/projections.ts` 的
   * `agentPresetsFromList` 再按 `chatEnabled` 偏好隐藏内置聊天模式并折叠目录。
   */
  selectable: boolean;
  /**
   * Host 为不在可选目录里的声明提供的展示元数据：键是会话记录的预设 id，值是该 id
   * 实际解析到的声明（内置 `cordis` 别名指向 `standard` 时 `id` 是 `standard`）。
   * 界面只用它显示历史/隐藏预设的名字与描述，不把其中的条目放进选择菜单。
   */
  unavailable?: Record<string, AgentPresetOptionView>;
  /** 内置聊天模式的有效可见性；没有内置聊天模式声明时缺省。 */
  chatEnabled?: boolean;
  /** Host 的 legacy 开关状态；没有 legacy 声明时缺省。 */
  legacyEnabled?: boolean;
  /** 受 legacy 开关控制的记录 id（含历史选择与内置 `cordis` 别名）。 */
  legacyIds?: string[];
  /**
   * 旧服 roster（没有 0.4.1-alpha.1 的新字段，settings/describe 也没有 `ui-agent-preset`
   * 命名空间）：选择入口沿用旧版 `ui-settings.enabled` 判据，展示用上一版内置文案。
   */
  legacy?: true;
}

/**
 * 实验性 Auto review 权限档的机器值（官方 `AUTO_REVIEW_PRESET`，逐字 `'auto'`）。
 *
 * 它**不是配置表里的一档**：官方 `permissionPresets/catalog` 只在
 * `dsh-experimental-auto-review` 集成在世时把它放进 `options` 的末尾，所以
 * 「这个部署有没有这一档」的判据就是目录里有没有这个值（宿主
 * `dsh/projections.ts` 的 `permissionCatalogHasAuto`，界面按
 * {@link ChatState.permissionAutoReview} 决定列不列出来）。
 */
export const AUTO_REVIEW_PRESET = "auto";

/** 一条被收藏的回答（收藏列表与轮尾按钮共用）。 */
export interface BookmarkView {
  /** 最后非空正文对应的服务端消息 id，不是界面行号。 */
  messageId: string;
  /** 用于查询轮次大纲、补载历史。 */
  turn: number;
  /** 回答正文的一行预览（有界）。 */
  preview: string;
  /** 这条回答的时刻。 */
  ts: number;
}

export interface ChatState {
  mediaFeatures?: import("./mediaFeatures").MediaFeatures;
  connection: ConnectionState;
  /** 连接失败/服务器异常时的说明文本。 */
  connectionDetail?: string;
  /**
   * 已连接，但服务连续多拍心跳都没有任何回应（进程可能卡死）。
   *
   * 只在 `connection === "ready"` 时才可能为真。连接没有断，界面据此显示提示与可用的恢复
   * 动作；一有回应就清除。判定见 `src/dsh/serverLiveness.ts`。
   */
  serverUnresponsive?: boolean;
  /**
   * 内部后台（守护进程）此刻是不是在跑。
   *
   * 与 `connection` 正交：按钮态 + `internalRunning` 表示"内部那套在跑，但本窗口没连，
   * 用户可以点「连接内部 DSH」"；不在了就是「启动内部 DSH」。`internalControlled === true`
   * 时即使这里尚未刷新为真，界面也按存活处理——控制连接本身就是证据。
   */
  internalRunning?: boolean;
  /**
   * 本窗口此刻是否持有内部后台的**控制连接**。
   *
   * 与 `internalRunning` 正交：守护进程可能在跑（别的窗口在用），但本窗口没有接入。
   * 只有控制连接有效时才允许界面显示「重启内部 DSH」——它会中断所有共用该后台的窗口，
   * 没有控制连接的窗口不能仅凭探测结论显示这枚破坏性按钮。控制连接本身也证明内部存活：
   * 它为真时即使探测的 `internalRunning` 尚未刷新，界面仍按内部在跑渲染。
   */
  internalControlled?: boolean;
  /**
   * 内部那一轴存不存在：配了启动命令（`dshChat.command` 非空）才算。
   *
   * **留空 = 没有内部 DSH**（用户 2026-10-19 口径）：不启动、不连接、不选路，界面不给
   * 那两颗按钮（也不给「重启内部 DSH」），状态短语改说「内部 DSH：未配置」——与
   * `desktopConfigured` 留空即整条支路关闭同一副样子。不同的内部 DSH 按各自的命令行辨认，
   * 没配命令的窗口没有属于它的那一套。
   */
  internalConfigured?: boolean;
  /** 外部地址的探测结论（决定连接条右半句与「连接外部 DSH」是否可点）。 */
  externalState?: ExternalState;
  /** 配置里的外部地址（连接中条上写"正在连接外部 DSH（<地址>）…"用）。 */
  externalAddress?: string;
  /**
   * 配了桌面端可执行文件（`dshChat.desktopExecutable`）。
   *
   * 按钮态据此**多给一颗**「启动 / 连接 DSH 桌面端」：没配就没有那条支路，
   * 也不该拿一颗永远失败的按钮去占位置。
   */
  desktopConfigured?: boolean;
  /**
   * DSH 桌面端的进程此刻在跑吗（认人结论）。
   *
   * 只决定上面那颗按钮的**措辞**（未在跑 → 「启动 DSH 桌面端」，在跑 → 「连接 DSH 桌面端」），
   * 不参与选路：那两个按钮与内部那两颗一样是同一套逻辑（有就接上、没有就拉起），
   * 而"进程在"不等于"能连上"。
   */
  desktopRunning?: boolean;
  /**
   * **当前这条连接**就是 DSH 桌面端内置的那套服务。
   *
   * 顶栏那颗「打开」按钮据此二分：连的是它，就在浏览器里打不开——桌面端内置服务只认
   * 自己按进程生成的启动令牌，浏览器拿不到票（见 `docs/design-desktop.md`「浏览器访问」），
   * 所以那颗按钮改成「打开 DSH 桌面端」（拉起应用 / 聚焦已有窗口）。
   *
   * 判据是**这一轮建起客户端的那份服务信息**的归属为 `desktop`，不是"目标选了桌面端"：
   * 目标粘在桌面端、这一轮却还没连上时，按钮该保持原样。
   */
  desktopConnected?: boolean;
  /** 当前粘性目标（连接中条上据此写"内部/外部"）；未选定（`autoConnect` 关掉且没点过）时不下发。 */
  connectTarget?: DshTarget;
  /** 连接阶段（连接中才有）：正在拉起内部 DSH，还是正在连已有的。 */
  connectPhase?: ConnectPhase;
  /** 外部服务器要求授权且尚未拿到有效令牌：界面显示「输入令牌」入口。 */
  needsToken?: boolean;
  serverUrl?: string;
  /** VS Code 的显示语言标识（如 zh-cn、en），界面据此选中英文案。 */
  locale?: string;
  /**
   * 本窗口是**编辑区标签组里的会话**（不是侧栏 / 辅助栏里的）。
   *
   * 窗口级事实：既不是会话状态，也不是部署设置，所以不在 `SessionView` /
   * `AppearanceView` 那两张字段表里，由 `snapshotFor` 直接补上。它在窗口挂上来的
   * 那一刻就定了，之后不会变，于是只在整份快照里下发。
   *
   * 界面据此**不显示**「在编辑器中打开」：这个窗口自己就在标签组里，再开一次只会
   * 得到两个开着同一条会话的标签。
   */
  inEditorTab?: boolean;
  session?: SessionSummaryView;
  /** 当前执行目录（workingDirectory 投影）；缺失时以会话创建目录作初始基准。 */
  workingDirectory?: string;
  /** 远端执行主机与它的目录；缺失或 `null` 表示执行在本机。 */
  workingDirectoryHost?: WorkingDirectoryHostView;
  messages: MessageView[];
  /**
   * 还没被服务端承认的用户消息（乐观回显，见 `PendingMessageView`）。
   *
   * **必填**（不是可选）：它必须出现在每一份整份快照里，否则切会话时上一条会话的
   * 回显会留在屏幕上（`WireState` 是 homomorphic 映射类型，必填字段会强制
   * `snapshotFor` 给出取值——漏了就编译不过）。
   *
   * 按**窗口键**存放（与 `draft` / `attachments` 同一套：未绑定会话用 viewId、
   * 已绑定用会话 id），所以它不在 `SessionView` 的字段表里。
   */
  pendingMessages: PendingMessageView[];
  /** 当前会话是否正在生成。 */
  running: boolean;
  /** 本轮生成的起点（官方 `startTime`：`turn/start` 的事件时刻），只在 `running` 为真时下发。 */
  runStartedAt?: number;
  /**
   * 新会话将使用的工作目录（空态页的提示行）。
   *
   * 与会话无关（是宿主/窗口级的事实），所以它在**外观态**那一份里，不在
   * `SessionView` 里——切会话不该动它。
   */
  workspace?: WorkspaceView;
  /**
   * 本窗口历史抽屉的只读视图范围与两份列表（见 `HistoryDirectoryView`）。
   *
   * **按窗口**下发：首帧快照与每次范围 / 列表变化都用 `patch` 带上这一份；旧宿主没有
   * 这个键时界面退回旧的顶层 `sessions` / `archivedSessions` 帧。
   */
  history?: HistoryDirectoryView;
  /**
   * 部署提供的 agent 预设目录（`agentPresets/list` 的 roster）。
   *
   * 同样是外观态：容器起来时取一次，与当前会话无关。服务端没装 preset 插件
   * （`gateway/invocation-unavailable`）时是空目录——界面据此**什么都不显示**，
   * 而不是显示一个空的下拉框。
   */
  agentPresets?: AgentPresetsView;
  /** 日志记录优先；未记录时只显示活 Agent 实际使用的预设，不猜部署默认。 */
  agentPreset?: string;
  /** 会话级选择位置，独立于目录可见性。旧服务端缺省只在空态提供选择。 */
  agentPresetChoice?: "blank" | "history" | "locked";
  /** 编辑类节点的 diff 排版（对应 dshChat.diffLayout）。 */
  diffLayout?: DiffLayout;
  /**
   * 文件芯片的改动种类表（键 = 芯片上的原样路径，值 = 宿主按执行世界判定的种类）。
   *
   * 宿主在会话加载与每轮写类调用后**整表**重算下发（patch 顶层合并，整表替换）；
   * 界面只查表渲染删除线，不做任何自己的判定。查不到的路径（还没分类完、或
   * Host 没能明确报 not-found）就没有记号——没有记号不是「没改动」，只是「不确定」。
   */
  fileKinds?: Record<string, FileChangeKind>;
  /**
   * 界面字号（整数 px，对应 `dshChat.fontSize`）：不下发时（配置为 0）
   * 跟随 VS Code 注入的字号。界面只把它当 CSS 变量用，不做逻辑判断。
   */
  fontSizePx?: number;
  /** Ctrl + 滚轮能不能缩放界面（跟随 VS Code 的 `editor.mouseWheelZoom`）。 */
  wheelZoom?: boolean;
  /**
   * 一份问卷一次展开几道题（对应 `dshChat.questionBatch`，取值 ≥0）。
   *
   * 题目数**多于**它时界面改为依次问答；`0` 表示始终一次展开全部。
   * 宿主只下发用户填的数，界面不再自己读配置（webview 读不到 VS Code 配置）。
   */
  questionBatch?: number;
  /**
   * 工作步骤展示档位（官方 `ui-chat.transcriptView`，宿主经 `settings/describe` 读取）。
   *
   * 取值为 `compact` / `standard` / `detailed` / `verbose`；旧值归一化、无效值回退
   * 默认档与四档各自的展示能力统一在 `shared/transcriptView.ts`，宿主归一化后下发，
   * 界面只消费策略。
   */
  transcriptView?: TranscriptViewMode;
  /**
   * 工作步骤收起时机（官方 `ui-chat.collapseTiming`）：`completion` 完成时收起，
   * `next-input` 让最新交互段保持运行中的呈现直到下次输入。
   */
  collapseTiming?: CollapseTiming;
  /**
   * 工作步骤收起后显示的助手回复（官方 `ui-chat.foldedReplies`）：`all` 全部回复，
   * `final` 仅最终回答。
   */
  foldedReplies?: FoldedReplies;
  /**
   * 排队中（尚未发送）的消息列表。
   *
   * 来源是 `inbox` 投影（键 `'inbox'`）；折算见 `dsh/queueView.ts`。
   */
  queueItems: QueuedMessageView[];
  /**
   * 当前连接是否确认可以续发已有队列（`session/resumeQueue`）。
   *
   * 只有新代 workspace baseline（`environments` / 每条工作区的 `defaultEnvironmentId`）
   * 给出肯定代际证据、且本连接没有拿到过缺路由证据时才为真。旧代与尚未确认时一律为
   * 假：队列栏的续发入口只在这个值为真时出现，不在旧服务端上误显示。
   */
  resumeQueueAvailable?: boolean;
  /** 本会话正在执行「停止后自动续发」或手动续发（界面据此禁用重复点击）。 */
  queueResuming?: boolean;
  attachments: Attachment[];
  draft: string;
  models: ProviderGroupView[];
  model?: ModelSelectionView;
  /** 权限模式标识（read-only / workspace-write / full-access）。 */
  permission?: string;
  planMode?: boolean;
  todos: TodoView[];
  goal?: GoalView;
  /**
   * 当前会话的子代理目录；线格式、宿主缓存与界面同名，避免切会话漏更新。
   * 字段集见 dsh/sessionView.ts；投影与旧 RPC 的差异见 SubagentView。
   * 约束见 docs/design-projections.md。
   */
  subagentEntries: SubagentView[];
  /**
   * 当前窗口正在查看**子代理会话**时的上下文（恢复地址、父目录种子、只读判定的来源）。
   *
   * 绑定的是普通会话时**没有这个键**（快照里折成 `null` 清掉）；键存在即代表
   * 「视图整个在子代理上」。形状见 `SubagentContextView`。
   */
  subagent?: SubagentContextView;
  /**
   * 当前窗口所在会话的**子代理树**（顶层会话 + 多层子代理）：标题点击后的切换清单
   * 直接画它。普通会话没有子代理、且自己也不是子代理时没有这个键。
   */
  subagentTree?: SubagentTreeView;
  /** 后台任务（bash / pwsh / 子代理等），来自 session/control 的 jobs 帧。 */
  jobs: JobItemView[];
  /**
   * 自动化任务的可见目录（DSH `schedule`，来自零形参的 `schedule/catalog`）。
   *
   * 宿主原样保留服务端的全局目录，只在过线时隐藏显式 VS Code 根范围外的落点。
   * 「全部任务」与入口指示灯都使用这份可见目录；「本会话」再按 `involvedSessionIds`
   * 与投递落点派生（`scheduleForSession`），不另请求目录。
   *
   * 与 `jobs` 同一个面板、同一条会话字段管线：切会话时跟着整体换掉（快照里恒有这一
   * 个键），宿主只在面板真的打开过之后才去读它（见 `schedulesStatus`）。
   */
  schedules: ScheduleItemView[];
  /**
   * 自动化任务的读取状态：`loading` = 正在读、`ready` = 读到了（可能是空表）、
   * `unsupported` = 服务端没有这组端点、`error` = **这次没拿到**（连接 / 传输 /
   * 服务端错误）。**`undefined` = 还没问过**。
   *
   * 四态分开是必须的：`unsupported`、`error` 与「读到了空表」在界面上是完全不同的
   * 三件事，把它们都折成「没有自动化任务」就是替一个没问过的问题下结论。
   */
  schedulesStatus?: "loading" | "ready" | "unsupported" | "error";
  /**
   * 服务端的代际能力：`modern` = 有创建 / 立即执行 / 暂停恢复 / 目标编辑
   * （`schedule/create`、`schedule/run`、`schedule/edit` 的完整 patch）；
   * `legacy` = 只有旧代查看 / 改时间 / 删除；`unknown` = 目录为空且只读探针没给出
   * 确定答案（**不能**当成旧代：地址不存在与这次没拿到是两回事）。
   *
   * 判据见 `dsh/scheduleView.ts` 的 `scheduleCapabilityOf`：非空目录按目录形状判，
   * 空目录才用零形参的 `schedule/deliveryLimits` 探一次（只读、无副作用）。
   */
  schedulesCapability?: "modern" | "legacy" | "unknown";
  /** 每次新建会话的最小投递间隔（秒，`deliveryLimits` 的权威值）；未知时没有。 */
  newSessionIntervalSeconds?: number;
  /**
   * 当前根范围内服务端**注册的 Workspace 列表**，与工作区管理的名称、主目录和顺序一致。
   *
   * 自动化任务把「发往新会话」的创建目录候选换成这份注册表：会话列表只带已经出现过
   * 会话的 `cwd`，已登记但还没有会话的 Workspace 选不到（见
   * [自动化任务设计](<../../docs/design-schedules.md>)）。
   *
   * 两种空值必须分开：
   * - `undefined`（过线后是 `null`）= **还没有权威注册表**（旧服务端没有注册表流、
   *   或连接刚被清理）：界面退回会话 `cwd`，不能把它当成「一个工作区都没有」；
   * - `[]` = 注册表流已经到达，但范围内没有注册项，不是「还没问」。
   *
   * 它与当前会话无关：注册表、环境或显式根变化后单独发 patch，切会话不清掉这份候选。
   */
  scheduleProjects?: ScheduleProjectView[];
  /** 有显式根时，自动化可投递的会话 ID；与窗口列表取交集。无根时不限制，空数组表示没有可用目标。 */
  scheduleSessionIds?: string[];
  /**
   * 当前连接是否确认支持自动化任务目标的 `workspaceId`（0.4.0-alpha.1 起）。
   *
   * 只有 `workspace/follow` 的完整 baseline / replace 给出新版环境字段时才为真；
   * 连接清理、断线或新流还没收到 baseline 时一律为假，界面继续用旧 `cwd` 目标，
   * 避免旧服务端静默丢掉 `workspaceId`。它不是部署级持久事实，不写进会话片段。
   */
  scheduleWorkspaceTargets?: boolean;
  /**
   * 当前连接的删除能力（DSH 0.4.1-alpha.2 起）：`server` 走官方 `workspace/deleteSession`；
   * `local` 是已确认旧版且连接在本窗口的内部 / 桌面端后台时保留的本机安全旧路径；
   * `none` 为 Host 明确不支持（外部旧版连接也归此，不能误删本机）；缺席 = 尚未确认。
   * 只由 `workspace/follow` 完整基线建立，换连接 / 断线 / 重开流时回到缺席。
   */
  sessionDelete?: "server" | "local" | "none";
  /** 历史是否还有更早的内容可加载。 */
  hasMoreHistory?: boolean;
  /**
   * 宿主正在取更早的一页历史（历史分页请求在飞）。
   *
   * 由**宿主**发而不是界面自己记：界面只知道「消息数变了没有」，遇到「这一页回来了
   * 但没带来新内容」就分不清是还在飞还是已经取完（只能干等超时）。有了这个标记，
   * 「加载更早」按钮能在整条连取链期间稳定显示「正在加载更早消息…」的不可点状态，
   * 一落定就恢复；连取下一页的时机也由它决定。
   */
  historyLoading?: boolean;
  /**
   * 通知队列的**镜像**（宿主权威，见 `docs/design-notifications.md`）。
   *
   * 每个视图收到的只是**它可见的那一份**：当前会话的通知 + 共享通知（没有绑定会话
   * 时只有共享通知）。未确认与已确认混在一起、按最近发生排序：顶部取第一条未确认，
   * 抽屉按同一份列表渲染（宿主是唯一生产者，界面不做任何本地增删）。
   */
  notifications?: NotificationView[];
  /**
   * 待插入输入框光标处的文本（宿主 → 界面的单向指令）。
   *
   * `id` 递增让界面能识别「这是新的一次插入」；界面按 id 去重后自行把文本
   * 插进光标位置并移动光标——宿主不知道也无需知道光标在哪。
   */
  insertRequest?: { id: number; text: string };
  /**
   * 当前生效的上下文窗口（来自 `request/context` 事件，与当前 model/selection 对齐）。
   * 占用条只显示百分比，明细放 hover。
   */
  contextWindow?: ContextWindowView;
  /**
   * 当前会话的上下文占用（来自 dsh web 客户端 `context-occupancy` 投影的等价输出）。
   * 百分比只在 hover 时变化，避免主界面每次发送更新时闪烁。
   */
  contextOccupancy?: ContextOccupancyView;
  /**
   * 最近一次已知的输出速度（tok/s）。
   *
   * 速度是按 step 算的，而新一轮一开始「最后一条消息」还没有 usage——界面若只读
   * 最后一条消息，速度就会闪没。宿主保留上一次的已知值，有新值再覆盖，
   * 即「拿不到最新数据就以旧数据显示」。
   */
  lastSpeed?: number;
  /**
   * 上下文构成（`contextBreakdown` 投影）：系统提示词 / 工具定义 / 对话消息的
   * 启发式估算 token 数——是构成占比，不是计费值，也不与占用分子相加。
   */
  contextBreakdown?: { systemTokens: number; toolsTokens: number; messageTokens: number };
  /**
   * 全日志累计的 provider 用量（`tokenUsage` 投影），四桶**互不重叠**。
   *
   * 注意 reasoning token **已经算在 outputTokens 里**，不再单列——重复计入是
   * 最容易被误读成「用量异常」的地方。这个值与占用条**不是一回事**：占用条是
   * prompt 侧（不含 output），这里是全会话累计。
   */
  tokenUsage?: {
    uncachedInputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  /**
   * 轮次大纲（`turnOutline` 投影）：**每一轮**的序号、`turn/start` 的 seq 与
   * 两段有界预览。
   *
   * 形状按契约逐字核过（`@deepseek-ai/dsh-session-turn-outline/lib/types/types.d.ts`
   * 的 `TurnOutlineEntry`）：`{turn, seq, prompt, response}`。此前这里读的是
   * `{summary, startedAt}`——投影里根本没有这两个字段，于是恒为空串/0，而
   * `prompt`/`response` 从未被读过（第三次「按猜测的形状写」，前两次是 goal 与
   * subagentCatalog）。侧边轮次横条就是它的消费者。
   *
   * 注意：投影**独立于分页窗口**——没加载进来的轮次也在里面，这正是横条能列出
   * 全部轮次、并按 `seq` 往前加载到某一轮的依据。
   */
  turnOutline?: { turn: number; seq: number; prompt: string; response: string }[];
  /** 本会话收藏的回答，按对话先后排（存储口径见 `dsh/bookmarkStore.ts`）。 */
  bookmarks?: BookmarkView[];
  /**
   * 「繁忙时的发送行为」（`ui-conversation.busyEnter`，全局部署设置）。
   *
   * 界面只用它显示运行中发送按钮的文案（排队发送 / 插话发送）与插话可用性提示；
   * 按住 Cmd/Ctrl 时按钮显示的是加速手势对应的那一条文案（点按钮也发加速手势）；
   * **真正发出去的 `session/prompt.mode` 由宿主解析**（官方 `resolveSubmitMode`：
   * 运行中主手势用这个值、Cmd/Ctrl+Enter 用相反值，空闲恒 queue）——界面不知道
   * 「按下回车那一刻 agent 还在不在跑」，自己算会算错。
   */
  busyEnter?: "queue" | "steer";
  /**
   * 部署是否提供实验性的 **Auto review** 权限档（`permissionPresets/catalog` 的
   * `options` 里有没有 {@link AUTO_REVIEW_PRESET}）。
   *
   * 与 `agentPresets` 同一类事实：**进程级**、与会话无关（Auto 集成装上或卸下都会
   * 发 `permission-presets/catalog-changed`，宿主据此重取），所以它在外观态那一份里，
   * 切会话不该动它。界面按它决定权限列表里列不列出那一档；`true` 才是「有」——
   * 拿不到证据（老服务端没有这个 remote、请求失败）时不下发，界面就不列（按肯定证据写）。
   */
  permissionAutoReview?: boolean;
  /**
   * 图片准入上限（`imageLimits` 投影）。
   *
   * **全部已消费**（2026-10-13 起）：
   * - `maxImageBytes` → `classifyPath` / `classifyDroppedBytes` 的**内联**上限：超过它的图
   *   不再读成字节做内容块，改为按普通文件上传并提示（同步读一张巨图会冻住扩展宿主）；
   * - `maxImagePixels` / `maxImageDimension` → 接入时按图片**头部**读出的宽高预检
   *   （`dsh/imageSize.ts`），超限**当场拒收**；
   * - `maxImagesPerMessage` / `maxMessageImageBytes` → 连同草稿里已有的附件一起算的
   *   整批准入，同样当场拒收。
   *
   * 这后四项过去没有消费点，用户只会在提交后被服务端整批拒（报错还是英文原文，
   * 例如 "Image exceeds the configured decoded-pixel limit."），见
   * [附件设计](<../../docs/design-attachments.md>)。
   */
  imageLimits?: {
    maxImagesPerMessage?: number;
    maxImageBytes?: number;
    maxMessageImageBytes?: number;
    maxImagePixels?: number;
    maxImageDimension?: number;
  };
  /**
   * 全日志会话统计（`sessionStats` 投影）：轮次/步骤计数与 LLM / 工具 / 首 token /
   * 解码墙钟时间合计。分页与压缩不改变这些数字。
   */
  sessionStats?: {
    turns: number;
    steps: number;
    llmMs: number;
    toolMs: number;
    /** 已记录首 token 的步上的首 token 时延合计。 */
    ttftMs: number;
    /** 记录过首 token 的步数（ttftMs 的分母）。 */
    ttftSteps: number;
    /** 同时报告了输出 token 的步上的解码墙钟合计。 */
    decodeMs: number;
    /** 同一批步的 provider 输出 token 合计。 */
    decodeTokens: number;
  };
}

/**
 * 界面当前动作应使用的**执行目录**：选定远端执行主机时只用该主机的 `cwd`，缺失也不
 * 回退到本机目录；否则用本地 `workingDirectory`，再回退会话创建目录。
 */
export function executionDirectory(
  state: Pick<ChatState, "workingDirectory" | "workingDirectoryHost" | "session">,
): string | undefined {
  if (state.workingDirectoryHost) return state.workingDirectoryHost.cwd || undefined;
  return state.workingDirectory ?? state.session?.cwd;
}

/**
 * 编辑区标签的标题（用户 2026-09-21 口径）。
 *
 * - 会话**已经有标题** → 直接显示标题，不再顶一个 `DSH` 前缀（多开几条时标签本身就
 *   是会话名，前缀只会吃掉宽度）；
 * - 会话**还没有标题**（新会话、只有空白名的会话）→ 显示 `DSH`。
 *
 * 标签上**不带任何运行状态**（用户 2026-09-21 二次口径：标题后缀与图标标识都撤掉，
 * 保持纯静态）。「在不在生成」由会话界面自身表达（输入区的运行行），标签不参与。
 */
export function panelTabTitle(title?: string): string {
  return title?.trim() ? title.trim() : "DSH";
}

/**
 * 界面存进 VS Code webview state 的**窗口身份**。
 *
 * 编辑区面板的恢复要「这个标签上次开着哪条会话」，而宿主在
 * `deserializeWebviewPanel(panel, state)` 里拿到的 `state` **只能由 webview 自己
 * 用 `acquireVsCodeApi().setState()` 写**（宿主侧没有 setState）。所以形状由界面写、
 * 宿主读，写在共享层各取一半（`webview/bridge.ts` 的 `persistIdentity` 写，
 * `chatView.ts` 的 `parsePanelIdentity` 读）——两处对不上的症状是**恢复静默退回按
 * 顺序对位**（标签与会话交叉），所以形状在这里定死、由断言钉住。
 */
export interface PersistedIdentity {
  sessionId: string | null;
  /**
   * 会话是**子代理**时的地址（`parentSessionId` + `mode`）。
   *
   * 子代理会话只能用子代理地址打开（普通 `session/follow` 会被鉴权拒绝），而它
   * 不进会话列表——恢复路径必须靠这里带回来的地址才能重新进入（普通会话没有
   * 这个字段，恢复走老路）。
   */
  subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" };
}

/** 存进 webview state 的整体形状（带一个包装层，将来加字段不必改读法）。 */
export interface PersistedState {
  identity: PersistedIdentity;
}

/**
 * 从 webview state 里读出窗口身份（会话 id + 它是不是子代理会话）。
 *
 * 认不出的一律当「没存过」返回 undefined（旧版本写的面板、用户手改过的状态、
 * 别的扩展用同一个 viewType 留下的垃圾）：那时由 `WindowRestore` 退回按下标认领，
 * 而不是让宿主拿着一个来路不明的字符串去猜。子代理地址只在**完整成立**时给出
 * （id 非空 + 模式认识），半截的按普通会话处理。
 */
export function parsePanelIdentity(
  state: unknown,
): { sessionId: string; subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" } } | undefined {
  if (!state || typeof state !== "object") return undefined;
  const identity = (state as { identity?: unknown }).identity;
  if (!identity || typeof identity !== "object") return undefined;
  const sessionId = (identity as { sessionId?: unknown }).sessionId;
  if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;
  const raw = (identity as { subagent?: unknown }).subagent;
  if (raw && typeof raw === "object") {
    const address = raw as { parentSessionId?: unknown; mode?: unknown };
    if (
      typeof address.parentSessionId === "string" &&
      address.parentSessionId.length > 0 &&
      (address.mode === "one-shot" || address.mode === "continuable")
    ) {
      return { sessionId, subagent: { parentSessionId: address.parentSessionId, mode: address.mode } };
    }
  }
  return { sessionId };
}
