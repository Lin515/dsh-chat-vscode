/**
 * 正文文件链接可提供「选择打开方式」的本地文件类型。
 *
 * 纯字符串判据，界面与宿主共用同一份（不碰文件系统）：
 * - 界面据此决定正文入口的 Ctrl/Cmd 档（清单内直接用系统默认程序打开原件）与悬停说明；
 * - 宿主按最终解析并 stat 的路径再验一次，决定是否弹出打开方式选择。
 *
 * 只认原 16 种 Office / WPS 文档，另加 HTML 家族、PDF 与 EPUB。`?` 与 `#` 均视为
 * 文件名字符，不做查询串或片段剥离：以字面文件名的末尾扩展名为准。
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

/** 正文文件链接的打开方式轴：选择程序 / 直接交给系统默认程序。 */
export type OpenWith = "choose" | "default";

/** 只记住程序，不记住本次是否请求可编辑原件。 */
export type FileOpenChoice = "vscode" | "externalDefault" | "externalOther";

/** 路径、绑定和可用动作由宿主持有，界面仅展示本次选择所需的内容。 */
export interface FileOpenPrompt {
  readonly requestId: number;
  readonly fileName: string;
  readonly extension: string;
  readonly real: boolean;
  readonly choices: readonly FileOpenChoice[];
}

/**
 * 这个路径的**字面文件名**对应的清单内扩展名（小写、带前导点）；不在清单内返回
 * undefined。
 *
 * 只看最后一段文件名最后一个点之后的部分，大小写不敏感。以下都不算清单内文件：
 * - 没有扩展名，或整个文件名只有扩展名（`.pdf`、`..pdf`）；
 * - 末尾带点或空白（Win32 会剥掉这些，`report.pdf ` 可能被当成 `report.pdf`）；
 * - 文件名含冒号（Win32 的备用数据流 `report.pdf:hidden`，或盘符相对写法）；
 * - 扩展名后还有 `?` / `#` 及其后内容。
 *
 * 相对 / 绝对路径、正反斜杠分隔符均可；不会解析 URL。界面、宿主与「记住打开方式」
 * 设置键共用这一份规范扩展名。
 */
export function fileOpenExtension(path: string): string | undefined {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const name = path.slice(separator + 1);
  if (name.length === 0 || name.includes(":")) return undefined;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  if (!/[^\s.]/u.test(name.slice(0, dot))) return undefined;
  const extension = name.slice(dot).toLowerCase();
  return FILE_OPEN_EXTENSION_SET.has(extension) ? extension : undefined;
}

/** 这个路径的**字面文件名**是否以清单内的扩展名结尾。 */
export function offersOpenChoice(path: string): boolean {
  return fileOpenExtension(path) !== undefined;
}
