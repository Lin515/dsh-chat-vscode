import { randomBytes, randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { parsePanelIdentity } from "./shared/chat";
import { RELOAD_WINDOW_COMMAND, type HostToWebview, type WebviewToHost } from "./shared/ipc";
import { jsonSafeFrame } from "./shared/wire";
import type { ChatController } from "./dsh/controller";

/**
 * 承载自绘界面的 webview。
 *
 * 这里刻意只做三件事：注入带 nonce 的 CSP、加载打包好的 bundle、在宿主与
 * 界面之间转发消息。所有会话逻辑都在 ChatController 里，界面不认识 dsh 协议。
 *
 * 多窗口互不同步：每个 webview 有自己唯一的 `viewId`，控制器据此让每个窗口
 * 绑定**各自**的会话（`controller.bindView/handle/unbindView`）。全局帧
 * （连接、会话列表……）发给所有窗口；会话帧只发给绑定那个会话的窗口。
 */
export class ChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = "dshChat.view";
  static readonly secondaryViewType = "dshChat.viewSecondary";
  /** 编辑区面板的 viewType：也是 VS Code 恢复面板时回传给序列化器的类型名。 */
  static readonly panelViewType = "dshChat.panel";

  private readonly disposables: vscode.Disposable[] = [];
  /** 窗口（viewId）→ 它的 webview。定向投递按这个表找到目标。 */
  private readonly viewWebviews = new Map<string, vscode.Webview>();
  /**
   * 窗口（viewId）→ 它所在的**编辑区标签组**；只有编辑区面板有值（侧栏不在编辑器区）。
   *
   * 记的是最近一次读到的组：`WebviewPanel.viewColumn` 在面板退到后台标签时可能读不到，
   * 那时用上一次的值兜底比「当场没有就当侧栏」安全——后者会让面板里点出来的引用跑到
   * 活动分组去，而不是留在自己这一组（见 `editorColumnFor`）。
   */
  private readonly panelColumns = new Map<string, vscode.ViewColumn>();
  /** 恢复期的兜底定时器：页面迟迟不发 `ready` 时到点也得把会话接回去。 */
  private readonly restoreTimers = new Set<ReturnType<typeof setTimeout>>();
  /** 已经认领过缓存会话的侧栏槽位（每个槽位只认领一次，见 `resolveWebviewView`）。 */
  private readonly sidebarRestored = new Set<string>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly controller: ChatController,
    /** 日志用标识：primary（主侧栏）/ secondary（辅助侧栏）/ panel（编辑区面板的宿主实例） */
    private readonly kind: string = "view",
    private readonly log: (line: string) => void = () => {},
  ) {
    this.disposables.push(controller.subscribe((target, frame) => this.deliver(target, frame)));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    // VS Code 实例化侧栏视图时才会走到这里——多出一个侧栏 DSH 视图必然是
    // 某个时刻调用了这里，日志用于定位是谁/何时触发的
    //
    // reveal 用 `view.show()`：侧栏视图的「带到前台」就是它（面板那侧是
    // `panel.reveal()`）。命令入口靠这个把焦点还给「你上次用的那个对话窗口」。
    const viewId = this.attach(view.webview, view.onDidDispose, () => view.show());
    const visibility = view.onDidChangeVisibility(() => {
      if (!view.visible) this.controller.cancelViewRecording(viewId);
    });
    this.disposables.push(visibility, view.onDidDispose(() => visibility.dispose()));
    const sidebar = this.kind === "secondary" ? "secondary" : "primary";
    this.controller.bindViewKind(viewId, sidebar);
    // 工作区打开时把**这个侧栏上次开的会话**认下来（真正接回要等页面 ready，
    // 见 controller.resumeRestoreHint）。每个侧栏只认领一次：之后 VS Code 再
    // 实例化视图（用户手动关掉又打开）算新窗口，不该被旧缓存拽回旧会话。
    if (!this.sidebarRestored.has(sidebar)) {
      this.sidebarRestored.add(sidebar);
      this.controller.claimSidebarRestore(viewId, sidebar);
    }
    this.armRestoreFallback(viewId);
    this.log(`[view] ${this.kind} 侧栏视图实例化 viewId=${viewId}`);
    // 侧栏的公开 API 只有可见性，没有激活事件；可见可能只是恢复布局或展开旁边的栏。
    // 用户在侧栏里实际操作由 webview 的 `view/activity` 报告。
  }

  /**
   * 让扩展**接管编辑区聊天面板的恢复**。
   *
   * 面板是 VS Code 的编辑器（`WebviewPanel`），重开工作区时由 VS Code 自己按
   * 当初的排布重建；扩展这边拿到的是一个全新的 `WebviewPanel`，只有靠序列化器
   * 才能挂回事件、把页面填上、把会话接回去。不注册它，恢复出来的面板就是一块
   * 白板（VS Code 把面板恢复了，但我们不认识它）。
   *
   * `activate()` 里**同步**注册：面板恢复可能正是扩展被激活的原因
   * （`onWebviewPanel:dshChat.panel`），晚一步注册就接不到这次恢复。
   *
   * 序列化器是扩展级的（一个 viewType 一个），但面板的挂载只走一处，所以
   * 由传进来的 `owner` 挂——默认 `this`，`openPanel` 的调用方与它保持一致。
   */
  registerPanelSerializer(owner: ChatViewProvider = this): void {
    this.disposables.push(
      vscode.window.registerWebviewPanelSerializer(ChatViewProvider.panelViewType, {
        deserializeWebviewPanel: (panel: vscode.WebviewPanel, state: unknown) => {
          const viewId = owner.attachPanel(panel, true);
          // 认领会话：优先用 webview 存下的身份（`state`，含子代理地址），认不出才按
          // VS Code 的恢复顺序对位（见 dsh/windowState.ts——只看顺序就是标签与会话
          // 交叉的那个缺陷）
          const identity = parsePanelIdentity(state);
          owner.controller.claimPanelRestore(
            viewId,
            identity ? { sessionId: identity.sessionId, subagent: identity.subagent } : undefined,
          );
          owner.armRestoreFallback(viewId);
          owner.log(`[view] 恢复编辑区面板 viewId=${viewId}`);
          return Promise.resolve();
        },
      }),
    );
  }

  /**
   * 「在编辑器中打开」的落点：编辑区**哪一个标签组**。
   *
   * 规则（用户 2026-10-10 口径）：
   * 1. 来源窗口自己就在某个标签组里（编辑区面板，`@会话` 引用从那里点出来）→ 开在
   *    **那一组**的新标签里：跳去别的组等于把用户正看着的这一组丢下；
   * 2. 否则编辑器区**已有任意标签组**（哪怕里面只有代码文件）→ 开在**当前活动**的
   *    那一组里。原来固定用 `ViewColumn.Beside`，点几次就排出一列分组，而用户要的是
   *    「新标签」；
   * 3. 一个标签组都没有（只有空窗口才会这样）→ 新开一个分组：`ViewColumn.Beside`，
   *    也就是这条规则出现之前一直用的那个落点。
   */
  editorColumnFor(sourceViewId?: string): vscode.ViewColumn {
    const own = sourceViewId ? this.panelColumns.get(sourceViewId) : undefined;
    if (own !== undefined) return own;
    if (vscode.window.tabGroups.all.length === 0) return vscode.ViewColumn.Beside;
    return vscode.window.tabGroups.activeTabGroup.viewColumn;
  }

  /**
   * 在编辑器区打开一个独立面板；指定会话时面板打开那个会话。
   *
   * `column` 默认 `ViewColumn.Beside`（由 VS Code 决定并排落点，可复用已有相邻分组）。
   * 「在编辑器中打开」先用 {@link editorColumnFor} 取落点，优先在已有分组内开新标签。
   * `focus` 默认 false——编辑器标题栏鲸鱼按钮的两个动作都要 `focus: true`（点了要跳转）：
   * 单击在本分组打开新会话（{@link openPanelInCurrentGroup}），按住 Alt 单击则并排打开
   * （{@link openPanelBeside}）。
   *
   * 返回 `viewId`：调用方可能要往这个新窗口里塞一个**新会话**
   * （`newSessionInGroup` / `newSessionBeside` 都走 `controller.newSession(viewId)`）。
   * 页面还没加载完也没关系——界面发 `ready` 时宿主会补一份完整快照。
   */
  openPanel(
    sessionId?: string,
    column: vscode.ViewColumn = vscode.ViewColumn.Beside,
    focus = false,
  ): { panel: vscode.WebviewPanel; viewId: string } {
    const panel = vscode.window.createWebviewPanel(
      ChatViewProvider.panelViewType,
      "DSH",
      // 只有明确要求「跳转」时才显式写 `preserveFocus: false`；其余调用方照旧直接传一个
      // `ViewColumn`——那种写法的默认聚焦行为没有写进类型声明，别在这条路径上顺手改掉
      // 「在编辑器中打开」原来的行为。
      focus ? { viewColumn: column, preserveFocus: false } : column,
      this.webviewOptions(),
    );
    const viewId = this.attachPanel(panel);
    // 用户显式打开并跳过去（如标题栏单击 / Alt+单击）不必等 webview 加载或下次事件。
    // 序列化器只挂 attachPanel，不走这里：恢复不能因初始 active 状态抢走活动窗口。
    if (focus || panel.active) this.controller.noteActiveView(viewId);
    this.log(`[view] 创建编辑区面板 viewId=${viewId} session=${sessionId ?? "（空态）"}`);
    // 「在编辑器中打开」：调用方带会话时，编辑器窗口打开那个会话（点击动作
    // 来自那个会话所在的窗口）。openSession 绑定后会向这个窗口推完整状态
    // 快照，页面加载早于绑定完成的窗口也会被补上内容
    if (sessionId) void this.controller.openSession(viewId, sessionId);
    // 新面板刻意**不认领**缓存里的会话：缓存属于「上次退出时还开着的那些窗口」，
    // 用户此刻新开一个，就该是空态
    return { panel, viewId };
  }

  /**
   * 编辑器标题栏那头鲸鱼的**单击**（命令「DSH: 在本分组新建对话窗口」）：
   * 在用户当前所在的编辑器分组里开一个新会话面板。
   *
   * 落点固定 `ViewColumn.Active`（用户 2026-09-15 口径：在编辑窗口右上角点一下，
   * 本分组里多一个 DSH 新会话标签页并跳过去）。落点规则收在这一个方法里，命令侧
   * 只调它——`scripts/editorColumn.test.ts` 的源码扫描守着「命令里不许写死分组落点」。
   */
  openPanelInCurrentGroup(): { panel: vscode.WebviewPanel; viewId: string } {
    return this.openPanel(undefined, vscode.ViewColumn.Active, true);
  }

  /**
   * 编辑器标题栏那头鲸鱼的 **Alt+单击**（命令「DSH: 在右侧新建对话窗口」）：
   * 用 `ViewColumn.Beside` 并排打开新会话，代码与对话同时可见；可复用已有相邻分组。
   *
   * 与单击那条共用 `openPanel`：新会话、聚焦都一样，只有落点不同。Alt 分支由
   * `package.json` 的 `editor/title` 菜单 `alt` 字段接住，命令侧同样不写死分组常量。
   */
  openPanelBeside(): { panel: vscode.WebviewPanel; viewId: string } {
    return this.openPanel(undefined, vscode.ViewColumn.Beside, true);
  }

  /** 挂一个编辑区面板：与侧栏共用 attach，额外跟踪标签组和激活事件。 */
  private attachPanel(panel: vscode.WebviewPanel, restored = false): string {
    const viewId = this.attach(panel.webview, panel.onDidDispose, () =>
      panel.reveal(undefined, false),
    );
    // 图标是纯静态的鲸鱼，不随会话 / 生成状态变（用户 2026-09-21 口径：标签保持静态）
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "icon.svg");
    // 标签标题由宿主算（它才知道这个窗口开着哪条会话，见 `syncPanelTitle`）：
    // 会话有标题就显示标题，还没有标题的空会话显示 DSH
    this.controller.registerTitleSetter(viewId, (title) => {
      if (panel.title !== title) panel.title = title;
    });
    this.controller.bindViewKind(viewId, "panel");
    // 面板落脚的标签组：`@会话` 引用与「在编辑器中打开」都要用它（见 `editorColumnFor`）。
    // `viewColumn` 只在读得到时才记（后台标签 / 拖动过程中可能为空），窗口关掉就清
    const rememberColumn = () => {
      const column = panel.viewColumn;
      if (column !== undefined) this.panelColumns.set(viewId, column);
    };
    rememberColumn();
    // 序列化器恢复的面板可能**一开始就是 active**（VS Code 按上次布局重建）：这一帧
    // 不是用户活动，不能走 `noteActiveView`；交给控制器的「恢复默认」入口——它只在
    // 尚无真实用户活动时生效，后台 / 迟到恢复不会抢走用户正在用的窗口。
    if (restored && panel.active) this.controller.noteRestoredActiveView(viewId);
    // 初态也可能已经是 active：从它变到后台再回来时，下面的 `activated` 才能成立。
    let wasActive = panel.active;
    this.disposables.push(
      panel.onDidChangeViewState(({ webviewPanel }) => {
        if (!webviewPanel.visible) this.controller.cancelViewRecording(viewId);
        rememberColumn();
        // 并排显示或拖动分组也会触发事件；只看真正从未激活切到激活。
        const active = webviewPanel.active;
        const activated = active && !wasActive;
        wasActive = active;
        if (activated) this.controller.noteActiveView(viewId);
      }),
      panel.onDidDispose(() => this.panelColumns.delete(viewId)),
    );
    return viewId;
  }

  /**
   * 恢复的兜底：页面迟迟不发 `ready` 时也得把会话接回去。
   *
   * 正常情况下 `ready` 是唯一的接回时机（那一刻绑定，会话内容正好进首帧快照）。
   * 但有两条路会让 `ready` 永远不来：视图在**折叠的侧栏容器**里时 webview 可能
   * 一直不加载；或者认领时工作区身份还没就绪、请求还排着队（`hasPendingRestore`）。
   * 到点后照接不误——`resumeRestoreHint` 是幂等的，`ready` 先到就什么都不做。
   */
  private armRestoreFallback(viewId: string): void {
    if (!this.controller.hasRestoreHint(viewId) && !this.controller.hasPendingRestore(viewId)) return;
    const timer = setTimeout(() => {
      this.restoreTimers.delete(timer);
      if (!this.controller.hasRestoreHint(viewId)) {
        // 认领还排着队（工作区身份一直没就绪）：留一行日志，方便解释
        // 「为什么这个窗口没接回上一次的会话」
        if (this.controller.hasPendingRestore(viewId)) {
          this.log(`[view] ${viewId} 的恢复认领仍未就绪（工作区身份未绑定？）`);
        }
        return;
      }
      this.log(`[view] ${viewId} 迟迟没有 ready，按超时接回会话`);
      void this.controller.resumeRestoreHint(viewId);
    }, RESTORE_READY_TIMEOUT_MS);
    this.restoreTimers.add(timer);
  }

  private webviewOptions(): vscode.WebviewOptions & vscode.WebviewPanelOptions {
    return {
      enableScripts: true,
      // 由 VS Code 工作台执行，不经过可能已经失联的扩展宿主。
      enableCommandUris: [RELOAD_WINDOW_COMMAND],
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist")],
    };
  }

  /** 挂一个新窗口：铸一个 viewId 并登记到控制器。 */
  private attach(
    webview: vscode.Webview,
    onDispose: (listener: () => void) => vscode.Disposable,
    /** 把这个窗口带到前台（侧栏视图 `show()` / 编辑区面板 `reveal()`）。 */
    reveal: () => void,
  ): string {
    const viewId = randomUUID();
    webview.options = this.webviewOptions();
    webview.html = this.html(webview);
    this.viewWebviews.set(viewId, webview);
    this.controller.bindView(viewId);
    this.controller.registerRevealer(viewId, reveal);

    this.disposables.push(
      webview.onDidReceiveMessage((message: WebviewToHost) => {
        if (message?.type === "view/ping") {
          if (Number.isSafeInteger(message.id) && message.id > 0) {
            this.deliver(viewId, { type: "view/pong", id: message.id });
          }
          return;
        }
        // 活动是独立信号；ready、轮询、回执等普通消息都不能把后台窗口变成活动窗口。
        if (message?.type === "view/activity") {
          this.controller.noteActiveView(viewId);
          return;
        }
        // **接住异常**：`handle` 是 async，帧又来自 webview（形状不受类型系统约束），
        // 一条残缺的帧不该变成扩展宿主里的 unhandled rejection——那既没有全局处理器，
        // 用户也只会看到"某个功能莫名不动了"。记日志、继续服务下一条消息。
        this.controller.handle(message, viewId).catch((error: unknown) => {
          this.log(`[view] 处理界面消息失败（type=${String((message as { type?: unknown })?.type)}）：${String(error)}`);
        });
      }),
      onDispose(() => {
        this.viewWebviews.delete(viewId);
        this.controller.unbindView(viewId);
      }),
    );
    return viewId;
  }

  /**
   * 宿主 → 窗口的投递：`"all"` 广播给所有窗口，其余值按 viewId 定向发给单个窗口。
   */
  private deliver(target: "all" | string, frame: HostToWebview): void {
    // ✅ 过线前必须过一遍 jsonSafeFrame：VS Code 把 webview 消息 `JSON.stringify`
    // 过（见 shared/wire.ts 的模块注释），原样发的话「清空某字段」的 patch
    // 会因为值是 undefined 而被整条丢掉，界面永远停在旧值上。
    const wire = jsonSafeFrame(frame);
    if (target === "all") {
      for (const view of this.viewWebviews.values()) void view.postMessage(wire);
      return;
    }
    void this.viewWebviews.get(target)?.postMessage(wire);
  }

  private html(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.js"),
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.css"),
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
    <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
  }

  dispose(): void {
    for (const timer of this.restoreTimers) clearTimeout(timer);
    this.restoreTimers.clear();
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
    this.viewWebviews.clear();
    this.panelColumns.clear();
  }
}

/**
 * 恢复期等页面 `ready` 的上限。
 *
 * 8 秒是权衡：正常加载远快于此（本机 webview 首帧通常 <1s），而给「视图在折叠
 * 的容器里、webview 迟迟没加载」留出足够的宽限——到点强制接回，最坏结果是
 * 会话已经绑好、用户展开侧栏时页面自己再拉一次快照，不会重复。
 */
const RESTORE_READY_TIMEOUT_MS = 8_000;

function makeNonce(): string {
  // CSP nonce 是安全令牌，用密码学随机源而不是 `Math.random()`
  // （后者的内部状态可从少量输出反推，虽然本页 HTML 是静态模板、当前无可注入点）
  return randomBytes(16).toString("base64");
}
