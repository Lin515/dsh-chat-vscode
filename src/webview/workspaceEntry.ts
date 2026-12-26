import type { SessionSummaryView, WorkspaceView, WorkingDirectoryHostView } from "../shared/chat";
import type { ManagedWorkspace, WorkspaceManagement } from "../shared/workspaceManagement";
import { directoryPathKey } from "../shared/workspacePath";
import type { WorkspaceDirView } from "./composerDir";
import { shortDirectoryLabels } from "./directoryLabel";
import { directoryShortName } from "./sessionDir";
import {
  workspaceAdditionalCount,
  workspaceAdditionalFolders,
  workspaceFoldersForDisplay as workspaceFolders,
  workspaceInScope,
} from "./workspaceEditor";

export { workspaceAdditionalCount, workspaceAdditionalFolders, workspaceFolders };

/**
 * 工作区管理入口的纯判据（离线可断言，见 `scripts/workspaceEntry.test.ts`）。
 *
 * 这里只把宿主给的工作区注册表和现有目录视图折成界面可直接渲染的行；不写盘、
 * 不注册工作区、不按路径猜归属。会话归属只认 `management.currentId`——宿主按当前
 * 会话（或当前新会话目标）算好的身份；缺失、指向不存在的项或执行主机在远端时都
 * 不提供管理入口，避免把本机目录当成远端执行世界的工作区。
 */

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
  return management.items.filter(
    (workspace) => directoryPathKey(workspace.path) === key,
  );
}

function workspaceCoversPath(workspace: ManagedWorkspace, path: string): boolean {
  const key = directoryPathKey(path);
  return workspaceFolders(workspace).some(
    (folder) => directoryPathKey(folder) === key,
  );
}

/**
 * 只按管理快照的 `currentId` 认当前归属：ID 缺失、指向已删除项或该工作区不覆盖此路径
 * 都返回 undefined。唯一路径匹配不能用来推断会话归属或展示其附加目录计数。
 */
export function explicitManagedWorkspace(
  management: WorkspaceManagement | undefined,
  path: string,
): ManagedWorkspace | undefined {
  if (!management?.currentId) return undefined;
  const current = managedWorkspaceById(management, management.currentId);
  return current && workspaceCoversPath(current, path) ? current : undefined;
}

/**
 * 当前目标目录对应的工作区，供「管理当前工作区…」快捷入口使用：先认显式
 * `currentId`，没有时接受该路径唯一的已注册工作区（只是管理快捷入口，不是会话归属）；
 * 同路径多 ID 且没有 `currentId` 时不猜。
 */
export function currentManagedWorkspace(
  management: WorkspaceManagement | undefined,
  path: string,
): ManagedWorkspace | undefined {
  if (!management) return undefined;
  const current = explicitManagedWorkspace(management, path);
  if (current) return current;
  const atPath = managedWorkspacesAtPath(management, path);
  return atPath.length === 1 ? atPath[0] : undefined;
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
        // 有管理快照时，未注册根只在没有显式工作区身份时按路径认当前根；已绑定到
        // 别的工作区的空壳即使停在同一路径，也不能把这一行误勾成不可点。
        current: management ? pathCurrent && management.currentId === undefined : pathCurrent,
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
        current: pathCurrent && management.currentId === workspace.workspaceId,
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
  /** 移出 VS Code 的工作区仍显示会话归属，但不提供直达编辑入口。 */
  canManage: boolean;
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
  const creationValue = state.session?.cwd;
  const creation =
    creationValue !== undefined && creationValue.trim() !== "" ? creationValue : undefined;
  const workingValue = state.workingDirectory;
  const workingDirectory =
    workingValue !== undefined && workingValue.trim() !== "" ? workingValue : undefined;
  const executionDirectory = workingDirectory ?? creation ?? "";
  if (!executionDirectory) return undefined;
  const otherFolders = workspaceFolders(workspace).filter(
    (folder) => directoryPathKey(folder) !== directoryPathKey(executionDirectory),
  );
  const differentCreationDirectory =
    creation &&
    directoryPathKey(creation) !== directoryPathKey(executionDirectory)
      ? creation
      : undefined;
  return {
    workspace,
    canManage: workspaceInScope(workspace, state.workspace?.roots ?? []),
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
