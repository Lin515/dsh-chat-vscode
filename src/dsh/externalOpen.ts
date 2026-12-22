/**
 * 「用系统程序打开文件链接」的纯判据与启动命令。
 *
 * 只处理 **Office / WPS 文档** 的正文链接：这些文件在 VS Code 里通常只能落到占位页，
 * 交给与文件类型关联的桌面程序（本机是 WPS）更有用。普通文本、代码、图片、PDF 等
 * 不走这里，仍保持 VS Code 自己的打开/预览行为。
 *
 * 本文件不碰 `vscode`、不启动进程：可在离线测试里直接断言。
 */
import { extname } from "node:path";

/** 正文链接单击时提供「在 VS Code / 系统默认程序 / 其他程序」三选的扩展名。 */
export const OFFICE_LINK_EXTENSIONS: readonly string[] = [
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

const OFFICE_LINK_EXTENSION_SET = new Set(OFFICE_LINK_EXTENSIONS);

/** 打开的三种选择。 */
export type FileOpenChoice = "vscode" | "externalDefault" | "externalOther";

/** 系统外部打开方式：默认关联程序 / 系统「打开方式」对话框。 */
export type ExternalOpenMode = "default" | "other";

/**
 * 这个文件是否应该弹出打开方式选择。
 *
 * 只看最终解析出的文件名扩展名（大小写不敏感）；没有扩展名或不是 Office 文档时返回 false。
 * `foo.pptx.txt` 的扩展名是 `.txt`，不会被误判成演示文稿。
 */
export function offersOpenChoice(path: string): boolean {
  return OFFICE_LINK_EXTENSION_SET.has(extname(path).toLowerCase());
}

/**
 * 当前平台可用的选项顺序；`vscode` 永远在前（回车默认值仍是编辑器只读打开）。
 *
 * 「用其他程序打开」依赖 Windows 的 OpenAs 动词，目前只在 win32 提供。
 */
export function fileOpenChoices(platform: NodeJS.Platform = process.platform): FileOpenChoice[] {
  return platform === "win32"
    ? ["vscode", "externalDefault", "externalOther"]
    : ["vscode", "externalDefault"];
}

/** 一次外部启动要执行的命令（不经过 shell 拼接；路径作为独立参数或已按平台转义）。 */
export interface ExternalOpenCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/**
 * 构造用系统程序打开一条本地文件的命令。
 *
 * - Windows 用 PowerShell `Start-Process -FilePath`：原样接收 Unicode 路径，不走 URL
 *   编码；`-ErrorAction Stop` 让失败变成非零退出码，调用方能给用户明确提示。
 *   `other` 额外带 `-Verb OpenAs`，弹出系统「打开方式」对话框让用户挑具体程序。
 * - macOS 用 `open <path>`，Linux 用 `xdg-open <path>`；只有默认程序一档。
 *
 * 路径用 PowerShell 单引号字面量并转义内部单引号（`'` → `''`），不把文件名当代码执行。
 * 调用方必须只传已经过本机存在性与内容一致性校验的绝对路径。
 */
export function buildExternalOpenCommand(
  platform: NodeJS.Platform,
  path: string,
  mode: ExternalOpenMode,
): ExternalOpenCommand | undefined {
  if (platform === "win32") {
    const quoted = `'${path.replace(/'/g, "''")}'`;
    const verb = mode === "other" ? " -Verb OpenAs" : "";
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Start-Process -FilePath ${quoted}${verb} -ErrorAction Stop`,
      ],
    };
  }
  if (mode === "other") return undefined;
  return platform === "darwin"
    ? { file: "open", args: [path] }
    : { file: "xdg-open", args: [path] };
}
