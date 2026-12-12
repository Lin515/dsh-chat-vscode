/**
 * 改动清单的缓存键（宿主与界面两边共用同一份算法）。
 *
 * **必须带会话 id**：事件 seq 是**每个会话各自编号**的，只用 seq 做键会让两个会话的
 * 同号事件互相串清单——界面上表现为「这个会话的卡片显示的是另一个会话改的文件」，
 * 而它恰好只在两个会话都跑过、且改动轮次的 seq 编号撞上时出现，极难现场复现。
 */
import type { ChangedFileView } from "./chat";
import {
  basenameWorkspacePath,
  isAbsoluteWorkspacePath,
  resolveWorkspacePath,
  workspacePathKey,
} from "./workspacePath";

export function changesSummaryKey(sessionId: string, seq: number): string {
  return `${sessionId}\u0000${seq}`;
}

/**
 * 一份改动清单的解析根：**该轮开始时的目录**，不是当前执行目录。
 *
 * Host 从 0.2.3-alpha.1 起在清单里下发 `cwd`（该轮 recorder 确定的规范化根），
 * 清单里的 `path` 与 `changes.diff` 的 `path` 都相对它解析。旧 Host 没有这个字段：
 * 那时清单由创建目录的快照产出，所以回退**会话创建目录**（调用方传入）。
 *
 * 没有清单（`null` / `undefined`）时按旧口径回退创建目录：界面拿它做悬停与坐标关联，
 * 没有清单的轮次本来就用创建目录。**需要「不可信就不猜」的消费方**（例如带坐标打开
 * 文件、读 `changes.diff` 的当前文本）必须先判清单本身是否有效，再调用本函数——那
 * 时两者都没有也会返回 undefined，不能把相对拼写交给 Host 按别的根猜测。
 *
 * 历史轮次绝不能用当前执行目录（`workingDirectory`）回填——那会把另一轮的改动解释到
 * 会话后来的位置上。
 */
export function changesTurnRoot(
  summary: { readonly cwd?: string } | null | undefined,
  creationCwd: string | undefined,
): string | undefined {
  return summary?.cwd ?? creationCwd;
}

/** 卡片折叠前铺出来的行数（官方 `ui-deliverables` 的同一口径：先 3 行）。 */
export const CHANGES_CARD_VISIBLE = 3;

/**
 * 卡片当前该显示哪些文件行。
 *
 * 折叠只看 `files`（Host 已按 `display` 排好序），`total` 只用于标题里的计数——
 * 被 Host 上限截掉的文件根本没进 `files`，展开也变不出来。折叠不重排 `files`，
 * 可见行下标与 `files` 里的原始下标一致（从 0 起连续），调用方据此把清单坐标带下去。
 */
export function visibleChangeFiles<T>(files: readonly T[], expanded: boolean): T[] {
  return expanded ? [...files] : files.slice(0, CHANGES_CARD_VISIBLE);
}

/** `turnsWithChangesCard` 需要的最小形状（`MessageView` 与测试夹具都满足）。 */
export interface ChangesCardMessage {
  changes?: { turn: number; seq: number };
}

/**
 * 哪些**轮次**真的会显示改动文件卡片。
 *
 * 让位判定必须按轮、不能按消息：一轮被插话切成多段时（`a:N` / `a:N:2`…），卡片挂在
 * 最后一段，而 `produced` 往往挂在前一段——按消息判定就成了「这一段显示卡片、那一段
 * 显示本轮改动」，同一轮尾部同时冒出好几样（用户 2026-09-21 报告的混乱）。
 *
 * 判据与卡片自己的渲染条件一致（清单到手且至少列了一个文件）：拿不到清单的那一轮
 * 不该把「本轮改动」行顶掉，否则那一轮的文件就两头都没了。
 */
export function turnsWithChangesCard<T extends ChangesCardMessage>(
  messages: readonly T[],
  summaryFor: (seq: number) => { files: readonly unknown[] } | null | undefined,
): Set<number> {
  const turns = new Set<number>();
  for (const message of messages) {
    const coordinates = message.changes;
    if (!coordinates) continue;
    const summary = summaryFor(coordinates.seq);
    if (summary && summary.files.length > 0) turns.add(coordinates.turn);
  }
  return turns;
}

function isPosixChangePath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//");
}

/** 已解析的清单路径取末段时也要保留 POSIX 文件名里的反斜杠。 */
export function basenameChangePath(path: string): string {
  return isPosixChangePath(path) ? path.slice(path.lastIndexOf("/") + 1) : basenameWorkspacePath(path);
}

/**
 * 清单、对比与坐标关联共用的字面目标。POSIX 记录根下只有 `/` 是分隔符：
 * 根末、行首的反斜杠（即使连续两个）都是名字的一部分，不能套用普通引用的前缀清理。
 * 只有开头的 `./` 可去掉；不消内部点段，不按扩展宿主平台判断。
 */
export function resolveChangePath(cwd: string | undefined, path: string): string | undefined {
  if (!path) return undefined;
  if (cwd && isPosixChangePath(cwd)) {
    if (path.startsWith("/")) return path;
    const relative = path.replace(/^(?:\.\/+)+/, "");
    return `${cwd.replace(/\/+$/, "")}/${relative}`;
  }
  const resolved = resolveWorkspacePath(cwd, path);
  return isAbsoluteWorkspacePath(resolved) ? resolved : undefined;
}

/**
 * 一个候选路径在「改动清单的固定根」下的比较键。
 *
 * 清单里的 `path` 由 Host 的 `durablePathOf` 生成：**根内相对、根外绝对**，根是
 * recorder 为该轮确定的规范化目录（0.2.3-alpha.1 起随清单的 `cwd` 下发；旧 Host
 * 是创建目录）。这里的候选来自产物 / 交付（`present` 由服务端
 * 规范成绝对路径，旧产物可能是相对参数）。有根时先拼成绝对目标再取键，避免把 POSIX
 * 下以两个反斜杠开头的文件名当作 UNC；缺根时只能按原样比较。
 *
 * 拼接不做 realpath、不消 `.` / `..`：规范化根与 header 原始拼写可能不同（符号链接），
 * 拼不上就说明**证明不了**，此时宁可不挂坐标。交给执行世界验证的那一步仍由清单
 * 自身的 `seq` / `index` 完成。
 */
function changePathKey(cwd: string | undefined, path: string): string {
  return workspacePathKey(resolveChangePath(cwd, path) ?? path);
}

/**
 * 芯片路径 → 本轮改动清单里的下标；证明不了同一目标时返回 undefined。
 *
 * 这是**展示关联**，不是文件身份：真正打开时只用清单自己的 `seq` / `index`。因此
 * 只做能确定目标的字符串比较——不用 basename、不转小写、不消点、不拿最新执行目录
 * 猜。大小写不同的 POSIX 路径因此保持为两行，不会被错误地挂到彼此的快照上。
 *
 * @param files Host 清单里的文件（`path` 根内相对、根外绝对）。
 * @param cwd 该清单的**解析根**：Host 记的该轮开始目录（旧 Host 缺 `cwd` 时是会话
 *   创建目录，见 {@link changesTurnRoot}）。不用当前执行目录。
 * @param path 候选（产物记录值或交付路径）。
 */
export function changeIndexForPath(
  files: readonly Pick<ChangedFileView, "path">[],
  cwd: string | undefined,
  path: string,
): number | undefined {
  const target = changePathKey(cwd, path);
  if (target.length === 0) return undefined;
  const matches = new Set<number>();
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (!file) continue;
    if (changePathKey(cwd, file.path) === target) matches.add(index);
  }
  // **唯一**才挂坐标：同一候选命中多行（重复路径、相对 + 绝对两种拼写、外部 wire
  // 造出的重复项）时不能猜。猜错会让一行打开另一行的快照，比没有动作更糟。
  return matches.size === 1 ? matches.values().next().value : undefined;
}
