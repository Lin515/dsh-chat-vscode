import type { DirectoryOption, WorkspaceView } from "../../shared/chat";
import type {
  ManagedWorkspace,
  WorkspaceOperation,
  WorkspaceRequest,
  WorkspaceResult,
} from "../../shared/workspaceManagement";
import {
  addWorkspaceFolders,
  createWorkspaceDraft,
  draftFromWorkspace,
  isVscodeRootFolder,
  missingWorkspaceRoots,
  removeWorkspaceFolder,
  sameFolderList,
  sameWorkspacePath,
  setWorkspaceMainFolder,
  workspaceDraftDirty,
  workspaceFingerprint,
  workspaceFoldersSignature,
  workspaceInScope,
  workspacePanelLanding,
  workspaceRootMode,
  workspaceRootsSignature,
  workspaceSaveOperation,
  type WorkspaceLanding,
  type WorkspaceProblem,
} from "../workspaceEditor";

/**
 * 工作区管理抽屉的纯状态判据（不碰 DOM、不发 IPC）。
 *
 * 阻断态（并发修改 / 已删除 / 保存回执 stale）只由用户显式重新加载、取消或重新落点解除；
 * 目录校验、选择目录或定位失败不得把它覆盖成可保存的普通错误。
 */
export function isBlockingWorkspaceProblem(
  problem: WorkspaceProblem | null | undefined,
): boolean {
  return problem === "conflict" || problem === "removed" || problem === "stale";
}

/**
 * 环境未到齐（基线没有 `folders`）时，环境增量到达能否直接补全基线。
 *
 * 仅当原基线确实缺目录、工作区身份与主目录不变、服务端标题也未变时才成立；原基线若
 * 已有 `environmentId`，到达的环境必须是同一个 ID（换 ID 不算补全）。主目录按规范化
 * 路径比较，允许同一目录的不同分隔符 / 大小写拼写。调用方随后把完整目录写入草稿的
 * 目录列表，但保留用户已输入的名称。真实并发（服务端标题变了）与移除不满足这里，
 * 继续走原有冲突 / 移除路径。
 */
export function canCompleteWorkspaceFolders(
  base: ManagedWorkspace,
  incoming: ManagedWorkspace,
): boolean {
  return (
    base.workspaceId === incoming.workspaceId &&
    base.folders === undefined &&
    incoming.folders !== undefined &&
    incoming.environmentId !== undefined &&
    (base.environmentId === undefined || incoming.environmentId === base.environmentId) &&
    incoming.title === base.title &&
    sameWorkspacePath(base.path, incoming.path)
  );
}

type WorkspaceSnapshot = Pick<WorkspaceView, "management" | "path" | "roots">;
type CreateSeed = NonNullable<Parameters<typeof createWorkspaceDraft>[0]>;

interface PendingRequest {
  request: WorkspaceRequest;
  /** 仍占用请求槽，但权限 / 目录资格已失效的本机回执不再改变草稿。 */
  obsolete?: true;
}

interface WorkspacePanelState extends WorkspaceLanding {
  snapshot: WorkspaceSnapshot;
  rootsKey: string;
  pending: PendingRequest | null;
  problem: WorkspaceProblem | null;
  unavailable: string[];
  pendingVscodeRoots: string[];
  /** 最近看到的镜像指纹，不一定等于基线（保存回执可先于快照）。 */
  observed: string | null;
  /** 上次请求校验的目录。补齐、重新加载或重查会作废此资格，不提前释放请求槽。 */
  checkedFoldersKey: string | null;
  /** 单根 / 直达退出只通知抽屉关闭，不切到列表，也不接受卸载前的迟到动作。 */
  closed?: true;
}

export type WorkspaceRequestIntent =
  | { kind: "check" | "pick" | "save" }
  | { kind: "reveal" | "toggleRoot"; path: string };

export type WorkspacePanelEvent =
  | { type: "observe"; snapshot: WorkspaceSnapshot; result?: WorkspaceResult }
  | { type: "open"; workspaceId: string; origin: WorkspaceLanding["origin"] }
  | { type: "create"; seed?: CreateSeed }
  | { type: "createFromList" | "back" | "cancel" | "reload" | "refocus" }
  | { type: "rename"; title: string }
  | { type: "importRoots"; paths?: readonly string[] }
  | { type: "setMain" | "remove"; path: string }
  | { type: "request"; intent: WorkspaceRequestIntent; requestId: string };

type WorkspacePanelChange =
  | { kind: "landing" | "reload" | "mirror" | "save-stale" | "reordered" | "close" }
  | { kind: "added"; path: string }
  | { kind: "removed"; at: number };

interface WorkspacePanelTransition {
  state: WorkspacePanelState;
  change?: WorkspacePanelChange;
  request?: WorkspaceRequest;
}

const NO_ROOTS: readonly DirectoryOption[] = [];

function land(snapshot: WorkspaceSnapshot, landing: WorkspaceLanding): WorkspacePanelState {
  return {
    ...landing,
    snapshot,
    rootsKey: workspaceRootsSignature(snapshot.roots),
    pending: null,
    problem: null,
    unavailable: [],
    pendingVscodeRoots: [],
    observed: landing.base ? workspaceFingerprint(landing.base) : null,
    checkedFoldersKey: null,
  };
}

export function createWorkspacePanelState(snapshot: WorkspaceSnapshot, initialId?: string): WorkspacePanelState {
  return land(snapshot, workspacePanelLanding(snapshot.management, snapshot.roots, initialId));
}

function toLanding(state: WorkspacePanelState, landing: WorkspaceLanding): WorkspacePanelTransition {
  return { state: land(state.snapshot, landing), change: { kind: "landing" } };
}

function closeEditor(state: WorkspacePanelState): WorkspacePanelTransition {
  return workspaceRootMode(state.snapshot.roots) === "single" || state.origin === "direct"
    ? { state: { ...state, closed: true, pending: null, pendingVscodeRoots: [] }, change: { kind: "close" } }
    : toLanding(state, { view: "list", origin: "list", draft: createWorkspaceDraft(), listNotice: null });
}

const foldersReady = ({ base }: WorkspacePanelState): boolean => base === undefined || base.folders !== undefined;
const isSaving = ({ pending }: WorkspacePanelState): boolean => pending?.request.operation.kind === "save";
const hasLocalAccess = ({ snapshot }: WorkspacePanelState): boolean => snapshot.management?.local === true;
const containsPath = (paths: readonly string[], path: string): boolean =>
  paths.some((entry) => sameWorkspacePath(entry, path));

function canSave(state: WorkspacePanelState, dirty: boolean, titleValid: boolean): boolean {
  return !state.closed && state.view === "edit" && state.snapshot.management !== undefined && state.pending === null &&
    dirty && titleValid && state.draft.folders.length > 0 && foldersReady(state) && !isBlockingWorkspaceProblem(state.problem);
}

const draftTitleValid = ({ draft }: WorkspacePanelState): boolean => draft.title.trim().length > 0;
// 仅标记加入 VS Code 也算未保存；撤回最后一项后恢复原草稿的退出与保存规则。
const isDirty = (state: WorkspacePanelState): boolean =>
  state.pendingVscodeRoots.length > 0 || workspaceDraftDirty(state.base, state.draft);

export function readWorkspacePanel(state: WorkspacePanelState) {
  const { snapshot, view, origin, base, draft, listNotice, problem, pendingVscodeRoots } = state;
  const { management } = snapshot;
  const roots = snapshot.roots ?? NO_ROOTS;
  const local = hasLocalAccess(state);
  const dirty = isDirty(state);
  const titleValid = draftTitleValid(state);
  return {
    management, local, view, origin, base, draft, listNotice, problem, pendingVscodeRoots, dirty, titleValid,
    mode: workspaceRootMode(roots),
    saving: isSaving(state),
    busy: state.pending !== null,
    foldersReady: foldersReady(state),
    canSave: canSave(state, dirty, titleValid),
    canReload: base !== undefined && (problem === "conflict" || problem === "stale"),
    unavailableNow: state.unavailable,
    currentVscodeRoots: roots,
    remainingRoots: local ? missingWorkspaceRoots(draft.folders, roots) : [],
  };
}

function mirrorItem(state: WorkspacePanelState, workspaceId = state.base?.workspaceId): ManagedWorkspace | undefined {
  return state.snapshot.management?.items.find((entry) => entry.workspaceId === workspaceId);
}

function validRootMark(state: WorkspacePanelState, path: string): boolean {
  return hasLocalAccess(state) && state.problem !== "removed" && containsPath(state.draft.folders, path) &&
    !isVscodeRootFolder(path, state.snapshot.roots);
}

function cleanRootMarks(state: WorkspacePanelState): WorkspacePanelState {
  const pendingVscodeRoots = state.pendingVscodeRoots.filter((path) => validRootMark(state, path));
  let { pending } = state;
  if (pending && !pending.obsolete) {
    const op = pending.request.operation;
    if ((op.kind === "setVscodeRootPending" && !validRootMark(state, op.path)) ||
        (op.kind === "pick" && (!hasLocalAccess(state) || state.problem === "removed"))) {
      pending = { ...pending, obsolete: true };
    }
  }
  if (pendingVscodeRoots.length === state.pendingVscodeRoots.length && pending === state.pending) return state;
  return { ...state, pendingVscodeRoots, pending };
}

function ordinaryProblem(state: WorkspacePanelState, problem: WorkspaceProblem | null): WorkspacePanelState {
  return isBlockingWorkspaceProblem(state.problem) || state.problem === problem ? state : { ...state, problem };
}

function replaceFolders(state: WorkspacePanelState, folders: string[]): WorkspacePanelState {
  return cleanRootMarks(ordinaryProblem({
    ...state,
    draft: { ...state.draft, folders },
    unavailable: state.unavailable.filter((path) => containsPath(folders, path)),
  }, null));
}

function addFolders(state: WorkspacePanelState, paths: readonly string[]): WorkspacePanelTransition {
  const previous = state.draft.folders;
  const folders = addWorkspaceFolders(previous, paths);
  if (folders.length === previous.length) return { state };
  const path = folders.find((folder) => !containsPath(previous, folder));
  return { state: replaceFolders(state, folders), ...(path && { change: { kind: "added", path } }) };
}

function recordRootMark(state: WorkspacePanelState, path: string, pending: boolean): WorkspacePanelState {
  return cleanRootMarks({
    ...state,
    pendingVscodeRoots: pending
      ? addWorkspaceFolders(state.pendingVscodeRoots, [path])
      : state.pendingVscodeRoots.filter((entry) => !sameWorkspacePath(entry, path)),
  });
}

function reconcileMirror(state: WorkspacePanelState): WorkspacePanelTransition {
  const { base, draft } = state;
  if (state.closed || state.view !== "edit" || !base || !state.snapshot.management || isSaving(state)) return { state };
  const item = mirrorItem(state);
  const observed = item ? workspaceFingerprint(item) : null;
  if (observed === state.observed) return { state };
  const next = { ...state, observed };
  if (!item) return { state: cleanRootMarks({ ...next, problem: "removed" }) };
  if (isBlockingWorkspaceProblem(state.problem) || observed === workspaceFingerprint(base)) return { state: next };

  const completesFolders = canCompleteWorkspaceFolders(base, item);
  if (!completesFolders && workspaceDraftDirty(base, draft)) return { state: { ...next, problem: "conflict" } };
  return {
    state: cleanRootMarks({
      ...next,
      base: item,
      draft: completesFolders ? { ...draft, folders: [...item.folders!] } : draftFromWorkspace(item),
      unavailable: [],
      problem: completesFolders ? null : next.problem,
      checkedFoldersKey: null,
    }),
    change: { kind: "mirror" },
  };
}

function acceptResult(state: WorkspacePanelState, result?: WorkspaceResult): WorkspacePanelTransition {
  const pending = state.pending;
  if (!result || pending?.request.requestId !== result.requestId) return { state };
  const next: WorkspacePanelState = { ...state, pending: null };
  if (pending.obsolete) return { state: next };

  const op = pending.request.operation;
  switch (op.kind) {
    case "check":
      // 环境补齐 / 重新加载或目录变化后，成功与失败都不能套用旧校验。
      if (next.checkedFoldersKey === null || !sameFolderList(op.folders, next.draft.folders)) {
        return { state: next };
      }
      return { state: result.error
        ? ordinaryProblem({ ...next, unavailable: [] }, result.error)
        : { ...next, unavailable: (result.unavailable ?? []).filter((path) => containsPath(op.folders, path)) } };
    case "pick": {
      if (result.error) return { state: ordinaryProblem(next, result.error) };
      if (!result.path || !foldersReady(next)) return { state: next };
      const added = addFolders(next, [result.path]);
      // 重选已有目录不新增目录行，但仍采纳这次原生确认。
      return result.vscodeRoot ? { ...added, state: recordRootMark(added.state, result.path, true) } : added;
    }
    case "reveal":
      return { state: result.error ? ordinaryProblem(next, result.error) : next };
    case "setVscodeRootPending":
      return { state: result.error
        ? ordinaryProblem(next, result.error)
        : recordRootMark(next, op.path, result.vscodeRoot === true) };
    case "save": {
      if (!result.error) return closeEditor(next);
      const saved = (result.error === "partial" || result.error === "stale") ? result.saved : undefined;
      return {
        state: {
          ...next,
          ...(saved && { base: saved, observed: saved.workspaceId === next.base?.workspaceId ? next.observed : null }),
          problem: result.error === "stale" && saved ? "conflict" : result.error,
          checkedFoldersKey: result.error === "partial" || saved !== undefined || result.error === "unavailable"
            ? null
            : next.checkedFoldersKey,
        },
        ...(result.error === "stale" && { change: { kind: "save-stale" } }),
      };
    }
  }
}

function staysInScope(state: WorkspacePanelState): boolean {
  const roots = state.snapshot.roots ?? NO_ROOTS;
  if (state.view !== "edit") return false;
  if (state.base) {
    const item = mirrorItem(state);
    return item !== undefined && workspaceInScope(item, roots);
  }
  return roots.length === 0 || (state.draft.folders[0] !== undefined && isVscodeRootFolder(state.draft.folders[0], roots));
}

function observe(
  state: WorkspacePanelState,
  snapshot: WorkspaceSnapshot,
  result?: WorkspaceResult,
): WorkspacePanelTransition {
  if (state.snapshot.management?.generation !== snapshot.management?.generation) {
    return { state: createWorkspacePanelState(snapshot), change: { kind: "landing" } };
  }
  let update: WorkspacePanelTransition = { state };
  if (snapshot !== state.snapshot) {
    const rootsKey = workspaceRootsSignature(snapshot.roots);
    const next = cleanRootMarks({ ...state, snapshot, rootsKey });
    if (rootsKey !== state.rootsKey && snapshot.management && !staysInScope(next)) {
      return { state: createWorkspacePanelState(snapshot), change: { kind: "landing" } };
    }
    update = reconcileMirror(next);
  }
  // 先应用非保存镜像更新再接回执（例如同批次补齐环境并回了旧 check）；保存仍在途时，
  // 镜像先暂存，等回执校正基线后再对账，避免把自身写入误判成并发修改。
  const receipt = acceptResult(update.state, result);
  const settled = isSaving(state) && !isSaving(receipt.state) ? reconcileMirror(receipt.state) : receipt;
  return { ...settled, change: settled.change ?? receipt.change ?? update.change };
}

function operationFor(state: WorkspacePanelState, intent: WorkspaceRequestIntent): WorkspaceOperation | undefined {
  if (intent.kind === "save") {
    return canSave(state, isDirty(state), draftTitleValid(state))
      ? workspaceSaveOperation(state.base, state.draft, state.pendingVscodeRoots)
      : undefined;
  }
  if (state.view !== "edit" || !state.snapshot.management || state.pending) return;
  switch (intent.kind) {
    case "check":
      if (state.draft.folders.length && state.checkedFoldersKey !== workspaceFoldersSignature(state.draft.folders)) {
        return { kind: "check", folders: [...state.draft.folders] };
      }
      return;
    case "pick":
      return hasLocalAccess(state) && foldersReady(state) ? { kind: "pick" } : undefined;
    case "reveal":
      return hasLocalAccess(state) && containsPath(state.draft.folders, intent.path) ? { kind: "reveal", path: intent.path } : undefined;
    case "toggleRoot": {
      if (!foldersReady(state) || !validRootMark(state, intent.path)) return;
      const pending = !containsPath(state.pendingVscodeRoots, intent.path);
      if (pending && containsPath(state.unavailable, intent.path)) return;
      return {
        kind: "setVscodeRootPending",
        ...(state.base && { workspaceId: state.base.workspaceId }),
        path: intent.path,
        pending,
      };
    }
  }
}

/** 纯转移。适配器同步提交返回的状态，再投递 request；所有请求都先占同一槽。 */
export function stepWorkspacePanel(state: WorkspacePanelState, event: WorkspacePanelEvent): WorkspacePanelTransition {
  if (state.closed) return { state };
  switch (event.type) {
    case "observe":
      return observe(state, event.snapshot, event.result);
    case "request": {
      const operation = operationFor(state, event.intent);
      const management = state.snapshot.management;
      if (!operation || !management) return { state };
      const request: WorkspaceRequest = { type: "workspace/manage", generation: management.generation, requestId: event.requestId, operation };
      const next = {
        ...state,
        pending: { request },
        checkedFoldersKey: operation.kind === "check" ? workspaceFoldersSignature(operation.folders) : state.checkedFoldersKey,
      };
      return {
        state: operation.kind === "save" || operation.kind === "setVscodeRootPending" ? ordinaryProblem(next, null) : next,
        request,
      };
    }
    case "open": {
      const base = mirrorItem(state, event.workspaceId);
      if (!base || !workspaceInScope(base, state.snapshot.roots ?? NO_ROOTS)) return { state };
      return toLanding(state, { view: "edit", origin: event.origin, base, draft: draftFromWorkspace(base), listNotice: null });
    }
    case "createFromList": {
      const roots = state.snapshot.roots ?? NO_ROOTS;
      const root = roots.find((entry) => sameWorkspacePath(entry.path, state.snapshot.path)) ?? roots[0];
      return stepWorkspacePanel(state, { type: "create", seed: root && { title: root.name || root.path, folders: [root.path] } });
    }
    case "create":
      return hasLocalAccess(state)
        ? toLanding(state, { view: "edit", origin: "list", draft: createWorkspaceDraft(event.seed), listNotice: null })
        : { state };
    case "back":
      return isSaving(state) ? { state } : toLanding(state, { view: "list", origin: "list", draft: createWorkspaceDraft(), listNotice: null });
    case "cancel":
      return isSaving(state) ? { state } : closeEditor(state);
    case "reload": {
      if (!state.base || isSaving(state)) return { state };
      const base = mirrorItem(state);
      return base ? {
        state: {
          ...state, base, draft: draftFromWorkspace(base), observed: workspaceFingerprint(base),
          pending: state.pending && { ...state.pending, obsolete: true },
          unavailable: [], pendingVscodeRoots: [], problem: null, checkedFoldersKey: null,
        },
        change: { kind: "reload" },
      } : { state: cleanRootMarks({ ...state, observed: null, problem: "removed" }) };
    }
    case "refocus":
      return { state: state.pending || state.checkedFoldersKey === null ? state : { ...state, checkedFoldersKey: null } };
    case "rename":
      return { state: state.view === "edit" && !isSaving(state)
        ? ordinaryProblem({ ...state, draft: { ...state.draft, title: event.title } }, null)
        : state };
    case "importRoots": {
      if (!hasLocalAccess(state) || !foldersReady(state) || isSaving(state) || state.view !== "edit") return { state };
      const roots = state.snapshot.roots ?? NO_ROOTS;
      const paths = event.paths?.filter((path) => isVscodeRootFolder(path, roots)) ?? roots.map((root) => root.path);
      return addFolders(state, paths);
    }
    case "setMain": {
      if (!foldersReady(state) || isSaving(state) || containsPath(state.unavailable, event.path)) return { state };
      const folders = setWorkspaceMainFolder(state.draft.folders, event.path);
      return { state: sameFolderList(folders, state.draft.folders) ? state : replaceFolders(state, folders), change: { kind: "reordered" } };
    }
    case "remove": {
      if (!foldersReady(state) || isSaving(state) || state.draft.folders.length <= 1) return { state };
      const at = state.draft.folders.findIndex((path) => sameWorkspacePath(path, event.path));
      if (at < 0) return { state };
      return { state: replaceFolders(state, removeWorkspaceFolder(state.draft.folders, event.path)), change: { kind: "removed", at } };
    }
  }
}
