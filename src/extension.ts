import * as vscode from "vscode";
import { ChatViewProvider } from "./chatView";
import { ChatController, SPECIAL_PREFERENCE_KEYS } from "./dsh/controller";
import { AGENT_DIFF_SCHEME, AgentDiffDocuments } from "./dsh/agentDiffDocuments";
import { REMOTE_FILE_SCHEME, RemoteFileSystemProvider } from "./dsh/remoteFileSystem";
import { WorkspaceFolderDecorations } from "./dsh/workspaceDecorations";
import { resolveForVsCode } from "./dsh/hostText";
import { selectionLines, selectionPreview } from "./dsh/selection";
import { editorReferenceSource } from "./dsh/editorReference";
import { parseAutoSelectionMode } from "./shared/autoSelection";
import { createHostLog } from "./dsh/hostLog";
import { IDLE_SEC_DEFAULT } from "./dsh/supervisorProtocol";
import { SupervisorManager, groupForConfig } from "./dsh/supervisorManager";
import { createDefaultSupervisorLauncher } from "./dsh/supervisorRunner";
import {
  clearStaleDocumentLocks,
} from "./dsh/processRegistry";

let output: vscode.OutputChannel | undefined;

/**
 * 这台机器上"共享同一个后台"的分组键：**只按内部启动命令算**（`dshChat.command`）。
 *
 * 为什么需要它：VS Code 的设置是有作用域的（默认 / 工作区 / 工作区文件夹），所以
 * **不同窗口的 `dshChat.command` 可能不同**——那就该各用各的内部后台，不能互相抢；
 * 内部 DSH 也正是按各自的命令行辨认的（见 `docs/design-supervisor.md`）。
 *
 * `dshChat.url`（外部直连地址，默认 URL 与显式配置同一口径）**不进分组键**
 * （2026-09-18 改）：它参与自动选路，但会合目录是**内部后台**的身份。若还算进去，
 * 配了 url 的窗口会去另一个目录找内部后台 → 判成"内部不存在" → 自己再起一套；
 * 用户改一次 url 也会与既有后台失联。
 *
 * 命令**留空**时（= 用户选择"没有内部 DSH"）就照空串算：分组键与别的窗口不同无所谓，
 * 那条轴整个不存在，谁也不会拿这个键去会合。
 *
 * **算法只有一份**（`groupForConfig`）：探针也要算同一个键，两处漂移就会变成
 * "两个窗口互相看不见对方的后台、各起一个"。
 */
function leaseGroupKey(config: () => vscode.WorkspaceConfiguration): string {
  const command = config().get<string>("command") ?? "";
  return groupForConfig(command);
}

function outputChannel(): vscode.OutputChannel {
  output ??= vscode.window.createOutputChannel("DSH Chat");
  return output;
}

/**
 * 日志写入器：**永不抛异常**（见 `dsh/hostLog.ts` 的文件头——2026-09-13 那个
 * 「关窗后后台还在、下次启动连不上」的缺陷就是这一句抛异常导致的）。
 *
 * 通道取用是懒的：关窗期通道已被 VS Code 关闭时，消息先攒着，不往外抛。
 */
const log = createHostLog(() => outputChannel());

export function activate(context: vscode.ExtensionContext): void {
  // 特殊配置（工具栏保留优先级、文件打开方式）统一保存在 globalState 中，
  // 键清单只由 controller 导出，这里一次性登记给 VS Code Settings Sync。
  context.globalState.setKeysForSync(SPECIAL_PREFERENCE_KEYS);

  const config = () => vscode.workspace.getConfiguration("dshChat");

  // 有效配置算出"分组"：有效配置相同的窗口共用一套 supervisor（见 `leaseGroupKey`）。
  const group = leaseGroupKey(config);

  // 拉起 supervisor 的真实实现：用 VS Code 自带的 Node 跑 `dist/supervisor.js`
  // （见 `dsh/runtimeResolve.ts`——不要求用户装 Node，也不用 PATH 上的 node）
  const launcher = createDefaultSupervisorLauncher({
    extensionPath: context.extensionPath,
    appRoot: vscode.env.appRoot,
    log,
  });

  const server = new SupervisorManager({
    group,
    url: config().get<string>("url") ?? "",
    // 两个目标各自的额外 CA 证书文件：只参与对应目标的 HTTPS / WSS 校验，不进分组，
    // 互不继承；留空不追加目标专用 CA。
    internalCaFile: config().get<string>("internalCaFile") ?? "",
    externalCaFile: config().get<string>("externalCaFile") ?? "",
    // HTTPS / WSS 校验时是否同时信任扩展宿主的系统证书库（默认开启），同样只在激活期读取。
    trustSystemCertificates: config().get<boolean>("trustSystemCertificates") ?? true,
    // 内部启动命令：**留空就是没有内部那一轴**（不启动、不连接、不选路、界面不给那两颗按钮）。
    // 这里刻意**不回落**默认命令：清单里的 `default` 已经覆盖了"用户从没写过"那一态，
    // 而用户显式清空是在说"我不要它"——回落会把这句意图悄悄吃掉（用户 2026-10-19 报的
    // "我都没配启动命令，它是怎么启动的"就是这条）。
    command: config().get<string>("command") ?? "",
    // 桌面端那一条支路：留空就整个关闭（见 README 的配置说明与 docs/design-desktop.md）
    desktopExecutable: config().get<string>("desktopExecutable") ?? "",
    idleSec: config().get<number>("supervisorIdleSec") ?? IDLE_SEC_DEFAULT,
    // `autoConnect` 关掉时，激活期那一次自动连接**不许**选路连上（只探测、显示按钮）；
    // 用户显式动作（发消息 / 点「启动内部 DSH」）不受它约束，见 supervisorManager 文件头
    autoConnect: config().get<boolean>("autoConnect") ?? true,
    workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    launcher,
    log,
  });

  // 「Agent 改动」对比窗口的两侧是**本轮快照**，不能落盘成临时文件（工作区里不该
  // 多出来源不明的文件），走只读虚拟文档。提供者必须先于控制器注册好：用户点开
  // 改动时它已经在服务，否则对比窗口会拿到空内容。
  const agentDiff = new AgentDiffDocuments();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(AGENT_DIFF_SCHEME, agentDiff),
    agentDiff,
  );

  const controller = new ChatController(
    server,
    log,
    // 全局存储：跨工作区共享（本地已删除的会话 id）
    context.globalState,
    // 工作区存储：VS Code 自己那份**按工作区分文件**的缓存，用来记「这个文件夹
    // 上次开着哪几个对话窗口、各自是哪个会话」（见 dsh/windowState.ts）。
    // 它落在 VS Code 的 workspaceStorage 下，不往项目目录里写任何文件。
    context.workspaceState,
    context.secrets,
    // 客户端创建走真实实现；离线测试用 seam 换掉
    undefined,
    agentDiff,
  );
  // 执行世界文件资源：只读虚拟 FS，内容与存在性回问产生该资源的 DSH 连接。
  // 必须与控制器一起持有；连接换代后旧 URI 由 provider 明确报不可用，不回退当前连接。
  const remoteFiles = new RemoteFileSystemProvider((connectionId) =>
    controller.resolveHostFileConnection(connectionId),
  );
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(REMOTE_FILE_SCHEME, remoteFiles, {
      isCaseSensitive: true,
      isReadonly: true,
    }),
    remoteFiles,
  );
  // 两个侧栏视图容器各挂一个带标识的实例：日志里能区分视图来自主侧栏还是辅助侧栏
  const provider = new ChatViewProvider(context, controller, "primary", log);
  const secondaryProvider = new ChatViewProvider(context, controller, "secondary", log);

  // 编辑区面板的恢复必须**同步**注册：重开工作区时面板恢复可能就是扩展被激活的
  // 原因，晚一步注册这次恢复就接不到了（见 ChatViewProvider.registerPanelSerializer）。
  // 挂在主侧栏那个实例上，与 openPanel 的创建方保持一致（面板只有这一处宿主）
  provider.registerPanelSerializer();

  // 第一部分：把服务、控制器、视图与全部命令挂到 context.subscriptions（释放即随扩展一起走）
  registerContributions(context, { controller, provider, secondaryProvider, server, config });

  // 辅助侧栏容器（secondarySidebar 贡献点）只在 VS Code ≥ 1.106 存在。
  // 活动栏容器用 `when: !dshChat.supportsSecondarySidebar` 与它互斥，
  // 所以这个标记必须按真实版本设置：写死 true 会让旧版本两个容器都不显示。
  void vscode.commands.executeCommand(
    "setContext",
    "dshChat.supportsSecondarySidebar",
    supportsSecondarySidebar(),
  );

  // 第二部分：启动期收尾——清残留文档锁、自动连接一次
  startup(config, controller);
}

/** 激活期需要交给命令注册使用的对象。 */
interface Contributions {
  controller: ChatController;
  provider: ChatViewProvider;
  secondaryProvider: ChatViewProvider;
  server: SupervisorManager;
  /** 每次调用都重读 `dshChat.*`（配置变更监听要用最新值，不能用激活期快照）。 */
  config: () => vscode.WorkspaceConfiguration;
}

/**
 * 注册视图提供者、命令与配置/状态监听。
 * 全部一次性 push 进 context.subscriptions，deactivate 时统一释放。
 */
function registerContributions(context: vscode.ExtensionContext, host: Contributions): void {
  const { controller, provider, secondaryProvider, server } = host;
  const workspaceDecorations = new WorkspaceFolderDecorations({
    snapshot: () => controller.workspaceMembershipSnapshot(),
    subscribe: (listener) => controller.onDidChangeWorkspaceMembership(listener),
  });
  context.subscriptions.push(
    workspaceDecorations,
    vscode.window.registerFileDecorationProvider(workspaceDecorations),
  );

  // 命令面板的内部 DSH 命令只按**一个**上下文键互斥展示：disabled（未配置）全隐；
  // start（未发现守护进程）只给启动；connect（守护进程在、本窗口无控制连接）只给连接；
  // stop（本窗口已持有控制连接）给停止与重启。判定归控制器，这里只同步给 VS Code。
  const publishInternalAction = (): void => {
    void vscode.commands.executeCommand(
      "setContext",
      "dshChat.internalAction",
      controller.internalAction,
    );
  };
  publishInternalAction();

  /**
   * 旧命令（快捷键 / API 直接调用）的共用防线：只有本窗口已持有内部控制连接
   * （`controller.internalAction === "stop"`）才允许停止或重启。同步返回，提示用 void
   * 发出，不在校验与控制之间 await，避免等待期间状态变化后误操作。
   */
  const allowInternalControlCommand = (action: string): boolean => {
    const current = controller.internalAction;
    if (current === "stop") return true;
    log(`[server] 未持有内部 DSH 控制连接（${current}），「${action}」忽略`);
    void vscode.window.showInformationMessage(
      current === "disabled"
        ? vscode.l10n.t("Internal DSH is disabled because dshChat.command is empty.")
        : vscode.l10n.t("Connect to the internal DSH in this window before stopping or restarting it."),
    );
    return false;
  };

  let selectionSourceEditor: vscode.TextEditor | undefined;
  const selectionMode = () => parseAutoSelectionMode(host.config().get<unknown>("autoSelection"));
  const clearEditorSelection = (reason: string) => {
    selectionSourceEditor = undefined;
    controller.clearSelectionContext(reason);
  };
  const sourceOfEditor = (editor: vscode.TextEditor) => {
    const activeInput = vscode.window.tabGroups.all.find((group) => group.viewColumn === editor.viewColumn)
      ?.activeTab?.input;
    return editorReferenceSource(editor.document.uri, activeInput);
  };
  const captureEditorSelection = (editor: vscode.TextEditor, selection?: vscode.Selection, mouse = false) => {
    const mode = selectionMode();
    if (mode === "off") return clearEditorSelection("配置已关闭");
    const source = sourceOfEditor(editor);
    if (!source) return clearEditorSelection(`编辑器不支持（${mode}）`);
    const lines = selection && selectionLines(selection);
    if (!lines && mode === "selection") {
      // 鼠标拖过锚点会短暂为空；只有同一来源可留占位，键盘等明确折叠立即清除。
      if (mouse && editor === selectionSourceEditor) return controller.deferSelectionCollapse();
      return clearEditorSelection("选区为空");
    }
    if (selectionSourceEditor && selectionSourceEditor !== editor) clearEditorSelection("选区来源编辑器变化");
    selectionSourceEditor = editor;
    log(`[selection] 已采样：档位=${mode}，类型=${lines ? "选区" : "文件"}`);
    controller.setSelectionFacts({
      ...source,
      lines,
      preview: selection && lines ? selectionPreview(editor.document.getText(selection)) : "",
    });
  };
  const clearForUnsupportedActiveTab = () => {
    if (!selectionSourceEditor) return;
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    // 编辑区聊天标签可遮住源编辑器，但没有关闭它。侧栏焦点也可能保留原标签。
    if (!input || input instanceof vscode.TabInputText) return;
    if (input instanceof vscode.TabInputWebview &&
        (input.viewType === ChatViewProvider.panelViewType ||
         input.viewType === `mainThreadWebview-${ChatViewProvider.panelViewType}`)) return;
    clearEditorSelection("活动标签不支持");
  };

  context.subscriptions.push(
    // 必须走 `outputChannel()`（它会**赋值**给模块级的 `output`）：写成
    // `output ?? vscode.window.createOutputChannel(...)` 的话那个新建的通道不会被记住，
    // 于是第一次真正落日志时懒加载又建一个——输出下拉里从此有**两个** 「DSH Chat」，
    // 其中一个永远是空的（2026-09-17 修）。
    outputChannel(),
    controller,
    provider,
    // 必须注册 server 本身：deactivate 时 dispose 会**关掉本窗口与 supervisor 的长连接**
    // （不再杀任何进程——dsh 的生死由 supervisor 按"还有几个窗口连着"自己裁决）
    server,
    server.onDidChangeStatus((status) => controller.onServerStatus(status)),
    // 管理器的控制连接一变化就让控制器刷新内部命令状态、webview 与命令面板上下文。
    server.onDidChangeControlConnection(() => controller.onControlConnectionChanged()),
    controller.onDidChangeInternalAction(() => publishInternalAction()),

    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(ChatViewProvider.secondaryViewType, secondaryProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    secondaryProvider,

    // 「新建对话」建在**最近活动的窗口**上：那个窗口的会话换成新的（其他窗口不动）
    vscode.commands.registerCommand("dshChat.newSession", () => controller.newSession(controller.activeViewId())),
    vscode.commands.registerCommand("dshChat.history", async () => {
      await controller.openHistory();
      controller.revealActiveView();
    }),
    // 「DSH: 查看消息通知」：打开通知抽屉（空队列也照开，抽屉自己渲染空态与已确认历史）。
    // 与 history 同一条路由：命令是用户显式动作，可以把最近活动窗口带到前台；
    // 一个窗口都没有时由控制器唤起主侧栏并等它就绪（不广播给所有视图）。
    vscode.commands.registerCommand("dshChat.notifications", () => {
      controller.openNotifications();
      controller.revealActiveView();
    }),
    vscode.commands.registerCommand("dshChat.toolbarPreferences", () => {
      controller.openToolbarPreferences();
    }),
    // 「在编辑器中打开」：webview 按钮会把点击来源窗口的会话与窗口本身带过来；
    // 命令面板直接执行（没有来源窗口）时用最近活动窗口的会话、落点是当前活动分组。
    // 落点规则（用户 2026-10-10 口径）：来源窗口自己就在某个标签组里就在**那一组**
    // 开新标签，否则用已有活动分组，都没有才新开一个分组（见 `editorColumnFor`）。
    vscode.commands.registerCommand(
      "dshChat.openInEditor",
      (sessionId?: string, sourceViewId?: string) => {
        log(
          `[cmd] openInEditor session=${sessionId ?? "（无来源窗口，取活动窗口）"}` +
            ` source=${sourceViewId ?? "（命令面板）"}`,
        );
        const column = provider.editorColumnFor(sourceViewId);
        return provider.openPanel(sessionId ?? controller.activeSessionId(), column).panel;
      },
    ),
    // 编辑器标题栏（`editor/title` 贡献点）那颗鲸鱼按钮的两个落点：
    // - **单击**：开在**用户当前所在的编辑器分组**里（`ViewColumn.Active`，不是旁边
    //   新开一个分组），直接起一个**新会话**（用户 2026-09-15 口径：在编辑窗口右上角
    //   点一下，本分组里多一个 DSH 新会话标签页并跳过去）；
    // - **Alt+单击**：在相邻编辑器分组打开，VS Code 可复用已有分组，代码与对话同时可见（用户
    //   2026-11-24 口径）。VS Code 的菜单 `alt` 字段接住 Alt 按住时的点击（工具栏在
    //   Alt 按下时切到 alt 命令），所以这里注册两条命令，落点规则都住在
    //   `ChatViewProvider`，命令侧不写死分组常量。
    // 新会话是用户显式动作，允许拉起后台（见 supervisorManager 的口径），`newSession`
    // 内部就是按 `{ start: true }` 连的。
    vscode.commands.registerCommand("dshChat.newSessionInGroup", async () => {
      const { viewId } = provider.openPanelInCurrentGroup();
      log(`[cmd] newSessionInGroup viewId=${viewId}`);
      await controller.newSession(viewId);
    }),
    // 上面那条的 Alt 分支：`package.json` 的 `editor/title` 菜单把 `alt` 指到这里。
    // 菜单 `alt` 只认 `contributes.commands` 里声明过的命令；它的标题同时是按住 Alt
    // 时悬停提示的后半句（`editorColumn.test.ts` 钉着这两条清单事实）。
    vscode.commands.registerCommand("dshChat.newSessionBeside", async () => {
      const { viewId } = provider.openPanelBeside();
      log(`[cmd] newSessionBeside viewId=${viewId}`);
      await controller.newSession(viewId);
    }),
    // 「停止生成」停最近活动窗口正在跑的这一轮（后台继续）
    vscode.commands.registerCommand("dshChat.stop", () => controller.stopActive()),
    // 「启动内部 DSH」：**用户显式要求**，允许在内部后台不存在时拉起一套
    // （关掉 `dshChat.autoConnect` 时，这就是界面上那枚按钮的落点）
    vscode.commands.registerCommand("dshChat.startServer", () => controller.startInternal()),
    // 「连接内部 DSH」与上一条**同一套逻辑**（有就接上、没有就起一套，见
    // docs/design-supervisor.md「同生共死」与「连接条按钮矩阵」）；「连接外部 DSH」只接已经在跑的外部地址，
    // 从不拉起任何东西（地址没配时报一条日志）
    vscode.commands.registerCommand("dshChat.connectInternal", () => controller.connectInternal()),
    vscode.commands.registerCommand("dshChat.connectExternal", () => controller.connectExternal()),
    // 旧命令键仍可被快捷键 / API 直接执行：没有控制连接时不能重启，否则会打断别的窗口
    // 正在共用的后台。命令面板已经由 context key 隐藏，这里由共用防线给原生双语提示。
    vscode.commands.registerCommand("dshChat.restartServer", () => {
      if (!allowInternalControlCommand("重启内部 DSH")) return;
      return controller.restart();
    }),
    // 「停止内部 DSH」：只有本窗口已持有内部控制连接时才允许执行（共用防线）。
    // 请 supervisor 把 dsh 一起收场并退出（**扩展自己不 taskkill**），同时收掉本窗口的连接
    // ——只发停止请求不收连接的话，客户端会在 dsh 消失后一直重连，界面反复跳回"连接中"
    // （见 `ChatController.stopServer`）。
    vscode.commands.registerCommand("dshChat.stopServer", async () => {
      if (!allowInternalControlCommand("停止内部 DSH")) return;
      const stopped = await controller.stopServer();
      // 回执必须**如实**：控制器没有执行停止时不能声称"已停止"。
      await vscode.window.showInformationMessage(
        stopped
          ? vscode.l10n.t("Requested shutdown of internal DSH and its supervisor.")
          : vscode.l10n.t("Could not send the shutdown request to the internal DSH supervisor."),
      );
    }),
    // 外部服务器（dshChat.url）要求授权时，令牌从这里输入
    vscode.commands.registerCommand("dshChat.setToken", () => controller.setToken()),
    vscode.commands.registerCommand("dshChat.showLogs", () => {
      outputChannel().show(true);
    }),
    vscode.commands.registerCommand("dshChat.showDiagnostics", async () => {
      const status = server.getStatus();
      const shared = server.sharedSummary();
      const state = server.peekState();
      const target = controller.connectTarget;
      const message = [
        vscode.l10n.t("Server state: {0}", status.state),
        // 「我现在连的到底是哪一个」——这一行就是诊断要回答的首要问题（2026-09-19 加）：
        // 从前它只能从"地址/是不是本扩展启动的"间接推，自动选路接入内部时即便配了 url 也可能
        // 连内部，光看那两行会读错（用户实测：连着外部，诊断里却写着内部那一套）。
        target === "external"
          ? vscode.l10n.t("Connection target: {0}", vscode.l10n.t("external DSH (dshChat.url)"))
          : target === "desktop"
            ? vscode.l10n.t("Connection target: {0}", vscode.l10n.t("DSH desktop app (its built-in service)"))
            : target === "internal"
              ? vscode.l10n.t("Connection target: {0}", vscode.l10n.t("internal DSH (supervisor)"))
              : vscode.l10n.t("Connection target: not chosen yet"),
        status.info ? vscode.l10n.t("Address: {0}", status.info.baseUrl) : undefined,
        // 「是不是本扩展启动的」**只在外部模式下才是否**：内部后台一律由本扩展拉起，
        // 区别只在于"是不是**这个窗口**拉起的"；桌面端内置的那套既不归本扩展拉、也不归它管。
        // 原来写成 yes / no(用 url) 会误导用户（用户 2026-09-13 报：连到别的窗口拉起的那个时，
        // 它明明也是本扩展启动的）。
        status.info
          ? status.info.ownership === "external"
            ? vscode.l10n.t("Started by this extension: {0}", vscode.l10n.t("no (external dshChat.url)"))
            : status.info.ownership === "desktop"
              ? vscode.l10n.t("Started by this extension: {0}", vscode.l10n.t("no (the DSH desktop app runs it)"))
              : vscode.l10n.t(
                  "Started by this extension: {0}",
                  status.info.owned
                    ? vscode.l10n.t("yes, by this window")
                    : vscode.l10n.t("yes, by another window (shared)"),
                )
          : undefined,
        shared
          ? vscode.l10n.t(
              "Shared with other VS Code windows: {0}",
              shared.ownership === "self"
                ? vscode.l10n.t("this window started the supervisor, {0} window(s) in total", shared.hostCount)
                : shared.ownership === "peer"
                  ? vscode.l10n.t("using the supervisor of another window, {0} window(s) in total", shared.hostCount)
                  : shared.ownership === "desktop"
                    ? vscode.l10n.t("no (the DSH desktop app serves it)")
                    : vscode.l10n.t("no (external dshChat.url)"),
            )
          : undefined,
        status.detail ? vscode.l10n.t("Detail: {0}", resolveForVsCode(status.detail)) : undefined,
        // 只列**当前后台自己的**进程：守护进程 + 它持有的 dsh。
        // （曾经这里会"扫描并报残留进程"，但那个判定依赖命令行匹配、分不清"在用"与"没人管"，
        //   准确度不够——不准确的判定不如不要，用户 2026-09-13 定。）
        state
          ? vscode.l10n.t(
              "Server processes: supervisor {0}{1}",
              state.supervisorPid,
              state.serverPid === undefined ? "" : `, dsh ${state.serverPid}`,
            )
          : undefined,
        vscode.l10n.t("Supervisor directory: {0}", server.rendezvousDirectory),
        vscode.l10n.t("Supervisor log: {0}", server.logPath),
        vscode.l10n.t("Extension log: the “DSH Chat” output channel"),
      ]
        .filter(Boolean)
        .join("\n");
      await vscode.window.showInformationMessage(message, { modal: true });
    }),

    // 编辑器与资源管理器右键入口。
    //
    // 「添加选区」与「添加文件」**合并成一条命令**（用户 2026-09-14 口径）：同一个
    // 快捷键 `alt+shift+2` 与同一个右键项，行为按「当前有没有选中」自己分派——
    // 有选中就加选区，没有就加整个文件。
    //
    // **三者一律走 `@` 引用**（用户 2026-09-14 口径：「不论是目录、文件、文件某行，
    // 均以 @ 引用形式而不是附件形式添加」）：插入的是 `@路径` / `@路径#L12-L40` /
    // `@目录/` 这样的**正文 token**，由模型自己用 `read` / `list` 去读；
    // 附件（上传、图片）只从回形针与拖放那条通道走。
    //
    // **坑（用户 2026-09-14 实测报的）**：VS Code 给 `editor/context` 的命令也会把
    // **当前文档的 uri** 当作第一个参数传进来，和 `explorer/context` 一模一样。所以
    // 「有 uri 就当资源管理器点击」会把编辑器里选中的代码当成「添加整个文件」——
    // 右键菜单于是永远加整文件。判据必须是「这个 uri 是不是当前编辑器打开的那份」：
    // 是 → 编辑器入口（按选区分派）；不是 → 资源管理器点中的那个文件。
    //
    // 残留的歧义：在资源管理器里右键**正好是当前编辑器打开的那份文件**、且编辑器里
    // 有选区时，按选区处理。那种情形下「加选中的这段」也是合理读法，不必再加一个
    // 命令 id 去区分。
    //
    // 命令标题**不能**随选中状态变化：菜单项标题来自 `package.json` 的
    // `contributes.commands`，运行期没有任何 API 能改（菜单贡献项本身也不支持逐项
    // `title` 覆盖，见 microsoft/vscode#34048）。所以统一命名为
    // 「添加文件(或选区)到对话」，把两种语义都写在名字里。
    vscode.commands.registerCommand("dshChat.addToChat", (uri?: vscode.Uri) => {
      const editor = vscode.window.activeTextEditor;
      const fromEditor =
        uri !== undefined && editor !== undefined && uri.toString() === editor.document.uri.toString();

      // 资源管理器点中的文件（且不是编辑器里正开着的那份）→ 加这个文件的 `@` 引用
      if (uri && !fromEditor) {
        if (uri.scheme !== "file") return;
        void controller.addFileContext(uri.fsPath);
        controller.revealActiveView();
        return;
      }

      if (!editor) return;
      const source = sourceOfEditor(editor);
      if (!source) return;
      const lines = selectionLines(editor.selection);
      if (source.remoteFile) {
        // 虚拟文件不走本机工作区路径；由控制器核对原连接与会话，再向插入的窗口回焦。
        controller.addRemoteFileContext(source.remoteFile, lines);
        return;
      }
      // 普通文件把**绝对路径**交给控制器：它按目标窗口会话的执行目录折算（与自动引用
      // 同一份函数），目录之外退绝对路径。**不能**用 `workspace.asRelativePath`——多根
      // 工作区会带上工作区文件夹名，那个拼写再按会话目录解释一次就会指到
      // `<cwd>/<文件夹名>/…`。
      if (lines) controller.addSelection(source.filePath, lines);
      else void controller.addFileContext(source.filePath);
      // 焦点回到加引用的窗口，不能把编辑区对话硬拽回侧栏。
      controller.revealActiveView();
    }),
    // 目录单独入口：Windows/Linux 的文件对话框不能同时选文件和目录
    // （见 controller.pickFiles 的注释），所以目录走独立命令。
    // 右键文件夹时 uri 直接给到，不再弹对话框。
    vscode.commands.registerCommand("dshChat.addFolder", async (uri?: vscode.Uri) => {
      if (uri) await controller.addFileContext(uri.fsPath);
      else await controller.addFolder();
      controller.revealActiveView();
    }),

    // 编辑器「当前选区」自动进芯片（评审 2026-11-24 口径）：选中即显示、发送时把
    // 引用分笔传给宿主，**不碰草稿**——与上面的 addToChat（显式把 token 写进草稿）
    // 互补，两条链互不影响。
    //
    // 选区事实只读本次事件（不是活动编辑器全局快照），只取主选区。
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections, kind }) => {
      const primary = selections[0];
      // 未知来源可能是 VS Code 恢复焦点或编辑器状态；它可以使已有选区失效，不能恢复选区。
      if (kind === undefined) {
        if ((!primary || primary.isEmpty) && textEditor === selectionSourceEditor) {
          clearEditorSelection("选区已折叠（来源未知）");
        }
        return;
      }
      captureEditorSelection(textEditor, primary, kind === vscode.TextEditorSelectionChangeKind.Mouse);
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return clearForUnsupportedActiveTab();
      if (!sourceOfEditor(editor)) return clearEditorSelection("活动编辑器不支持");
      if (editor === selectionSourceEditor) return;
      // 聚焦另一普通文件只允许整文件引用；不能读取该编辑器遗留的选区。
      if (selectionMode() === "file") captureEditorSelection(editor);
      else if (selectionSourceEditor) clearEditorSelection("活动编辑器变化");
    }),
    vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
      const source = selectionSourceEditor?.document.uri.toString();
      if (source && closed.some((tab) =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === source)) {
        return clearEditorSelection("源文件标签已关闭");
      }
      clearForUnsupportedActiveTab();
    }),
    vscode.window.tabGroups.onDidChangeTabGroups(clearForUnsupportedActiveTab),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document === selectionSourceEditor?.document) clearEditorSelection("源文档已关闭");
    }),

    // 界面相关配置（界面样式 / 分隔线颜色 / diff 排版 / 语言 / 字号 / 问卷题数）
    // 改了即时生效，不必重载窗口。它们都是纯显示层：重载会丢掉滚动位置与展开状态，
    // 代价不成比例。工作步骤展示来自 Host 设置，不走 VS Code 配置（见 controller 的
    // applyTranscriptView）。
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("dshChat.diffLayout")) controller.refreshDiffLayout();
      if (
        event.affectsConfiguration("dshChat.interfaceStyle") ||
        event.affectsConfiguration("dshChat.claudeCode.turnDivider") ||
        event.affectsConfiguration("dshChat.language") ||
        event.affectsConfiguration("dshChat.fontSize") ||
        event.affectsConfiguration("dshChat.questionBatch")
      ) {
        controller.refreshAppearance();
      }
      // 连接行为：`dshChat.url` / `dshChat.internalCaFile` / `dshChat.externalCaFile` / `dshChat.trustSystemCertificates` / `dshChat.command` / `dshChat.desktopExecutable` 改了要
      // **重载窗口**（它们只在激活期读一次，不重载的话用户改了 `dshChat.url`（启动命令、
      // 桌面端路径也一样）却仍连着旧目标。**连接配置不再就地热切换**（用户口径 2026-09-14：
      // 太复杂，改成重载窗口生效）。原地切需要"断干净 + 按新配置接上 + 换分组 + 别把别人的
      // 后台带走"一整套时序，收益却只是省一次窗口重载——不值得。这里的提示是**唯一**的生效
      // 入口（README 里写明了这一条；配置项说明只写作用，不写"改完需重载"这类套话，见 AGENTS.md）。
      if (
        event.affectsConfiguration("dshChat.url") ||
        event.affectsConfiguration("dshChat.internalCaFile") ||
        event.affectsConfiguration("dshChat.externalCaFile") ||
        event.affectsConfiguration("dshChat.trustSystemCertificates") ||
        event.affectsConfiguration("dshChat.command") ||
        event.affectsConfiguration("dshChat.desktopExecutable")
      ) {
        void promptServerReload();
      }
      // `dshChat.autoConnect` 例外（用户 2026-09-19 口径）：它只是"自动路径的许可"，
      // 改动**即时生效、不必重载窗口**——把新许可交给管理器即可。**它不负责连接**：
      // 自动连接一个扩展宿主只做一次（激活期那一趟），改开关既不触发新的选路，也不打断
      // 已建的连接；用户此时的显式动作照常放行。
      if (event.affectsConfiguration("dshChat.autoConnect")) {
        controller.applyAutoConnect(host.config().get<boolean>("autoConnect") ?? true);
      }
      if (event.affectsConfiguration("dshChat.autoSelection")) {
        const mode = selectionMode();
        clearEditorSelection(`配置变化：档位=${mode}`);
        const editor = vscode.window.activeTextEditor;
        if (mode === "file" && editor) captureEditorSelection(editor);
      }
    }),
    // 打开 / 关掉文件夹会改「新会话落在哪个目录」（空态页那一行提示，含它可不可改），
    // 也决定还能不能给空态窗口补上那条空壳会话（没有目录时建不出来）
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void controller.applyWorkspaceFoldersChange();
    }),
  );
  // 初次激活时可以引用当前文件，不能复用 VS Code 恢复的选区。
  const editor = vscode.window.activeTextEditor;
  if (selectionMode() === "file" && editor) captureEditorSelection(editor);
}

/** 服务器配置改了：提示重载窗口（这是唯一生效方式）。 */
async function promptServerReload(): Promise<void> {
  const picked = await vscode.window.showInformationMessage(
    vscode.l10n.t("Server settings changed. Reload the window to apply them."),
    vscode.l10n.t("Reload Window"),
  );
  if (picked) void vscode.commands.executeCommand("workbench.action.reloadWindow");
}

/** 启动期收尾：清理上次异常退出留下的文件锁，并按配置**自动连接一次**。 */
function startup(
  config: () => vscode.WorkspaceConfiguration,
  controller: ChatController,
): void {
  // 启动初期的残留处置：
  //
  // **supervisor 的会合文件与进程都不在这里动**。新形态下"没人用"由 supervisor 自己
  // 按连接数裁决（默认空闲 10 秒就收场），扩展启动时**没有**任何需要"清理残留"的动作
  // —— 旧实现那套"清失效心跳 / 回收遗留租约"是在替多方协商擦屁股，现在没有协商了。
  //
  // 唯一保留的是**崩溃遗留的 writer 锁**清理，而且必须在起 dsh 之前：
  // `dsh web` 的 boot 会去锁 `.credentials.yaml`，等 30 秒拿不到就把整个进程带走
  // （用户实测的 `atomic-write: timed out waiting for the writer lock`）。
  // 库本身刻意不回收孤儿锁，所以这一步是扩展的责任。
  const autoConnect = config().get<boolean>("autoConnect") ?? true;
  void clearStaleDocumentLocks(log)
    .then((result) => {
      if (result.cleared.length) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "Cleared the file lock left behind by the last abnormal exit (otherwise the dsh server would fail to start while waiting for it).",
          ),
        );
      }
      if (result.held.length) {
        log(`[lock] ${result.held.join("、")} 仍有持有者，未清理`);
      }
    })
    .catch((error: unknown) => {
      log(`[lock] 残留锁检测失败：${error instanceof Error ? error.message : String(error)}`);
    })
    .finally(() => {
      // 自动连接的决策全在控制器里，而且**一个扩展宿主只做一次**
      // （闸在 `ChatController.autoConnect`：重复调用只返回同一条链）：
      // - `autoConnect` 开着：**选一次路**（外部地址可达 → 外部；外部 TLS 校验失败仍按终止
      //   错误处理、不回落。之后依次：内部已配置且守护进程存活、TCP 可达 → 内部；可接入的
      //   桌面端 → 桌面端；仅内部守护进程存活 → 内部；都没有 → 启动内部，未配置内部启动
      //   命令时启动桌面端）。前四档只接入、不启动；此后目标粘住不放、只接上不拉起（使用
      //   途中的断线也照这条走：按原目标继续重连，不重新选路；后台明确终结或用户停止才回按钮态）；
      // - 关着：完全不自动连——只探测两轴、把连接条切到按钮态等用户点。
      // 这一次要等文档锁清完（上面那串异步），所以窗口的 `ready` / 恢复可能先到：那一刻
      // 控制器不自己连接，把"上次开着哪条会话"留着，等这一趟连上后由 `onConnected` 接回。
      void controller.autoConnect(autoConnect);
    });
}

/** VS Code ≥ 1.106 才有辅助侧栏（secondarySidebar 视图容器贡献点）。 */
function supportsSecondarySidebar(): boolean {
  const [major, minor] = vscode.version.split(".").map((part) => Number.parseInt(part, 10));
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  return major > 1 || (major === 1 && minor >= 106);
}

export function deactivate(): void {
  // 全部资源（含 ServerManager.dispose → stop() 杀服务器进程树）随
  // context.subscriptions 在 deactivate 时释放，这里无需额外动作
}
