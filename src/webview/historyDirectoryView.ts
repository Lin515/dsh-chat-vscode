import type {
  HistoryDirectoryView,
  HistoryScope,
  SessionSummaryView,
} from "../shared/chat";
import { dirKey } from "./composerDir";
import { shortDirectoryLabels } from "./directoryLabel";

/**
 * 历史抽屉范围选择器的纯判据（离线可断言，见 `scripts/historyDirectoryView.test.ts`）。
 *
 * 范围是**一次读取**：只改这个窗口看到哪一段历史，不建会话、不注册工作区、不改新会话
 * 的默认目录。宿主按窗口下发 `ChatState.history`，两份列表已经按 `scope` 收窄；旧宿主
 * 没有这个键，界面退回顶层 `sessions` / `archivedSessions`（其他消费者仍读那份宽列表，
 * 例如 `@` 会话引用与后台任务的会话选择）。
 */

export interface HistoryScopeLabels {
  /** 「全部工作区根目录」选项的文字。 */
  roots: string;
  /** `current` 没有目录证据时的中性占位文字。 */
  currentUnknown: string;
}

export interface HistoryScopeOption {
  /** `<select>` 的值（结构化编码，路径里有冒号也不会歧义）。 */
  value: string;
  scope: HistoryScope;
  label: string;
  /** 悬停说明：目录项是完整路径。 */
  title?: string;
}

/** 范围选择器读取的投影切片（`currentCwd` 是宿主的当前目录证据）。 */
export type HistoryScopeView = Pick<HistoryDirectoryView, "roots" | "scope" | "currentCwd">;

/** 一份历史抽屉实际渲染用的列表：有投影就**只**用投影，没有才退回旧顶层帧。 */
export interface HistoryLists {
  projected: boolean;
  sessions: SessionSummaryView[];
  archivedSessions: SessionSummaryView[];
  scope?: HistoryScope;
  /** 投影列表是否跨了不止一个创建目录（只有投影能给这个事实）。 */
  mixedDirectories: boolean;
}

/** 范围的结构化值：`JSON` 编码让路径里的冒号 / 引号不参与解析。 */
export function historyScopeValue(scope: HistoryScope): string {
  return JSON.stringify(scope);
}

/** 解析 `<select>` 的值；形状不完整就返回 `undefined`（界面保持原范围）。 */
export function parseHistoryScopeValue(value: string): HistoryScope | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.kind === "current") return { kind: "current" };
  if (record.kind === "roots") return { kind: "roots" };
  if (record.kind !== "directory") return undefined;
  const path = record.path;
  if (typeof path !== "string" || path.length === 0) return undefined;
  return { kind: "directory", path };
}

/** 范围身份：路径比较走 `dirKey`（Windows 大小写 / 斜杠等价，POSIX 保留大小写）。 */
export function historyScopeKey(scope: HistoryScope): string {
  return scope.kind === "directory" ? `directory:${dirKey(scope.path)}` : scope.kind;
}

export function sameHistoryScope(left: HistoryScope, right: HistoryScope): boolean {
  return historyScopeKey(left) === historyScopeKey(right);
}

/** `currentCwd` 的目录证据：空白串不算证据。 */
function currentDirectory(currentCwd: string | undefined): string | undefined {
  return currentCwd?.trim() ? currentCwd : undefined;
}

/**
 * 多根工作区的范围选项：全部工作区根目录 + 各显式根，不再单列「当前目录」。
 *
 * `current` 按 `currentCwd` 归到匹配根（该项值编码 `current`，手选即回到跟随）；
 * 根外 `currentCwd` 是唯一的临时 `current` 短名项，不成为 `directory` 候选；无证据时
 * 只在 `current` 下追加中性占位项，避免 `<select>` 默认显示全部根。显式根外
 * `directory` 保留为选中项。
 */
export function historyScopeOptions(
  view: HistoryScopeView,
  labels: HistoryScopeLabels,
): HistoryScopeOption[] {
  if (view.roots.length < 2) return [];
  const scope = view.scope;
  const currentCwd = currentDirectory(view.currentCwd);
  const currentKey = currentCwd === undefined ? undefined : dirKey(currentCwd);
  const currentRoot =
    currentKey === undefined ? undefined : view.roots.find((root) => dirKey(root.path) === currentKey);

  const extras: { path: string; scope: HistoryScope }[] = [];
  if (currentCwd !== undefined && currentRoot === undefined) {
    extras.push({ path: currentCwd, scope: { kind: "current" } });
  }
  if (
    scope.kind === "directory" &&
    dirKey(scope.path) !== currentKey &&
    !view.roots.some((root) => dirKey(root.path) === dirKey(scope.path))
  ) {
    extras.push({ path: scope.path, scope });
  }

  // 根与补充项一起算去重短名：根外当前目录与根同名时也能区分。
  const names = shortDirectoryLabels([...view.roots, ...extras.map(({ path }) => ({ path }))]);
  const item = (scope: HistoryScope, label: string, path: string): HistoryScopeOption => ({
    value: historyScopeValue(scope),
    scope,
    label: names.get(dirKey(path)) ?? label,
    title: path,
  });
  const out: HistoryScopeOption[] = [
    { value: historyScopeValue({ kind: "roots" }), scope: { kind: "roots" }, label: labels.roots },
    ...view.roots.map((root) =>
      item(
        dirKey(root.path) === currentKey ? { kind: "current" } : { kind: "directory", path: root.path },
        root.name,
        root.path,
      ),
    ),
    ...extras.map((extra) => item(extra.scope, extra.path, extra.path)),
  ];
  if (scope.kind === "current" && currentCwd === undefined) {
    out.push({
      value: historyScopeValue({ kind: "current" }),
      scope: { kind: "current" },
      label: labels.currentUnknown,
      title: labels.currentUnknown,
    });
  }
  return out;
}

/**
 * 下拉框应选中的项：先按 `sameHistoryScope` 精确匹配；显式 `directory` 恰好等于
 * `currentCwd` 时归到 `current` 对应的根项 / 临时项（同一目录不重复列项）。
 */
export function activeHistoryScopeOption(
  view: Pick<HistoryScopeView, "scope" | "currentCwd">,
  options: readonly HistoryScopeOption[],
): HistoryScopeOption | undefined {
  const exact = options.find((option) => sameHistoryScope(option.scope, view.scope));
  if (exact || view.scope.kind !== "directory") return exact;
  const currentCwd = currentDirectory(view.currentCwd);
  return currentCwd !== undefined && sameHistoryScope(view.scope, { kind: "directory", path: currentCwd })
    ? options.find((option) => option.scope.kind === "current")
    : undefined;
}

/**
 * 选列表来源：投影存在时**只用投影**（两份都来自同一范围，不能只换一份），
 * 缺席时退回旧的顶层列表；同时带回范围与「混合目录」事实。
 */
export function historyLists(
  history: HistoryDirectoryView | undefined,
  fallbackSessions: readonly SessionSummaryView[],
  fallbackArchived: readonly SessionSummaryView[],
): HistoryLists {
  if (history) {
    return {
      projected: true,
      sessions: history.sessions,
      archivedSessions: history.archivedSessions,
      scope: history.scope,
      mixedDirectories: history.mixedDirectories,
    };
  }
  return {
    projected: false,
    sessions: [...fallbackSessions],
    archivedSessions: [...fallbackArchived],
    mixedDirectories: false,
  };
}

/**
 * 行内的「创建目录」短名（按 `cwd` 去重，按 `dirKey` 索引）。
 *
 * 只有混合目录的投影才需要显示：单一目录的列表里每行都写同一个目录名是噪音。
 * 同名目录由 `shortDirectoryLabels` 逐级补父段；完整路径挂在行内子标题的 `title` 上。
 */
export function historyDirectoryLabels(
  rows: readonly Pick<SessionSummaryView, "cwd">[],
): Map<string, string> {
  const paths: string[] = [];
  for (const row of rows) {
    if (row.cwd) paths.push(row.cwd);
  }
  return shortDirectoryLabels(paths.map((path) => ({ path })));
}
