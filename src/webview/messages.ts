import type { CuaActionKind, CuaScrollDirection, TimelineTaskStatus } from "../shared/extraTools";
import type { SubCallActivity } from "../shared/ptcActivity";
import type { ProcessActivity } from "./turnProcess";

/**
 * **宿主 → 界面文案的唯一一份消息表**（`@key` 标记的登记处）。
 *
 * 从前后加一条用户可见文案要改 7 处（`Texts` 接口、zh 字典、en 字典、`resolveText`
 * 的 `switch`、`scripts/i18n.test.ts` 的标记清单、`hostText.ts` 的 `switch`、
 * `l10n/bundle.l10n.zh-cn.json`）。现在**登记只有这一张表**：
 * - 两份界面词典由表派生（`texts.ts`）；
 * - `resolveText()` 退化成「查表 + 按冒号拆参数」，不再有那台会静默坏掉的长 `switch`
 *   （重复 `case` = 后者不可达，工具链不报）；
 * - 标记清单由表的键派生（`i18n.test.ts`），双向断言照旧；
 * - 会外溢到 VS Code 原生通知的条目加 `vscode: true`（可选 `l10n:` 给位置占位符），
 *   `hostText.ts` 与 l10n bundle 按这套清单对齐，配套断言在 `i18n.test.ts` 第 6 节。
 *
 * 加一条的纪律：**带参数的登记成函数、不带参数的登记成字符串**（于是「裸字符串被
 * 当函数调用」由 `tsc` 拦住）；`zh` / `en` 缺一不可。
 *
 * 一条标记在表里的取值 = 中英各一份文案 + 若干**结构声明**（`vscode` / `argParts` /
 * `swapArgs` / `l10n`）——后者描述这条标记怎么被解析、怎么外溢到 VS Code，不是文案。
 */
export type LocalizedMessage = {
  zh: string | ((...args: never[]) => string);
  en: string | ((...args: never[]) => string);
  vscode?: boolean;
  /**
   * 标记里 `@key:` 之后那一段**怎么分给函数的形参**（只对带参数的登记有意义）。
   *
   * 缺省是整段给第一个形参（`@key:arg` 的常规形态，参数里的冒号不截断）。写 `N` 表示
   * 「切成 N 段」：切前 N−1 个冒号，**剩下的整段**给最后一个形参——所以含冒号的原文只能
   * 出现在最后一段。两条历史口径是 `2`（`llmRetry` 的「第几次:共几次」、
   * `uploadIncomplete` 的「个数:文件名预览」）；图片那几条用 `3`/`4`
   * （`<文件名>:<数字…>`，以及 `imageFilesUploaded` 的
   * `<张数>:<模型名>`——文件名是 basename 不含冒号，模型名含冒号所以它
   * 必须落在最后一段）。
   */
  argParts?: number;
  /**
   * 切出来的两段是否要**对调**再喂给函数形参。
   *
   * 只有 `uploadIncomplete` 需要：标记里的顺序是「个数:文件名预览」，
   * 而词典函数的形参顺序是 `(names, count)`（从前那个 `switch` 里就是这么对调的）。
   */
  swapArgs?: boolean;
  /**
   * 外溢到 **VS Code 原生通知**时的英文源串（`vscode.l10n.t` 的 key）。
   *
   * 只在两种写法不同时才需要：
   * - 界面用 `fill()` 的**具名**占位符（`启动 dsh 进程失败：{detail}`），
   *   而 `vscode.l10n` 的参数是**位置**占位符（`Could not start the dsh process: {0}`）；
   * - 不写这一项时默认取 `en`（要求 `en` 是纯字符串）。
   */
  l10n?: string;
};

/**
 * 消息表按**契约视角**取用：读 `vscode` / `argParts` 这类可选元数据时用它。
 *
 * 表本身是 `satisfies Record<string, LocalizedMessage>`（保住每条的字面量类型，
 * 于是 `MESSAGES.queued.en` 之类的取值仍是具体字符串），而 `satisfies` 只会校验
 * 形状、不会给每条补上可选字段——所以读元数据要换这个视角。函数里带一道运行时
 * 核对：中英两份都得在，缺了直接抛。
 */
export function asMessageTable(table: unknown): MessageTable {
  for (const [key, value] of Object.entries(table as Record<string, LocalizedMessage>)) {
    if (typeof value !== "object" || value === null || !("zh" in value) || !("en" in value)) {
      throw new Error(`消息表条目 ${key} 缺少 zh / en`);
    }
  }
  return table as MessageTable;
}

/** 字节 → 兆字节（提示里报量级就够，四舍五入到整数）。 */
function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/**
 * 位数量级的缩写：像素上限报成「6400万」/「64M」，而不是 `64000000`。
 *
 * 用户对「这张图有多少像素」没有直觉，位数量级的原始数字只会白占一行（2026-10-13 口径：
 * 像素那条**只报上限**、不报实测值，且这个上限按语言缩写）。用 `Intl` 的 compact 记法，
 * 界面不留自造的万 / 亿换算表——单位后缀由 `Intl` 按语言给出。
 */
function compactCount(locale: "zh" | "en", value: number): string {
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

/** 界面计数的兜底：解析不了的值按 0 处理，避免拼出 undefined / NaN。 */
function messageCount(value: number): number {
  const count = Number(value);
  return Number.isFinite(count) ? count : 0;
}

/**
 * 消息表的**形状契约**：键是标记名，值是 `LocalizedMessage`。
 */
export type MessageTable = Record<Marker, LocalizedMessage>;

/**
 * **唯一一份消息表**：以标记为键，每条自带中英两份。
 *
 * 加一条用户可见的 `@key` 文案，只在这里加一条：
 * - `zh` / `en` 必填（不写 TS 直接报错）；
 * - 带参数的登记成函数、不带参数的登记成字符串——于是「裸字符串被当函数调用」
 *   由 `tsc` 拦住（从前那 4 处机械复制拦不住）；
 * - 可能外溢到 VS Code 原生通知的加 `vscode: true`（见 `LocalizedMessage`）。
 *
 * 两份字典（`Texts`）与 `resolveText()` 都由这张表派生，见 `texts.ts`。
 */
/**
 * CUA 动作标签（官方 `cuaActions` 词典的 `action.*`，逐字同译）。
 * 标签在运行中、成功、失败、中断四态保持同一个动词。
 */
const CUA_ACTION_LABELS: Readonly<Record<"zh" | "en", Readonly<Record<CuaActionKind, string>>>> = {
  zh: {
    getCapabilities: "检查电脑访问状态",
    listApps: "列出应用",
    findApps: "搜索应用",
    getApp: "选择应用",
    launchApp: "启动应用",
    activate: "激活应用",
    show: "显示窗口",
    listWindows: "列出窗口",
    getState: "读取窗口内容",
    listActions: "列出元素操作",
    getActionSchema: "查看操作参数",
    performAction: "执行操作",
    mouseMove: "移动指针",
    click: "点击",
    doubleClick: "双击",
    rightClick: "右键点击",
    mouseDown: "按下鼠标按键",
    mouseUp: "松开鼠标按键",
    setValue: "设置值",
    selectText: "选中文本",
    typeText: "输入文本",
    paste: "粘贴文本",
    pressKey: "按键",
    keyDown: "按住按键",
    keyUp: "松开按键",
    scroll: "滚动",
    drag: "拖动",
    screenshot: "截图",
    middleClick: "中键点击",
    rightDoubleClick: "右键双击",
    middleDoubleClick: "中键双击",
    rightDrag: "右键拖动",
    middleDrag: "中键拖动",
    rightMouseDown: "按下鼠标右键",
    rightMouseUp: "松开鼠标右键",
    middleMouseDown: "按下鼠标中键",
    middleMouseUp: "松开鼠标中键",
    clickAndHold: "点击并按住",
    doubleClickAndHold: "双击并按住",
    rightClickAndHold: "右键点击并按住",
    middleClickAndHold: "中键点击并按住",
    rightDoubleClickAndHold: "右键双击并按住",
    middleDoubleClickAndHold: "中键双击并按住",
    findAllApps: "列出所有应用",
    getAppState: "读取应用内容",
    getStateChanges: "读取窗口变化",
    getAppStateChanges: "读取应用变化",
    placeCursorBefore: "将光标移到文本前",
    placeCursorAfter: "将光标移到文本后",
  },
  en: {
    getCapabilities: "Check computer access",
    listApps: "List apps",
    findApps: "Search apps",
    getApp: "Select app",
    launchApp: "Launch app",
    activate: "Activate app",
    show: "Show window",
    listWindows: "List windows",
    getState: "Read window content",
    listActions: "List element actions",
    getActionSchema: "Check action parameters",
    performAction: "Perform action",
    mouseMove: "Move pointer",
    click: "Click",
    doubleClick: "Double-click",
    rightClick: "Right-click",
    mouseDown: "Press mouse button",
    mouseUp: "Release mouse button",
    setValue: "Set value",
    selectText: "Select text",
    typeText: "Type text",
    paste: "Paste text",
    pressKey: "Press key",
    keyDown: "Hold key down",
    keyUp: "Release key",
    scroll: "Scroll",
    drag: "Drag",
    screenshot: "Take screenshot",
    middleClick: "Middle-click",
    rightDoubleClick: "Right double-click",
    middleDoubleClick: "Middle double-click",
    rightDrag: "Drag with right button",
    middleDrag: "Drag with middle button",
    rightMouseDown: "Press right mouse button",
    rightMouseUp: "Release right mouse button",
    middleMouseDown: "Press middle mouse button",
    middleMouseUp: "Release middle mouse button",
    clickAndHold: "Click and hold",
    doubleClickAndHold: "Double-click and hold",
    rightClickAndHold: "Right-click and hold",
    middleClickAndHold: "Middle-click and hold",
    rightDoubleClickAndHold: "Right double-click and hold",
    middleDoubleClickAndHold: "Middle double-click and hold",
    findAllApps: "List all apps",
    getAppState: "Read app content",
    getStateChanges: "Read window changes",
    getAppStateChanges: "Read app changes",
    placeCursorBefore: "Place cursor before",
    placeCursorAfter: "Place cursor after",
  },
};

/** 滚动方向词（官方 `scroll.*` 的英文单复数与中文同形）。 */
const CUA_SCROLL_WORDS: Readonly<Record<"zh" | "en", Readonly<Record<CuaScrollDirection, string>>>> = {
  zh: { up: "向上", down: "向下", left: "向左", right: "向右" },
  en: { up: "Up", down: "Down", left: "Left", right: "Right" },
};

/** Timeline 任务状态标签（官方 `pending` / `active` / `paused` / `blocked` / `done` / `retired`）。 */
const TIMELINE_STATUS_LABELS: Readonly<Record<"zh" | "en", Readonly<Record<TimelineTaskStatus, string>>>> = {
  zh: {
    pending: "待开始",
    active: "进行中",
    paused: "已暂停",
    blocked: "已阻塞",
    done: "已完成",
    retired: "已移出计划",
  },
  en: {
    pending: "Pending",
    active: "Active",
    paused: "Paused",
    blocked: "Blocked",
    done: "Done",
    retired: "Removed from plan",
  },
};

/** 活动名仍由 MESSAGES 登记，已存在的工具动词和命令标签直接复用。 */
const PTC_ACTIVITY_KEYS = {
  read: "toolRead",
  search: "toolSearch",
  edit: "toolEdit",
  commands: "commands",
  web: "ptcActivityWeb",
  agents: "ptcActivityAgents",
  plan: "ptcActivityPlan",
  questions: "ptcActivityQuestions",
  tasks: "ptcActivityTasks",
  sessions: "ptcActivitySessions",
  computer: "ptcActivityComputer",
  browser: "ptcActivityBrowser",
  messages: "ptcActivityMessages",
  skills: "ptcActivitySkills",
  deliverables: "ptcActivityDeliverables",
  plugins: "ptcActivityPlugins",
} as const satisfies Record<SubCallActivity, string>;

export const MESSAGES = {
  // 官方 dsh-client-ui-commands 0.2.1-alpha.2 的 description 词条，保持原文。
  commandGoalDescription: { zh: "设置或查看长期任务目标", en: "Set or view the goal for a long-running task" },
  commandPlanDescription: { zh: "进入或退出计划模式", en: "Enter or leave plan mode" },
  commandFeedbackDescription: { zh: "发送关于当前会话的反馈", en: "Record feedback about this session" },
  commandCompactDescription: { zh: "压缩以上对话内容", en: "Compact older conversation history" },
  commandPermissionDescription: { zh: "切换权限预设（沙箱模式与审批策略）", en: "Switch the permission preset (sandbox mode + approval policy)" },
  commandExportDescription: { zh: "将当前会话内容导出为 ZIP", en: "Download this Session log as a ZIP archive" },
  commandOpenMenu: { zh: "打开并筛选斜杠命令", en: "Open and filter slash commands" },
  viewHostUnresponsive: {
    zh: "此聊天标签页暂时无法与 VS Code 扩展通信。重载前请先复制未发送的草稿。",
    en: "This chat view is not responding to the VS Code extension. Copy any unsent draft before reloading.",
  },
  viewReloadWindow: { zh: "重载窗口以恢复聊天", en: "Reload window to restore chat" },
  newChat: { zh: "新建对话", en: "New chat" },
  history: { zh: "历史对话", en: "Chat history" },
  openInEditor: { zh: "在编辑器中打开", en: "Open in editor" },
  openInBrowser: { zh: "在浏览器中打开 DSH Web", en: "Open DSH Web in browser" },
  /**
   * 「更多操作」菜单中打开入口的另一种形态：当前连的**就是桌面端内置服务**时，它打开的是
   * 桌面端应用窗口（那套服务对浏览器是关着的，见 `docs/design-desktop.md`「浏览器访问」）。
   */
  openDesktop: { zh: "打开 DSH 桌面端", en: "Open the DSH desktop app" },
  openInBrowserOffline: {
    zh: "还没有连上 DSH 服务器，暂时无法在浏览器中打开。",
    en: "Not connected to a DSH server yet, so it cannot be opened in the browser.",
  },
  openInBrowserFailed: {
    zh: "系统没有打开浏览器，可以手动访问 dsh web 打印的地址。",
    en: "The browser was not opened; you can visit the URL printed by dsh web manually.",
  },
  openExternalFailed: {
    zh: "系统没有打开这条链接。",
    en: "The system did not open this link.",
  },

  // 空态提示同时是**能力公告**：粘贴这条路没有任何按钮可点，不在这里说一句，
  // 用户不会知道它存在（`usePagePaste` 是窗口级监听）
  emptyHint: {
    zh: "用 @ 添加文件或选区作为上下文；也可以直接粘贴图片、文件或目录；Shift+Enter 换行。",
    en: "Use @ to attach files or a selection, or paste an image, file or folder directly. Shift+Enter for a new line.",
  },

  // 空态页的两行元信息（新会话落在哪个目录、用哪套 agent 组装）
  workspaceChange: { zh: "更改工作目录", en: "Change working directory" },
  workspaceChoose: { zh: "选择工作目录", en: "Choose a working directory" },
  workspaceChooseIdentity: {
    zh: "多个工作区使用此目录，请在目录菜单中选择工作区。",
    en: "Multiple workspaces use this folder. Choose a workspace from the folder menu.",
  },
  /**
   * 没有打开文件夹、也还没选目录时的占位。
   *
   * 绝不拿宿主的 cwd（= VS Code 的安装路径）冒充工作目录（用户 2026-09-22 口径）：
   * 没选就是没选，会话会一直在「未分组」里，直到用户挑一个目录（发第一条消息时也会
   * 问一次，见 `controller.ensureSession`）。
   */
  workspaceNone: { zh: "未选择工作区", en: "No workspace selected" },
  workspaceLocked: {
    zh: "工作目录跟随 VS Code 打开的文件夹",
    en: "Working directory follows the folder open in VS Code",
  },
  // 空态页工作目录菜单：打开着文件夹时列工作区根目录，末行可选工作区外目录
  dirSwitchRoot: { zh: "新会话的工作目录", en: "Working directory for new sessions" },
  dirOtherFolder: { zh: "选择其他文件夹…", en: "Choose another folder…" },
  workspacePickDisabled: {
    zh: "当前环境不能选择其他工作目录",
    en: "Choosing another working directory is not available in this environment",
  },
  /** 会话标题悬停里的目录与执行主机行。 */
  sessionDir: {
    zh: (path: string) => `执行目录：${path}`,
    en: (path: string) => `Execution directory: ${path}`,
  },
  sessionHost: {
    zh: (id: string) => `执行主机：${id}`,
    en: (id: string) => `Execution host: ${id}`,
  },
  sessionCreationDir: {
    zh: (path: string) => `创建目录：${path}`,
    en: (path: string) => `Creation directory: ${path}`,
  },
  agentPresetLabel: { zh: "Agent 预设", en: "Agent preset" },
  agentPresetSeat: {
    zh: "即将开始的这个会话所用的 Agent 预设",
    en: "Agent preset for the session you are about to start",
  },
  agentPresetHistory: {
    zh: "可更改此会话的 Agent 预设。下一轮开始后，预设将锁定。",
    en: "Change the agent preset for this session. It locks when the next turn starts.",
  },
  /** 工具栏上只读预设标签的 title。 */
  agentPresetRunning: {
    zh: (name: string) => `本次会话使用的 Agent 预设：${name}`,
    en: (name: string) => `Agent preset used by this session: ${name}`,
  },
  agentPresetNoDescription: { zh: "暂无描述", en: "No description" },
  /**
   * 随产品交付的 agent 预设的展示名与描述。
   *
   * **逐字抄官方**（`@deepseek-ai/dsh-client-ui-agent-preset` 的 `locales.ts`，`en` / `zh`
   * 两栏里的 `preset*` 键）：由**客户端按当前语言**给，不看服务端为这几个
   * 预设发布的那份文件元数据——官方 `presetDisplayText` 只对**不发布 `name`** 的已知 id
   * 走词典（判据 `isBuiltInPreset`；`trust === 'system'` 那一代已随版本删掉）。所以两边
   * 必须逐字一致：同一个部署在官方 Web UI 与本扩展里该显示同一个名字**与描述**。
   * 用户自己写的预设不翻译；改文案时对照官方词典。
   */
  presetStandardName: { zh: "传统模式", en: "Legacy mode" },
  presetStandardDescription: {
    zh: "Agent 直接调用工具来检索资料、编辑文件和运行命令，适用于依赖直接调用工具的工作流。",
    en: "The agent calls tools directly to search, edit files, and run commands. Use this mode for workflows that depend on direct tool calls.",
  },
  /** 旧服（0.4.1-alpha.1 之前）内置标准模式的展示名，旧服仍按旧模式语义显示。 */
  presetStandardPreviousName: { zh: "标准模式", en: "Standard mode" },
  presetStandardPreviousDescription: {
    zh: "处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。",
    en: "Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed.",
  },
  presetChatName: { zh: "聊天模式", en: "Chat mode" },
  presetChatDescription: {
    zh: "接近 DeepSeek 网页端的对话体验：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。",
    en: "A conversation close to DeepSeek Chat on the web. It searches the web and reads links as needed, and does not read or change files or run commands.",
  },
  presetAgentName: { zh: "智能体模式", en: "Agent Mode" },
  presetAgentDescription: {
    zh: "编写代码、撰写文档、分析数据。开启「自动电脑操作」后，智能体还可以操作你授权的应用。",
    en: "Write code, draft documents, and analyze data. With Computer Use enabled, the agent can work in apps you authorize.",
  },
  /** 旧服（0.4.1-alpha.1 之前）内置 PTC 模式的展示名，旧服仍按旧模式语义显示。 */
  presetPtcName: { zh: "PTC 模式", en: "PTC mode" },
  presetPtcDescription: {
    zh: "包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。",
    en: "Includes all Standard mode capabilities. Better suited to tasks that call tools in batches and then filter, organize, deduplicate, count, or summarize the results.",
  },
  presetMinimalName: { zh: "极简模式", en: "Minimal mode" },
  presetMinimalDescription: {
    zh: "Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。",
    en: "The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.",
  },
  presetCordisName: { zh: "创造模式", en: "Creator mode" },
  presetCordisDescription: {
    zh: "用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。",
    en: "Customize DSH through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.",
  },
  /** 切换预设被服务端拒绝（已开始的会话、id 不存在…）；`reason` 是服务端给的原因。 */
  agentPresetFailed: {
    zh: (reason: string) => `切换 Agent 预设失败：${reason}`,
    en: (reason: string) => `Could not switch the agent preset: ${reason}`,
  },
  /**
   * 改选时连「这条会话还是不是空壳」都判不出来（`session/list` 缺这一行、也没有
   * `sessionListMetadata` 投影）：不假装生效，也不静默吞掉这次点击。
   */
  agentPresetUnavailable: {
    zh: "会话状态尚未同步，无法切换 Agent 预设，请稍后重试。",
    en: "The session state has not synced yet, so the agent preset cannot be changed. Try again shortly.",
  },

  placeholderFirst: { zh: "发消息或创建任务，/ 调用指令，@ 文件或对话", en: "Send a message or start a task; / for commands, @ for files or chats" },
  placeholderFollowUp: { zh: "继续追问…", en: "Ask a follow-up" },
  send: { zh: "发送", en: "Send" },
  sendTitle: { zh: "发送（Enter）", en: "Send (Enter)" },
  stopTitle: { zh: "停止生成", en: "Stop generating" },
  /** 文件附件还在上传：发送按钮置灰，悬停说明原因（见 shared/attachmentGate）。 */
  sendBlockedUploading: { zh: "等待附件上传完毕", en: "Waiting for uploads to finish" },
  /** 文件附件上传失败：须先重试或移除，不能带着失败芯片发送。 */
  sendBlockedUploadFailed: {
    zh: "附件上传失败，请重试或移除",
    en: "Attachment upload failed; retry or remove",
  },
  thinkingDepth: { zh: "思考深度", en: "Thinking depth" },
  selectModel: { zh: "选择模型", en: "Select model" },
  models: { zh: "模型", en: "Models" },
  defaultModel: { zh: "默认模型", en: "Default model" },
  noModels: { zh: "未获取到模型目录", en: "No model catalog available" },
  /** 模型弹层搜索栏：打开弹层即聚焦在此，可直接输入过滤（见 Composer 的模型弹层）。 */
  searchModels: { zh: "搜索模型", en: "Search models" },
  noMatchingModels: { zh: "没有匹配的模型", en: "No matching models" },
  clearModelSearch: { zh: "清除搜索", en: "Clear search" },
  attachFile: { zh: "添加文件", en: "Attach file" },
  attachFolder: { zh: "整个目录", en: "whole folder" },
  cancel: { zh: "取消", en: "Cancel" },
  remove: { zh: "移除", en: "Remove" },
  close: { zh: "关闭", en: "Close" },

  // 「编辑器当前选区」芯片（宿主 `ui/selectionContext` 推送，发送时把引用分笔传回宿主）
  selectionChipTitle: {
    zh: "编辑器选区：发送时自动附带为引用",
    en: "Editor selection: attached as a reference when sending",
  },

  permission: { zh: "权限", en: "Permission" },
  permReadOnly: { zh: "仅可查看", en: "Read Only" },
  permReadOnlyDesc: { zh: "只能读取，不做任何修改", en: "Can read but never modify anything" },
  permWorkspaceWrite: { zh: "工作区内修改", en: "Workspace Write" },
  permWorkspaceWriteDesc: { zh: "可在工作区内读写，越界需授权", en: "Can read and write inside the workspace; beyond it needs approval" },
  permFullAccess: { zh: "完全权限", en: "Full Access" },
  permFullAccessDesc: { zh: "不受工作区限制，含敏感操作（危险）", en: "Unrestricted, including sensitive operations (dangerous)" },
  permConfirmTitle: { zh: "确认启用完全权限？", en: "Enable full access?" },
  permConfirmBody: {
    zh: "启用后新会话将减少确认步骤，可直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。",
    en: "New sessions will skip most confirmations and may run sensitive operations, modify files or run external commands. Only use it when you trust the work that follows.",
  },
  permConfirmEnable: { zh: "启用完全权限", en: "Enable full access" },
  // 自动权限有新旧两种审查粒度；风险提示不假设审查模型、逐调用审查或人工复核。
  permAutoReview: { zh: "自动", en: "Auto" },
  permAutoReviewBadge: { zh: "EXP", en: "EXP" },
  permAutoReviewDesc: {
    zh: "无沙箱运行，由模型自动评估操作风险。",
    en: "Run without a sandbox and let a model assess the risks automatically.",
  },
  permAutoReviewTitle: { zh: "确认启用自动权限（实验）？", en: "Enable Auto permission (experimental)?" },
  permAutoReviewBody: {
    zh: "允许的操作可在没有沙箱和人工确认的情况下直接执行。自动审查可能漏判危险操作，并会消耗额外 token。新版 DSH 按回复合并审查，安全操作可能免审；任一调用被拒绝，整批调用都不会执行。",
    en: "Allowed actions can run without a sandbox or your confirmation. Automated review may miss unsafe actions and uses additional tokens. Newer DSH versions review calls together per response and may skip review for safe actions. A denial blocks the entire batch.",
  },
  permAutoReviewAcknowledge: {
    zh: "我已了解这些风险，并愿意继续",
    en: "I understand these risks and want to continue",
  },
  permAutoReviewEnable: { zh: "启用自动模式", en: "Enable Auto" },
  enterPlanMode: { zh: "进入计划模式", en: "Enter plan mode" },
  exitPlanMode: { zh: "退出计划模式", en: "Exit plan mode" },

  goalActive: { zh: "进行中的目标", en: "Ongoing Goal" },
  goalInactive: { zh: "已暂停的目标", en: "Inactive Goal" },
  goalPaused: { zh: "已暂停的目标", en: "Paused Goal" },
  goalBlocked: { zh: "受阻的目标", en: "Blocked Goal" },
  goalPause: { zh: "暂停目标", en: "Pause goal" },
  goalResume: { zh: "恢复目标", en: "Resume goal" },
  goalClear: { zh: "清除目标", en: "Clear goal" },
  goalEdit: { zh: "编辑目标", en: "Edit goal" },
  goalSave: { zh: "保存", en: "Save" },
  goalCancel: { zh: "取消", en: "Cancel" },
  goalExpand: { zh: "展开目标全文", en: "Show the full goal" },
  goalCollapse: { zh: "收起目标全文", en: "Collapse the goal" },
  turnClock: {
    zh: (ms: number) => {
      const total = Math.max(0, Math.floor(ms / 1000));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor(total / 60) % 60;
      const seconds = total % 60;
      const parts: string[] = [];
      if (hours > 0) parts.push(`${hours}小时`);
      if (total >= 60) parts.push(`${minutes}分`);
      parts.push(`${seconds}秒`);
      return parts.join("");
    },
    en: (ms: number) => {
      const total = Math.max(0, Math.floor(ms / 1000));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor(total / 60) % 60;
      const seconds = total % 60;
      const parts: string[] = [];
      if (hours > 0) parts.push(`${hours}h`);
      if (total >= 60) parts.push(`${minutes}m`);
      parts.push(`${seconds}s`);
      return parts.join(" ");
    },
  },
  turnRanFor: { zh: (duration: string) => `用时 ${duration}`, en: (duration: string) => `Ran for ${duration}` },
  // 过程组标题（官方 `message.stepProcess.*`）：按活动类别的运行中 / 准备中 / 已结束文案。
  stepProcessRunning: {
    zh: (kind: ProcessActivity) => ({
      thinking: "正在分析请求",
      read: "正在读取文件",
      readImage: "正在读取图片",
      write: "正在写入文件",
      search: "正在搜索代码",
      edit: "正在编辑文件",
      commands: "正在运行命令",
      code: "正在运行代码",
      webSearch: "正在搜索网页",
      webFetch: "正在访问网页",
      subagents: "正在协调子智能体",
      plan: "正在更新计划",
      questions: "等待你的操作",
      tools: "正在调用工具",
      context: "正在分析请求",
    })[kind] ?? "",
    en: (kind: ProcessActivity) => ({
      thinking: "Analyzing the request",
      read: "Reading files",
      readImage: "Reading images",
      write: "Writing files",
      search: "Searching code",
      edit: "Editing files",
      commands: "Running commands",
      code: "Running code",
      webSearch: "Searching the web",
      webFetch: "Visiting web pages",
      subagents: "Coordinating subagents",
      plan: "Updating the plan",
      questions: "Waiting for your action",
      tools: "Calling tools",
      context: "Analyzing the request",
    })[kind] ?? "",
  },
  stepProcessPrepare: {
    zh: (kind: ProcessActivity) => ({
      thinking: "准备调用工具",
      read: "准备读取文件",
      readImage: "准备读取图片",
      write: "准备写入文件",
      search: "准备搜索代码",
      edit: "准备编辑文件",
      commands: "准备运行命令",
      code: "准备运行代码",
      webSearch: "准备搜索网页",
      webFetch: "准备访问网页",
      subagents: "准备协调子智能体",
      plan: "准备更新计划",
      questions: "准备提问",
      tools: "准备调用工具",
      context: "准备调用工具",
    })[kind] ?? "",
    en: (kind: ProcessActivity) => ({
      thinking: "Preparing tool calls",
      read: "Preparing to read files",
      readImage: "Preparing to read images",
      write: "Preparing to write files",
      search: "Preparing to search code",
      edit: "Preparing to edit files",
      commands: "Preparing to run commands",
      code: "Preparing to run code",
      webSearch: "Preparing to search the web",
      webFetch: "Preparing to visit web pages",
      subagents: "Preparing to coordinate subagents",
      plan: "Preparing to update the plan",
      questions: "Preparing questions",
      tools: "Preparing tool calls",
      context: "Preparing tool calls",
    })[kind] ?? "",
  },
  stepProcessDone: {
    zh: (kind: ProcessActivity) => ({
      thinking: "已完成分析",
      read: "已读取文件",
      readImage: "已读取图片",
      write: "已写入文件",
      search: "已搜索代码",
      edit: "修改了文件",
      commands: "执行了命令",
      code: "运行了代码",
      webSearch: "已搜索网页",
      webFetch: "已访问网页",
      subagents: "已协调子智能体",
      plan: "更新了计划",
      questions: "向用户提出了问题",
      tools: "已调用工具",
      context: "已注入上下文",
    })[kind] ?? "",
    en: (kind: ProcessActivity) => ({
      thinking: "Analysis completed",
      read: "Read files",
      readImage: "Read images",
      write: "Wrote files",
      search: "Searched code",
      edit: "Edited files",
      commands: "Ran commands",
      code: "Ran code",
      webSearch: "Searched the web",
      webFetch: "Visited web pages",
      subagents: "Coordinated subagents",
      plan: "Updated the plan",
      questions: "Asked questions",
      tools: "Called tools",
      context: "Injected context",
    })[kind] ?? "",
  },
  stepProcessThinkingNext: {
    zh: (title: string) => `${title}，正在思考下一步`,
    en: (title: string) => `${title}, thinking about the next step`,
  },
  stepProcessJoinTwo: {
    zh: (first: string, second: string) => `${first}并${second}`,
    en: (first: string, second: string) => `${first} and ${second}`,
  },
  stepProcessComma: { zh: "，", en: ", " },
  stepProcessSharedPrefix: {
    zh: (first: string, second: string) => (first?.startsWith("已") && second?.startsWith("已") ? "已" : ""),
    en: () => "",
  },
  stepProcessMore: { zh: (title: string) => `${title}等`, en: (title: string) => `${title}, etc.` },
  stepProcessSeparator: { zh: " · ", en: " · " },
  // 整轮控件（官方 `message.turnProcess.*`）：已完成 / 用时 / 失败；停止沿用 `stopped`。
  turnProcessWorked: { zh: "已完成", en: "Completed" },
  // 中文「用时」与时长之间不留空格：这是本扩展有意的显示口径（比官方 Web 的
  // 「已完成，用时 」更贴合中文排版），不要为了对齐官方再加回空格。英文保留词间空格。
  turnProcessTook: {
    zh: (duration: string) => `已完成，用时${duration}`,
    en: (duration: string) => `Completed in ${duration}`,
  },
  turnProcessFailed: { zh: "处理失败", en: "Failed" },
  turnTimeTitle: { zh: "本轮用时和速度", en: "Turn time and speed" },
  turnTimeDuration: { zh: "本轮总用时", en: "Total run time" },
  turnTimeSpeed: { zh: "输出速度（TPS）", en: "Tokens per second (TPS)" },
  turnTimeTtft: { zh: "首 token 用时（TTFT）", en: "Time to first token (TTFT)" },
  tokensPerSecond: { zh: (tps: string) => `${tps} tok/s`, en: (tps: string) => `${tps} tok/s` },
  turnLatency: {
    zh: (ms: number) => {
      const seconds = Math.max(0, ms) / 1000;
      return `${seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds))}秒`;
    },
    en: (ms: number) => {
      const seconds = Math.max(0, ms) / 1000;
      return `${seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds))}s`;
    },
  },

  commandRunning: { zh: "执行中", en: "Running" },
  // 标记 `@commandFailed` 从前走的是词典里的 `commandDispatchFailed`（带参数的那条）。
  // 现在表以标记为键，所以这一条**登记的取值就是那条函数**——不是随手挑的文案。
  commandFailed: { zh: (line: string) => `命令 ${line} 没能发出去`, en: (line: string) => `Could not dispatch ${line}` },
  unknownCommand: { zh: (line: string) => `没有这条命令：${line}`, en: (line: string) => `No such command: ${line}` },
  commandDispatchFailed: { zh: (line: string) => `命令 ${line} 没能发出去`, en: (line: string) => `Could not dispatch ${line}` },
  producedLabel: { zh: "本轮文件改动", en: "Files changed" },
  presentedLabel: { zh: "交付文件", en: "Presented files" },
  // 改动文件卡片（官方 ui-deliverables 的 changed-files card）。标题里的数字是 Host
  // 报的**完整文件数**，可能大于卡片实际铺出来的行数（Host 自己有个上限）。
  changesCardTitle: {
    zh: (files: number) => `改动 ${files} 个文件`,
    en: (files: number) => `${files} file${files === 1 ? "" : "s"} changed`,
  },
  // 增删行数拆成两条：界面上 `+` 走绿色、`−` 走红色（与 diff 视图的统计同配色），
  // 拼成一整串就没法分别上色了。
  changesCardAdded: {
    zh: (added: number) => `+${added}`,
    en: (added: number) => `+${added}`,
  },
  changesCardDeleted: {
    zh: (deleted: number) => `−${deleted}`,
    en: (deleted: number) => `−${deleted}`,
  },
  changesCardBinary: { zh: "二进制", en: "binary" },
  changesCardOversized: { zh: "过大", en: "too large" },
  changesCardMore: {
    zh: (count: number) => `+ ${count} 个文件`,
    en: (count: number) => `+ ${count} more`,
  },
  changesCardExpandAria: {
    zh: (count: number) => `展开全部 ${count} 个改动文件`,
    en: (count: number) => `Show all ${count} changed files`,
  },
  changesCardCollapseAria: {
    zh: "收起改动文件列表",
    en: "Collapse the changed-file list",
  },
  // Host 原生打开 / reveal 没能完成，或执行世界读不到目标。两者都是中性措辞：
  // 路由层决定确切原因（桌面能力不可用、映射复核失败、权限或连接问题），
  // 这里不替它断言「文件被删除」。
  hostOpenUnavailable: { zh: "Host 无法在桌面端打开此路径", en: "The Host could not open this path on the desktop" },
  fileAccessUnavailable: { zh: "无法访问此文件，请检查权限及连接状态", en: "Cannot access this file. Check permissions and the connection." },
  remoteChangesUnavailable: {
    zh: "本轮改动快照只记录在 Host 本机，无法用于当前远端执行主机的文件对比",
    en: "This turn's change snapshot was recorded on the Host's local filesystem and cannot be used for files on the current remote execution host",
  },
  remoteOriginalUnavailable: {
    zh: "此文件位于远端执行主机，不能在本机打开可编辑原件；已改为打开只读副本。",
    en: "This file is on a remote execution host, so it cannot be opened as an editable local original. A read-only copy is opened instead.",
  },
  remoteExternalUnavailable: {
    zh: "此文件位于远端执行主机，不能用本机外部程序打开。",
    en: "This file is on a remote execution host and cannot be opened with a local external app.",
  },
  remoteRevealUnavailable: {
    zh: "此文件位于远端执行主机，无法在 Host 桌面中展开",
    en: "This file is on a remote execution host and cannot be revealed on the Host desktop",
  },
  remoteLocalReferenceUnavailable: {
    zh: "当前执行主机不支持添加文件引用",
    en: "File references cannot be added on the current execution host",
  },
  remoteReferenceHostMismatch: {
    zh: "这个只读副本属于另一个执行主机，不能在当前会话中引用",
    en: "This read-only copy belongs to a different execution host and cannot be referenced in this session",
  },
  /** 非本机连接或本机原件不可用时回退只读；Host 明确报缺失另走 `fileNotFound`。 */
  realFileUnavailable: {
    zh: "无法打开本机原件，改为打开只读副本。",
    en: "The local original is unavailable. Opening a read-only copy instead.",
  },
  /**
   * 外部程序档（选择器里的系统默认 / 其他程序，以及清单内 Ctrl/Cmd）失败：目标没有
   * 通过本机校验。只提示，不回退只读，不创建临时副本。启动失败另走 `openExternalFailed`。
   */
  externalFileUnavailable: {
    zh: "外部程序只能打开本机原件。未打开此文件。",
    en: "External apps can only open local originals. This file was not opened.",
  },
  producedMore: { zh: (count: number) => `+ ${count} 个文件`, en: (count: number) => `+ ${count} file${count === 1 ? "" : "s"}` },
  openFileAria: { zh: (name: string) => `打开文件 ${name}`, en: (name: string) => `Open file ${name}` },
  openChangesAria: { zh: (name: string) => `查看 ${name} 的改动`, en: (name: string) => `View changes in ${name}` },
  openChangesHint: {
    zh: (alt: string) => `按住 ${alt} 打开可编辑的本机原件`,
    en: (alt: string) => `Hold ${alt} to open the editable local original`,
  },
  /** 多文件补丁目标：普通单击把下方 diff 正文跳到该文件的第一条改动。 */
  patchTargetJumpHint: {
    zh: "单击跳转到下方对应的改动",
    en: "Click to jump to the matching changes below",
  },
  /**
   * 显式打开只读副本的提示。与 Alt 提示同时出现时，只读提示在前。
   */
  readonlyCopyHint: {
    zh: (modifier: string) => `按住 ${modifier} 单击打开只读副本`,
    en: (modifier: string) => `Hold ${modifier} and click to open a read-only copy`,
  },
  filesExpandAria: { zh: (count: number) => `展开全部 ${count} 个文件`, en: (count: number) => `Show all ${count} file${count === 1 ? "" : "s"}` },
  filesCollapse: { zh: "收起", en: "Collapse" },
  filesCollapseAria: { zh: "收起文件列表", en: "Collapse file list" },
  /**
   * 已删除芯片的悬停说明：只说事实，不复述点开能做什么（芯片本身是可点的）。
   * 见 `texts.ts` 同名条目：删除后仍能在对比里看到删除前的内容，这句话不能反着说。
   */
  fileDeletedHint: { zh: "文件已从磁盘删除", en: "This file is no longer on disk" },
  deletedFileAria: { zh: (name: string) => `已删除的文件 ${name}`, en: (name: string) => `Deleted file ${name}` },
  chipFileDeleted: { zh: "文件已删除，内容找不回来了", en: "The file was deleted; its content is no longer available" },
  /**
   * 正文里点的**文件链接**打不开（文件芯片那条走 `chipFileDeleted`）。
   *
   * 参数是宿主**按会话工作目录解析出来的绝对路径**：链接不见了十有八九是基准
   * 不对（模型按另一个目录写的相对路径、或把行号写进了目标），把解析结果说出来，
   * 用户一眼就能判断是路径写错了还是基准不对。
   */
  fileNotFound: {
    zh: (path: string) => `找不到文件：${path}`,
    en: (path: string) => `No such file: ${path}`,
  },
  chipPathUnresolved: {
    zh: "无法定位此目录，请检查路径、访问权限和连接状态",
    en: "Cannot locate this directory. Check the path, access permissions, and connection.",
  },
  /**
   * 翻出一枚**本地已经没有**的附件（点了但没有原件，也换不回字节）。
   *
   * 三条来路都会落到这里：本机从没记过它的路径（别的客户端发的、记录被淘汰），记过但
   * 那个文件已经不在原处，以及临时副本被系统清掉。不能写成「只剩服务端副本」——文件
   * 附件在服务端那份**取不回来**（`session/attachment` 只服务图片），那句话会让人以为
   * 还有一条路可走。图片不走这条：它们经 `session/attachment` 总能换回字节。
   */
  attachmentUnavailable: {
    zh: "找不到这个附件的本地文件，也没能从服务端取回副本",
    en: "The local file for this attachment could not be found, and no copy could be retrieved from the server",
  },
  dropUnreadable: {
    zh: (name: string) => `${name} 读不出来，没有加进来（目录暂不支持拖放，请用「添加文件」或 @ 引用）`,
    en: (name: string) =>
      `${name} could not be read and was not attached (folders cannot be dropped; use the attach button or an @ reference)`,
  },
  dropTooLarge: {
    zh: (name: string) => `${name} 太大，拖放上限 8 MB；请改用「添加文件」`,
    en: (name: string) => `${name} is too large to drop (limit 8 MB); use the attach button instead`,
  },
  // 粘贴这条路分两截：宿主能从**系统剪贴板取到真路径**时走与「添加文件」完全同一条
  // （目录 → 路径引用、图片 → 内容块、其余 → 不限大小地上传）；取不到路径才退回字节
  // 通道（截图那类剪贴板里本来就没有文件的形态）。下面两条只在**退回字节通道**后出现，
  // 所以措辞按那个场景写：读不出来 = 剪贴板只给了空条目 / 目录条目；
  // 太大 = 字节要过内存通道，8 MB 是它的上限（文件那条路没有这个限制）。
  pasteUnreadable: {
    zh: (name: string) => `${name} 读不出来，没有加进来（目录用 @ 引用即可，那是路径）`,
    en: (name: string) =>
      `${name} could not be read and was not attached (reference a folder with @ instead — that goes in as a path)`,
  },
  pasteTooLarge: {
    zh: (name: string) => `${name} 太大（超过 8 MB），没有加进来；存成文件后用「添加文件」——那条路不限大小`,
    en: (name: string) =>
      `${name} is too large (over 8 MB) and was not attached; save it as a file and use the attach button, which has no size limit`,
  },
  // 图片进不了内容块 → **按文件上传**（不是拒收，也不是正文里的 `@` 引用：引用依赖共享
  // 文件系统，远端部署下是空头支票）。参数形如 `<文件名>:<数字…>`；文件名是 basename
  // （Windows 文件名不含冒号），所以按冒号切段是安全的。
  //
  // 后半句按原因分两类，照实说模型能不能直接读那份副本：**逐图**超限（内联字节 / 像素 /
  // 单边）的副本模型也得先缩小才能 `read_image`；**整批**超限（张数 / 总字节）的副本单张
  // 本来就在限内，模型按需读即可。
  imageTooLarge: {
    argParts: 2,
    zh: (name: string, limit: number) =>
      `${name} 超过服务端的图片内联上限 ${megabytes(limit)} MB，未作为图片加入，已作为文件上传；模型需先缩小该图才能直接查看`,
    en: (name: string, limit: number) =>
      `${name} is over the server's ${megabytes(limit)} MB inline limit, so it was uploaded as a file instead of an image; downscale it before the model can view it`,
  },
  // 像素那条**不报实测值**：`72000000` 这种数字对用户没有指导意义，只报上限（按语言
  // 缩写成「6400万」/「64M」）。单边是分辨率，报具体数字用户才缩得准。
  imagePixelsTooLarge: {
    argParts: 2,
    zh: (name: string, limit: number) =>
      `${name} 的像素数（宽 × 高）超过服务端上限 ${compactCount("zh", limit)}，未作为图片加入，已作为文件上传；模型需先缩小该图才能直接查看`,
    en: (name: string, limit: number) =>
      `${name} has more than the server's ${compactCount("en", limit)}-pixel limit (width × height), so it was uploaded as a file instead of an image; downscale it before the model can view it`,
  },
  imageDimensionTooLarge: {
    argParts: 3,
    zh: (name: string, side: number, limit: number) =>
      `${name} 的长边是 ${side} 像素，超过服务端上限 ${limit}，未作为图片加入，已作为文件上传；模型需先缩小该图才能直接查看`,
    en: (name: string, side: number, limit: number) =>
      `${name} is ${side} pixels on its longest side, over the server limit of ${limit}; it was uploaded as a file instead of an image, and must be downscaled before the model can view it`,
  },
  imageCountTooLarge: {
    argParts: 2,
    zh: (name: string, limit: number) =>
      `一条消息最多 ${limit} 张图片，${name} 未作为图片加入，已作为文件上传；模型可直接读取这份副本`,
    en: (name: string, limit: number) =>
      `A message accepts at most ${limit} images; ${name} was uploaded as a file instead, and the model can read that copy on demand`,
  },
  imageBytesTooLarge: {
    argParts: 3,
    zh: (name: string, bytes: number, limit: number) =>
      `一条消息的图片合计不能超过 ${megabytes(limit)} MB（已用 ${megabytes(bytes)} MB），${name} 未作为图片加入，已作为文件上传；模型可直接读取这份副本`,
    en: (name: string, bytes: number, limit: number) =>
      `Images in one message are limited to ${megabytes(limit)} MB in total (already ${megabytes(bytes)} MB); ${name} was uploaded as a file instead, and the model can read that copy on demand`,
  },
  dropHint: { zh: "松开即添加为附件", en: "Release to attach" },

  subagents: { zh: "子代理", en: "Subagents" },
  // 标题后的计数（官方 count.* 同款：总数恒显、有在跑的再亮状态点）
  subagentCount: {
    zh: (count: number) => `${count} 个子代理`,
    en: (count: number) => (count === 1 ? "1 subagent" : `${count} subagents`),
  },
  // 标题点击后清单的两节：顶层会话 / 子代理会话（树形，第 1 层与顶层会话同级对齐）
  subagentTopLevel: { zh: "顶层会话", en: "Top-level session" },
  subagentSessions: { zh: "子代理会话", en: "Subagent sessions" },
  // 标题（会话切换入口）的无障碍 / 悬停提示
  switchSession: {
    zh: (title: string) => `切换会话：${title}`,
    en: (title: string) => `Switch session: ${title}`,
  },
  // 标题最左侧的会话类型标识：主会话是单个气泡，子代理是两个相叠气泡
  sessionKindMain: { zh: "主会话", en: "Main session" },
  sessionKindSubagent: { zh: "子代理会话", en: "Subagent session" },
  // 一次性子代理的只读说明（官方 readonly.oneShot.* 同口径，替代整个输入区）
  subagentReadonlyTitle: { zh: "一次性子代理记录", en: "One-shot subagent record" },
  subagentReadonlyBody: {
    zh: "一次性任务不支持后续消息，可在这里查看完整执行记录。",
    en: "One-shot tasks do not accept follow-ups; review the full execution record here.",
  },
  subagentOneShot: { zh: "一次性", en: "one-shot" },
  subagentContinuable: { zh: "可继续", en: "continuable" },
  // 目录里 `activity: 'running'` 的那一条。**不复用后台任务的 `jobRunning`**（「运行中」）：
  // 用户对子代理这一行的口径是「生成中」（见 webview/subagentRow.ts 的状态表），两个界面
  // 说的不是同一件事（任务在跑 vs 子代理在生成），共用一条文案就改不动其中一边。
  subagentRunning: { zh: "生成中", en: "running" },
  // 目录里 `activity: 'inactive'` 且**用户还没看过结果**的那一条：读作**已完成**
  // （不是「未运行」）。子代理一旦列在目录里就必然领过初始任务（one-shot 与
  // continuable 都是带着 prompt 建出来的），所以「现在不在跑」有两种含义，由
  // 「已读」这一位分开：没看过是「已完成」，看过了才是模式名（可继续 / 一次性）。
  subagentCompleted: { zh: "已完成", en: "completed" },
  // ---------- 子代理计时（`subagentTiming` 投影） ----------
  // 时长本身由 `subagentTiming.ts` 按秒 / 分 / 小时 / 天分档拼好再传进来：
  // 这里只放**整句**，不在这里判断显示哪一档（判据与官方 activityDuration 同源）。
  subagentTimingTotal: {
    zh: (duration: string) => `累计 ${duration}`,
    en: (duration: string) => `total ${duration}`,
  },
  subagentTimingRunning: {
    zh: (open: string, total: string) => `本轮已运行 ${open} · 累计 ${total}`,
    en: (open: string, total: string) => `current turn ${open} · total ${total}`,
  },
  subagentTimingStopped: {
    zh: (total: string) => `计时截至最后一次更新 · 累计 ${total}`,
    en: (total: string) => `as of the last update · total ${total}`,
  },
  subagentTimingEndedAt: {
    zh: (clock: string, total: string) => `最近一轮结束于 ${clock} · 累计 ${total}`,
    en: (clock: string, total: string) => `last turn ended ${clock} · total ${total}`,
  },
  durationSeconds: { zh: (seconds: number) => `${seconds} 秒`, en: (seconds: number) => `${seconds}s` },
  durationMinutes: {
    zh: (minutes: number, seconds: string) => `${minutes} 分 ${seconds} 秒`,
    en: (minutes: number, seconds: string) => `${minutes}m ${seconds}s`,
  },
  durationHours: {
    zh: (hours: number, minutes: string) => `${hours} 小时 ${minutes} 分`,
    en: (hours: number, minutes: string) => `${hours}h ${minutes}m`,
  },
  durationDays: {
    zh: (days: number, hours: string) => `${days} 天 ${hours} 小时`,
    en: (days: number, hours: string) => `${days}d ${hours}h`,
  },
  subagentNotFound: {
    zh: "目录里没有这个子代理，无法进入",
    en: "That subagent is no longer in the catalog",
  },
  subagentFilesUnsupported: {
    zh: "子代理会话不支持文件附件：请移除文件芯片后再发送",
    en: "Subagent conversations do not accept file attachments; remove the attachment and send again",
  },
  trajectory: { zh: "轨迹", en: "Trajectory" },
  trajectoryEmpty: { zh: "本会话还没有工具调用", en: "No tool calls in this session yet" },
  backToChat: { zh: "返回会话", en: "Back to chat" },
  taskCenter: { zh: "任务中心", en: "Task center" },
  jobs: { zh: "后台任务", en: "Background jobs" },
  jobsEmpty: { zh: "本会话暂无后台任务", en: "No background jobs in this session" },
  jobRunning: { zh: "运行中", en: "running" },
  jobStopping: { zh: "正在停止", en: "stopping" },
  jobCompleted: { zh: "已完成", en: "completed" },
  jobKilled: { zh: "已取消", en: "cancelled" },
  jobUnknown: { zh: "未知状态", en: "unknown status" },
  jobFailed: { zh: "失败", en: "failed" },
  // 停止按钮（官方 `kill.*` 同口径：两段式——第一下待确认，第二下才发请求）
  jobStopTitle: { zh: (label: string) => `停止任务 ${label}`, en: (label: string) => `Stop task ${label}` },
  jobStopConfirm: { zh: "再次点击确认停止", en: "Click again to confirm" },
  jobStopConfirmAction: { zh: "确认停止", en: "Confirm stop" },
  jobStopFailed: { zh: "停止失败", en: "Stop failed" },
  // 展开一行看实时输出（官方 `row.expandAria` / `row.collapseAria` 同口径）
  jobExpandAria: { zh: (label: string) => `查看 ${label} 的实时输出`, en: (label: string) => `Show live output of ${label}` },
  jobCollapseAria: { zh: (label: string) => `收起 ${label} 的实时输出`, en: (label: string) => `Hide live output of ${label}` },
  /**
   * 输出开头丢了（服务端淘汰了环头、续传有洞，或本扩展的 128KB 上限截断）。
   * 与「无输出」是两回事：这里**有输出**，只是能看到的那部分之前已经没了。
   */
  jobOutputGap: { zh: "……较早的输出已丢弃……", en: "… earlier output dropped …" },
  /** 观察流中断：`detail` 是服务端 / 传输层的原样报错，不翻译。 */
  jobOutputError: {
    zh: (detail: string) => `实时输出流中断：${detail}`,
    en: (detail: string) => `live output stream interrupted: ${detail}`,
  },
  /** 宿主连流都没能开（没连接 / 没有绑定会话）时的概括文案。 */
  jobOutputUnavailable: { zh: "实时输出暂时不可用", en: "Live output is currently unavailable" },
  // ---------- 自动化任务（DSH schedule） ----------
  // 与后台任务同一个抽屉里的另一个分区。任务名一律取服务端存的 title（见
  // shared/schedule.ts 的文件头）：这里没有任何「从指令推名字」的文案。
  scheduleSection: { zh: "自动化任务", en: "Automation tasks" },
  scheduleEmpty: { zh: "本会话暂无自动化任务", en: "No automation tasks in this session" },
  scheduleEmptyHint: {
    zh: "切换至“全部任务”查看已有安排。",
    en: "Select “All tasks” to see existing schedules.",
  },
  scheduleLoading: { zh: "正在读取自动化任务…", en: "Loading automation tasks…" },
  // 能力缺失与「读到了空表」是两回事（旧版服务端没有 schedule 命名空间）
  scheduleUnsupported: {
    zh: "这个 DSH 版本没有自动化任务接口（需要 0.1.7-rc.2 及以上）",
    en: "This DSH version has no automation task endpoints (requires 0.1.7-rc.2 or newer)",
  },
  scheduleLoadFailed: {
    zh: "自动化任务读取失败；重新打开面板会再试一次",
    en: "Could not read automation tasks; reopening the panel retries",
  },
  scheduleActive: { zh: "启用中", en: "enabled" },
  scheduleInactive: { zh: "已结束", en: "inactive" },
  scheduleUnknownStatus: { zh: "未知状态", en: "unknown status" },
  scheduleNextRun: { zh: "下次运行", en: "Next run" },
  scheduleLastTarget: { zh: "最后目标", en: "Last target" },
  schedulePromptLabel: { zh: "指令", en: "Instruction" },
  // 行主体（可展开的行是按钮）：无障碍标签带任务名
  scheduleExpandAria: {
    zh: (title: string) => `查看 ${title} 的详情`,
    en: (title: string) => `Show details of ${title}`,
  },
  scheduleCollapseAria: {
    zh: (title: string) => `收起 ${title} 的详情`,
    en: (title: string) => `Hide details of ${title}`,
  },
  // 频率文本（拼装口径在 shared/schedule.ts 的 scheduleFrequency）
  scheduleOnce: { zh: "一次性", en: "Once" },
  scheduleEvery: {
    zh: (value: number, unit: string) => `每 ${value} ${unit}`,
    en: (value: number, unit: string) => `Every ${value} ${unit}`,
  },
  // 单位词带幅度：英文分单复数（`1 hour` / `12 hours`），中文两个分支同词。
  // sec / min 用缩写，两种数量下都不变。
  scheduleUnitSec: { zh: () => "秒", en: () => "sec" },
  scheduleUnitMin: { zh: () => "分", en: () => "min" },
  scheduleUnitHour: { zh: () => "小时", en: (value: number) => (value === 1 ? "hour" : "hours") },
  scheduleUnitDay: { zh: () => "天", en: (value: number) => (value === 1 ? "day" : "days") },
  // 时区为空串 = 与系统时区相同（官方口径：那一行不名时区）
  scheduleDaily: {
    zh: (time: string, zone: string) => (zone ? `每天 ${time}（${zone}）` : `每天 ${time}`),
    en: (time: string, zone: string) => (zone ? `Every day at ${time} (${zone})` : `Every day at ${time}`),
  },
  scheduleWeekly: {
    zh: (weekdays: string, time: string, zone: string) =>
      zone ? `每周 ${weekdays} ${time}（${zone}）` : `每周 ${weekdays} ${time}`,
    en: (weekdays: string, time: string, zone: string) =>
      zone ? `Weekly on ${weekdays} at ${time} (${zone})` : `Weekly on ${weekdays} at ${time}`,
  },
  scheduleCron: {
    zh: (expression: string, zone: string) => (zone ? `Cron ${expression}（${zone}）` : `Cron ${expression}`),
    en: (expression: string, zone: string) => (zone ? `Cron ${expression} (${zone})` : `Cron ${expression}`),
  },
  scheduleWeekday1: { zh: "周一", en: "Mon" },
  scheduleWeekday2: { zh: "周二", en: "Tue" },
  scheduleWeekday3: { zh: "周三", en: "Wed" },
  scheduleWeekday4: { zh: "周四", en: "Thu" },
  scheduleWeekday5: { zh: "周五", en: "Fri" },
  scheduleWeekday6: { zh: "周六", en: "Sat" },
  scheduleWeekday7: { zh: "周日", en: "Sun" },
  scheduleWeekdayJoin: { zh: "、", en: ", " },
  scheduleRelativeFuture: {
    zh: (value: number, unit: string) => `${value} ${unit}后`,
    en: (value: number, unit: string) => `in ${value} ${unit}`,
  },
  scheduleRelativeOverdue: {
    zh: (value: number, unit: string) => `已过期 ${value} ${unit}`,
    en: (value: number, unit: string) => `overdue by ${value} ${unit}`,
  },
  scheduleRelativeNow: { zh: "现在", en: "now" },
  // 运行时间编辑
  scheduleRuleLabel: { zh: "运行时间", en: "Run time" },
  scheduleRepeatLabel: { zh: "重复", en: "Repeat" },
  scheduleRepeatOnce: { zh: "一次", en: "Once" },
  scheduleRepeatEvery: { zh: "固定间隔", en: "Fixed interval" },
  scheduleRepeatDaily: { zh: "每天", en: "Every day" },
  scheduleRepeatWeekly: { zh: "每周", en: "Weekly" },
  scheduleRepeatRrule: { zh: "自定义（RRULE）", en: "Custom (RRULE)" },
  scheduleFieldRrule: { zh: "DTSTART 与 RRULE", en: "DTSTART and RRULE" },
  schedulePaused: { zh: "已暂停", en: "Paused" },
  scheduleRepeatCron: { zh: "自定义（cron）", en: "Custom (cron)" },
  scheduleFieldDate: { zh: "日期", en: "Date" },
  scheduleFieldTime: { zh: "时间", en: "Time" },
  schedulePickerEmpty: { zh: "未设置", en: "Not set" },
  schedulePickerPreviousMonth: { zh: "上个月", en: "Previous month" },
  schedulePickerNextMonth: { zh: "下个月", en: "Next month" },
  schedulePickerHour: { zh: "时", en: "Hour" },
  schedulePickerMinute: { zh: "分", en: "Minute" },
  schedulePickerSecond: { zh: "秒", en: "Second" },
  schedulePickerDone: { zh: "完成", en: "Done" },
  scheduleFieldZone: { zh: "时区", en: "Time zone" },
  scheduleFieldAmount: { zh: "间隔数量", en: "Interval" },
  scheduleFieldUnit: { zh: "间隔单位", en: "Unit" },
  scheduleFieldWeekdays: { zh: "星期", en: "Weekdays" },
  scheduleFieldExpression: { zh: "cron 表达式", en: "Cron expression" },
  scheduleZoneSystem: {
    zh: (label: string) => `${label}（本机时区）`,
    en: (label: string) => `${label} (system zone)`,
  },
  scheduleSave: { zh: "保存修改", en: "Save changes" },
  scheduleCancel: { zh: "取消", en: "Cancel" },
  scheduleUnsaved: { zh: "有未保存的修改", en: "Unsaved changes" },
  scheduleInactiveReadonly: {
    zh: "已结束的任务不能再改运行时间",
    en: "An inactive task's run time can no longer be changed",
  },
  scheduleRuleUnreadable: {
    zh: "这条任务的规则读不出来，只能查看",
    en: "This task's rule could not be read; it is view-only",
  },
  scheduleCronInvalid: {
    zh: (field: string) => `cron 表达式里「${field}」不合法`,
    en: (field: string) => `The cron expression's ${field} field is invalid`,
  },
  scheduleRuleInvalid: { zh: "运行规则不合法，请检查日期、时间和规则", en: "Invalid schedule rule; check the date, time, and rule" },
  scheduleDefaultWorkspace: { zh: "默认工作区", en: "Default workspace" },
  scheduleCronFieldMinute: { zh: "分钟", en: "minute" },
  scheduleCronFieldHour: { zh: "小时", en: "hour" },
  scheduleCronFieldDayOfMonth: { zh: "日", en: "day of month" },
  scheduleCronFieldMonth: { zh: "月", en: "month" },
  scheduleCronFieldDayOfWeek: { zh: "星期", en: "day of week" },
  // 保存 / 删除的失败文案（服务端的稳定错误码，见 dsh/scheduleView.ts）
  scheduleErrConflict: {
    zh: "任务在你编辑期间被改过，请重新打开详情再改",
    en: "The task changed while you were editing; reopen the details and try again",
  },
  scheduleErrEnded: {
    zh: "任务已结束，不能再改运行时间",
    en: "The task has ended; its run time can no longer be changed",
  },
  scheduleErrNotFound: { zh: "任务已不存在（可能已被删除）", en: "The task no longer exists" },
  scheduleErrSubagent: {
    zh: "子代理会话里的任务不能修改",
    en: "A task bound to a subagent session cannot be modified",
  },
  scheduleErrZone: { zh: "时区无效", en: "Invalid time zone" },
  scheduleErrNotFuture: { zh: "目标时间必须晚于现在", en: "The target time must be in the future" },
  scheduleErrInterval: { zh: "间隔不能小于 60 秒", en: "The interval must be at least 60 seconds" },
  scheduleErrInvalid: { zh: "服务端拒绝了这次修改", en: "The host rejected this change" },
  scheduleErrInternal: { zh: "服务端内部错误", en: "The host reported an internal error" },
  scheduleErrOffline: {
    zh: "没能连上服务端，修改未提交",
    en: "Not connected to the host; the change was not submitted",
  },
  // 删除（两段式确认，与停止按钮同口径）
  scheduleDeleteTitle: {
    zh: (title: string) => `删除任务 ${title}`,
    en: (title: string) => `Delete task ${title}`,
  },
  scheduleDeleteConfirm: { zh: "再次点击确认删除", en: "Click again to confirm" },
  scheduleDeleteConfirmAction: { zh: "确认删除", en: "Confirm delete" },
  scheduleDeleteFailed: { zh: "删除失败", en: "Delete failed" },
  scheduleDeleteNote: {
    zh: "删除后任务不再触发，已保存的执行记录也会一起删除",
    en: "Deleting stops future delivery and removes the saved delivery records",
  },
  // 执行记录
  scheduleRecords: { zh: "执行记录", en: "Saved deliveries" },
  scheduleRecordsEmpty: { zh: "还没有投递记录", en: "No saved deliveries yet" },
  scheduleRecordsLoading: { zh: "正在读取执行记录…", en: "Loading saved deliveries…" },
  scheduleRecordsMore: { zh: "加载更早", en: "Load older records" },
  scheduleRecordsUnavailable: {
    zh: "更早的记录可能已不可用",
    en: "Earlier deliveries may no longer be available",
  },
  scheduleRecordsPruned: {
    zh: (days: number, records: number) => `服务端只保留最近 ${days} 天、每个任务最多 ${records} 条`,
    en: (days: number, records: number) =>
      `The host keeps at most ${records} records per task within ${days} days`,
  },
  scheduleRecordsFailed: {
    zh: (detail: string) => `执行记录读取失败：${detail}`,
    en: (detail: string) => `Could not read saved deliveries: ${detail}`,
  },
  scheduleRecordsRetry: { zh: "重试", en: "Retry" },
  scheduleRecordsMissing: { zh: "这个任务已不存在（可能已被删除）", en: "This task no longer exists" },
  scheduleRecordsCursorLost: {
    zh: "分页位置已失效，请重新打开记录",
    en: "The page position is no longer valid; reopen the records",
  },
  scheduleRecordsOffline: {
    zh: "未连接或没有绑定会话，暂时读不到执行记录",
    en: "Not connected or no session bound; saved deliveries are unavailable",
  },
  scheduleRecordNoPrompt: {
    zh: "这条记录没有保存当时的指令",
    en: "This record kept no instruction snapshot",
  },
  scheduleRecordTitle: {
    zh: (occurrence: string, delivered: string) => `发生时刻 ${occurrence}，投递确认 ${delivered}`,
    en: (occurrence: string, delivered: string) => `Due ${occurrence}, delivered ${delivered}`,
  },
  // 视图范围与筛选（全局视图与「本会话」共用一份全局目录，过滤在界面里做）
  scheduleScopeLabel: { zh: "任务范围", en: "Task scope" },
  scheduleFilterLabel: { zh: "任务状态", en: "Task status" },
  scheduleViewSession: { zh: "本会话", en: "This session" },
  scheduleViewAll: { zh: "全部任务", en: "All tasks" },
  scheduleFilterAll: { zh: "全部", en: "All" },
  scheduleFilterActive: { zh: "启用中", en: "Active" },
  scheduleFilterPaused: { zh: "已暂停", en: "Paused" },
  scheduleFilterEnded: { zh: "已结束", en: "Ended" },
  scheduleEmptyAll: { zh: "暂无自动化任务", en: "No automation tasks yet" },
  scheduleEmptyFilter: { zh: "没有符合当前筛选的任务", en: "No task matches the current filter" },
  scheduleEmptyAllHint: {
    zh: "在对话中指定任务内容和执行时间。",
    en: "Describe the task and when to run it in chat.",
  },
  // 手动创建
  scheduleNew: { zh: "新建任务", en: "New task" },
  scheduleCreateTitle: { zh: "新建自动化任务", en: "New automation task" },
  scheduleCreate: { zh: "创建", en: "Create" },
  scheduleCreated: { zh: "任务已创建", en: "Task created" },
  scheduleFieldTitle: { zh: "名称", en: "Name" },
  scheduleFieldTitlePlaceholder: { zh: "给这个任务起个名字", en: "Name this task" },
  scheduleFieldPrompt: { zh: "指令", en: "Instruction" },
  scheduleFieldPromptPlaceholder: {
    zh: "到点时发进目标会话的内容",
    en: "What to send to the target conversation when it fires",
  },
  scheduleFieldTarget: { zh: "投递目标", en: "Deliver to" },
  scheduleFieldSession: { zh: "目标会话", en: "Target conversation" },
  scheduleTargetSession: { zh: "已有会话", en: "Existing conversation" },
  scheduleTargetNewOnce: { zh: "新建并复用", en: "Create and reuse" },
  scheduleTargetNewOnceHelp: {
    zh: "第一次投递时新建会话，之后都投给它",
    en: "Creates one conversation on the first delivery, then reuses it",
  },
  scheduleTargetNew: { zh: "每次新建", en: "New for every run" },
  scheduleTargetNewHelp: {
    zh: "每次到点都新建一个会话",
    en: "Creates a fresh conversation for every delivery",
  },
  scheduleFieldCwd: { zh: "工作区目录", en: "Workspace directory" },
  scheduleFieldWorkspace: { zh: "工作区", en: "Workspace" },
  scheduleTargetUngrouped: { zh: "未分组", en: "Ungrouped" },
  scheduleTargetWorkspaceMissing: { zh: "工作区不可用", en: "Workspace unavailable" },
  scheduleTargetWorkspacePending: {
    zh: "正在确认服务端的工作区支持，暂时不能修改目标",
    en: "Confirming workspace support from the host; the target cannot be changed yet",
  },
  scheduleChooseSession: { zh: "选择会话", en: "Choose a conversation" },
  scheduleCwdDefault: { zh: "使用宿主默认目录", en: "Host default directory" },
  scheduleNewSessionInterval: {
    zh: (interval: string) => `每次新建会话的投递间隔至少 ${interval}`,
    en: (interval: string) => `Deliveries that create a conversation are at least ${interval} apart`,
  },
  scheduleNewSessionIntervalUnknown: {
    zh: "读取投递间隔失败，创建不受它影响",
    en: "Could not read the delivery interval; creation is unaffected",
  },
  // 立即运行
  scheduleRunNow: { zh: "立即运行", en: "Run now" },
  scheduleRunAria: {
    zh: (title: string) => `立即运行 ${title}`,
    en: (title: string) => `Run ${title} now`,
  },
  scheduleRunConfirmTitle: { zh: "立即投递一次", en: "Deliver once now" },
  scheduleRunConfirmNote: {
    zh: "会立即向目标会话投递这条指令，可能触发模型执行并消耗 token；原来的计划时刻不会被消耗或移动。",
    en: "This delivers the instruction to the target conversation now; it may run the model and consume tokens. The scheduled occurrence is neither consumed nor moved.",
  },
  scheduleRunConfirmAction: { zh: "确认投递", en: "Deliver now" },
  scheduleRunQueued: { zh: "已投递，等待目标会话执行", en: "Delivered; waiting for the target conversation" },
  scheduleRunPending: {
    zh: "这个任务还有一次投递在进行，稍后再试",
    en: "A delivery of this task is already in flight; try again later",
  },
  // 状态与限制
  scheduleExecutionActive: {
    zh: "正在执行（目标会话尚未处理完上一次投递）",
    en: "Running (the target conversation has not finished the last delivery)",
  },
  scheduleDeliveryFloor: {
    zh: (time: string) => `最早 ${time} 可再次投递`,
    en: (time: string) => `Next delivery not before ${time}`,
  },
  scheduleDelete: { zh: "删除", en: "Delete" },
  schedulePause: { zh: "暂停", en: "Pause" },
  scheduleResume: { zh: "恢复", en: "Resume" },
  schedulePauseAria: {
    zh: (title: string) => `暂停 ${title}`,
    en: (title: string) => `Pause ${title}`,
  },
  scheduleResumeAria: {
    zh: (title: string) => `恢复 ${title}`,
    en: (title: string) => `Resume ${title}`,
  },
  scheduleCapabilityLegacy: {
    zh: "这个服务端版本只支持查看、改时间与删除任务",
    en: "This host version only supports viewing, retiming, and deleting tasks",
  },
  scheduleCapabilityUnknown: {
    zh: "暂时无法确认服务端是否支持创建任务（读取失败）",
    en: "Cannot confirm whether the host supports creating tasks (the read failed)",
  },
  // 编辑（名称 / 指令 / 目标）
  scheduleEditTitle: { zh: "编辑任务", en: "Edit task" },
  scheduleConflictNotice: {
    zh: "这条任务在你编辑期间被改过；你的修改还没有提交",
    en: "This task changed while you were editing; your changes are not submitted yet",
  },
  scheduleReapply: { zh: "重新应用我的修改", en: "Reapply my changes" },
  scheduleErrUnsupported: {
    zh: "这个 DSH 版本不支持该操作（创建 / 立即运行 / 暂停 / 目标编辑需要 0.2.2-rc.1 及以上）",
    en: "This DSH version does not support this action (creating, running, pausing, or retargeting requires 0.2.2-rc.1 or newer)",
  },
  scheduleErrStale: {
    zh: "界面已切换会话或连接，这次操作的结果未确认",
    en: "The session or connection changed; this operation's result was not confirmed",
  },
  scheduleErrInvalidPrompt: {
    zh: "名称与指令不能为空，名称最多 120 个字符",
    en: "Name and instruction must not be empty; the name is at most 120 characters",
  },
  scheduleErrInvalidTarget: {
    zh: "投递目标不完整（发往会话时必须选一个会话）",
    en: "The delivery target is incomplete (a conversation must be chosen when delivering to one)",
  },
  scheduleErrTargetArchived: {
    zh: "目标会话已归档，无法投递",
    en: "The target conversation is archived; delivery is not possible",
  },
  scheduleStatusActive: { zh: "启用中", en: "active" },
  commands: { zh: "命令", en: "Commands" },
  commandsEmpty: { zh: "没有可用命令", en: "No commands available" },
  skillTag: { zh: "技能", en: "Skill" },
  uploadFailed: { zh: "上传失败，点击重试", en: "Upload failed — click to retry" },
  uploadFailedReason: { zh: (reason: string) => `${reason}\n点击重试`, en: (reason: string) => `${reason}\nClick to retry` },
  uploadIncomplete: {
    argParts: 2, // 参数形如 `<个数>:<文件名预览>`（文件名里可能含冒号）
    swapArgs: true, // 标记里个数在前，而函数形参是 (names, count)
    zh: (names: string, count: number) => `有 ${count} 个文件没能上传（${names}），本次只发送了就绪的附件`,
    en: (names: string, count: number) => `${count} file(s) could not be uploaded (${names}); only the ready attachments were sent`,
  },
  uploadNoSession: { zh: "还没有连上服务器，附件传不上去", en: "Not connected to the server yet; the attachment cannot be uploaded" },
  /** 接入时没有可用会话：后台未连接（整批拒收，见 controller 的 rejectIntakeWithoutSession）。 */
  attachBackendOffline: {
    zh: "后台未连接，暂时无法添加附件",
    en: "The backend is not connected; attachments cannot be added yet",
  },
  /** 接入时没有可用会话：没有工作目录（整批拒收）。 */
  attachNeedsWorkspace: {
    zh: "请选择工作目录后再添加附件",
    en: "Choose a working directory before adding attachments",
  },
  /** 接入时没有可用会话：其余（建会话失败等）——原因已由原生错误提示说明。 */
  attachSessionUnavailable: {
    zh: "会话尚未就绪，附件未添加",
    en: "The session is not ready; the attachments were not added",
  },
  /**
   * 发送失败的那一行（乐观回显的失败态）。
   *
   * 口径（用户 2026-09-25）：失败**不撤回显示**——那一行留在原地、气泡走错误色，
   * 操作行最左侧给这两个动作，行尾写失败原因。正文不塞回输入框（回填会变成两份：
   * 输入框一份 + 消息流一份），要再发就点这里这颗。
   */
  resend: { zh: "重发", en: "Resend" },
  retract: { zh: "撤回", en: "Retract" },
  /** 宿主发的失败原因：`@sendFailed:<detail>`（detail 里可能有冒号，整段保留）。 */
  sendFailed: {
    zh: (detail: string) => `发送失败：${detail}`,
    en: (detail: string) => `Send failed: ${detail}`,
  },
  /** 连不上后台（内部那套没起来 / 目标不可达），什么都没发出去。 */
  sendNoConnection: { zh: "没有连接到 DSH，消息没有发出去", en: "Not connected to DSH; the message was not sent" },
  /** 拼不出任何内容块（附件表示不出来、又没有正文）。 */
  sendEmpty: { zh: "没有可发送的内容", en: "Nothing to send" },
  /** 会话已经关掉 / 连接断了，始终没收到服务端的确认。 */
  sendUnconfirmed: { zh: "未收到服务端确认，这条可能没有发出去", en: "No confirmation from the server; this may not have been sent" },
  /**
   * 服务端**受理了**这条，但那一轮在把它写进会话记录之前就失败了（真实例子：所选模型
   * 没有对应的思考档位）。它与 `@sendUnconfirmed` 的区别是**已经确证**没落盘：这条
   * 待发消息被那一轮领走、却始终没有成为会话里的用户消息，所以内容一定没发出去。
   *
   * `vscode: true`：没有回显的那条（运行中排队发送 / 子代理会话）没有能承载失败的行，
   * 这句原因是**原生错误提示**里唯一说清「为什么没发出去」的细节（见
   * `controller.reportLostSubmission`）。
   */
  sendNotPersisted: {
    zh: "服务端受理后本轮失败，这条没有写进会话（内容未发出）",
    en: "The turn failed after acceptance, so this was never recorded in the session (not sent)",
    vscode: true,
  },
  mentionFiles: { zh: "文件", en: "Files" },
  mentionSessions: { zh: "对话", en: "Sessions" },
  mentionEmpty: { zh: "没有匹配的文件", en: "No matching files" },
  mentionSessionsEmpty: { zh: "没有匹配的对话", en: "No matching sessions" },
  /**
   * 菜单空着的**第二种理由**：这个窗口还没有工作目录（`workspace.path` 是空串）。
   *
   * 空态下 `/` 与 `@` 的候选都来自服务端的**会话作用域**目录（命令目录按 agent 的
   * 组装、文件候选按 agent 的工作目录），而没有工作目录时不会就地建会话（用户
   * 2026-09-24 口径：菜单不弹目录选择器）。不把原因说出来，用户看到的就是「没有可用
   * 命令」这种误导性的空菜单。选目录的入口在页面上方那一行（`workspaceChoose`）。
   */
  menuNoWorkspace: {
    zh: "未选择工作区，请先选择工作目录",
    en: "No workspace selected — choose a working directory first",
  },
  /**
   * **`/` 命令菜单**底部的键位提示：与 `mentionHint` 只差 `Tab`。
   *
   * 命令候选是一个平铺列表，没有目录概念——照搬 `@` 那份（写着「Tab 进入目录」）
   * 等于提示一件按下去没有作用的动作（用户 2026-09-25 口径）。
   */
  commandHint: { zh: "↑↓ 选择 · Enter 引用 · Esc 取消", en: "↑↓ select · Enter reference · Esc cancel" },
  mentionHint: { zh: "↑↓ 选择 · Enter 引用 · Tab 进入目录 · Esc 取消", en: "↑↓ select · Enter reference · Tab browse folder · Esc cancel" },
  mentionSessionsHint: { zh: "↑↓ 选择 · Enter / Tab 引用 · Esc 取消", en: "↑↓ select · Enter / Tab reference · Esc cancel" },
  mentionParent: { zh: "返回上一层目录", en: "Go to the parent folder" },
  mentionDrill: { zh: "进入目录", en: "Browse folder" },
  mentionDrillKey: { zh: "Tab", en: "Tab" },
  mentionNoCwd: { zh: "（无工作目录）", en: "(no cwd)" },
  /**
   * 正文里 `@` 引用做成链接之后的悬停提示（`webview/mentionLinks.ts` 判种类）。
   *
   * 文件引用**不写**「打开这个文件」：链接本身就是视觉提示，单击即可打开，再复述
   * 一遍动作是噪音。目录与会话保留说明——它们的去向（资源管理器 / 新标签页）
   * 不是从链接外观能猜到的，点之前必须说清。
   */
  folderSystemHint: {
    zh: (modifier: string, alt: string) =>
      `按住 ${modifier} 或 ${alt} 单击在系统资源管理器中打开`,
    en: (modifier: string, alt: string) =>
      `Hold ${modifier} or ${alt} and click to open in the system file manager`,
  },
  mentionOpenSession: { zh: "在新标签页中打开这个会话", en: "Open this session in a new tab" },
  /**
   * 文件链接的本机原件提示（正文锚点 / 行内代码 / 已发出的 `@` 引用共用）。
   * 参数是平台 Alt 标签（macOS `Option`，其余 `Alt`）。
   */
  openRealFileHint: {
    zh: (alt: string) => `按住 ${alt} 单击打开可编辑的本机原件`,
    en: (alt: string) => `Hold ${alt} and click to open the editable local original`,
  },
  /** 清单内文件的正文链接：Ctrl/Cmd 直接用系统默认程序打开本机原件。 */
  openWithDefaultHint: {
    zh: (modifier: string) => `按住 ${modifier} 单击，用系统默认程序打开本机原件`,
    en: (modifier: string) => `Hold ${modifier} and click to open the local original with the default app`,
  },
  openWithConfiguredHint: {
    zh: (modifier: string) => `按住 ${modifier} 单击，按此文件类型的设置打开`,
    en: (modifier: string) => `Hold ${modifier} and click to open using this file type's settings`,
  },
  running: { zh: "深度求索中", en: "Deep diving" },
  /**
   * 运行状态的计时文案；末尾那组点由 `<Ellipsis />` 画（官方 `chat.deepDivingFor`）。
   * 中文「用时」后**不留空格**（「用时12秒」）是用户指定的刻意行为，不是漏对齐官方：
   * 官方 `chat.deepDivingFor` 那里有空格，不要再照着补回去。
   */
  runningElapsed: {
    zh: (duration: string) => `深度求索中，用时${duration}`,
    en: (duration: string) => `Deep diving for ${duration}`,
  },
  queued: { zh: "待发送 {n} 条", en: "{n} queued" },
  queueResume: { zh: "继续发送队列", en: "Resume queue" },
  queueRemove: { zh: "取消这条消息", en: "Remove this message" },
  queueEdit: { zh: "取回重新编辑", en: "Take back to edit" },
  queueMediaOnly: { zh: "（附件）", en: "(attachment)" },
  /**
   * 队列行行首的「这条带附件」标记（用户 2026-09-25 口径）。
   *
   * 队列行只显示正文，带图片 / 文件的那条光看文字看不出来；方括号照用户给的形态。
   */
  queueHasAttachment: { zh: "[含附件]", en: "[with attachments]" },
  runningHint: { zh: "按 ESC 可中止", en: "Press ESC to stop" },
  runningHintQueue: { zh: "按 ESC 可中止并发出排队消息", en: "Press ESC to stop and send the queued message" },

  thinking: { zh: "思考", en: "Thinking" },
  diffTruncated: { zh: "… 内容过长，已截断", en: "… truncated" },

  injectedSystemPrompt: { zh: "系统提示词", en: "System prompt" },
  injectedRuntimeContext: { zh: "运行时上下文", en: "Runtime context" },
  injectedAgentInstructions: { zh: "项目指令", en: "Workspace instructions" },
  injectedSkillCatalog: { zh: "技能目录", en: "Skill catalog" },
  injectedContext: { zh: "上下文注入", en: "Context injection" },
  injectedRecall: { zh: "跨会话召回", en: "Session recall" },
  injectedChars: { zh: (chars: string) => `${chars} 字符`, en: (chars: string) => `${chars} chars` },

  approvalTitle: { zh: "需要你的许可", en: "Permission required" },
  allow: { zh: "允许", en: "Allow" },
  allowAlways: { zh: "始终允许", en: "Always allow" },
  reject: { zh: "拒绝", en: "Reject" },
  callId: { zh: (id: string) => `调用标识：${id}`, en: (id: string) => `Call ID: ${id}` },
  questionHead: { zh: "问题", en: "Question" },
  questionPlaceholder: { zh: "或直接输入回答…", en: "Or type your own answer…" },
  submit: { zh: "提交", en: "Submit" },
  questionStep: { zh: (index: number, total: number) => `第 ${index} / ${total} 题`, en: (index: number, total: number) => `Question ${index} of ${total}` },
  questionPrev: { zh: "上一题", en: "Previous" },
  questionNext: { zh: "下一题", en: "Next" },
  questionAnswered: {
    zh: (count: number) => `已作答 ${count} 题`,
    en: (count: number) => (count === 1 ? "1 question answered" : `${count} questions answered`),
  },
  questionPartial: {
    zh: (answered: number, total: number) => `${answered}/${total} 已回答`,
    en: (answered: number, total: number) => `${answered}/${total} answered`,
  },
  questionCancelled: {
    zh: (count: number) => `已取消 ${count} 题`,
    en: (count: number) => (count === 1 ? "1 question withdrawn" : `${count} questions withdrawn`),
  },
  questionCustomTitle: { zh: "自定义回答", en: "Custom answer" },
  questionCustomAria: { zh: "自定义回答（选中后其它选项会被取消）", en: "Custom answer (selecting it clears the other options)" },
  // 问卷记录复制载荷里的两段（官方 `reply.answerLabel` / `reply.skipped` 逐字）：
  // 「回答：」自带全角冒号，英文「Answer: 」自带半角冒号加空格，拼串时不要再补
  questionAnswerLabel: { zh: "回答：", en: "Answer: " },
  questionAnswerSkipped: { zh: "已跳过", en: "Skipped" },
  // 官方 `nav.cancel` 逐字：关掉整份还没答的问卷（官方 `QuestionComposer` 头部的 ✕），
  // 不是「跳过某道题」——服务端收到的是 `ASK_CANCELLED` 拒绝，等待方据此收场
  questionDismissAll: { zh: "放弃整组问题", en: "Dismiss all questions" },
  planReviewHeader: { zh: "计划待审", en: "Plan review" },
  planReviewApprove: { zh: "确认执行", en: "Approve" },
  planReviewDecline: { zh: "拒绝", en: "Refuse" },
  planReviewDiscuss: { zh: "去聊天里说", en: "Chat about it" },
  // 授权卡（`intent.kind === "approval"`，Computer Use 的应用 / 系统输入）：
  // 动作 label 由服务端逐字给出（回给服务端的就是它），这几条只是卡片自己的固定文案。
  // 官方 `ui-approval` 的 `waiting` / `rememberChoice*` 与 `cua` 的
  // `approvalRisks*` 标题、前两段逐字对齐（见 `dsh-client-ui-approval/src/client/locales.ts`
  // 与 `cua/src/client/locales.ts`）。风险说明最后一句是扩展语境改写：官方引导去
  // DeepSeek Harness 点停止按钮，这里会话和停止入口都在扩展内，要指向本扩展。
  approvalQuestionAria: { zh: "操作授权", en: "Permission request" },
  approvalQuestionWaiting: { zh: "等待授权", en: "Waiting for approval" },
  approvalRejectAlways: { zh: "始终拒绝", en: "Always deny" },
  approvalRememberAllowOnly: { zh: "仅记住允许决定", en: "Remember only if allowed" },
  approvalRemember: { zh: "记住我的选择", en: "Remember my choice" },
  approvalRememberForApp: { zh: "记住对此应用的选择", en: "Remember my choice for this app" },
  approvalRiskLabel: { zh: "风险提示", en: "Risks" },
  approvalRiskTitle: { zh: "自动电脑操作风险提示", en: "Computer use risks" },
  approvalRiskNotice: {
    zh: "智能体只能访问你已授权的应用，并可在后台读取应用内容、操作应用。\n\n网络游戏、即时通讯等应用可能对自动化操作有所限制。违反相关规则可能导致你在该应用中的账号被暂停使用或封禁。\n\n请自行承担使用风险。如需停止自动化操作，可随时点击本扩展中的停止按钮，或运行命令“DSH: 停止生成”。",
    en: "The agent can access only apps you approve, and can read and control them in the background.\n\nOnline games, messaging apps, and other apps may restrict automation. Violating their rules could result in your account with that app being suspended or banned.\n\nProceed at your own risk. To stop automated control at any time, click the stop button in this extension or run the “DSH: Stop Generating” command.",
  },

  copy: { zh: "复制", en: "Copy" },
  voiceInput: { zh: "开始录音", en: "Start recording" },
  voiceInputCloud: { zh: "开始录音（使用云端识别）", en: "Start recording (cloud transcription)" },
  voiceUnavailable: { zh: "语音识别尚未就绪。请检查 DSH 中的语音输入设置。", en: "Speech recognition is not ready. Check the voice input settings in DSH." },
  voiceStop: { zh: "停止并识别", en: "Stop and transcribe" },
  voiceCancel: { zh: "取消语音输入", en: "Cancel voice input" },
  voiceStarting: { zh: "正在打开麦克风…", en: "Opening microphone…" },
  voiceCapturing: { zh: "正在录音…", en: "Recording…" },
  voiceWorking: { zh: "正在识别…", en: "Transcribing…" },
  voiceWorkingCloud: { zh: "正在云端识别…", en: "Transcribing in the cloud…" },
  voiceEmpty: { zh: "未识别到语音。", en: "No speech was recognized." },
  voiceSelectionChanged: { zh: "语音识别设置已更改。请重新开始录音。", en: "Speech recognition settings changed. Start recording again." },
  voiceDraftConflict: { zh: "未自动插入转写。请检查草稿和选区。", en: "The transcript was not inserted automatically. Check the draft and selection." },
  voiceInsertResult: { zh: "插入识别结果", en: "Insert transcript" },
  voiceDiscardResult: { zh: "丢弃识别结果", en: "Discard transcript" },
  voiceFailed: { zh: "识别失败。请检查 DSH 的语音输入设置。", en: "Could not transcribe audio. Check the voice input settings in DSH." },
  voiceCaptureFailed: { zh: "无法录音。请检查系统默认麦克风和访问权限。", en: "Could not record audio. Check the system default microphone and its permissions." },
  voiceLocalUnavailable: { zh: "找不到本机录音组件。macOS 和 Linux 需要在 PATH 中提供 FFmpeg。", en: "The local recorder is unavailable. On macOS and Linux, FFmpeg must be on PATH." },
  voiceBusy: { zh: "另一个聊天视图正在录音。", en: "Another chat view is recording." },
  readAloud: { zh: "朗读回复", en: "Read reply aloud" },
  readAloudUnavailable: { zh: "朗读服务尚未就绪。请检查 DSH 中的朗读设置。", en: "Read-aloud is not ready. Check the read-aloud settings in DSH." },
  readAloudStop: { zh: "停止朗读", en: "Stop reading aloud" },
  readAloudFailed: { zh: "无法朗读这条回复。", en: "Could not read this reply aloud." },
  reasoningOriginal: { zh: "查看原文", en: "Show original" },
  reasoningTranslation: { zh: "查看译文", en: "Show translation" },
  reasoningTranslating: { zh: "正在翻译…", en: "Translating…" },
  reasoningTranslationFailed: { zh: "翻译失败，已显示原文。", en: "Translation failed. Showing the original." },
  reasoningTranslationRetry: { zh: "重试翻译", en: "Retry translation" },
  copied: { zh: "已复制到剪贴板", en: "Copied to clipboard" },
  // 会话正文右键菜单的两条（自绘，见 `webview/contextMenu.ts`）
  quoteSelection: { zh: "引用", en: "Quote" },
  // 复制图片失败：跨域图污染画布、剪贴板被占、浏览器不给写——都在界面里判，宿主不知情
  imageCopyFailed: { zh: "复制图片失败", en: "Could not copy the image" },
  // 图片右键菜单的「保存」与它的失败提示（成功不提示：路径是用户自己选的）
  imageSave: { zh: "保存", en: "Save" },
  // 原图浮层右键菜单的「复原」：缩放与拖动之后回到适配视口、居中的状态
  imageReset: { zh: "复原", en: "Reset" },
  imageSaveFailed: { zh: "保存图片失败", en: "Could not save the image" },
  stopped: { zh: "已停止", en: "Stopped" },

  connecting: { zh: "正在连接…", en: "Connecting…" },
  connectionFailed: { zh: "无法连接 DSH 服务器", en: "Cannot reach the DSH server" },
  startInternal: { zh: "启动内部 DSH", en: "Start internal DSH" },
  connectInternal: { zh: "连接内部 DSH", en: "Connect to internal DSH" },
  connectExternal: { zh: "连接外部 DSH", en: "Connect to external DSH" },
  startDesktop: { zh: "启动 DSH 桌面端", en: "Start the DSH desktop app" },
  connectDesktop: { zh: "连接 DSH 桌面端", en: "Connect to the DSH desktop app" },
  restartInternal: { zh: "重启内部 DSH", en: "Restart internal DSH" },
  unresponsiveInternal: {
    zh: "内部 DSH 没有响应。可等待恢复或重启内部 DSH。重启将中断所有窗口中正在运行的任务。",
    en: "Internal DSH is not responding. Wait for recovery or restart it. Restarting interrupts running tasks in all windows.",
  },
  unresponsiveDesktop: {
    zh: "DSH 桌面端没有响应。可等待恢复，或完全退出桌面端后重新打开。",
    en: "The DSH desktop app is not responding. Wait for it to recover, or quit the app completely and reopen it.",
  },
  unresponsiveServer: {
    zh: "DSH 服务没有响应，恢复后会自动继续",
    en: "The DSH server is not responding; it will continue automatically once it recovers",
  },
  externalDisabledHint: { zh: "dshChat.url 为空或指向内部 DSH", en: "dshChat.url is empty or points to internal DSH" },
  startingInternal: { zh: "正在启动内部 DSH…", en: "Starting the internal DSH…" },
  connectingInternal: { zh: "正在连接内部 DSH…", en: "Connecting to the internal DSH…" },
  connectingExternal: {
    zh: (baseUrl: string) => `正在连接外部 DSH（${baseUrl}）…`,
    en: (baseUrl: string) => `Connecting to the external DSH (${baseUrl})…`,
  },
  startingDesktop: { zh: "正在启动 DSH 桌面端…", en: "Starting the DSH desktop app…" },
  connectingDesktop: { zh: "正在连接 DSH 桌面端…", en: "Connecting to the DSH desktop app…" },
  stopReconnect: { zh: "停止连接", en: "Stop connecting" },
  showLogs: { zh: "查看日志", en: "Show logs" },
  /** 聊天页「更多操作」菜单与特殊配置入口。 */
  moreActions: { zh: "更多操作", en: "More Actions" },
  extensionSettings: { zh: "扩展设置", en: "Extension Settings" },
  // ---- DSH 控制面板（独立编辑器标签页，文案键与 src/webview/texts.ts 的 Texts 对应）----
  controlPanel: { zh: "DSH 控制面板", en: "DSH Control Panel" },
  controlPanelSubtitle: { zh: "连接、服务与共享设置", en: "Connection, services, and shared settings" },
  controlPanelRefresh: { zh: "刷新", en: "Refresh" },
  controlPanelRefreshing: { zh: "正在刷新…", en: "Refreshing…" },
  controlPanelRefreshHint: {
    zh: "重新检测当前连接与各项服务，不启动、不切换、不接管任何连接。",
    en: "Re-check the current connection and services without starting, switching, or taking over any connection.",
  },
  controlPanelSectionConnection: { zh: "当前连接", en: "Current connection" },
  controlPanelSectionServices: { zh: "服务", en: "Services" },
  controlPanelSectionSettings: { zh: "共享设置", en: "Shared settings" },
  controlPanelSectionDiagnostics: { zh: "诊断", en: "Diagnostics" },
  controlPanelLoading: { zh: "正在读取控制面板状态…", en: "Loading the control panel state…" },
  controlPanelConnectionConnected: { zh: "已连接", en: "Connected" },
  controlPanelConnectionConnecting: { zh: "正在连接", en: "Connecting" },
  controlPanelConnectionStopped: { zh: "未连接", en: "Not connected" },
  controlPanelConnectionError: { zh: "连接失败", en: "Connection failed" },
  controlPanelTargetInternal: { zh: "内部 DSH", en: "Internal DSH" },
  controlPanelTargetExternal: { zh: "外部 DSH", en: "External DSH" },
  controlPanelTargetDesktop: { zh: "DSH 桌面端", en: "DSH desktop app" },
  controlPanelTargetNone: { zh: "尚未选择", en: "Not selected" },
  controlPanelActualAddress: { zh: "实际地址", en: "Actual address" },
  controlPanelNoActualAddress: { zh: "尚无实际连接地址", en: "No active connection address" },
  controlPanelDetail: { zh: "详情", en: "Details" },
  controlPanelUnresponsive: { zh: "服务无响应", en: "Service not responding" },
  controlPanelBusy: { zh: "操作进行中", en: "Operation in progress" },
  controlPanelOpenInBrowser: { zh: "在浏览器中打开", en: "Open in browser" },
  controlPanelDisconnect: { zh: "断开此窗口", en: "Disconnect this window" },
  controlPanelDisconnectHint: {
    zh: "只断开当前窗口，不影响其他窗口或后台服务。",
    en: "Disconnects only this window. Other windows and background services are not affected.",
  },
  controlPanelStartAndConnect: { zh: "启动并连接", en: "Start and connect" },
  controlPanelSwitchHere: { zh: "切换至此服务", en: "Switch to this service" },
  controlPanelConnectInternal: { zh: "连接内部 DSH", en: "Connect to internal DSH" },
  controlPanelStopInternal: { zh: "停止内部 DSH", en: "Stop internal DSH" },
  controlPanelRestartInternal: { zh: "重启内部 DSH", en: "Restart internal DSH" },
  controlPanelConnectExternal: { zh: "连接外部 DSH", en: "Connect to external DSH" },
  controlPanelReconnectExternal: { zh: "重新连接外部 DSH", en: "Reconnect to external DSH" },
  controlPanelReconnectInternal: { zh: "重新连接内部 DSH", en: "Reconnect to internal DSH" },
  controlPanelSetToken: { zh: "设置令牌", en: "Set token" },
  controlPanelConnectDesktop: { zh: "连接桌面端", en: "Connect to desktop app" },
  controlPanelOpenDesktopButton: { zh: "打开桌面端", en: "Open desktop app" },
  controlPanelReconnectDesktop: { zh: "重新连接桌面端", en: "Reconnect to desktop app" },
  controlPanelUnconfigured: { zh: "未配置", en: "Not configured" },
  controlPanelNotRunning: { zh: "未运行", en: "Not running" },
  controlPanelRunning: { zh: "运行中", en: "Running" },
  controlPanelChecking: { zh: "检测中", en: "Checking" },
  controlPanelOccupied: { zh: "内部占用", en: "Used by internal DSH" },
  controlPanelUnreachable: { zh: "不可达", en: "Unreachable" },
  controlPanelAvailable: { zh: "可用", en: "Available" },
  controlPanelNeedsAuth: { zh: "需要认证", en: "Authentication required" },
  controlPanelConnected: { zh: "已连接", en: "Connected" },
  controlPanelCurrentTarget: { zh: "当前连接", en: "Current connection" },
  controlPanelControlled: { zh: "本窗口可控制", en: "Controlled by this window" },
  controlPanelInternalDescription: {
    zh: "由本扩展启动和管理的后台服务。停止与重启会影响共享同一后台的所有窗口。",
    en: "Background service started and managed by this extension. Stopping or restarting affects every window sharing it.",
  },
  controlPanelExternalDescription: {
    zh: "由 dshChat.url 指向的现有服务；本扩展不启动或停止它。",
    en: "An existing service at dshChat.url. This extension never starts or stops it.",
  },
  controlPanelDesktopDescription: {
    zh: "连接桌面端内置的服务。扩展不会关闭桌面端进程。",
    en: "Attaches to the service built into the desktop app. The extension never closes the desktop process.",
  },
  controlPanelInternalRunningHint: { zh: "内部 DSH 正在运行。", en: "Internal DSH is running." },
  controlPanelInternalNotRunningHint: { zh: "内部 DSH 未在运行，可启动并连接。", en: "Internal DSH is not running. You can start it and connect." },
  controlPanelInternalNotConfiguredHint: {
    zh: "在共享设置中填写启动命令后启用内部 DSH。",
    en: "Set a launch command in Shared settings to enable internal DSH.",
  },
  controlPanelInternalNoControlHint: {
    zh: "只有本窗口持有活的内部控制连接时，才能停止或重启内部 DSH。",
    en: "Stopping or restarting internal DSH requires a live internal control connection from this window.",
  },
  controlPanelExternalNotConfiguredHint: {
    zh: "在共享设置中填写外部地址后启用外部 DSH。",
    en: "Set an external address in Shared settings to enable external DSH.",
  },
  controlPanelExternalCheckingHint: { zh: "正在检查外部地址…", en: "Checking the external address…" },
  controlPanelExternalOccupiedHint: {
    zh: "该地址正由内部 DSH 使用，不会把内部服务当作外部服务连接。",
    en: "This address is currently used by internal DSH. It will not be treated as an external service.",
  },
  controlPanelExternalUnreachableHint: { zh: "当前无法访问该地址，仍可尝试连接。", en: "The address is currently unreachable. You can still try to connect." },
  controlPanelExternalAvailableHint: { zh: "该地址可以访问，当前窗口尚未连接。", en: "The address is reachable, and this window is not connected to it." },
  controlPanelExternalNeedsAuthHint: { zh: "服务要求访问令牌，请先设置令牌。", en: "The service requires an access token. Set a token first." },
  controlPanelExternalConnectedHint: { zh: "当前窗口已连接到该外部服务。", en: "This window is connected to this external service." },
  controlPanelDesktopNotConfiguredHint: {
    zh: "在共享设置中填写桌面端可执行文件或应用包路径后启用。",
    en: "Set the desktop app executable or app bundle path in Shared settings to enable it.",
  },
  controlPanelDesktopConnectedHint: { zh: "当前窗口已连接到桌面端内置服务。", en: "This window is connected to the desktop app's built-in service." },
  controlPanelDesktopRunningHint: { zh: "桌面端正在运行，可连接其内置服务。", en: "The desktop app is running. You can attach to its built-in service." },
  controlPanelDesktopNotRunningHint: { zh: "桌面端未在运行，可启动并连接。", en: "The desktop app is not running. You can start it and connect." },
  controlPanelConfiguredAddress: { zh: "配置地址", en: "Configured address" },
  controlPanelConfiguredExecutable: { zh: "配置的可执行文件", en: "Configured executable" },
  controlPanelNotSet: { zh: "未填写", en: "Not set" },
  controlPanelStopNeedsControl: {
    zh: "只有本窗口持有活的内部控制连接时，才能停止或重启内部 DSH。",
    en: "Only a window with a live internal control connection from this window can stop or restart internal DSH.",
  },
  controlPanelSettingsIntro: {
    zh: "这些是 dshChat 扩展的原生设置，与 VS Code 设置页修改的是同一份。保存后不会重载窗口，也不会打断已有连接或自动启停、切换服务。",
    en: "These are native dshChat settings, shared with the VS Code Settings editor. Saving never reloads the window, interrupts existing connections, or starts, stops, or switches services.",
  },
  controlPanelSettingsWindowNote: {
    zh: "标记为“窗口”的设置只作用于当前窗口；标记为“机器”的设置作用于整个扩展宿主。",
    en: "Settings marked Window apply only to this window. Settings marked Machine apply to the whole extension host.",
  },
  controlPanelSettingsRemoteNote: {
    zh: "当前是远程窗口：机器设置写入远程机器，并由远程的扩展宿主使用。",
    en: "This is a remote window: machine settings are written on and used by the remote machine.",
  },
  controlPanelSettingAutoConnect: { zh: "自动连接（此窗口）", en: "Auto-connect (this window)" },
  controlPanelSettingAutoConnectDesc: {
    zh: "控制本窗口启动时是否自动连接一次。修改只更新自动连接许可，不会触发启动、切换或接管。",
    en: "Controls whether this window connects automatically once at startup. Changes only update the auto-connect permission and never trigger a start, switch, or takeover.",
  },
  controlPanelSettingCommand: { zh: "内部启动命令", en: "Internal launch command" },
  controlPanelSettingCommandDesc: {
    zh: "输入单行命令，保存时去除首尾空白。扩展不追加参数。留空表示不使用内部 DSH。下次启动内部 DSH 时生效。",
    en: "Enter a single line. Saving trims surrounding whitespace. The extension adds no arguments. Leave empty to disable internal DSH. Takes effect the next time internal DSH starts.",
  },
  controlPanelSettingCommandMultiline: {
    zh: "当前命令包含多行。请在 VS Code 原生设置中查看或修改，保存其他设置不会更改此命令。",
    en: "The current command spans multiple lines. View or edit it in VS Code Settings. Saving other settings leaves this command unchanged.",
  },
  controlPanelSettingUrl: { zh: "外部地址", en: "External address" },
  controlPanelSettingUrlDesc: {
    zh: "外部 DSH 的 HTTP(S) 直连根地址，例如 http://127.0.0.1:3080。只填根地址，不要粘贴登录链接或令牌。留空表示不连接外部 DSH。下次连接外部 DSH 时生效。",
    en: "HTTP(S) root address of the external DSH service, for example http://127.0.0.1:3080. Enter only the root address, not a sign-in link or token. Leave empty to disable external DSH. Takes effect the next time external DSH is connected.",
  },
  controlPanelSettingDesktopExecutable: { zh: "桌面端可执行文件", en: "Desktop app executable" },
  controlPanelSettingDesktopExecutableDesc: {
    zh: "DSH 桌面端可执行文件或应用包的路径；在 macOS 上也可以填写应用名。留空表示不接入桌面端。下次启动或连接桌面端时生效。",
    en: "Path to the DSH desktop app executable or app bundle; on macOS, an app name also works. Leave empty to disable desktop attachment. Takes effect the next time the desktop app is started or connected.",
  },
  controlPanelSettingIdle: { zh: "内部后台空闲等待（秒）", en: "Internal background idle wait (seconds)" },
  controlPanelSettingIdleDesc: {
    zh: "最后一条控制连接关闭后，内部后台等待多久自动退出。范围 5–600，建议不小于 10。由内部守护进程热读取，立即生效。",
    en: "How long the internal background waits before exiting after its last control connection closes. Range 5–600; at least 10 is recommended. Read live by the internal supervisor, so it takes effect immediately.",
  },
  controlPanelSettingInternalCa: { zh: "内部 CA 证书文件", en: "Internal CA certificate file" },
  controlPanelSettingInternalCaDesc: {
    zh: "仅为内部 DSH 额外信任的 PEM CA 证书绝对路径，不要填写私钥。留空使用默认信任。下次连接内部 DSH 时生效。",
    en: "Absolute path to a PEM CA certificate trusted only for internal DSH. Do not enter a private key. Leave empty for default trust. Takes effect the next time internal DSH is connected.",
  },
  controlPanelSettingExternalCa: { zh: "外部 CA 证书文件", en: "External CA certificate file" },
  controlPanelSettingExternalCaDesc: {
    zh: "仅为外部 DSH 额外信任的 PEM CA 证书绝对路径，不要填写私钥。留空使用默认信任。下次连接外部 DSH 时生效。",
    en: "Absolute path to a PEM CA certificate trusted only for external DSH. Do not enter a private key. Leave empty for default trust. Takes effect the next time external DSH is connected.",
  },
  controlPanelSettingTrustSystem: { zh: "信任系统证书库", en: "Trust the system certificate store" },
  controlPanelSettingTrustSystemDesc: {
    zh: "校验 HTTPS/WSS 服务器证书时，同时信任扩展宿主操作系统证书库中的 CA。关闭后只使用运行时内置 CA 与对应目标配置的 CA 文件。下次连接时生效。",
    en: "When verifying HTTPS/WSS server certificates, also trust CAs in the extension host's system certificate store. When off, only the runtime's built-in CAs and the CA files configured for the target are used. Takes effect on the next connection.",
  },
  controlPanelScopeWindow: { zh: "窗口", en: "Window" },
  controlPanelScopeMachine: { zh: "机器", en: "Machine" },
  controlPanelPending: { zh: "待生效", en: "Pending" },
  controlPanelUnsaved: { zh: "未保存", en: "Unsaved" },
  controlPanelSave: { zh: "保存设置", en: "Save settings" },
  controlPanelSaving: { zh: "正在保存…", en: "Saving…" },
  controlPanelDiscard: { zh: "放弃更改", en: "Discard changes" },
  controlPanelSettingsSaved: { zh: "设置已保存。", en: "Settings saved." },
  controlPanelExternalChanged: {
    zh: "设置已在其他位置更新；未保存的编辑已保留。",
    en: "Settings changed elsewhere; your unsaved edits were kept.",
  },
  controlPanelLoadLatest: { zh: "载入最新设置", en: "Load latest settings" },
  controlPanelSettingInvalidIdle: { zh: "请输入 5 到 600 之间的整数。", en: "Enter a whole number from 5 to 600." },
  controlPanelSettingInvalidLine: { zh: "不能包含换行符。", en: "Must not contain line breaks." },
  controlPanelSettingInvalidType: { zh: "设置值类型无效。", en: "The setting value has an invalid type." },
  controlPanelSettingSaveFailed: { zh: "保存失败，请重试。", en: "Could not save. Try again." },
  controlPanelSettingUnavailable: { zh: "当前环境不允许修改该设置。", en: "This setting cannot be changed in the current environment." },
  controlPanelSettingInvalid: { zh: "设置值无效。", en: "The setting value is invalid." },
  controlPanelPendingCommandHint: {
    zh: "新命令在下次启动内部 DSH 时生效：先断开当前内部连接，再重新连接内部 DSH。",
    en: "The new command takes effect the next time internal DSH starts: disconnect the current internal connection, then connect to internal DSH again.",
  },
  controlPanelPendingSwitchHint: {
    zh: "切换前会尽可能预检；有任务运行时先确认，出错时保留原连接。",
    en: "Switching is checked first where possible; running tasks require confirmation, and a failure keeps the current connection.",
  },
  controlPanelApplyPending: { zh: "应用：", en: "Apply:" },
  controlPanelOpenNativeSettings: { zh: "在 VS Code 设置中编辑", en: "Edit in VS Code Settings" },
  controlPanelDirtyCount: {
    zh: (count: number) => `${count} 项未保存`,
    en: (count: number) => `${count} unsaved`,
  },
  controlPanelDiagnosticsIntro: {
    zh: "用于排查连接问题，不包含访问令牌。",
    en: "For troubleshooting connections. Access tokens are not included.",
  },
  controlPanelCopyDiagnostics: { zh: "复制诊断", en: "Copy diagnostics" },
  controlPanelDiagnosticsCopied: { zh: "已复制诊断信息。", en: "Diagnostics copied." },
  controlPanelDiagnosticsCopyFailed: { zh: "复制失败。", en: "Copy failed." },
  controlPanelViewLogs: { zh: "查看日志", en: "View logs" },
  controlPanelDiagServerState: { zh: "服务器状态", en: "Server state" },
  controlPanelDiagTarget: { zh: "连接目标", en: "Connection target" },
  controlPanelDiagActualAddress: { zh: "实际地址", en: "Actual address" },
  controlPanelDiagOwnership: { zh: "服务归属", en: "Service ownership" },
  controlPanelDiagHostCount: { zh: "共享窗口数", en: "Shared windows" },
  controlPanelDiagDetail: { zh: "详情", en: "Details" },
  controlPanelDiagProcesses: { zh: "服务进程", en: "Server processes" },
  controlPanelDiagRendezvous: { zh: "守护进程目录", en: "Supervisor directory" },
  controlPanelDiagSupervisorLog: { zh: "守护进程日志", en: "Supervisor log" },
  controlPanelDiagExtensionLog: { zh: "扩展日志", en: "Extension log" },
  controlPanelDiagLogTail: { zh: "日志尾部", en: "Log tail" },
  controlPanelDiagEmpty: { zh: "暂无诊断信息。", en: "No diagnostics available yet." },
  controlPanelOwnershipSelf: { zh: "本窗口启动的内部 DSH", en: "Internal DSH started by this window" },
  controlPanelOwnershipPeer: { zh: "其他窗口启动的共享内部 DSH", en: "Shared internal DSH started by another window" },
  controlPanelOwnershipExternal: { zh: "外部 DSH（由 dshChat.url 提供服务）", en: "External DSH (served at dshChat.url)" },
  controlPanelOwnershipDesktop: { zh: "DSH 桌面端内置服务", en: "DSH desktop app's built-in service" },
  controlPanelOwnershipUnknown: { zh: "尚未确定", en: "Not determined" },
  controlPanelHostCount: {
    zh: (count: number) => `共 ${count} 个窗口`,
    en: (count: number) => `${count} window${count === 1 ? "" : "s"}`,
  },
  controlPanelDiagProcessSupervisor: {
    zh: (pid: number) => `守护进程 ${pid}`,
    en: (pid: number) => `supervisor ${pid}`,
  },
  controlPanelDiagProcessServer: {
    zh: (pid: number) => `dsh ${pid}`,
    en: (pid: number) => `dsh ${pid}`,
  },
  controlPanelDiagProcessSeparator: { zh: " · ", en: " · " },
  controlPanelDiagNone: { zh: "无", en: "None" },
  statusInternalRunning: { zh: "内部 DSH：运行中", en: "Internal DSH: running" },
  statusInternalNotRunning: { zh: "内部 DSH：未运行", en: "Internal DSH: not running" },
  // 内部那一轴不存在（`dshChat.command` 留空）：与外部那半句的「未配置」同口径。
  // 它是**界面文案**（`connectViewOf` 直接读词典），不是宿主发的 `@key` 标记，
  // 所以不进 `i18n.test.ts` 的 HOST_MARKERS（对照 `statusInternalRunning`）
  statusInternalUnconfigured: { zh: "内部 DSH：未配置", en: "Internal DSH: not configured" },
  statusExternalReachable: { zh: "外部 DSH：可达", en: "External DSH: reachable" },
  statusExternalUnreachable: { zh: "外部 DSH：不可达", en: "External DSH: unreachable" },
  statusExternalUnconfigured: { zh: "外部 DSH：未启用", en: "External DSH: disabled" },
  statusSeparator: { zh: " · ", en: " · " },
  enterToken: { zh: "输入令牌", en: "Enter token" },
  authNeedsToken: {
    // vscode: 同一条也会经 reportError 进 VS Code 原生通知（下列英文即 l10n 的 key）
    vscode: true,
    zh: "外部 DSH 服务器需要访问令牌：请点「输入令牌」填入 dsh web 启动时打印的 token（或命令面板「DSH: 输入访问令牌」）。",
    en: "The external DSH server requires an access token: click “Enter token” and paste the token printed by dsh web (or run “DSH: Enter Access Token” from the Command Palette).",
  },
  authUnavailable: {
    vscode: true,
    zh: "DSH 登录服务暂时不可用（HTTP 503）。",
    en: "DSH sign-in is temporarily unavailable (HTTP 503).",
  },
  authTokenRejected: {
    vscode: true,
    zh: "服务器要求授权，且自动获取的令牌未被接受。请用命令面板「DSH: 重启内部 DSH」重启它。",
    en: "The server requires authentication and the token obtained automatically was rejected. Restart it with “DSH: Restart Internal DSH” from the Command Palette.",
  },
  connectionLost: { zh: "与服务器的连接已断开，正在重连…", en: "Lost the connection to the server; reconnecting…" },
  /**
   * 发起「重启内部 DSH」的窗口自己的等待文案（**只进连接条**）。
   *
   * 它不能复用 `connectionLost`：这个窗口的断线是自己造成的，说“连接已断开、正在重连”
   * 与事实不符；而旁观窗口确实是被动掉线，仍走 `connectionLost`。两条文案互斥。
   */
  restartingInternal: { zh: "正在重启内部 DSH…", en: "Restarting the internal DSH…" },
  serverSpawnFailed: {
    vscode: true,
    // 界面用 `fill()` 的具名占位符，VS Code 的 l10n 用位置占位符 `{0}`
    l10n: "Could not start the dsh process: {0}",
    zh: (detail: string) => `启动 dsh 进程失败：${detail}`,
    en: (detail: string) => `Could not start the dsh process: ${detail}`,
  },
  serverNotReady: {
    vscode: true,
    zh: "后台没有就绪（会合文件里还没有地址或令牌）。可点「重启内部 DSH」重试，或用「查看日志」看原因。",
    en: "The background server did not become ready (the rendezvous file has no address or token yet). Try “Restart Internal DSH”, or check the logs.",
  },
  serverUnreachable: {
    vscode: true,
    l10n: "Cannot reach the DSH server at {0} yet (retrying until it answers or you stop connecting). Make sure dsh web is running there.",
    zh: (baseUrl: string) => `连不上 ${baseUrl}（会一直重试，可点「停止连接」）。请确认该地址上运行着 dsh web。`,
    en: (baseUrl: string) =>
      `Cannot reach the DSH server at ${baseUrl} yet (retrying until it answers or you stop connecting). Make sure dsh web is running there.`,
  },
  // 桌面端那一支的失败说明（**只进连接条**：`describeError` 的这几种不经过 reportError，
  // 所以没有 vscode / l10n 那一层）。它们都属"要用户动作"：不自动重试。
  desktopCredentialMissing: {
    zh: "读不到 DSH 的本地凭据（DSH 主目录里没有浏览器会话密钥），无法接上桌面端服务。让桌面端或 dsh web 启动过一次就会生成这份凭据。",
    en: "Cannot read the local DSH credential (the DSH home has no browser-session secret), so the desktop app's service cannot be attached. Starting the desktop app or dsh web once creates it.",
  },
  desktopCredentialRejected: {
    zh: "DSH 桌面端拒绝了本扩展签发的会话凭据。通常是桌面端与本扩展解析到的 DSH 主目录不是同一个。",
    en: "The DSH desktop app rejected the session credential this extension signed. This usually means the desktop app and this extension resolve different DSH home directories.",
  },
  desktopSpawnFailed: {
    zh: (detail: string) => `启动 DSH 桌面端失败：${detail}`,
    en: (detail: string) => `Could not start the DSH desktop app: ${detail}`,
  },
  desktopNotReady: {
    zh: "已启动 DSH 桌面端，但没等到它的内置服务就绪。请确认桌面端确实起来了，再用「连接 DSH 桌面端」重试。",
    en: "The DSH desktop app was started but its built-in service did not become ready. Check that the app is running, then try “Connect to the DSH desktop app” again.",
  },
  /**
   * 拉起的桌面端进程**刚启动就退出**（而且当时没有任何桌面端宿主进程在跑）。
   *
   * 参数是退出码；被信号杀死时宿主不带参数，文案自动省掉那一段。
   */
  desktopExited: {
    zh: (code: string) =>
      code
        ? `DSH 桌面端进程刚启动就退出了（退出码 ${code}），没等到它的内置服务。请确认 dshChat.desktopExecutable 指向的程序能手动启动。`
        : "DSH 桌面端进程刚启动就退出了，没等到它的内置服务。请确认 dshChat.desktopExecutable 指向的程序能手动启动。",
    en: (code: string) =>
      code
        ? `The DSH desktop process exited right after launch (exit code ${code}) and its built-in service never became ready. Check that the program at dshChat.desktopExecutable starts on its own.`
        : "The DSH desktop process exited right after launch and its built-in service never became ready. Check that the program at dshChat.desktopExecutable starts on its own.",
  },
  serverLogTail: {
    vscode: true,
    l10n: "Log tail:\n{0}",
    zh: (tail: string) => `日志尾部：\n${tail}`,
    en: (tail: string) => `Log tail:\n${tail}`,
  },
  // TLS 证书校验失败：连接条与 VS Code 原生通知都要能说明原因并给出下一步动作。
  // 每条对应一个独立的失败类别，均为无参数单行；命中后不再自动重试。
  tlsCaFile: {
    vscode: true,
    zh: "无法读取或解析已配置的 CA 证书（dshChat.internalCaFile 或 dshChat.externalCaFile）。请将对应设置填写为扩展宿主上可读的 PEM CA 证书的绝对路径（如 mkcert 的 rootCA.pem，不是私钥），然后重新连接。",
    en: "Cannot read or parse the configured CA certificate (dshChat.internalCaFile or dshChat.externalCaFile). Set the corresponding setting to an absolute path on the extension host to a readable PEM CA (e.g. mkcert's rootCA.pem, not a private key), then reconnect.",
  },
  tlsUntrusted: {
    vscode: true,
    zh: "证书不受信任。请将对应目标的设置（dshChat.internalCaFile 或 dshChat.externalCaFile）设为签发该证书的 CA 文件的绝对路径（例如 mkcert 的 rootCA.pem），然后重新连接。",
    en: "Untrusted certificate. Set dshChat.internalCaFile or dshChat.externalCaFile to the absolute path of the issuing CA certificate (e.g. mkcert’s rootCA.pem), then reconnect.",
  },
  tlsHostname: {
    vscode: true,
    zh: "服务器证书与地址不匹配。请改用与证书主机名一致的地址，或为该地址重签证书。",
    en: "Server certificate does not match this address. Use an address that matches its host name, or reissue the certificate for this address.",
  },
  tlsExpired: {
    vscode: true,
    zh: "服务器证书已过期或尚未生效。请检查本机时间，或更新服务器证书。",
    en: "Server certificate expired or not yet valid. Check the system clock or renew the certificate.",
  },
  tlsInvalid: {
    vscode: true,
    zh: "TLS 握手或证书校验失败。请确认地址与端口支持 HTTPS，并检查服务器的证书链和 TLS 配置。",
    en: "TLS handshake or certificate verification failed. Check that the address and port support HTTPS and check the server's certificate chain and TLS configuration.",
  },
  sharedRestarted: { zh: "共享后台已由本窗口接管并重启，其它窗口会自动重新接入。", en: "This window took over the shared server and restarted it; the other windows reconnect automatically." },

  searchSessions: { zh: "搜索历史对话", en: "Search past sessions" },
  searchMore: { zh: "加载更多搜索结果", en: "Load more search results" },
  searchLoadingMore: { zh: "正在加载更多结果…", en: "Loading more results…" },
  searchTitleOnlyError: {
    zh: "全文搜索暂时失败，已显示的结果可能不完整。",
    en: "Full-text search failed temporarily; shown results may be incomplete.",
  },
  searchRetry: { zh: "重试", en: "Retry" },
  searchIndexFailed: {
    zh: "会话索引建立失败，搜索结果可能不完整。",
    en: "Session indexing failed. Search results may be incomplete.",
  },
  searchNoMatches: { zh: "没有匹配的会话", en: "No matching sessions" },
  searchMoreHint: {
    zh: "当前范围内暂无匹配，可继续加载更多结果。",
    en: "No matches in this scope yet; load more results to continue.",
  },
  // 历史抽屉的独立范围选择器：与归档切换正交，切归档不清范围
  historyScope: { zh: "范围", en: "Scope" },
  historyScopeRoots: { zh: "全部工作区根目录", en: "All workspace roots" },
  noScopedSessions: { zh: "此范围内没有会话", en: "No sessions in this scope" },
  today: { zh: "今天", en: "Today" },
  earlier: { zh: "更早", en: "Earlier" },
  noSessions: { zh: "还没有历史对话", en: "No past sessions yet" },
  untitled: { zh: "未命名对话", en: "Untitled chat" },
  runningTag: { zh: "运行中", en: "running" },
  forkedTitle: { zh: (title: string) => `分支: ${title}`, en: (title: string) => `Fork: ${title}` },
  // 会话行「复制会话 ID」按钮的 title（当前会话与运行中的会话同样有这颗按钮）
  copySessionId: { zh: "复制会话 ID", en: "Copy session ID" },
  archive: { zh: "归档（从工作区列表移出）", en: "Archive (move out of workspace list)" },
  archiveList: { zh: "归档列表", en: "Archived sessions" },
  deleteSession: { zh: "删除（删除本地日志文件）", en: "Delete (remove local log files)" },
  deleteSessionConfirm: { zh: "再次点击确认删除", en: "Click again to confirm" },
  deleteSessionServer: {
    zh: "永久删除会话，无法恢复。关联的子智能体会话、侧边对话以及向已删会话投递的定时任务也会一并删除。",
    en: "Permanently delete sessions. This cannot be undone. Associated subagent sessions, side conversations, and scheduled tasks that deliver to the deleted sessions will also be deleted.",
  },
  noArchivedSessions: { zh: "暂无归档会话", en: "No archived sessions" },
  // 历史列表多选：复选框的无障碍名（带标题）与禁用提示（运行中 / 当前会话）
  selectSession: { zh: (title: string) => `选择：${title}`, en: (title: string) => `Select: ${title}` },
  // 顶部多选形态开关（与归档切换同一个位置组：多选在归档左边）
  multiSelect: { zh: "多选会话", en: "Select multiple sessions" },
  multiSelectExit: { zh: "退出多选", en: "Exit multi-select" },
  selectLocked: {
    zh: "运行中的会话与当前会话不可选择",
    en: "Running sessions and the session you are viewing cannot be selected",
  },
  // 全选按钮的翻转（还没有全选 → 全选；已经全选 → 取消全选）。英文取「Select all / Clear all」
  // 这对对称的短词：比 Clear selection 短一截，窄侧栏下少截一段字
  selectAll: { zh: "全选", en: "Select all" },
  selectNone: { zh: "取消全选", en: "Clear all" },
  selectedCount: { zh: (count: number) => `已选 ${count} 项`, en: (count: number) => `${count} selected` },
  // 多选工具条的短标签（完整说明在 title 里，取 archive / unarchive / deleteSession）
  batchArchive: { zh: "归档", en: "Archive" },
  batchUnarchive: { zh: "恢复", en: "Restore" },
  batchDelete: { zh: "删除", en: "Delete" },
  unarchive: { zh: "恢复（移回工作区列表）", en: "Restore (move back to workspace list)" },
  deleteSelectedConfirm: {
    zh: (count: number) => `再次点击确认删除 ${count} 项`,
    en: (count: number) => `Click again to delete ${count}`,
  },

  contextUsed: {
    zh: (percent: number, used: string, total: string) => `上下文已用 ${percent}%（${used} / ${total}）`,
    en: (percent: number, used: string, total: string) => `Context used ${percent}% (${used} / ${total})`,
  },
  ctxUnavailable: { zh: "上下文占用暂不可用", en: "Context usage unavailable" },
  toolbarTokensLabel: { zh: "Token 用量", en: "Token usage" },
  /** 特殊配置对话框（工具栏保留优先级 + 文件打开方式两个页签）的共用标题。 */
  specialPreferencesTitle: { zh: "特殊配置", en: "Special Settings" },
  toolbarPreferencesTitle: { zh: "工具栏保留优先级", en: "Toolbar priority" },
  toolbarPreferencesIntro: {
    zh: "空间紧张时，只决定工具栏优先保留哪些选项，不改变它们在工具栏中的位置。",
    en: "When space is tight, this only decides which toolbar options are kept first. It does not change their positions on the toolbar.",
  },
  toolbarPreferencesEnabled: { zh: "已启用（按优先级）", en: "Enabled (by priority)" },
  toolbarPreferencesHidden: { zh: "已隐藏", en: "Hidden" },
  toolbarPreferencesNoneEnabled: { zh: "未启用任何可选项。", en: "No optional items are enabled." },
  toolbarPreferencesNoneHidden: { zh: "没有隐藏的选项。", en: "No items are hidden." },
  toolbarPreferencesReset: { zh: "恢复默认", en: "Reset to defaults" },
  toolbarPreferencesHide: { zh: "隐藏", en: "Hide" },
  toolbarPreferencesEnable: { zh: "启用", en: "Enable" },
  toolbarPreferencesHideItem: {
    zh: (name: string) => `隐藏${name}`,
    en: (name: string) => `Hide ${name}`,
  },
  toolbarPreferencesEnableItem: {
    zh: (name: string) => `启用${name}`,
    en: (name: string) => `Enable ${name}`,
  },
  toolbarPreferencesMoveUp: {
    zh: (name: string) => `提高${name}的优先级`,
    en: (name: string) => `Raise priority for ${name}`,
  },
  toolbarPreferencesMoveDown: {
    zh: (name: string) => `降低${name}的优先级`,
    en: (name: string) => `Lower priority for ${name}`,
  },
  /** 特殊配置的「文件打开方式」页签。 */
  filePreferencesTitle: { zh: "文件打开方式", en: "File opening" },
  /** 「文件打开方式」页签顶部的开关：普通单击能直接打开文件的入口是否默认打开本机原件。 */
  filePreferencesOpenRealLabel: { zh: "单击时打开本机原件", en: "Open local originals on click" },
  filePreferencesOpenRealDescription: {
    zh: "开启后，单击文件链接默认在 VS Code 中打开本机原件。连接远端 DSH 或原件不可用时，改为打开只读副本并提示。下方列出的文件类型可单独配置，不受此开关影响。",
    en: "Click a file link to open the local original in VS Code. If DSH is remote or the original is unavailable, VS Code shows a notice and opens a read-only copy instead. File types listed below use their own settings.",
  },
  filePreferencesListTitle: { zh: "已配置的文件类型", en: "Configured file types" },
  filePreferencesFilterNoMatch: { zh: "没有匹配的文件类型。", en: "No matching file types." },
  filePreferencesNone: { zh: "尚未添加文件类型。", en: "No file types added yet." },
  filePreferencesAsk: { zh: "每次询问", en: "Ask every time" },
  fileExtensionless: { zh: "无后缀", en: "No extension" },
  filePreferencesStatusUnavailable: {
    zh: "已记住的方式当前不可用，将临时询问",
    en: "Saved choice is unavailable here; you'll be asked each time",
  },
  filePreferencesUnavailableOption: {
    zh: (label: string) => `${label}（当前不可用）`,
    en: (label: string) => `${label} (unavailable here)`,
  },
  filePreferencesAddLabel: { zh: "添加或筛选文件类型", en: "Add or filter file types" },
  filePreferencesAddPlaceholder: { zh: "如 .csv；留空添加无后缀", en: "e.g. .csv; leave blank for no extension" },
  filePreferencesAdd: { zh: "添加", en: "Add" },
  filePreferencesInvalid: {
    zh: "请输入单个文件扩展名，例如 .csv 或 csv。",
    en: "Enter a single file extension, such as .csv or csv.",
  },
  filePreferencesDuplicate: {
    zh: (extension: string) => `文件类型 ${extension} 已在列表中。`,
    en: (extension: string) => `${extension} is already in the list.`,
  },
  filePreferencesRemove: {
    zh: (extension: string) => `移除 ${extension}`,
    en: (extension: string) => `Remove ${extension}`,
  },
  filePreferencesChoiceFor: {
    zh: (extension: string) => `选择 ${extension} 的打开方式`,
    en: (extension: string) => `Choose how to open ${extension}`,
  },
  filePreferencesReset: { zh: "恢复默认", en: "Reset to defaults" },
  fileOpenChoiceVsCode: { zh: "只读副本", en: "Read-only copy" },
  fileOpenChoiceVsCodeReal: { zh: "本机原件", en: "Local original" },
  fileOpenChoiceExternalDefault: { zh: "系统默认程序", en: "Default app" },
  fileOpenChoiceExternalOther: { zh: "其他程序…", en: "Another app…" },
  fileOpenChoiceRevealFolder: { zh: "打开所在文件夹", en: "Open containing folder" },
  fileOpenTitle: { zh: "选择打开方式", en: "Choose how to open" },
  fileOpenVsCodeReal: {
    zh: "在 VS Code 中打开本机原件",
    en: "VS Code · Local original",
  },
  fileOpenVsCodeReadonly: {
    zh: "在 VS Code 中打开只读副本",
    en: "VS Code · Read-only copy",
  },
  fileOpenExternalDefault: {
    zh: "用系统默认程序打开本机原件",
    en: "Default app · Local original",
  },
  fileOpenExternalOther: {
    zh: "用其他程序打开本机原件…",
    en: "Another app… · Local original",
  },
  fileOpenRevealFolder: {
    zh: "在系统资源管理器中打开所在文件夹",
    en: "Open containing folder in the system file manager",
  },
  fileOpenRemember: {
    zh: (extension: string) => `记住 ${extension} 文件的打开方式`,
    en: (extension: string) => `Remember how to open ${extension} files`,
  },
  fileOpenRememberExtensionless: {
    zh: "记住无后缀文件的打开方式",
    en: "Remember how to open files without an extension",
  },
  toolbarPreferencesEffort: { zh: "思考档位", en: "Reasoning effort" },
  toolbarPreferencesAttach: { zh: "添加附件", en: "Attach files" },
  toolbarPreferencesSpeed: { zh: "输出速度", en: "Output speed" },
  toolbarPreferencesPermission: { zh: "权限标签", en: "Permission label" },
  toolbarPreferencesPreset: { zh: "预设", en: "Preset" },
  toolbarPreferencesContext: { zh: "上下文数值", en: "Context numbers" },
  toolbarPreferencesProvider: { zh: "模型供应商", en: "Model provider" },
  ctxDetailCached: { zh: "缓存命中", en: "Cache hit" },
  /**
   * 悬停明细里的 Token 用量行（用户 2026-11-20 口径：位置在缓存命中率**上方**）。
   *
   * 数值是会话累计的**总数**（`webview/cacheHit.ts` 的 `sessionTokenTotal`），
   * 只此一行：官方的未缓存输入 / 缓存读取 / 缓存写入 / 输出明细不复制进来。
   */
  ctxDetailTokens: { zh: "Token 用量", en: "Token usage" },
  /**
   * 工具栏里**独立的**缓存命中率元素（用户 2026-10-10 口径的最低优先级那一项，
   * 位置在上下文容量数值右边，形如 `98.7%HIT`）。
   *
   * 两份文案**故意写成同一句**：`HIT` 是用户当天明确要的中英文通用写法，
   * 所以这里不做语言区分，两边登记同一份（词典的规矩是 zh/en 缺一不可，
   * 不是「必须不同」）。参数是**不含 `%` 的百分比文本**（算法见 `cacheHit.ts`）。
   */
  ctxCacheHit: {
    zh: (percent: string) => `${percent}%HIT`,
    en: (percent: string) => `${percent}%HIT`,
  },
  ctxDetailSystem: { zh: "系统提示词", en: "System prompt" },
  ctxDetailTools: { zh: "工具定义", en: "Tool definitions" },
  ctxDetailMessages: { zh: "对话消息", en: "Conversation messages" },
  statsLlmTime: { zh: "模型用时", en: "LLM time" },
  statsToolTime: { zh: "工具调用用时", en: "Tool time" },
  statsTtft: { zh: "首 token 平均（TTFT）", en: "Avg time to first token (TTFT)" },
  statsSpeed: { zh: "平均输出速度（TPS）", en: "Average tokens per second (TPS)" },
  statsTitle: { zh: "会话统计（全日志累计）", en: "Session stats (whole log)" },
  markdownFootnotes: { zh: "脚注", en: "Footnotes" },
  turnFailed: { zh: "本轮执行失败", en: "This turn failed" },
  turnAuthFailed: { zh: "模型服务认证失败，请检查 API 密钥。", en: "Model provider authentication failed. Check your API key." },
  turnAccountTokenInvalid: { zh: "账号登录凭据无效，请重新登录。", en: "Your account token is invalid. Sign in again." },
  interrupted: { zh: "本轮被中断", en: "This turn was interrupted" },
  compacted: { zh: "上下文已压缩", en: "Context compacted" },
  llmRetry: {
    argParts: 2, // 参数形如 `<第几次>:<共几次>`（两段都是数字，转换见 texts.ts 的 NUMERIC_ARG）
    zh: (attempt: number, max: number) => `模型调用失败，正在重试（第 ${attempt} / ${max} 次）`,
    en: (attempt: number, max: number) => `The model call failed; retrying (attempt ${attempt} of ${max})`,
  },
  llmRetryAlways: {
    zh: (attempt: number) => `模型调用失败，正在重试（第 ${attempt} 次）`,
    en: (attempt: number) => `The model call failed; retrying (attempt ${attempt})`,
  },
  // 模型不收图片输入是**整批**原因（这一批里每一张都进不了内容块），汇总成一条：按条发
  // 会刷屏。参数形如 `<张数>:<模型名>`（模型名里可能含冒号，所以它必须在最后一段）
  imageFilesUploaded: {
    argParts: 2,
    zh: (count: number, model: string) => `模型「${model}」不支持图片输入，${count} 张图片已作为文件上传`,
    en: (count: number, model: string) =>
      `Model "${model}" does not accept image input; ${count} image${count === 1 ? "" : "s"} uploaded as file${count === 1 ? "" : "s"}`,
  },  queueAttachmentsLost: { zh: "部分附件无法还原，消息已保留在队列中。", en: "Some attachments cannot be restored. The message was kept in the queue." },
  queueContentLost: { zh: "排队消息的内容无法还原，已只中止当前轮", en: "Could not restore the queued message; only the current turn was stopped" },
  /**
   * 排队消息没能发起（ESC 中止后接着发 / 摘不动队列时的回滚）。
   *
   * 刻意不说「内容已放回输入框」：那一刻 agent 若已空闲，这条是**真的发出去了**，
   * 失败会留在对话流里（红框 + 重发 / 撤回），正文并不在输入框；只有回滚那一档才回填。
   * 两种收场各自在界面上看得见，这里只说「没发出去」。
   */
  queueDispatchFailed: { zh: "排队消息没能发出", en: "The queued message could not be sent" },
  /**
   * 续发队列（`session/resumeQueue`）的结果没能确认或明确失败。
   *
   * 不承诺队列已继续，也不说消息丢了：队列仍在服务端待发送列表里，请用户检查。
   */
  queueResumeFailed: {
    zh: "未能确认队列是否已继续发送。请检查待发送列表。",
    en: "Queue resumption could not be confirmed. Check the queued messages.",
  },
  /** 已确认当前服务端没有续发队列的端点（缺路由），与业务拒绝 / 传输失败分开说明。 */
  queueResumeUnsupported: {
    zh: "当前服务端不支持继续发送队列，排队消息仍保留在待发送列表中。",
    en: "This server cannot resume the queue. The queued messages remain pending.",
  },
  unknownEvent: {
    zh: (type: string) => `遇到了本客户端不认识的事件「${type}」，已跳过其内容。`,
    en: (type: string) => `Skipped an event this client does not understand: "${type}".`,
  },
  toolRead: { zh: "读取", en: "Read" },
  toolWrite: { zh: "写入", en: "Write" },
  toolEdit: { zh: "编辑", en: "Edit" },
  toolRun: { zh: "运行命令", en: "Bash" },
  toolGrep: { zh: "搜索文件内容", en: "Grep" },
  toolGlob: { zh: "查找文件", en: "Glob" },
  toolWebSearch: { zh: "网页搜索", en: "Search" },
  toolWebFetch: { zh: "网页获取", en: "Fetch" },
  toolSearch: { zh: "搜索", en: "Search" },
  toolPwsh: { zh: "Pwsh", en: "Pwsh" },
  toolReadImage: { zh: "读取图片", en: "Read image" },
  toolInspect: { zh: "查看插件", en: "Inspect plugin" },
  toolRunCordis: { zh: "运行插件", en: "Run plugin" },
  toolStopCordis: { zh: "停止插件", en: "Stop plugin" },
  toolRemoveCordis: { zh: "移除插件", en: "Remove plugin" },
  toolGeneric: { zh: "工具调用", en: "Tool call" },
  toolCode: { zh: "代码", en: "Code" },
  /** 程序调用展开体里源码行的标题（官方 `tool.title.code`）。 */
  toolSourceCode: { zh: "源代码", en: "Source code" },
  ptcActivityWeb: { zh: "网页", en: "Web" },
  ptcActivityAgents: { zh: "子代理", en: "Agents" },
  ptcActivityPlan: { zh: "计划", en: "Plan" },
  ptcActivityQuestions: { zh: "提问", en: "Questions" },
  ptcActivityTasks: { zh: "任务", en: "Tasks" },
  ptcActivitySessions: { zh: "会话", en: "Sessions" },
  ptcActivityComputer: { zh: "桌面", en: "Computer" },
  ptcActivityBrowser: { zh: "浏览器", en: "Browser" },
  ptcActivityMessages: { zh: "消息", en: "Messages" },
  ptcActivitySkills: { zh: "技能", en: "Skills" },
  ptcActivityDeliverables: { zh: "交付", en: "Deliverables" },
  ptcActivityPlugins: { zh: "插件", en: "Plugins" },
  /** PTC 程序调用行头的活动计数：活动名 + 调用总数，失败时补失败数。 */
  ptcSummary: {
    zh: (activity: SubCallActivity | undefined, total: number, failed: number): string => {
      const label = activity && MESSAGES[PTC_ACTIVITY_KEYS[activity]]?.zh;
      const count = label ? `${label} ×${total}` : `${total} 次调用`;
      return failed > 0 ? `${count} · ${failed} 次失败` : count;
    },
    en: (activity: SubCallActivity | undefined, total: number, failed: number): string => {
      const label = activity && MESSAGES[PTC_ACTIVITY_KEYS[activity]]?.en;
      const count = label ? `${label} ×${total}` : `${total} ${total === 1 ? "call" : "calls"}`;
      return failed > 0 ? `${count} · ${failed} failed` : count;
    },
  },
  /** PTC 运行中收起态的最新动作与已完成数；完成数在前，窄栏截断时仍可见。 */
  ptcProgress: {
    zh: (action: string, target: string, done: number) =>
      `已完成 ${done} · ${action}${target === "" ? "" : ` · ${target}`}`,
    en: (action: string, target: string, done: number) =>
      `${done} completed · ${action}${target === "" ? "" : ` · ${target}`}`,
  },
  /** PTC 子调用行的运行状态。 */
  ptcStatusRunning: { zh: "运行中", en: "Running" },
  ptcStatusFailed: { zh: "失败", en: "Failed" },
  ptcStatusStopped: { zh: "已停止", en: "Stopped" },
  /** 子调用详情顶部的返回、前后切换与位置。 */
  ptcDetailBarLabel: { zh: "子调用导航", en: "Sub-call navigation" },
  ptcDetailBack: { zh: "返回", en: "Back" },
  ptcDetailPrev: { zh: "上一项", en: "Previous" },
  ptcDetailNext: { zh: "下一项", en: "Next" },
  ptcDetailPosition: { zh: (index: number, total: number) => `${index} / ${total}`, en: (index: number, total: number) => `${index} / ${total}` },
  ptcSubListLabel: { zh: "子调用列表", en: "Sub-call list" },
  /** `skill` 工具节点自有标题（官方 `SkillRow` 的 `row.title`）。 */
  toolSkill: { zh: "加载技能", en: "Skill" },
  /** `apply_patch` 的自有标题（官方 `tool.title.applyPatch`）。 */
  toolApplyPatch: { zh: "编辑", en: "Edit" },
  /** `present` 行的标题与四种状态（官方 `PresentRow` 的 `row.*`）。 */
  toolPresentTitle: { zh: "交付文件", en: "Present files" },
  toolPresentDelivering: { zh: "正在交付", en: "Delivering" },
  toolPresentDelivered: { zh: "已交付", en: "Delivered" },
  toolPresentFailed: { zh: "交付失败", en: "Delivery failed" },
  toolPresentInterrupted: { zh: "已中断", en: "Interrupted" },
  /** `read_image` 图片卡里每张图的尺寸（官方 `row.imageSize` / `row.imageSizeDownscaled`）。 */
  toolImageSize: {
    zh: (width: number, height: number, bytes: number) => `${width}x${height}px，${bytes} 字节`,
    en: (width: number, height: number, bytes: number) => `${width}x${height}px, ${bytes} bytes`,
  },
  toolImageSizeDownscaled: {
    zh: (width: number, height: number, originalWidth: number, originalHeight: number, bytes: number) =>
      `${width}x${height}px（由 ${originalWidth}x${originalHeight}px 缩小），${bytes} 字节`,
    en: (width: number, height: number, originalWidth: number, originalHeight: number, bytes: number) =>
      `${width}x${height}px (downscaled from ${originalWidth}x${originalHeight}px), ${bytes} bytes`,
  },
  toolExitCode: { zh: (code: number) => `退出码 ${code}`, en: (code: number) => `exit code ${code}` },
  toolNoExitCode: { zh: "无退出码", en: "No exit code" },
  toolSignal: { zh: (signal: string) => `被信号 ${signal} 终止`, en: (signal: string) => `killed by signal ${signal}` },
  /**
   * 工具行展开区底部那颗「在轨迹里查看这次调用」（官方 `row.inspect`）。
   *
   * 与工具自带标题那族 key 无关（`toolInspect` 是 `cordis_inspect` 那只工具的名字），
   * 这一条是**动作**：点了切到轨迹视图、选中并滚到这次调用那一行。
   */
  toolInspectCall: { zh: "查看", en: "Inspect" },
  toolInspectCallTitle: { zh: "在轨迹里查看这次调用", en: "Inspect this call in the trajectory" },
  toolImageAlt: { zh: "工具返回的图片", en: "Image returned by the tool" },
  messageImageAlt: { zh: "消息里的图片", en: "Image in the message" },
  imagePreview: { zh: "查看原图", en: "View original" },
  imagePreviewClose: { zh: "关闭原图预览", en: "Close original image preview" },
  imageLoadFailed: { zh: "图片加载失败", en: "Image failed to load" },
  /**
   * 知道是哪一张时的同一条降级文案：**引用缀在后面**。
   *
   * 正文里可能有好几张图，一句「加载失败」分不出是谁，排查时也没法把它和宿主
   * 日志里的路径对上。引用可能是本地路径（`out/chart.png`）或远程 URL——都是
   * 用户用来认出「哪张图」的东西，见 `shared/imageRef.ts` 的 `imageRefLabel`。
   */
  imageLoadFailedAt: {
    zh: (path: string) => `图片加载失败：${path}`,
    en: (path: string) => `Image failed to load: ${path}`,
  },
  toolInput: { zh: "输入", en: "IN" },
  toolOutput: { zh: "输出", en: "OUT" },
  toolCopyInput: { zh: "复制输入", en: "Copy input" },
  toolCopyOutput: { zh: "复制输出", en: "Copy output" },
  toolWritePreview: { zh: "写入内容预览", en: "Write content preview" },
  toolWritePreviewHint: { zh: "仅为参数预览，不代表已写入文件", en: "Arguments preview only; does not confirm the file was saved" },
  toolWritePreviewPartialHint: { zh: "参数尚未完整，仅显示已解码内容；不代表已写入文件", en: "Arguments incomplete; showing decoded content only, not a saved file" },
  /**
   * 节点悬停的修饰键提示：只有**真有可打开目标**的节点才挂。
   *
   * 读 / 写 / 编辑节点指向这次调用操作的文件；技能节点指向服务端 `skills/list`
   * 给出的 `SKILL.md`。普通单击仍是开合节点；Ctrl/Cmd 与 Alt 按文件链接分派打开
   * 文件（特殊类型 Ctrl/Cmd 走系统默认程序），两条提示各占一行、Ctrl/Cmd 那一档
   * 在前（普通文件见 `readonlyCopyHint`，特殊类型见 `openWithDefaultHint`）。
   */
  toolOpenFileHint: {
    zh: (alt: string) => `按住 ${alt} 单击打开可编辑的本机原件`,
    en: (alt: string) => `Hold ${alt} and click to open the editable local original`,
  },
  toolOpenSkillHint: {
    zh: (alt: string) => `按住 ${alt} 单击打开可编辑的 SKILL.md`,
    en: (alt: string) => `Hold ${alt} and click to open the editable SKILL.md`,
  },
  unknownBlock: { zh: "未知内容块", en: "Unknown content block" },
  contextInstructions: { zh: "上下文指令", en: "Context instructions" },
  contextAdded: { zh: "已新增", en: "Added" },
  contextUpdated: { zh: "已更新", en: "Updated" },
  contextRemoved: { zh: "已移除", en: "Removed" },
  contextCatalogReplaced: { zh: "替换目录", en: "Catalog replaced" },
  contextCatalogMore: { zh: (count: number) => `…还有 ${count} 条`, en: (count: number) => `…and ${count} more` },
  contextSnapshotSupersedes: { zh: "取代先前的快照", en: "Supersedes the previous snapshot" },
  contextRelayFrom: { zh: (session: string) => `来自会话 ${session}`, en: (session: string) => `From session ${session}` },
  contextRecallCounts: {
    zh: (retained: number, omitted: number) => `保留 ${retained} 条 · 省略 ${omitted} 条`,
    en: (retained: number, omitted: number) => `${retained} kept · ${omitted} omitted`,
  },
  contextRecallTruncated: { zh: "已截断", en: "Truncated" },
  toolCollapse: { zh: "收起", en: "Collapse" },
  toolCodeBlock: { zh: "代码块", en: "Code block" },
  toolContentSize: { zh: (kb: number) => `${kb}KB`, en: (kb: number) => `${kb}KB` },
  /** 代码块长内容底部那枚居中箭头（`CodeBlock` 的 `code-block-expand`）。 */
  codeBlockExpandAria: { zh: "展开代码块全文", en: "Expand the full code block" },
  codeBlockCollapseAria: { zh: "收起代码块", en: "Collapse the code block" },
  readWindow: { zh: (shown: number, total: number) => `显示 ${shown} / ${total} 行`, en: (shown: number, total: number) => `Showing ${shown} of ${total} lines` },
  readExpandRest: { zh: (count: number) => `… 其余 ${count} 行`, en: (count: number) => `… ${count} more lines` },
  readExpandAria: { zh: (count: number) => `展开其余 ${count} 行`, en: (count: number) => `Expand ${count} more lines` },
  readCollapseAria: { zh: "收起内容", en: "Collapse content" },
  searchPaths: { zh: (shown: number) => `${shown} 个路径`, en: (shown: number) => `${shown} paths` },
  searchPathsTruncated: { zh: (shown: number, total: number) => `显示 ${shown} / 共 ${total} 个路径`, en: (shown: number, total: number) => `Showing ${shown} of ${total} paths` },
  searchMatches: { zh: (shown: number, files: number) => `${shown} 处匹配 · ${files} 个文件`, en: (shown: number, files: number) => `${shown} matches · ${files} files` },
  searchMatchesTruncated: {
    zh: (shown: number, total: number, files: number) => `显示 ${shown} / 共 ${total} 处匹配 · ${files} 个文件`,
    en: (shown: number, total: number, files: number) => `Showing ${shown} of ${total} matches · ${files} files`,
  },
  searchNoResults: { zh: "无结果", en: "No results" },
  searchExpandAria: { zh: (count: number) => `展开其余 ${count} 行结果`, en: (count: number) => `Expand ${count} more result lines` },
  searchCollapseAria: { zh: "收起结果", en: "Collapse results" },
  searchExpandRest: { zh: (count: number) => `… 其余 ${count} 行`, en: (count: number) => `… ${count} more lines` },
  webNoResults: { zh: "未找到结果", en: "No results found" },
  webSearchByImage: { zh: "按图片搜索", en: "Search by image" },
  webSourcesTruncated: { zh: "来源列表已截断", en: "Source list truncated" },
  webHttp: { zh: "HTTP", en: "HTTP" },
  webContentTruncated: { zh: "内容已截断", en: "Content truncated" },
  terminalRunning: { zh: "运行中", en: "Running" },
  terminalDone: { zh: "已完成", en: "Done" },
  terminalFailed: { zh: "失败", en: "Failed" },
  terminalNoOutput: { zh: "无输出", en: "No output" },
  toolTodoTitle: { zh: "更新任务清单", en: "Update to-do list" },
  toolTodoProgress: { zh: (done: number, total: number) => `${done}/${total} 已完成`, en: (done: number, total: number) => `${done}/${total} completed` },
  // 待办详情卡（官方 `ToolDetails` / `TodoRow` 的 `todo.diff.*` 与 `detail.todo.*`）。
  toolTodoDiffInitial: { zh: "首次记录", en: "Initial list" },
  toolTodoDiffCompare: { zh: "与上次清单相比", en: "Changes since the previous list" },
  toolTodoDiffUnavailable: { zh: "旧清单不可用", en: "Previous list unavailable" },
  toolTodoDiffNoChanges: { zh: "清单没有变化", en: "No changes to the list" },
  toolTodoDiffAdded: { zh: (count: number) => `新增 ${count}`, en: (count: number) => `${count} added` },
  toolTodoDiffUpdated: { zh: (count: number) => `更新 ${count}`, en: (count: number) => `${count} updated` },
  toolTodoDiffRemoved: { zh: (count: number) => `移除 ${count}`, en: (count: number) => `${count} removed` },
  toolTodoDiffUnchanged: { zh: (count: number) => `${count} 项未变化`, en: (count: number) => `${count} unchanged` },
  toolTodoDiffAddedItem: { zh: "新增", en: "Added" },
  toolTodoDiffUpdatedItem: { zh: "状态变化", en: "Status changed" },
  toolTodoDiffMovedItem: { zh: "顺序调整", en: "Reordered" },
  toolTodoDiffRemovedItem: { zh: "移除", en: "Removed" },
  toolTodoDetailCompleted: { zh: "已完成", en: "Completed" },
  toolTodoDetailInProgress: { zh: "进行中", en: "In progress" },
  toolTodoDetailPending: { zh: "待处理", en: "Pending" },
  toolTodoDetailEmpty: { zh: "任务清单为空", en: "The to-do list is empty" },
  /**
   * 「任务清单」面板的抬头：标题 + 进度（已完成 / 总数）。
   *
   * 与工具行的 `toolTodoTitle`（「更新任务清单」，官方 `todo.rowTitle` 的节点名）分开：
   * 面板抬头说的是**当前清单有多少条、完成了几条**，折起来时它是唯一的进度来源。
   * 带两个参数，所以登记成函数（不许在组件里拼字符串：中英语序不同）。
   */
  todoPanelTitle: {
    zh: (done: number, total: number) => `任务清单 (${done}/${total})`,
    en: (done: number, total: number) => `To-do list (${done}/${total})`,
  },
  maxTokens: {
    zh: "已达到输出 token 上限，回答被截断。发送「继续」可接着写。",
    en: "Output token limit reached; the answer was truncated. Send “continue” to resume.",
  },

  bookmarks: { zh: "收藏", en: "Bookmarks" },
  bookmarksEmpty: {
    zh: "还没有收藏。点回答下方的书签图标即可收藏。",
    en: "No bookmarks yet. Use the bookmark icon below a reply to add one.",
  },
  sessionBookmarked: { zh: "有收藏的回答", en: "Has bookmarked replies" },
  bookmarkAdd: { zh: "收藏这条回答", en: "Bookmark this reply" },
  bookmarkRemove: { zh: "取消收藏", en: "Remove bookmark" },
  bookmarkOpen: { zh: "跳到这条回答", en: "Go to this reply" },
  bookmarkUnreachable: {
    zh: "暂时找不到这条回答，可能历史还在加载。",
    en: "This reply can't be reached right now. History may still be loading.",
  },
  branchFromHere: { zh: "从这里分支", en: "Branch from here" },
  branchFailed: { zh: "创建分支失败", en: "Could not create the branch" },
  branchUnavailable: {
    zh: "无法从此处创建分支：服务端未保存该位置的记录。请选择更早的已完成轮次。",
    en: "The server has no saved event at this point. Try branching from an earlier completed turn.",
  },
  branchNoAnchor: { zh: "这条消息还取不到分支锚点（本轮尚未收尾），暂时不能分支", en: "No branch anchor for this message yet (the turn has not finished)" },
  branchRunning: { zh: "生成中不能分支", en: "Cannot branch while generating" },
  historyMore: { zh: "加载更早的历史", en: "Load earlier history" },
  historyLoading: { zh: "正在加载更早的历史…", en: "Loading earlier history…" },
  jumpToLatest: { zh: "回到最新", en: "Jump to latest" },
  // 会话查找条（Ctrl+F；自绘——webview 拿不到原生查找部件，见 FindBar.tsx 文件头）
  findInChat: { zh: "在会话中查找", en: "Find in chat" },
  findPlaceholder: { zh: "查找", en: "Find" },
  findPrev: { zh: "上一个匹配（Shift+Enter）", en: "Previous match (Shift+Enter)" },
  findNext: { zh: "下一个匹配（Enter）", en: "Next match (Enter)" },
  findClose: { zh: "关闭查找（Esc）", en: "Close find (Esc)" },
  // ---------- 消息通知（宿主权威的常驻提醒，见 docs/design-notifications.md）----------
  // 顶部常驻条与通知抽屉的界面文案。通知**正文**由宿主发 `@` 标记（`@unknownEvent` /
  // `@imageCopyFailed` …），这里只登记外壳文字。
  notifications: { zh: "消息通知", en: "Notifications" },
  // 确认是**写明的按钮**（不以 ✕ / 计时 / 切换视图替代）：只表示已悉知，不表示已解决
  notificationAcknowledge: { zh: "确认", en: "Acknowledge" },
  notificationHistory: { zh: "展开历史", en: "Show history" },
  notificationsEmpty: { zh: "没有消息通知", en: "No notifications" },
  notificationsUnacknowledged: { zh: "未确认", en: "Unacknowledged" },
  notificationsAcknowledged: { zh: "已确认", en: "Acknowledged" },
  // 发生次数：抽屉里 **1 也显示**（那是读数），顶部只在重复发生时报
  notificationCount: {
    zh: (count: number) => `发生 ${count} 次`,
    en: (count: number) => `Occurred ${count} ${count === 1 ? "time" : "times"}`,
  },
  // 首次发生时刻（抽屉里作为最近发生时间的 title，不占额外一行）
  notificationFirstAt: { zh: (time: string) => `首次发生：${time}`, en: (time: string) => `First occurred: ${time}` },
  // 没有会话归属的通知：所有视图都看得到
  notificationShared: { zh: "共享", en: "Shared" },
  notificationSession: { zh: "会话", en: "Session" },
  turnRailLabel: { zh: "轮次导航", en: "Turn navigation" },
  turnRailJump: { zh: (turn: number) => `跳到第 ${turn} 轮`, en: (turn: number) => `Jump to turn ${turn}` },
  turnRailJumpLoad: { zh: (turn: number) => `加载并跳到第 ${turn} 轮`, en: (turn: number) => `Load and jump to turn ${turn}` },
  turnRailTurn: { zh: (turn: number) => `第 ${turn} 轮`, en: (turn: number) => `Turn ${turn}` },
  userMessageExpand: { zh: "展开", en: "Expand" },
  userMessageCollapse: { zh: "收起", en: "Collapse" },
  sendQueue: { zh: "排队发送", en: "Queue message" },
  sendSteer: { zh: "插话发送", en: "Send as steer" },
  queueSteer: { zh: "插话发送", en: "Send as steer" },
  queueSteerUnavailable: { zh: "仅运行中可插话发送", en: "Steering is only available while the agent is running" },

  toolRunning: { zh: "运行中 · 已用 {duration}", en: "Running · {duration} elapsed" },
  toolRunningHint: { zh: "输出会在执行结束后显示", en: "Output appears once the call finishes" },
  // Office 行（官方 `tool.title.office*`）。
  toolOfficeRender: { zh: "渲染文档", en: "Render document" },
  toolOfficeConvert: { zh: "转换文档", en: "Convert document" },
  toolOfficeRecalculate: { zh: "重算工作簿", en: "Recalculate workbook" },
  // CUA 动作行（官方 `cuaActions` 词典）。
  toolCuaTitle: { zh: "电脑操作", en: "Computer use" },
  toolCuaFailed: { zh: "失败", en: "Failed" },
  toolCuaFailedWith: { zh: (reason: string) => `失败：${reason}`, en: (reason: string) => `Failed: ${reason}` },
  toolCuaStopped: { zh: "已停止", en: "Stopped" },
  toolCuaQuoted: { zh: (text: string) => `“${text}”`, en: (text: string) => `“${text}”` },
  toolCuaPair: {
    zh: (first: string, second: string) => `${first}，${second}`,
    en: (first: string, second: string) => `${first}, ${second}`,
  },
  toolCuaImageSize: {
    zh: (width: number, height: number, bytes: number) => `${width}x${height}px，${bytes} 字节`,
    en: (width: number, height: number, bytes: number) => `${width}x${height}px, ${bytes} bytes`,
  },
  toolCuaScroll: {
    zh: (direction: CuaScrollDirection, count: number) => `${CUA_SCROLL_WORDS.zh[direction] ?? ""} ${count} 行`,
    en: (direction: CuaScrollDirection, count: number) =>
      `${CUA_SCROLL_WORDS.en[direction] ?? ""} ${count} ${count === 1 ? "line" : "lines"}`,
  },
  toolCuaAction: {
    zh: (kind: CuaActionKind) => CUA_ACTION_LABELS.zh[kind] ?? "电脑操作",
    en: (kind: CuaActionKind) => CUA_ACTION_LABELS.en[kind] ?? "Computer use",
  },
  // Timeline 任务卡（官方 `timeline` 词典）。
  toolTimelineUpdate: { zh: "更新任务进展", en: "Update task progress" },
  toolTimelineProgress: { zh: "进度", en: "Progress" },
  toolTimelineGap: {
    zh: (duration: string) => `距离上次更新任务树 ${duration}`,
    en: (duration: string) => `${duration} since the last task tree update`,
  },
  toolTimelineMore: {
    zh: (count: number) => `另有 ${count} 项更新`,
    en: (count: number) => `${count} more changes`,
  },
  toolTimelineMinutes: { zh: "分钟", en: "min" },
  toolTimelineHours: { zh: "小时", en: "hour" },
  toolTimelineStatus: {
    zh: (status: TimelineTaskStatus) => TIMELINE_STATUS_LABELS.zh[status] ?? "",
    en: (status: TimelineTaskStatus) => TIMELINE_STATUS_LABELS.en[status] ?? "",
  },

  // ---------- 工具详情（官方 `ToolDetails` / `DetailsRow` 对齐） ----------
  detailState: { zh: "状态", en: "Status" },
  detailGoalEmpty: { zh: "没有目标", en: "No goal" },
  detailGoalActive: { zh: "进行中", en: "Active" },
  detailGoalDisarmed: { zh: "等待继续", en: "Awaiting continuation" },
  detailGoalPaused: { zh: "已暂停", en: "Paused" },
  detailGoalBlocked: { zh: "受阻", en: "Blocked" },
  detailGoalComplete: { zh: "已完成", en: "Completed" },
  detailGoalRounds: { zh: "执行轮次", en: "Rounds" },
  detailGoalReason: { zh: "受阻原因", en: "Blocker" },
  detailDays: { zh: (count: number) => `${count} 天`, en: (count: number) => `${count} d` },
  detailHours: { zh: (count: number) => `${count} 小时`, en: (count: number) => `${count} h` },
  detailMinutes: { zh: (count: number) => `${count} 分钟`, en: (count: number) => `${count} min` },
  detailSeconds: { zh: (count: number) => `${count} 秒`, en: (count: number) => `${count} s` },
  detailScheduleOnce: { zh: "单次", en: "Once" },
  detailScheduleEvery: {
    zh: (interval: string) => `每 ${interval}`,
    en: (interval: string) => `Every ${interval}`,
  },
  detailScheduleWhen: { zh: "计划时间", en: "Scheduled for" },
  detailScheduleFrequency: { zh: "重复", en: "Repeat" },
  detailScheduleScheduled: { zh: "等待触发", en: "Scheduled" },
  detailScheduleOverdue: { zh: "已到期，等待会话恢复", en: "Overdue, awaiting session resume" },
  detailScheduleActive: { zh: "已开启", en: "Enabled" },
  detailSchedulePaused: { zh: "已暂停", en: "Paused" },
  detailScheduleEnded: { zh: "已结束", en: "Ended" },
  detailScheduleEmpty: { zh: "没有自动化任务", en: "No automation tasks" },
  detailScheduleDeleted: { zh: "已删除", en: "Deleted" },
  detailScheduleCount: {
    zh: (count: number) => `${count} 个自动化任务`,
    en: (count: number) => `${count} automation tasks`,
  },
  detailScheduleDaily: {
    zh: (time: string, zone: string) => `每天 ${time}（${zone}）`,
    en: (time: string, zone: string) => `Every day at ${time} (${zone})`,
  },
  detailScheduleWeekly: {
    zh: (days: string, time: string, zone: string) => `每周 ${days} ${time}（${zone}）`,
    en: (days: string, time: string, zone: string) => `Weekly on ${days} at ${time} (${zone})`,
  },
  detailScheduleCron: {
    zh: (expression: string, zone: string) => `Cron ${expression}（${zone}）`,
    en: (expression: string, zone: string) => `Cron ${expression} (${zone})`,
  },
  detailScheduleCustom: { zh: "自定义", en: "Custom" },
  detailWeekday1: { zh: "周一", en: "Mon" },
  detailWeekday2: { zh: "周二", en: "Tue" },
  detailWeekday3: { zh: "周三", en: "Wed" },
  detailWeekday4: { zh: "周四", en: "Thu" },
  detailWeekday5: { zh: "周五", en: "Fri" },
  detailWeekday6: { zh: "周六", en: "Sat" },
  detailWeekday7: { zh: "周日", en: "Sun" },
  detailWeekdayJoin: { zh: "、", en: ", " },
  detailRecordedResult: { zh: "调用结果", en: "Recorded result" },
  detailEmpty: { zh: "暂无结果", en: "No results" },
  detailNone: { zh: "无", en: "None" },
  detailYes: { zh: "是", en: "Yes" },
  detailNo: { zh: "否", en: "No" },
  detailMoreInInspect: {
    zh: (count: number) => `另有 ${count} 项，可在「查看」中读取`,
    en: (count: number) => `${count} more items available in Inspect`,
  },
  detailStatusRunning: { zh: "运行中", en: "Running" },
  detailStatusIdle: { zh: "空闲", en: "Idle" },
  detailStatusReady: { zh: "就绪", en: "Ready" },
  detailStatusInactive: { zh: "未运行", en: "Inactive" },
  detailStatusProvisioning: { zh: "准备中", en: "Provisioning" },
  detailStatusFailed: { zh: "失败", en: "Failed" },
  detailStatusCorrupt: { zh: "已损坏", en: "Corrupt" },
  detailStatusUnsupported: { zh: "不支持", en: "Unsupported" },
  detailStatusUnavailable: { zh: "不可用", en: "Unavailable" },
  detailStatusCompleted: { zh: "已完成", en: "Completed" },
  detailStatusDeleted: { zh: "已删除", en: "Deleted" },
  detailStatusKilled: { zh: "已取消", en: "Cancelled" },
  detailStatusAccepted: { zh: "已接收", en: "Accepted" },
  detailStatusQueued: { zh: "已入队", en: "Queued" },
  detailStatusExited: { zh: "已退出", en: "Exited" },
  detailTodoPending: { zh: "待处理", en: "Pending" },
  detailTodoInProgress: { zh: "进行中", en: "In progress" },
  detailFieldId: { zh: "ID", en: "ID" },
  detailFieldRevision: { zh: "版本", en: "Revision" },
  detailFieldPlatform: { zh: "平台", en: "Platform" },
  detailFieldProvider: { zh: "提供方", en: "Provider" },
  detailFieldModel: { zh: "模型", en: "Model" },
  detailFieldRole: { zh: "角色", en: "Role" },
  detailFieldContext: { zh: "上下文", en: "Context" },
  detailFieldOwner: { zh: "负责人", en: "Owner" },
  detailFieldReady: { zh: "可开始", en: "Ready" },
  detailFieldDependencies: { zh: "前置任务", en: "Dependencies" },
  detailFieldWriteScopes: { zh: "文件范围", en: "Write scopes" },
  detailFieldWarnings: { zh: "提示", en: "Warnings" },
  detailFieldDiagnostics: { zh: "诊断", en: "Diagnostics" },
  detailFieldMethods: { zh: "方法", en: "Methods" },
  detailFieldInputSchema: { zh: "输入 Schema", en: "Input schema" },
  detailFieldOutputSchema: { zh: "输出 Schema", en: "Output schema" },
  detailFieldCurrentPackage: { zh: "当前包", en: "Current package" },
  detailFieldNextPackage: { zh: "待运行的包", en: "Next package" },
  detailFieldLatestRun: { zh: "最近运行", en: "Latest run" },
  detailFieldPackages: { zh: "版本包", en: "Packages" },
  detailFieldRegistrations: { zh: "注册项", en: "Registrations" },
  detailFieldProps: { zh: "属性", en: "Props" },
  detailFieldData: { zh: "数据", en: "Data" },
  detailFieldSource: { zh: "来源", en: "Source" },
  detailFieldContent: { zh: "内容", en: "Content" },
  detailFieldMessage: { zh: "消息", en: "Message" },
  detailFieldMessageId: { zh: "消息 ID", en: "Message ID" },
  detailFieldRoot: { zh: "根节点", en: "Root" },
  detailFieldPid: { zh: "进程 ID", en: "Process ID" },
  detailFieldType: { zh: "类型", en: "Type" },
  detailFieldTime: { zh: "时间", en: "Time" },
  detailFieldSeq: { zh: "事件序号", en: "Event sequence" },
  detailFieldTurn: { zh: "轮次", en: "Turn" },
  detailFieldStep: { zh: "步骤", en: "Step" },
  detailFieldCallId: { zh: "调用 ID", en: "Call ID" },
  detailFieldResult: { zh: "结果", en: "Result" },
  detailFieldParent: { zh: "父级", en: "Parent" },
  detailFieldExitCode: { zh: "退出码", en: "Exit code" },
  detailFieldSignal: { zh: "信号", en: "Signal" },
  detailFieldPreviousStatus: { zh: "中断前状态", en: "Previous status" },
  detailFieldAgent: { zh: "智能体 ID", en: "Agent ID" },
  detailFieldAgentName: { zh: "智能体名称", en: "Agent name" },
  detailFieldAgentDescription: { zh: "智能体任务描述", en: "Agent task description" },
  detailFieldJob: { zh: "任务 ID", en: "Job ID" },
  detailFieldTask: { zh: "任务内容", en: "Task" },
  detailFieldProcessGroup: { zh: "进程组", en: "Process group" },
  detailFieldAvailability: { zh: "可用状态", en: "Availability" },
  detailFieldBestMatch: { zh: "最相关事件", en: "Best match" },
  detailFieldTarget: { zh: "目标事件", en: "Target event" },
  detailFieldSurface: { zh: "记录状态", en: "Record status" },
  detailAgentsCount: {
    zh: (count: number) => `${count} 个智能体`,
    en: (count: number) => `${count} agents`,
  },
  detailJobsCount: {
    zh: (count: number) => `${count} 个后台任务`,
    en: (count: number) => `${count} background jobs`,
  },
  detailTerminalsCount: {
    zh: (count: number) => `${count} 个终端`,
    en: (count: number) => `${count} terminals`,
  },
  detailTasksCount: {
    zh: (count: number) => `${count} 个团队任务`,
    en: (count: number) => `${count} team tasks`,
  },
  detailTasksNextPage: {
    zh: (cursor: string) => `后面还有任务；下一页位置为 ${cursor}`,
    en: (cursor: string) => `More tasks available; next cursor is ${cursor}`,
  },
  detailReceiptDelivered: { zh: "消息已送达", en: "Message delivered" },
  detailReceiptInterrupt: { zh: "已请求中断", en: "Interrupt requested" },
  detailReceiptStarted: { zh: "已启动", en: "Started" },
  detailReceiptCancel: { zh: "已请求取消", en: "Cancellation requested" },
  detailReceiptAlreadyFinished: { zh: "任务已结束", en: "Already finished" },
  detailReceiptSignal: { zh: "信号已发送", en: "Signal delivered" },
  detailReceiptClosed: { zh: "已关闭", en: "Closed" },
  detailReceiptClosing: { zh: "关闭中", en: "Closing" },
  detailWaitNoProgress: { zh: "没有正在运行的子智能体", en: "No active subagents" },
  detailWaitTitle: { zh: "等待结果", en: "Wait result" },
  detailWaitTimeout: { zh: "等待已超时", en: "Wait timed out" },
  detailWaitEnded: { zh: "等待已结束", en: "Wait ended" },
  detailAgentReply: { zh: "智能体回复", en: "Agent response" },
  detailModelsTitle: { zh: "可用模型", en: "Available models" },
  detailOutputLines: {
    zh: (begin: string, end: string, total: string) => `第 ${begin}–${end} 行，共 ${total} 行`,
    en: (begin: string, end: string, total: string) => `Lines ${begin}–${end} of ${total}`,
  },
  detailOutputTruncated: { zh: "输出已截断", en: "Output truncated" },
  detailProvidersCount: {
    zh: (count: number) => `${count} 个检查提供方`,
    en: (count: number) => `${count} inspect providers`,
  },
  detailTraceReplacedBy: { zh: "被替换为", en: "Replaced by" },
  detailTraceReplacementChain: { zh: "替换链", en: "Replacement chain" },
  detailTraceReplaces: { zh: "替换的事件", en: "Replaced events" },
  detailTraceSources: { zh: "引用来源", en: "Source events" },
  detailTraceDerived: { zh: "派生事件", en: "Derived events" },
  detailTraceAncestors: { zh: "祖先会话", en: "Ancestor sessions" },
  detailTraceDescendants: { zh: "后代会话", en: "Descendant sessions" },
  detailMatchesCount: {
    zh: (count: number) => `${count} 条匹配`,
    en: (count: number) => `${count} matches`,
  },
  detailMatchesCapped: { zh: "已达到结果上限，可缩小搜索范围", en: "Result limit reached; narrow the search for more" },
  detailEventNeighbors: { zh: "前后事件", en: "Surrounding events" },
  toolTitleCreateGoal: { zh: "创建目标", en: "Create goal" },
  toolTitleGetGoal: { zh: "查看目标", en: "View goal" },
  toolTitleUpdateGoal: { zh: "更新目标", en: "Update goal" },
  toolTitleCreateSchedule: { zh: "创建自动化任务", en: "Create automation task" },
  toolTitleListSchedules: { zh: "查看自动化任务", en: "List automation tasks" },
  toolTitleViewSchedule: { zh: "查看自动化任务详情", en: "View automation task" },
  toolTitleEditSchedule: { zh: "编辑自动化任务", en: "Edit automation task" },
  toolTitleInspectProviders: { zh: "检查提供方", en: "Inspect providers" },
  toolTitleQueryRuntime: { zh: "查询运行时", en: "Query runtime" },
  toolTitleReadEvent: { zh: "读取事件", en: "Read event" },
  toolTitleSearchEvents: { zh: "搜索事件", en: "Search events" },
  toolTitleTraceEvent: { zh: "追踪事件", en: "Trace event" },
  toolTitleSearchSessions: { zh: "搜索会话", en: "Search sessions" },
  toolTitleTraceSession: { zh: "追踪会话", en: "Trace session" },
  toolTitleListModels: { zh: "查看可用模型", en: "List models" },
  toolTitleSubagent: { zh: "创建子智能体", en: "Create subagent" },
  toolTitleSubagentFork: { zh: "派生子智能体", en: "Fork subagent" },
  toolTitleListAgents: { zh: "查看子智能体", en: "List subagents" },
  toolTitleSendMessage: { zh: "发送消息", en: "Send message" },
  toolTitleInterruptAgent: { zh: "中断智能体", en: "Interrupt agent" },
  toolTitleWaitAgent: { zh: "等待消息…", en: "Waiting for messages…" },
  toolTitleSpawnTeammate: { zh: "创建队友", en: "Create teammate" },
  toolTitleCreateTeamTask: { zh: "创建团队任务", en: "Create team task" },
  toolTitleGetTeamTask: { zh: "读取团队任务", en: "Read team task" },
  toolTitleUpdateTeamTask: { zh: "更新团队任务", en: "Update team task" },
  toolTitleListTeamTasks: { zh: "查看团队任务", en: "List team tasks" },
  toolTitleListJobs: { zh: "查看后台任务", en: "List background jobs" },
  toolTitleReadJob: { zh: "读取任务输出", en: "Read job output" },
  toolTitleKillJob: { zh: "取消后台任务", en: "Cancel background job" },
  toolTitleOpenTerminal: { zh: "创建终端", en: "Open terminal" },
  toolTitleReadTerminal: { zh: "读取终端", en: "Read terminal" },
  toolTitleListTerminals: { zh: "查看终端", en: "List terminals" },
  toolTitleSignalTerminal: { zh: "发送终端信号", en: "Signal terminal" },
  toolTitleCloseTerminal: { zh: "关闭终端", en: "Close terminal" },

  // 工作区管理抽屉（WorkspacePanel）：多目录工作区的列表、编辑与错误文案。
  workspaceManage: { zh: "工作区管理", en: "Workspace management" },
  workspaceManageCurrent: { zh: "管理当前工作区…", en: "Manage current workspace…" },
  workspaceName: { zh: "工作区名称", en: "Workspace name" },
  workspaceMainFolder: { zh: "主目录", en: "Main folder" },
  workspaceVscodePending: {
    zh: "保存后加入 VS Code",
    en: "Add to VS Code on save",
  },
  workspaceAdditionalCount: {
    zh: (count: number) => `${messageCount(count)} 个附加目录`,
    en: (count: number) => {
      const n = messageCount(count);
      return `${n} additional folder${n === 1 ? "" : "s"}`;
    },
  },
  workspaceEditTitle: { zh: "编辑工作区", en: "Edit workspace" },
  workspaceCreateTitle: { zh: "新建工作区", en: "New workspace" },
  workspaceNew: { zh: "新建工作区", en: "New workspace" },
  workspaceNewDisabled: {
    zh: "远端连接不能选择本机目录，无法新建工作区",
    en: "Remote connections cannot select local folders, so a new workspace cannot be created",
  },
  workspaceSearchPlaceholder: { zh: "搜索工作区", en: "Search workspaces" },
  workspaceCurrentTag: { zh: "当前", en: "Current" },
  workspaceUnregistered: { zh: "尚未注册", en: "Not registered" },
  workspaceAddAsWorkspace: {
    zh: "用此文件夹新建工作区",
    en: "Create a workspace from this folder",
  },
  workspaceListEmpty: { zh: "还没有工作区", en: "No workspaces yet" },
  workspaceSearchEmpty: { zh: "没有匹配的工作区", en: "No matching workspaces" },
  workspaceCurrentScopeEmpty: {
    zh: "没有与已打开的文件夹匹配的 DSH 工作区。",
    en: "No DSH workspace matches the folders open in VS Code.",
  },
  workspaceFolderCount: {
    zh: (count: number) => `${messageCount(count)} 个目录`,
    en: (count: number) => {
      const n = messageCount(count);
      return `${n} folder${n === 1 ? "" : "s"}`;
    },
  },
  workspaceSessionCount: {
    zh: (count: number) => `${messageCount(count)} 个会话`,
    en: (count: number) => {
      const n = messageCount(count);
      return `${n} session${n === 1 ? "" : "s"}`;
    },
  },
  workspaceBack: { zh: "返回工作区列表", en: "Back to workspaces" },
  workspaceNamePlaceholder: { zh: "输入工作区名称", en: "Enter a workspace name" },
  workspaceNameRequired: { zh: "请输入工作区名称", en: "Enter a workspace name" },
  workspaceFolders: { zh: "目录", en: "Folders" },
  workspaceFolderActions: {
    zh: (path: string) => `目录操作：${path}`,
    en: (path: string) => `Folder actions: ${path}`,
  },
  workspaceUnavailable: { zh: "不可用", en: "Unavailable" },
  workspaceFolderUnavailableHint: {
    zh: "此目录不存在或不是文件夹",
    en: "This folder does not exist or is not a folder",
  },
  workspaceSetMain: { zh: "设为主目录", en: "Set as main folder" },
  workspaceCopyPath: { zh: "复制路径", en: "Copy path" },
  workspaceReveal: { zh: "在资源管理器显示", en: "Reveal in File Explorer" },
  workspaceAddFolder: { zh: "添加文件夹", en: "Add folder" },
  workspaceAddRoot: {
    zh: (path: string) => `添加目录 ${path}`,
    en: (path: string) => `Add folder ${path}`,
  },
  workspaceAddVscodeRoot: {
    zh: (path: string) => `保存后将 ${path} 加入当前 VS Code 工作区，作为根目录。保存前可点击 × 撤回。`,
    en: (path: string) => `Add ${path} as a root of the current VS Code workspace on save. Click × to undo before saving.`,
  },
  workspaceUndoVscodeRoot: {
    zh: (path: string) => `撤回将 ${path} 加入 VS Code 工作区的操作。该目录仍保留在 DSH 工作区中。`,
    en: (path: string) => `Cancel adding ${path} to the VS Code workspace. The folder stays in the DSH workspace.`,
  },
  workspaceAddAll: { zh: "全部添加", en: "Add all" },
  workspaceRootsToAdd: { zh: "VS Code 根目录", en: "VS Code roots" },
  workspaceRemoteNote: {
    zh: "当前为远端连接：不能选择、定位或导入本机目录；仍可修改名称和服务端已有目录。",
    en: "Remote connection: local folders cannot be picked, revealed, or imported. You can still edit the name and the existing server folders.",
  },
  workspaceLocalDisabled: {
    zh: "远端连接不能选择、定位或导入本机目录",
    en: "Remote connections cannot pick, reveal, or import local folders",
  },
  workspaceEffectNote: {
    zh: "目录的修改对该工作区的全部会话生效，已有会话从下一轮开始使用新的目录。",
    en: "Folder changes apply to every session in this workspace. Existing sessions use the new folders from their next turn.",
  },
  workspaceSave: { zh: "保存", en: "Save" },
  workspaceNoFolders: { zh: "还没有目录，请添加文件夹。", en: "No folders yet. Add a folder." },
  workspaceDiscardTitle: { zh: "放弃未保存的更改？", en: "Discard unsaved changes?" },
  workspaceDiscardBody: { zh: "未保存的更改将丢失。", en: "Your unsaved changes will be lost." },
  workspaceDiscardStay: { zh: "继续编辑", en: "Keep editing" },
  workspaceDiscardConfirm: { zh: "放弃更改", en: "Discard changes" },
  workspaceReload: { zh: "重新加载", en: "Reload" },
  workspaceConflictChanged: {
    zh: "此工作区已被其他窗口修改，请重新加载后再编辑。",
    en: "This workspace was changed elsewhere. Reload before editing.",
  },
  workspaceConflictRemoved: { zh: "此工作区已被删除。", en: "This workspace was removed." },
  workspaceItemMissing: {
    zh: "找不到该工作区，可能已被删除。",
    en: "That workspace could not be found; it may have been removed.",
  },
  workspaceManageUnavailable: {
    zh: "当前连接不支持工作区管理。",
    en: "Workspace management is not available on this connection.",
  },
  workspaceErrStale: {
    zh: "工作区已被修改或连接已更新，请重新加载后再保存。",
    en: "The workspace or connection has changed. Reload before saving.",
  },
  workspaceErrInvalid: {
    zh: "工作区名称或目录无效。",
    en: "The workspace name or folders are invalid.",
  },
  workspaceErrUnavailable: {
    zh: "部分目录不可用，请移除或更换后再保存。",
    en: "Some folders are unavailable. Remove or replace them before saving.",
  },
  workspaceErrDenied: { zh: "没有权限执行此操作。", en: "You do not have permission to do this." },
  workspaceErrFailed: { zh: "操作失败，请重试。", en: "The operation failed. Try again." },
  workspaceErrExists: {
    zh: "同名或同路径的工作区已存在。",
    en: "A workspace with this name or folder already exists.",
  },
  workspaceErrPartial: {
    zh: "名称已保存，但目录保存失败，请重试保存目录。",
    en: "The name was saved, but saving the folders failed. Try saving again.",
  },
  workspaceErrInstallationDirectory: {
    zh: "所选文件夹位于 DSH 安装目录内，未添加。",
    en: "The selected folder is inside the DSH installation directory and was not added.",
  },
  workspaceListLabel: { zh: "工作区列表", en: "Workspaces" },
  workspaceFoldersListLabel: { zh: "目录列表", en: "Folders" },
} satisfies Record<string, LocalizedMessage>;

/** 标记名（表的键）——`Marker` 是从这张表**派生**出来的联合类型，不是手抄清单。 */
export type Marker = keyof typeof MESSAGES;

/**
 * **VS Code 原生 UI 面向的标记**：表里标了 `vscode: true` 的那些键，在这里列一次。
 *
 * 为什么不直接从表里筛：这份清单要能被**离线测试**读到，而 `hostText.ts` 依赖
 * `vscode`（测试进程里 import 不进来）。所以放在本模块（无任何运行时依赖），
 * `hostText.ts` 与 `scripts/i18n.test.ts` 都 import 它。
 *
 * `asMessageTable()` 在运行时核对它与表里的 `vscode: true` 标记**完全一致**——
 * 漏写一条会抛，多写一条也会抛，不存在「两处悄悄漂开」。
 */
export const VSCODE_FACING_MARKERS = [
  "authNeedsToken",
  "authUnavailable",
  "authTokenRejected",
  // 没有回显的那条提交被判「受理了却没落盘」：原生提示里的失败细节（见 controller 的
  // `reportLostSubmission`；有回显时这条原因只进失败行，两种收场共用同一句话）
  "sendNotPersisted",
  "serverSpawnFailed",
  "serverNotReady",
  "serverUnreachable",
  "serverLogTail",
  "tlsCaFile",
  "tlsUntrusted",
  "tlsHostname",
  "tlsExpired",
  "tlsInvalid",
] satisfies readonly Marker[];

/**
 * 取某条消息的**英文源串**（`vscode.l10n.t` 的 key）。
 *
 * `vscode.l10n` 的 key 是英文源串而不是自定义 id，所以要求这一条的 `en` 是
 * **纯字符串**（带参数的用 `{0}` 占位，见 `hostText.ts` 的 `arg: true`）。
 * 若这条登记成了函数，这里直接抛——那种形态没有可供 l10n 查表的源串。
 *
 * 顺带核对 `VSCODE_FACING_MARKERS` 与表里 `vscode: true` 的条目完全一致
 * （两处都在这一个文件里，落在这里检查就不必担心初始化顺序）。
 */
export function englishSource(key: Marker): string {
  assertVscodeFacingList();
  const explicit = (MESSAGES[key] as LocalizedMessage).l10n;
  if (explicit !== undefined) return explicit;
  const value = MESSAGES[key].en;
  if (typeof value !== "string") {
    throw new Error(
      `${key} 的 en 是函数：VS Code 的 l10n key 必须是英文**源串**——` +
        "要么把 en 写成 {0} 占位的字符串，要么在这一条上加 `l10n: \"...{0}...\"`",
    );
  }
  return value;
}

/** `VSCODE_FACING_MARKERS` 必须与表里标了 `vscode: true` 的条目一模一样。 */
export function assertVscodeFacingList(): void {
  const table = asMessageTable(MESSAGES);
  const declared = (Object.keys(table) as Marker[])
    .filter((key) => table[key].vscode === true)
    .sort();
  const listed = [...VSCODE_FACING_MARKERS].sort();
  if (declared.join("|") !== listed.join("|")) {
    throw new Error(
      "VSCODE_FACING_MARKERS 与表里 `vscode: true` 的条目不一致：\n" +
        `  标了 vscode: true：${declared.join("、") || "（无）"}\n` +
        `  VSCODE_FACING_MARKERS：${listed.join("、") || "（无）"}`,
    );
  }
}
