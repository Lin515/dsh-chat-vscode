/**
 * DSH 控制面板的共享契约（宿主、控制器与独立浏览器面板共用）。
 *
 * 本文件是纯类型与纯常量：不依赖 vscode、DOM 或 React。面板是独立的编辑器标签页
 * （独立浏览器 bundle），与聊天 webview 不共享页面实例，只共享这一份消息与状态形状。
 *
 * 三条边界：
 * - **实际连接、配置与权限是三个轴。** `live` 只描述此刻真实的连接（地址取自实际连接，
 *   不用配置冒充）；`settings` 是原生设置的原值；`capabilities` 是宿主按此刻权限派生的
 *   只读结论（例如本窗口是否持有活的内部控制连接）。面板不推断控制权限。
 * - **面板只发请求，不直接改控制器的状态。** 动作由宿主转交控制器，预检、确认与
 *   切换决策都在控制器内完成；面板只渲染宿主推送的状态。
 * - **每次请求都要有回帧。** `refresh` 与 `action` 结算后宿主回一帧 `state`（即便内容
 *   未变），`setSetting` 回 `settingsResult`，复制诊断回 `copyResult`。面板发出的
 *   `refresh` / `action` 带 `requestId`，宿主只在对应请求的最终 `state` 帧原样带回，
 *   面板据此精确结束本地等待态；普通快照、复核开始、写设置或其它请求的回帧不结算。
 */

/** 控制面板编辑器标签页的 viewType（宿主创建面板、注册恢复与唯一实例都认它）。 */
export const CONTROL_PANEL_VIEW_TYPE = "dshChat.controlPanel";

/** 面板编辑的全部设置项，顺序即界面与宿主校验的稳定顺序。 */
export const CONTROL_PANEL_SETTING_KEYS = [
  "autoConnect",
  "command",
  "url",
  "desktopExecutable",
  "supervisorIdleSec",
  "internalCaFile",
  "externalCaFile",
  "trustSystemCertificates",
] as const;

export type ControlPanelSettingKey = (typeof CONTROL_PANEL_SETTING_KEYS)[number];

/**
 * 每项原生设置的作用域（与 package.json 的 `scope` 一致）。
 *
 * - `window`：只作用于当前窗口（`autoConnect`）；
 * - `machine`：机器级设置，禁止工作区覆盖；Remote 窗口写入并作用于远程机器。
 */
export const CONTROL_PANEL_SETTING_SCOPES: Record<ControlPanelSettingKey, "window" | "machine"> = {
  autoConnect: "window",
  command: "machine",
  url: "machine",
  desktopExecutable: "machine",
  supervisorIdleSec: "machine",
  internalCaFile: "machine",
  externalCaFile: "machine",
  trustSystemCertificates: "machine",
};

/** 面板编辑的原生设置原值（与 `package.json` 的 `dshChat.*` 一一对应）。 */
export interface ControlPanelSettings {
  autoConnect: boolean;
  command: string;
  url: string;
  desktopExecutable: string;
  supervisorIdleSec: number;
  internalCaFile: string;
  externalCaFile: string;
  trustSystemCertificates: boolean;
}

/** 任一原生设置项的运行时取值（宿主写回与逐字段校验共用）。 */
export type ControlPanelSettingValue = ControlPanelSettings[ControlPanelSettingKey];

/** 连接状态（与控制器 `controlPanelState.connection` 同形）。 */
export type ControlPanelConnectionStatus = "connected" | "connecting" | "stopped" | "error";

/** 当前连接实际使用的服务种类。 */
export type ControlPanelTarget = "internal" | "external" | "desktop";

/**
 * 控制器 `controlPanelState` 的原样投影（`ControlPanelViewState.live`）。
 *
 * - `baseUrl` 是**实际连接**的地址，未连接时缺省；配置地址只在 `settings.url`；
 * - `externalIsInternal`：外部地址此刻由内部 DSH 占用（F1：内部曾占外部地址）；
 * - `externalReachable` / `needsToken`：最近一次只读探测的结论；
 * - `unresponsive`：已连接但服务不回应；`busy`：控制器正在执行一次用户动作。
 */
export interface ControlPanelLiveState {
  connection: ControlPanelConnectionStatus;
  target?: ControlPanelTarget;
  baseUrl?: string;
  detail?: string;
  internalRunning: boolean;
  desktopRunning: boolean;
  externalIsInternal: boolean;
  externalReachable: boolean;
  needsToken: boolean;
  unresponsive: boolean;
  busy: boolean;
}

/**
 * 外部服务的展示态（宿主按 `live`、配置与实际探测结论派生）。
 *
 * `unconfigured` 未配置地址；`checking` 正在检测；`occupied` 地址被内部 DSH 占用
 * （绝不当作外部服务连接）；`unreachable` 不可达但仍可尝试；`available` 可达未连接；
 * `needsAuth` 需要访问令牌；`connected` 当前连接就是外部 DSH。
 */
export const CONTROL_PANEL_EXTERNAL_STATES = [
  "unconfigured",
  "checking",
  "occupied",
  "unreachable",
  "available",
  "needsAuth",
  "connected",
] as const;

export type ControlPanelExternalState = (typeof CONTROL_PANEL_EXTERNAL_STATES)[number];

/**
 * 宿主按当前连接、原生设置与控制权限派生的只读能力。
 *
 * - `internalControlled`：本窗口持有**活的内部控制连接**，是停止内部 DSH 的唯一许可
 *   （未配置、目标不是内部或没有真实控制连接时为 `false`）；
 * - `hasControlForRestart`：此刻可发起内部重启（至少与 `internalControlled` 同时成立，
 *   由宿主按控制器判断；面板的重启按钮只看这一位）；
 * - `canOpenBrowser` / `canOpenDesktop`：打开入口此刻是否可用（宿主按已连接与已配置
 *   判断；打开不会启动、切换或接管连接）；
 * - `desktopConnected`：当前连接的目标就是桌面端内置服务；
 * - `remote`：当前是 Remote 窗口（机器级设置写入并使用于远程机器）。
 */
export interface ControlPanelCapabilities {
  internalConfigured: boolean;
  /** 原生命令含换行；只能在原生设置中编辑，面板不下发命令内容。 */
  commandMultiline?: boolean;
  externalConfigured: boolean;
  desktopConfigured: boolean;
  internalControlled: boolean;
  hasControlForRestart: boolean;
  externalState: ControlPanelExternalState;
  /** 只读复核期间，同址仍显示已连接，但不能按旧结论设置令牌或重新连接。 */
  externalChecking?: boolean;
  canOpenBrowser: boolean;
  canOpenDesktop: boolean;
  desktopConnected: boolean;
  remote: boolean;
}

/**
 * 已保存但尚未生效的设置项。
 *
 * `autoConnect` 只更新自动连接许可（立即生效），`supervisorIdleSec` 由守护进程热读取
 * （立即生效），二者不进这张表。其余六项的生效时机：
 * - `command`：下次启动或接入新命令对应的内部组；
 * - `url`：下次连接外部 DSH；
 * - `desktopExecutable`：下次启动或连接桌面端；
 * - `internalCaFile` / `externalCaFile` / `trustSystemCertificates`：下次连接对应目标。
 *
 * 宿主按字段与最近采用值比较，未使用过的字段以激活时的配置为基线；面板只负责展示待生效徽标与相应的快捷操作。
 */
export interface ControlPanelPending {
  command: boolean;
  url: boolean;
  desktopExecutable: boolean;
  internalCaFile: boolean;
  externalCaFile: boolean;
  trustSystemCertificates: boolean;
}

/** 诊断里的服务归属（宿主把共享关系与启动方折成一个稳定枚举）。 */
export type ControlPanelOwnership = "self" | "peer" | "external" | "desktop";

/**
 * 结构化诊断（已脱敏：不含访问令牌、不含启动命令原文）。
 *
 * `detail` 与 `logTail` 是原始文本（可能含服务端/传输层原始报错），显示时原样呈现、
 * 不翻译。`logTail` 已由宿主经 `redactSecrets` 处理。
 */
export interface ControlPanelDiagnostics {
  /** 后台状态（`ServerStatus.state` 的原值，如 `ready`）。 */
  serverState?: string;
  target?: ControlPanelTarget;
  /** 当前生效的实际地址。 */
  baseUrl?: string;
  ownership?: ControlPanelOwnership;
  /** 这一套后台上的共享窗口数。 */
  hostCount?: number;
  /** 原始错误/说明文本，不翻译。 */
  detail?: string;
  processes?: { supervisorPid?: number; serverPid?: number };
  rendezvousDirectory?: string;
  /** 守护进程日志文件路径。 */
  logPath?: string;
  /** 扩展日志输出通道名（例如 `DSH Chat`）。 */
  extensionLogChannel?: string;
  /** 已脱敏的守护进程日志尾部。 */
  logTail?: string;
}

/** 宿主推送给面板的完整状态（整份替换；面板自行保留未保存的表单编辑）。 */
export interface ControlPanelViewState {
  live: ControlPanelLiveState;
  settings: ControlPanelSettings;
  capabilities: ControlPanelCapabilities;
  pending: ControlPanelPending;
  diagnostics: ControlPanelDiagnostics;
  /** 面板界面语言（宿主按 `dshChat.language` 算好；auto 跟随 VS Code 显示语言）。 */
  language: "zh" | "en";
}

/**
 * 面板可请求的宿主动作（只发请求；确认、预检与结果提示由控制器与宿主负责）。
 *
 * 宿主 → 控制器的映射：
 * - `startInternal` → `controller.startInternal()`
 * - `connectInternal` → `controller.connectInternal()`
 * - `connectExternal` → `controller.connectExternal()`
 * - `startDesktop` → `controller.startDesktop()`
 * - `connectDesktop` → `controller.connectDesktop()`
 * - `restartInternal` → `controller.restart()`（控制器内统一确认共享影响）
 * - `stopInternal` → `controller.stopServer()`（控制器内统一确认共享影响；未持控制权为 no-op）
 * - `stopReconnect` → `controller.stopReconnect()`（断开本窗口 / 停止重连，不碰后台）
 * - `setToken` → `controller.setToken()`
 * - `openInBrowser` → `controller.openInBrowser()`
 * - `openDesktop` → `controller.openDesktop()`
 * - `showLogs` → `vscode.commands.executeCommand("dshChat.showLogs")`
 */
export const CONTROL_PANEL_ACTIONS = [
  "startInternal",
  "connectInternal",
  "connectExternal",
  "startDesktop",
  "connectDesktop",
  "restartInternal",
  "stopInternal",
  "stopReconnect",
  "setToken",
  "openInBrowser",
  "openDesktop",
  "showLogs",
] as const;

export type ControlPanelAction = (typeof CONTROL_PANEL_ACTIONS)[number];

/** `setSetting` 写入失败时宿主回传的稳定分类（面板据此显示双语提示）。 */
export type ControlPanelSettingsErrorCode = "invalid" | "unavailable" | "failed";

/** 宿主 → 面板的消息。 */
export type ControlPanelHostToWebview =
  | {
      type: "state";
      state: ControlPanelViewState;
      /** 仅由对应 `refresh` / `action` 的最终回帧带回；普通快照没有此字段。 */
      requestId?: string;
    }
  | { type: "focus"; section: "diagnostics" }
  | {
      type: "settingsResult";
      ok: boolean;
      /** 这次写入的字段；宿主可缺省（例如整批设置写入失败）。 */
      key?: ControlPanelSettingKey;
      code?: ControlPanelSettingsErrorCode;
    }
  | { type: "copyResult"; ok: boolean };

/**
 * 面板 → 宿主：一次只写一项原生设置。
 *
 * 类型按字段取值收窄；宿主收到后仍须逐字段验形状（例如 `supervisorIdleSec` 是
 * 5–600 的整数、文本字段是字符串），再按配置作用域写回同一份原生设置。
 */
export type ControlPanelSetSetting = {
  [K in ControlPanelSettingKey]: {
    type: "setSetting";
    key: K;
    value: ControlPanelSettings[K];
  };
}[ControlPanelSettingKey];

/** 面板 → 宿主的消息。 */
export type ControlPanelWebviewToHost =
  /** 页面就绪，请求首帧 `state`。 */
  | { type: "ready" }
  /** 只读强制复核（`controller.refreshControlPanel()`）；不启动、不切换、不接管。 */
  | { type: "refresh"; requestId?: string }
  | ControlPanelSetSetting
  | { type: "action"; action: ControlPanelAction; requestId?: string }
  /** 复制宿主推送的最新诊断文本（宿主持有原文，面板不回传可被改写的文本）。 */
  | { type: "copyDiagnostics" }
  /** 在 VS Code 原生设置页打开 dshChat 配置。 */
  | { type: "openNativeSettings" };
