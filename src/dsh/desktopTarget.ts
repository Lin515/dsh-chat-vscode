/**
 * 桌面端**启动目标**的解析（macOS 应用包 / 安装版应用名 / 可执行文件）。
 *
 * `dshChat.desktopExecutable` 在 macOS 上接受三种写法：
 * 1. 可执行文件路径（原有写法，如 `.../DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness`）；
 * 2. `.app` 应用包路径（安装到任意目录：`/Applications/DeepSeek Harness.app`）；
 * 3. 应用包名（只写 `DeepSeek Harness` 或 `DeepSeek Harness.app`）：在 `/Applications` 与
 *    `~/Applications` 里找安装好的应用包（DMG 安装版的默认落点）。
 *
 * 后两种解析到包内 `Contents/MacOS/<CFBundleExecutable>`：启动、退出码跟踪、干净环境与
 * 日志捕获仍是对这个真实可执行文件做的（`supervisorManager.ts` 的 `launchDesktop`），
 * 所以不能把 `.app` 目录直接交给 `spawn`。
 *
 * 认人收窄仍拿配置原文做包含比较（`desktopSession.ts`）：`.app` 路径与应用包名都出现在
 * 宿主子进程的命令行里（命令行就是包内可执行文件路径），不必另算匹配文本。代价是只写
 * 应用名时无法区分另一份同名应用；需要区分时写完整的 `.app` 路径。
 *
 * 非 macOS 原样返回：`.app` 只属于 macOS，不改变 Windows / Linux 的可执行文件语义。
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix } from "node:path";

/** 文件系统探测（可注入，离线断言不必造真实的应用包）。 */
export interface DesktopPathProbe {
  isFile(path: string): boolean;
  isDirectory(path: string): boolean;
  readText(path: string): string | undefined;
}

/** `resolveDesktopExecutable` 的可注入项（平台、主目录与文件系统）。 */
export interface ResolveDesktopExecutableOptions {
  platform?: NodeJS.Platform;
  home?: string;
  probe?: DesktopPathProbe;
}

const nodePathProbe: DesktopPathProbe = {
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  isDirectory(path) {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  readText(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};

/**
 * 从 `Info.plist` 文本里取 `CFBundleExecutable`。
 *
 * 只认 XML plist（Electron 打包产物就是这种形态）；取不到、为空、或不是单个文件名
 * （带路径分隔符 / `.` / `..` / NUL）都按没有处理，由调用方回退到应用包名。
 */
export function bundleExecutableName(plist: string): string | undefined {
  const match = /<key>\s*CFBundleExecutable\s*<\/key>\s*<string>([^<]*)<\/string>/u.exec(plist);
  if (!match) return undefined;
  const name = decodeXmlEntities(match[1] ?? "").trim();
  if (!name || name === "." || name === ".." || /[\\/]/u.test(name) || name.includes("\0")) return undefined;
  return name;
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function stripTrailingSeparators(value: string): string {
  const stripped = value.replace(/\/+$/u, "");
  return stripped || "/";
}

/**
 * `.app` 应用包 → 包内可执行文件。
 *
 * 先读 `Contents/Info.plist` 的 `CFBundleExecutable` 并确认对应文件存在；读不到或文件不在
 * 时退回 `Contents/MacOS/<包名去掉 .app>`（Electron 应用通常两者同名）。两个候选都不在时
 * 仍返回最可能的那一条，让 `spawn` 如实报 `ENOENT`，而不是在这里编造另一种错误。
 */
export function appBundleExecutable(appPath: string, probe: DesktopPathProbe = nodePathProbe): string {
  const bundle = stripTrailingSeparators(appPath);
  const fallbackName = posix.basename(bundle).replace(/\.app$/iu, "") || "app";
  const macosDirectory = posix.join(bundle, "Contents", "MacOS");
  const info = probe.readText(posix.join(bundle, "Contents", "Info.plist"));
  const declared = info === undefined ? undefined : bundleExecutableName(info);
  const declaredPath = declared === undefined ? undefined : posix.join(macosDirectory, declared);
  if (declaredPath !== undefined && probe.isFile(declaredPath)) return declaredPath;
  const fallbackPath = posix.join(macosDirectory, fallbackName);
  if (probe.isFile(fallbackPath)) return fallbackPath;
  return declaredPath ?? fallbackPath;
}

/**
 * 把 `dshChat.desktopExecutable` 的配置值解析成真正要 `spawn` 的可执行文件路径。
 *
 * - 非 macOS 或空白：原样返回（空白由调用方按「未配置」处理）；
 * - macOS 带路径分隔符且以 `.app` 结尾：按应用包解析包内可执行文件；
 * - macOS 不带路径分隔符：当作应用包名，依次在 `/Applications`、`~/Applications` 找
 *   `<名称>.app`（已带 `.app` 后缀也接受），存在即解析；找不到原样返回（保留“裸可执行文件名
 *   交给 PATH”的旧行为，同时让不存在的应用在启动时报 ENOENT）；
 * - 其余（包括 `.app/Contents/MacOS/...` 与普通可执行文件路径）：原样返回。
 */
export function resolveDesktopExecutable(
  spec: string,
  options: ResolveDesktopExecutableOptions = {},
): string {
  const trimmed = spec.trim();
  if (!trimmed) return "";
  if ((options.platform ?? process.platform) !== "darwin") return trimmed;
  const probe = options.probe ?? nodePathProbe;
  const stripped = stripTrailingSeparators(trimmed);
  const hasSeparator = /[\\/]/u.test(trimmed);
  if (hasSeparator && /\.app$/iu.test(stripped)) return appBundleExecutable(stripped, probe);
  if (!hasSeparator) {
    const home = options.home ?? homedir();
    // 应用包后缀统一按小写 `.app` 查找（大小写敏感卷上也能找到真实包名）
    const bundleName = /\.app$/iu.test(trimmed) ? `${trimmed.slice(0, -4)}.app` : `${trimmed}.app`;
    const directories = ["/Applications"];
    if (home) directories.push(posix.join(home, "Applications"));
    for (const directory of directories) {
      const bundle = posix.join(directory, bundleName);
      if (probe.isDirectory(bundle)) return appBundleExecutable(bundle, probe);
    }
  }
  return trimmed;
}
