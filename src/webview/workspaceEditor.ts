/**
 * 工作区管理抽屉（`WorkspacePanel`）的纯逻辑：范围筛选、草稿运算、请求标识与错误映射。
 *
 * 组件只管渲染与把动作交给宿主；这里的判据都能离线断言，不碰 DOM，也不发 IPC。
 * 路径只用于展示、去重和与 VS Code 根目录比对，**不是工作区身份**——同一路径可以
 * 对应多个 `workspaceId`，列表必须全部保留。
 */
import type { DirectoryOption, WorkspaceView } from "../shared/chat";
import { directoryPathKey } from "../shared/workspacePath";
import type {
  ManagedWorkspace,
  WorkspaceFailure,
  WorkspaceManagement,
  WorkspaceOperation,
} from "../shared/workspaceManagement";

/** 列表范围：当前 VS Code 工作区的根目录，或该 DSH 连接上的全部工作区。 */
export type WorkspaceScope = "current" | "all";

/** 编辑草稿：只有本地状态，保存才交给宿主写。 */
export interface WorkspaceDraft {
  title: string;
  folders: string[];
}

/** 列表的一行：已注册工作区，或一个尚未注册的 VS Code 根目录。 */
export type WorkspaceListRow =
  | { kind: "workspace"; workspace: ManagedWorkspace; showId: boolean }
  | { kind: "root"; path: string; name: string };

/** 组件显示的失败态：宿主的错误码，加上本地识别出的并发修改 / 已删除。 */
export type WorkspaceProblem = WorkspaceFailure | "conflict" | "removed";

export type WorkspaceFailureTextKey =
  | "workspaceErrStale"
  | "workspaceErrInvalid"
  | "workspaceErrUnavailable"
  | "workspaceErrDenied"
  | "workspaceErrFailed"
  | "workspaceErrExists"
  | "workspaceErrPartial";

export type WorkspaceProblemTextKey =
  | WorkspaceFailureTextKey
  | "workspaceConflictChanged"
  | "workspaceConflictRemoved";

/**
 * 路径比较口径：统一分隔符、压掉重复分隔符、去掉末尾分隔符；Windows 盘符与 UNC
 * 路径大小写不敏感（POSIX 路径保持大小写敏感）。不解析 `..`，也不访问文件系统。
 */
export function normalizeWorkspacePath(value: string): string {
  // 保留 UNC 的双斜杠和 POSIX 文件名中的反斜杠。
  return directoryPathKey(value).replace(/([^/])\/{2,}/g, "$1/");
}

/** 两个目录路径是否指向同一位置（只做字符串规范化，不做文件系统解析）。 */
export function sameWorkspacePath(a: string, b: string): boolean {
  return normalizeWorkspacePath(a) === normalizeWorkspacePath(b);
}

/** 工作区完整目录列表；宿主尚未送达环境时退回「只有主目录」的只读视图。 */
export function workspaceFoldersOf(workspace: ManagedWorkspace): string[] {
  if (workspace.folders !== undefined) return [...workspace.folders];
  return workspace.path ? [workspace.path] : [];
}

/** 目录总数（含主目录）。 */
export function workspaceFolderCount(workspace: ManagedWorkspace): number {
  return workspaceFoldersOf(workspace).length;
}

/** 附加目录数（不含主目录）。 */
export function workspaceAdditionalCount(workspace: ManagedWorkspace): number {
  return Math.max(0, workspaceFolderCount(workspace) - 1);
}

/**
 * 可用于「当前 VS Code」范围与导入的根目录。
 *
 * `local === false` 时执行世界不在本机：VS Code 打开的根目录是本机路径，既不能拿来
 * 筛选服务端工作区，也不能作为目录导入。仍可在「全部 DSH」里编辑已有工作区。
 */
export function usableWorkspaceRoots(workspace: WorkspaceView): DirectoryOption[] {
  const management = workspace.management;
  if (!management?.local) return [];
  return workspace.roots ?? [];
}

/** 默认范围：有可用根目录时「当前 VS Code」，否则「全部 DSH」。 */
export function defaultWorkspaceScope(roots: readonly DirectoryOption[] | undefined): WorkspaceScope {
  return roots && roots.length > 0 ? "current" : "all";
}

/** 去掉空串并按规范化路径去重（保留首次出现的原始拼写与顺序）。 */
export function uniqueWorkspaceFolders(folders: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const folder of folders) {
    if (!folder) continue;
    const key = normalizeWorkspacePath(folder);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(folder);
  }
  return out;
}

/** 按顺序比较两份目录列表（忽略分隔符与 Windows 大小写差异）。 */
export function sameFolderList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (!sameWorkspacePath(a[index]!, b[index]!)) return false;
  }
  return true;
}

/** 工作区 → 编辑草稿（目录按宿主返回的顺序，主目录在前）。 */
export function draftFromWorkspace(workspace: ManagedWorkspace): WorkspaceDraft {
  return { title: workspace.title, folders: workspaceFoldersOf(workspace) };
}

/** 新建草稿：可以带建议标题、建议目录或单个种子目录。 */
export function createWorkspaceDraft(seed?: {
  title?: string;
  path?: string;
  folders?: readonly string[];
}): WorkspaceDraft {
  const folders = seed?.folders ?? (seed?.path ? [seed.path] : []);
  return { title: seed?.title ?? "", folders: uniqueWorkspaceFolders(folders) };
}

/**
 * 草稿是否相对基线有改动。
 *
 * - 编辑已有工作区：比较名称（忽略首尾空白）与目录列表（顺序、路径）；
 * - 新建：有任何名称或目录即视为未保存草稿，关闭时同样要确认。
 */
export function workspaceDraftDirty(base: ManagedWorkspace | undefined, draft: WorkspaceDraft): boolean {
  if (!base) return draft.title.trim() !== "" || draft.folders.length > 0;
  const baseFolders = workspaceFoldersOf(base);
  return draft.title.trim() !== base.title.trim() || !sameFolderList(draft.folders, baseFolders);
}

/** 追加目录：已存在（规范化路径相同）的不重复加入，返回新数组。 */
export function addWorkspaceFolders(
  folders: readonly string[],
  additions: readonly string[],
): string[] {
  return uniqueWorkspaceFolders([...folders, ...additions]);
}

/** 移除一个目录；只剩一个时保持原列表（界面同时禁用移除）。 */
export function removeWorkspaceFolder(folders: readonly string[], path: string): string[] {
  if (folders.length <= 1) return [...folders];
  const index = folders.findIndex((folder) => sameWorkspacePath(folder, path));
  if (index < 0) return [...folders];
  return [...folders.slice(0, index), ...folders.slice(index + 1)];
}

/** 设为主目录：把目标目录移到首位，其余保持相对顺序。 */
export function setWorkspaceMainFolder(folders: readonly string[], path: string): string[] {
  const index = folders.findIndex((folder) => sameWorkspacePath(folder, path));
  if (index <= 0) return [...folders];
  return [folders[index]!, ...folders.slice(0, index), ...folders.slice(index + 1)];
}

/** 尚未加入草稿的 VS Code 根目录（按规范化路径比对，保持根目录原顺序）。 */
export function missingWorkspaceRoots(
  folders: readonly string[],
  roots: readonly DirectoryOption[],
): DirectoryOption[] {
  return roots.filter(
    (root) => !folders.some((folder) => sameWorkspacePath(folder, root.path)),
  );
}

/** 某个目录是否在 check 回执的不可用列表里。 */
export function isWorkspaceFolderUnavailable(
  unavailable: readonly string[],
  path: string,
): boolean {
  return unavailable.some((entry) => sameWorkspacePath(entry, path));
}

/** 草稿目录的稳定签名（用于 check 请求的令牌与比较）。 */
export function workspaceFoldersSignature(folders: readonly string[]): string {
  return JSON.stringify(folders.map(normalizeWorkspacePath));
}

/**
 * 工作区基线指纹：只包含会与保存冲突的字段（名称、主路径、完整目录列表、环境）。
 * `sessionCount` 与 `currentId` 随时会变，不参与冲突判断。
 */
export function workspaceFingerprint(workspace: ManagedWorkspace): string {
  return JSON.stringify([
    workspace.workspaceId,
    workspace.title,
    workspace.path,
    workspace.folders ?? null,
    workspace.environmentId ?? null,
  ]);
}

/** 服务端基线是否相对本地基线发生了变化。 */
export function workspaceBaselineChanged(a: ManagedWorkspace, b: ManagedWorkspace): boolean {
  return workspaceFingerprint(a) !== workspaceFingerprint(b);
}

/**
 * 列表行：先列范围内已注册的工作区，再列范围内**没有**任何工作区以它为主目录的
 * VS Code 根目录。注册判定看整份快照（不受搜索影响），同一路径的多个 ID 全部保留。
 */
export function workspaceListRows(
  management: WorkspaceManagement | undefined,
  roots: readonly DirectoryOption[],
  scope: WorkspaceScope,
  query: string,
): WorkspaceListRow[] {
  if (!management) return [];
  const needle = query.trim().toLowerCase();
  const matches = (...values: (string | undefined)[]): boolean =>
    needle === "" || values.some((value) => value !== undefined && value.toLowerCase().includes(needle));
  const inScope = (item: ManagedWorkspace): boolean =>
    scope === "all" || roots.some((root) => sameWorkspacePath(root.path, item.path));

  const labelKey = (item: ManagedWorkspace) => `${normalizeWorkspacePath(item.path)}\0${item.title.trim()}`;
  const counts = new Map<string, number>();
  for (const item of management.items) {
    const key = labelKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows: WorkspaceListRow[] = management.items
    .filter((item) => inScope(item))
    .filter((item) => matches(item.title, item.path, item.workspaceId, ...(item.folders ?? [])))
    .map((workspace) => ({ kind: "workspace", workspace, showId: counts.get(labelKey(workspace))! > 1 }));

  if (scope === "current") {
    const registered = new Set(
      management.items.map((item) => normalizeWorkspacePath(item.path)),
    );
    for (const root of roots) {
      if (registered.has(normalizeWorkspacePath(root.path))) continue;
      if (!matches(root.name, root.path)) continue;
      rows.push({ kind: "root", path: root.path, name: root.name });
    }
  }
  return rows;
}

/** 保存操作：新建不带 `base`，编辑带上打开时的基线，供宿主做并发冲突判定。 */
export function workspaceSaveOperation(
  base: ManagedWorkspace | undefined,
  draft: WorkspaceDraft,
): WorkspaceOperation {
  return {
    kind: "save",
    ...(base ? { base } : {}),
    title: draft.title.trim(),
    folders: [...draft.folders],
  };
}

let requestSequence = 0;

/**
 * 每次请求一个唯一标识。回执只按它消费；模块级序号保证同一页面内不重复，
 * 时间戳让页面重载后的新请求不会撞上旧回执。
 */
export function nextWorkspaceRequestId(generation: number): string {
  requestSequence += 1;
  return `workspace-${generation}-${Date.now().toString(36)}-${requestSequence.toString(36)}`;
}

/** 宿主错误码 → 词典键。 */
export function workspaceFailureTextKey(failure: WorkspaceFailure): WorkspaceFailureTextKey {
  switch (failure) {
    case "stale":
      return "workspaceErrStale";
    case "invalid":
      return "workspaceErrInvalid";
    case "unavailable":
      return "workspaceErrUnavailable";
    case "denied":
      return "workspaceErrDenied";
    case "exists":
      return "workspaceErrExists";
    case "partial":
      return "workspaceErrPartial";
    case "failed":
      return "workspaceErrFailed";
  }
}

/** 界面失败态（宿主错误码或本地冲突）→ 词典键。 */
export function workspaceProblemTextKey(problem: WorkspaceProblem): WorkspaceProblemTextKey {
  if (problem === "conflict") return "workspaceConflictChanged";
  if (problem === "removed") return "workspaceConflictRemoved";
  return workspaceFailureTextKey(problem);
}
