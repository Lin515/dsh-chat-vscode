/**
 * 文件链接的打开方式选择（共享判据 + 真 ChatController 离线行为）。
 *
 * 扩展名清单与 `openWith` 的契约来自 `shared/fileOpen.ts`；宿主按 Host 最终 stat
 * 的绝对路径再判一次。真控制器经 `handle` 走消息分派，覆盖：VS Code 只读 / 真实与
 * 系统默认程序 / 其他程序的组合，取消，清单外与异常帧，Host stat 路径伪装，UNC 与
 * 盘符冒号，Remote-SSH 窗口，本机逐字节校验失败、Host 身份不一致、启动失败与过期。
 *
 * 只测本地、离线部分：不启动 DSH、不真的调用 PowerShell / WPS / 浏览器，不写磁盘。
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import {
  EXTERNAL_OPEN_PATH_ENV,
  buildExternalOpenCommand,
  externalOpenSpawnOptions,
  externalPathRejection,
  fileOpenChoices,
  rememberFileOpenChoice,
  rememberedFileOpenChoice,
  type ExternalOpenMode,
  type FileOpenChoice,
} from "../src/dsh/externalOpen";
import { HostFileError } from "../src/dsh/remoteFiles";
import { FILE_OPEN_EXTENSIONS, fileOpenExtension, offersOpenChoice } from "../src/shared/fileOpen";
import { ChatController } from "../src/dsh/controller";
import type { WebviewToHost } from "../src/shared/ipc";
import l10nZh from "../l10n/bundle.l10n.zh-cn.json";
import {
  configUpdates,
  informationMessages,
  quickPickCalls,
  resetQuickPick,
  resetTestConfig,
  setQuickPickResponder,
  setTestConfigValue,
} from "./vscodeTestStub";

// ---------- 1. 共享清单：原 16 种 Office / WPS + HTML 家族、PDF、EPUB ----------
{
  const expected = [
    ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm",
    ".odt", ".ods", ".odp", ".rtf", ".wps", ".et", ".dps",
    ".html", ".htm", ".xhtml", ".shtml", ".pdf", ".epub",
  ];
  assert.strictEqual(FILE_OPEN_EXTENSIONS.length, 22, "清单共 22 种");
  assert.ok(FILE_OPEN_EXTENSIONS.every((ext) => ext === ext.toLowerCase() && ext.startsWith(".")));
  assert.deepStrictEqual([...FILE_OPEN_EXTENSIONS].sort(), [...expected].sort());
  for (const extension of FILE_OPEN_EXTENSIONS) {
    assert.strictEqual(offersOpenChoice(`周报${extension}`), true, `应命中：${extension}`);
    assert.strictEqual(offersOpenChoice(`周报${extension.toUpperCase()}`), true, `大小写不敏感：${extension}`);
    assert.strictEqual(offersOpenChoice(`notes.txt${extension}`), true, `只看最后扩展名：${extension}`);
  }
  for (const path of [
    "src/main.ts", "README.md", "data.json", "figure.png", "slides.pptx.txt", "no-extension",
    "C:\\tmp\\pptx", "report.pdf?download=1", "report.pdf#page=2", "report.pdf ", "report.pdf.",
    ".pdf", "..pdf", "C:\\tmp\\notes.txt:report.pdf", "notes.txt:report.pdf",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应命中：${path}`);
  }
  assert.strictEqual(offersOpenChoice("C:\\tmp\\report.PDF"), true, "盘符路径仍按字面末扩展名");
  assert.strictEqual(offersOpenChoice("\\\\server\\share\\report.pdf"), true, "清单只判类型，UNC 由宿主另拦");
}
console.log("fileOpenChoice: 共享扩展名清单（22 种）与字面末扩展名判据 ✓");

// ---------- 2. 外部路径形状：UNC 与 Windows 盘符后的冒号 ----------
{
  for (const path of ["\\\\server\\share\\report.pdf", "//server/share/report.pdf"]) {
    assert.strictEqual(externalPathRejection(path), "unc", `应拦成 UNC：${path}`);
  }
  assert.strictEqual(externalPathRejection("C:\\tmp\\notes.txt:report.pdf"), "drive-colon");
  assert.strictEqual(externalPathRejection("C:\\tmp\\report.pdf"), undefined);
  assert.strictEqual(externalPathRejection("/tmp/report.pdf"), undefined);
}
console.log("fileOpenChoice: 外部路径形状门禁（UNC / 盘符后冒号） ✓");

// ---------- 3. 各平台选项：externalOther 只在 Windows 提供 ----------
{
  assert.deepStrictEqual(fileOpenChoices("win32"), ["vscode", "externalDefault", "externalOther"]);
  assert.deepStrictEqual(fileOpenChoices("darwin"), ["vscode", "externalDefault"]);
  assert.deepStrictEqual(fileOpenChoices("linux"), ["vscode", "externalDefault"]);
}
console.log("fileOpenChoice: 平台可用选项 ✓");

// ---------- 3b. 记住的打开方式：规范化扩展名、合法值、保留其它键 ----------
{
  assert.strictEqual(fileOpenExtension("C:\\tmp\\报告.PPTX"), ".pptx");
  assert.strictEqual(fileOpenExtension("notes.txt"), undefined);
  assert.strictEqual(rememberedFileOpenChoice({ ".pptx": "externalDefault" }, "C:\\a\\deck.PPTX"), "externalDefault");
  assert.strictEqual(rememberedFileOpenChoice({ ".pdf": "vscode" }, "C:\\a\\report.pdf"), "vscode");
  assert.strictEqual(rememberedFileOpenChoice({ ".pptx": "externalOther" }, "C:\\a\\deck.pptx"), "externalOther");
  assert.strictEqual(rememberedFileOpenChoice({ ".pptx": "invalid" }, "C:\\a\\deck.pptx"), undefined);
  assert.strictEqual(rememberedFileOpenChoice({ ".pptx": 1 }, "C:\\a\\deck.pptx"), undefined);
  assert.strictEqual(rememberedFileOpenChoice({ ".txt": "vscode" }, "C:\\a\\notes.txt"), undefined);
  assert.strictEqual(rememberedFileOpenChoice(null, "C:\\a\\deck.pptx"), undefined);
  assert.strictEqual(rememberedFileOpenChoice(["vscode"], "C:\\a\\deck.pptx"), undefined);

  const original = { ".pdf": "vscode", "custom-key": 7 };
  const next = rememberFileOpenChoice(original, "C:\\a\\deck.PPTX", "externalDefault");
  assert.deepStrictEqual(next, { ".pdf": "vscode", "custom-key": 7, ".pptx": "externalDefault" });
  assert.deepStrictEqual(original, { ".pdf": "vscode", "custom-key": 7 }, "不修改原设置对象");
  assert.deepStrictEqual(
    rememberFileOpenChoice(undefined, "C:\\a\\deck.pptx", "externalOther"),
    { ".pptx": "externalOther" },
  );
  assert.strictEqual(rememberFileOpenChoice({}, "C:\\a\\notes.txt", "vscode"), undefined);
  assert.strictEqual(rememberFileOpenChoice({}, "C:\\a\\deck.pptx", "invalid" as FileOpenChoice), undefined);
  assert.strictEqual(
    l10nZh["Remembered how to open {0}. To ask again, clear it in Settings: search for dshChat.fileOpenChoices and remove {0}."]?.includes("dshChat.fileOpenChoices"),
    true,
    "记住提示有中文译文",
  );
  assert.ok(l10nZh["Only this time"] && l10nZh["Always open this way (remember this choice)"], "仅本次 / 始终打开两项有中文译文");
  assert.ok(
    l10nZh["Stop asking for {0}. To change or clear this choice, search for dshChat.fileOpenChoices in Settings."]?.includes("dshChat.fileOpenChoices"),
    "总是打开项的说明写明清除设置的位置",
  );
}
console.log("fileOpenChoice: 记住的打开方式（扩展名规范化 / 坏值回退 / 保留其它键） ✓");

// ---------- 4. 启动命令：路径不内插 PowerShell；独立参数或子进程环境 ----------
{
  const path = "C:\\资料\\O’Reilly 与 O'Reilly 周报.pdf";
  const fixedDefault = `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -ErrorAction Stop`;
  const fixedOther = `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -Verb OpenAs -ErrorAction Stop`;
  const def = buildExternalOpenCommand("win32", path, "default");
  assert.ok(def, "Windows 默认程序命令应存在");
  assert.strictEqual(def.file, "powershell.exe");
  assert.deepStrictEqual(def.args, ["-NoProfile", "-NonInteractive", "-Command", fixedDefault]);
  assert.ok(
    !def.args.some((arg) => arg.includes(path) || arg.includes("O’Reilly") || arg.includes("O'Reilly")),
    "原始路径不得出现在 PowerShell 命令文本或参数中",
  );
  assert.deepStrictEqual(def.env, { [EXTERNAL_OPEN_PATH_ENV]: path }, "原始 Unicode 路径只走子进程环境");

  const other = buildExternalOpenCommand("win32", path, "other");
  assert.ok(other, "Windows OpenAs 命令应存在");
  assert.strictEqual(other.args[3], fixedOther);
  assert.deepStrictEqual(other.env, { [EXTERNAL_OPEN_PATH_ENV]: path });

  const otherPath = "C:\\tmp\\普通 周报.pdf";
  const sameText = buildExternalOpenCommand("win32", otherPath, "default");
  assert.deepStrictEqual(sameText?.args, def.args, "路径变化不影响固定命令文本");
  assert.deepStrictEqual(sameText?.env, { [EXTERNAL_OPEN_PATH_ENV]: otherPath });

  const unicodePosix = "/tmp/资料/O’Reilly 与 O'Reilly 周报.pdf";
  assert.deepStrictEqual(buildExternalOpenCommand("darwin", unicodePosix, "default"), {
    file: "open",
    args: [unicodePosix],
  });
  assert.deepStrictEqual(buildExternalOpenCommand("linux", unicodePosix, "default"), {
    file: "xdg-open",
    args: [unicodePosix],
  });
  assert.strictEqual(buildExternalOpenCommand("darwin", unicodePosix, "other"), undefined);
  assert.strictEqual(buildExternalOpenCommand("linux", unicodePosix, "other"), undefined);

  // 显式 env 在 Node 里不会自动 inherit：必须保留父环境（PATH 等），只叠加路径变量。
  const parent = { PATH: "/usr/bin:/bin", WORK_ROOT: "/work/demo", CUSTOM: "父环境" };
  const spawn = externalOpenSpawnOptions(def, parent);
  assert.strictEqual(spawn.shell, false, "外部启动固定不走 shell");
  assert.strictEqual(spawn.env.PATH, parent.PATH, "保留父环境 PATH");
  assert.strictEqual(spawn.env.WORK_ROOT, parent.WORK_ROOT, "保留父环境其他变量");
  assert.strictEqual(spawn.env.CUSTOM, parent.CUSTOM);
  assert.strictEqual(spawn.env[EXTERNAL_OPEN_PATH_ENV], path, "子进程拿到原始路径");
  assert.deepStrictEqual(parent, { PATH: "/usr/bin:/bin", WORK_ROOT: "/work/demo", CUSTOM: "父环境" });
  const overridden = externalOpenSpawnOptions(def, {
    ...parent,
    [EXTERNAL_OPEN_PATH_ENV]: "父进程里的旧值",
  });
  assert.strictEqual(overridden.env[EXTERNAL_OPEN_PATH_ENV], path, "路径变量以本次待开文件为准");
  assert.deepStrictEqual(
    externalOpenSpawnOptions(buildExternalOpenCommand("linux", unicodePosix, "default")!, parent).env,
    parent,
    "POSIX 子进程完整继承父环境",
  );
}
console.log("fileOpenChoice: 系统默认程序 / OpenAs 命令构造与子进程环境 ✓");

// ---------- 5. 选择器双语译文：明确区分 VS Code 只读 / 真实、系统项为本机原件 ----------
{
  const labels: [string, string][] = [
    ["Open the real file in VS Code", "在 VS Code 中打开真实文件"],
    ["Open a read-only copy in VS Code", "在 VS Code 中打开只读副本"],
    ["Open the local original file with the system default app", "用系统默认程序打开本机原件"],
    ["Open the local original file with another program…", "用其他程序打开本机原件…"],
    ["Choose how to open {0}", "选择打开 {0} 的方式"],
    ["Cancel", "取消"],
  ];
  const bundle = l10nZh as Record<string, string>;
  for (const [english, chinese] of labels) {
    assert.strictEqual(bundle[english], chinese, `选择器译文：${english}`);
    assert.notStrictEqual(english, chinese);
  }
}
console.log("fileOpenChoice: 选择器双语标签（只读副本 / 真实文件 / 本机原件 / 取消） ✓");

// ---------- 6. 真 ChatController 行为 ----------
interface Scenario {
  /** 正文链接文件名（默认命中清单的演示文稿）。 */
  name?: string;
  /** Host stat 返回的绝对路径；缺省为临时目录下的同名文件。 */
  absolutePath?: string;
  /** 覆盖 frame.path 末尾的行号（先让字面路径 stat 失败，再走 statOpenTarget 回退）。 */
  lineSuffix?: number;
  /** `openWith` 字段；undefined 表示不发该字段。 */
  openWith?: unknown;
  /** 给 QuickPick 的选择；`cancel` 选择末尾实存的取消项，undefined = 用户取消（Esc / 关闭）。 */
  choice?: FileOpenChoice | "cancel";
  /** 第二步「仅本次 / 始终打开」：true = 始终（写设置），false/缺省 = 仅本次，`cancel` = 取消整次打开。 */
  remember?: boolean | "cancel";
  real?: boolean;
  launchFails?: boolean;
  localMissing?: boolean;
  localSize?: number;
  localData?: Uint8Array;
  localReadFails?: boolean;
  missingSize?: boolean;
  statBytes?: number;
  hostData?: Uint8Array;
  readStat?: { absolutePath?: string; version?: string; bytes?: number };
  readOffset?: number;
  readEof?: boolean;
  /** 覆盖发往 handle 的 openFile 帧字段（undefined 表示去掉该键）。 */
  frame?: Record<string, unknown>;
  /** 假客户端的 getJson（带 changes 坐标的场景用）。 */
  getJson?: (url: string) => unknown;
  /** 预置 `dshChat.fileOpenChoices` 里记住的设置（undefined = 尚未记住任何类型）。 */
  settings?: unknown;
  /** 覆盖 DSH 客户端地址，证明外部准入不按连接类型判断。 */
  baseUrl?: string;
  /** 窗口是否为远端（Remote-SSH / WSL / 容器）。 */
  remoteName?: string;
  /** 在某个 await 返回前制造过期（换连接 / 换 hostFiles / 窗口切会话）。 */
  stale?: { when: StaleWhen; target: StaleTarget };
}

type StaleWhen = "hostStat" | "choice" | "localRead" | "hostRead";
type StaleTarget = "client" | "hostFiles" | "view";

const VIEW = "open-choice-view";
const SESSION = "open-choice-session";
const DATA = new Uint8Array([1, 2, 3, 4]);
const VERIFY_LIMIT = 8 * 1024 * 1024;

interface ControllerInternals {
  client: unknown;
  hostFiles: unknown;
  viewSessions: Map<string, string>;
  scopes: Map<string, { sessionId: string; workingDirectory: string }>;
}

async function scenario(options: Scenario = {}) {
  const name = options.name ?? "第48周-周报.pptx";
  const basePath = join(tmpdir(), "dsh-chat-open-choice", name);
  const dir = join(tmpdir(), "dsh-chat-open-choice");
  const framePath = options.lineSuffix === undefined ? basePath : `${basePath}:${options.lineSuffix}`;
  const absolutePath = options.absolutePath ?? basePath;
  const opened: { scheme?: string; fsPath?: string; query?: string }[] = [];
  const external: { path: string; mode: string }[] = [];
  const requests: string[] = [];
  const notifications: {
    kind?: string;
    text?: string;
    level?: string;
    sessionId?: string;
  }[] = [];
  let localStats = 0;
  let localReads = 0;
  let hostReads = 0;
  let hostStats = 0;
  const readOptions: unknown[] = [];
  const localSize = options.localSize ?? options.statBytes ?? DATA.length;
  const hostStat: { absolutePath: string; version: string; bytes?: number } = {
    absolutePath,
    version: "v1",
  };
  if (!options.missingSize) hostStat.bytes = options.statBytes ?? DATA.length;

  let internals!: ControllerInternals;
  const expire = (): void => {
    switch (options.stale?.target) {
      case "client":
        internals.client = { baseUrl: "http://127.0.0.1:6543", getJson: async () => undefined };
        break;
      case "hostFiles":
        internals.hostFiles = {
          connectionId: "open-choice-stale-connection",
          async stat() {
            throw new Error("fixture: stale host access stat called");
          },
          async readBytes() {
            throw new Error("fixture: stale host access readBytes called");
          },
        };
        break;
      case "view":
        internals.viewSessions.set(VIEW, "open-choice-other-session");
        internals.scopes.set("open-choice-other-session", {
          sessionId: "open-choice-other-session",
          workingDirectory: dir,
        });
        break;
    }
  };
  const maybeExpire = (when: StaleWhen): void => {
    if (options.stale?.when === when) expire();
  };

  const access = {
    connectionId: "open-choice-connection",
    async stat(sessionId: string, requested: string) {
      assert.strictEqual(sessionId, SESSION);
      assert.ok(
        requested === framePath || requested === basePath,
        `fixture: unexpected stat path ${requested}`,
      );
      hostStats++;
      if (options.lineSuffix !== undefined && hostStats === 1) {
        throw new HostFileError("absent", `fixture: literal path ${requested} absent`);
      }
      maybeExpire("hostStat");
      return hostStat;
    },
    async readBytes(sessionId: string, requested: string, readOptionsArg?: unknown) {
      assert.strictEqual(sessionId, SESSION);
      assert.strictEqual(requested, absolutePath, "Host readBytes 必须针对 stat 确认的同一条绝对路径");
      hostReads++;
      readOptions.push(readOptionsArg);
      maybeExpire("hostRead");
      return {
        stat: { ...hostStat, ...(options.readStat ?? {}) },
        data: options.hostData ?? DATA,
        offset: options.readOffset ?? 0,
        eof: options.readEof ?? true,
      };
    },
  };
  const controller = Object.assign(Object.create(ChatController.prototype), {
    client: {
      baseUrl: options.baseUrl ?? "http://127.0.0.1:3456",
      async getJson(url: string) {
        requests.push(url);
        return options.getJson ? await options.getJson(url) : undefined;
      },
    },
    hostFiles: access,
    viewSessions: new Map([[VIEW, SESSION]]),
    scopes: new Map([[SESSION, { sessionId: SESSION, workingDirectory: dir }]]),
    sessionCwds: new Map(),
    changesSummaries: new Map(),
    log: () => undefined,
    notify: (input: { kind?: string; text?: string; level?: string; sessionId?: string }) => {
      notifications.push(input);
    },
    launchFileExternally: async (target: string, mode: ExternalOpenMode) => {
      external.push({ path: target, mode });
      if (options.launchFails) throw new Error("fixture: launcher rejected");
    },
  }) as unknown as ChatController;
  internals = controller as unknown as ControllerInternals;

  resetQuickPick();
  resetTestConfig();
  informationMessages.length = 0;
  if (options.settings !== undefined) setTestConfigValue("fileOpenChoices", options.settings);
  setQuickPickResponder((call) => {
    if (call.items.some((item) => "remember" in (item as object))) {
      // 第二步：仅本次 / 始终打开 / 取消。默认「仅本次」，与不写设置的旧场景一致。
      if (options.remember === "cancel") return call.items.at(-1);
      const wanted = options.remember === true;
      return call.items.find((item) => (item as { remember?: boolean }).remember === wanted);
    }
    let picked: unknown;
    if (options.choice === undefined) {
      picked = undefined;
    } else if (options.choice === "cancel") {
      picked = call.items.at(-1);
      assert.ok(picked, "fixture: 取消场景必须实际选中末尾存在的取消项");
      const cancelItem = picked as { label?: string; choice?: FileOpenChoice };
      assert.strictEqual(cancelItem.label, "Cancel", "fixture: 末尾项应为取消标签");
      assert.strictEqual(cancelItem.choice, undefined, "fixture: 取消项不得携带 FileOpenChoice");
    } else {
      picked = call.items.find((item) => (item as { choice?: FileOpenChoice }).choice === options.choice);
    }
    maybeExpire("choice");
    return picked;
  });

  const oldFs = vscode.workspace.fs;
  const oldCommand = vscode.commands.executeCommand;
  const oldShowTextDocument = vscode.window.showTextDocument;
  const oldRemoteName = vscode.env.remoteName;
  Object.assign(vscode.workspace, {
    fs: {
      async stat() {
        localStats++;
        if (options.localMissing) throw new Error("fixture: local missing");
        return { type: vscode.FileType.File, size: localSize };
      },
      async readFile() {
        localReads++;
        maybeExpire("localRead");
        if (options.localReadFails) throw new Error("fixture: local read failed");
        return options.localData ?? DATA;
      },
    },
  });
  vscode.commands.executeCommand = async (_command: string, uri: unknown) => {
    opened.push(uri as { scheme?: string; fsPath?: string; query?: string });
    return undefined as never;
  };
  Object.assign(vscode.window, {
    showTextDocument: async (document: { uri?: unknown }) => {
      opened.push(document?.uri as { scheme?: string; fsPath?: string; query?: string });
      return undefined as never;
    },
  });
  Object.assign(vscode.env, { remoteName: options.remoteName });
  try {
    const frame = {
      type: "openFile",
      path: framePath,
      link: true,
      ...(options.openWith === undefined ? {} : { openWith: options.openWith }),
      ...(options.real === true ? { real: true } : {}),
      ...options.frame,
    };
    await controller.handle(frame as unknown as WebviewToHost, VIEW);
  } finally {
    Object.assign(vscode.workspace, { fs: oldFs });
    vscode.commands.executeCommand = oldCommand;
    Object.assign(vscode.window, { showTextDocument: oldShowTextDocument });
    Object.assign(vscode.env, { remoteName: oldRemoteName });
  }
  return {
    path: basePath,
    absolutePath,
    opened,
    external,
    notifications: notifications.map(({ kind, text, level, sessionId }) => ({
      kind,
      text,
      level,
      sessionId,
    })),
    requests,
    localStats,
    localReads,
    hostReads,
    hostStats,
    readOptions,
    settingsUpdates: configUpdates.map((update) => ({ ...update })),
    informationMessages: [...informationMessages],
  };
}

function labelsOf(callIndex = 0): { choice?: string; label?: string }[] {
  return quickPickCalls[callIndex]!.items as { choice?: string; label?: string }[];
}

function expectedPickerLabels(real: boolean): string[] {
  return [
    real ? "Open the real file in VS Code" : "Open a read-only copy in VS Code",
    "Open the local original file with the system default app",
    ...(process.platform === "win32" ? ["Open the local original file with another program…"] : []),
    "Cancel",
  ];
}

// 6a. 普通只读单击（无 Ctrl）：openWith:'choose' 弹一次选择器；第一项按 real 区分只读 / 真实。
{
  const choices = fileOpenChoices(process.platform);
  const readonlyResult = await scenario({ name: "report.pdf", openWith: "choose", choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 2, "清单内 choose：打开方式 + 是否记住两步");
  assert.deepStrictEqual(labelsOf().map((item) => item.choice ?? "cancel"), [...choices, "cancel"]);
  assert.deepStrictEqual(labelsOf().map((item) => item.label), expectedPickerLabels(false));
  assert.strictEqual(
    (quickPickCalls[0]!.options as { placeHolder?: string }).placeHolder,
    "Choose how to open report.pdf",
  );
  assert.strictEqual(
    (quickPickCalls[0]!.options as { ignoreFocusOut?: boolean }).ignoreFocusOut,
    true,
    "只读档选择器须在 Alt 松开失焦后保持打开",
  );
  assert.strictEqual(readonlyResult.opened.length, 1);
  assert.strictEqual(readonlyResult.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(readonlyResult.external, []);
  assert.strictEqual(readonlyResult.localStats + readonlyResult.localReads + readonlyResult.hostReads, 0);
  assert.deepStrictEqual(readonlyResult.notifications, []);

  const realResult = await scenario({ name: "report.pdf", openWith: "choose", real: true, choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 2, "real 也弹两步选择器");
  assert.deepStrictEqual(labelsOf().map((item) => item.label), expectedPickerLabels(true));
  assert.strictEqual(labelsOf()[0]!.label, "Open the real file in VS Code", "real 档标明真实文件");
  assert.strictEqual(
    (quickPickCalls[0]!.options as { ignoreFocusOut?: boolean }).ignoreFocusOut,
    true,
    "真实档选择器须在 Alt 松开失焦后保持打开",
  );
  assert.strictEqual(realResult.opened.length, 1);
  assert.strictEqual(realResult.opened[0]!.scheme, "file");
  assert.strictEqual(realResult.localStats, 1);
  assert.strictEqual(realResult.localReads, 1);
  assert.strictEqual(realResult.hostReads, 1);
  assert.strictEqual((realResult.readOptions[0] as { maxBytes?: number }).maxBytes, VERIFY_LIMIT);
  assert.deepStrictEqual(realResult.external, []);
  assert.deepStrictEqual(realResult.notifications, []);
}

// 6b. 所有清单内类型（含 HTML 家族与 PDF / EPUB）都走同一套选择器，没有 HTML 特化。
{
  for (const name of ["page.html", "legacy.htm", "page.xhtml", "page.shtml", "report.pdf", "book.epub", "第48周-周报.pptx"]) {
    const result = await scenario({ name, openWith: "choose", choice: "vscode" });
    assert.strictEqual(quickPickCalls.length, 2, `${name} 应弹两步选择器`);
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(result.external, []);
  }
}

// 6c. 取消：选择末尾取消项或按 Esc / 关闭选择器都什么都不做，不回退只读。
{
  for (const real of [false, true]) {
    const result = await scenario({ openWith: "choose", real, choice: "cancel" });
    assert.strictEqual(quickPickCalls.length, 1);
    assert.deepStrictEqual(labelsOf().map((item) => item.label), expectedPickerLabels(real));
    assert.deepStrictEqual(result.opened, [], `取消项（real=${real}）不打开任何目标`);
    assert.deepStrictEqual(result.external, [], `取消项（real=${real}）不启动外部程序`);
    assert.strictEqual(
      result.localStats + result.localReads + result.hostReads,
      0,
      `取消项（real=${real}）不读本机或 Host`,
    );
    assert.deepStrictEqual(result.notifications, [], `取消项（real=${real}）不发通知`);
  }
  const result = await scenario({ openWith: "choose" });
  assert.strictEqual(quickPickCalls.length, 1);
  assert.deepStrictEqual(result.opened, [], "Esc / 关闭不打开任何目标");
  assert.deepStrictEqual(result.external, [], "Esc / 关闭不启动外部程序");
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0, "Esc / 关闭不读本机或 Host");
  assert.deepStrictEqual(result.notifications, [], "Esc / 关闭不发通知");
}

// 6d. 选择器里的 VS Code 真实项：本机校验失败仍回退只读副本并提示 realFileUnavailable。
for (const bad of [
  { localMissing: true },
  { localData: new Uint8Array([1, 2, 3, 5]) },
  { missingSize: true },
] as Scenario[]) {
  const result = await scenario({ openWith: "choose", real: true, choice: "vscode", ...bad });
  assert.strictEqual(quickPickCalls.length, 2);
  assert.strictEqual(result.opened.length, 1, "VS Code 真实项失败回退只读");
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(result.external, []);
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["realFileUnavailable"]);
}

// 6e. 系统两项无论 real 都只开通过校验的本机原件；启动参数用原始路径。
{
  const modes: [FileOpenChoice, ExternalOpenMode][] = [["externalDefault", "default"]];
  if (process.platform === "win32") modes.push(["externalOther", "other"]);
  for (const real of [false, true]) {
    for (const [choice, mode] of modes) {
      const result = await scenario({ openWith: "choose", real, choice });
      assert.strictEqual(quickPickCalls.length, 2);
      assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode }]);
      assert.deepStrictEqual(result.opened, [], "系统程序档绝不再开 VS Code");
      assert.strictEqual(result.localStats, 1);
      assert.strictEqual(result.localReads, 1);
      assert.strictEqual(result.hostReads, 1);
      assert.deepStrictEqual(result.notifications, []);
    }
  }
  if (process.platform !== "win32") {
    const result = await scenario({ openWith: "choose", choice: "externalOther" });
    assert.strictEqual(quickPickCalls.length, 1);
    assert.strictEqual(quickPickCalls[0]!.items.length, 3, "非 Windows 不提供其他程序选项，列表为 VS Code / 系统默认程序 / 取消");
    assert.deepStrictEqual(result.external, [], "选项不存在时等同取消，不启动外部程序");
    assert.deepStrictEqual(result.opened, [], "取消也不回退只读");
    assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
    assert.deepStrictEqual(result.notifications, []);
  }
}

// 6f. openWith:'default' 跳过选择器直接走系统默认程序；无论 real 都只开本机原件。
for (const real of [false, true]) {
  const result = await scenario({
    name: "report.pdf",
    openWith: "default",
    real,
    baseUrl: "https://remote.example",
  });
  assert.strictEqual(quickPickCalls.length, 0, "default 不弹选择器");
  assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(result.opened, []);
  assert.strictEqual(result.localStats, 1);
  assert.strictEqual(result.localReads, 1);
  assert.strictEqual(result.hostReads, 1);
  assert.deepStrictEqual(result.notifications, [], "外部准入不按 DSH 连接地址判定");
}

// 6g. 清单外 / 无有效意图：沿用原流程（普通请求与 choose）；default 明确要求外部则安全停止提示。
{
  const chooseOutside = await scenario({ name: "notes.txt", openWith: "choose", choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 0, "清单外 choose 不弹选择器");
  assert.strictEqual(chooseOutside.opened.length, 1);
  assert.strictEqual(chooseOutside.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(chooseOutside.localStats + chooseOutside.localReads + chooseOutside.hostReads, 0);
  assert.deepStrictEqual(chooseOutside.notifications, []);

  const defaultOutside = await scenario({ name: "notes.txt", openWith: "default" });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.deepStrictEqual(defaultOutside.opened, [], "明确 default 但不在清单：不能转开 VS Code");
  assert.deepStrictEqual(defaultOutside.external, []);
  assert.strictEqual(defaultOutside.localStats + defaultOutside.localReads + defaultOutside.hostReads, 0);
  assert.deepStrictEqual(defaultOutside.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

  for (const [name, real, scheme] of [
    ["notes.txt", false, "dsh-chat-world"],
    ["notes.txt", true, "file"],
    ["report.pdf", false, "dsh-chat-world"],
    ["report.pdf", true, "file"],
  ] as const) {
    const result = await scenario({ name, real });
    assert.strictEqual(quickPickCalls.length, 0, "无 openWith 不弹选择器");
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, scheme);
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.notifications, []);
  }
}

// 6h. 旧 plainClick 字段、非法枚举与异常上下文都不能触发外部动作。
{
  const oldFrame = await scenario({ name: "report.pdf", frame: { plainClick: true } });
  assert.strictEqual(quickPickCalls.length, 0, "旧 plainClick 不再识别");
  assert.strictEqual(oldFrame.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(oldFrame.external, []);
  assert.strictEqual(oldFrame.localStats + oldFrame.localReads + oldFrame.hostReads, 0);

  for (const openWith of ["externalDefault", "other", "", 1, true, null, {}] as unknown[]) {
    const result = await scenario({ name: "report.pdf", frame: { openWith } });
    assert.strictEqual(quickPickCalls.length, 0, `非法枚举不弹：${JSON.stringify(openWith)}`);
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(result.external, []);
    assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
    assert.deepStrictEqual(result.notifications, []);
  }

  for (const frame of [
    { link: false },
    { link: undefined },
  ] as const) {
    for (const openWith of ["choose", "default"] as const) {
      const result = await scenario({ name: "report.pdf", frame: { ...frame, openWith } });
      assert.strictEqual(quickPickCalls.length, 0, `${JSON.stringify(frame)} 不发选择器`);
      assert.strictEqual(result.opened.length, 1);
      assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
      assert.deepStrictEqual(result.external, []);
      assert.deepStrictEqual(result.notifications, []);
    }
  }

  const diff = await scenario({ name: "report.pdf", openWith: "choose", frame: { diff: true } });
  assert.strictEqual(quickPickCalls.length, 0, "diff 不发选择器");
  assert.strictEqual(diff.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(diff.external, []);

  const summary = {
    turn: 2,
    cwd: join(tmpdir(), "dsh-chat-open-choice"),
    files: [{ path: "report.pdf", display: "report.pdf", added: 1, deleted: 1 }],
    total: 1,
    added: 1,
    deleted: 1,
  };
  const changes = await scenario({
    name: "report.pdf",
    frame: { openWith: "default", changes: { seq: 7, index: 0 } },
    getJson: async () => summary,
  });
  assert.ok(changes.requests.some((url) => url.startsWith("/api/changes.summary")), "带 changes 仍先取 Host 清单");
  assert.strictEqual(quickPickCalls.length, 0);
  assert.strictEqual(changes.opened.length, 1);
  assert.strictEqual(changes.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(changes.external, []);
  assert.deepStrictEqual(changes.notifications, []);
  assert.strictEqual(changes.localStats + changes.localReads + changes.hostReads, 0);
}

// 6i. Host 最终 stat 路径的字面末扩展名再复核：伪装 / ADS / 映射到清单外都不执行外部动作。
{
  const outside = join(tmpdir(), "dsh-chat-open-choice", "notes.txt");
  const disguised = [
    outside,
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf#page=2"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf?download=1"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf?.exe"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf "),
    "C:\\tmp\\notes.txt:report.pdf",
  ];
  for (const absolutePath of disguised) {
    const stop = await scenario({ name: "report.pdf", openWith: "default", absolutePath });
    assert.strictEqual(quickPickCalls.length, 0);
    assert.deepStrictEqual(stop.opened, [], `default 最终不在清单：不能开 VS Code（${absolutePath}）`);
    assert.deepStrictEqual(stop.external, [], `default 最终不在清单：不启动外部（${absolutePath}）`);
    assert.strictEqual(stop.localStats + stop.localReads + stop.hostReads, 0, `不得访问本机（${absolutePath}）`);
    assert.deepStrictEqual(stop.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

    const normal = await scenario({ name: "report.pdf", openWith: "choose", choice: "vscode", absolutePath });
    assert.strictEqual(quickPickCalls.length, 0, `choose 最终不在清单：不弹选择器（${absolutePath}）`);
    assert.strictEqual(normal.opened.length, 1);
    assert.strictEqual(normal.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(normal.external, []);
    assert.strictEqual(normal.localStats + normal.localReads + normal.hostReads, 0);
    assert.deepStrictEqual(normal.notifications, []);
  }
}

// 6j. 外部不允许 UNC：在访问本机文件系统前拦截；VS Code 只读分支不受影响。
{
  for (const absolutePath of ["\\\\server\\share\\report.pdf", "//server/share/report.pdf"]) {
    const stop = await scenario({ name: "report.pdf", openWith: "default", absolutePath });
    assert.strictEqual(quickPickCalls.length, 0);
    assert.deepStrictEqual(stop.external, [], `UNC 不调用外部启动器：${absolutePath}`);
    assert.deepStrictEqual(stop.opened, [], "外部失败不回退 VS Code");
    assert.strictEqual(stop.localStats + stop.localReads + stop.hostReads, 0, "访问本机前拦截 UNC");
    assert.deepStrictEqual(stop.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

    const chooseExternal = await scenario({
      name: "report.pdf",
      openWith: "choose",
      choice: "externalDefault",
      absolutePath,
    });
    assert.strictEqual(quickPickCalls.length, 2, "清单内 choose 仍弹两步选择器");
    assert.deepStrictEqual(chooseExternal.external, []);
    assert.deepStrictEqual(chooseExternal.opened, []);
    assert.strictEqual(chooseExternal.localStats + chooseExternal.localReads + chooseExternal.hostReads, 0);
    assert.deepStrictEqual(chooseExternal.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

    const chooseVscode = await scenario({
      name: "report.pdf",
      openWith: "choose",
      choice: "vscode",
      absolutePath,
    });
    assert.strictEqual(chooseVscode.opened.length, 1);
    assert.strictEqual(chooseVscode.opened[0]!.scheme, "dsh-chat-world", "VS Code 只读仍可用");
    assert.strictEqual(chooseVscode.localStats + chooseVscode.localReads + chooseVscode.hostReads, 0);
    assert.deepStrictEqual(chooseVscode.notifications, []);
  }
}

// 6k. 行号回退：最终 stat 目标不在清单时 default 安全停止；在清单内才按最终目标外部打开。
{
  for (const name of ["notes.txt", "report.pdf"]) {
    for (const openWith of ["default", "choose"] as const) {
      const result = await scenario({
        name,
        lineSuffix: 12,
        openWith,
        ...(openWith === "choose" ? { choice: "vscode" as const } : {}),
      });
      assert.strictEqual(result.hostStats, 2, "字面路径 not-found 后按 文件:行号 回退 stat");
      if (name === "notes.txt") {
        if (openWith === "default") {
          assert.deepStrictEqual(result.opened, [], "回退到清单外：default 不能转开 VS Code");
          assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
        } else {
          assert.strictEqual(quickPickCalls.length, 0);
          assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
          assert.deepStrictEqual(result.notifications, []);
        }
        assert.deepStrictEqual(result.external, []);
        assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
      } else if (openWith === "default") {
        assert.strictEqual(quickPickCalls.length, 0);
        assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
        assert.deepStrictEqual(result.opened, []);
        assert.strictEqual(result.localStats, 1);
        assert.strictEqual(result.localReads, 1);
        assert.strictEqual(result.hostReads, 1);
        assert.deepStrictEqual(result.notifications, []);
      } else {
        assert.strictEqual(quickPickCalls.length, 2);
        assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
        assert.deepStrictEqual(result.external, []);
        assert.deepStrictEqual(result.notifications, []);
      }
    }
  }
}

// 6l. 外部校验与 VS Code 真实校验共用同一套 8MiB 本机逐字节门；外部失败只提示并结束。
for (const bad of [
  { localMissing: true },
  { localSize: DATA.length + 1 },
  { localData: new Uint8Array([1, 2, 3, 5]) },
  { hostData: new Uint8Array([1, 2, 3, 5]) },
  { missingSize: true },
  { statBytes: VERIFY_LIMIT + 1, localSize: VERIFY_LIMIT + 1 },
  { localReadFails: true },
] as Scenario[]) {
  for (const request of [
    { openWith: "default" },
    { openWith: "choose", choice: "externalDefault" },
  ] as Scenario[]) {
    const result = await scenario({ name: "report.pdf", ...request, ...bad });
    assert.deepStrictEqual(result.external, [], "校验失败绝不放行外部程序");
    assert.deepStrictEqual(result.opened, [], "外部失败绝不回退 VS Code 只读副本");
    assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
    if (bad.statBytes !== undefined || bad.missingSize) {
      assert.strictEqual(result.localReads, 0, "超限 / 缺大小时不读任何字节");
      assert.strictEqual(result.hostReads, 0);
    }
  }
}

// 6m. Host 返回的字节必须属于同一路径、同一版本、同一大小且完整。
for (const mismatch of [
  { readStat: { absolutePath: join(tmpdir(), "dsh-chat-open-choice", "other.pdf") } },
  { readStat: { version: "v2" } },
  { readStat: { bytes: DATA.length + 1 } },
  { hostData: new Uint8Array([1, 2, 3]) },
  { readEof: false },
  { readOffset: 1 },
] as Scenario[]) {
  const result = await scenario({ name: "report.pdf", openWith: "default", ...mismatch });
  assert.deepStrictEqual(result.external, [], "身份或完整性不一致不得启动外部程序");
  assert.deepStrictEqual(result.opened, []);
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
  assert.strictEqual(result.localStats, 1);
  assert.strictEqual(result.hostReads, 1);
  assert.strictEqual(result.localReads, 0, "Host 身份 / 完整性不一致时不再读本机字节");
}

// 6n. 外部启动失败：明确提示 openExternalFailed，不静默、不改开 VS Code。
{
  const result = await scenario({ openWith: "default", launchFails: true });
  assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(result.opened, []);
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["openExternalFailed"]);
}

// 6o. 远端窗口（Remote-SSH 等）：外部专属准入在访问本机前拦截；VS Code 两档不受影响。
{
  const remoteDefault = await scenario({ name: "report.pdf", openWith: "default", remoteName: "ssh-remote" });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.deepStrictEqual(remoteDefault.external, [], "远端窗口不能调本机桌面程序");
  assert.deepStrictEqual(remoteDefault.opened, []);
  assert.strictEqual(remoteDefault.localStats + remoteDefault.localReads + remoteDefault.hostReads, 0);
  assert.deepStrictEqual(remoteDefault.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

  const remoteChooseExternal = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "externalDefault",
    remoteName: "ssh-remote",
  });
  assert.strictEqual(quickPickCalls.length, 2);
  assert.deepStrictEqual(remoteChooseExternal.external, []);
  assert.deepStrictEqual(remoteChooseExternal.opened, []);
  assert.strictEqual(
    remoteChooseExternal.localStats + remoteChooseExternal.localReads + remoteChooseExternal.hostReads,
    0,
  );
  assert.deepStrictEqual(remoteChooseExternal.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

  const remoteChooseVscode = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscode",
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteChooseVscode.opened.length, 1);
  assert.strictEqual(remoteChooseVscode.opened[0]!.scheme, "dsh-chat-world", "远端窗口 VS Code 只读仍可用");
  assert.deepStrictEqual(remoteChooseVscode.notifications, []);

  const remoteReal = await scenario({ name: "report.pdf", real: true, remoteName: "ssh-remote" });
  assert.strictEqual(remoteReal.opened.length, 1);
  assert.strictEqual(remoteReal.opened[0]!.scheme, "file", "远端窗口 VS Code 真实档规则不变");
  assert.strictEqual(remoteReal.localStats, 1);
  assert.strictEqual(remoteReal.localReads, 1);
  assert.strictEqual(remoteReal.hostReads, 1);
  assert.deepStrictEqual(remoteReal.notifications, []);
}

// 6p. 等待选择 / stat / 校验 / Host 字节时换连接、换 hostFiles 或切走窗口：不读不改开不提示。
{
  const staleTargets: StaleTarget[] = ["client", "hostFiles", "view"];
  for (const target of staleTargets) {
    for (const choice of ["vscode", "externalDefault"] as const) {
      const result = await scenario({ openWith: "choose", choice, stale: { when: "choice", target } });
      assert.strictEqual(quickPickCalls.length, 1, `${target}/${choice}: 已弹选择器`);
      assert.deepStrictEqual(result.external, [], `${target}/${choice}: 过期不启动外部程序`);
      assert.deepStrictEqual(result.opened, [], `${target}/${choice}: 过期不打开旧资源`);
      assert.strictEqual(
        result.localStats + result.localReads + result.hostReads,
        0,
        `${target}/${choice}: 选择器返回后过期不读本机或 Host 字节`,
      );
      assert.deepStrictEqual(result.notifications, [], `${target}/${choice}: 过期不提示旧会话`);
    }

    const statStale = await scenario({ openWith: "default", stale: { when: "hostStat", target } });
    assert.strictEqual(quickPickCalls.length, 0, `${target}: stat 过期不弹选择器`);
    assert.deepStrictEqual(statStale.external, []);
    assert.deepStrictEqual(statStale.opened, [], `${target}: stat 过期不打开旧资源`);
    assert.strictEqual(statStale.hostStats, 1);
    assert.strictEqual(statStale.localStats + statStale.localReads + statStale.hostReads, 0);
    assert.deepStrictEqual(statStale.notifications, [], `${target}: stat 过期不提示`);

    for (const when of ["localRead", "hostRead"] as const) {
      const externalStale = await scenario({
        openWith: "default",
        stale: { when, target },
      });
      assert.strictEqual(externalStale.localStats, 1);
      assert.strictEqual(externalStale.hostReads, 1);
      assert.strictEqual(
        externalStale.localReads,
        when === "localRead" ? 1 : 0,
        `${target}/${when}: Host 先读；hostRead 时过期后不再读本机`,
      );
      assert.deepStrictEqual(externalStale.external, [], `${target}/${when}: 过期不启动外部程序`);
      assert.deepStrictEqual(externalStale.opened, [], `${target}/${when}: 过期不打开旧只读资源`);
      assert.deepStrictEqual(externalStale.notifications, [], `${target}/${when}: 过期不提示旧会话`);
    }

    for (const when of ["localRead", "hostRead"] as const) {
      const realStale = await scenario({
        real: true,
        stale: { when, target },
      });
      assert.strictEqual(realStale.localStats, 1);
      assert.strictEqual(realStale.hostReads, 1);
      assert.strictEqual(
        realStale.localReads,
        when === "localRead" ? 1 : 0,
        `${target}/${when}: VS Code 真实档 Host 先读；过期后不再读本机`,
      );
      assert.deepStrictEqual(realStale.opened, [], `${target}/${when}: VS Code 真实档过期不打开旧资源`);
      assert.deepStrictEqual(realStale.notifications, [], `${target}/${when}: VS Code 真实档过期不提示`);
    }

    // 选择器选了 VS Code 真实项：选择期间 / Host 等待 / 本机读取期间过期都不能打开旧目标。
    for (const stale of [
      { when: "choice" as const, target },
      { when: "hostRead" as const, target },
      { when: "localRead" as const, target },
    ]) {
      const realChoiceStale = await scenario({
        openWith: "choose",
        real: true,
        choice: "vscode",
        stale,
      });
      assert.strictEqual(
        quickPickCalls.length,
        stale.when === "choice" ? 1 : 2,
        `${target}/${stale.when}: VS Code 真实项已弹选择器（choice 过期不再进入是否记住步骤）`,
      );
      assert.deepStrictEqual(realChoiceStale.opened, [], `${target}/${stale.when}: 过期不打开旧真实目标`);
      assert.deepStrictEqual(realChoiceStale.external, []);
      assert.deepStrictEqual(realChoiceStale.notifications, [], `${target}/${stale.when}: 过期不提示旧会话`);
    }

    const failedStale = await scenario({
      openWith: "default",
      hostData: new Uint8Array([1, 2, 3, 5]),
      stale: { when: "hostRead", target },
    });
    assert.deepStrictEqual(failedStale.external, []);
    assert.deepStrictEqual(failedStale.opened, [], `${target}: 校验失败且过期不回退旧资源`);
    assert.deepStrictEqual(failedStale.notifications, [], `${target}: 校验失败且过期不提示旧会话`);
  }
}

// ---------- 7. 仅本次 / 始终打开：第二步才决定是否写入设置，下次按扩展名直接复用 ----------
{
  const first = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: true,
  });
  assert.strictEqual(quickPickCalls.length, 2, "首次没有记忆：打开方式 + 是否记住两步");
  assert.deepStrictEqual(
    labelsOf(1).map((item) => item.label),
    ["Only this time", "Always open this way (remember this choice)", "Cancel"],
    "第二步给出仅本次 / 始终打开（记住）/ 取消",
  );
  const rememberItems = quickPickCalls[1]!.items as {
    label?: string;
    detail?: string;
    remember?: boolean;
  }[];
  assert.strictEqual(rememberItems[0]!.remember, false);
  assert.ok(rememberItems[0]!.detail?.includes("next time"), "仅本次项说明下次仍会询问");
  assert.strictEqual(rememberItems[1]!.remember, true);
  assert.ok(
    rememberItems[1]!.detail?.includes("dshChat.fileOpenChoices") && rememberItems[1]!.detail.includes("Settings"),
    "始终打开项说明清除设置的设置项与位置",
  );
  assert.strictEqual(rememberItems[2]!.remember, undefined, "取消项不携带 remember");
  assert.strictEqual(
    (quickPickCalls[1]!.options as { placeHolder?: string; ignoreFocusOut?: boolean }).placeHolder,
    "Remember this choice for .pptx?",
  );
  assert.strictEqual((quickPickCalls[1]!.options as { ignoreFocusOut?: boolean }).ignoreFocusOut, true);
  assert.deepStrictEqual(first.external, [{ path: first.absolutePath, mode: "default" }]);
  assert.strictEqual(first.settingsUpdates.length, 1, "选始终打开后写入一次用户设置");
  assert.strictEqual(first.settingsUpdates[0]!.key, "fileOpenChoices");
  assert.strictEqual(first.settingsUpdates[0]!.target, 1, "写入 Global 用户设置，不写工作区");
  assert.deepStrictEqual(first.settingsUpdates[0]!.value, { ".pptx": "externalDefault" });
  assert.ok(
    first.informationMessages.some(
      (message) =>
        message.includes(".pptx") &&
        message.includes("dshChat.fileOpenChoices") &&
        message.includes("remove"),
    ),
    "写入后提示设置项并说明删除哪一项可恢复询问",
  );

  const remembered = first.settingsUpdates[0]!.value;
  const second = await scenario({ openWith: "choose", settings: remembered });
  assert.strictEqual(quickPickCalls.length, 0, "已记住：不再弹选择器");
  assert.deepStrictEqual(second.external, [{ path: second.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(second.opened, []);
  assert.deepStrictEqual(second.settingsUpdates, [], "复用记忆不重复写设置");
  assert.deepStrictEqual(second.informationMessages, [], "复用记忆不再提示");
}

// 仅本次不写设置；第二步取消/关闭整次打开不执行动作。Ctrl/Cmd 显式 default 仍忽略记忆。
{
  const temporary = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: false,
  });
  assert.strictEqual(quickPickCalls.length, 2, "仅本次也要经过第二步选择");
  assert.deepStrictEqual(temporary.external, [{ path: temporary.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(temporary.settingsUpdates, [], "仅本次不写设置");
  assert.deepStrictEqual(temporary.informationMessages, [], "仅本次不提示已记住");
  const again = await scenario({ openWith: "choose", choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 2, "上次仅本次：下次仍弹两步选择");
  assert.deepStrictEqual(again.settingsUpdates, [], "默认仅本次不写设置");

  const secondCancel = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: "cancel",
  });
  assert.strictEqual(quickPickCalls.length, 2);
  assert.deepStrictEqual(secondCancel.opened, [], "第二步取消不打开任何目标");
  assert.deepStrictEqual(secondCancel.external, [], "第二步取消不启动外部程序");
  assert.deepStrictEqual(secondCancel.settingsUpdates, [], "第二步取消不写设置");
  assert.deepStrictEqual(secondCancel.notifications, [], "第二步取消不提示");

  const ctrlDefault = await scenario({
    openWith: "default",
    settings: { ".pptx": "vscode" },
  });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.deepStrictEqual(ctrlDefault.external, [{ path: ctrlDefault.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(ctrlDefault.opened, []);
}

// 记住的是通用动作：VS Code 档仍随当次点击/配置决定只读或真实文件；坏值回退选择器并修正。
{
  const readonlyRemembered = await scenario({
    openWith: "choose",
    settings: { ".pptx": "vscode" },
  });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.strictEqual(readonlyRemembered.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(readonlyRemembered.external, []);
  assert.strictEqual(readonlyRemembered.localStats, 0);

  const realRemembered = await scenario({
    openWith: "choose",
    real: true,
    settings: { ".pptx": "vscode" },
  });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.strictEqual(realRemembered.opened[0]!.scheme, "file");
  assert.strictEqual(realRemembered.localStats, 1);

  const healed = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: true,
    settings: { ".pptx": "bogus", ".pdf": "vscode", "other-key": true },
  });
  assert.strictEqual(quickPickCalls.length, 2, "坏记忆值当作没有记住，重新走两步");
  assert.deepStrictEqual(healed.settingsUpdates[0]!.value, {
    ".pptx": "externalDefault",
    ".pdf": "vscode",
    "other-key": true,
  });

  const cancelled = await scenario({ openWith: "choose", choice: "cancel" });
  assert.strictEqual(quickPickCalls.length, 1, "第一步取消不再进入是否记住步骤");
  assert.deepStrictEqual(cancelled.settingsUpdates, [], "取消不写设置");
  assert.deepStrictEqual(cancelled.external, []);
  assert.deepStrictEqual(cancelled.opened, []);
}

console.log(
  "fileOpenChoice: 真 ChatController 选择器 / 只读与真实 / 外部成功与失败 / 伪装与 UNC / 远端 / 行号回退 / 过期 / 仅本次与始终打开及复用 ✓",
);
