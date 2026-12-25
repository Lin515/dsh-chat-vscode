/**
 * 正文文件链接可提供「选择打开方式」的本地文件类型与用户偏好。
 *
 * 纯字符串判据，界面与宿主共用同一份（不碰文件系统）：
 * - 界面据此决定正文入口的 Ctrl/Cmd 档（清单内直接用系统默认程序打开原件）与悬停说明；
 * - 宿主按最终解析并 stat 的路径再验一次，决定是否弹出打开方式选择。
 *
 * 默认清单是原 16 种 Office / WPS 文档，另加 HTML 家族、PDF 与 EPUB。用户可以在特殊配置
 * 中增删类型（`FileOpenPreference.extensions` 是启用后的完整清单），并记住每个类型的方式
 * （`choices`）。`?` 与 `#` 均视为文件名字符，不做查询串或片段剥离：以字面文件名的末尾
 * 扩展名为准。
 */
export const FILE_OPEN_EXTENSIONS: readonly string[] = Object.freeze([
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
 * - `externalDefault` / `externalOther`：系统默认程序 / 其他程序。
 *
 * 选择与记忆独立于 `real`、普通单击配置及 Alt，不记录本次点击是否请求可编辑原件。
 */
export type FileOpenChoice = "vscode" | "vscodeReal" | "externalDefault" | "externalOther";

/** 四种合法打开方式（顺序即平台能力判定的基础顺序）。 */
export const FILE_OPEN_CHOICES: readonly FileOpenChoice[] = Object.freeze([
  "vscode",
  "vscodeReal",
  "externalDefault",
  "externalOther",
]);

/** 未知值收窄为合法的打开方式。 */
export function isFileOpenChoice(value: unknown): value is FileOpenChoice {
  return value === "vscode" ||
    value === "vscodeReal" ||
    value === "externalDefault" ||
    value === "externalOther";
}

/**
 * 当前启用并记住的文件打开偏好（宿主下发给界面的权威形态）。
 *
 * - `extensions`：当前启用的完整清单，规范扩展名（带前导点、小写）；默认 22 项在前，
 *   自定义新增项按添加顺序追加；
 * - `choices`：只含已记住方式的类型，缺省即「每次询问」。可以包含当前平台 / 远端
 *   不支持的方式（例如非 Windows 上的 `externalOther`）：界面保留显示，宿主实际按
 *   未记忆处理，不删除偏好；
 * - `available`：当前平台 / 远端实际可用的方式，宿主按实际环境现算；`vscode` 与
 *   `vscodeReal` 始终在列，外部方式再按平台与远端能力附加；
 * - `openRealFileOnClick`：普通单击能直接打开文件的入口是否默认打开本机原件（缺省 false，
 *   即只读副本）；只影响 VS Code 档，对清单内的特殊文件类型没有作用。
 */
export interface FileOpenPreference {
  readonly extensions: readonly string[];
  readonly choices: Readonly<Record<string, FileOpenChoice>>;
  readonly available: readonly FileOpenChoice[];
  readonly openRealFileOnClick: boolean;
}

/**
 * 初始占位偏好：默认 22 种类型、没有已记住方式、只声明所有平台都可用的两种 VS Code 方式。
 *
 * 宿主在 `ready` 与打开特殊配置面板时都会下发带真实 `available` 的
 * `fileOpen/preference` 帧；这里只是界面收到首帧前的安全初值，不代表当前平台能力。
 */
export const DEFAULT_FILE_OPEN_PREFERENCE: FileOpenPreference = Object.freeze({
  extensions: FILE_OPEN_EXTENSIONS,
  choices: Object.freeze({}),
  available: Object.freeze(["vscode", "vscodeReal"] as FileOpenChoice[]),
  openRealFileOnClick: false,
});

/**
 * 特殊配置里对文件打开偏好的一次动作。
 *
 * - `add` / `remove`：把扩展名加入 / 移出启用清单（`remove` 同时清掉该类型的记忆）；
 * - `set`：设置该类型的记忆方式；`"ask"` 即删掉记忆、恢复每次询问；
 * - `setOpenRealFileOnClick`：设置普通单击直接打开文件的入口是否默认打开本机原件；
 * - `reset`：恢复默认 22 项并清空全部记忆。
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
 * 与控制符等一律拒绝。非字符串、空串与非法值返回 undefined。
 *
 * 成功返回的规范值再次规范化保持不变。
 */
export function normalizeFileExtension(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return normalizeFileExtensionBody(trimmed.startsWith(".") ? trimmed.slice(1) : trimmed);
}

/** 这个规范扩展名是否属于默认的 22 种类型。 */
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

/**
 * 这个路径的**字面文件名**对应的启用清单内扩展名（小写、带前导点）；不在清单内返回
 * undefined。
 *
 * 只看最后一段文件名最后一个点之后的部分，大小写不敏感。以下都不算清单内文件：
 * - 没有扩展名，或整个文件名只有扩展名（`.pdf`、`..pdf`）；
 * - 末尾带点或空白（Win32 会剥掉这些，`report.pdf ` 可能被当成 `report.pdf`）；
 * - 文件名含冒号（Win32 的备用数据流 `report.pdf:hidden`，或盘符相对写法）；
 * - 扩展名后还有 `?` / `#` 及其后内容。
 *
 * 路径末扩展名与用户输入、清单项共用 {@link normalizeFileExtension} 的同一内核，大小写
 * 不敏感，也不要求 `extensions` 已规范化（`[".PDF"]`、`[" PDF "]` 同样命中 `report.pdf`）。
 * `extensions` 缺省为默认 22 项；特殊配置启用自定义类型后，界面与宿主都传入当前
 * `FileOpenPreference.extensions`；显式传空数组时任何路径都不命中。清单的规范化集合按数组
 * 引用缓存（同一 readonly 数组只规范化一次，调用方不要原地修改），不逐次重算。
 *
 * 相对 / 绝对路径、正反斜杠分隔符均可；不会解析 URL。界面、宿主与「记住打开方式」
 * 共用这一份规范扩展名。
 */
export function fileOpenExtension(
  path: string,
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
): string | undefined {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(separator + 1);
  if (name.length === 0 || name.includes(":")) return undefined;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  if (!/[^\s.]/u.test(name.slice(0, dot))) return undefined;
  const extension = normalizeFileExtensionBody(name.slice(dot + 1));
  if (extension === undefined) return undefined;
  return fileOpenExtensionSet(extensions).has(extension) ? extension : undefined;
}

/** 这个路径的**字面文件名**是否以启用清单内的扩展名结尾。 */
export function offersOpenChoice(
  path: string,
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
): boolean {
  return fileOpenExtension(path, extensions) !== undefined;
}
