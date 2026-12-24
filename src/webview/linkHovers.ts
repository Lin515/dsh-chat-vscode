/**
 * 正文里链接的悬停说明：**完整目标**（本地文件的绝对路径 / 外链地址）与按入口、
 * 设置同步的点击提示。
 *
 * - 清单内文件的正文链接（正文锚点、行内代码、已发出的 `@文件`）说明单击 / Alt
 *   弹出打开方式选择、Ctrl/Cmd 直接用系统默认程序打开真实文件，以及 VS Code 档
 *   在配置关闭 / 开启时是打开只读副本还是可编辑的真实文件；设置只影响这一档。
 * - 清单外文件沿用原提示：设置关闭（或未传策略）时给 Alt 提示，设置打开时只给路径。
 * - 未传策略的辅助 Markdown 与草稿引用不进入选择器或外部程序，只保留 Alt 提示。
 *
 * 两条来源分别与点击那条链路同源：
 * - 本地文件先过 `parseFileLink`，再按会话 cwd 归一到绝对路径（`pathDisplay.ts`
 *   的 `resolveDisplayPath`，与 `@` 候选的悬停同一套口径）；拿不到 cwd 时原样给出
 *   链接上的路径，**不猜**绝对位置；
 * - 外链给出 `externalLinkUrl` 认下的那个地址（http / https / mailto）。
 *
 * 锚点由 React 渲染树直接拥有，标题在渲染时由 `mergeHoverTitle` 合到 `<a>` 上，
 * 不在渲染后扫描 DOM 注入；行内代码的文件按钮同理，见 `markdown/render.tsx`。
 *
 * 纯函数与测试：见 `scripts/linkHovers.test.ts`。
 */
import { offersOpenChoice } from "../shared/fileOpen";
import { normalizeLinkTargetPath } from "../shared/workspacePath";
import { showsAltFileHint, type FileOpenPolicy } from "./fileLinks";
import { altLabel, modifierLabel } from "./modifierLabel";
import { resolveDisplayPath } from "./pathDisplay";

/** 悬停标题需要的文案（只取这几条，避免把整份 `Texts` 拖进纯函数测试）。 */
export interface LinkHoverTexts {
  /** 非清单文件：Alt 打开可编辑的真实文件。 */
  readonly openRealFileHint: (alt: string) => string;
  /** 清单内文件正文入口：普通单击与 Alt 单击优先使用已记住的方式，未设置时再询问。 */
  readonly openWithChoiceHint: string;
  /** 清单内文件正文入口：Ctrl/Cmd 直接用系统默认程序打开真实文件。 */
  readonly openWithDefaultHint: (modifier: string) => string;
  /** 清单内文件正文入口且设置关闭：Alt 让 VS Code 档打开真实文件。 */
  readonly openWithAltRealHint: (alt: string) => string;
  /** 清单内文件正文入口且设置打开：VS Code 档打开真实文件。 */
  readonly openWithSettingRealHint: string;
}

/** 悬停标题的可选项：平台标签与当前单击档。 */
export interface FileLinkHoverOptions {
  /** Alt 标签；缺省按当前 webview 的平台算（测试可显式给）。 */
  readonly alt?: string;
  /** Ctrl/Cmd 标签；缺省按当前 webview 的平台算（测试可显式给）。 */
  readonly modifier?: string;
  /** 文件链接单击档；缺省表示未传策略的辅助 Markdown / 草稿入口。 */
  readonly policy?: FileOpenPolicy;
}

/**
 * 文件 / 目录链接的完整路径（拿不到 cwd 或目标不是绝对形态时原样返回）。
 *
 * 拼绝对路径之前先按执行世界归一链接目标（见 `shared/workspacePath` 的
 * `normalizeLinkTargetPath`）：Windows 执行世界里的 `/D:/dev/x` 要显示与点开
 * `D:/dev/x`，POSIX 执行世界里的同一个拼写是它自己。
 */
export function resolvedFilePath(cwd: string | undefined, path: string): string {
  return resolveDisplayPath(cwd, normalizeLinkTargetPath(cwd, path)) ?? path;
}

/**
 * 文件链接的悬停标题：完整路径，再按入口（是否传策略）与设置给出点击提示。
 *
 * 清单内文件的提示只在正文入口（传 `policy`）出现，与点击判据同源；清单外沿用
 * `showsAltFileHint`：设置关闭时给 Alt 提示，设置打开时省掉，未传策略的辅助入口
 * 与非正文只给 Alt 提示。
 *
 * @param cwd 会话工作目录（相对路径的解析基准）；没有时保留链接上的原样拼写。
 * @param path 链接目标里的路径（已由 `parseFileLink` 解码）。
 * @param texts 点击提示文案。
 * @param options 平台标签与单击档；都缺省时按当前平台的辅助入口处理。
 */
export function fileLinkHoverTitle(
  cwd: string | undefined,
  path: string,
  texts: LinkHoverTexts,
  options: FileLinkHoverOptions = {},
): string {
  const lines = [resolvedFilePath(cwd, path)];
  const alt = options.alt ?? altLabel();
  const policy = options.policy;
  if (policy !== undefined && offersOpenChoice(path)) {
    lines.push(texts.openWithChoiceHint);
    lines.push(texts.openWithDefaultHint(options.modifier ?? modifierLabel()));
    lines.push(
      showsAltFileHint(policy)
        ? texts.openWithAltRealHint(alt)
        : texts.openWithSettingRealHint,
    );
    return lines.join("\n");
  }
  if (showsAltFileHint(policy)) lines.push(texts.openRealFileHint(alt));
  return lines.join("\n");
}

/** 外链悬停标题：就是**完整地址**本身（用户点开的是它，不是链接文字）。 */
export function externalLinkHoverTitle(url: string): string {
  return url;
}

/**
 * 合并作者写的 `title` 与完整目标提示。
 *
 * 作者写了说明就保留它，把目标追加在后；没写就只给目标。渲染层直接把它放到
 * 锚点上，不再由渲染后的 DOM 注入。
 */
export function mergeHoverTitle(
  authored: string | null | undefined,
  hint: string | undefined,
): string | undefined {
  if (!hint) return authored === null ? undefined : authored;
  return authored !== null && authored !== undefined && authored !== "" && authored !== hint
    ? `${authored}\n${hint}`
    : hint;
}
