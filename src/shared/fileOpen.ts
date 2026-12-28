/**
 * 正文文件链接可提供「选择打开方式」的本地文件类型与用户偏好。
 *
 * 纯字符串判据，界面与宿主共用同一份（不碰文件系统）：
 * 文档、二进制产物和无后缀类型都可从默认清单中移除。是否允许交给外部应用则是独立的
 * 安全限制：界面与宿主共用判据，宿主按最终解析并 stat 的路径再次核验。
 */
export const NO_FILE_EXTENSION = "";

/** 常见可执行文件、库、应用包、安装包与二进制模块。 */
export const BINARY_FILE_OPEN_EXTENSIONS: readonly string[] = Object.freeze([
  ".exe", ".dll", ".com", ".scr", ".sys", ".cpl", ".msi", ".msp", ".msix", ".msixbundle", ".appx", ".appxbundle",
  ".so", ".elf", ".bin", ".run", ".appimage", ".deb", ".rpm",
  ".app", ".appex", ".bundle", ".framework", ".plugin", ".kext", ".dylib", ".dmg", ".pkg", ".mpkg",
  ".apk", ".aab", ".ipa", ".jar", ".class", ".wasm", ".node", ".pyd", ".o", ".obj", ".a", ".lib",
]);

const BINARY_FILE_OPEN_EXTENSION_SET = new Set(BINARY_FILE_OPEN_EXTENSIONS);

export function isBinaryFileOpenExtension(extension: string): boolean {
  return BINARY_FILE_OPEN_EXTENSION_SET.has(extension);
}

export const FILE_OPEN_EXTENSIONS: readonly string[] = Object.freeze([
  NO_FILE_EXTENSION,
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
  ".html",
  ".htm",
  ".xhtml",
  ".shtml",
  ".pdf",
  ".epub",
  ...BINARY_FILE_OPEN_EXTENSIONS,
]);

const FILE_OPEN_EXTENSION_SET = new Set(FILE_OPEN_EXTENSIONS);

/** 扩展名去掉前导点后的合法字符集：首字符字母或数字，其后允许字母、数字、`_`、`+`、`-`。 */
const FILE_EXTENSION_BODY = /^[\p{L}\p{N}][\p{L}\p{N}_+-]*$/u;

/** 传入清单引用 → 规范扩展名集合；同一 readonly 数组只规范化一次，调用方不要原地修改。 */
const FILE_OPEN_EXTENSION_SETS = new WeakMap<readonly string[], ReadonlySet<string>>();

/** 正文文件链接的打开方式轴：选择程序 / 直接交给系统默认程序。 */
export type OpenWith = "choose" | "default";

/**
 * 按文件类型记住的打开方式。
 *
 * - `vscode`：VS Code 只读副本（沿用旧值，固定只读）；
 * - `vscodeReal`：VS Code 本机原件；
 * - `externalDefault` / `externalOther`：系统默认程序 / 其他程序；
 * - `revealFolder`：由 DSH Host 在系统文件管理器中定位，不启动目标文件。
 *
 * 选择与记忆独立于 `real`、普通单击配置及 Alt，不记录本次点击是否请求可编辑原件。
 */
export type FileOpenChoice = "vscode" | "vscodeReal" | "externalDefault" | "externalOther" | "revealFolder";

/** 所有合法打开方式。 */
export const FILE_OPEN_CHOICES: readonly FileOpenChoice[] = Object.freeze([
  "vscode",
  "vscodeReal",
  "externalDefault",
  "externalOther",
  "revealFolder",
]);

/** 未知值收窄为合法的打开方式。 */
export function isFileOpenChoice(value: unknown): value is FileOpenChoice {
  return value === "vscode" ||
    value === "vscodeReal" ||
    value === "externalDefault" ||
    value === "externalOther" ||
    value === "revealFolder";
}

/** 无法识别后缀的路径也不交给外部应用；不依赖用户启用了哪些类型。 */
export function allowsExternalFileApplication(extension: string | undefined): boolean {
  return extension !== undefined && extension !== NO_FILE_EXTENSION && !isBinaryFileOpenExtension(extension);
}

export function isFileOpenChoiceAllowed(extension: string, choice: FileOpenChoice): boolean {
  return (choice !== "externalDefault" && choice !== "externalOther") || allowsExternalFileApplication(extension);
}

export const DEFAULT_FILE_OPEN_CHOICES: Readonly<Partial<Record<string, FileOpenChoice>>> = Object.freeze(
  Object.fromEntries<FileOpenChoice>(BINARY_FILE_OPEN_EXTENSIONS.map((extension) => [extension, "revealFolder"])),
);

/**
 * 当前启用并记住的文件打开偏好（宿主下发给界面的权威形态）。
 *
 * - `extensions`：当前启用的完整清单（小写、带前导点，空串表示无后缀）；
 * - `choices`：启用类型的默认或已记住方式，缺省即「每次询问」。可以包含当前平台 / 远端
 *   不支持的方式（例如非 Windows 上的 `externalOther`）：界面保留显示，宿主实际按
 *   未记忆处理，不删除偏好；
 * - `available`：当前环境可用的方式，未按文件类型过滤；
 * - `openRealFileOnClick`：普通单击能直接打开文件的入口是否默认打开本机原件（缺省 false，
 *   即只读副本）；只影响 VS Code 档，对清单内的特殊文件类型没有作用。
 */
export interface FileOpenPreference {
  readonly extensions: readonly string[];
  readonly choices: Readonly<Partial<Record<string, FileOpenChoice>>>;
  readonly available: readonly FileOpenChoice[];
  readonly openRealFileOnClick: boolean;
}

/** 宿主打开与界面悬停共用：未启用、未记住或当前不可用时不采用已存方式。 */
export function effectiveFileOpenChoice(
  preference: FileOpenPreference,
  extension: string,
): FileOpenChoice | undefined {
  if (!preference.extensions.includes(extension)) return undefined;
  const choice = preference.choices[extension];
  if (choice === undefined || !isFileOpenChoiceAllowed(extension, choice) || !preference.available.includes(choice)) {
    return undefined;
  }
  return choice;
}

/**
 * 初始占位偏好：只声明所有平台都可用的 VS Code 方式与 Host 文件管理器动作。
 *
 * 宿主在 `ready` 与打开特殊配置面板时都会下发带真实 `available` 的
 * `fileOpen/preference` 帧；这里只是界面收到首帧前的安全初值，不代表当前平台能力。
 */
export const DEFAULT_FILE_OPEN_PREFERENCE: FileOpenPreference = Object.freeze({
  extensions: FILE_OPEN_EXTENSIONS,
  choices: DEFAULT_FILE_OPEN_CHOICES,
  available: Object.freeze(["vscode", "vscodeReal", "revealFolder"] as FileOpenChoice[]),
  openRealFileOnClick: false,
});

/**
 * 特殊配置里对文件打开偏好的一次动作。
 *
 * - `add` / `remove`：把扩展名加入 / 移出启用清单（`remove` 同时清掉该类型的记忆）；
 * - `set`：设置该类型的记忆方式；`"ask"` 覆盖默认值，改为每次询问；
 * - `setOpenRealFileOnClick`：设置普通单击直接打开文件的入口是否默认打开本机原件；
 * - `reset`：恢复默认项和默认方式。
 *
 * 扩展名由宿主经 {@link normalizeFileExtension} 统一规范化；对未启用类型 `set`、对已启用
 * 类型 `add` 等无变化动作不会落盘。
 */
export type FileOpenPreferenceAction =
  | { type: "add" | "remove"; extension: string }
  | { type: "set"; extension: string; choice: FileOpenChoice | "ask" }
  | { type: "setOpenRealFileOnClick"; value: boolean }
  | { type: "reset" };

/**
 * 扩展名规范化的唯一内核：把已去掉前导点的字母体先转小写、再校验，成功结果必是固定点。
 * `"İ"` 小写后是 `i` 加组合点（U+0307），校验不通过而被拒绝，不产出再次规范化会失败的 `".i̇"`。
 */
function normalizeFileExtensionBody(body: string): string | undefined {
  if (body.length === 0) return undefined;
  const lower = body.toLowerCase();
  if (!FILE_EXTENSION_BODY.test(lower)) return undefined;
  return `.${lower}`;
}

/**
 * 把用户输入 / 设置键规范成单个文件扩展名（带前导点、小写）。
 *
 * 允许省略前导点、首尾空白与大小写差异（`" PDF "` → `".pdf"`、`"7z"` → `".7z"`）。
 * 只接受单后缀：点之后只能由 Unicode 字母、数字与 `_`、`+`、`-` 组成，且首字符必须是
 * 字母或数字。路径分隔符、冒号、额外的点（含 `..` / `tar.gz`）、空白、通配符、`?`、`#`
 * 与控制符等一律拒绝。空白输入返回空串（无后缀）；非字符串与非法值返回 undefined。
 *
 * 成功返回的规范值再次规范化保持不变。
 */
export function normalizeFileExtension(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return NO_FILE_EXTENSION;
  return normalizeFileExtensionBody(trimmed.startsWith(".") ? trimmed.slice(1) : trimmed);
}

/** 这个规范扩展名是否属于默认类型。 */
export function isDefaultFileOpenExtension(extension: string): boolean {
  return FILE_OPEN_EXTENSION_SET.has(extension);
}

/** 默认清单复用预建 Set，其它清单按引用缓存规范化结果。 */
function fileOpenExtensionSet(extensions: readonly string[]): ReadonlySet<string> {
  if (extensions === FILE_OPEN_EXTENSIONS) return FILE_OPEN_EXTENSION_SET;
  const cached = FILE_OPEN_EXTENSION_SETS.get(extensions);
  if (cached !== undefined) return cached;
  const set = new Set<string>();
  for (const raw of extensions) {
    const extension = normalizeFileExtension(raw);
    if (extension !== undefined) set.add(extension);
  }
  FILE_OPEN_EXTENSION_SETS.set(extensions, set);
  return set;
}

/**
 * 一次选择所需的目标说明与可用动作。
 *
 * `absolutePath` 是宿主最终 stat 确认的完整绝对路径，界面原样完整展示（不截成 basename、
 * 不省略）；选择结果只回传 `requestId` / `choice` / `remember`，界面不回传路径。
 */
export interface FileOpenPrompt {
  readonly requestId: number;
  readonly absolutePath: string;
  readonly extension: string;
  readonly choices: readonly FileOpenChoice[];
}

/** 字面文件名的规范后缀。前导点不算后缀，版本化共享库仍归为 .so；不解析 URL。 */
export function filePathExtension(path: string): string | undefined {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(separator + 1);
  // Win32 会折叠末尾的点 / 空白。拒绝这样的拼写，不把它交给系统应用。
  if (!name || name.includes(":") || /[.\s]$/u.test(name)) return undefined;
  const stem = name.replace(/^\.+/u, "");
  if (/[^\s.]\.so(?:\.\d+)+$/iu.test(stem)) return ".so";
  const dot = stem.lastIndexOf(".");
  if (dot < 0) return NO_FILE_EXTENSION;
  if (!/[^\s.]/u.test(stem.slice(0, dot))) return undefined;
  return normalizeFileExtensionBody(stem.slice(dot + 1));
}

/** 在启用清单中按字面文件名匹配；无后缀返回空串，未命中返回 undefined。 */
export function fileOpenExtension(
  path: string,
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
): string | undefined {
  const extension = filePathExtension(path);
  return extension !== undefined && fileOpenExtensionSet(extensions).has(extension) ? extension : undefined;
}

/** 这个路径的**字面文件名**是否以启用清单内的扩展名结尾。 */
export function offersOpenChoice(
  path: string,
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
): boolean {
  return fileOpenExtension(path, extensions) !== undefined;
}
