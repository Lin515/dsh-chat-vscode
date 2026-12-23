/**
 * 链接悬停的共用基础：本地目标的完整路径、外链地址，以及作者 title 与提示的合并。
 *
 * 文件打开入口的点击提示由 `fileOpenPort.ts` 与点击动作一起产出；本文件只负责把
 * 链接目标归一到用户真正会打开的地址。本地文件先过 `parseFileLink`，再按会话 cwd
 * 归一到绝对路径（`pathDisplay.ts` 的 `resolveDisplayPath`）；拿不到 cwd 时原样给出
 * 链接上的路径，**不猜**绝对位置。外链给出 `externalLinkUrl` 认下的地址。
 *
 * 锚点由 React 渲染树直接拥有，标题在渲染时由 `mergeHoverTitle` 合到 `<a>` 上，
 * 不在渲染后扫描 DOM 注入；行内代码的文件按钮同理，见 `markdown/render.tsx`。
 */
import { normalizeLinkTargetPath } from "../shared/workspacePath";
import { resolveDisplayPath } from "./pathDisplay";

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
