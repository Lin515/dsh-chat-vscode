import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceView } from "../../shared/chat";
import type {
  ManagedWorkspace,
  WorkspaceFailure,
  WorkspaceOperation,
  WorkspaceResult,
} from "../../shared/workspaceManagement";
import { post } from "../bridge";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { useTexts } from "../texts";
import {
  addWorkspaceFolders,
  createWorkspaceDraft,
  draftFromWorkspace,
  isVscodeRootFolder,
  missingWorkspaceRoots,
  nextWorkspaceRequestId,
  normalizeWorkspacePath,
  removeWorkspaceFolder,
  sameFolderList,
  sameWorkspacePath,
  setWorkspaceMainFolder,
  workspaceDraftDirty,
  workspaceFingerprint,
  workspaceFoldersSignature,
  workspaceInScope,
  workspaceListRows,
  workspacePanelLanding,
  workspaceProblemTextKey,
  workspaceRootMode,
  workspaceRootsSignature,
  workspaceSaveOperation,
  type WorkspaceDraft,
  type WorkspaceLanding,
  type WorkspaceProblem,
} from "../workspaceEditor";
import {
  canCompleteWorkspaceFolders,
  isBlockingWorkspaceProblem,
} from "./workspacePanelState";

export interface WorkspacePanelProps {
  workspace: WorkspaceView;
  initialId?: string;
  result?: WorkspaceResult;
  onClose: () => void;
}

interface PendingRequest {
  requestId: string;
  operation: WorkspaceOperation;
  /** check 请求发出时的目录快照；回执回来时目录已变就不套用旧结果。 */
  folders?: string[];
}

type DiscardIntent = "close" | "back" | "cancel" | "reload";

type FocusTarget =
  | { kind: "folder"; pathKey: string }
  | { kind: "add" }
  | { kind: "name" };

/**
 * 工作区管理抽屉的请求状态机。
 *
 * 所有 `workspace/manage` 请求严格单在途；单槽 `result` 只按本次 `requestId` 消费一次。
 * 保存回执里只有 `partial` 仍允许直接重试；`stale` 且带回 `saved` 表示真实并发下已有
 * 成功写：更新基线但保留草稿并进入阻断态，必须重新加载后才能继续编辑，绝不自动提交。
 * 阻断态也不能被目录校验 / 选目录 / 定位的错误覆盖。
 */
export function useWorkspacePanel({
  workspace,
  initialId,
  result,
  onClose,
}: WorkspacePanelProps) {
  const texts = useTexts();
  const management = workspace.management;
  const local = management?.local === true;
  const roots = useMemo(() => workspace.roots ?? [], [workspace.roots]);
  const mode = workspaceRootMode(roots);
  const rootsKey = workspaceRootsSignature(roots);
  const [landing] = useState<WorkspaceLanding>(() =>
    workspacePanelLanding(management, roots, initialId),
  );

  const [view, setView] = useState<"list" | "edit">(landing.view);
  const [origin, setOrigin] = useState<"list" | "direct">(landing.origin);
  const [query, setQuery] = useState("");
  const [listNotice, setListNotice] = useState<"missing" | null>(landing.listNotice);
  const [base, setBase] = useState<ManagedWorkspace | undefined>(landing.base);
  const [draft, setDraft] = useState<WorkspaceDraft>(landing.draft);
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  /** 本页同意“保存后同时加入 VS Code”的目录（选择器询问或目录行快捷添加）；取消、移除即失效。 */
  const [vscodeRoots, setVscodeRoots] = useState<string[]>([]);
  /** 立即追加请求已被宿主接受，但 VS Code 根目录投影还没回来：期间不并发再次追加。 */
  const [vscodeRootUpdating, setVscodeRootUpdating] = useState(false);
  const [problem, setProblem] = useState<WorkspaceProblem | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [discardIntent, setDiscardIntent] = useState<DiscardIntent | null>(null);
  const [checkNonce, setCheckNonce] = useState(0);
  const [focusTick, setFocusTick] = useState(0);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const stayRef = useRef<HTMLButtonElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const menuTriggers = useRef(new Map<string, HTMLButtonElement>());
  const pendingRef = useRef<PendingRequest | null>(null);
  const consumedRef = useRef<string | null>(null);
  const observedServerRef = useRef<string | null>(
    landing.base ? workspaceFingerprint(landing.base) : null,
  );
  const lastCheckTokenRef = useRef("");
  const lastRootsKeyRef = useRef(rootsKey);
  const previousMenuRef = useRef<string | null>(null);
  const skipMenuRestoreRef = useRef(false);
  const pendingFocusRef = useRef<FocusTarget | null>(null);
  const workspaceSeenRef = useRef(workspace);

  const saving = pending?.operation.kind === "save";
  const busy = pending !== null;
  const pendingVscodeRoots = useMemo(
    () =>
      vscodeRoots.filter(
        (path) =>
          draft.folders.some((folder) => sameWorkspacePath(folder, path)) &&
          !isVscodeRootFolder(path, roots),
      ),
    [vscodeRoots, draft.folders, roots],
  );
  // 目录行快捷添加在草稿有改动时先记为“保存后加入”；即使草稿随后恢复原样，待加入
  // 本身也让保存保持可用，用户点击保存即可只追加根目录。
  const draftDirty = workspaceDraftDirty(base, draft);
  const dirty = draftDirty || (base !== undefined && pendingVscodeRoots.length > 0);
  const foldersReady = base === undefined || base.folders !== undefined;
  const titleValid = draft.title.trim().length > 0;
  const foldersKey = workspaceFoldersSignature(draft.folders);
  const blocked = isBlockingWorkspaceProblem(problem);
  const canSave =
    dirty &&
    titleValid &&
    draft.folders.length > 0 &&
    foldersReady &&
    !blocked &&
    pending === null;

  const rows = useMemo(
    () => workspaceListRows(management, roots, query),
    [management, roots, query],
  );
  const unavailableNow = useMemo(
    () =>
      unavailable.filter((entry) =>
        draft.folders.some((folder) => sameWorkspacePath(folder, entry)),
      ),
    [unavailable, draft.folders],
  );
  const remainingRoots = useMemo(
    () => (local ? missingWorkspaceRoots(draft.folders, roots) : []),
    [local, draft.folders, roots],
  );
  const emptyText =
    query.trim() !== ""
      ? texts.workspaceSearchEmpty
      : mode === "all"
        ? texts.workspaceListEmpty
        : texts.workspaceCurrentScopeEmpty;
  const problemText = problem ? texts[workspaceProblemTextKey(problem)] : null;
  const canReload = base !== undefined && (problem === "conflict" || problem === "stale");

  const requestFocus = useCallback((target: FocusTarget): void => {
    pendingFocusRef.current = target;
    setFocusTick((tick) => tick + 1);
  }, []);

  const bumpCheck = useCallback((): void => {
    lastCheckTokenRef.current = "";
    setCheckNonce((nonce) => nonce + 1);
  }, []);

  /** 非保存请求失败只记录普通错误；已有阻断态时保持原阻断提示与保存禁用。 */
  const reportOperationError = (failure: WorkspaceFailure): void => {
    setProblem((previous) =>
      isBlockingWorkspaceProblem(previous) ? previous : failure,
    );
  };

  const send = useCallback(
    (operation: WorkspaceOperation): boolean => {
      if (!management || pendingRef.current) return false;
      if ((operation.kind === "pick" || operation.kind === "reveal") && !management.local) {
        return false;
      }
      const requestId = nextWorkspaceRequestId(management.generation);
      const request: PendingRequest = {
        requestId,
        operation,
        ...(operation.kind === "check" ? { folders: [...operation.folders] } : {}),
      };
      pendingRef.current = request;
      setPending(request);
      post({
        type: "workspace/manage",
        generation: management.generation,
        requestId,
        operation,
      });
      return true;
    },
    [management],
  );

  const changeDraft = (updater: (previous: WorkspaceDraft) => WorkspaceDraft): void => {
    setDraft((previous) => updater(previous));
    setProblem((previous) =>
      previous && !isBlockingWorkspaceProblem(previous) ? null : previous,
    );
  };

  const replaceFolders = (next: string[]): void => {
    changeDraft((previous) => ({ ...previous, folders: next }));
    setVscodeRoots((previous) => {
      if (previous.length === 0) return previous;
      const kept = previous.filter((root) =>
        next.some((folder) => sameWorkspacePath(folder, root)),
      );
      return kept.length === previous.length ? previous : kept;
    });
    setUnavailable((previous) => {
      if (previous.length === 0) return previous;
      const kept = previous.filter((entry) =>
        next.some((folder) => sameWorkspacePath(folder, entry)),
      );
      return kept.length === previous.length ? previous : kept;
    });
  };

  const addFoldersFromPaths = (paths: readonly string[]): boolean => {
    if (!foldersReady) return false;
    const previous = draft.folders;
    const next = addWorkspaceFolders(previous, paths);
    if (next.length === previous.length) return false;
    replaceFolders(next);
    const before = new Set(previous.map(normalizeWorkspacePath));
    const firstAdded = paths.find(
      (path) =>
        !before.has(normalizeWorkspacePath(path)) &&
        next.some((folder) => sameWorkspacePath(folder, path)),
    );
    if (firstAdded) {
      requestFocus({ kind: "folder", pathKey: normalizeWorkspacePath(firstAdded) });
    }
    return true;
  };

  /** 应用一个落点：清掉旧草稿、在途请求与临时状态，再进入目标视图。 */
  const applyLanding = (next: WorkspaceLanding): void => {
    pendingRef.current = null;
    setPending(null);
    setOpenMenuKey(null);
    setUnavailable([]);
    setVscodeRoots([]);
    setVscodeRootUpdating(false);
    setProblem(null);
    setDiscardIntent(null);
    setOrigin(next.origin);
    setView(next.view);
    setBase(next.base);
    setDraft(next.draft);
    setListNotice(next.listNotice);
    observedServerRef.current = next.base ? workspaceFingerprint(next.base) : null;
    lastCheckTokenRef.current = "";
    previousMenuRef.current = null;
    skipMenuRestoreRef.current = false;
    if (next.view === "edit") setCheckNonce((nonce) => nonce + 1);
  };

  const openEditor = (item: ManagedWorkspace, from: "list" | "direct"): void => {
    applyLanding({
      view: "edit",
      origin: from,
      base: item,
      draft: draftFromWorkspace(item),
      listNotice: null,
    });
  };

  /**
   * 打开新建草稿。只接受调用方明确给的建议目录；无根时由管理页自己的目录选择器
   * 确认目录，不预填聊天 cwd（未由选择器确认的目录不在本机授权范围内）。
   */
  const openCreate = (seed: {
    title?: string;
    path?: string;
    folders?: readonly string[];
  } = {}): void => {
    if (!local) return;
    applyLanding({
      view: "edit",
      origin: "list",
      draft: createWorkspaceDraft(seed),
      listNotice: null,
    });
  };

  const goBackToList = (): void => {
    applyLanding({
      view: "list",
      origin: "list",
      draft: createWorkspaceDraft(),
      listNotice: null,
    });
  };

  /** 单根没有可返回的列表；从目录详情直达的编辑保存 / 取消后也回聊天。 */
  const returnsToChat = (): boolean => mode === "single" || origin === "direct";

  const cancelNow = (): void => {
    if (returnsToChat()) {
      onClose();
      return;
    }
    goBackToList();
  };

  const reloadNow = (): void => {
    if (!base) return;
    const item = management?.items.find((entry) => entry.workspaceId === base.workspaceId);
    if (!item) {
      setProblem("removed");
      return;
    }
    observedServerRef.current = workspaceFingerprint(item);
    setBase(item);
    setDraft(draftFromWorkspace(item));
    setUnavailable([]);
    setVscodeRoots([]);
    setVscodeRootUpdating(false);
    setProblem(null);
    setOpenMenuKey(null);
    lastCheckTokenRef.current = "";
    setCheckNonce((nonce) => nonce + 1);
  };

  const requestReload = (): void => {
    if (saving) return;
    if (dirty) {
      setDiscardIntent("reload");
      return;
    }
    reloadNow();
  };

  const requestCancel = (): void => {
    if (saving) return;
    if (dirty) {
      setDiscardIntent("cancel");
      return;
    }
    cancelNow();
  };

  const requestBack = (): void => {
    if (saving) return;
    if (dirty) {
      setDiscardIntent("back");
      return;
    }
    goBackToList();
  };

  const requestClose = (): void => {
    if (discardIntent !== null) {
      setDiscardIntent(null);
      nameRef.current?.focus();
      return;
    }
    if (saving) return;
    if (view === "edit" && dirty) {
      setDiscardIntent("close");
      return;
    }
    onClose();
  };

  const stayEditing = (): void => {
    setDiscardIntent(null);
    nameRef.current?.focus();
  };

  const confirmDiscard = (): void => {
    const intent = discardIntent;
    setDiscardIntent(null);
    if (intent === "close") {
      onClose();
      return;
    }
    if (intent === "back") {
      goBackToList();
      return;
    }
    if (intent === "cancel") {
      cancelNow();
      return;
    }
    if (intent === "reload") {
      reloadNow();
    }
  };

  const pickFolder = (): void => {
    if (!local || !foldersReady) return;
    send({ kind: "pick" });
  };

  /**
   * 目录行的快捷添加：草稿没有未保存改动时立即追加为 VS Code 根目录；有草稿改动时
   * 只标记“保存后加入”，避免单根转多根重启扩展宿主时丢失未保存的 DSH 草稿。
   */
  const addFolderToVscode = (path: string): void => {
    if (!local || !foldersReady || pendingRef.current || vscodeRootUpdating) return;
    if (isVscodeRootFolder(path, roots)) return;
    if (pendingVscodeRoots.some((entry) => sameWorkspacePath(entry, path))) return;
    const defer = dirty;
    const operation: WorkspaceOperation = {
      kind: "addVscodeRoot",
      ...(base ? { workspaceId: base.workspaceId } : {}),
      path,
      ...(defer ? { defer: true } : {}),
    };
    setOpenMenuKey(null);
    setProblem((previous) =>
      previous && !isBlockingWorkspaceProblem(previous) ? null : previous,
    );
    if (send(operation) && !defer) setVscodeRootUpdating(true);
  };

  /**
   * 列表顶部的 ＋：有根目录时预填当前目录对应的根（否则第一个根）；无根时打开空草稿，
   * 由管理页的目录选择器确认目录后再加入，不沿用聊天 cwd。
   */
  const openListCreate = (): void => {
    if (mode === "all") {
      openCreate();
      return;
    }
    const root = roots.find((entry) => sameWorkspacePath(entry.path, workspace.path)) ?? roots[0];
    if (!root) return;
    openCreate({ title: root.name || root.path, folders: [root.path] });
  };

  const addAllRoots = (): void => {
    if (!local || !foldersReady) return;
    addFoldersFromPaths(remainingRoots.map((root) => root.path));
  };

  const setMain = (path: string): void => {
    if (!foldersReady || saving) return;
    const next = setWorkspaceMainFolder(draft.folders, path);
    if (sameFolderList(next, draft.folders)) {
      setOpenMenuKey(null);
      return;
    }
    replaceFolders(next);
    setOpenMenuKey(null);
  };

  const removeFolderAt = (path: string): void => {
    if (!foldersReady || saving) return;
    const previous = draft.folders;
    if (previous.length <= 1) return;
    const index = previous.findIndex((folder) => sameWorkspacePath(folder, path));
    if (index < 0) return;
    const next = removeWorkspaceFolder(previous, path);
    replaceFolders(next);
    skipMenuRestoreRef.current = true;
    setOpenMenuKey(null);
    const focusPath = next[Math.min(index, next.length - 1)];
    requestFocus(
      focusPath ? { kind: "folder", pathKey: normalizeWorkspacePath(focusPath) } : { kind: "add" },
    );
  };

  const revealPath = (path: string): void => {
    if (!local) return;
    if (send({ kind: "reveal", path })) setOpenMenuKey(null);
  };

  const save = (): void => {
    if (!management || pendingRef.current) return;
    if (!dirty || !titleValid || draft.folders.length === 0 || !foldersReady) return;
    if (blocked) return;
    const operation = workspaceSaveOperation(base, draft, pendingVscodeRoots);
    setProblem(null);
    send(operation);
  };

  // ESC 归抽屉：目录菜单自己先收；有放弃确认时 ESC 只收起确认；否则关抽屉 / 弹确认。
  useEscapeLayer(ESC_LAYER.drawer, true, requestClose);

  // 结果只按本次在途请求的 requestId 消费一次；单槽里别的帧一概不看。
  useEffect(() => {
    if (!result) return;
    const current = pendingRef.current;
    if (!current || current.requestId !== result.requestId) return;
    if (consumedRef.current === result.requestId) return;
    consumedRef.current = result.requestId;
    pendingRef.current = null;
    setPending(null);

    const operation = current.operation;
    if (operation.kind === "check") {
      // 校验结果只对发出时的目录快照有效；目录已变（如环境补齐）时，迟到的成功或
      // 失败回执都不应用，等当前目录重新排队校验。
      if (!sameFolderList(current.folders ?? [], draft.folders)) return;
      if (result.error) {
        setUnavailable([]);
        reportOperationError(result.error);
        return;
      }
      setUnavailable(result.unavailable ?? []);
      return;
    }
    if (operation.kind === "pick") {
      if (result.error) {
        reportOperationError(result.error);
        return;
      }
      if (result.path) {
        const picked = result.path;
        const added = addFoldersFromPaths([picked]);
        if (added && result.vscodeRoot) {
          setVscodeRoots((previous) => addWorkspaceFolders(previous, [picked]));
        }
      }
      return;
    }
    if (operation.kind === "reveal") {
      if (result.error) reportOperationError(result.error);
      return;
    }
    if (operation.kind === "addVscodeRoot") {
      if (result.error) {
        setVscodeRootUpdating(false);
        reportOperationError(result.error);
        return;
      }
      if (operation.defer === true) {
        if (result.vscodeRoot) {
          const addedPath = operation.path;
          const draftFolders = draft.folders;
          setVscodeRoots((previous) =>
            draftFolders.some((folder) => sameWorkspacePath(folder, addedPath))
              ? addWorkspaceFolders(previous, [addedPath])
              : previous,
          );
        }
        return;
      }
      // 立即追加的成功回执早于 VS Code 根目录投影；等投影（或失败时的补偿帧）回来
      // 再放开按钮。没有带回已接受标记时直接退出等待态。
      if (!(result.vscodeRoot && result.path)) setVscodeRootUpdating(false);
      return;
    }
    // save
    if (!result.error) {
      if (returnsToChat()) {
        onClose();
        return;
      }
      goBackToList();
      return;
    }
    if (result.error === "partial") {
      if (result.saved) {
        const saved = result.saved;
        setBase(saved);
        const item = management?.items.find((entry) => entry.workspaceId === saved.workspaceId);
        observedServerRef.current = item ? workspaceFingerprint(item) : null;
      }
      setProblem("partial");
      bumpCheck();
      return;
    }
    if (result.error === "stale") {
      setOpenMenuKey(null);
      if (result.saved) {
        // 真并发下已有成功写：只把基线换成已保存的值，草稿与目录改动保留，并进入
        // 阻断态。不能自动清除，也不能自动重发保存去覆盖其他人的修改。
        const saved = result.saved;
        setBase(saved);
        const item = management?.items.find((entry) => entry.workspaceId === saved.workspaceId);
        observedServerRef.current = item ? workspaceFingerprint(item) : null;
        setProblem("conflict");
        bumpCheck();
        return;
      }
      setProblem("stale");
      return;
    }
    setProblem(result.error);
    if (result.error === "unavailable") bumpCheck();
  }, [result]);

  // 服务端快照变化：没有未保存草稿就跟上；有草稿就标记冲突，等用户重新加载。
  useEffect(() => {
    if (view !== "edit" || !base || !management) return;
    if (pending?.operation.kind === "save") return;
    const item = management.items.find((entry) => entry.workspaceId === base.workspaceId);
    if (!item) {
      if (observedServerRef.current !== null) {
        observedServerRef.current = null;
        setProblem("removed");
      }
      return;
    }
    const fingerprint = workspaceFingerprint(item);
    if (fingerprint === observedServerRef.current) return;
    observedServerRef.current = fingerprint;
    // 阻断态只能由显式重新加载或重新落点解除；基线已重置（stale + saved / partial）
    // 后快照恰好等于新基线，也不能据此自动恢复保存。
    if (isBlockingWorkspaceProblem(problem)) return;
    // 原来缺环境、身份兼容且服务端标题未变：环境增量到达只补全基线与目录，保留输入标题。
    if (canCompleteWorkspaceFolders(base, item)) {
      setBase(item);
      setDraft((previous) => ({ ...previous, folders: [...item.folders!] }));
      setUnavailable([]);
      setProblem((previous) =>
        isBlockingWorkspaceProblem(previous) ? previous : null,
      );
      setOpenMenuKey(null);
      // 只递增令牌，让下一次渲染按新目录排队校验；不能在这里清空 lastCheckTokenRef，
      // 否则同一次提交里先运行的 check 效果会拿旧目录立刻发一次校验。
      setCheckNonce((nonce) => nonce + 1);
      return;
    }
    if (fingerprint === workspaceFingerprint(base)) return;
    if (workspaceDraftDirty(base, draft)) {
      setProblem("conflict");
      return;
    }
    setBase(item);
    setDraft(draftFromWorkspace(item));
    setUnavailable([]);
    setOpenMenuKey(null);
    setCheckNonce((nonce) => nonce + 1);
  }, [management, view, base, draft, pending, problem]);

  // 目录校验：进入编辑、目录变化、窗口重新聚焦时排队；前一个请求在途就等它落地。
  useEffect(() => {
    if (view !== "edit" || !management) return;
    if (pending !== null) return;
    if (draft.folders.length === 0) return;
    const token = `${foldersKey}#${checkNonce}`;
    if (lastCheckTokenRef.current === token) return;
    lastCheckTokenRef.current = token;
    send({ kind: "check", folders: [...draft.folders] });
  }, [view, management, pending, draft.folders, foldersKey, checkNonce, send]);

  useEffect(() => {
    if (view !== "edit") return;
    const onFocus = (): void => {
      if (pendingRef.current === null) bumpCheck();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [view, bumpCheck]);

  useEffect(() => {
    if (view === "list") searchRef.current?.focus();
    else nameRef.current?.focus();
  }, [view, base?.workspaceId, origin]);

  useEffect(() => {
    if (discardIntent !== null) stayRef.current?.focus();
  }, [discardIntent]);

  useEffect(() => {
    if (openMenuKey) {
      previousMenuRef.current = openMenuKey;
      const first = menuPanelRef.current?.querySelector<HTMLButtonElement>(
        ".ws-menu-item:not(:disabled)",
      );
      (first ?? menuTriggers.current.get(openMenuKey))?.focus();
      return;
    }
    const previous = previousMenuRef.current;
    previousMenuRef.current = null;
    if (!previous) return;
    if (skipMenuRestoreRef.current) {
      skipMenuRestoreRef.current = false;
      return;
    }
    const trigger = menuTriggers.current.get(previous);
    if (trigger?.isConnected) trigger.focus();
    else addRef.current?.focus();
  }, [openMenuKey]);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target.kind === "folder") menuTriggers.current.get(target.pathKey)?.focus();
    else if (target.kind === "add") addRef.current?.focus();
    else nameRef.current?.focus();
  }, [focusTick, draft.folders, view]);

  useEffect(() => {
    if (!openMenuKey) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest(".ws-folder-menu") || target.closest("[data-ws-menu-trigger]"))
      ) {
        return;
      }
      setOpenMenuKey(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [openMenuKey]);

  // 工作区投影更新（VS Code 根目录变化，或宿主在追加失败后补发的帧）结束等待态。
  useEffect(() => {
    if (workspaceSeenRef.current === workspace) return;
    workspaceSeenRef.current = workspace;
    setVscodeRootUpdating(false);
  }, [workspace]);

  // 根集合变化：当前编辑目标仍在新范围内就保留草稿（避免不必要的重置），否则丢弃
  // 旧草稿并按新范围重新落点，绝不让旧根的草稿串到新根的目标上。initialId 变化由
  // App 的 key 重挂抽屉处理，这里不重复跟踪。
  useEffect(() => {
    if (lastRootsKeyRef.current === rootsKey) return;
    lastRootsKeyRef.current = rootsKey;
    if (!management) return;
    const staysInScope =
      view === "edit" &&
      (base
        ? (() => {
            const item = management.items.find((entry) => entry.workspaceId === base.workspaceId);
            return item !== undefined && workspaceInScope(item, roots);
          })()
        : roots.length === 0 ||
          (draft.folders[0] !== undefined &&
            roots.some((root) => sameWorkspacePath(root.path, draft.folders[0]!))));
    if (staysInScope) return;
    applyLanding(workspacePanelLanding(management, roots, undefined));
  }, [rootsKey, management]);

  return {
    state: {
      management,
      local,
      mode,
      view,
      base,
      draft,
      query,
      listNotice,
      openMenuKey,
      discardIntent,
      problemText,
      canReload,
      canSave,
      saving,
      busy,
      pendingKind: pending?.operation.kind ?? null,
      foldersReady,
      titleValid,
      unavailableNow,
      vscodeRoots: pendingVscodeRoots,
      vscodeRootPaths: roots.map((root) => root.path),
      vscodeRootUpdating,
      remainingRoots,
      rows,
      emptyText,
    },
    refs: {
      searchRef,
      nameRef,
      addRef,
      stayRef,
      menuPanelRef,
      menuTriggers,
    },
    actions: {
      setQuery,
      setOpenMenuKey,
      changeDraft,
      addFoldersFromPaths,
      addFolderToVscode,
      addAllRoots,
      pickFolder,
      revealPath,
      save,
      setMain,
      removeFolderAt,
      openEditor,
      openCreate,
      openListCreate,
      requestReload,
      requestCancel,
      requestBack,
      requestClose,
      stayEditing,
      confirmDiscard,
    },
  };
}

/** 抽屉唯一的交互端口：状态、DOM ref 与动作都由这里交给列表 / 编辑视图。 */
export type WorkspacePanelPort = ReturnType<typeof useWorkspacePanel>;
