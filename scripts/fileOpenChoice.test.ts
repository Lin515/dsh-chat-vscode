/**
 * 文件链接的打开方式选择（纯判据 + 真 ChatController 离线行为）。
 *
 * 只测本地、离线部分：不启动 DSH、不真的调用 PowerShell/WPS。
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as vscode from "vscode";
import {
  buildExternalOpenCommand,
  fileOpenChoices,
  offersOpenChoice,
} from "../src/dsh/externalOpen";
import { ChatController } from "../src/dsh/controller";
import {
  quickPickCalls,
  resetQuickPick,
  setQuickPickResponder,
} from "./vscodeTestStub";

// ---------- 1. 只有 Office / WPS 文档弹选择 ----------
{
  for (const path of [
    "C:\\tmp\\周报.pptx",
    "/tmp/notes.DOCX",
    "a.xlsx",
    "deck.xlsm",
    "slides.pptm",
    "manual.odt",
    "sheet.ods",
    "slides.odp",
    "report.rtf",
    "paper.wps",
    "book.et",
    "show.dps",
  ]) {
    assert.strictEqual(offersOpenChoice(path), true, `应提供选择：${path}`);
  }
  for (const path of [
    "src/main.ts",
    "README.md",
    "data.json",
    "figure.png",
    "doc.pdf",
    "slides.pptx.txt",
    "no-extension",
    "C:\\tmp\\pptx",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应提供选择：${path}`);
  }
}
console.log("fileOpenChoice: Office/WPS 扩展名白名单 ✓");

// ---------- 2. 各平台选项 ----------
{
  assert.deepStrictEqual(fileOpenChoices("win32"), [
    "vscode",
    "externalDefault",
    "externalOther",
  ]);
  assert.deepStrictEqual(fileOpenChoices("darwin"), ["vscode", "externalDefault"]);
  assert.deepStrictEqual(fileOpenChoices("linux"), ["vscode", "externalDefault"]);
}
console.log("fileOpenChoice: 平台可用选项 ✓");

// ---------- 3. 启动命令：Unicode 路径 + PowerShell 单引号转义 ----------
{
  const path = "C:\\资料\\O'Reilly 周报.pptx";
  const expectedPath = "'C:\\资料\\O''Reilly 周报.pptx'";
  const def = buildExternalOpenCommand("win32", path, "default");
  assert.strictEqual(def?.file, "powershell.exe");
  assert.deepStrictEqual(def?.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.strictEqual(
    def?.args[3],
    `Start-Process -FilePath ${expectedPath} -ErrorAction Stop`,
  );
  const other = buildExternalOpenCommand("win32", path, "other");
  assert.strictEqual(
    other?.args[3],
    `Start-Process -FilePath ${expectedPath} -Verb OpenAs -ErrorAction Stop`,
  );
  assert.deepStrictEqual(buildExternalOpenCommand("darwin", "/tmp/a.pptx", "default"), {
    file: "open",
    args: ["/tmp/a.pptx"],
  });
  assert.deepStrictEqual(buildExternalOpenCommand("linux", "/tmp/a.pptx", "default"), {
    file: "xdg-open",
    args: ["/tmp/a.pptx"],
  });
  assert.strictEqual(buildExternalOpenCommand("darwin", "/tmp/a.pptx", "other"), undefined);
  assert.strictEqual(buildExternalOpenCommand("linux", "/tmp/a.pptx", "other"), undefined);
}
console.log("fileOpenChoice: 系统默认程序 / OpenAs 命令构造 ✓");

// ---------- 4. 真 ChatController：三选一、取消、校验失败回退与失败提示 ----------
interface Scenario {
  /** 正文链接普通单击发来的文件名（决定是否弹选择）。 */
  name?: string;
  /** 给 QuickPick 的选择；undefined = 用户取消。 */
  choice?: "vscode" | "externalDefault" | "externalOther";
  /** 外部打开方法是否抛错。 */
  launchFails?: boolean;
  /** 本机缺失、大小不一致或内容不一致。 */
  localMissing?: boolean;
  localSize?: number;
  localData?: Uint8Array;
  /** 显式 real（Alt 或 openRealFileOnClick）；不应弹选择。 */
  real?: boolean;
  /** 非本机形态路径。 */
  absolutePath?: string;
}

const DATA = new Uint8Array([1, 2, 3, 4]);

interface OpenPort {
  openFile(
    path: string,
    diff: boolean | undefined,
    viewId: string,
    sessionId: string,
    line: undefined,
    fromLink: boolean,
    changes: undefined,
    real: boolean,
  ): Promise<void>;
}

async function scenario(options: Scenario = {}) {
  const name = options.name ?? "第48周-周报.pptx";
  const path = options.absolutePath ?? join(tmpdir(), "dsh-chat-open-choice", name);
  const opened: { scheme?: string; fsPath?: string }[] = [];
  const external: { path: string; mode: string }[] = [];
  const notifications: { kind?: string; text?: string }[] = [];
  let localStats = 0;
  let localReads = 0;
  let hostReads = 0;
  const size = options.localSize ?? DATA.length;
  const stat = { absolutePath: path, version: "v1", bytes: DATA.length };
  const access = {
    connectionId: "open-choice-connection",
    async stat(sessionId: string, requested: string) {
      assert.strictEqual(sessionId, "open-choice-session");
      assert.strictEqual(requested, path);
      return stat;
    },
    async readBytes() {
      hostReads++;
      return { stat, data: DATA };
    },
  };
  resetQuickPick();
  if (options.choice !== undefined) {
    setQuickPickResponder((call) =>
      call.items.find((item) => (item as { choice?: string }).choice === options.choice),
    );
  }
  const controller = Object.assign(Object.create(ChatController.prototype), {
    client: { baseUrl: "http://127.0.0.1:3456" },
    hostFiles: access,
    viewSessions: new Map([["open-choice-view", "open-choice-session"]]),
    log: () => undefined,
    notify: (notification: { kind?: string; text?: string }) => notifications.push(notification),
    launchFileExternally: async (target: string, mode: string) => {
      external.push({ path: target, mode });
      if (options.launchFails) throw new Error("fixture: launcher rejected");
    },
  }) as OpenPort;
  const oldFs = vscode.workspace.fs;
  const oldCommand = vscode.commands.executeCommand;
  Object.assign(vscode.workspace, {
    fs: {
      async stat() {
        localStats++;
        if (options.localMissing) throw new Error("fixture: local missing");
        return { type: vscode.FileType.File, size };
      },
      async readFile() {
        localReads++;
        return options.localData ?? DATA;
      },
    },
  });
  vscode.commands.executeCommand = async (_command: string, uri: unknown) => {
    opened.push(uri as { scheme?: string; fsPath?: string });
    return undefined as never;
  };
  try {
    await controller.openFile(
      path,
      false,
      "open-choice-view",
      "open-choice-session",
      undefined,
      true,
      undefined,
      options.real ?? false,
    );
  } finally {
    Object.assign(vscode.workspace, { fs: oldFs });
    vscode.commands.executeCommand = oldCommand;
  }
  return { path, opened, external, notifications, localStats, localReads, hostReads };
}

// 默认普通单击 Office 链接：弹选择，第一项走原来的只读虚拟资源；不触碰本机校验。
{
  const result = await scenario({ choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 1, "Office 链接应弹一次选择");
  const choices = quickPickCalls[0]!.items.map(
    (item) => (item as { choice?: string }).choice,
  );
  assert.deepStrictEqual(choices, fileOpenChoices(process.platform));
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(result.external, []);
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 系统默认程序 / 其他程序：校验本机副本后交给外部启动器，不在 VS Code 开只读页。
for (const [choice, mode] of [
  ["externalDefault", "default"],
  ["externalOther", "other"],
] as const) {
  const result = await scenario({ choice });
  assert.strictEqual(quickPickCalls.length, 1);
  assert.deepStrictEqual(result.external, [{ path: result.path, mode }]);
  assert.deepStrictEqual(result.opened, []);
  assert.strictEqual(result.localStats, 1);
  assert.strictEqual(result.localReads, 1);
  assert.strictEqual(result.hostReads, 1);
  assert.deepStrictEqual(result.notifications, []);
}

// 取消（Esc / 关闭选择器）：什么都不做，不回退打开只读。
{
  const result = await scenario({});
  assert.strictEqual(quickPickCalls.length, 1);
  assert.deepStrictEqual(result.opened, []);
  assert.deepStrictEqual(result.external, []);
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 本机缺失 / 大小不一致 / 内容不一致：不启动外部程序，提示并回退 VS Code 只读。
for (const bad of [
  { localMissing: true },
  { localSize: DATA.length + 1 },
  { localData: new Uint8Array([1, 2, 3, 5]) },
] as Scenario[]) {
  const result = await scenario({ choice: "externalDefault", ...bad });
  assert.deepStrictEqual(result.external, [], "校验失败绝不放行外部程序");
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["realFileUnavailable"]);
}

// 外部进程启动失败：明确提示，不静默也不假装打开了 VS Code。
{
  const result = await scenario({ choice: "externalDefault", launchFails: true });
  assert.deepStrictEqual(result.external, [{ path: result.path, mode: "default" }]);
  assert.deepStrictEqual(result.opened, []);
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["openExternalFailed"]);
}

// 普通文本链接与非普通单击（Alt / openRealFileOnClick）：不弹选择，保持原行为。
{
  const result = await scenario({ name: "notes.txt" });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(result.localStats, 0);
}
{
  const result = await scenario({ real: true });
  assert.strictEqual(quickPickCalls.length, 0);
  assert.strictEqual(result.opened[0]!.scheme, "file");
  assert.strictEqual(result.localStats, 1);
  assert.deepStrictEqual(result.external, []);
}
console.log("fileOpenChoice: 真 ChatController 三选一 / 取消 / 回退 / 失败提示 ✓");
