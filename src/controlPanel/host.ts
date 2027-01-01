/**
 * DSH 控制面板的**宿主**：编辑器里的单例 WebviewPanel（独立浏览器 bundle），
 * 负责 CSP/本地资源、可见时按便宜快照推送、设置写回、动作转交、诊断脱敏与复制。
 *
 * 所有连接决策仍在控制器 / 管理器里：这里只把面板请求转成已有公共方法，
 * **不自己连接、启动、切换、接管或探测**；`refresh` 走控制器只读强复核。
 * 配置改动走原生设置：写回同一份 `dshChat.*`，machine 级设置只写用户级，
 * `autoConnect` 写回当前生效的工作区覆盖层，不弹重载窗口提示。
 */
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { isMultiline } from "../shared/serviceSettings";
import {
  CONTROL_PANEL_ACTIONS,
  CONTROL_PANEL_SETTING_SCOPES,
  CONTROL_PANEL_VIEW_TYPE,
  type ControlPanelAction,
  type ControlPanelHostToWebview,
  type ControlPanelLiveState,
  type ControlPanelSettingKey,
  type ControlPanelViewState,
} from "../shared/controlPanel";
import {
  autoConnectWriteScope,
  isControlPanelSettingKey,
  isServiceSettingKey,
  validateControlPanelSetting,
  type ControlPanelSettingValue,
  type SettingInspection,
} from "./settings";
import {
  buildControlPanelViewState,
  diagnosticsCopyText,
  REDACTED_PLACEHOLDER,
  redactPanelText,
  resolvePanelLanguage,
  type ControlPanelViewInput,
  type PanelServerSnapshot,
} from "./view";

/**
 * 「在 VS Code 设置中打开本扩展配置」的固定查询（与聊天 webview 同一入口）。
 * 拆开拼接，避免 `@ext:` 被宿主源码扫描当成发给 webview 的文案标记。
 */
export const CONTROL_PANEL_EXTENSION_SETTINGS_QUERY = ["@", "ext:Lin515.dsh-chat"].join("");

/** 原生设置页标签标题的 l10n 源串（中文见 `l10n/bundle.l10n.zh-cn.json`）。 */
const PANEL_TITLE = "DSH Control Panel";
const DEFAULT_POLL_MS = 500;
const LOG_TAIL_LINES = 12;
const MAX_COPY_LENGTH = 200_000;

/**
 * 面板用到的控制器公共面（结构子集）：`ChatController` 天然满足；
 * 测试只需注入这份接口的假实现。
 */
export interface ControlPanelController {
  readonly controlPanelState: ControlPanelLiveState;
  readonly internalAction: "disabled" | "start" | "connect" | "stop";
  refreshControlPanel(): Promise<void>;
  startInternal(): Promise<void>;
  connectInternal(): Promise<void>;
  connectExternal(): Promise<void>;
  startDesktop(): Promise<void>;
  connectDesktop(): Promise<void>;
  restart(): Promise<void>;
  stopServer(): Promise<boolean>;
  stopReconnect(): void;
  setToken(): Promise<void>;
  openInBrowser(): Promise<void>;
  openDesktop(): Promise<void>;
}

/** 面板用到的管理器只读面（`snapshot()` 与已脱敏的 `logTail()`）。 */
export interface ControlPanelServer {
  snapshot(): PanelServerSnapshot;
  logTail(lines?: number): string;
}

export interface ControlPanelHostOptions {
  controller: ControlPanelController;
  server: ControlPanelServer;
  /** 每次调用都重读 `dshChat.*`（不能用激活期快照）。 */
  config: () => vscode.WorkspaceConfiguration;
  extensionUri: vscode.Uri;
  log?: (line: string) => void;
  /** 面板可见时读取便宜快照的间隔（测试可缩短）。 */
  pollIntervalMs?: number;
  /** 原生配置写入成功后立即应用（扩展传入与配置事件同一套应用函数）。 */
  applySettings?: () => void;
}

export class ControlPanelHost implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private panelListeners: vscode.Disposable[] = [];
  private readonly owned: vscode.Disposable[] = [];
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private serializer: vscode.Disposable | undefined;
  private ready = false;
  private visible = false;
  private pendingFocus = false;
  private lastKey: string | undefined;
  private logTail: string | undefined;
  private rechecking: Promise<void> | undefined;
  private disposed = false;

  constructor(private readonly options: ControlPanelHostOptions) {}

  /**
   * 打开或带到前台**唯一**的控制面板标签页。
   * `section: "diagnostics"` 供旧「显示诊断信息」命令聚焦诊断区。
   */
  open(section?: "diagnostics"): vscode.WebviewPanel | undefined {
    if (this.disposed) return undefined;
    if (this.panel) {
      // 焦点先记为待处理，等面板确实可见且已就绪再发；隐藏时直接 post 会丢。
      if (section === "diagnostics") this.pendingFocus = true;
      this.panel.reveal(undefined, false);
      if (this.panel.visible === true) {
        this.visible = true;
        this.startPolling();
      }
      this.deliverPendingFocus();
      // 打开/带前是显式复核点：只读重查归属与两轴，不启动、不切换、不接管。
      void this.refreshAndPush();
      return this.panel;
    }
    const panel = vscode.window.createWebviewPanel(
      CONTROL_PANEL_VIEW_TYPE,
      vscode.l10n.t(PANEL_TITLE),
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      this.webviewOptions(),
    );
    this.attachPanel(panel, section === "diagnostics");
    return panel;
  }

  /**
   * 注册恢复序列化器：重开工作区时 VS Code 会重建控制面板标签页。
   * 必须在激活期**同步**注册（恢复面板可能正是扩展被激活的原因）。
   */
  registerSerializer(): vscode.Disposable {
    const registration = vscode.window.registerWebviewPanelSerializer(CONTROL_PANEL_VIEW_TYPE, {
      deserializeWebviewPanel: (panel: vscode.WebviewPanel) => {
        this.restorePanel(panel);
        return Promise.resolve();
      },
    });
    this.serializer = registration;
    return registration;
  }

  /** 测试与内部使用：当前是否存在面板（单例断言）。 */
  get hasPanel(): boolean {
    return this.panel !== undefined;
  }

  private restorePanel(panel: vscode.WebviewPanel): void {
    if (this.disposed) {
      panel.dispose();
      return;
    }
    if (this.panel && this.panel !== panel) {
      // 单例：已有面板时恢复出来的第二份立刻关掉，把已有的带到前台。
      this.panel.reveal(undefined, false);
      panel.dispose();
      return;
    }
    this.attachPanel(panel, false);
  }

  private attachPanel(panel: vscode.WebviewPanel, focusDiagnostics: boolean): void {
    this.panel = panel;
    this.ready = false;
    this.pendingFocus = focusDiagnostics;
    this.lastKey = undefined;
    this.logTail = undefined;
    this.visible = panel.visible === true;
    panel.title = vscode.l10n.t(PANEL_TITLE);
    panel.iconPath = vscode.Uri.joinPath(this.options.extensionUri, "media", "icon.svg");
    panel.webview.options = this.webviewOptions();
    panel.webview.html = this.html(panel.webview);
    this.panelListeners.push(
      panel.webview.onDidReceiveMessage((message: unknown) => {
        // 帧来自 webview：形状不受类型系统约束，处理异常留在日志里，不变成未处理拒绝。
        void this.handleMessage(message).catch((error: unknown) => {
          this.log(`[controlPanel] 处理消息失败：${error instanceof Error ? error.message : String(error)}`);
        });
      }),
      panel.onDidDispose(() => this.onPanelDisposed(panel)),
      panel.onDidChangeViewState(() => this.onViewStateChanged(panel)),
    );
    if (this.visible) this.startPolling();
  }

  private onPanelDisposed(panel: vscode.WebviewPanel): void {
    if (this.panel !== panel) return;
    this.stopPolling();
    this.disposePanelListeners();
    this.panel = undefined;
    this.ready = false;
    this.visible = false;
    this.pendingFocus = false;
    this.lastKey = undefined;
    this.logTail = undefined;
  }

  private onViewStateChanged(panel: vscode.WebviewPanel): void {
    if (panel !== this.panel) return;
    const visible = panel.visible === true;
    if (visible && !this.visible) {
      this.visible = true;
      // 重新可见：读一次日志尾部并立刻按变化补一帧，不强制重新探测。
      this.logTail = this.readLogTail();
      this.pushIfChanged(false);
    }
    this.visible = visible;
    if (visible) {
      this.startPolling();
      this.deliverPendingFocus();
    } else {
      this.stopPolling();
    }
  }

  private startPolling(): void {
    if (this.pollTimer !== undefined || this.disposed) return;
    const interval = this.options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.pollTimer = setInterval(() => this.pushIfChanged(false), interval);
    // 不让面板轮询单独拖住测试/宿主退出；浏览器/Node 的定时器句柄按各自实现处理。
    (this.pollTimer as unknown as { unref?: () => void }).unref?.();
  }

  private stopPolling(): void {
    if (this.pollTimer !== undefined) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  /** 定时（仅可见时）读取便宜快照，只在内容变化时推送；绝不在这里调用强制探测。 */
  private pushIfChanged(force: boolean): void {
    if (this.disposed || !this.panel || !this.ready || !this.visible) return;
    const state = this.buildState();
    const key = JSON.stringify(state);
    if (!force && key === this.lastKey) return;
    this.lastKey = key;
    this.post({ type: "state", state });
  }

  /**
   * 显式回帧（ready / refresh / action 结算 / 写设置后）：即便内容没变也发。
   * 只有 `refresh` / `action` 的最终回帧才携带对应请求的 `requestId`。
   */
  private pushState(requestId?: string): void {
    if (this.disposed || !this.panel || !this.ready) return;
    const state = this.buildState();
    this.lastKey = JSON.stringify(state);
    this.post({ type: "state", state, ...(requestId === undefined ? {} : { requestId }) });
  }

  private buildState(): ControlPanelViewState {
    const config = this.options.config();
    const input: ControlPanelViewInput = {
      live: this.options.controller.controlPanelState,
      reader: config,
      server: this.options.server.snapshot(),
      internalAction: this.options.controller.internalAction,
      remote: typeof vscode.env.remoteName === "string" && vscode.env.remoteName.length > 0,
      language: resolvePanelLanguage(config.get<unknown>("language"), vscode.env.language),
      logTail: this.logTail,
      checking: this.rechecking !== undefined,
    };
    return buildControlPanelViewState(input);
  }

  private readLogTail(): string | undefined {
    const target = this.options.controller.controlPanelState.target;
    // 只有内部目标（或还没选路时）的内控日志与当前连接相关；外部/桌面端不带这段。
    if (target === "external" || target === "desktop") return undefined;
    try {
      // 读入即脱敏：日志原文不落字段、不进状态帧，复制与展示都只用这一份。
      return redactPanelText(this.options.server.logTail(LOG_TAIL_LINES));
    } catch {
      return undefined;
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
    if (this.disposed || typeof raw !== "object" || raw === null) return;
    const message = raw as {
      type?: unknown;
      key?: unknown;
      value?: unknown;
      action?: unknown;
      requestId?: unknown;
    };
    if (typeof message.type !== "string") return;
    // 请求标识只原样回传，不参与任何连接或配置决策；非法形状当作未携带。
    const requestId =
      typeof message.requestId === "string" && message.requestId.length > 0 && message.requestId.length <= 128
        ? message.requestId
        : undefined;
    switch (message.type) {
      case "ready":
        await this.onReady();
        break;
      case "refresh":
        await this.refreshAndPush(requestId);
        break;
      case "setSetting":
        await this.onSetSetting(message.key, message.value);
        break;
      case "action":
        await this.onAction(message.action, requestId);
        break;
      case "copyDiagnostics":
        await this.onCopyDiagnostics();
        break;
      case "openNativeSettings":
        await this.onOpenNativeSettings();
        break;
      default:
        // 不认识的帧一律忽略（不执行任意命令，也不回帧）。
        break;
    }
  }

  private async onReady(): Promise<void> {
    if (!this.panel) return;
    this.ready = true;
    this.logTail = this.readLogTail();
    // 先把待处理的诊断焦点送出（仅可见时），再给一帧便宜快照让面板不等检测就能显示。
    this.deliverPendingFocus();
    this.pushState();
    await this.refreshAndPush();
  }

  /** 待处理的诊断焦点只在面板可见且已就绪时发出一次；隐藏/未就绪时不丢。 */
  private deliverPendingFocus(): void {
    if (this.disposed || !this.pendingFocus || !this.ready) return;
    const panel = this.panel;
    if (!panel || panel.visible !== true) return;
    this.pendingFocus = false;
    this.post({ type: "focus", section: "diagnostics" });
  }

  /** 只读强复核去重：并发 refresh / 打开同时到达时只跑一趟 `refreshControlPanel`。 */
  private async recheck(): Promise<void> {
    if (!this.rechecking) {
      this.rechecking = Promise.resolve()
        .then(() => this.options.controller.refreshControlPanel())
        .then(
          () => undefined,
          (error: unknown) => {
            this.log(`[controlPanel] 只读复核失败：${error instanceof Error ? error.message : String(error)}`);
          },
        )
        .finally(() => {
          this.rechecking = undefined;
        });
      // 复核开始即更新只读状态，保留断开入口，不按旧的探测结论启用连接。
      this.pushIfChanged(false);
    }
    await this.rechecking;
  }

  /**
   * 复核并回帧：契约要求 refresh（与打开/动作结算）后必须回一帧 state，即便内容没变；
   * `requestId` 只在对应 refresh 请求的最终回帧带上，面板靠它精确结束等待。
   */
  private async refreshAndPush(requestId?: string): Promise<void> {
    await this.recheck();
    if (this.disposed || !this.panel) return;
    this.logTail = this.readLogTail();
    this.pushState(requestId);
  }

  private async onSetSetting(rawKey: unknown, rawValue: unknown): Promise<void> {
    const keyIsValid = isControlPanelSettingKey(rawKey);
    const key = keyIsValid ? rawKey : undefined;
    // 面板只拿到脱敏后的设置预览：带隐去标记的值是显示值而不是真实值，
    // 若把它写回原生设置会覆盖掉用户真实的令牌/凭据。安全编辑必须重新输入完整值。
    if (typeof rawValue === "string" && rawValue.includes(REDACTED_PLACEHOLDER)) {
      this.log(`[controlPanel] 拒绝把带隐去标记的显示值写回设置 ${key ?? "(unknown)"}`);
      this.post({
        type: "settingsResult",
        ok: false,
        ...(key === undefined ? {} : { key }),
        code: "invalid",
      });
      return;
    }
    const validation = validateControlPanelSetting(rawKey, rawValue);
    if (!validation.ok || key === undefined) {
      this.post({
        type: "settingsResult",
        ok: false,
        ...(key === undefined ? {} : { key }),
        code: "invalid",
      });
      return;
    }
    try {
      // 草稿创建后原生命令可能已改为多行；写入前再检查原文，不能信任页面状态。
      if (key === "command" && isMultiline(this.options.config().get<string>(key) ?? "")) {
        this.post({ type: "settingsResult", ok: false, key, code: "invalid" });
        return;
      }
      await this.writeSetting(key, validation.value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(`[controlPanel] 写入设置 ${key} 失败：${message}`);
      this.post({
        type: "settingsResult",
        ok: false,
        key,
        code: /not registered|not supported|read-only|cannot be configured/i.test(message)
          ? "unavailable"
          : "failed",
      });
      return;
    }
    // 只有共享服务设置才触发热更新；autoConnect 只更新许可，由配置事件交给
    // controller.applyAutoConnect，不得连带复核服务三轴。
    if (isServiceSettingKey(key)) {
      try {
        this.options.applySettings?.();
      } catch (error) {
        this.log(`[controlPanel] 应用设置失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.post({ type: "settingsResult", ok: true, key });
    this.logTail = this.readLogTail();
    this.pushState();
  }

  private async writeSetting(key: ControlPanelSettingKey, value: ControlPanelSettingValue): Promise<void> {
    const config = this.options.config();
    if (CONTROL_PANEL_SETTING_SCOPES[key] === "window") {
      // window 作用域只有 autoConnect：保留已有工作区覆盖，没覆盖才写用户级。
      const inspected = config.inspect<boolean>(key) as SettingInspection | undefined;
      const scope = autoConnectWriteScope(inspected);
      await config.update(
        key,
        value,
        scope === "workspace" ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
      );
      return;
    }
    // machine 级设置（命令/地址/证书/桌面端/空闲阈值）只写用户级，不接受工作区覆盖。
    await config.update(key, value, vscode.ConfigurationTarget.Global);
  }

  private async onAction(rawAction: unknown, requestId?: string): Promise<void> {
    if (
      typeof rawAction !== "string" ||
      !(CONTROL_PANEL_ACTIONS as readonly string[]).includes(rawAction)
    ) {
      return;
    }
    const action = rawAction as ControlPanelAction;
    this.log(`[controlPanel] 动作 ${action}`);
    try {
      switch (action) {
        case "startInternal":
          await this.options.controller.startInternal();
          break;
        case "connectInternal":
          await this.options.controller.connectInternal();
          break;
        case "connectExternal":
          await this.options.controller.connectExternal();
          break;
        case "startDesktop":
          await this.options.controller.startDesktop();
          break;
        case "connectDesktop":
          await this.options.controller.connectDesktop();
          break;
        case "restartInternal":
          await this.options.controller.restart();
          break;
        case "stopInternal":
          // 确认/权限/回执都在控制器内；这里不按返回值弹任何提示。
          await this.options.controller.stopServer();
          break;
        case "stopReconnect":
          this.options.controller.stopReconnect();
          break;
        case "setToken":
          await this.options.controller.setToken();
          break;
        case "openInBrowser":
          await this.options.controller.openInBrowser();
          break;
        case "openDesktop":
          await this.options.controller.openDesktop();
          break;
        case "showLogs":
          await vscode.commands.executeCommand("dshChat.showLogs");
          break;
      }
    } catch (error) {
      this.log(`[controlPanel] 动作 ${action} 失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (!this.disposed && this.panel) {
        this.logTail = this.readLogTail();
        this.pushState(requestId);
      }
    }
  }

  private async onCopyDiagnostics(): Promise<void> {
    try {
      this.logTail = this.readLogTail();
      const state = this.buildState();
      const text = diagnosticsCopyText(state.diagnostics, (message, ...args) =>
        vscode.l10n.t(
          message,
          ...args.map((arg) =>
            typeof arg === "number" || typeof arg === "boolean" ? arg : String(arg),
          ),
        ),
      );
      if (text.length === 0 || text.length > MAX_COPY_LENGTH) throw new Error("diagnostics text out of range");
      await vscode.env.clipboard.writeText(text);
      this.post({ type: "copyResult", ok: true });
    } catch (error) {
      this.log(`[controlPanel] 复制诊断失败：${error instanceof Error ? error.message : String(error)}`);
      this.post({ type: "copyResult", ok: false });
    }
  }

  private async onOpenNativeSettings(): Promise<void> {
    try {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        CONTROL_PANEL_EXTENSION_SETTINGS_QUERY,
      );
    } catch (error) {
      this.log(`[controlPanel] 打开原生设置失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private post(message: ControlPanelHostToWebview): void {
    const panel = this.panel;
    if (!panel) return;
    void Promise.resolve(panel.webview.postMessage(message)).catch((error: unknown) => {
      this.log(`[controlPanel] 发帧失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private webviewOptions(): vscode.WebviewOptions & vscode.WebviewPanelOptions {
    return {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.options.extensionUri, "dist")],
    };
  }

  private html(webview: vscode.Webview): string {
    // CSP nonce 用密码学随机源，不使用 Math.random。
    const nonce = randomBytes(16).toString("base64");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.options.extensionUri, "dist", "controlPanel.js"),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.options.extensionUri, "dist", "controlPanel.css"),
    );
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} data: https:`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="zh">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="stylesheet" href="${styleUri}" />
    <title>DSH</title>
  </head>
  <body>
    <div id="root"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }

  private disposePanelListeners(): void {
    for (const listener of this.panelListeners) listener.dispose();
    this.panelListeners = [];
  }

  private log(line: string): void {
    // 宿主日志先脱敏：错误消息可能带回地址、命令或令牌。
    this.options.log?.(redactPanelText(line));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopPolling();
    this.disposePanelListeners();
    this.serializer?.dispose();
    this.serializer = undefined;
    for (const disposable of this.owned) disposable.dispose();
    this.owned.length = 0;
    const panel = this.panel;
    this.panel = undefined;
    this.ready = false;
    this.visible = false;
    this.pendingFocus = false;
    this.lastKey = undefined;
    this.logTail = undefined;
    try {
      panel?.dispose();
    } catch {
      // 宿主释放期间面板可能已被 VS Code 关闭。
    }
  }
}
