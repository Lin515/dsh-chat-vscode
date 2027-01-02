/**
 * vscode API 的离线 stub：给需要驱动**真的**宿主模块的测试用（`ChatController` 等
 * `import * as vscode from "vscode"`，离线起不了实例）。
 *
 * esbuild.scripts.mjs 用 `alias` 把裸说明符 `vscode` 指到本文件：不 import vscode
 * 的测试条目完全不受影响，仍然打真包。这里要覆盖到**导入期就会读**的面（枚举、
 * 错误构造器、事件发射器），否则缺项只会得到 `undefined`，等到某个场景真走到才炸；
 * 其余调用按场景需要补。
 */

class DisposableLike {
  constructor(private readonly cb?: () => void) {}
  dispose(): void {
    this.cb?.();
  }
}

/** 记录写入目标，供偏好隔离断言使用。 */
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };

const configValues = new Map<string, unknown>();
const workspaceConfigValues = new Map<string, unknown>();
export const configUpdates: Array<{ key: string; value: unknown; target: unknown }> = [];
const config = {
  get: (key: string) => workspaceConfigValues.has(key) ? workspaceConfigValues.get(key) : configValues.get(key),
  has: (key: string) => workspaceConfigValues.has(key) || configValues.has(key),
  inspect: (key: string) => {
    const globalValue = configValues.get(key);
    const workspaceValue = workspaceConfigValues.get(key);
    if (globalValue === undefined && workspaceValue === undefined) return undefined;
    return { key, globalValue, workspaceValue };
  },
  update: async (key: string, value: unknown, target?: unknown) => {
    configUpdates.push({ key, value, target });
    if (target === ConfigurationTarget.Workspace) workspaceConfigValues.set(key, value);
    else configValues.set(key, value);
  },
};
export function setTestConfigValue(key: string, value: unknown): void {
  configValues.set(key, value);
}
/** 模拟工作区设置覆盖：合并后的 `get` 优先读它，而 `inspect` 仍分开暴露 global/workspace。 */
export function setTestWorkspaceConfigValue(key: string, value: unknown): void {
  workspaceConfigValues.set(key, value);
}
export function resetTestConfig(): void {
  configValues.clear();
  workspaceConfigValues.clear();
  configUpdates.length = 0;
}

export const Disposable = DisposableLike;
/**
 * `vscode.l10n.t` 的桩：与真身一样做 `{0}` 位置替换。
 *
 * 宿主 `reportError` 是用 `t("{0}: {1}", 前缀, 原因)` 拼整句的，不做替换的话记下来的原生
 * 提示就是模板串本身（`{0}: {1}`），断言不到真实文案。单参数的调用照旧原样返回。
 */
export const l10n = {
  t: (message: string, ...args: unknown[]) =>
    args.reduce<string>((text, value, index) => text.replaceAll(`{${index}}`, String(value)), message),
};
export const env = {
  language: "zh-cn",
  /** 远端窗口（Remote-SSH / WSL / 容器 / Codespaces）的标识；测试按需替换。 */
  remoteName: undefined as string | undefined,
  clipboard: { writeText: async () => undefined },
  /** `vscode.env.openExternal` 实际收到的地址（离线断言用）。 */
  openExternal: async (uri: unknown) => {
    const target = uri as { href?: string; fsPath?: string; toString?: () => string } | undefined;
    openedExternalUrls.push(String(target?.href ?? target?.fsPath ?? target ?? ""));
    return true;
  },
};
export const openedExternalUrls: string[] = [];

/** `vscode.window.showWarningMessage` 的一次调用（离线断言用）。 */
export interface WarningCallRecord {
  message: string;
  /** 第二参数是 `MessageOptions` 时记在这里（如模态确认的 `{ modal: true }`）。 */
  options: { modal?: boolean; detail?: string } | undefined;
  /** 其余按钮：真实 API 里是 `MessageItem` 对象或字符串。 */
  items: unknown[];
}

/**
 * 原生警告的全部调用记录（按顺序）。
 *
 * 明文 HTTP 的授权确认走 `showWarningMessage(..., { modal: true }, cancelItem, proceedItem)`；
 * 这里把**原始按钮对象**原样保存，测试可以按位置（允许项在最后）模拟点击、按对象身份
 * 模拟 VS Code 回传，并断言没有用标题字符串/新构造的同名对象冒充用户选择。
 */
export const warningCalls: WarningCallRecord[] = [];

export type WarningResponder = (call: WarningCallRecord) => unknown;

let warningResponder: WarningResponder = () => undefined;

/** 设定下一次及之后 `showWarningMessage` 返回什么（默认返回 `undefined`，等同关闭/ESC）。 */
export function setWarningResponder(responder: WarningResponder): void {
  warningResponder = responder;
}

/** 清空警告记录并把应答恢复成默认取消（每个场景开始时调用）。 */
export function resetWarnings(): void {
  warningCalls.length = 0;
  warningResponder = () => undefined;
}

/** 模拟用户点了某个按钮（按值身份返回传入的按钮对象，与真实 VS Code 一致）。 */
export function chooseWarningItem(call: WarningCallRecord, index: number): unknown {
  return call.items[index];
}

/**
 * `vscode.window.showQuickPick` 的离线记录与应答。
 *
 * 打开方式选择器测试用：每次调用记录实际传入的选项和选项对象；应答函数拿到记录后
 * 返回其中一项、原样返回 `undefined`（取消）或任意测试需要的值。
 */
export interface QuickPickCallRecord {
  items: unknown[];
  options: unknown;
}
export const quickPickCalls: QuickPickCallRecord[] = [];
export type QuickPickResponder = (call: QuickPickCallRecord) => unknown;
let quickPickResponder: QuickPickResponder = () => undefined;
export function setQuickPickResponder(responder: QuickPickResponder): void {
  quickPickResponder = responder;
}
export function resetQuickPick(): void {
  quickPickCalls.length = 0;
  quickPickResponder = () => undefined;
}
/**
 * 编辑器调用记录（离线断言用）。
 *
 * `openAttachment` 的「打开」是**编辑器侧**的动作，桩里没有真编辑器，只能把调用记下来
 * 供断言：`openTextDocument` + `showTextDocument` 是**文本**那条路（图片等二进制走不通，
 * 真机会抛「文件似乎是二进制文件」），`vscode.open` 命令是**二进制/图片**那条路
 * （VS Code 自己挑编辑器）。以前这里一律抛异常，于是「点开了没有」在离线根本断言不了。
 */
export const editorCalls = {
  opened: [] as string[],
  shown: [] as string[],
  /** `vscode.open` 命令的目标（图片等二进制走这条）。 */
  openedViaCommand: [] as string[],
  reset(): void {
    editorCalls.opened.length = 0;
    editorCalls.shown.length = 0;
    editorCalls.openedViaCommand.length = 0;
  },
};

/**
 * VS Code **原生通知**的调用记录（离线断言用）。
 *
 * `showErrorMessage` 在桩里本来是 no-op，「有回显就留在那一行、没有回显才弹原生提示」
 * 这条口径于是没有可断言的落点（宿主走 `ChatController.reportError` → 这里）。
 * 只记第一个参数（那是整句提示），其余项忽略。
 */
export const nativeErrors: string[] = [];

/** `showInformationMessage` 的原生提示记录（打开方式记住提示等）。 */
export const informationMessages: string[] = [];

export interface InformationCallRecord {
  message: string;
  options: { modal?: boolean; detail?: string } | undefined;
  items: unknown[];
}

/** `showInformationMessage` 的完整调用记录（含模态选项与按钮）。 */
export const informationCalls: InformationCallRecord[] = [];
export type InformationResponder = (call: InformationCallRecord) => unknown;
let informationResponder: InformationResponder = () => undefined;

export function setInformationResponder(responder: InformationResponder): void {
  informationResponder = responder;
}

export function resetInformation(): void {
  informationCalls.length = 0;
  informationResponder = () => undefined;
}

/**
 * `window.createWebviewPanel` 的调用记录（编辑区面板落点断言用）。
 *
 * 编辑器标题栏那颗鲸鱼的两个命令都经 `ChatViewProvider.openPanel` 落到这里：
 * `viewColumn` 是 `ViewColumn.Active`（单击）或 `ViewColumn.Beside`（Alt+单击），
 * `preserveFocus: false` 表示点了要跳过去。面板替身只覆盖 `attachPanel` 会碰到的面。
 */
export interface CreatedWebviewPanelRecord {
  viewType: string;
  title: string;
  viewColumn: number | undefined;
  preserveFocus: boolean;
  panel: unknown;
}
export const createdWebviewPanels: CreatedWebviewPanelRecord[] = [];

/**
 * 面板替身：覆盖 ChatViewProvider 与控制面板宿主会碰到的面（webview 事件、图标、标题、
 * reveal），并记录宿主发出的消息与可见性变化，供离线宿主断言驱动。
 */
export interface FakeWebviewPanel {
  viewColumn: number | undefined;
  visible: boolean;
  active: boolean;
  iconPath: unknown;
  title: string;
  webview: {
    options: unknown;
    html: string;
    cspSource: string;
    postedMessages: unknown[];
    asWebviewUri: (uri: unknown) => unknown;
    onDidReceiveMessage: (listener: (message: unknown) => void) => DisposableLike;
    postMessage: (message: unknown) => Promise<boolean>;
  };
  revealCalls: Array<{ viewColumn: unknown; preserveFocus: unknown }>;
  onDidDispose: (listener: () => void) => DisposableLike;
  onDidChangeViewState: (listener: (event: { webviewPanel: FakeWebviewPanel }) => void) => DisposableLike;
  reveal: (viewColumn?: unknown, preserveFocus?: unknown) => void;
  dispose: () => void;
  /** 测试辅助：模拟面板页面发来一条消息。 */
  fireMessage: (message: unknown) => void;
  /** 测试辅助：模拟可见性变化并触发 onDidChangeViewState。 */
  setVisible: (visible: boolean) => void;
  /** 测试辅助：模拟 VS Code 关闭面板。 */
  fireDispose: () => void;
}

export function createFakeWebviewPanel(viewColumn: number | undefined, visible = true): FakeWebviewPanel {
  const messageListeners: Array<(message: unknown) => void> = [];
  const disposeListeners: Array<() => void> = [];
  const viewStateListeners: Array<(event: { webviewPanel: FakeWebviewPanel }) => void> = [];
  let disposed = false;
  const postedMessages: unknown[] = [];
  const panel: FakeWebviewPanel = {
    viewColumn,
    visible,
    active: true,
    iconPath: undefined as unknown,
    title: "DSH",
    webview: {
      options: undefined as unknown,
      html: "",
      cspSource: "vscode-webview://test",
      postedMessages,
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        messageListeners.push(listener);
        return new DisposableLike(() => {
          const index = messageListeners.indexOf(listener);
          if (index >= 0) messageListeners.splice(index, 1);
        });
      },
      postMessage: async (message: unknown) => {
        postedMessages.push(message);
        return true;
      },
    },
    revealCalls: [],
    onDidDispose: (listener: () => void) => {
      disposeListeners.push(listener);
      return new DisposableLike(() => {
        const index = disposeListeners.indexOf(listener);
        if (index >= 0) disposeListeners.splice(index, 1);
      });
    },
    onDidChangeViewState: (listener: (event: { webviewPanel: FakeWebviewPanel }) => void) => {
      viewStateListeners.push(listener);
      return new DisposableLike(() => {
        const index = viewStateListeners.indexOf(listener);
        if (index >= 0) viewStateListeners.splice(index, 1);
      });
    },
    reveal: (column?: unknown, preserveFocus?: unknown) => {
      panel.revealCalls.push({ viewColumn: column, preserveFocus });
      panel.visible = true;
      panel.active = true;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      panel.visible = false;
      for (const listener of [...disposeListeners]) listener();
    },
    fireMessage: (message: unknown) => {
      for (const listener of [...messageListeners]) listener(message);
    },
    setVisible: (nextVisible: boolean) => {
      panel.visible = nextVisible;
      for (const listener of [...viewStateListeners]) listener({ webviewPanel: panel });
    },
    fireDispose: () => panel.dispose(),
  };
  return panel;
}

/** 面板恢复序列化器的登记（离线断言用）。 */
export const webviewPanelSerializers = new Map<
  string,
  { deserializeWebviewPanel: (panel: FakeWebviewPanel, state?: unknown) => unknown }
>();

export const window = {
  activeTextEditor: undefined,
  // 编辑区标签组：「在编辑器中打开」的落点判定（`editorColumn.test.ts`）要读它。
  // 默认没有分组 = 空窗口，落到 `ViewColumn.Beside`（新开一个分组）
  tabGroups: { all: [] as unknown[], activeTabGroup: undefined as unknown },
  /** 编辑器标题栏鲸鱼的两个命令：落点（本分组 / 右侧并排）与聚焦都从这里断言。 */
  createWebviewPanel: (
    viewType: string,
    title: string,
    showOptions: number | { viewColumn?: number; preserveFocus?: boolean },
    _options?: unknown,
  ) => {
    const options = typeof showOptions === "object" && showOptions !== null ? showOptions : { viewColumn: showOptions };
    const panel = createFakeWebviewPanel(options.viewColumn);
    createdWebviewPanels.push({
      viewType,
      title,
      viewColumn: options.viewColumn,
      preserveFocus: options.preserveFocus ?? false,
      panel,
    });
    return panel;
  },
  registerWebviewPanelSerializer: (
    viewType: string,
    serializer: { deserializeWebviewPanel: (panel: FakeWebviewPanel, state?: unknown) => unknown },
  ) => {
    webviewPanelSerializers.set(viewType, serializer);
    return new DisposableLike(() => {
      if (webviewPanelSerializers.get(viewType) === serializer) webviewPanelSerializers.delete(viewType);
    });
  },
  showErrorMessage: async (message: string) => {
    nativeErrors.push(String(message));
    return undefined;
  },
  showInformationMessage: async (message: unknown, ...args: unknown[]) => {
    informationMessages.push(String(message));
    let options: InformationCallRecord["options"];
    let items: unknown[];
    const first = args[0];
    if (typeof first === "object" && first !== null && !("title" in first)) {
      options = first as InformationCallRecord["options"];
      items = args.slice(1);
    } else {
      items = args;
    }
    const record: InformationCallRecord = { message: String(message), options, items };
    informationCalls.push(record);
    return informationResponder(record);
  },
  showWarningMessage: async (message: string, ...args: unknown[]) => {
    let options: WarningCallRecord["options"];
    let items: unknown[];
    const first = args[0];
    if (typeof first === "object" && first !== null && !("title" in first)) {
      options = first as WarningCallRecord["options"];
      items = args.slice(1);
    } else {
      items = args;
    }
    const record: WarningCallRecord = { message: String(message), options, items };
    warningCalls.push(record);
    return warningResponder(record);
  },
  showInputBox: async () => undefined,
  showOpenDialog: async () => undefined,
  showQuickPick: async (items: unknown, options?: unknown) => {
    const resolved = await Promise.resolve(items);
    const record: QuickPickCallRecord = {
      items: Array.isArray(resolved) ? resolved : [],
      options,
    };
    quickPickCalls.push(record);
    return quickPickResponder(record);
  },
  showTextDocument: async (document: { uri?: { fsPath?: string } }) => {
    editorCalls.shown.push(document?.uri?.fsPath ?? "");
    return undefined;
  },
  registerFileDecorationProvider: () => new DisposableLike(),
};

/** 只用得到这两个符号值；其余档位这条链路碰不到。 */
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 };
const workspaceFolderListeners = new Set<() => void>();
/** 触发 `workspace.onDidChangeWorkspaceFolders` 的桩事件（调用方先改 workspaceFolders）。 */
export function fireWorkspaceFoldersChanged(): void {
  for (const listener of [...workspaceFolderListeners]) listener();
}
export const workspace = {
  textDocuments: [] as { uri: { toString(): string } }[],
  workspaceFolders: [],
  getConfiguration: () => config,
  fs: { stat: async () => { throw new Error("stub: fs.stat"); } },
  updateWorkspaceFolders: (
    start: number,
    deleteCount: number,
    ...foldersToAdd: { uri: { fsPath: string }; name?: string }[]
  ) => {
    workspaceUpdateCalls.push({ start, deleteCount, additions: foldersToAdd });
    const current = Array.isArray(workspace.workspaceFolders) ? [...workspace.workspaceFolders] : [];
    current.splice(
      start,
      deleteCount,
      ...foldersToAdd.map((folder, index) => ({
        uri: folder.uri,
        name: folder.name ?? folder.uri.fsPath.split(/[/\\]/u).filter(Boolean).pop() ?? folder.uri.fsPath,
        index: start + index,
      })),
    );
    workspace.workspaceFolders = current;
    return true;
  },
  openTextDocument: async (uri: { fsPath?: string }) => {
    // 真机上二进制（图片、压缩包……）在这里就抛：「文件似乎是二进制文件，不能作为文本
    // 打开」。桩里按扩展名复刻这一条，好让「二进制要改走 `vscode.open`」成为可断言的行为
    // ——2026-10-13 用户报「单击没有反应」正是踩在这里。
    if (/\.(png|jpe?g|gif|webp|bmp|ico|zip|bin|exe|pdf)$/i.test(uri?.fsPath ?? "")) {
      throw new Error("stub: 文件似乎是二进制文件，不能作为文本打开");
    }
    editorCalls.opened.push(uri?.fsPath ?? "");
    // `revealLine` 要读 `lineCount`：给一份最小文档，别让「打开」这条路在桩里就断掉
    return { uri, lineCount: 1 };
  },
  onDidChangeWorkspaceFolders: (listener: () => void) => {
    workspaceFolderListeners.add(listener);
    return new DisposableLike(() => workspaceFolderListeners.delete(listener));
  },
  onDidChangeConfiguration: () => new DisposableLike(),
  applyEdit: async () => true,
};
/** `workspace.updateWorkspaceFolders` 的调用记录（离线断言用）。 */
export const workspaceUpdateCalls: Array<{
  start: number;
  deleteCount: number;
  additions: { uri: { fsPath: string }; name?: string }[];
}> = [];
export const Uri = Object.assign(
  (v: string) => ({ fsPath: v, scheme: "file", authority: "", path: v, toString: () => `file://${v}` }),
  {
    file: (v: string) => ({
      fsPath: v,
      scheme: "file",
      authority: "",
      path: v.replace(/\\/g, "/"),
      toString: () => `file://${v.replace(/\\/g, "/")}`,
    }),
    parse: (v: string) => ({ fsPath: v }),
    joinPath: (...parts: { fsPath: string }[]) => {
      // 资源路径（dist/webview.js、media/icon.svg 等）由 joinPath 拼出来；桩里保留完整
      // 路径，CSP/本地资源断言才看得到真实文件名（不是只返回第一段）。
      const base = parts[0];
      const joined = parts.map((part) => part.fsPath).filter(Boolean).join("/");
      return { ...base, fsPath: joined, path: joined, toString: () => `file://${joined}` };
    },
    // `Uri.from({scheme, path, query})`：自定义 scheme 的展示 URI 用它构造
    from: (parts: { scheme: string; path?: string; query?: string }) => ({
      fsPath: parts.path ?? "",
      scheme: parts.scheme,
      path: parts.path ?? "",
      query: parts.query ?? "",
      toString: () => `${parts.scheme}:${parts.path ?? ""}${parts.query ? `?${parts.query}` : ""}`,
    }),
  },
);
/** 编辑器引用需要识别真正的 diff 标签输入，而不是凭 URI scheme 猜。 */
export class TabInputTextDiff {
  constructor(readonly original: unknown, readonly modified: unknown) {}
}

export function Position(line: number, character: number) {
  this.line = line;
  this.character = character;
}
export function Range(start: unknown, end: unknown) {
  this.start = start;
  this.end = end;
}
/**
 * 只读资源注册用到的几样 VS Code 面：枚举、错误构造器与事件发射器。
 *
 * 离线测试不跑真实编辑器，但被绑进测试包的宿主模块会在**导入期**读这些值；
 * 缺了它们只会得到 `undefined`，等到某个场景真的走到 provider 才炸，而且报错
 * 与实现缺陷混在一起。这里给出与官方同形的行为，测试仍按自己的替身断言。
 */
export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
export const FileChangeType = { Changed: 1, Created: 2, Deleted: 3 };

export class FileDecoration {
  constructor(
    public badge?: string,
    public tooltip?: string,
    public color?: unknown,
  ) {}
}

export class FileSystemError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "FileSystemError";
  }
  static FileNotFound(uri?: { fsPath?: string }) {
    return new FileSystemError(`File not found: ${uri?.fsPath ?? ""}`, "FileNotFound");
  }
  static FileNotADirectory(uri?: { fsPath?: string }) {
    return new FileSystemError(`File is not a directory: ${uri?.fsPath ?? ""}`, "FileNotADirectory");
  }
  static FileIsADirectory(uri?: { fsPath?: string }) {
    return new FileSystemError(`File is a directory: ${uri?.fsPath ?? ""}`, "FileIsADirectory");
  }
  static NoPermissions(uri?: { fsPath?: string }) {
    return new FileSystemError(`No permissions: ${uri?.fsPath ?? ""}`, "NoPermissions");
  }
  static Unavailable(message?: string) {
    return new FileSystemError(message ?? "Unavailable", "Unavailable");
  }
}

export class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();
  readonly event = (listener: (value: T) => void) => {
    this.listeners.add(listener);
    return new DisposableLike(() => this.listeners.delete(listener));
  };
  fire(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }
  dispose(): void {
    this.listeners.clear();
  }
}
/**
 * `executeCommand` 的**全部**调用记录（按调用顺序）。
 *
 * 离线断言「命令接线」用（例如「查看消息通知」在没有活动窗口时唤起主侧栏：
 * `dshChat.view.focus`）。只追加、不改既有行为，各测试自己清空。
 */
export const executedCommands: string[] = [];
export const commands = {
  executeCommand: async (command: string, ...args: unknown[]) => {
    executedCommands.push(command);
    // 只记「打开」这条：图片等二进制经 `vscode.open` 交给 VS Code 自己挑编辑器
    if (command === "vscode.open") {
      const uri = args[0] as { fsPath?: string } | undefined;
      editorCalls.openedViaCommand.push(uri?.fsPath ?? "");
    }
    return undefined;
  },
  registerCommand: () => new DisposableLike(),
};
export const extensions = { getExtension: () => undefined };
