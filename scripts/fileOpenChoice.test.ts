/**
 * 文件链接的打开方式选择（共享判据 + 真 ChatController 离线行为）。
 *
 * 扩展名清单与 `openWith` 的契约来自 `shared/fileOpen.ts`；宿主按 Host 最终 stat
 * 的绝对路径再判一次。真控制器经 `handle` 走消息分派：发起 `openFile` 后宿主只向发起
 * 窗口发 `ui/fileOpenPrompt`，测试从收到的真实 `FileOpenPrompt` 取 `requestId` 再经
 * `handle` 回 `fileOpenDecision`（并发在 `openFile` 挂起期间结算，不走内部旁路）。
 * 覆盖：VS Code 只读副本 / 本机原件与系统默认程序 / 其他程序的组合，选择独立于 real，
 * 单步取消，错视图 / 错 id /
 * 非法字段 / 清单外选项拒绝与重放防护，提示替换，ready 重载 / 窗口销毁 / 换连接 / 销毁
 * 清理，Host stat 路径伪装，UNC 与盘符冒号，Remote-SSH 窗口，工作区配置覆盖隔离，
 * 非回环外部连接走同一份本机原件校验、本机文件不可用、启动失败与过期，以及仅成功后保存的全局记忆。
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
  directoryDesktopTarget,
  externalOpenSpawnOptions,
  externalPathRejection,
  fileOpenChoices,
  type ExternalOpenMode,
} from "../src/dsh/externalOpen";
import {
  applyFileOpenPreferenceAction,
  enabledFileOpenExtensions,
  fileOpenPreferenceFromStored,
  migrateLegacyFileOpenChoices,
  normalizeStoredFileOpenPreference,
} from "../src/dsh/fileOpenPreferences";
import { createFileOpenPreferenceStore } from "../src/dsh/preferenceStore";
import { HostFileError } from "../src/dsh/remoteFiles";
import {
  BINARY_FILE_OPEN_EXTENSIONS,
  DEFAULT_FILE_OPEN_CHOICES,
  DEFAULT_FILE_OPEN_PREFERENCE,
  FILE_OPEN_CHOICES,
  FILE_OPEN_EXTENSIONS,
  NO_FILE_EXTENSION,
  effectiveFileOpenChoice,
  fileOpenExtension,
  isFileOpenChoice,
  normalizeFileExtension,
  offersOpenChoice,
  type FileOpenChoice,
  type FileOpenPrompt,
} from "../src/shared/fileOpen";
import { ChatController } from "../src/dsh/controller";
import type { HostToWebview, WebviewToHost } from "../src/shared/ipc";
import l10nZh from "../l10n/bundle.l10n.zh-cn.json";
import {
  informationMessages,
  nativeErrors,
  quickPickCalls,
  resetQuickPick,
  resetTestConfig,
  resetWarnings,
  setWarningResponder,
  warningCalls,
  type WarningCallRecord,
} from "./vscodeTestStub";

// ---------- 1. 共享清单：既有文档、二进制产物与无后缀 ----------
{
  const expected = [
    ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm",
    ".odt", ".ods", ".odp", ".rtf", ".wps", ".et", ".dps",
    ".html", ".htm", ".xhtml", ".shtml", ".pdf", ".epub",
  ];
  assert.strictEqual(new Set(FILE_OPEN_EXTENSIONS).size, FILE_OPEN_EXTENSIONS.length, "默认类型不重复");
  assert.deepStrictEqual([...FILE_OPEN_EXTENSIONS].sort(), [NO_FILE_EXTENSION, ...expected, ...BINARY_FILE_OPEN_EXTENSIONS].sort());
  for (const extension of [...expected, ...BINARY_FILE_OPEN_EXTENSIONS]) {
    assert.ok(extension === extension.toLowerCase() && extension.startsWith("."));
    assert.strictEqual(offersOpenChoice(`周报${extension}`), true, `应命中：${extension}`);
    assert.strictEqual(offersOpenChoice(`周报${extension.toUpperCase()}`), true, `大小写不敏感：${extension}`);
    assert.strictEqual(offersOpenChoice(`notes.txt${extension}`), true, `只看最后扩展名：${extension}`);
  }
  for (const path of [
    "src/main.ts", "README.md", "data.json", "figure.png", "slides.pptx.txt",
    "report.pdf?download=1", "report.pdf#page=2", "report.pdf ", "report.pdf.",
    "C:\\tmp\\notes.txt:report.pdf", "notes.txt:report.pdf",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应命中：${path}`);
  }
  assert.strictEqual(offersOpenChoice("C:\\tmp\\report.PDF"), true, "盘符路径仍按字面末扩展名");
  assert.strictEqual(offersOpenChoice("\\\\server\\share\\report.pdf"), true, "清单只判类型，UNC 由宿主另拦");
  for (const name of ["no-extension", "C:\\tmp\\pptx", ".pdf", "..pdf"]) {
    assert.strictEqual(fileOpenExtension(name), NO_FILE_EXTENSION, "前导点不算扩展名");
  }
  assert.strictEqual(fileOpenExtension("libfoo.SO.1.2"), ".so", "版本化共享库仍按 .so 处理");
}
console.log("fileOpenChoice: 默认类型清单与字面末扩展名判据 ✓");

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

// ---------- 3. 各平台选项：Host 定位与两种 VS Code 方式均在列；远端无本机程序 ----------
{
  assert.deepStrictEqual(FILE_OPEN_CHOICES, ["vscode", "vscodeReal", "externalDefault", "externalOther", "revealFolder"]);
  for (const value of FILE_OPEN_CHOICES) assert.strictEqual(isFileOpenChoice(value), true);
  assert.strictEqual(isFileOpenChoice("bogus"), false);
  for (const platform of ["win32", "darwin", "linux"] as const) {
    assert.deepStrictEqual(fileOpenChoices(platform), [
      "vscode", "vscodeReal", "externalDefault", ...(platform === "win32" ? ["externalOther"] : []), "revealFolder",
    ]);
    assert.deepStrictEqual(fileOpenChoices(platform, true), ["vscode", "vscodeReal", "revealFolder"]);
  }
}
console.log("fileOpenChoice: 平台与远端可用选项 ✓");

// ---------- 3b. 扩展名规范化、偏好动作、迁移与成功提示译文 ----------
{
  assert.strictEqual(normalizeFileExtension(".PDF"), ".pdf");
  assert.strictEqual(normalizeFileExtension(" PDF "), ".pdf");
  assert.strictEqual(normalizeFileExtension("7z"), ".7z");
  assert.strictEqual(normalizeFileExtension(".中文"), ".中文");
  assert.strictEqual(normalizeFileExtension(".c++"), ".c++");
  assert.strictEqual(normalizeFileExtension(".tar-gz"), ".tar-gz");
  assert.strictEqual(normalizeFileExtension(""), NO_FILE_EXTENSION);
  assert.strictEqual(normalizeFileExtension("  \t "), NO_FILE_EXTENSION);
  for (const bad of [
    undefined, null, 1, {}, ".", "..pdf", "report.pdf", "a.b", "C:\\x.pdf",
    "x/pdf", "a:b", "a b", "a*", "a?", "a#", "a\nb", "pdf.", "-.pdf",
  ] as unknown[]) {
    assert.strictEqual(normalizeFileExtension(bad), undefined, `非法扩展名应拒绝：${JSON.stringify(bad)}`);
  }
  assert.strictEqual(fileOpenExtension("C:\\tmp\\报告.PPTX"), ".pptx");
  assert.strictEqual(fileOpenExtension("notes.txt"), undefined);
  assert.strictEqual(fileOpenExtension("run.exe", [".exe"]), ".exe");
  assert.strictEqual(fileOpenExtension("run.exe", [".exe", ".ps1"]), ".exe");
  assert.strictEqual(fileOpenExtension("run.exe", []), undefined);
  assert.strictEqual(offersOpenChoice("run.exe", [".exe"]), true);
  assert.strictEqual(offersOpenChoice("run.exe", []), false);
  assert.strictEqual(offersOpenChoice("report.pdf", []), false);
  assert.strictEqual(fileOpenExtension("report.pdf", [".PDF"]), ".pdf", "传入清单无需预先规范化");
  assert.strictEqual(fileOpenExtension("report.pdf", [" PDF "]), ".pdf", "清单项同样允许省略点与首尾空白");
  assert.strictEqual(fileOpenExtension("report.pdf", ["PDF", "..bad", "İ"]), ".pdf", "重复 / 非法清单项被忽略");
  const pdfOnly = [".PDF"];
  assert.strictEqual(fileOpenExtension("report.pdf", pdfOnly), ".pdf");
  assert.strictEqual(fileOpenExtension("report.docx", pdfOnly), undefined, "同一清单的缓存不串用");
  assert.strictEqual(fileOpenExtension("报告.RePoRt.PpTx"), ".pptx", "默认类型匹配混合大小写实际文件名");
  assert.strictEqual(fileOpenExtension("report.İ"), undefined, "İ 小写展开带组合点，路径也不命中");
  for (const input of [".PDF", " PDF ", ".c++", "ẞ", "K", "İ", ".İ"]) {
    const extension = normalizeFileExtension(input);
    if (extension !== undefined) {
      assert.strictEqual(normalizeFileExtension(extension), extension, `规范化结果必须幂等：${JSON.stringify(input)}`);
    }
  }
  assert.strictEqual(normalizeFileExtension("ẞ"), ".ß", "小写后仍是合法字母的展开保留");
  assert.strictEqual(normalizeFileExtension("İ"), undefined, "İ 小写后带组合点，拒绝");
  assert.strictEqual(normalizeFileExtension(".İ"), undefined);
  assert.deepStrictEqual(DEFAULT_FILE_OPEN_PREFERENCE.extensions, FILE_OPEN_EXTENSIONS);
  assert.deepStrictEqual(DEFAULT_FILE_OPEN_PREFERENCE.choices, DEFAULT_FILE_OPEN_CHOICES);
  assert.deepStrictEqual(DEFAULT_FILE_OPEN_PREFERENCE.available, ["vscode", "vscodeReal", "revealFolder"]);
  assert.strictEqual(DEFAULT_FILE_OPEN_PREFERENCE.openRealFileOnClick, false);

  const empty = normalizeStoredFileOpenPreference(undefined);
  assert.deepStrictEqual(empty, { added: [], removed: [], choices: {}, openRealFileOnClick: false });
  let stored = applyFileOpenPreferenceAction(empty, { type: "add", extension: " XYZ " });
  assert.deepStrictEqual(stored, { added: [".xyz"], removed: [], choices: {}, openRealFileOnClick: false });
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "add", extension: ".xyz" }), stored, "重复添加无变化");
  stored = applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "externalDefault" });
  assert.deepStrictEqual(stored.choices, { ".xyz": "externalDefault" });
  assert.strictEqual(
    applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "externalDefault" }),
    stored,
  );
  stored = applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "ask" });
  assert.deepStrictEqual(stored.choices, {});
  stored = applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "vscodeReal" });
  assert.deepStrictEqual(stored.choices, { ".xyz": "vscodeReal" });
  stored = applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "ask" });
  assert.deepStrictEqual(stored.choices, {});
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "set", extension: ".xyz", choice: "bogus" }), stored);
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "set", extension: ".txt", choice: "vscode" }), stored, "未启用类型 set 无效");
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "remove", extension: ".txt" }), stored);
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "add", extension: "../x" }), stored);
  assert.strictEqual(applyFileOpenPreferenceAction(stored, { type: "bogus" }), stored);
  assert.strictEqual(applyFileOpenPreferenceAction(stored, null), stored);

  const removedDefault = applyFileOpenPreferenceAction(empty, { type: "remove", extension: ".PDF" });
  assert.deepStrictEqual(removedDefault.removed, [".pdf"]);
  assert.ok(!enabledFileOpenExtensions(removedDefault).includes(".pdf"));
  assert.strictEqual(applyFileOpenPreferenceAction(removedDefault, { type: "remove", extension: ".pdf" }), removedDefault);
  assert.deepStrictEqual(applyFileOpenPreferenceAction(removedDefault, { type: "add", extension: "pdf" }), empty);

  let custom = applyFileOpenPreferenceAction(empty, { type: "add", extension: ".xyz" });
  custom = applyFileOpenPreferenceAction(custom, { type: "set", extension: ".xyz", choice: "externalOther" });
  assert.deepStrictEqual(applyFileOpenPreferenceAction(custom, { type: "remove", extension: ".xyz" }), empty, "删除同时清掉记忆");
  let defaultChoice = applyFileOpenPreferenceAction(empty, { type: "set", extension: ".pdf", choice: "vscode" });
  assert.deepStrictEqual(applyFileOpenPreferenceAction(defaultChoice, { type: "remove", extension: ".pdf" }).choices, {});
  defaultChoice = applyFileOpenPreferenceAction(defaultChoice, { type: "add", extension: ".xyz" });
  assert.deepStrictEqual(applyFileOpenPreferenceAction(defaultChoice, { type: "reset" }), empty);
  assert.strictEqual(applyFileOpenPreferenceAction(empty, { type: "reset" }), empty);

  const normalized = normalizeStoredFileOpenPreference({
    added: [".xyz", ".XYZ", ".exe", ".pdf", "../x", 5],
    removed: [".pdf", ".doc", ".txt", ".PDF"],
    choices: {
      ".exe": "externalDefault",
      " ": "externalOther",
      ".xyz": "externalDefault",
      ".pdf": "vscode",
      ".doc": "vscode",
      ".txt": "vscode",
      ".exe2": "externalOther",
      ".exe3": "bogus",
    },
  });
  assert.deepStrictEqual(normalized.added, [".xyz"]);
  assert.deepStrictEqual(normalized.removed, [".pdf", ".doc"]);
  assert.deepStrictEqual(normalized.choices, { ".xyz": "externalDefault" });

  const unsupported = normalizeStoredFileOpenPreference({ choices: { ".pdf": "externalOther" } });
  const winPref = fileOpenPreferenceFromStored(unsupported, fileOpenChoices("win32", false));
  assert.strictEqual(effectiveFileOpenChoice(winPref, ".pdf"), "externalOther");
  const remotePref = fileOpenPreferenceFromStored(unsupported, fileOpenChoices("darwin", true));
  assert.strictEqual(effectiveFileOpenChoice(remotePref, ".pdf"), undefined, "当前不可用的记忆按询问处理");
  assert.deepStrictEqual(remotePref.choices, { ...DEFAULT_FILE_OPEN_CHOICES, ".pdf": "externalOther" }, "不可用的记忆仍保留");
  assert.strictEqual(effectiveFileOpenChoice(fileOpenPreferenceFromStored(unsupported, fileOpenChoices("darwin")), ".pdf"), undefined);

  assert.deepStrictEqual(
    migrateLegacyFileOpenChoices({
      ".PPTX": "externalDefault",
      pdf: "vscode",
      ".exe": "externalDefault",
      ".docx": "bogus",
      ".doc": 1,
      "bad/key": "vscode",
    }),
    { ".pptx": "externalDefault", ".pdf": "vscode" },
    "只迁移默认类型中合法的打开方式",
  );
  assert.deepStrictEqual(migrateLegacyFileOpenChoices({ ".pdf": "externalOther" }), { ".pdf": "externalOther" }, "不可用值也迁移保留");
  assert.deepStrictEqual(migrateLegacyFileOpenChoices(null), {});
  assert.deepStrictEqual(migrateLegacyFileOpenChoices([1]), {});

  // İ 不能进入存储的清单或记忆；存储值规范化保持幂等。
  assert.strictEqual(applyFileOpenPreferenceAction(empty, { type: "add", extension: "İ" }), empty);
  const dottedStored = normalizeStoredFileOpenPreference({
    added: ["İ", ".XYZ"], removed: [".PDF"], choices: { "İ": "vscode", ".XYZ": "externalDefault" },
  });
  assert.deepStrictEqual(dottedStored, {
    added: [".xyz"],
    removed: [".pdf"],
    choices: { ".xyz": "externalDefault" },
    openRealFileOnClick: false,
  });
  assert.deepStrictEqual(normalizeStoredFileOpenPreference(dottedStored), dottedStored, "存储值规范化幂等");

  const preferenceOf = (value: typeof empty) => fileOpenPreferenceFromStored(value, fileOpenChoices("win32"));
  for (const extension of [".exe", ".dll", ".so", ".app", ".dmg", ".apk"]) {
    assert.strictEqual(effectiveFileOpenChoice(preferenceOf(empty), extension), "revealFolder");
  }
  const askBinary = applyFileOpenPreferenceAction(empty, { type: "set", extension: ".exe", choice: "ask" });
  assert.deepStrictEqual(askBinary.choices, { ".exe": "ask" });
  assert.strictEqual(effectiveFileOpenChoice(preferenceOf(normalizeStoredFileOpenPreference(askBinary)), ".exe"), undefined);
  assert.deepStrictEqual(applyFileOpenPreferenceAction(askBinary, { type: "set", extension: ".exe", choice: "revealFolder" }), empty);
  assert.strictEqual(effectiveFileOpenChoice(preferenceOf(empty), NO_FILE_EXTENSION), undefined);
  for (const extension of [".exe", NO_FILE_EXTENSION]) {
    for (const choice of ["externalDefault", "externalOther"]) {
      assert.strictEqual(applyFileOpenPreferenceAction(empty, { type: "set", extension, choice }), empty);
    }
    const removed = applyFileOpenPreferenceAction(empty, { type: "remove", extension });
    assert.ok(!preferenceOf(removed).extensions.includes(extension));
    const input = extension === NO_FILE_EXTENSION ? "  " : extension.toUpperCase();
    assert.deepStrictEqual(applyFileOpenPreferenceAction(removed, { type: "add", extension: input }), empty);
    assert.strictEqual(applyFileOpenPreferenceAction(empty, { type: "add", extension: input }), empty, "规范化后查重");
  }

  assert.ok(
    l10nZh["Remembered how to open {0}. To change or clear it, open Special Settings."]?.includes("特殊配置"),
    "记住成功提示指向特殊配置",
  );
  assert.ok(l10nZh["Open with system default app"], "自定义后缀确认按钮有中文译文");
  assert.ok(
    l10nZh["Open {0} with the system default app? Files of this type may run programs when opened."],
    "自定义后缀确认正文有中文译文",
  );
  assert.ok(l10nZh["Failed to save file opening preferences."], "保存失败提示有中文译文");
  assert.strictEqual(
    "Remembered how to open {0}. To ask again, clear it in Settings: search for dshChat.fileOpenChoices and remove {0}." in l10nZh,
    false,
    "旧设置键的记住提示已移除",
  );

  // 废弃的原生两步 QuickPick 文案不再留在 l10n bundle。
  for (const removed of [
    "Open a read-only copy in VS Code",
    "Open the local original file with the system default app",
    "Open the local original file with another program…",
    "Choose how to open {0}",
    "Cancel",
    "Only this time",
    "Do not remember; you will be asked again next time.",
    "Always open this way (remember this choice)",
    "Stop asking for {0}. To change or clear this choice, search for dshChat.fileOpenChoices in Settings.",
    "Remember this choice for {0}?",
  ]) {
    assert.strictEqual(removed in l10nZh, false, `废弃原生选择器译文应移除：${removed}`);
  }
}
console.log("fileOpenChoice: 扩展名规范化 / 偏好动作 / 迁移 / 成功提示指向特殊配置 ✓");

// ---------- 4. 启动命令：路径不内插 PowerShell；独立参数或子进程环境 ----------
{
  const path = "C:\\资料\\O’Reilly 与 O'Reilly 周报.pdf";
  const fixedDefault = `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -ErrorAction Stop`;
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
  assert.deepStrictEqual(
    other,
    { file: "rundll32.exe", args: ["shell32.dll,OpenAs_RunDLL", path] },
    "Windows「打开方式」用 OpenAs_RunDLL，路径作为独立参数；OpenAs 动词对已关联类型会报没有关联程序",
  );

  const otherPath = "C:\\tmp\\普通 周报.pdf";
  const sameText = buildExternalOpenCommand("win32", otherPath, "default");
  assert.deepStrictEqual(sameText?.args, def.args, "路径变化不影响固定命令文本");
  assert.deepStrictEqual(sameText?.env, { [EXTERNAL_OPEN_PATH_ENV]: otherPath });
  assert.deepStrictEqual(
    buildExternalOpenCommand("win32", otherPath, "other")?.args,
    ["shell32.dll,OpenAs_RunDLL", otherPath],
    "打开方式路径始终作为一个独立参数，不拼进命令文本",
  );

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

// ---------- 5. 真 ChatController 行为 ----------
const VIEW = "open-choice-view";
const OTHER_VIEW = "open-choice-other-view";
const SESSION = "open-choice-session";
type StaleWhen = "hostStat" | "choice" | "localStat" | "docLoad" | "showDoc";
type StaleTarget = "client" | "hostFiles" | "view" | "binding" | "closeRebuild";

interface Scenario {
  /** 正文链接文件名（默认命中清单的演示文稿）。 */
  name?: string;
  /** Host stat 返回的绝对路径；缺省为临时目录下的同名文件。 */
  absolutePath?: string;
  /** 覆盖 frame.path 末尾的行号（先让字面路径 stat 失败，再走 statOpenTarget 回退）。 */
  lineSuffix?: number;
  /** `openWith` 字段；undefined 表示不发该字段。 */
  openWith?: unknown;
  /** 默认应答的选择：`undefined` / `"cancel"` 发送 `choice: null`（Esc / 取消）。 */
  choice?: FileOpenChoice | "cancel";
  /** 默认应答的 `remember`（缺省 false）。 */
  remember?: boolean;
  real?: boolean;
  launchFails?: boolean;
  vscodeOpenFails?: boolean;
  /** 仅本机原件档（`file:` URI）的 VS Code 打开失败，只读虚拟资源仍可打开。 */
  realOpenFails?: boolean;
  failSave?: boolean;
  localMissing?: boolean;
  localSize?: number;
  localDirectory?: boolean;
  missingSize?: boolean;
  statBytes?: number;
  /** 模拟 Host 报告目录（例如 macOS 应用包）。 */
  hostDirectory?: boolean;
  /** 禁用服务端桌面能力或模拟系统文件管理器失败。 */
  hostCanOpen?: boolean;
  hostDesktopFails?: boolean;
  hostDesktopResult?: unknown;
  /** 覆盖发往 handle 的 openFile 帧字段（undefined 表示去掉该键）。 */
  frame?: Record<string, unknown>;
  /** 假客户端的 getJson（带 changes 坐标的场景用）。 */
  getJson?: (url: string) => unknown;
  /** 预置已记住的打开方式（新 globalState 偏好的 choices；undefined = 尚未记住任何类型）。 */
  settings?: unknown;
  /** 预置自定义新增的扩展名（相对默认清单的 added）。 */
  addedExtensions?: string[];
  /** 预置删除的默认扩展名（相对默认清单的 removed）。 */
  removedExtensions?: string[];
  /** 原生警告确认框的应答（默认取消）；异步实现可在确认期间改偏好。 */
  onWarning?: (ctx: PromptContext, call: WarningCallRecord) => unknown;
  /** 模拟本机 stat 期间偏好被移除。 */
  onLocalStat?: (ctx: PromptContext) => Promise<void> | void;
  /** 外部 DSH 的实际连接地址。 */
  baseUrl?: string;
  /** 窗口是否为远端（Remote-SSH / WSL / 容器）。 */
  remoteName?: string;
  /** 在某个 await 返回前制造过期（换连接 / 换 hostFiles / 窗口切会话 / 改绑定）。 */
  stale?: { when: StaleWhen; target: StaleTarget };
  /** 在某个 await 返回前模拟一次与绑定无关的用户动作（发送消息等会占窗口动作号）。 */
  unrelatedAction?: StaleWhen;
  /** 带行号只读路径：文档加载 / 显示失败。 */
  docOpenFails?: boolean;
  showFails?: boolean;
  /** 第二个并发打开的相对路径（供同窗口提示替换测试）。 */
  extraOpenName?: string;
  /**
   * 模态框弹出后的自定义交互（发错视图 / 错 id / 重放 / 替换 / 生命周期等）。
   * 返回 false 表示自行完成结算（不再发默认 decision）；缺省 true（继续发默认 decision）。
   */
  onPrompt?: (ctx: PromptContext) => Promise<boolean | void> | boolean | void;
  /** 打开流程结算后执行（例如断言迟到 / 重放帧无副作用）。 */
  afterOpen?: (ctx: PromptContext) => Promise<void> | void;
}

interface PromptContext {
  controller: ChatController;
  prompt: FileOpenPrompt | undefined;
  prompts: FileOpenPrompt[];
  nextPrompt: (afterCount?: number) => Promise<FileOpenPrompt>;
  hostFrames: { target: "all" | string; frame: HostToWebview }[];
  sendDecision: (fields: Record<string, unknown>, viewId?: string) => Promise<void>;
  sendChange: (action: unknown) => Promise<void>;
}

interface ControllerInternals {
  client: unknown;
  hostFiles: unknown;
  viewSessions: Map<string, string>;
  viewBindings: Map<string, number>;
  viewBindingSeq: number;
  viewActions: Map<string, number>;
  viewActionSeq: number;
  fileOpenRequests: Map<string, unknown>;
  fileOpenRequestSeq: number;
  noteViewBindingChanged(viewId: string): void;
  beginViewAction(viewId: string): { viewId: string; epoch: number };
  adoptClient(client: unknown): void;
  scopes: Map<string, { sessionId: string; workingDirectory: string }>;
}

async function withTimeout<T>(promise: Promise<T>, label: string, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`超时：${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function scenario(options: Scenario = {}) {
  const name = options.name ?? "第48周-周报.pptx";
  const baseDir = join(tmpdir(), "dsh-chat-open-choice");
  const basePath = join(baseDir, name);
  const framePath = options.lineSuffix === undefined ? basePath : `${basePath}:${options.lineSuffix}`;
  const extraBasePath = options.extraOpenName === undefined ? undefined : join(baseDir, options.extraOpenName);
  const allowedPaths = new Set([framePath, basePath, extraBasePath].filter(Boolean));
  const absolutePath = options.absolutePath ?? basePath;
  const opened: { scheme?: string; fsPath?: string; query?: string }[] = [];
  const external: { path: string; mode: string }[] = [];
  const desktop: { path: string; action: "open" | "reveal" }[] = [];
  const requests: string[] = [];
  const notifications: {
    kind?: string;
    text?: string;
    level?: string;
    sessionId?: string;
  }[] = [];
  const hostFrames: { target: "all" | string; frame: HostToWebview }[] = [];
  const prompts: FileOpenPrompt[] = [];
  const promptWaiters: ((prompt: FileOpenPrompt) => void)[] = [];
  const nextPrompt = (afterCount = prompts.length): Promise<FileOpenPrompt> => {
    if (prompts.length > afterCount) return Promise.resolve(prompts[afterCount]!);
    return new Promise<FileOpenPrompt>((resolve) => promptWaiters.push(resolve));
  };
  const promptArrived = nextPrompt(0);
  let localStats = 0;
  let localReads = 0;
  let hostReads = 0;
  let hostStats = 0;
  const localSize = options.localSize ?? options.statBytes ?? 4;
  const hostStat: { absolutePath: string; version: string; bytes?: number } = {
    absolutePath,
    version: "v1",
  };
  if (!options.missingSize) hostStat.bytes = options.statBytes ?? 4;

  let internals!: ControllerInternals;
  let ctx!: PromptContext;
  const stateData = new Map<string, unknown>();
  const stateWrites: { key: string; value: unknown }[] = [];
  const storedPreference = normalizeStoredFileOpenPreference({
    added: options.addedExtensions ?? [],
    removed: options.removedExtensions ?? [],
    choices: options.settings ?? {},
  });
  stateData.set("fileOpenPreference", storedPreference);
  const state = {
    get: (key: string) => stateData.get(key),
    keys: () => [...stateData.keys()],
    async update(key: string, value: unknown) {
      if (options.failSave) throw new Error("fixture: preference update failed");
      stateWrites.push({ key, value });
      stateData.set(key, value);
    },
  };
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
          workingDirectory: baseDir,
        });
        break;
      case "binding":
        // A→B→A：会话 id 与视图 id 都回到发起时，只有绑定世代变过。
        internals.noteViewBindingChanged(VIEW);
        internals.viewSessions.set(VIEW, "open-choice-other-session");
        internals.scopes.set("open-choice-other-session", {
          sessionId: "open-choice-other-session",
          workingDirectory: baseDir,
        });
        internals.noteViewBindingChanged(VIEW);
        internals.viewSessions.set(VIEW, SESSION);
        break;
      case "closeRebuild":
        // 关窗后同 id 重建并绑回同一条会话：新实例拿新世代。
        internals.viewBindings.delete(VIEW);
        internals.viewSessions.delete(VIEW);
        internals.viewSessions.set(VIEW, SESSION);
        internals.noteViewBindingChanged(VIEW);
        break;
    }
  };
  const maybeExpire = (when: StaleWhen): void => {
    if (options.stale?.when === when) expire();
    if (options.unrelatedAction === when) internals.beginViewAction(VIEW);
  };

  const access = {
    connectionId: "open-choice-connection",
    close() {},
    async stat(sessionId: string, requested: string) {
      assert.strictEqual(sessionId, SESSION);
      assert.ok(allowedPaths.has(requested), `fixture: unexpected stat path ${requested}`);
      const requestAbsolute = options.absolutePath ?? requested.replace(/:\d+$/u, "");
      hostStats++;
      if (options.lineSuffix !== undefined && hostStats === 1) {
        throw new HostFileError("absent", `fixture: literal path ${requested} absent`);
      }
      maybeExpire("hostStat");
      if (options.hostDirectory) {
        throw new HostFileError("not-file", "fixture: directory", "workspace-file/not-regular-file", "directory");
      }
      return requestAbsolute === hostStat.absolutePath ? hostStat : { ...hostStat, absolutePath: requestAbsolute };
    },
    async readBytes() { hostReads++; },
  };
  const controller = Object.assign(Object.create(ChatController.prototype), {
    target: { kind: "external" },
    client: {
      baseUrl: options.baseUrl ?? "http://127.0.0.1:3456",
      async getJson(url: string) {
        requests.push(url);
        return options.getJson ? await options.getJson(url) : undefined;
      },
      async canOpenHostPath() { return options.hostCanOpen ?? true; },
      async openHostPath(path: string, action: "open" | "reveal") {
        desktop.push({ path, action });
        if (options.hostDesktopFails) throw new Error("fixture: file manager rejected");
        return "hostDesktopResult" in options ? options.hostDesktopResult : { opened: true };
      },
    },
    hostFiles: access,
    viewSessions: new Map([[VIEW, SESSION]]),
    viewBindings: new Map([[VIEW, 1]]),
    viewBindingSeq: 1,
    viewActions: new Map([[VIEW, 1]]),
    viewActionSeq: 1,
    fileOpenRequests: new Map(),
    fileOpenRequestSeq: 100,
    state,
    fileOpenPreferenceStore: createFileOpenPreferenceStore(state, storedPreference),
    scopes: new Map([[SESSION, { sessionId: SESSION, workingDirectory: baseDir }]]),
    sessionCwds: new Map(),
    changesSummaries: new Map(),
    listeners: new Set(),
    viewKinds: new Map(),
    viewOrder: [VIEW],
    viewRootChoices: new Map(),
    viewHistoryScopes: new Map(),
    pendingPanelOpens: new Map(),
    copyFailureWatermarks: new Map(),
    readyViews: new Set(),
    restoreAwaiting: new Map(),
    restoreHints: new Map(),
    panelTitles: new Map(),
    panelTitleValues: new Map(),
    revealers: new Map(),
    menuQueries: new Map(),
    pendingMessages: new Map(),
    sessions: [],
    followRetryTimers: new Map(),
    followRetries: new Map(),
    followGenerations: new Map(),
    hostFileConnections: new Map(),
    internalActionListeners: new Set(),
    selection: {
      viewClosed() {},
      replay() {},
      dispose() {},
      bindingChanged() {},
      executionWorldChanged() {},
    },
    trajectoryResults: { close() {}, closeAll() {} },
    attachments: { release() {}, dispose() {} },
    attempts: { dispose() {} },
    server: { dispose() {} },
    windowState: { dispose() {} },
    closeJobWatch() {},
    dropViewers() {},
    noteSessionLeft() {},
    emitSessionLists() {},
    persistWindowState() {},
    isSessionGenerating: () => false,
    snapshotFor: () => ({}),
    emitToolbarPreference() {},
    resumeRestoreHint: async () => {},
    hasRestorePending: () => true,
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
  controller.subscribe((target, frame) => {
    hostFrames.push({ target, frame });
    if (target === VIEW && frame.type === "ui/fileOpenPrompt" && frame.prompt !== null) {
      prompts.push(frame.prompt);
      for (const resolve of promptWaiters.splice(0)) resolve(frame.prompt);
    }
  });

  resetQuickPick();
  resetTestConfig();
  resetWarnings();
  informationMessages.length = 0;
  nativeErrors.length = 0;
  if (options.onWarning) setWarningResponder((call) => options.onWarning!(ctx, call));

  const oldFs = vscode.workspace.fs;
  const oldOpenTextDocument = vscode.workspace.openTextDocument;
  const oldCommand = vscode.commands.executeCommand;
  const oldShowTextDocument = vscode.window.showTextDocument;
  const oldRemoteName = vscode.env.remoteName;
  Object.assign(vscode.workspace, {
    fs: {
      async stat() {
        localStats++;
        maybeExpire("localStat");
        await options.onLocalStat?.(ctx);
        if (options.localMissing) throw new Error("fixture: local missing");
        return { type: options.localDirectory ? vscode.FileType.Directory : vscode.FileType.File, size: localSize };
      },
      async readFile() { localReads++; },
    },
  });
  vscode.workspace.openTextDocument = async (uri: unknown) => {
    maybeExpire("docLoad");
    if (options.docOpenFails) throw new Error("fixture: text document load failed");
    if (options.realOpenFails && (uri as { scheme?: string } | undefined)?.scheme === "file") {
      throw new Error("fixture: real text document load failed");
    }
    return oldOpenTextDocument(uri as never);
  };
  vscode.commands.executeCommand = async (_command: string, uri: unknown) => {
    if (options.vscodeOpenFails) throw new Error("fixture: vscode.open failed");
    if (options.realOpenFails && (uri as { scheme?: string } | undefined)?.scheme === "file") {
      throw new Error("fixture: real vscode.open failed");
    }
    opened.push(uri as { scheme?: string; fsPath?: string; query?: string });
    return undefined as never;
  };
  Object.assign(vscode.window, {
    showTextDocument: async (document: { uri?: unknown }) => {
      maybeExpire("showDoc");
      if (options.showFails) throw new Error("fixture: show text document failed");
      opened.push(document?.uri as { scheme?: string; fsPath?: string; query?: string });
      return undefined as never;
    },
  });
  Object.assign(vscode.env, { remoteName: options.remoteName });

  let currentPrompt: FileOpenPrompt | undefined;
  ctx = {
    controller,
    get prompt() {
      return currentPrompt;
    },
    prompts,
    nextPrompt,
    hostFrames,
    sendDecision: async (fields, viewId = VIEW) => {
      await controller.handle({ type: "fileOpenDecision", ...fields } as unknown as WebviewToHost, viewId);
    },
    sendChange: async (action) => {
      await controller.handle({ type: "fileOpen/change", action } as unknown as WebviewToHost, VIEW);
    },
  };
  try {
    const frame = {
      type: "openFile",
      path: framePath,
      link: true,
      ...(options.openWith === undefined ? {} : { openWith: options.openWith }),
      ...(options.real === true ? { real: true } : {}),
      ...options.frame,
    };
    const openPromise = controller.handle(frame as unknown as WebviewToHost, VIEW);
    const first = await withTimeout(
      Promise.race([
        openPromise.then(() => "done" as const),
        promptArrived.then(() => "prompt" as const),
      ]),
      "openFile 或首个 ui/fileOpenPrompt",
    );
    if (first === "prompt") {
      currentPrompt = prompts[0]!;
      if (options.stale?.when === "choice" || options.unrelatedAction === "choice") maybeExpire("choice");
      const handled = options.onPrompt ? await options.onPrompt(ctx) : undefined;
      if (handled !== false) {
        const choice = options.choice === undefined || options.choice === "cancel" ? null : options.choice;
        await ctx.sendDecision({ requestId: currentPrompt.requestId, choice, remember: options.remember ?? false });
      }
    }
    await withTimeout(openPromise, "openFile 结算");
    if (options.afterOpen) await options.afterOpen(ctx);
  } finally {
    Object.assign(vscode.workspace, { fs: oldFs });
    vscode.workspace.openTextDocument = oldOpenTextDocument;
    vscode.commands.executeCommand = oldCommand;
    Object.assign(vscode.window, { showTextDocument: oldShowTextDocument });
    Object.assign(vscode.env, { remoteName: oldRemoteName });
  }
  const nullPromptsToView = hostFrames.filter(
    (entry) => entry.target === VIEW && entry.frame.type === "ui/fileOpenPrompt" && entry.frame.prompt === null,
  ).length;
  const promptTargets = hostFrames
    .filter((entry) => entry.frame.type === "ui/fileOpenPrompt")
    .map((entry) => entry.target);
  assert.strictEqual(quickPickCalls.length, 0, "单步模态链路不得再调用原生 showQuickPick");
  assert.strictEqual(hostReads + localReads, 0, "打开方式判断不得预读 Host 或本机文件内容");
  const pendingRequests = (controller as unknown as ControllerInternals).fileOpenRequests.size;
  return {
    path: basePath,
    absolutePath,
    opened,
    external,
    desktop,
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
    settingsUpdates: stateWrites
      .filter((update) => update.key === "fileOpenPreference")
      .map((update) => ({ ...update })),
    stateValue: stateData.get("fileOpenPreference"),
    warnings: warningCalls.map((call) => ({ ...call, items: [...call.items] })),
    nativeErrors: [...nativeErrors],
    informationMessages: [...informationMessages],
    prompts,
    prompt: prompts[0],
    nullPromptsToView,
    promptTargets,
    pendingRequests,
  };
}

// 6a. choose 发一次 ui/fileOpenPrompt；两种 VS Code 方式由选择决定，与本次 real 无关，prompt 不带 real。
{
  const choices = fileOpenChoices(process.platform);
  for (const real of [false, true]) {
    const readonlyResult = await scenario({ name: "report.pdf", openWith: "choose", real, choice: "vscode" });
    assert.strictEqual(readonlyResult.prompts.length, 1, "清单内 choose：只弹一次单步模态");
    assert.deepStrictEqual(readonlyResult.prompt, {
      requestId: readonlyResult.prompt!.requestId,
      absolutePath: readonlyResult.absolutePath,
      extension: ".pdf",
      choices,
    });
    assert.ok(!("real" in readonlyResult.prompt!), "prompt 不再携带 real");
    assert.ok(!("fileName" in readonlyResult.prompt!), "prompt 用完整 absolutePath，不再携带 basename 字段");
    assert.ok(readonlyResult.promptTargets.every((target) => target === VIEW), "模态只定向发给发起 view");
    assert.strictEqual(readonlyResult.opened.length, 1);
    assert.strictEqual(readonlyResult.opened[0]!.scheme, "dsh-chat-world", `vscode 固定只读（real=${real}）`);
    assert.deepStrictEqual(readonlyResult.external, []);
    assert.strictEqual(readonlyResult.localStats + readonlyResult.localReads + readonlyResult.hostReads, 0);
    assert.deepStrictEqual(readonlyResult.notifications, []);
  }

  for (const real of [false, true]) {
    const realResult = await scenario({ name: "report.pdf", openWith: "choose", real, choice: "vscodeReal" });
    assert.strictEqual(realResult.prompts.length, 1, "vscodeReal 也只弹一次单步模态");
    assert.strictEqual(realResult.opened.length, 1);
    assert.strictEqual(realResult.opened[0]!.scheme, "file", `vscodeReal 直接打开本机原件（real=${real}）`);
    assert.strictEqual(realResult.localStats, 1);
    assert.deepStrictEqual(realResult.external, []);
    assert.deepStrictEqual(realResult.notifications, []);
  }
}

// 6a-1. 模态框展示宿主最终确认的完整绝对路径：不取 basename，长路径 / 空格 / 无分隔符长文件名都不截断。
{
  const mappedPath = join(tmpdir(), "dsh-chat-open-choice", "真实 目录", "report.pdf");
  const mapped = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscode",
    absolutePath: mappedPath,
  });
  assert.strictEqual(mapped.prompts.length, 1);
  assert.strictEqual(
    mapped.prompt!.absolutePath,
    mappedPath,
    "提示取 Host stat 确认的完整绝对路径，不取请求拼写或 basename",
  );
  assert.ok(!("fileName" in mapped.prompt!), "提示只有完整 absolutePath，不再有 basename 字段");

  const longName = `${"很长的无分隔符文件名".repeat(10)}-${"a".repeat(100)}.pdf`;
  for (const name of [
    join("第一层 目录 with spaces", "第二层 another directory", "季度  报告 2026.pdf"),
    longName,
  ]) {
    const result = await scenario({ name, openWith: "choose", choice: "vscode" });
    assert.strictEqual(result.prompts.length, 1, `完整路径场景应弹模态：${name}`);
    assert.strictEqual(
      result.prompt!.absolutePath,
      result.absolutePath,
      `完整绝对路径原样下发（含空格 / 无分隔符长文件名）：${name}`,
    );
    assert.ok(!result.prompt!.absolutePath.includes("…"), "提示路径不使用省略号占位");
  }
}

// 6b. 所有清单内类型（含 HTML 家族与 PDF / EPUB）都走同一套单步模态，没有 HTML 特化。
{
  for (const name of ["page.html", "legacy.htm", "page.xhtml", "page.shtml", "report.pdf", "book.epub", "第48周-周报.pptx"]) {
    const result = await scenario({ name, openWith: "choose", choice: "vscode" });
    assert.strictEqual(result.prompts.length, 1, `${name} 应弹一次单步模态`);
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(result.external, []);
  }
}

// 6c. 取消：choice:null（含 Esc / 关闭与显式取消）什么都不做、不回退只读，并清理挂起与关框。
{
  for (const real of [false, true]) {
    for (const choice of ["cancel", undefined] as const) {
      const result = await scenario({ openWith: "choose", real, choice });
      assert.strictEqual(result.prompts.length, 1);
      assert.deepStrictEqual(result.opened, [], `取消（real=${real}）不打开任何目标`);
      assert.deepStrictEqual(result.external, [], `取消（real=${real}）不启动外部程序`);
      assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0, "取消不读本机或 Host");
      assert.deepStrictEqual(result.notifications, [], "取消不发通知");
      assert.strictEqual(result.nullPromptsToView, 1, "取消后宿主回一帧 prompt:null 幂等关框");
      assert.strictEqual(result.pendingRequests, 0, "取消后挂起表清空");
    }
  }
  // 取消后重放同一 requestId 的旧选择也绝不能再次触发打开。
  const replay = await scenario({
    openWith: "choose",
    choice: "cancel",
    afterOpen: async (ctx) => {
      await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: false });
    },
  });
  assert.deepStrictEqual(replay.opened, [], "取消后迟到 / 重放 decision 不重放打开");
  assert.deepStrictEqual(replay.external, []);
}

// 6d. 选择器里的 VS Code 本机原件项：本机校验失败仍回退只读副本并提示 realFileUnavailable。
for (const bad of [
  { localMissing: true },
  { localDirectory: true },
] as Scenario[]) {
  for (const real of [false, true]) {
    const result = await scenario({ openWith: "choose", real, choice: "vscodeReal", ...bad });
    assert.strictEqual(result.prompts.length, 1);
    assert.strictEqual(result.opened.length, 1, "VS Code 本机原件项失败回退只读");
    assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["realFileUnavailable"]);
  }
}
// 6d-1. 非回环地址不是拒绝理由：同一份本机原件校验通过就打开 file: 原件。
{
  const result = await scenario({ openWith: "choose", choice: "vscodeReal", baseUrl: "https://remote.example" });
  assert.strictEqual(result.prompts.length, 1);
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0]!.scheme, "file", "非回环外部连接也打开本机原件");
  assert.strictEqual(result.localStats, 1, "按同一份本机 stat 校验原件");
  assert.deepStrictEqual(result.external, []);
  assert.deepStrictEqual(result.notifications, []);
}
{
  const readonly = await scenario({ openWith: "choose", real: true, choice: "vscode", localMissing: true });
  assert.strictEqual(readonly.opened[0]!.scheme, "dsh-chat-world", "固定只读不尝试本机原件");
  assert.strictEqual(readonly.localStats + readonly.localReads + readonly.hostReads, 0);
  assert.deepStrictEqual(readonly.notifications, []);
}

// 6e. 系统两项无论 real 都只开通过校验的本机原件；启动参数用原始路径。
{
  const modes: [FileOpenChoice, ExternalOpenMode][] = [["externalDefault", "default"]];
  if (process.platform === "win32") modes.push(["externalOther", "other"]);
  for (const real of [false, true]) {
    for (const [choice, mode] of modes) {
      const result = await scenario({ openWith: "choose", real, choice });
      assert.strictEqual(result.prompts.length, 1);
      assert.deepStrictEqual(result.prompt!.choices, fileOpenChoices(process.platform));
      assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode }]);
      assert.deepStrictEqual(result.opened, [], "系统程序档绝不再开 VS Code");
      assert.strictEqual(result.localStats, 1);
      assert.deepStrictEqual(result.notifications, []);
    }
  }
  if (process.platform !== "win32") {
    const result = await scenario({
      openWith: "choose",
      choice: "externalOther",
      onPrompt: async (ctx) => {
        assert.ok(!ctx.prompt!.choices.includes("externalOther"), "非 Windows 清单不含 externalOther");
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "externalOther", remember: false });
        assert.strictEqual(ctx.prompts.length, 1, "清单外 choice 不得触发结算 / 重开");
        assert.strictEqual(ctx.prompt!.choices.includes("externalOther"), false);
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: null, remember: false });
      },
    });
    assert.strictEqual(result.prompts.length, 1, "非 Windows 只弹一次选择框");
    assert.strictEqual(result.prompts[0]!.choices.includes("externalOther"), false);
    assert.deepStrictEqual(result.external, [], "清单外选项被拒：不启动外部程序");
    assert.deepStrictEqual(result.opened, [], "随后取消不回退只读");
  }
  // 默认应答选择清单外 externalOther 时，因不结算需显式补取消。
  if (process.platform !== "win32") {
    const forged = await scenario({
      openWith: "choose",
      choice: "externalOther",
      onPrompt: async (ctx) => {
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "externalOther", remember: true });
        assert.deepStrictEqual(ctx.hostFrames.filter((e) => e.frame.type === "ui/fileOpenPrompt").at(-1)?.frame, {
          type: "ui/fileOpenPrompt",
          prompt: ctx.prompt,
        }, "非法 choice 不应产生新模态或 null 关框");
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: null, remember: false });
      },
    });
    assert.deepStrictEqual(forged.external, []);
    assert.deepStrictEqual(forged.opened, []);
    assert.deepStrictEqual(forged.settingsUpdates, []);
  }
}

// 6f. 非回环外部 DSH 的 default 与回环连接一样校验本机原件并启动系统程序。
for (const real of [false, true]) {
  const result = await scenario({
    name: "report.pdf",
    openWith: "default",
    real,
    baseUrl: "https://remote.example",
  });
  assert.strictEqual(result.prompts.length, 0, "default 不弹模态框");
  assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }], "非回环连接也能打开本机原件");
  assert.deepStrictEqual(result.opened, []);
  assert.strictEqual(result.localStats, 1, "按同一份本机 stat 校验原件");
  assert.deepStrictEqual(result.notifications, []);
}

// 6g. 清单外 / 无有效意图：沿用原流程（普通请求与 choose）；default 明确要求外部则安全停止提示。
{
  const chooseOutside = await scenario({ name: "notes.txt", openWith: "choose", choice: "vscode" });
  assert.strictEqual(chooseOutside.prompts.length, 0, "清单外 choose 不弹模态框");
  assert.strictEqual(chooseOutside.opened.length, 1);
  assert.strictEqual(chooseOutside.opened[0]!.scheme, "dsh-chat-world");
  assert.strictEqual(chooseOutside.localStats + chooseOutside.localReads + chooseOutside.hostReads, 0);
  assert.deepStrictEqual(chooseOutside.notifications, []);

  const chooseOutsideReal = await scenario({ name: "notes.txt", openWith: "choose", real: true });
  assert.strictEqual(chooseOutsideReal.prompts.length, 0, "清单外 choose 不弹模态框");
  assert.strictEqual(chooseOutsideReal.opened[0]!.scheme, "file", "清单外 choose 的非选择路径 real 继续生效");
  assert.deepStrictEqual(chooseOutsideReal.external, []);

  const defaultOutside = await scenario({ name: "notes.txt", openWith: "default" });
  assert.strictEqual(defaultOutside.prompts.length, 0);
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
    assert.strictEqual(result.prompts.length, 0, "无 openWith 不弹模态框");
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, scheme);
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.notifications, []);
  }

  // 非选择路径（模拟 Alt 只发 real:true，无 openWith）忽略按类型记忆，直接走 VS Code 的 real 档；
  // 不弹选择器、不触发外部，也不改写记忆。
  for (const [settings, real, scheme] of [
    [{ ".pptx": "externalDefault" }, true, "file"],
    [{ ".pptx": "vscode" }, true, "file"],
    [{ ".pptx": "vscodeReal" }, false, "dsh-chat-world"],
  ] as const) {
    const result = await scenario({ settings, real });
    assert.strictEqual(result.prompts.length, 0, "无 openWith 不弹模态框");
    assert.strictEqual(result.opened.length, 1);
    assert.strictEqual(result.opened[0]!.scheme, scheme, "非选择路径只按 real 决定只读或本机原件");
    assert.deepStrictEqual(result.external, [], "已记住的外部方式不得由 Alt 触发");
    assert.deepStrictEqual(result.settingsUpdates, [], "非选择路径不改写记忆");
    assert.deepStrictEqual(result.notifications, []);
  }
}

// 6h. 旧 plainClick 字段、非法枚举与异常上下文都不能触发外部动作。
{
  const oldFrame = await scenario({ name: "report.pdf", frame: { plainClick: true } });
  assert.strictEqual(oldFrame.prompts.length, 0, "旧 plainClick 不再识别");
  assert.strictEqual(oldFrame.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(oldFrame.external, []);
  assert.strictEqual(oldFrame.localStats + oldFrame.localReads + oldFrame.hostReads, 0);

  for (const openWith of ["externalDefault", "other", "", 1, true, null, {}] as unknown[]) {
    const result = await scenario({ name: "report.pdf", frame: { openWith } });
    assert.strictEqual(result.prompts.length, 0, `非法枚举不弹：${JSON.stringify(openWith)}`);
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
      assert.strictEqual(result.prompts.length, 0, `${JSON.stringify(frame)} 不发模态框`);
      assert.strictEqual(result.opened.length, 1);
      assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
      assert.deepStrictEqual(result.external, []);
      assert.deepStrictEqual(result.notifications, []);
    }
  }

  const diff = await scenario({ name: "report.pdf", openWith: "choose", frame: { diff: true } });
  assert.strictEqual(diff.prompts.length, 0, "diff 不发模态框");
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
  const changesChoose = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscode",
    frame: { changes: { seq: 7, index: 0 } },
    getJson: async () => summary,
  });
  assert.ok(changesChoose.requests.some((url) => url.startsWith("/api/changes.summary")), "带 changes 仍先取 Host 清单");
  assert.strictEqual(changesChoose.prompts.length, 1, "带 changes 的清单内文件仍按文件链接分派进入打开方式选择");
  assert.strictEqual(changesChoose.opened.length, 1);
  assert.strictEqual(changesChoose.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(changesChoose.external, []);
  assert.deepStrictEqual(changesChoose.notifications, []);
  assert.strictEqual(changesChoose.localStats + changesChoose.localReads + changesChoose.hostReads, 0);
  const changesDefault = await scenario({
    name: "report.pdf",
    openWith: "default",
    frame: { changes: { seq: 7, index: 0 } },
    getJson: async () => summary,
  });
  assert.strictEqual(changesDefault.prompts.length, 0);
  assert.deepStrictEqual(changesDefault.opened, [], "带 changes 的 default 不退回 VS Code 只读");
  assert.deepStrictEqual(changesDefault.external, [{ path: join(tmpdir(), "dsh-chat-open-choice", "report.pdf"), mode: "default" }]);
  assert.deepStrictEqual(changesDefault.notifications, []);
  assert.strictEqual(changesDefault.localReads + changesDefault.hostReads, 0);
}

// 6i. Host 最终 stat 路径的字面末扩展名再复核：伪装 / ADS / 映射到清单外都不执行外部动作。
{
  const outside = join(tmpdir(), "dsh-chat-open-choice", "notes.txt");
  const disguised = [
    outside,
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf#page=2"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf?download=1"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf?.txt"),
    join(tmpdir(), "dsh-chat-open-choice", "report.pdf "),
    "C:\\tmp\\notes.txt:report.pdf",
  ];
  for (const absolutePath of disguised) {
    const stop = await scenario({ name: "report.pdf", openWith: "default", absolutePath });
    assert.strictEqual(stop.prompts.length, 0);
    assert.deepStrictEqual(stop.opened, [], `default 最终不在清单：不能开 VS Code（${absolutePath}）`);
    assert.deepStrictEqual(stop.external, [], `default 最终不在清单：不启动外部（${absolutePath}）`);
    assert.strictEqual(stop.localStats + stop.localReads + stop.hostReads, 0, `不得访问本机（${absolutePath}）`);
    assert.deepStrictEqual(stop.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

    const normal = await scenario({ name: "report.pdf", openWith: "choose", choice: "vscode", absolutePath });
    assert.strictEqual(normal.prompts.length, 0, `choose 最终不在清单：不弹模态框（${absolutePath}）`);
    assert.strictEqual(normal.opened.length, 1);
    assert.strictEqual(normal.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(normal.external, []);
    assert.strictEqual(normal.localStats + normal.localReads + normal.hostReads, 0);
    assert.deepStrictEqual(normal.notifications, []);
  }
}

// 6j. 外部不允许 UNC：在访问本机文件系统前拦截；VS Code 只读分支不受影响；失败不记忆。
{
  for (const absolutePath of ["\\\\server\\share\\report.pdf", "//server/share/report.pdf"]) {
    const stop = await scenario({ name: "report.pdf", openWith: "default", absolutePath });
    assert.strictEqual(stop.prompts.length, 0);
    assert.deepStrictEqual(stop.external, [], `UNC 不调用外部启动器：${absolutePath}`);
    assert.deepStrictEqual(stop.opened, [], "外部失败不回退 VS Code");
    assert.strictEqual(stop.localStats + stop.localReads + stop.hostReads, 0, "访问本机前拦截 UNC");
    assert.deepStrictEqual(stop.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

    const chooseExternal = await scenario({
      name: "report.pdf",
      openWith: "choose",
      choice: "externalDefault",
      remember: true,
      absolutePath,
    });
    assert.strictEqual(chooseExternal.prompts.length, 1, "清单内 choose 仍弹一次模态框");
    assert.deepStrictEqual(chooseExternal.external, []);
    assert.deepStrictEqual(chooseExternal.opened, []);
    assert.strictEqual(chooseExternal.localStats + chooseExternal.localReads + chooseExternal.hostReads, 0);
    assert.deepStrictEqual(chooseExternal.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
    assert.deepStrictEqual(chooseExternal.settingsUpdates, [], "UNC 外部失败不写记忆设置");
    assert.deepStrictEqual(chooseExternal.informationMessages, []);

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
          assert.strictEqual(result.prompts.length, 0);
          assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
          assert.deepStrictEqual(result.notifications, []);
        }
        assert.deepStrictEqual(result.external, []);
        assert.strictEqual(result.localStats + result.localReads + result.hostReads, 0);
      } else if (openWith === "default") {
        assert.strictEqual(result.prompts.length, 0);
        assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
        assert.deepStrictEqual(result.opened, []);
        assert.strictEqual(result.localStats, 1);
        assert.deepStrictEqual(result.notifications, []);
      } else {
        assert.strictEqual(result.prompts.length, 1);
        assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
        assert.deepStrictEqual(result.external, []);
        assert.deepStrictEqual(result.notifications, []);
      }
    }
  }
}

// 6l. 外部程序失败只提示并结束，不写记忆。
for (const bad of [
  { localMissing: true },
  { localDirectory: true },
] as Scenario[]) {
  for (const request of [
    { openWith: "default" },
    { openWith: "choose", choice: "externalDefault", remember: true },
  ] as Scenario[]) {
    const result = await scenario({ name: "report.pdf", ...request, ...bad });
    assert.deepStrictEqual(result.external, [], "校验失败绝不放行外部程序");
    assert.deepStrictEqual(result.opened, [], "外部失败绝不回退 VS Code 只读副本");
    assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
    assert.deepStrictEqual(result.settingsUpdates, [], "校验失败不写记忆");
    assert.deepStrictEqual(result.informationMessages, [], "校验失败不弹已记住提示");
  }
}
// 6l-1. 非回环连接的本机缺失或目录同样拒绝外部程序；本机原件存在时照常启动。
for (const baseUrl of ["https://remote.example", "https://[::1]:3080"]) {
  const missing = await scenario({ name: "report.pdf", openWith: "default", baseUrl, localMissing: true });
  assert.deepStrictEqual(missing.external, [], "本机没有原件时不启动外部程序");
  assert.deepStrictEqual(missing.opened, [], "外部失败不回退 VS Code");
  assert.strictEqual(missing.localStats, 1, "非回环连接同样检查本机原件");
  assert.deepStrictEqual(missing.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
}

// 6m. 大文件、缺少大小或本机文件大小已变化，都不阻止回环或非回环连接启动系统程序。
for (const baseUrl of ["https://[::1]:3080", "https://remote.example"]) {
  for (const options of [{ statBytes: 64 * 1024 * 1024 }, { missingSize: true }, { localSize: 123 }]) {
    const result = await scenario({ ...options, openWith: "default", baseUrl });
    assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
    assert.strictEqual(result.localStats, 1);
    assert.deepStrictEqual(result.notifications, []);
  }
}

// 6n. 外部启动失败：明确提示 openExternalFailed，不静默、不改开 VS Code；选「记住」也不落盘。
{
  const result = await scenario({ openWith: "default", launchFails: true });
  assert.deepStrictEqual(result.external, [{ path: result.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(result.opened, []);
  assert.deepStrictEqual(result.notifications.map((item) => item.kind), ["openExternalFailed"]);

  const chosen = await scenario({ openWith: "choose", choice: "externalDefault", remember: true, launchFails: true });
  assert.strictEqual(chosen.prompts.length, 1);
  assert.deepStrictEqual(chosen.notifications.map((item) => item.kind), ["openExternalFailed"]);
  assert.deepStrictEqual(chosen.settingsUpdates, [], "启动器失败不持久化失败方式");
  assert.deepStrictEqual(chosen.informationMessages, []);
}

// 6o. 远端窗口（Remote-SSH 等）：永久提供两种 VS Code 方式，外部不显示也不复用；Ctrl/Cmd default 仍拒绝。
{
  const remoteDefault = await scenario({ name: "report.pdf", openWith: "default", remoteName: "ssh-remote" });
  assert.strictEqual(remoteDefault.prompts.length, 0);
  assert.deepStrictEqual(remoteDefault.external, [], "远端窗口不能调本机桌面程序");
  assert.deepStrictEqual(remoteDefault.opened, []);
  assert.strictEqual(remoteDefault.localStats + remoteDefault.localReads + remoteDefault.hostReads, 0);
  assert.deepStrictEqual(remoteDefault.notifications.map((item) => item.kind), ["externalFileUnavailable"]);

  // 远端仍弹含两种 VS Code 方式的单步模态，尊重取消；伪造外部选项不在 choices 内被拒。
  const remoteCancel = await scenario({ openWith: "choose", remoteName: "ssh-remote", choice: "cancel" });
  assert.strictEqual(remoteCancel.prompts.length, 1, "远端仍弹模态，尊重取消");
  assert.deepStrictEqual(
    remoteCancel.prompt!.choices,
    ["vscode", "vscodeReal", "revealFolder"],
    "远端可选择 VS Code 档与 Host 文件管理器，不提供本机应用",
  );
  assert.deepStrictEqual(remoteCancel.opened, []);
  assert.deepStrictEqual(remoteCancel.notifications, []);

  // 远端伪造 externalDefault（不在 prompt.choices 内）：宿主忽略，随后改选 vscode 正常执行。
  const remoteForged = await scenario({
    openWith: "choose",
    remoteName: "ssh-remote",
    onPrompt: async (ctx) => {
      await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "externalDefault", remember: true });
      await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: true });
    },
  });
  assert.strictEqual(remoteForged.prompts.length, 1);
  assert.deepStrictEqual(remoteForged.external, [], "远端伪造外部 choice 不启动外部程序");
  assert.deepStrictEqual(
    remoteForged.settingsUpdates.map((u) => (u.value as { choices: unknown }).choices),
    [{ ".pptx": "vscode" }],
    "被拒的外部 choice 绝不写入记忆（后续合法 vscode 才写入 vscode）",
  );
  assert.strictEqual(remoteForged.opened.length, 1);
  assert.strictEqual(remoteForged.opened[0]!.scheme, "dsh-chat-world");

  const remoteChooseVscode = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscode",
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteChooseVscode.prompts.length, 1);
  assert.deepStrictEqual(remoteChooseVscode.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"]);
  assert.strictEqual(remoteChooseVscode.opened.length, 1);
  assert.strictEqual(remoteChooseVscode.opened[0]!.scheme, "dsh-chat-world", "远端窗口 VS Code 只读仍可用");
  assert.deepStrictEqual(remoteChooseVscode.notifications, []);

  const remoteChooseVscodeReal = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscodeReal",
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteChooseVscodeReal.prompts.length, 1);
  assert.deepStrictEqual(remoteChooseVscodeReal.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"]);
  assert.strictEqual(remoteChooseVscodeReal.opened.length, 1);
  assert.strictEqual(remoteChooseVscodeReal.opened[0]!.scheme, "file", "远端窗口也可选本机原件");
  assert.strictEqual(remoteChooseVscodeReal.localStats, 1);
  assert.deepStrictEqual(remoteChooseVscodeReal.external, []);
  assert.deepStrictEqual(remoteChooseVscodeReal.notifications, []);

  // 远端窗口不能复用全局已记住的外部项（记忆里的 externalDefault 不在当前 choices 内）。
  const remoteRememberedExternal = await scenario({
    openWith: "choose",
    settings: { ".pptx": "externalDefault" },
    choice: "vscode",
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteRememberedExternal.prompts.length, 1, "远端不复用外部记忆，改弹 vscode 模态");
  assert.deepStrictEqual(remoteRememberedExternal.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"]);
  assert.deepStrictEqual(remoteRememberedExternal.external, []);
  assert.strictEqual(remoteRememberedExternal.opened[0]!.scheme, "dsh-chat-world");

  // 远端已记住 vscode / vscodeReal 时正常复用，不弹窗；选择不受 real 影响。
  const remoteRememberedVscode = await scenario({
    openWith: "choose",
    settings: { ".pptx": "vscode" },
    real: true,
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteRememberedVscode.prompts.length, 0);
  assert.strictEqual(remoteRememberedVscode.opened[0]!.scheme, "dsh-chat-world", "记住 vscode 固定只读");

  const remoteRememberedVscodeReal = await scenario({
    openWith: "choose",
    settings: { ".pptx": "vscodeReal" },
    real: false,
    remoteName: "ssh-remote",
  });
  assert.strictEqual(remoteRememberedVscodeReal.prompts.length, 0);
  assert.strictEqual(remoteRememberedVscodeReal.opened[0]!.scheme, "file", "记住 vscodeReal 直接打开本机原件");
  assert.strictEqual(remoteRememberedVscodeReal.localStats, 1);
  assert.deepStrictEqual(remoteRememberedVscodeReal.notifications, []);

  const remoteReal = await scenario({ name: "report.pdf", real: true, remoteName: "ssh-remote" });
  assert.strictEqual(remoteReal.opened.length, 1);
  assert.strictEqual(remoteReal.opened[0]!.scheme, "file", "远端窗口 VS Code 本机原件档规则不变");
  assert.strictEqual(remoteReal.localStats, 1);
  assert.deepStrictEqual(remoteReal.notifications, []);
}

// 6p. 等待选择、Host 或本机 stat 时换连接、换 hostFiles 或切走窗口，不打开旧目标。
{
  const staleTargets: StaleTarget[] = ["client", "hostFiles", "view"];
  for (const target of staleTargets) {
    for (const choice of ["vscode", "vscodeReal", "externalDefault"] as const) {
      const result = await scenario({
        openWith: "choose",
        choice,
        remember: true,
        stale: { when: "choice", target },
      });
      assert.strictEqual(result.prompts.length, 1, `${target}/${choice}: 已弹模态框`);
      assert.deepStrictEqual(result.external, [], `${target}/${choice}: 过期不启动外部程序`);
      assert.deepStrictEqual(result.opened, [], `${target}/${choice}: 过期不打开旧资源`);
      assert.strictEqual(
        result.localStats + result.localReads + result.hostReads,
        0,
        `${target}/${choice}: 模态返回后过期不读本机或 Host 字节`,
      );
      assert.deepStrictEqual(result.notifications, [], `${target}/${choice}: 过期不提示旧会话`);
      assert.deepStrictEqual(result.settingsUpdates, [], `${target}/${choice}: 过期不写记忆设置`);
    }

    const statStale = await scenario({ openWith: "default", stale: { when: "hostStat", target } });
    assert.strictEqual(statStale.prompts.length, 0, `${target}: stat 过期不弹模态框`);
    assert.deepStrictEqual(statStale.external, []);
    assert.deepStrictEqual(statStale.opened, [], `${target}: stat 过期不打开旧资源`);
    assert.strictEqual(statStale.hostStats, 1);
    assert.strictEqual(statStale.localStats + statStale.localReads + statStale.hostReads, 0);
    assert.deepStrictEqual(statStale.notifications, [], `${target}: stat 过期不提示`);

    for (const request of [
      { openWith: "default" }, { real: true }, { openWith: "choose", choice: "vscodeReal" },
    ] as Scenario[]) {
      for (const localMissing of [true, false]) {
        const stale = await scenario({ ...request, localMissing, stale: { when: "localStat", target } });
        assert.strictEqual(stale.localStats, 1);
        assert.deepStrictEqual(stale.external, [], `${target}: 过期不启动外部程序`);
        assert.deepStrictEqual(stale.opened, [], `${target}: 过期不打开原件或只读副本`);
        assert.deepStrictEqual(stale.notifications, [], `${target}: 过期不提示旧会话`);
      }
    }
  }
}

// 6q. 绑定世代：A→B→A 与关窗重建都使等待中的打开失效；发送等无关动作不取消打开。
{
  for (const target of ["binding", "closeRebuild"] as const) {
    for (const choice of ["vscode", "vscodeReal", "externalDefault"] as const) {
      const result = await scenario({ openWith: "choose", choice, stale: { when: "choice", target } });
      assert.strictEqual(result.prompts.length, 1, `${target}/${choice}: 模态框已弹出`);
      assert.deepStrictEqual(result.opened, [], `${target}/${choice}: 回切或重建后不打开旧资源`);
      assert.deepStrictEqual(result.external, [], `${target}/${choice}: 回切或重建后不启动外部程序`);
      assert.strictEqual(
        result.localStats + result.localReads + result.hostReads,
        0,
        `${target}/${choice}: 回切或重建后不再读盘`,
      );
      assert.deepStrictEqual(result.notifications, []);
    }
    const statStale = await scenario({ openWith: "default", stale: { when: "hostStat", target } });
    assert.strictEqual(statStale.hostStats, 1, `${target}: stat 已发出`);
    assert.deepStrictEqual(statStale.opened, [], `${target}: stat 等待后回切或重建不打开旧资源`);
    assert.deepStrictEqual(statStale.external, [], `${target}: stat 等待后回切或重建不启动外部程序`);
    assert.strictEqual(statStale.localStats + statStale.localReads + statStale.hostReads, 0);
    assert.deepStrictEqual(statStale.notifications, []);
    const localStale = await scenario({ openWith: "default", stale: { when: "localStat", target } });
    assert.deepStrictEqual(localStale.external, [], `${target}: 本机 stat 期间回切或重建不启动外部程序`);
    assert.deepStrictEqual(localStale.opened, []);
    assert.deepStrictEqual(localStale.notifications, []);
  }
  // 发送消息等动作会占 `viewActions` 代号，但不换绑定世代：不得取消已经开始的打开。
  const actionAtStat = await scenario({ openWith: "default", unrelatedAction: "hostStat" });
  assert.strictEqual(actionAtStat.external.length, 1, "hostStat 等待期间无关动作不取消外部打开");
  assert.deepStrictEqual(actionAtStat.notifications, []);
  const actionAtChoice = await scenario({ openWith: "choose", choice: "vscode", unrelatedAction: "choice" });
  assert.strictEqual(actionAtChoice.opened.length, 1, "模态框等待期间无关动作不取消只读打开");
  assert.strictEqual(actionAtChoice.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(actionAtChoice.notifications, []);
}
console.log("fileOpenChoice: 绑定世代（A→B→A / 关窗重建）与无关动作 ✓");

// 6r. 带行号只读：文档加载等待后、加载失败与显示失败兜底前都复核绑定世代。
{
  for (const target of ["binding", "closeRebuild"] as const) {
    const loaded = await scenario({
      name: "notes.txt",
      frame: { line: 2 },
      stale: { when: "docLoad", target },
    });
    assert.deepStrictEqual(loaded.opened, [], `${target}: 文档加载后过期不显示旧文档`);
    assert.deepStrictEqual(loaded.external, []);
    assert.deepStrictEqual(loaded.notifications, []);

    const loadFailed = await scenario({
      name: "notes.txt",
      frame: { line: 2 },
      docOpenFails: true,
      stale: { when: "docLoad", target },
    });
    assert.deepStrictEqual(loadFailed.opened, [], `${target}: 加载失败且过期不退回 vscode.open`);
    assert.deepStrictEqual(loadFailed.notifications, []);

    const showFailed = await scenario({
      name: "notes.txt",
      frame: { line: 2 },
      showFails: true,
      stale: { when: "showDoc", target },
    });
    assert.deepStrictEqual(showFailed.opened, [], `${target}: 显示失败且过期不退回 vscode.open`);
    assert.deepStrictEqual(showFailed.notifications, []);
  }
  const loadFailed = await scenario({ name: "notes.txt", frame: { line: 2 }, docOpenFails: true });
  assert.strictEqual(loadFailed.opened.length, 1, "未过期加载失败仍退回普通打开");
  assert.strictEqual(loadFailed.opened[0]!.scheme, "dsh-chat-world");
  const showFailed = await scenario({ name: "notes.txt", frame: { line: 2 }, showFails: true });
  assert.strictEqual(showFailed.opened.length, 1, "未过期显示失败仍退回普通打开");
  assert.strictEqual(showFailed.opened[0]!.scheme, "dsh-chat-world");
  const ok = await scenario({ name: "notes.txt", frame: { line: 2 } });
  assert.strictEqual(ok.opened.length, 1, "未过期时正常显示带行号只读文档");
  assert.strictEqual(ok.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(ok.notifications, []);
}
console.log("fileOpenChoice: 带行号只读加载 / 显示失败兜底的绑定复核 ✓");

// 6s. 错误视图 / 错误 requestId / 非法 remember / 非整数 requestId 都拒收；正确后重放无效。
{
  for (const badDecision of [
    { label: "其它视图发 externalDefault+remember", view: OTHER_VIEW, choice: "externalDefault", remember: true, delta: 0 },
    { label: "错 requestId", view: VIEW, choice: "externalDefault", remember: true, delta: 999 },
    { label: "非整数 requestId", view: VIEW, choice: "vscode", remember: false, delta: 0.5 },
    { label: "remember 为字符串", view: VIEW, choice: "vscode", remember: "true", delta: 0 },
    { label: "remember 为数字", view: VIEW, choice: "vscode", remember: 1, delta: 0 },
    { label: "choice 类型非法", view: VIEW, choice: 123, remember: false, delta: 0 },
  ] as const) {
    const result = await scenario({
      name: "report.pdf",
      openWith: "choose",
      onPrompt: async (ctx) => {
        const id = ctx.prompt!.requestId;
        await ctx.sendDecision(
          { requestId: id + badDecision.delta, choice: badDecision.choice, remember: badDecision.remember },
          badDecision.view,
        );
        assert.strictEqual(resultFrameCount(ctx.hostFrames), 1, `${badDecision.label}：不应产生关框或新提示帧`);
        assert.strictEqual(ctx.prompts.length, 1, `${badDecision.label}：挂起请求未被错误结算`);
        // 好帧仍正常结算同一个挂起请求。
        await ctx.sendDecision({ requestId: id, choice: "vscode", remember: false });
      },
    });
    assert.strictEqual(result.prompts.length, 1);
    assert.strictEqual(result.opened.length, 1, `${badDecision.label} 被拒后好帧正常打开 VS Code 只读`);
    assert.strictEqual(result.opened[0]!.scheme, "dsh-chat-world");
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.settingsUpdates, [], "错视图 remember=true 不得写入本窗口记忆");
  }

  // 已结算后重放同一 requestId：第一次已打开 1 次，重放不再打开也不再写记忆。
  const once = await scenario({
    openWith: "choose",
    choice: "vscode",
    remember: false,
    afterOpen: async (ctx) => {
      const framesBefore = ctx.hostFrames.length;
      await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "externalDefault", remember: true });
      assert.strictEqual(ctx.hostFrames.length, framesBefore, "已结算请求收到重放帧无输出");
    },
  });
  assert.strictEqual(once.opened.length, 1, "只读目标只打开一次");
  assert.deepStrictEqual(once.external, [], "重放不得追加外部打开");
  assert.deepStrictEqual(once.settingsUpdates, [], "重放不得再写记忆");
  assert.strictEqual(once.pendingRequests, 0);

  // 跨请求重放 + 同窗口替换合并：真实发第二个 openFile 替换第一个模态，
  // 请求 1 的 id 在请求 2 弹出后失效（发旧 id 被忽略）；随后取消请求 2，仅一次 null、无打开。
  const replaced = await scenario({
    name: "report.pdf",
    openWith: "choose",
    choice: "vscode",
    extraOpenName: "deck.pptx",
    onPrompt: async (ctx) => {
      const firstId = ctx.prompt!.requestId;
      const secondOpen = ctx.controller.handle(
        {
          type: "openFile",
          path: join(tmpdir(), "dsh-chat-open-choice", "deck.pptx"),
          link: true,
          openWith: "choose",
        } as unknown as WebviewToHost,
        VIEW,
      );
      const second = await withTimeout(ctx.nextPrompt(1), "第二个替换提示");
      assert.ok(second.requestId !== firstId, "替换请求必须分配新 requestId");
      assert.strictEqual(
        ctx.prompts[0]!.absolutePath,
        join(tmpdir(), "dsh-chat-open-choice", "report.pdf"),
        "首个提示的 absolutePath 是完整绝对路径",
      );
      assert.strictEqual(
        second.absolutePath,
        join(tmpdir(), "dsh-chat-open-choice", "deck.pptx"),
        "替换提示的 absolutePath 是第二个目标的完整路径",
      );
      assert.strictEqual(second.extension, ".pptx", "替换提示的 extension 是第二个目标扩展名");
      // 旧 id 现在已失效：发旧 id 的 decision 必须被忽略。
      await ctx.sendDecision({ requestId: firstId, choice: "externalDefault", remember: true });
      assert.strictEqual(resultNullFrames(ctx.hostFrames), 0, "替换后旧 id 的 decision 不应产生 null 帧");
      assert.strictEqual(ctx.prompts.length, 2, "旧 id 不触发额外提示");
      // 新 id 取消：产生且只产生一帧 prompt:null。
      await ctx.sendDecision({ requestId: second.requestId, choice: null, remember: false });
      assert.strictEqual(resultNullFrames(ctx.hostFrames), 1, "取消第二个请求只发一次 null 关框");
      await withTimeout(secondOpen, "第二个 openFile 结算");
      return false; // 两个 openFile 均已结算：不再走默认 decision
    },
  });
  assert.strictEqual(replaced.prompts.length, 2, "替换过程发两次新 prompt（不插中间 null）");
  assert.strictEqual(replaced.nullPromptsToView, 1, "仅第二次请求取消时发一帧 null");
  assert.deepStrictEqual(replaced.opened, [], "旧请求被替换取消 + 新请求取消：不打开任何文件");
  assert.deepStrictEqual(replaced.external, []);
  assert.deepStrictEqual(replaced.settingsUpdates, []);
  assert.strictEqual(replaced.pendingRequests, 0);
}
function resultFrameCount(frames: { frame: HostToWebview }[]): number {
  return frames.filter((entry) => entry.frame.type === "ui/fileOpenPrompt").length;
}
console.log("fileOpenChoice: 错视图 / 错 id / 非法字段 / 不可重放 / 同窗口替换 ✓");
function resultNullFrames(frames: { target: "all" | string; frame: HostToWebview }[]): number {
  return frames.filter((entry) => entry.frame.type === "ui/fileOpenPrompt" && entry.frame.prompt === null).length;
}

// 6u. 生命周期清理：绑定变化推 null 关框并结算；ready 重载只清挂起；unbindView / dispose 清挂起。
{
  // 1) 绑定变化（A→B）：noteViewBindingChanged 主动推 null 给存活窗口，promise 以取消结算。
  {
    const result = await scenario({
      openWith: "choose",
      choice: "vscode",
      onPrompt: async (ctx) => {
        (ctx.controller as unknown as ControllerInternals).noteViewBindingChanged(VIEW);
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: true });
      },
    });
    assert.strictEqual(result.prompts.length, 1);
    assert.strictEqual(result.nullPromptsToView, 1, "绑定变化必须向存活窗口推 prompt:null");
    assert.deepStrictEqual(result.opened, [], "绑定变化后迟到 decision 不再打开");
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.settingsUpdates, []);
    assert.strictEqual(result.pendingRequests, 0);
  }
  // 2) ready 重载：只清挂起、不推 null（新页面本来就没有旧模态）；旧 id decision 被拒。
  {
    const result = await scenario({
      openWith: "choose",
      choice: "vscode",
      onPrompt: async (ctx) => {
        await ctx.controller.handle({ type: "ready" } as unknown as WebviewToHost, VIEW);
        assert.strictEqual(resultNullFrames(ctx.hostFrames), 0, "ready 不向新页面推 prompt:null");
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: true });
      },
    });
  assert.strictEqual(result.nullPromptsToView, 0);
    assert.deepStrictEqual(result.opened, [], "ready 后旧 requestId 不得再触发打开");
    assert.strictEqual(result.pendingRequests, 0);
  }
  // 3) unbindView（窗口销毁）：只清挂起、不推 null；同 id 重建视图收到旧 decision 也无效。
  {
    const result = await scenario({
      openWith: "choose",
      choice: "vscode",
      onPrompt: async (ctx) => {
        const c = ctx.controller as unknown as {
          unbindView: (viewId: string) => void;
          viewSessions: Map<string, string>;
          viewBindings: Map<string, number>;
          viewOrder: string[];
        };
        c.unbindView(VIEW);
        assert.strictEqual(resultNullFrames(ctx.hostFrames), 0, "unbindView 不向已销毁窗口推 null");
        // 同 id 重建并绑回同会话：新世代仍拒绝旧 decision。
        c.viewSessions.set(VIEW, SESSION);
        c.viewBindings.set(VIEW, ++(ctx.controller as unknown as ControllerInternals).viewBindingSeq);
        c.viewOrder.push(VIEW);
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "externalDefault", remember: true });
      },
    });
    assert.deepStrictEqual(result.opened, []);
    assert.deepStrictEqual(result.external, []);
    assert.strictEqual(result.pendingRequests, 0);
  }
  // 4) dispose：清理挂起且不发 null 帧，promise 结算不打开。
  {
    const result = await scenario({
      openWith: "choose",
      choice: "vscode",
      onPrompt: async (ctx) => {
        ctx.controller.dispose();
        assert.strictEqual(resultNullFrames(ctx.hostFrames), 0);
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: false });
      },
    });
    assert.deepStrictEqual(result.opened, []);
    assert.deepStrictEqual(result.external, []);
    assert.strictEqual(result.pendingRequests, 0);
  }
  // 5) 换连接 adoptClient：向存活窗口推 null 并作废打开。
  {
    const result = await scenario({
      openWith: "choose",
      choice: "vscode",
      onPrompt: async (ctx) => {
        (ctx.controller as unknown as ControllerInternals).adoptClient({
          baseUrl: "http://127.0.0.1:7777",
          getJson: async () => undefined,
        });
        await ctx.sendDecision({ requestId: ctx.prompt!.requestId, choice: "vscode", remember: false });
      },
    });
    assert.strictEqual(result.nullPromptsToView, 1, "换连接推 null 关框");
    assert.deepStrictEqual(result.opened, []);
    assert.strictEqual(result.pendingRequests, 0);
  }
}
console.log("fileOpenChoice: 绑定变化 / ready / unbindView / dispose / adoptClient 清理 ✓");

// 6v. 单步「记住」：vscode / vscodeReal 与外部都在本次成功后写全局；仅本次不写；复用不重复写不弹提示。
{
  // VS Code 只读 + remember:true 也记住；再次打开直接复用不弹窗。
  const firstVscode = await scenario({ openWith: "choose", choice: "vscode", remember: true });
  assert.strictEqual(firstVscode.prompts.length, 1, "无记忆只弹一次单步模态");
  assert.deepStrictEqual(firstVscode.settingsUpdates, [
    {
      key: "fileOpenPreference",
      value: { added: [], removed: [], choices: { ".pptx": "vscode" }, openRealFileOnClick: false },
    },
  ]);
  assert.ok(
    firstVscode.informationMessages.some(
      (message) => message.includes(".pptx") && message.includes("Special Settings"),
    ),
    "保存成功提示应包含扩展名并指向特殊配置",
  );
  assert.ok(
    !firstVscode.informationMessages.some((message) => message.includes("dshChat.fileOpenChoices")),
    "成功提示不再提已删除的旧配置键",
  );
  assert.strictEqual(firstVscode.informationMessages.length, 1);
  const againVscode = await scenario({ openWith: "choose", settings: { ".pptx": "vscode" }, real: true });
  assert.strictEqual(againVscode.prompts.length, 0, "已记住 vscode：不再弹模态框");
  assert.strictEqual(againVscode.opened[0]!.scheme, "dsh-chat-world", "记住 vscode 固定只读，不受 real 影响");
  assert.deepStrictEqual(againVscode.settingsUpdates, []);
  assert.deepStrictEqual(againVscode.informationMessages, []);

  // VS Code 本机原件项 + remember:true：成功打开本机原件后保存 vscodeReal，与当次 real 无关。
  const firstReal = await scenario({ openWith: "choose", real: false, choice: "vscodeReal", remember: true });
  assert.strictEqual(firstReal.opened[0]!.scheme, "file");
  assert.deepStrictEqual(firstReal.settingsUpdates, [
    {
      key: "fileOpenPreference",
      value: { added: [], removed: [], choices: { ".pptx": "vscodeReal" }, openRealFileOnClick: false },
    },
  ], "记住 vscodeReal 不记 real，只保存类型对应的打开方式");
  // 记忆 vscode 固定只读：下次即使 real:true 也开只读预览。
  const reuseReadonly = await scenario({ openWith: "choose", real: true, settings: { ".pptx": "vscode" } });
  assert.strictEqual(reuseReadonly.prompts.length, 0);
  assert.strictEqual(reuseReadonly.opened[0]!.scheme, "dsh-chat-world");
  // 记忆 vscodeReal 直接开本机原件：下次即使 real:false 也走 file。
  const reuseReal = await scenario({ openWith: "choose", real: false, settings: { ".pptx": "vscodeReal" } });
  assert.strictEqual(reuseReal.prompts.length, 0);
  assert.strictEqual(reuseReal.opened[0]!.scheme, "file");
  assert.strictEqual(reuseReal.localStats, 1);
  assert.deepStrictEqual(reuseReal.external, []);
  assert.deepStrictEqual(reuseReal.settingsUpdates, []);

  // 外部 + remember:true：成功启动后保存；下次复用不弹。
  const firstExternal = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: true,
  });
  assert.strictEqual(firstExternal.prompts.length, 1);
  assert.deepStrictEqual(firstExternal.external, [{ path: firstExternal.absolutePath, mode: "default" }]);
  assert.strictEqual(firstExternal.settingsUpdates.length, 1);
  assert.deepStrictEqual(firstExternal.settingsUpdates[0]!.value, {
    added: [],
    removed: [],
    choices: { ".pptx": "externalDefault" },
    openRealFileOnClick: false,
  });
  assert.strictEqual(firstExternal.informationMessages.length, 1);
  const second = await scenario({ openWith: "choose", settings: { ".pptx": "externalDefault" } });
  assert.strictEqual(second.prompts.length, 0, "已记住外部项：不再弹模态框");
  assert.deepStrictEqual(second.external, [{ path: second.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(second.opened, []);
  assert.deepStrictEqual(second.settingsUpdates, [], "复用记忆不重复写设置");
  assert.deepStrictEqual(second.informationMessages, [], "复用记忆不再提示");

  // 仅本次不写设置；下次仍弹一次。
  const temporary = await scenario({ openWith: "choose", choice: "externalDefault", remember: false });
  assert.deepStrictEqual(temporary.settingsUpdates, []);
  assert.deepStrictEqual(temporary.informationMessages, []);
  const again = await scenario({ openWith: "choose", choice: "vscode" });
  assert.strictEqual(again.prompts.length, 1, "上次仅本次：下次仍弹一次单步模态");

  // Ctrl/Cmd 显式 default 忽略记忆且不写记忆。
  const ctrlDefault = await scenario({ openWith: "default", settings: { ".pptx": "vscode" } });
  assert.strictEqual(ctrlDefault.prompts.length, 0);
  assert.deepStrictEqual(ctrlDefault.external, [{ path: ctrlDefault.absolutePath, mode: "default" }]);
  assert.deepStrictEqual(ctrlDefault.settingsUpdates, []);

  // 坏记忆值回退弹一次模态；保存时保留其它键。
  const healed = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: true,
    settings: { ".pptx": "bogus", ".pdf": "vscode", "other-key": true },
  });
  assert.strictEqual(healed.prompts.length, 1);
  assert.deepStrictEqual(healed.settingsUpdates[0]!.value, {
    added: [],
    removed: [],
    choices: { ".pptx": "externalDefault", ".pdf": "vscode" },
    openRealFileOnClick: false,
  }, "坏值 / 未知键被丢弃，合法记忆保留");

  for (const failure of [
    { choice: "vscode" as const, vscodeOpenFails: true },
    { choice: "vscodeReal" as const, vscodeOpenFails: true },
    { choice: "vscodeReal" as const, stale: { when: "localStat", target: "binding" as const } },
    { choice: "vscode" as const, frame: { line: 2 }, stale: { when: "docLoad", target: "view" as const } },
  ] as const) {
    const failed = await scenario({ openWith: "choose", remember: true, ...failure });
    assert.strictEqual(failed.prompts.length, 1);
    assert.deepStrictEqual(failed.opened, []);
    assert.deepStrictEqual(failed.settingsUpdates, [], "VS Code 打开失败或过期时不保存偏好");
    assert.deepStrictEqual(failed.informationMessages, []);
  }

  // 选 vscodeReal 并勾记住，原件不可用后回退只读成功：实际打开的不是所选档位，不写记忆。
  for (const line of [undefined, 2] as const) {
    for (const [failureLabel, failure] of [
      ["缺文件", { localMissing: true }],
      ["原件打开失败", { realOpenFails: true }],
    ] as const) {
      const fallback = await scenario({
        name: "notes.docx",
        openWith: "choose",
        choice: "vscodeReal",
        remember: true,
        ...(line === undefined ? {} : { frame: { line } }),
        ...failure,
      });
      const label = `${line === undefined ? "无行号" : "有行号"} / ${failureLabel}`;
      assert.strictEqual(fallback.prompts.length, 1, `${label}: 弹一次选择器`);
      assert.strictEqual(fallback.opened.length, 1, `${label}: 回退只读打开成功`);
      assert.strictEqual(fallback.opened[0]!.scheme, "dsh-chat-world", `${label}: 实际打开的是只读副本`);
      assert.deepStrictEqual(
        fallback.notifications.map((item) => item.kind),
        ["realFileUnavailable"],
        `${label}: 提示本机原件不可用`,
      );
      assert.deepStrictEqual(fallback.settingsUpdates, [], `${label}: 实际打开的档位与所选不同，不写记忆`);
      assert.deepStrictEqual(fallback.informationMessages, [], `${label}: 不提示已记住`);
      assert.deepStrictEqual(
        fallback.stateValue,
        { added: [], removed: [], choices: {}, openRealFileOnClick: false },
        `${label}: 记忆保持为空`,
      );
    }
  }

  // 远端不可用而保留的既有记忆，不因本次 vscodeReal 失败回退只读而被覆盖。
  const preservedMemory = await scenario({
    openWith: "choose",
    choice: "vscodeReal",
    remember: true,
    remoteName: "ssh-remote",
    localMissing: true,
    settings: { ".pptx": "externalDefault", ".pdf": "vscode" },
  });
  assert.deepStrictEqual(preservedMemory.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"], "远端不提供本机程序");
  assert.strictEqual(preservedMemory.opened.length, 1);
  assert.strictEqual(preservedMemory.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(preservedMemory.notifications.map((item) => item.kind), ["realFileUnavailable"]);
  assert.deepStrictEqual(preservedMemory.settingsUpdates, [], "回退只读不写记忆，也不清除既有记忆");
  assert.deepStrictEqual(preservedMemory.informationMessages, []);
  assert.deepStrictEqual(preservedMemory.stateValue, {
    added: [],
    removed: [],
    choices: { ".pptx": "externalDefault", ".pdf": "vscode" },
    openRealFileOnClick: false,
  }, "远端不可用的既有记忆保持原样");

  // 实际选定 vscodeReal 且带行号打开成功：仍正常保存并提示。
  const savedRealWithLine = await scenario({
    name: "notes.docx",
    openWith: "choose",
    choice: "vscodeReal",
    remember: true,
    frame: { line: 2 },
  });
  assert.strictEqual(savedRealWithLine.opened.length, 1);
  assert.strictEqual(savedRealWithLine.opened[0]!.scheme, "file", "带行号打开本机原件");
  assert.deepStrictEqual(savedRealWithLine.settingsUpdates, [
    {
      key: "fileOpenPreference",
      value: { added: [], removed: [], choices: { ".docx": "vscodeReal" }, openRealFileOnClick: false },
    },
  ], "实际选定档位成功打开时正常保存 vscodeReal");
  assert.strictEqual(savedRealWithLine.informationMessages.length, 1);

  // 保存抛错：本次打开已完成（vscode 档），只记日志不弹成功提示、不写全局值。
  const saveFailedVscode = await scenario({
    openWith: "choose",
    choice: "vscode",
    remember: true,
    failSave: true,
  });
  assert.strictEqual(saveFailedVscode.opened.length, 1, "写设置失败不阻断本次打开");
  assert.deepStrictEqual(saveFailedVscode.settingsUpdates, []);
  assert.deepStrictEqual(saveFailedVscode.informationMessages, [], "写设置失败不弹已记住提示");
  assert.ok(
    saveFailedVscode.nativeErrors.some((message) => message.includes("Failed to save file opening preferences.")),
    "写设置失败提示用户",
  );

  const saveFailedExternal = await scenario({
    openWith: "choose",
    choice: "externalDefault",
    remember: true,
    failSave: true,
  });
  assert.strictEqual(saveFailedExternal.external.length, 1, "写设置失败不影响外部打开结果");
  assert.deepStrictEqual(saveFailedExternal.informationMessages, []);
}
console.log("fileOpenChoice: 单步记住（vscode / vscodeReal / 外部 / 成功后保存 / 复用 / 失败不写） ✓");

// 6w. 启用清单与不可用记忆：删除默认项不提供选择器；远端不可用记忆按询问且不丢失。
{
  const removed = await scenario({ name: "report.pdf", openWith: "choose", removedExtensions: [".pdf"] });
  assert.strictEqual(removed.prompts.length, 0, "已删除的默认类型不再弹选择器");
  assert.strictEqual(removed.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(removed.external, []);

  const customPrompt = await scenario({
    name: "custom.xyz",
    openWith: "choose",
    addedExtensions: [".xyz"],
    choice: "vscode",
  });
  assert.strictEqual(customPrompt.prompts.length, 1, "自定义新增类型获得选择器");
  assert.strictEqual(customPrompt.prompt!.extension, ".xyz");
  assert.strictEqual(customPrompt.opened[0]!.scheme, "dsh-chat-world");

  // 远端不显示本机应用项；已记住的 externalDefault 当未记忆，
  // 取消 / 仅本次都不删除该记忆。
  const unsupported = await scenario({
    name: "report.pdf",
    openWith: "choose",
    remoteName: "ssh-remote",
    settings: { ".pdf": "externalDefault" },
    choice: "vscode",
  });
  assert.strictEqual(unsupported.prompts.length, 1, "远端不把 externalDefault 当有效记忆");
  assert.deepStrictEqual(unsupported.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"]);
  assert.deepStrictEqual(unsupported.settingsUpdates, [], "仅本次不写");
  assert.deepStrictEqual(
    unsupported.stateValue,
    { added: [], removed: [], choices: { ".pdf": "externalDefault" }, openRealFileOnClick: false },
    "不可用的记忆仍保留",
  );

  const preserve = await scenario({
    openWith: "choose",
    choice: "vscode",
    remember: true,
    settings: { ".pdf": "externalDefault" },
  });
  assert.deepStrictEqual(
    preserve.settingsUpdates[0]!.value,
    {
      added: [],
      removed: [],
      choices: { ".pdf": "externalDefault", ".pptx": "vscode" },
      openRealFileOnClick: false,
    },
    "保存新记忆保留其它已记住类型",
  );
}
console.log("fileOpenChoice: 启用清单 / 自定义类型选择器 / 不可用记忆保留 ✓");

// 6x. 自定义后缀的系统默认直开：记忆 / Ctrl 先原生确认；选择器当次明选免重复确认；远端不先确认。
{
  const custom = { name: "tool.xyz", addedExtensions: [".xyz"] };
  for (const openWith of ["choose", "default"] as const) {
    const remote = await scenario({ ...custom, openWith, baseUrl: "https://remote.example", settings: { ".xyz": "externalDefault" } });
    assert.strictEqual(remote.warnings.length, 1, "非回环连接同样先做自定义后缀确认");
    assert.strictEqual(remote.localStats, 0, "确认前不访问本机文件");
    assert.deepStrictEqual(remote.external, []);
    assert.deepStrictEqual(remote.notifications, []);
  }
  const remoteApproved = await scenario({
    ...custom,
    openWith: "choose",
    baseUrl: "https://remote.example",
    settings: { ".xyz": "externalDefault" },
    onWarning: (_ctx, call) => call.items[0],
  });
  assert.strictEqual(remoteApproved.warnings.length, 1);
  assert.deepStrictEqual(remoteApproved.external, [{ path: remoteApproved.absolutePath, mode: "default" }], "非回环连接确认后照常启动本机程序");
  assert.strictEqual(remoteApproved.localStats, 1);
  assert.deepStrictEqual(remoteApproved.notifications, []);
  // 选择器明选 externalDefault：本次明确动作，不弹原生确认；remember 成功后下次复用需确认。
  const picked = await scenario({ ...custom, openWith: "choose", choice: "externalDefault", remember: true });
  assert.strictEqual(picked.prompts.length, 1);
  assert.strictEqual(picked.warnings.length, 0, "选择器当次明选系统默认免重复确认");
  assert.deepStrictEqual(picked.external, [{ path: picked.absolutePath, mode: "default" }]);
  assert.strictEqual(picked.settingsUpdates.length, 1);
  assert.deepStrictEqual(picked.settingsUpdates[0]!.value, {
    added: [".xyz"],
    removed: [],
    choices: { ".xyz": "externalDefault" },
    openRealFileOnClick: false,
  });

  // 已记住 externalDefault 的自定义后缀：每次直开都先原生确认，确认框显示实际文件名。
  const rememberedDenied = await scenario({ ...custom, openWith: "choose", settings: { ".xyz": "externalDefault" } });
  assert.strictEqual(rememberedDenied.prompts.length, 0, "已记住不弹选择器");
  assert.strictEqual(rememberedDenied.warnings.length, 1, "记住的自定义后缀先弹原生确认");
  assert.ok(rememberedDenied.warnings[0]!.message.includes("tool.xyz"), "确认框显示实际文件名");
  assert.strictEqual(rememberedDenied.warnings[0]!.options?.modal, true);
  assert.deepStrictEqual(rememberedDenied.external, [], "取消确认不启动外部程序");
  assert.strictEqual(rememberedDenied.localStats, 0, "确认前不访问本机文件");
  assert.deepStrictEqual(rememberedDenied.notifications, []);

  const rememberedApproved = await scenario({
    ...custom,
    openWith: "choose",
    settings: { ".xyz": "externalDefault" },
    onWarning: (_ctx, call) => call.items[0],
  });
  assert.strictEqual(rememberedApproved.warnings.length, 1);
  assert.deepStrictEqual(rememberedApproved.external, [{ path: rememberedApproved.absolutePath, mode: "default" }]);
  assert.strictEqual(rememberedApproved.localStats, 1);

  // Ctrl/Cmd default 无需已有记忆，但自定义后缀同样要原生确认。
  const ctrlDenied = await scenario({ ...custom, openWith: "default" });
  assert.strictEqual(ctrlDenied.warnings.length, 1);
  assert.deepStrictEqual(ctrlDenied.external, []);
  const ctrlApproved = await scenario({
    ...custom,
    openWith: "default",
    onWarning: (_ctx, call) => call.items[0],
  });
  assert.deepStrictEqual(ctrlApproved.external, [{ path: ctrlApproved.absolutePath, mode: "default" }]);

  // 内置文档类型不额外确认。
  const defaultType = await scenario({ name: "report.pdf", openWith: "default" });
  assert.strictEqual(defaultType.warnings.length, 0);

  // 确认期间移除类型 / 改成询问：确认后不继续校验、不启动。
  for (const action of [
    { type: "remove", extension: ".xyz" },
    { type: "set", extension: ".xyz", choice: "ask" },
  ]) {
    const changed = await scenario({
      ...custom,
      openWith: "choose",
      settings: { ".xyz": "externalDefault" },
      onWarning: async (ctx, call) => {
        await ctx.sendChange(action);
        return call.items[0];
      },
    });
    assert.strictEqual(changed.warnings.length, 1);
    assert.deepStrictEqual(changed.external, [], `确认期间偏好变更后不启动：${JSON.stringify(action)}`);
    assert.strictEqual(changed.localStats, 0, "确认期间偏好变更后不再访问本机文件");
    assert.deepStrictEqual(changed.notifications, []);
  }

  // Ctrl default 确认期间只要求清单仍启用；移除后不启动。
  const ctrlRemoved = await scenario({
    ...custom,
    openWith: "default",
    onWarning: async (ctx, call) => {
      await ctx.sendChange({ type: "remove", extension: ".xyz" });
      return call.items[0];
    },
  });
  assert.strictEqual(ctrlRemoved.warnings.length, 1);
  assert.deepStrictEqual(ctrlRemoved.external, []);
  assert.strictEqual(ctrlRemoved.localStats, 0);

  // 本机 stat 期间移除类型：不再启动。
  const removedDuringVerify = await scenario({
    ...custom,
    openWith: "choose",
    settings: { ".xyz": "externalDefault" },
    onWarning: (_ctx, call) => call.items[0],
    onLocalStat: async (ctx) => {
      await ctx.sendChange({ type: "remove", extension: ".xyz" });
    },
  });
  assert.strictEqual(removedDuringVerify.warnings.length, 1);
  assert.strictEqual(removedDuringVerify.localStats, 1, "已进入本机 stat");
  assert.deepStrictEqual(removedDuringVerify.external, [], "校验期间偏好移除后不启动");
  assert.deepStrictEqual(removedDuringVerify.notifications, []);

  // 远端 Ctrl/Cmd default 自定义后缀：本机程序不可用，先拒绝，不弹确认。
  const remoteCustom = await scenario({ ...custom, openWith: "default", remoteName: "ssh-remote" });
  assert.strictEqual(remoteCustom.warnings.length, 0, "远端不可用不先弹确认");
  assert.deepStrictEqual(remoteCustom.external, []);
  assert.deepStrictEqual(remoteCustom.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
}
console.log("fileOpenChoice: 自定义后缀系统默认确认（记忆 / Ctrl / 明选 / 确认期间移除 / 远端） ✓");

// 二进制产物与无后缀：Host 只接收 reveal；旧记忆、伪造帧和移除类型不能启动系统程序。
{
  for (const [name, settings] of [
    ["tool.EXE", { ".exe": "externalDefault" }],
    ["libnative.so.1.2", { ".so": "externalOther" }],
    ["installer.apk", undefined],
  ] as const) {
    const result = await scenario({ name, settings, openWith: "choose" });
    assert.deepStrictEqual(result.desktop, [{ path: result.absolutePath, action: "reveal" }]);
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.opened, []);
    assert.deepStrictEqual(result.prompts, [], "二进制默认无需询问");
    assert.strictEqual(result.localStats, 0, "文件管理器定位使用 Host 已确认的路径");
  }

  const mappedPath = join(tmpdir(), "dsh-chat-open-choice", "mapped app.EXE");
  for (const [name, extension, absolutePath] of [
    ["tool.exe", ".exe", undefined],
    ["tool", NO_FILE_EXTENSION, undefined],
    ["seemingly-safe.pdf", ".exe", mappedPath],
  ] as const) {
    for (const removedExtensions of [[], [extension]]) {
      const forced = await scenario({ name, absolutePath, openWith: "default", removedExtensions });
      assert.deepStrictEqual(forced.external, []);
      assert.deepStrictEqual(forced.desktop, []);
      assert.deepStrictEqual(forced.opened, []);
      assert.strictEqual(forced.localStats + forced.warnings.length, 0);
      assert.deepStrictEqual(forced.notifications.map((item) => item.kind), ["externalFileUnavailable"]);
    }
    const removed = await scenario({ name, absolutePath, openWith: "choose", removedExtensions: [extension] });
    assert.deepStrictEqual(removed.prompts, []);
    assert.deepStrictEqual(removed.desktop, []);
    assert.deepStrictEqual(removed.external, []);
    assert.strictEqual(removed.opened[0]!.scheme, "dsh-chat-world", "移除类型恢复普通 VS Code 流程");
  }

  for (const [name, extension] of [["tool.exe", ".exe"], ["tool", NO_FILE_EXTENSION]]) {
    const result = await scenario({
      name,
      openWith: "choose",
      settings: extension ? { [extension]: "ask" } : { [extension]: "externalOther" },
      onPrompt: async (ctx) => {
        const { requestId } = ctx.prompt!;
        for (const choice of ["externalDefault", "externalOther"]) {
          await ctx.sendChange({ type: "set", extension, choice });
          await ctx.sendDecision({ requestId, choice, remember: true });
        }
        await ctx.sendDecision({ requestId, choice: null, remember: false });
        return false;
      },
    });
    assert.strictEqual(result.prompt!.extension, extension);
    assert.deepStrictEqual(result.prompt!.choices, ["vscode", "vscodeReal", "revealFolder"]);
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.desktop, []);
    assert.deepStrictEqual(result.opened, []);
    assert.deepStrictEqual(result.settingsUpdates, [], "伪造偏好与选择均不写入");
  }

  for (const path of ["/Applications/Example.APP/Contents/..", "C:\\Apps\\Example.App\\.", "\\\\server\\share\\Test.app\\"]) {
    assert.deepStrictEqual(directoryDesktopTarget(path), { action: "reveal", bundleExtension: ".app" });
  }
  for (const path of ["/work/docs/.", "C:\\work\\docs\\sub\\..", "/work/a.app/Contents", "/"]) {
    assert.deepStrictEqual(directoryDesktopTarget(path), { action: "open" });
  }
  for (const path of ["relative", "//shared/example", "/work/name:app.app"]) {
    assert.strictEqual(directoryDesktopTarget(path).action, "reveal", "不确定目录类型时不交给关联程序");
  }
  const bundle = await scenario({ name: "Sample App.app", hostDirectory: true, openWith: "choose" });
  assert.deepStrictEqual(bundle.desktop, [{ path: bundle.absolutePath, action: "reveal" }], "目录形式的应用包也只定位");
  const forcedBundle = await scenario({ name: "Sample App.app", hostDirectory: true, openWith: "default", removedExtensions: [".app"] });
  assert.deepStrictEqual(forcedBundle.desktop, [{ path: forcedBundle.absolutePath, action: "reveal" }]);
  assert.deepStrictEqual(forcedBundle.external, []);

  const askBundle = { name: "Sample.app", hostDirectory: true, openWith: "choose", settings: { ".app": "ask" } } as const;
  for (const choice of ["vscode", "vscodeReal"] as const) {
    const saved = await scenario({ ...askBundle, settings: { ".app": choice } });
    assert.deepStrictEqual(saved.desktop, [{ path: saved.absolutePath, action: "reveal" }]);
    assert.deepStrictEqual(saved.opened, [], "普通文件的 VS Code 偏好不适用于目录包");
    assert.deepStrictEqual(saved.settingsUpdates, []);
  }
  const cancelled = await scenario({ ...askBundle, choice: "cancel" });
  assert.deepStrictEqual(cancelled.prompt?.choices, ["revealFolder"]);
  assert.deepStrictEqual(cancelled.desktop, []);
  assert.deepStrictEqual(cancelled.settingsUpdates, []);
  const located = await scenario({ ...askBundle, lineSuffix: 3, choice: "revealFolder", remember: true });
  assert.deepStrictEqual(located.desktop, [{ path: located.absolutePath, action: "reveal" }]);
  assert.strictEqual(located.settingsUpdates.length, 1);
  for (const hostDesktopResult of [undefined, null, true, [], {}, { opened: false }, { opened: 1 }, { opened: "true" }]) {
    for (const target of [askBundle, { name: "README", openWith: "choose" } as const]) {
      const failed = await scenario({ ...target, choice: "revealFolder", remember: true, hostDesktopResult });
      assert.deepStrictEqual(failed.desktop, [{ path: failed.absolutePath, action: "reveal" }]);
      assert.deepStrictEqual(failed.notifications.map(({ kind }) => kind), ["hostOpenUnavailable"]);
      assert.deepStrictEqual(failed.settingsUpdates, []);
      assert.deepStrictEqual(failed.informationMessages, []);
    }
  }

  for (const options of [{}, { hostCanOpen: false }, { hostDesktopFails: true }]) {
    const result = await scenario({ name: "README", openWith: "choose", choice: "revealFolder", remember: true, ...options });
    const successful = !(options.hostCanOpen === false || options.hostDesktopFails);
    assert.strictEqual(result.desktop.length, options.hostCanOpen === false ? 0 : 1);
    assert.strictEqual(result.settingsUpdates.length, successful ? 1 : 0, "文件管理器成功后才能记住选择");
    assert.deepStrictEqual(result.notifications.map((item) => item.kind), successful ? [] : ["hostOpenUnavailable"]);
    assert.deepStrictEqual(result.external, []);
    assert.deepStrictEqual(result.opened, []);
    if (successful) {
      assert.deepStrictEqual(result.settingsUpdates[0]!.value, {
        added: [], removed: [], choices: { [NO_FILE_EXTENSION]: "revealFolder" }, openRealFileOnClick: false,
      });
    }
  }
}
console.log("fileOpenChoice: 二进制与无后缀文件的默认方式、Host 定位及外部启动禁用 ✓");

// 大写 / 混合大小写实际文件名：默认类型命中，提示与记忆键用规范扩展名并复用同一记忆。
{
  const name = "Quarterly Report.PptX";
  const chosen = await scenario({ name, openWith: "choose", choice: "vscode", remember: true });
  assert.strictEqual(chosen.prompts.length, 1);
  assert.strictEqual(chosen.prompt!.absolutePath, chosen.absolutePath, "提示保留实际文件名大小写与完整路径");
  assert.strictEqual(chosen.prompt!.extension, ".pptx", "提示扩展名规范为小写");
  assert.deepStrictEqual(chosen.settingsUpdates, [
    {
      key: "fileOpenPreference",
      value: { added: [], removed: [], choices: { ".pptx": "vscode" }, openRealFileOnClick: false },
    },
  ], "记忆键是规范扩展名");
  assert.strictEqual(chosen.opened[0]!.scheme, "dsh-chat-world");

  const remembered = await scenario({ name, openWith: "choose", settings: { ".pptx": "vscode" } });
  assert.strictEqual(remembered.prompts.length, 0, "大写实际文件名复用规范键下的记忆");
  assert.strictEqual(remembered.opened[0]!.scheme, "dsh-chat-world");
  assert.deepStrictEqual(remembered.settingsUpdates, []);
}
console.log("fileOpenChoice: 实际文件名大小写匹配 / 规范记忆键 ✓");
