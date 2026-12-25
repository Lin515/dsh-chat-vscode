/**
 * `apply_patch` 多文件目标到下方 diff 的**节点内导航**。
 *
 * 目标块与 diff 是同一个工具行里的两个分区：文件目标列表在上，diff 正文是独立滚动区。
 * 普通单击文件目标不是打开文件，而是把 diff 正文滚到该文件的第一条 hunk；Ctrl/Cmd
 * 或 Shift 仍打开只读副本，Alt 仍打开可编辑的本机原件（动作矩阵在 `fileOpenPort.ts`
 * 的 `patchTarget` 端口）。没有对应 diff 的目标（例如新增文件不产生 hunk）保持原来的
 * 直接打开行为，由同一个端口按策略回退。
 *
 * 目标路径是补丁参数里的原样拼写，hunk.path 来自执行世界（本机 provider 是解析后的
 * 绝对 realpath）。匹配按三层肯定证据，不按 basename 全局猜：
 * 1. 原样身份键（Windows 形态统一分隔符与大小写）；
 * 2. 按执行目录补全后的身份键（`resolveWorkspacePath` + 折叠 `.` / `..`）；
 * 3. 相对目标在无目录或历史目录变化时，只接受**唯一**的路径后缀认领。
 *
 * 一条交互链只有一个端口对象：`usePatchDiffPort` 同时持有 diff 分区 ref 与跳转动作，
 * 由 `ToolRow` 交给 `PatchTargets` 和 `DiffView`，两边不各自查 DOM 或重算匹配。
 */
import { useMemo, useRef, type RefObject } from "react";
import type { DiffHunkView, ToolFileTargetView } from "../shared/chat";
import {
  isAbsoluteWorkspacePath,
  isWindowsStylePath,
  normalizeWorkspaceSegments,
  resolveWorkspacePath,
  workspacePathKey,
} from "../shared/workspacePath";

/**
 * 折叠 POSIX 路径里的 `.` / `..`：只把 `/` 当分隔符，反斜杠是文件名的一部分。
 * Windows 形态仍交给共享的 `normalizeWorkspaceSegments`（它处理盘符与 UNC 根）。
 */
function collapsePosixSegments(path: string): string {
  if (!/(?:^|\/)\.\.?(?:\/|$)/.test(path)) return path;
  const rooted = path.startsWith("/");
  const kept: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (kept.length > 0 && kept[kept.length - 1] !== "..") kept.pop();
      else if (!rooted) kept.push("..");
      continue;
    }
    kept.push(segment);
  }
  return `${rooted ? "/" : ""}${kept.join("/")}`;
}

/** 路径身份键：Windows 形态不区分大小写；POSIX 保留大小写，不按本机平台猜。 */
function pathKey(path: string): string {
  const normalized = isWindowsStylePath(path)
    ? normalizeWorkspaceSegments(path)
    : collapsePosixSegments(path);
  const key = workspacePathKey(normalized);
  return isWindowsStylePath(key) ? key.toLowerCase() : key;
}

/** 一个路径的候选身份：原样拼写，以及按执行目录补全后的绝对拼写。 */
function pathKeys(path: string, cwd: string | undefined): string[] {
  const keys = [pathKey(path)];
  if (cwd !== undefined && cwd !== "" && !isAbsoluteWorkspacePath(path)) {
    const resolved = pathKey(resolveWorkspacePath(cwd, path));
    if (!keys.includes(resolved)) keys.push(resolved);
  }
  return keys;
}

/** 相对目标的无目录后缀（只在无法用执行目录直接匹配时作为唯一认领证据）。 */
function relativeSuffix(path: string): string | undefined {
  if (path === "" || isAbsoluteWorkspacePath(path)) return undefined;
  const normalized = path.replace(/^(?:\.\/)+/, "");
  if (
    normalized === "" ||
    normalized.startsWith("/") ||
    normalized.split(/[/\\]/).includes("..")
  ) {
    return undefined;
  }
  return normalized;
}

function hunkMatchesSuffix(hunkKey: string, suffix: string): boolean {
  // Windows 路径的分隔符与大小写不参与身份；POSIX 上反斜杠是文件名的一部分，不能改写。
  const wanted = (isWindowsStylePath(hunkKey)
    ? suffix.replace(/\\/g, "/").toLowerCase()
    : suffix).replace(/^(?:\.\/)+/, "");
  return hunkKey === wanted || hunkKey.endsWith(`/${wanted}`);
}

function indexForPath(
  path: string,
  hunks: readonly DiffHunkView[],
  cwd: string | undefined,
): number {
  const targetKeys = pathKeys(path, cwd);
  for (let index = 0; index < hunks.length; index++) {
    const hunkPath = hunks[index]?.path;
    if (hunkPath === undefined || hunkPath === "") continue;
    const hunkKeys = pathKeys(hunkPath, cwd);
    if (targetKeys.some((key) => hunkKeys.includes(key))) return index;
  }

  const suffix = relativeSuffix(path);
  if (suffix === undefined) return -1;
  const matches: number[] = [];
  for (let index = 0; index < hunks.length; index++) {
    const hunkPath = hunks[index]?.path;
    if (hunkPath === undefined || hunkPath === "") continue;
    if (hunkMatchesSuffix(pathKey(hunkPath), suffix)) matches.push(index);
  }
  if (matches.length === 0) return -1;
  // 同一文件的多个 hunk 是同一条目标的多个片段，取第一条；命中不同路径说明后缀有歧义。
  const firstPath = pathKey(hunks[matches[0]!]!.path as string);
  return matches.every((index) => pathKey(hunks[index]!.path as string) === firstPath)
    ? matches[0]!
    : -1;
}

/**
 * 一个补丁文件目标对应的第一条 diff hunk 下标；没有对应 hunk 时返回 -1。
 *
 * 移动目标先看目标路径，目标没有 diff（例如目标是新建、没有旧侧）时再看源路径，
 * 因为移动的源删除块同样属于这次文件操作。
 */
export function patchTargetHunkIndex(
  target: Pick<ToolFileTargetView, "filePath" | "from">,
  hunks: readonly DiffHunkView[],
  cwd?: string,
): number {
  for (const path of [target.filePath, target.from]) {
    if (path === undefined || path === "") continue;
    const index = indexForPath(path, hunks, cwd);
    if (index >= 0) return index;
  }
  return -1;
}

/**
 * 把 diff 正文滚到指定 hunk 的顶边。
 *
 * `section` 是 `.tool-section.diff`；正文滚动区是它自己的 `.diff-body`，不改外层对话
 * 滚动（外层跟随由 `AutoScrollPort` 拥有，节点内导航不应抢它的滚动位置）。
 * 目标不存在或已卸载时返回 false，调用方不会发打开帧。
 */
export function revealDiffHunk(section: HTMLElement | null, index: number): boolean {
  if (section === null || !Number.isInteger(index) || index < 0) return false;
  const hunk = section.querySelector<HTMLElement>(`.diff-hunk[data-diff-index="${index}"]`);
  const body = section.querySelector<HTMLElement>(".diff-body");
  if (hunk === null || body === null) return false;
  const offset =
    hunk.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  body.scrollTop = Math.max(0, offset);
  return true;
}

/** 一个工具行里「目标列表 → diff」这条导航链的唯一端口。 */
export interface PatchDiffJumpPort {
  /** diff 分区根元素；`DiffView` 把它挂到 `.tool-section.diff` 上。 */
  readonly sectionRef: RefObject<HTMLDivElement>;
  /** 目标是否有对应 diff 可跳。 */
  canJump(target: ToolFileTargetView): boolean;
  /** 普通单击：把 diff 正文滚到目标文件的第一条 hunk；没有目标或 DOM 未挂载时返回 false。 */
  jump(target: ToolFileTargetView): boolean;
}

/** 由同一份 hunks / cwd 构造端口；`hunks` 必须与传给 `DiffView` 的数组是同一份。 */
export function usePatchDiffPort(
  hunks: readonly DiffHunkView[] | undefined,
  cwd?: string,
): PatchDiffJumpPort {
  const sectionRef = useRef<HTMLDivElement>(null);
  return useMemo(() => {
    const list = hunks ?? [];
    const indexOf = (target: ToolFileTargetView): number => patchTargetHunkIndex(target, list, cwd);
    return {
      sectionRef,
      canJump: (target) => indexOf(target) >= 0,
      jump: (target) => {
        const index = indexOf(target);
        return index >= 0 && revealDiffHunk(sectionRef.current, index);
      },
    };
  }, [hunks, cwd]);
}
