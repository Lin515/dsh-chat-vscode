/**
 * 文件链接的打开方式选择（纯判据 + 真 ChatController 离线行为）。
 *
 * 覆盖：Office/WPS 16 种后缀白名单、平台选项、Windows 经子进程环境传原始路径的固定
 * PowerShell 命令与父环境保留、其他平台独立参数；真控制器经 `handle` 走消息分派，
 * 验证仅带 `plainClick` 的正文只读普通单击会弹选择器，缺标记 / real / diff / 有改动
 * 坐标 / 非正文不弹，取消不回退，本机副本校验失败回退只读，外部启动失败提示，
 * 选择器返回或校验期间的连接 / 视图过期不读盘不开旧资源。
 *
 * 只测本地、离线部分：不启动 DSH、不真的调用 PowerShell / WPS / 浏览器。
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import * as vscode from "vscode";
import {
  EXTERNAL_OPEN_PATH_ENV,
  OFFICE_LINK_EXTENSIONS,
  buildExternalOpenCommand,
  externalOpenSpawnOptions,
  fileOpenChoices,
  offersOpenChoice,
  type ExternalOpenMode,
  type FileOpenChoice,
} from "../src/dsh/externalOpen";
import { ChatController } from "../src/dsh/controller";
import type { WebviewToHost } from "../src/shared/ipc";
import {
  quickPickCalls,
  resetQuickPick,
  setQuickPickResponder,
} from "./vscodeTestStub";

// ---------- 1. 只有既有 16 种 Office / WPS 扩展名弹选择，不扩表 ----------
{
  const expected = [
    ".doc",
    ".docx",
    ".docm",
    ".xls",
    ".xlsx",
    ".xlsm",
    ".ppt",
    ".pptx",
    ".pptm",
    ".odt",
    ".ods",
    ".odp",
    ".rtf",
    ".wps",
    ".et",
    ".dps",
  ];
  assert.strictEqual(OFFICE_LINK_EXTENSIONS.length, 16, "白名单保持既有 16 种，不扩表");
  assert.deepStrictEqual([...OFFICE_LINK_EXTENSIONS].sort(), [...expected].sort());
  for (const extension of OFFICE_LINK_EXTENSIONS) {
    assert.strictEqual(offersOpenChoice(`第48周-周报${extension}`), true, `应提供选择：${extension}`);
    assert.strictEqual(
      offersOpenChoice(`第48周-周报${extension.toUpperCase()}`),
      true,
      `扩展名大小写不敏感：${extension}`,
    );
  }
  for (const path of [
    "src/main.ts",
    "README.md",
    "data.json",
    "figure.png",
    "doc.pdf",
    "page.html",
    "page.htm",
    "page.xhtml",
    "page.shtml",
    "slides.pptx.txt",
    "no-extension",
    "C:\\tmp\\pptx",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应提供选择：${path}`);
  }
}
console.log("fileOpenChoice: Office/WPS 扩展名白名单（16 种） ✓");

// ---------- 2. 各平台选项：externalOther 只在 Windows 提供 ----------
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

// ---------- 3. 启动命令：路径不内插 PowerShell；独立参数或子进程环境 ----------
{
  const path = "C:\\资料\\O’Reilly 与 O'Reilly 周报.pptx";
  const fixedDefault = `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -ErrorAction Stop`;
  const fixedOther = `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -Verb OpenAs -ErrorAction Stop`;
  const def = buildExternalOpenCommand("win32", path, "default");
  assert.ok(def, "Windows 默认程序命令应存在");
  assert.strictEqual(def.file, "powershell.exe");
  assert.deepStrictEqual(def.args, [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    fixedDefault,
  ]);
  assert.ok(
    !def.args.some(
      (arg) => arg.includes(path) || arg.includes("O’Reilly") || arg.includes("O'Reilly"),
    ),
    "原始路径不得出现在 PowerShell 命令文本或参数中",
  );
  assert.deepStrictEqual(def.env, { [EXTERNAL_OPEN_PATH_ENV]: path }, "原始 Unicode 路径只走子进程环境");

  const other = buildExternalOpenCommand("win32", path, "other");
  assert.ok(other, "Windows OpenAs 命令应存在");
  assert.strictEqual(other.args[3], fixedOther);
  assert.deepStrictEqual(other.env, { [EXTERNAL_OPEN_PATH_ENV]: path });

  const otherPath = "C:\\tmp\\普通 周报.pptx";
  const sameText = buildExternalOpenCommand("win32", otherPath, "default");
  assert.deepStrictEqual(sameText?.args, def.args, "路径变化不影响固定命令文本");
  assert.deepStrictEqual(sameText?.env, { [EXTERNAL_OPEN_PATH_ENV]: otherPath });

  const unicodePosix = "/tmp/资料/O’Reilly 与 O'Reilly 周报.pptx";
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

// ---------- 4. 真 ChatController：普通单击门禁、三选一、取消、回退与失败提示 ----------
interface Scenario {
  /** 正文链接的文件名（决定是否命中 Office 白名单）。 */
  name?: string;
  /** 给 QuickPick 的选择；undefined = 用户取消。 */
  choice?: FileOpenChoice;
  /** 外部打开方法是否抛错。 */
  launchFails?: boolean;
  /** 本机缺失、大小不一致或内容不一致。 */
  localMissing?: boolean;
  localSize?: number;
  localData?: Uint8Array;
  /** 覆盖发往 handle 的 openFile 帧字段（undefined 表示去掉该键）。 */
  frame?: Record<string, unknown>;
  /** 假客户端的 getJson（带 changes 坐标的场景用）。 */
  getJson?: (url: string) => unknown;
  /** 在某个 await 返回前制造过期（换连接 / 换 hostFiles / 窗口切会话）。 */
  stale?: { when: StaleWhen; target: StaleTarget };
}

type StaleWhen = "hostStat" | "choice" | "localRead";
type StaleTarget = "client" | "hostFiles" | "view";

const VIEW = "open-choice-view";
const SESSION = "open-choice-session";
const DATA = new Uint8Array([1, 2, 3, 4]);

interface ControllerInternals {
  client: unknown;
  hostFiles: unknown;
  viewSessions: Map<string, string>;
  scopes: Map<string, { sessionId: string; workingDirectory: string }>;
}

async function scenario(options: Scenario = {}) {
  const name = options.name ?? "第48周-周报.pptx";
  const path = join(tmpdir(), "dsh-chat-open-choice", name);
  const dir = dirname(path);
  const opened: { scheme?: string; fsPath?: string; query?: string }[] = [];
  const external: { path: string; mode: string }[] = [];
  const requests: string[] = [];
  const notifications: { kind?: string; text?: string; level?: string; sessionId?: string }[] = [];
  let localStats = 0;
  let localReads = 0;
  let hostReads = 0;
  let hostStats = 0;
  const size = options.localSize ?? DATA.length;
  const hostStat = { absolutePath: path, version: "v1", bytes: DATA.length };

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
      assert.strictEqual(requested, path);
      hostStats++;
      maybeExpire("hostStat");
      return hostStat;
    },
    async readBytes(sessionId: string, requested: string) {
      assert.strictEqual(sessionId, SESSION);
      assert.strictEqual(requested, path);
      hostReads++;
      return { stat: hostStat, data: DATA };
    },
  };
  const controller = Object.assign(Object.create(ChatController.prototype), {
    client: {
      baseUrl: "http://127.0.0.1:3456",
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
  setQuickPickResponder((call) => {
    const picked = options.choice === undefined
      ? undefined
      : call.items.find((item) => (item as { choice?: FileOpenChoice }).choice === options.choice);
    maybeExpire("choice");
    return picked;
  });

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
        maybeExpire("localRead");
        return options.localData ?? DATA;
      },
    },
  });
  vscode.commands.executeCommand = async (_command: string, uri: unknown) => {
    opened.push(uri as { scheme?: string; fsPath?: string; query?: string });
    return undefined as never;
  };
  try {
    const frame = {
      type: "openFile",
      path,
      link: true,
      plainClick: true,
      ...options.frame,
    };
    await controller.handle(frame as unknown as WebviewToHost, VIEW);
  } finally {
    Object.assign(vscode.workspace, { fs: oldFs });
    vscode.commands.executeCommand = oldCommand;
  }
  return {
    path,
    opened,
    external,
    notifications: notifications.map(({ kind, text, level }) => ({ kind, text, level })),
    requests,
    localStats,
    localReads,
    hostReads,
    hostStats,
  };
}

// 带 plainClick 标记的正文 Office 链接普通只读单击：弹选择，第一项走原来的只读虚拟资源。
{
  const result = await scenario({ choice: "vscode" });
  assert.strictEqual(quickPickCalls.length, 1, "普通单击 Office 链接应弹一次选择");
  const choices = quickPickCalls[0]!.items.map(
    (item) => (item as { choice?: string }).choice,
  );
  assert.deepStrictEqual(choices, fileOpenChoices(process.platform));
  assert.strictEqual(result.hostStats, 1, "先经 Host stat 确认目标");
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(result.external, []);
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 系统默认程序在各平台可用；其他程序只在 Windows 可选。非 Windows 不期待 externalOther。
{
  const available: [FileOpenChoice, ExternalOpenMode][] = [["externalDefault", "default"]];
  if (process.platform === "win32") available.push(["externalOther", "other"]);
  for (const [choice, mode] of available) {
    const result = await scenario({ choice });
    assert.strictEqual(quickPickCalls.length, 1);
    assert.deepStrictEqual(result.external, [{ path: result.path, mode }]);
    assert.deepStrictEqual(result.opened, []);
    assert.strictEqual(result.localStats, 1);
    assert.strictEqual(result.localReads, 1);
    assert.strictEqual(result.hostReads, 1);
    assert.deepStrictEqual(result.notifications, []);
  }
  if (process.platform !== "win32") {
    const result = await scenario({ choice: "externalOther" });
    assert.strictEqual(quickPickCalls.length, 1);
    assert.strictEqual(quickPickCalls[0]!.items.length, 2, "非 Windows 不提供其他程序选项");
    assert.deepStrictEqual(result.external, [], "选项不存在时等同取消，不启动外部程序");
    assert.deepStrictEqual(result.opened, [], "取消也不回退只读");
    assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
    assert.deepStrictEqual(result.notifications, []);
  }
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

// 缺 plainClick 标记（旧界面 / Ctrl 等非普通只读）与非正文链接：不弹，直接只读。
for (const frame of [
  { plainClick: undefined },
  { link: false },
  { link: false, plainClick: true },
  { plainClick: false },
] as const) {
  const result = await scenario({ frame });
  assert.strictEqual(quickPickCalls.length, 0, `缺普通只读标记不弹选择：${JSON.stringify(frame)}`);
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 普通文本 / HTML / PDF：不命中既有白名单，不弹选择，保持只读。
for (const name of ["notes.txt", "page.html", "report.pdf"]) {
  const result = await scenario({ name });
  assert.strictEqual(quickPickCalls.length, 0, `${name} 不应弹选择`);
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
}

// real（Alt 或开启配置后的普通单击）：直接真实文件，不弹选择；普通单击标记不能越过 real。
for (const frame of [
  { real: true, plainClick: undefined },
  { real: true },
] as const) {
  const result = await scenario({ frame });
  assert.strictEqual(quickPickCalls.length, 0, "real 档不弹选择");
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "file");
  assert.strictEqual(result.localStats, 1);
  assert.strictEqual(result.localReads, 1);
  assert.strictEqual(result.hostReads, 1);
  assert.deepStrictEqual(result.external, []);
}

// diff / 带 changes 坐标：不走选择器，保持原有对比 / 只读路径。
{
  const result = await scenario({ frame: { diff: true } });
  assert.strictEqual(quickPickCalls.length, 0, "diff 不弹选择");
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
}
{
  const name = "第48周-周报.pptx";
  const dir = join(tmpdir(), "dsh-chat-open-choice");
  const summary = {
    turn: 2,
    cwd: dir,
    files: [{ path: name, display: name, added: 1, deleted: 1 }],
    total: 1,
    added: 1,
    deleted: 1,
  };
  const result = await scenario({
    name,
    frame: { changes: { seq: 7, index: 0 } },
    getJson: async () => summary,
  });
  assert.ok(
    result.requests.some((url) => url.startsWith("/api/changes.summary")),
    "带 changes 坐标先取 Host 权威清单",
  );
  assert.strictEqual(quickPickCalls.length, 0, "带 changes 坐标不弹选择");
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 选择器返回后立即复核连接 / hostFiles / 窗口会话：过期不读盘，也不打开旧资源。
const staleTargets: StaleTarget[] = ["client", "hostFiles", "view"];
for (const target of staleTargets) {
  for (const choice of ["vscode", "externalDefault"] as const) {
    const result = await scenario({
      choice,
      stale: { when: "choice", target },
    });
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
}

// Host stat 迟到且窗口已切会话：不进入选择器 / 打开流程。
for (const target of staleTargets) {
  const result = await scenario({ stale: { when: "hostStat", target } });
  assert.strictEqual(quickPickCalls.length, 0, `${target}: stat 过期不弹选择器`);
  assert.deepStrictEqual(result.opened, [], `${target}: stat 过期不打开旧资源`);
  assert.strictEqual(result.hostStats, 1);
  assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
  assert.deepStrictEqual(result.notifications, []);
}

// 本机副本校验期间过期：校验完成后的检查仍然生效，不启动外部程序，也不回退旧只读资源。
for (const target of staleTargets) {
  const result = await scenario({
    choice: "externalDefault",
    stale: { when: "localRead", target },
  });
  assert.strictEqual(quickPickCalls.length, 1);
  assert.strictEqual(result.localStats, 1);
  assert.strictEqual(result.hostReads, 1);
  assert.strictEqual(result.localReads, 1);
  assert.deepStrictEqual(result.external, [], `${target}: 校验后过期不启动外部程序`);
  assert.deepStrictEqual(result.opened, [], `${target}: 校验后过期不打开旧只读资源`);
  assert.deepStrictEqual(result.notifications, [], `${target}: 校验后过期不提示旧会话`);
}

// 校验结论为失败且期间过期：不再给旧会话发回退提示，也不打开旧只读资源。
for (const target of staleTargets) {
  const result = await scenario({
    choice: "externalDefault",
    localData: new Uint8Array([1, 2, 3, 5]),
    stale: { when: "localRead", target },
  });
  assert.deepStrictEqual(result.external, []);
  assert.deepStrictEqual(result.opened, [], `${target}: 校验失败且过期不打开旧只读资源`);
  assert.deepStrictEqual(result.notifications, [], `${target}: 校验失败且过期不提示旧会话`);
}
console.log("fileOpenChoice: 真 ChatController 门禁 / 三选一 / 取消 / 回退 / 失败提示 / 过期复核 ✓");
