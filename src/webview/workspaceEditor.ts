/**
 * 工作区管理抽屉（`WorkspacePanel`）的纯逻辑：根目录范围、落点、草稿运算、请求标识与错误映射。
 *
 * 组件只管渲染与把动作交给宿主；这里的判据都能离线断言，不碰 DOM，也不发 IPC。
 * 路径只用于展示、去重和与 VS Code 根目录比对，**不是工作区身份**——同一路径可以
 * 对应多个 `workspaceId`，列表必须全部保留。
 */
import type { DirectoryOption } from "../shared/chat";
import { directoryPathKey } from "../shared/workspacePath";
import type {
  ManagedWorkspace,
  WorkspaceFailure,
  WorkspaceManagement,
  WorkspaceOperation,
} from "../shared/workspaceManagement";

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
 * 路径比较口径（工作区入口与管理抽屉共用的目录身份）：统一分隔符、压掉重复分隔符、
 * 去掉末尾分隔符；Windows 盘符与 UNC 路径大小写不敏感（POSIX 路径保持大小写敏感）。
 * 不解析 `..`，也不访问文件系统；**不裁剪空白**，POSIX 路径末尾的空格是文件名的一部分。
 */
export function normalizeWorkspacePath(value: string): string {
  // 保留 UNC 的双斜杠和 POSIX 文件名中的反斜杠。
  return directoryPathKey(value).replace(/([^/])\/{2,}/g, "$1/");
}

/** 两个目录路径是否指向同一位置（只做字符串规范化，不做文件系统解析）。 */
export function sameWorkspacePath(a: string, b: string): boolean {
  return normalizeWorkspacePath(a) === normalizeWorkspacePath(b);
}

function isBlankWorkspaceFolder(path: string): boolean {
  return path.trim() === "";
}

/**
 * 编辑与保存用的真实目录列表：原样保留宿主给出的顺序与拼写，不按展示口径去重。
 *
 * 宿主尚未送达环境时退回「只有主目录」的只读展示回退；调用方必须继续用
 * `foldersReady`（`workspace.folders !== undefined`）作为写入门禁，不能把这里的
 * 回退当成完整列表保存回去。
 */
export function workspaceFoldersOf(workspace: ManagedWorkspace): string[] {
  if (workspace.folders !== undefined) return [...workspace.folders];
  return isBlankWorkspaceFolder(workspace.path) ? [] : [workspace.path];
}

/**
 * 只读展示用的目录列表：主目录在前，其余按宿主顺序，按统一目录身份去重；保留首次
 * 出现的原始拼写（POSIX 尾空格有意义）。环境未到齐时只展示已知主目录，不合成附加目录。
 */
export function workspaceFoldersForDisplay(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): string[] {
  return uniqueWorkspaceFolders([workspace.path, ...(workspace.folders ?? [])]);
}

/** 展示口径的附加目录（不含主目录）；只用于计数与展示，不替代编辑草稿的有序列表。 */
export function workspaceAdditionalFolders(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): string[] {
  const main = normalizeWorkspacePath(workspace.path);
  return workspaceFoldersForDisplay(workspace).filter(
    (folder) => normalizeWorkspacePath(folder) !== main,
  );
}

/** 目录总数（含主目录；展示口径，按目录身份去重）。 */
export function workspaceFolderCount(workspace: ManagedWorkspace): number {
  return workspaceFoldersForDisplay(workspace).length;
}

/** 附加目录数（不含主目录；与入口的 `+N` 共用同一份展示口径）。 */
export function workspaceAdditionalCount(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): number {
  return workspaceAdditionalFolders(workspace).length;
}

/** 管理抽屉按 VS Code 根目录的形态：单根直达编辑，多根按根筛选列表，无根列出全部 DSH 工作区。 */
export type WorkspaceRootMode = "single" | "multi" | "all";

export function workspaceRootMode(roots: readonly DirectoryOption[] | undefined): WorkspaceRootMode {
  const count = roots?.length ?? 0;
  return count === 1 ? "single" : count > 1 ? "multi" : "all";
}

/**
 * 工作区是否落在根目录范围内：只按主目录（`path`）匹配，不看附加目录；没有打开任何
 * 根目录时全部 DSH 工作区都在范围内。`local` 不参与判定——远端连接同样按根目录筛选，
 * 只是不能导入、选择或定位本机目录。
 */
export function workspaceInScope(
  item: ManagedWorkspace,
  roots: readonly DirectoryOption[],
): boolean {
  return (
    roots.length === 0 || roots.some((root) => sameWorkspacePath(root.path, item.path))
  );
}

/** 根目录集合的稳定签名（与顺序、重复项无关），用于识别根集合变化。 */
export function workspaceRootsSignature(roots: readonly DirectoryOption[] | undefined): string {
  return JSON.stringify(
    [...new Set((roots ?? []).map((root) => normalizeWorkspacePath(root.path)))].sort(),
  );
}

/** 去掉空串并按规范化路径去重（保留首次出现的原始拼写与顺序）。 */
export function uniqueWorkspaceFolders(folders: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const folder of folders) {
    if (isBlankWorkspaceFolder(folder)) continue;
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

/** 目录是否已经是当前窗口的 VS Code 根目录（按目录身份比对，忽略分隔符与 Windows 大小写）。 */
export function isVscodeRootFolder(
  path: string,
  roots: readonly (DirectoryOption | string)[] | undefined,
): boolean {
  return (roots ?? []).some((root) =>
    sameWorkspacePath(typeof root === "string" ? root : root.path, path),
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

/** 管理抽屉打开时的落点：编辑已有工作区、直接进入新建草稿，或停在列表。 */
export interface WorkspaceLanding {
  view: "list" | "edit";
  /** `direct` 表示从明确目标直达；保存或取消后回聊天（单根模式始终如此）。 */
  origin: "list" | "direct";
  base?: ManagedWorkspace;
  draft: WorkspaceDraft;
  listNotice: "missing" | null;
}

function landingForEditor(
  workspace: ManagedWorkspace,
  origin: WorkspaceLanding["origin"],
): WorkspaceLanding {
  return {
    view: "edit",
    origin,
    base: workspace,
    draft: draftFromWorkspace(workspace),
    listNotice: null,
  };
}

function landingForCreate(root: DirectoryOption): WorkspaceLanding {
  return {
    view: "edit",
    origin: "list",
    draft: createWorkspaceDraft({ title: root.name || root.path, folders: [root.path] }),
    listNotice: null,
  };
}

function landingForList(listNotice: WorkspaceLanding["listNotice"] = null): WorkspaceLanding {
  return { view: "list", origin: "list", draft: createWorkspaceDraft(), listNotice };
}

/**
 * 管理抽屉的初始落点。
 *
 * - 显式 `initialId` 存在且在根目录范围内时优先直达；越界或缺失的 ID 不进入编辑。
 * - 单根：`currentId`（须属于该根）优先，其次该根唯一匹配的工作区；同根多个 ID 且没有
 *   明确身份时只停在包含该根工作区的选择列表，不猜；没有匹配时本机直接进入预填的新建
 *   草稿（不写入），远端只停在空列表提示。
 * - 多根与无根：停在列表（多根只列主目录对应根目录的工作区，无根列全部 DSH）。
 */
export function workspacePanelLanding(
  management: WorkspaceManagement | undefined,
  roots: readonly DirectoryOption[] | undefined,
  initialId?: string,
): WorkspaceLanding {
  if (!management) return landingForList();
  const rootList = roots ?? [];
  const mode = workspaceRootMode(rootList);
  const explicit =
    initialId === undefined
      ? undefined
      : management.items.find((item) => item.workspaceId === initialId);
  if (explicit && workspaceInScope(explicit, rootList)) {
    return landingForEditor(explicit, "direct");
  }
  const missing =
    initialId !== undefined &&
    !management.items.some((item) => item.workspaceId === initialId);
  if (mode !== "single") return landingForList(missing ? "missing" : null);

  const root = rootList[0]!;
  const current =
    management.currentId === undefined
      ? undefined
      : management.items.find((item) => item.workspaceId === management.currentId);
  if (current && workspaceInScope(current, rootList)) {
    return landingForEditor(current, "direct");
  }
  const matches = management.items.filter((item) => sameWorkspacePath(item.path, root.path));
  if (matches.length === 1) return landingForEditor(matches[0]!, "direct");
  if (matches.length > 1) return landingForList(missing ? "missing" : null);
  if (management.local) return landingForCreate(root);
  return landingForList(missing ? "missing" : null);
}

/**
 * 列表行：先列范围内的已注册工作区（主目录匹配根目录；无根时全部 DSH），再列范围内
 * **没有**任何工作区以它为主目录的 VS Code 根目录（仅本机连接，远端不显示本机未注册根）。
 * 注册判定看整份快照（不受搜索影响），同一路径的多个 ID 全部保留。
 */
export function workspaceListRows(
  management: WorkspaceManagement | undefined,
  roots: readonly DirectoryOption[] | undefined,
  query: string,
): WorkspaceListRow[] {
  if (!management) return [];
  const rootList = roots ?? [];
  const needle = query.trim().toLowerCase();
  const matches = (...values: (string | undefined)[]): boolean =>
    needle === "" || values.some((value) => value !== undefined && value.toLowerCase().includes(needle));

  const labelKey = (item: ManagedWorkspace) => `${normalizeWorkspacePath(item.path)}\0${item.title.trim()}`;
  const counts = new Map<string, number>();
  for (const item of management.items) {
    const key = labelKey(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows: WorkspaceListRow[] = management.items
    .filter((item) => workspaceInScope(item, rootList))
    .filter((item) => matches(item.title, item.path, item.workspaceId, ...(item.folders ?? [])))
    .map((workspace) => ({ kind: "workspace", workspace, showId: counts.get(labelKey(workspace))! > 1 }));

  if (rootList.length > 0 && management.local) {
    const registered = new Set(
      management.items.map((item) => normalizeWorkspacePath(item.path)),
    );
    const seenRoots = new Set<string>();
    for (const root of rootList) {
      const key = normalizeWorkspacePath(root.path);
      if (seenRoots.has(key)) continue;
      seenRoots.add(key);
      if (registered.has(key)) continue;
      if (!matches(root.name, root.path)) continue;
      rows.push({ kind: "root", path: root.path, name: root.name });
    }
  }
  return rows;
}

/**
 * 保存操作：新建不带 `base`，编辑带上打开时的基线，供宿主做并发冲突判定。
 * `vscodeRoots` 是本次保存成功后要同时追加为 VS Code 根目录的已确认目录，只保留
 * 当前草稿里仍存在的项；用草稿的原始拼写回传，空列表不发送该字段。
 */
export function workspaceSaveOperation(
  base: ManagedWorkspace | undefined,
  draft: WorkspaceDraft,
  vscodeRoots: readonly string[] = [],
): WorkspaceOperation {
  const confirmed = draft.folders.filter((folder) =>
    vscodeRoots.some((root) => sameWorkspacePath(root, folder)),
  );
  return {
    kind: "save",
    ...(base ? { base } : {}),
    title: draft.title.trim(),
    folders: [...draft.folders],
    ...(confirmed.length > 0 ? { vscodeRoots: [...confirmed] } : {}),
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
