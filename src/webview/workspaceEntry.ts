import type { SessionSummaryView, WorkspaceView, WorkingDirectoryHostView } from "../shared/chat";
import type { ManagedWorkspace, WorkspaceManagement } from "../shared/workspaceManagement";
import { directoryPathKey } from "../shared/workspacePath";
import type { WorkspaceDirView } from "./composerDir";
import { shortDirectoryLabels } from "./directoryLabel";
import { directoryShortName } from "./sessionDir";

/**
 * 工作区管理入口的纯判据（离线可断言，见 `scripts/workspaceEntry.test.ts`）。
 *
 * 这里只把宿主给的工作区注册表和现有目录视图折成界面可直接渲染的行；不写盘、
 * 不注册工作区、不按路径猜归属。会话归属只认 `management.currentId`——宿主按当前
 * 会话（或当前新会话目标）算好的身份；缺失、指向不存在的项或执行主机在远端时都
 * 不提供管理入口，避免把本机目录当成远端执行世界的工作区。
 */

/** 一个工作区当前已知的全部目录：主目录在前，其余按宿主给的顺序去重。 */
export function workspaceFolders(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): string[] {
  const seen = new Set<string>();
  const folders: string[] = [];
  const push = (path: string): void => {
    const trimmed = path.trim();
    if (!trimmed) return;
    const key = directoryPathKey(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    folders.push(path);
  };
  push(workspace.path);
  for (const folder of workspace.folders ?? []) push(folder);
  return folders;
}

/**
 * 主目录之外的附加目录。
 *
 * `folders` 缺省表示环境未到齐，不能把主目录当成完整列表写回；这里只用于展示
 * 数量，所以缺省时显示 0（不猜）。宿主给全量列表（含主目录）或只给附加目录两种
 * 口径都能得到同一个计数：按目录身份排除主目录即可。
 */
export function workspaceAdditionalFolders(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): string[] {
  const main = directoryPathKey(workspace.path);
  return workspaceFolders(workspace).filter((folder) => directoryPathKey(folder) !== main);
}

/** 胶囊 / 菜单上的 `+N` 数量。 */
export function workspaceAdditionalCount(
  workspace: Pick<ManagedWorkspace, "path" | "folders">,
): number {
  return workspaceAdditionalFolders(workspace).length;
}

/**
 * 是否不止一个目录 / 工作区。单根原本隐藏目录标签，管理能力带来多目录时仍要显示
 * 标题目录标签（归属明确时才可点）；同路径多 ID 的工作区也算多个管理对象。
 */
export function managementHasMultipleDirectories(
  management: WorkspaceManagement | undefined,
): boolean {
  if (!management || management.items.length === 0) return false;
  if (management.items.length > 1) return true;
  return workspaceFolders(management.items[0]!).length > 1;
}

export function managedWorkspaceById(
  management: WorkspaceManagement | undefined,
  workspaceId: string | undefined,
): ManagedWorkspace | undefined {
  if (!management || !workspaceId) return undefined;
  return management.items.find((workspace) => workspace.workspaceId === workspaceId);
}

/** 主目录等于 `path` 的全部工作区（同路径多 ID 时全部保留，不按路径去重）。 */
export function managedWorkspacesAtPath(
  management: WorkspaceManagement | undefined,
  path: string,
): ManagedWorkspace[] {
  if (!management) return [];
  const key = directoryPathKey(path);
  return management.items.filter((workspace) => directoryPathKey(workspace.path) === key);
}

function workspaceCoversPath(workspace: ManagedWorkspace, path: string): boolean {
  const key = directoryPathKey(path);
  return workspaceFolders(workspace).some((folder) => directoryPathKey(folder) === key);
}

/** 当前目标目录对应的工作区；同路径多 ID 且没有 `currentId` 时不猜。 */
export function currentManagedWorkspace(
  management: WorkspaceManagement | undefined,
  path: string,
): ManagedWorkspace | undefined {
  if (!management) return undefined;
  if (management.currentId) {
    const current = managedWorkspaceById(management, management.currentId);
    if (current && workspaceCoversPath(current, path)) return current;
  }
  const atPath = managedWorkspacesAtPath(management, path);
  return atPath.length === 1 ? atPath[0] : undefined;
}

/**
 * 「管理当前工作区…」要带去的对象 ID。
 *
 * 未注册根、同路径多 ID 且无 `currentId`、当前项已不存在时返回 `undefined`：抽屉
 * 以空 `initialId` 打开列表，不自动注册、也不拿路径猜一个工作区去编辑。
 */
export function manageWorkspaceIdForPath(
  management: WorkspaceManagement | undefined,
  path: string,
): string | undefined {
  if (!management) return undefined;
  if (management.currentId) {
    const current = managedWorkspaceById(management, management.currentId);
    if (current && workspaceCoversPath(current, path)) return current.workspaceId;
  }
  const atPath = managedWorkspacesAtPath(management, path);
  return atPath.length === 1 ? atPath[0]?.workspaceId : undefined;
}

/** 新会话目录菜单的一行；一个根对应一个已注册工作区，或同路径多个工作区各一行。 */
export interface WorkspaceRootChoice {
  /** React key：同路径多 ID 时按 workspaceId 区分。 */
  key: string;
  /** `switchRoot` 的目录（仍必须是 VS Code 根）。 */
  path: string;
  label: string;
  subtitle: string;
  workspaceId?: string;
  additionalCount: number;
  current: boolean;
}

export function workspaceRootChoices(
  view: WorkspaceDirView,
  management?: WorkspaceManagement,
): WorkspaceRootChoice[] {
  const labels = shortDirectoryLabels(view.roots);
  const choices: WorkspaceRootChoice[] = [];
  view.roots.forEach((root, index) => {
    const key = directoryPathKey(root.path);
    const rootLabel = labels.get(key) ?? root.name ?? root.path;
    const pathCurrent = key === directoryPathKey(view.path);
    const candidates = managedWorkspacesAtPath(management, root.path);
    if (!management || candidates.length === 0) {
      choices.push({
        key: `root:${index}`,
        path: root.path,
        label: rootLabel,
        subtitle: root.path,
        additionalCount: 0,
        current: pathCurrent,
      });
      return;
    }
    if (candidates.length === 1) {
      const workspace = candidates[0]!;
      choices.push({
        key: workspace.workspaceId,
        path: root.path,
        label: rootLabel,
        subtitle: root.path,
        workspaceId: workspace.workspaceId,
        additionalCount: workspaceAdditionalCount(workspace),
        current: pathCurrent,
      });
      return;
    }
    // 同路径多 ID：各自保留一行。标题不同时用标题区分；标题也相同（或都为空）时
    // 追加完整 workspaceId，副文字里也保留 ID，窄栏省略主文字仍可悬停读到完整身份。
    const titleCounts = new Map<string, number>();
    for (const workspace of candidates) {
      const title = workspace.title.trim() || rootLabel;
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    }
    for (const workspace of candidates) {
      const title = workspace.title.trim() || rootLabel;
      const duplicateTitle = (titleCounts.get(title) ?? 0) > 1;
      choices.push({
        key: `${key}\u0000${workspace.workspaceId}`,
        path: root.path,
        label: duplicateTitle ? `${title} · ${workspace.workspaceId}` : title,
        subtitle: duplicateTitle
          ? root.path
          : `${root.path} · ${workspace.workspaceId}`,
        workspaceId: workspace.workspaceId,
        additionalCount: workspaceAdditionalCount(workspace),
        current: pathCurrent && management.currentId === workspace.workspaceId,
      });
    }
  });
  return choices;
}

/** 点一行根目录时要发的 `switchRoot`；当前行返回 `undefined`（不重复发）。 */
export function workspaceRootSwitch(
  choice: WorkspaceRootChoice,
): { type: "switchRoot"; path: string; workspaceId?: string } | undefined {
  if (choice.current) return undefined;
  return {
    type: "switchRoot",
    path: choice.path,
    ...(choice.workspaceId === undefined ? {} : { workspaceId: choice.workspaceId }),
  };
}

/** 已有会话的目录标签可弹出的只读归属信息。 */
export interface SessionWorkspaceAttribution {
  workspace: ManagedWorkspace;
  /** 会话执行目录（本机）；远端主机不进入此结构。 */
  executionDirectory: string;
  /** 该工作区里除执行目录之外的已知目录（含主目录，如果执行目录不是主目录）。 */
  otherFolders: string[];
  /** 执行目录与创建目录不同时的创建目录。 */
  differentCreationDirectory?: string;
}

/**
 * 已有会话的明确归属：必须同时有管理快照、`currentId` 指向存在的工作区、本机执行，
 * 且执行目录或创建目录可读。远端执行主机（`workingDirectoryHost`）不猜；缺
 * `currentId`、指向已删除项或没有目录时也不猜。
 */
export function sessionWorkspaceAttribution(state: {
  workspace?: WorkspaceView;
  session?: SessionSummaryView;
  workingDirectory?: string;
  workingDirectoryHost?: WorkingDirectoryHostView;
}): SessionWorkspaceAttribution | undefined {
  const management = state.workspace?.management;
  if (!management || state.workingDirectoryHost) return undefined;
  const workspace = managedWorkspaceById(management, management.currentId);
  if (!workspace) return undefined;
  const creation = state.session?.cwd?.trim();
  const executionDirectory = state.workingDirectory?.trim() || creation || "";
  if (!executionDirectory) return undefined;
  const otherFolders = workspaceFolders(workspace).filter(
    (folder) => directoryPathKey(folder) !== directoryPathKey(executionDirectory),
  );
  const differentCreationDirectory =
    creation && directoryPathKey(creation) !== directoryPathKey(executionDirectory)
      ? creation
      : undefined;
  return {
    workspace,
    executionDirectory,
    otherFolders,
    ...(differentCreationDirectory === undefined ? {} : { differentCreationDirectory }),
  };
}

/** 明确归属的已有会话目录标签（单根原本隐藏时由调用方按多目录判据决定是否显示）。 */
export function managedSessionDirBadge(state: {
  workspace?: WorkspaceView;
  session?: SessionSummaryView;
  workingDirectory?: string;
  workingDirectoryHost?: WorkingDirectoryHostView;
}):
  | {
      name: string;
      directory: string;
      hostId?: string;
      differentCreationDirectory?: string;
    }
  | undefined {
  const attribution = sessionWorkspaceAttribution(state);
  if (!attribution) return undefined;
  return {
    name: directoryShortName(attribution.executionDirectory),
    directory: attribution.executionDirectory,
    ...(attribution.differentCreationDirectory === undefined
      ? {}
      : { differentCreationDirectory: attribution.differentCreationDirectory }),
  };
}
