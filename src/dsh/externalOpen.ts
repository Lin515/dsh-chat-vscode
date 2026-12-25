/**
 * 「用系统程序打开文件链接」的纯判据与启动命令。
 *
 * 哪些扩展名提供打开方式选择由 `src/shared/fileOpen.ts` 统一裁决（界面与宿主同一份）；
 * 本文件只负责宿主侧的打开意图、路径形状门禁，以及各平台实际的启动命令。
 *
 * 本文件不碰 `vscode`、不启动进程：可在离线测试里直接断言。
 */
import { fileOpenExtension, type FileOpenChoice } from "../shared/fileOpen";
import { isRecord } from "../shared/jsonValue";

/** 系统外部打开方式：默认关联程序 / 系统「打开方式」对话框。 */
export type ExternalOpenMode = "default" | "other";

/**
 * Windows 子进程用来接收待打开路径的环境变量名。
 *
 * 路径不拼进 PowerShell 命令文本：以环境变量的形式原样交给子进程，避免引号、Unicode
 * 与 `$` / 反引号等字符在命令行内插时被重新解释。
 */
export const EXTERNAL_OPEN_PATH_ENV = "DSH_CHAT_EXTERNAL_OPEN_PATH";

/**
 * 外部程序打开前必须拒绝的路径形状（`shared/fileOpen.ts` 已处理叶名冒号）。
 *
 * - `unc`：`\\server\share` 与 `//server/share` 都算（Windows 与 POSIX 写法），
 *   在访问本机文件系统之前拦截，避免把网络共享上的同名文件当成「本机原件」；
 * - `drive-colon`：Windows 盘符路径中盘符之后还出现冒号（目录或文件名的备用数据流）。
 *
 * VS Code 真实文件档不使用这条门禁：它沿用原来的路径形态与逐字节校验规则。
 */
export type ExternalPathRejection = "unc" | "drive-colon";

export function externalPathRejection(path: string): ExternalPathRejection | undefined {
  if (/^(?:\\\\|\/\/)/u.test(path)) return "unc";
  if (/^[A-Za-z]:[/\\]/u.test(path) && path.indexOf(":", 2) !== -1) return "drive-colon";
  return undefined;
}

/**
 * 当前环境可用的选项顺序；`vscode` 永远在前（VS Code 按本次点击意图打开只读预览或真实文件）。
 *
 * 「用其他程序打开」依赖 Windows 的 OpenAs 动词，目前只在 win32 提供；
 * 远端窗口（`remote === true`）本机程序无法打开远端原件，只提供 `vscode`。
 */
export function fileOpenChoices(
  platform: NodeJS.Platform = process.platform,
  remote = false,
): FileOpenChoice[] {
  if (remote) return ["vscode"];
  return platform === "win32"
    ? ["vscode", "externalDefault", "externalOther"]
    : ["vscode", "externalDefault"];
}

function isRememberedChoice(value: unknown): value is FileOpenChoice {
  return value === "vscode" || value === "externalDefault" || value === "externalOther";
}

/**
 * 从设置对象读取「记住的打开方式」：只认 `dshChat.fileOpenChoices` 里当前扩展名对应的合法值。
 *
 * 设置形状异常、值不是三个合法选项之一、或文件不在 `shared/fileOpen` 清单内时返回
 * undefined，调用方回到选择器（坏设置不能让打开链路失效）。
 */
export function rememberedFileOpenChoice(
  settings: unknown,
  path: string,
): FileOpenChoice | undefined {
  const extension = fileOpenExtension(path);
  if (extension === undefined) return undefined;
  if (!isRecord(settings)) return undefined;
  const value = settings[extension];
  return isRememberedChoice(value) ? value : undefined;
}

/**
 * 生成记住 `choice` 之后的新设置对象（保留其它扩展名与用户手写的其它键）。
 *
 * 只做浅拷贝；不修改入参。文件不在清单内或 choice 非法时返回 undefined（不写设置）。
 */
export function rememberFileOpenChoice(
  settings: unknown,
  path: string,
  choice: FileOpenChoice,
): Record<string, unknown> | undefined {
  const extension = fileOpenExtension(path);
  if (extension === undefined || !isRememberedChoice(choice)) return undefined;
  const base = isRecord(settings) ? { ...settings } : {};
  base[extension] = choice;
  return base;
}

/**
 * 一次外部启动要执行的命令（不经过 shell 拼接）。
 *
 * Windows 默认程序把待开路径只放在子进程环境 `env` 里；其他平台与 Windows 的
 * 「打开方式」作为独立参数传给启动器。
 */
export interface ExternalOpenCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * 构造用系统程序打开一条本地文件的命令。
 *
 * - Windows 默认程序用 PowerShell `Start-Process -FilePath $env:…`：命令文本固定，不含路径；
 *   原始 Unicode 路径只经返回对象的 `env` 交给子进程，不做命令行内插或 URL 编码。
 *   `-ErrorAction Stop` 让失败变成非零退出码，调用方能给用户明确提示。
 * - Windows「打开方式」用 `rundll32.exe shell32.dll,OpenAs_RunDLL <路径>`，路径作为独立参数。
 *   不用 ShellExecute 的 `OpenAs` 动词：该动词只对没有关联的扩展名存在，已关联的类型
 *   （本清单里的 Office / HTML / PDF / EPUB 通常都有）会直接返回 ERROR_NO_ASSOCIATION，
 *   根本不弹选择器。rundll32 会一直运行到用户选完或关闭对话框，随后以 0 退出（取消不算失败）。
 * - macOS 用 `open <path>`，Linux 用 `xdg-open <path>`；只有默认程序一档。
 *
 * 调用方必须只传已经过本机存在性与内容一致性校验的绝对路径。
 */
export function buildExternalOpenCommand(
  platform: NodeJS.Platform,
  path: string,
  mode: ExternalOpenMode,
): ExternalOpenCommand | undefined {
  if (platform === "win32") {
    if (mode === "other") {
      return {
        file: "rundll32.exe",
        args: ["shell32.dll,OpenAs_RunDLL", path],
      };
    }
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Start-Process -FilePath $env:${EXTERNAL_OPEN_PATH_ENV} -ErrorAction Stop`,
      ],
      env: { [EXTERNAL_OPEN_PATH_ENV]: path },
    };
  }
  if (mode === "other") return undefined;
  return platform === "darwin"
    ? { file: "open", args: [path] }
    : { file: "xdg-open", args: [path] };
}

/**
 * 组装启动外部程序时的进程选项。
 *
 * Node 在显式传入 `env` 时会让子进程只拿到这一份环境（不再自动继承）；所以这里必须以
 * 父进程环境为底再叠加命令需要的变量，不能把父环境（PATH 等）丢掉。固定关闭 shell：
 * 路径要么走环境变量，要么作为独立参数，不经过命令解释器。
 */
export function externalOpenSpawnOptions(
  command: ExternalOpenCommand,
  parentEnv: NodeJS.ProcessEnv = process.env,
): { readonly env: NodeJS.ProcessEnv; readonly shell: false } {
  return {
    env: { ...parentEnv, ...command.env },
    shell: false,
  };
}
