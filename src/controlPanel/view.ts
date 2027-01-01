/**
 * 控制面板视图状态：把控制器暴露的实际连接、原生配置、管理器快照与诊断信息
 * **组装成契约里的 `ControlPanelViewState`**（纯函数，便于离线断言）。
 *
 * 三条边界都在这一层守住：
 * - `live` 原样取 `controller.controlPanelState`（实际地址不拿配置冒充）；
 * - `capabilities` 只由宿主的控制权限与配置派生，面板不自己推断；
 * - 诊断只收脱敏后的值：`redactSecrets` 与管理器日志同源，**不包含启动命令原文**。
 */
import { redactSecrets } from "../dsh/supervisorManager";
import type {
  ControlPanelCapabilities,
  ControlPanelDiagnostics,
  ControlPanelExternalState,
  ControlPanelLiveState,
  ControlPanelOwnership,
  ControlPanelPending,
  ControlPanelTarget,
  ControlPanelViewState,
} from "../shared/controlPanel";
import { readControlPanelSettings, type SettingsReader } from "./settings";

/** 管理器 `snapshot()` 里控制面板用到的那部分（只用只读字段，便宜、无探测）。 */
export interface PanelServerSnapshot {
  target?: ControlPanelTarget;
  status: {
    state: string;
    info?: { baseUrl?: string; ownership?: ControlPanelOwnership };
    detail?: string;
  };
  ownership?: ControlPanelOwnership;
  activeBaseUrl?: string;
  externalUrl?: string;
  hostCount?: number;
  state?: { supervisorPid?: number; serverPid?: number };
  pendingSettings?: readonly string[];
  rendezvousDirectory: string;
  logPath: string;
}

export interface ControlPanelViewInput {
  live: ControlPanelLiveState;
  reader: SettingsReader;
  server: PanelServerSnapshot;
  /** 内部命令可执行档（`stop` 才代表本窗口持有活的内部控制连接）。 */
  internalAction: "disabled" | "start" | "connect" | "stop";
  remote: boolean;
  language: "zh" | "en";
  /** 已由 `server.logTail()` 脱敏的日志尾部；没有时不带。 */
  logTail?: string;
}

/** `dshChat.language` → 面板语言：`auto`（或坏值）跟随 VS Code 显示语言。 */
export function resolvePanelLanguage(setting: unknown, vscodeLanguage: unknown): "zh" | "en" {
  if (setting === "zh-cn") return "zh";
  if (setting === "en") return "en";
  return typeof vscodeLanguage === "string" && vscodeLanguage.toLowerCase().startsWith("zh") ? "zh" : "en";
}

/**
 * 外部服务展示态（契约的 `ControlPanelExternalState`）。
 *
 * F1 的归属与配置分开：`externalIsInternal`（内部曾占外部地址）必须显示成
 * `occupied`，绝不能被「配置了一个可达地址」当成可用外部服务。
 */
export function externalStateOf(
  live: ControlPanelLiveState,
  configured: boolean,
): ControlPanelExternalState {
  if (live.target === "external" && live.connection === "connected") return "connected";
  if (!configured) return "unconfigured";
  if (live.externalIsInternal) return "occupied";
  if (live.needsToken) return "needsAuth";
  if (live.target === "external" && live.connection === "connecting") return "checking";
  return live.externalReachable ? "available" : "unreachable";
}

/**
 * 宿主派生的只读能力位。
 *
 * - 停止/重启内部 DSH 的许可只看 `internalAction === "stop"`（本窗口持有当前命令/分组的
 *   活内控连接）；配置了内部命令不等于有权停它；
 * - 打开浏览器要求当前确有连接且不是桌面端目标；打开桌面端只要求配置了可执行文件
 *   （打开应用不改连接，桌面端进程生死不归扩展管）。
 */
export function capabilitiesOf(
  live: ControlPanelLiveState,
  settings: ReturnType<typeof readControlPanelSettings>,
  internalAction: "disabled" | "start" | "connect" | "stop",
  remote: boolean,
): ControlPanelCapabilities {
  const internalConfigured = settings.command.trim().length > 0;
  const externalConfigured = settings.url.trim().length > 0;
  const desktopConfigured = settings.desktopExecutable.trim().length > 0;
  const internalControlled = internalConfigured && internalAction === "stop";
  const desktopConnected = live.target === "desktop" && live.connection === "connected";
  const canOpenBrowser = live.connection === "connected" && live.target !== "desktop" && Boolean(live.baseUrl);
  const canOpenDesktop = desktopConfigured;
  return {
    internalConfigured,
    externalConfigured,
    desktopConfigured,
    internalControlled,
    hasControlForRestart: internalControlled,
    externalState: externalStateOf(live, externalConfigured),
    canOpenBrowser,
    canOpenDesktop,
    desktopConnected,
    remote,
  };
}

/** 管理器的 `pendingSettings` → 契约的六个待生效布尔位（其余两项即时生效，不在表内）。 */
export function pendingOf(pendingSettings: readonly string[] | undefined): ControlPanelPending {
  const pending = new Set(pendingSettings ?? []);
  return {
    command: pending.has("command"),
    url: pending.has("url"),
    desktopExecutable: pending.has("desktopExecutable"),
    internalCaFile: pending.has("internalCaFile"),
    externalCaFile: pending.has("externalCaFile"),
    trustSystemCertificates: pending.has("trustSystemCertificates"),
  };
}

/** 当前连接目标的归属：外部/桌面端由目标本身决定，内部取管理器的共享关系。 */
export function ownershipOf(
  live: Pick<ControlPanelLiveState, "target">,
  server: Pick<PanelServerSnapshot, "ownership" | "status">,
): ControlPanelOwnership | undefined {
  if (live.target === "external") return "external";
  if (live.target === "desktop") return "desktop";
  return server.ownership ?? server.status.info?.ownership;
}

/** 结构化诊断（已脱敏）。**绝不放启动命令、令牌或用户信息**。 */
export function diagnosticsOf(
  input: Pick<ControlPanelViewInput, "live" | "server" | "logTail">,
): ControlPanelDiagnostics {
  const { live, server } = input;
  const redact = (text: string | undefined): string | undefined =>
    text === undefined ? undefined : redactSecrets(text);
  const ownership = ownershipOf(live, server);
  const processes =
    server.state !== undefined &&
    (server.state.supervisorPid !== undefined || server.state.serverPid !== undefined)
      ? {
          supervisorPid: server.state.supervisorPid,
          serverPid: server.state.serverPid,
        }
      : undefined;
  return {
    serverState: server.status.state,
    target: live.target,
    baseUrl: redact(live.baseUrl ?? server.activeBaseUrl),
    ownership,
    hostCount: server.hostCount,
    detail: redact(live.detail ?? server.status.detail),
    processes,
    rendezvousDirectory: server.rendezvousDirectory,
    logPath: server.logPath,
    extensionLogChannel: "DSH Chat",
    logTail: redact(input.logTail),
  };
}

/** 一次完整的视图快照（整份替换；面板自行保留未保存的表单编辑）。 */
export function buildControlPanelViewState(input: ControlPanelViewInput): ControlPanelViewState {
  const settings = readControlPanelSettings(input.reader);
  return {
    live: { ...input.live },
    settings,
    capabilities: capabilitiesOf(input.live, settings, input.internalAction, input.remote),
    pending: pendingOf(input.server.pendingSettings),
    diagnostics: diagnosticsOf(input),
    language: input.language,
  };
}

/** 翻译函数形状（宿主传 `vscode.l10n.t.bind(...)`；测试传记录桩）。 */
export type Localize = (message: string, ...args: unknown[]) => string;

/**
 * 复制用的诊断文本（与面板显示的诊断条目同源）。
 *
 * 文案复用旧诊断弹窗登记在 `l10n/bundle.l10n.zh-cn.json` 的英文源串（跟随 VS Code
 * 显示语言），这里只负责拼装；`detail` / `logTail` 已是原始文本，不翻译。
 */
export function diagnosticsCopyText(diagnostics: ControlPanelDiagnostics, t: Localize): string {
  const lines: string[] = [];
  if (diagnostics.serverState !== undefined) {
    lines.push(t("Server state: {0}", diagnostics.serverState));
  }
  if (diagnostics.target === "external") {
    lines.push(t("Connection target: {0}", t("external DSH (dshChat.url)")));
  } else if (diagnostics.target === "desktop") {
    lines.push(t("Connection target: {0}", t("DSH desktop app (its built-in service)")));
  } else if (diagnostics.target === "internal") {
    lines.push(t("Connection target: {0}", t("internal DSH (supervisor)")));
  } else {
    lines.push(t("Connection target: not chosen yet"));
  }
  if (diagnostics.baseUrl) lines.push(t("Address: {0}", diagnostics.baseUrl));
  if (diagnostics.ownership) {
    lines.push(
      t(
        "Started by this extension: {0}",
        diagnostics.ownership === "external"
          ? t("no (external dshChat.url)")
          : diagnostics.ownership === "desktop"
            ? t("no (the DSH desktop app runs it)")
            : diagnostics.ownership === "self"
              ? t("yes, by this window")
              : t("yes, by another window (shared)"),
      ),
    );
    if (diagnostics.hostCount !== undefined) {
      lines.push(
        t(
          "Shared with other VS Code windows: {0}",
          diagnostics.ownership === "self"
            ? t("this window started the supervisor, {0} window(s) in total", diagnostics.hostCount)
            : diagnostics.ownership === "peer"
              ? t("using the supervisor of another window, {0} window(s) in total", diagnostics.hostCount)
              : diagnostics.ownership === "desktop"
                ? t("no (the DSH desktop app serves it)")
                : t("no (external dshChat.url)"),
        ),
      );
    }
  }
  if (diagnostics.detail) lines.push(t("Detail: {0}", diagnostics.detail));
  if (diagnostics.processes) {
    lines.push(
      t(
        "Server processes: supervisor {0}{1}",
        diagnostics.processes.supervisorPid ?? t("none"),
        diagnostics.processes.serverPid === undefined ? "" : `, dsh ${diagnostics.processes.serverPid}`,
      ),
    );
  }
  if (diagnostics.rendezvousDirectory) {
    lines.push(t("Supervisor directory: {0}", diagnostics.rendezvousDirectory));
  }
  if (diagnostics.logPath) lines.push(t("Supervisor log: {0}", diagnostics.logPath));
  lines.push(t("Extension log: the “DSH Chat” output channel"));
  if (diagnostics.logTail) lines.push(t("Log tail:\n{0}", diagnostics.logTail));
  return lines.join("\n");
}
