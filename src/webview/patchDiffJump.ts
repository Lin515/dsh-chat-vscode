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
 * 绝对 realpath）。历史目标只在 `Message` 拿到可信的本轮改动清单时，用
 * `changesTurnRoot` 取该轮记录根（旧 Host 清单缺 `cwd` 时回退会话创建目录）补全，
 * 且只沿 `ToolRow` 链传递，绝不拿最新 `workingDirectory` 猜：会话切目录后，旧轮次
 * 的相对目标仍属于旧根；没有可信根时只用整行目标的集体精确与唯一后缀证据，含 `..`
 * 不猜。匹配分两层：
 * 1. 精确身份键（Windows 形态统一分隔符与大小写，UNC 保留 Windows 家族；POSIX
 *    文件名里的反斜杠原样保留）；
 * 2. 没有精确命中的 hunk 由所有目标的两侧候选后缀集体认领：只在后缀唯一指向一条
 *    hunk 路径时成立，多个目标竞争同一 hunk 时只让更具体的路径后缀认领，同长度
 *    冲突不猜；已定案目标的两侧命中都归它占用，根同名文件不能抢走源侧 hunk。
 *    删除目标的路径只在 `label`、没有 `filePath`：它只参与占用，永远不产出可跳结果。
 *
 * 移动目标在每一层都先试目标路径，再回退源路径；同一文件的多个 hunk 取第一条。
 * 精确索引一次建好，后缀索引只在仍有未定案可点击目标需要后缀证据时才建；非补丁行
 * 或空目标不建索引。
 * 一条交互链只有一个端口对象：`usePatchDiffPort` 同时持有 diff 分区 ref 与跳转动作，
 * 由 `ToolRow` 交给 `PatchTargets` 和 `DiffView`，两边不各自查 DOM 或重算匹配。
 */
import { useMemo, useRef, type RefObject } from "react";
import type { DiffHunkView, ToolFileTargetView } from "../shared/chat";
import { resolveChangePath } from "../shared/changesSummary";
import {
  isAbsoluteWorkspacePath,
  isWindowsStylePath,
  normalizeWorkspaceSegments,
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

/**
 * 一个路径的规范化身份。Windows 家族必须在 `workspacePathKey` 转换分隔符之前认出来：
 * UNC 的 `\\server\share` 转成 `//server/share` 后不再是 Windows 形态，若按结果再判
 * 家族就会丢大小写不敏感，也无法和 POSIX 的 `//server/share` 区分。
 */
interface PathIdentity {
  readonly key: string;
  /** 带家族的索引键；POSIX 的 `//server/...` 与 UNC 不混。 */
  readonly familyKey: string;
  readonly windows: boolean;
}

function pathIdentity(path: string): PathIdentity {
  const windows = isWindowsStylePath(path);
  const normalized = windows ? normalizeWorkspaceSegments(path) : collapsePosixSegments(path);
  const rawKey = workspacePathKey(normalized);
  const key = windows ? rawKey.toLowerCase() : rawKey;
  return { key, familyKey: `${windows ? "w" : "p"}:${key}`, windows };
}

/** 一个路径的候选身份：原样拼写，以及有可靠历史根时补全后的绝对拼写。 */
function pathIdentities(path: string, root: string | undefined): PathIdentity[] {
  const identities = [pathIdentity(path)];
  if (root !== undefined && root !== "" && isAbsoluteWorkspacePath(root) && !isAbsoluteWorkspacePath(path)) {
    const resolvedPath = resolveChangePath(root, path);
    if (resolvedPath !== undefined) {
      const resolved = pathIdentity(resolvedPath);
      if (!identities.some((identity) => identity.familyKey === resolved.familyKey)) identities.push(resolved);
    }
  }
  return identities;
}

/** 相对目标的无目录后缀（只在精确身份无法匹配时作为唯一认领证据）。 */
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

interface IndexedHunk {
  readonly index: number;
  /** 原始路径身份，用于后缀认领。 */
  readonly identity: PathIdentity;
  /** 所有可精确命中的身份（原始路径与可补全的相对路径）。 */
  readonly identities: readonly PathIdentity[];
}

/** 同一 hunk 上多个目标竞争时，只有更长的路径后缀可以认领；同长度仍视为冲突。 */
function suffixSpecificity(suffix: string, windows: boolean): number {
  return (windows ? suffix.replace(/\\/g, "/").toLowerCase() : suffix).length;
}

/** 后缀查询键：Windows 不区分大小写且统一分隔符，POSIX 保留反斜杠与大小写。 */
function suffixLookupKey(suffix: string, windows: boolean): string {
  return (windows ? suffix.replace(/\\/g, "/").toLowerCase() : suffix).replace(/^(?:\.\/)+/, "");
}

type SuffixIndex = Map<string, Map<string, IndexedHunk>>;

/** 一条 hunk 路径的全部路径段后缀，供所有目标一次查询，避免每个目标重扫 hunk。 */
function addSuffixes(index: SuffixIndex, hunk: IndexedHunk): void {
  const segments = hunk.identity.key.split("/").filter(Boolean);
  for (let start = 0; start < segments.length; start++) {
    const suffix = segments.slice(start).join("/");
    let bucket = index.get(suffix);
    if (bucket === undefined) {
      bucket = new Map();
      index.set(suffix, bucket);
    }
    if (!bucket.has(hunk.identity.familyKey)) bucket.set(hunk.identity.familyKey, hunk);
  }
}

/** 一个文件目标在匹配时用到的路径候选：目标路径优先，移动源路径随后。 */
interface TargetCandidates {
  readonly clickable: boolean;
  readonly identities: readonly (readonly PathIdentity[])[];
  readonly suffixes: readonly (string | undefined)[];
}

type PatchTarget = Pick<ToolFileTargetView, "filePath" | "from" | "label">;

function targetCandidates(
  target: PatchTarget,
  root: string | undefined,
): TargetCandidates {
  const clickable = target.filePath !== undefined;
  const paths = [clickable ? target.filePath : target.label, target.from].filter(
    (path): path is string => path !== undefined && path !== "",
  );
  return {
    clickable,
    identities: paths.map((path) => pathIdentities(path, root)),
    suffixes: paths.map(relativeSuffix),
  };
}

/**
 * 解析整行目标对应的第一条 hunk 下标（与传入目标同序；没有对应 hunk 为 -1）。
 *
 * `root` 是该轮可信改动清单的记录根（`changesTurnRoot`）；没有可信清单时由调用方
 * 省略，不得传当前会话目录。
 * 索引只建一次：精确阶段先为所有目标定案并占用命中的 hunk 路径；只有仍有未定案且
 * 可点击的目标带后缀候选时才建后缀索引。后缀只接受唯一命中，多个目标竞争同一 hunk
 * 时只让更具体的路径后缀认领，同长度冲突不猜；静态目标只占用、不产出结果。
 */
export function patchTargetHunkIndexes(
  targets: readonly PatchTarget[],
  hunks: readonly DiffHunkView[],
  root?: string,
): number[] {
  if (targets.length === 0) return [];
  const candidates = targets.map((target) => targetCandidates(target, root));
  if (candidates.every((candidate) => candidate.identities.length === 0)) {
    return new Array<number>(targets.length).fill(-1);
  }

  const exact = new Map<string, IndexedHunk>();
  const entries: IndexedHunk[] = [];
  for (let index = 0; index < hunks.length; index++) {
    const path = hunks[index]?.path;
    if (path === undefined || path === "") continue;
    const entry: IndexedHunk = {
      index,
      identity: pathIdentity(path),
      identities: pathIdentities(path, root),
    };
    entries.push(entry);
    for (const identity of entry.identities) {
      if (!exact.has(identity.familyKey)) exact.set(identity.familyKey, entry);
    }
  }

  const results = new Array<number>(targets.length).fill(-1);
  const claimed = new Set<string>();
  const claim = (hunk: IndexedHunk): void => {
    for (const identity of hunk.identities) claimed.add(identity.familyKey);
  };

  // 第一层：精确命中。移动目标先试目标路径，没有精确命中再回退源路径。
  for (let index = 0; index < targets.length; index++) {
    const candidate = candidates[index]!;
    let found: IndexedHunk | undefined;
    for (const identities of candidate.identities) {
      for (const identity of identities) {
        found = exact.get(identity.familyKey);
        if (found !== undefined) break;
      }
      if (found !== undefined) break;
    }
    if (found !== undefined && candidate.clickable) results[index] = found.index;
  }
  // 所有目标的两侧候选路径在精确索引里命中的 hunk 都归它占用：移动目标的另一侧
  // 不能被无 hunk 目标的后缀认领抢走；删除目标的 label 也在这里占住自己的删除 hunk。
  for (let index = 0; index < targets.length; index++) {
    for (const identities of candidates[index]!.identities) {
      for (const identity of identities) {
        const found = exact.get(identity.familyKey);
        if (found !== undefined) claim(found);
      }
    }
  }

  const needsSuffix = candidates.some(
    (candidate, index) =>
      candidate.clickable &&
      results[index]! < 0 &&
      candidate.suffixes.some((suffix) => suffix !== undefined),
  );
  if (entries.length === 0 || !needsSuffix) return results;

  const suffixIndexes: { windows: SuffixIndex; posix: SuffixIndex } = {
    windows: new Map(),
    posix: new Map(),
  };
  for (const entry of entries) {
    addSuffixes(entry.identity.windows ? suffixIndexes.windows : suffixIndexes.posix, entry);
  }

  const uniqueSuffixMatch = (suffix: string): IndexedHunk | undefined => {
    const posix = suffixIndexes.posix.get(suffixLookupKey(suffix, false));
    const windows = suffixIndexes.windows.get(suffixLookupKey(suffix, true));
    if (posix !== undefined && windows !== undefined) return undefined;
    const bucket = posix ?? windows;
    return bucket !== undefined && bucket.size === 1 ? bucket.values().next().value : undefined;
  };

  // 第二层：所有目标（含已精确定案目标的另一侧）的后缀只在唯一指向一条未占用 hunk
  // 时构成证据；同一 hunk 上的多个目标按后缀具体程度定归属，同长度冲突不猜。
  const claimsByHunk = new Map<IndexedHunk, Map<number, string>>();
  for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
    for (const suffix of candidates[targetIndex]!.suffixes) {
      if (suffix === undefined) continue;
      const match = uniqueSuffixMatch(suffix);
      if (match === undefined) continue;
      if (claimed.has(match.identity.familyKey)) continue;
      let claims = claimsByHunk.get(match);
      if (claims === undefined) {
        claims = new Map();
        claimsByHunk.set(match, claims);
      }
      const previous = claims.get(targetIndex);
      if (
        previous === undefined ||
        suffixSpecificity(suffix, match.identity.windows) >
          suffixSpecificity(previous, match.identity.windows)
      ) {
        claims.set(targetIndex, suffix);
      }
    }
  }

  const ownedByTarget = new Map<number, Set<IndexedHunk>>();
  for (const [hunk, claims] of claimsByHunk) {
    let winner: number | undefined;
    let best = -1;
    let tied = false;
    for (const [targetIndex, suffix] of claims) {
      const specificity = suffixSpecificity(suffix, hunk.identity.windows);
      if (specificity > best) {
        best = specificity;
        winner = targetIndex;
        tied = false;
      } else if (specificity === best) {
        tied = true;
      }
    }
    if (tied || winner === undefined) continue;
    let owned = ownedByTarget.get(winner);
    if (owned === undefined) {
      owned = new Set();
      ownedByTarget.set(winner, owned);
    }
    owned.add(hunk);
  }

  // 移动目标仍先目标路径、后源路径；已经精确定案的目标保留自己的结果，其它唯一
  // 后缀命中的 hunk 只作为它占用的另一侧，不再让给别的目标。
  for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
    if (!candidates[targetIndex]!.clickable) continue;
    if (results[targetIndex]! >= 0) continue;
    const owned = ownedByTarget.get(targetIndex);
    if (owned === undefined) continue;
    for (const suffix of candidates[targetIndex]!.suffixes) {
      if (suffix === undefined) continue;
      const match = uniqueSuffixMatch(suffix);
      if (match !== undefined && owned.has(match)) {
        results[targetIndex] = match.index;
        break;
      }
    }
  }
  return results;
}

/**
 * 单个目标对应的第一条 diff hunk 下标；没有对应 hunk 时返回 -1。
 *
 * 组件必须用 {@link patchTargetHunkIndexes} 把同一行的全部目标一起匹配；这个单目标
 * 入口只供调用方确实只有一个目标时使用。`root` 是历史执行根，不是当前会话目录。
 */
export function patchTargetHunkIndex(
  target: PatchTarget,
  hunks: readonly DiffHunkView[],
  root?: string,
): number {
  return patchTargetHunkIndexes([target], hunks, root)[0] ?? -1;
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

/**
 * 由同一份 hunks / targets 与调用发生时的执行根构造端口；`hunks`、`targets` 必须与
 * 传给 `DiffView` / `PatchTargets` 的数组是同一份。当前会话目录不参与。
 */
export function usePatchDiffPort(
  hunks: readonly DiffHunkView[] | undefined,
  targets: readonly ToolFileTargetView[] | undefined,
  root?: string,
): PatchDiffJumpPort {
  const sectionRef = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => {
    const list = targets ?? [];
    const indexes = patchTargetHunkIndexes(list, hunks ?? [], root);
    return new Map(list.map((target, index) => [target.id, indexes[index] ?? -1] as const));
  }, [hunks, targets, root]);
  return useMemo(() => {
    const indexOf = (target: ToolFileTargetView): number => matches.get(target.id) ?? -1;
    return {
      sectionRef,
      canJump: (target) => indexOf(target) >= 0,
      jump: (target) => {
        const index = indexOf(target);
        return index >= 0 && revealDiffHunk(sectionRef.current, index);
      },
    };
  }, [matches]);
}
