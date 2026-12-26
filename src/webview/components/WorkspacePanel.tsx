import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { WorkspaceView } from "../../shared/chat";
import type {
  ManagedWorkspace,
  WorkspaceOperation,
  WorkspaceResult,
} from "../../shared/workspaceManagement";
import { post } from "../bridge";
import { copyText, flashCopied } from "../copyFeedback";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import {
  IconAlert,
  IconChevronLeft,
  IconClose,
  IconCopy,
  IconExternal,
  IconFolder,
  IconMore,
  IconPlus,
  IconSearch,
  IconTrash,
} from "../icons";
import { useTexts } from "../texts";
import {
  addWorkspaceFolders,
  createWorkspaceDraft,
  defaultWorkspaceScope,
  draftFromWorkspace,
  isWorkspaceFolderUnavailable,
  missingWorkspaceRoots,
  nextWorkspaceRequestId,
  normalizeWorkspacePath,
  removeWorkspaceFolder,
  sameFolderList,
  sameWorkspacePath,
  setWorkspaceMainFolder,
  usableWorkspaceRoots,
  workspaceDraftDirty,
  workspaceFingerprint,
  workspaceFolderCount,
  workspaceFoldersSignature,
  workspaceListRows,
  workspaceProblemTextKey,
  workspaceSaveOperation,
  type WorkspaceDraft,
  type WorkspaceProblem,
  type WorkspaceScope,
} from "../workspaceEditor";

/**
 * 工作区管理抽屉（多目录工作区的列表与编辑）。
 *
 * 两个层级共用同一个窄抽屉：列表页按范围 / 搜索找已有工作区，点击进入编辑；顶部的
 * ＋ 与未注册根目录只打开**本地**新建草稿，用户点保存之前不发任何写请求。管理本身
 * 不切换会话，也不自动注册 VS Code 根目录。
 *
 * 请求纪律：
 * - 所有 `workspace/manage` 请求（check / pick / reveal / save）**严格单在途**，
 *   后到的动作在按钮上禁用；单槽 `result` 只按本次 `requestId` 消费一次，别的回执
 *   一概忽略；
 * - `check` 由效果在进入编辑、目录变化与窗口重新聚焦时排队；前一个请求在途时它等
 *   回执落地后再发，不会和 pick / save 并发覆盖单槽回执；
 * - 只有点保存才发 `save`；草稿与不可用标记都只活在本地，失败时草稿保留。
 *
 * 键盘：抽屉的 ESC 走 `useEscapeLayer` 的抽屉层；目录菜单打开时 ESC 只收菜单。
 * 进入编辑聚焦名称输入，返回列表聚焦搜索框；菜单打开聚焦第一项，关闭后回到触发钮。
 */
export function WorkspacePanel({
  workspace,
  initialId,
  result,
  onClose,
}: {
  workspace: WorkspaceView;
  initialId?: string;
  result?: WorkspaceResult;
  onClose: () => void;
}) {
  const texts = useTexts();
  const management = workspace.management;
  const local = management?.local === true;
  const usableRoots = usableWorkspaceRoots(workspace);
  const hasRoots = usableRoots.length > 0;
  const initialItem =
    initialId && management
      ? management.items.find((item) => item.workspaceId === initialId)
      : undefined;
  const initialMissing = initialId !== undefined && management !== undefined && !initialItem;

  const [view, setView] = useState<"list" | "edit">(() => (initialItem ? "edit" : "list"));
  const [origin, setOrigin] = useState<"list" | "create" | "direct">(() =>
    initialItem ? "direct" : "list",
  );
  const [scope, setScope] = useState<WorkspaceScope>(() => defaultWorkspaceScope(usableRoots));
  const [query, setQuery] = useState("");
  const [listNotice, setListNotice] = useState<"missing" | null>(() =>
    initialMissing ? "missing" : null,
  );
  const [base, setBase] = useState<ManagedWorkspace | undefined>(initialItem);
  const [draft, setDraft] = useState<WorkspaceDraft>(() =>
    initialItem ? draftFromWorkspace(initialItem) : createWorkspaceDraft(),
  );
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [problem, setProblem] = useState<WorkspaceProblem | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [discardIntent, setDiscardIntent] = useState<DiscardIntent | null>(null);
  const [checkNonce, setCheckNonce] = useState(0);
  const [focusTick, setFocusTick] = useState(0);
  const nameId = useId();

  const searchRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const stayRef = useRef<HTMLButtonElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const menuTriggers = useRef(new Map<string, HTMLButtonElement>());
  const pendingRef = useRef<PendingRequest | null>(null);
  const consumedRef = useRef<string | null>(null);
  const observedServerRef = useRef<string | null>(
    initialItem ? workspaceFingerprint(initialItem) : null,
  );
  const lastCheckTokenRef = useRef("");
  const scopeTouchedRef = useRef(false);
  const lastInitialIdRef = useRef(initialId);
  const previousMenuRef = useRef<string | null>(null);
  const skipMenuRestoreRef = useRef(false);
  const pendingFocusRef = useRef<FocusTarget | null>(null);

  const saving = pending?.operation.kind === "save";
  const busy = pending !== null;
  const dirty = workspaceDraftDirty(base, draft);
  const foldersReady = base === undefined || base.folders !== undefined;
  const titleValid = draft.title.trim().length > 0;
  const foldersKey = workspaceFoldersSignature(draft.folders);
  const blocked = problem === "conflict" || problem === "removed" || problem === "stale";
  const canSave =
    dirty &&
    titleValid &&
    draft.folders.length > 0 &&
    foldersReady &&
    !blocked &&
    pending === null;

  const rows = useMemo(
    () => workspaceListRows(management, usableRoots, scope, query),
    [management, usableRoots, scope, query],
  );
  const unavailableNow = useMemo(
    () =>
      unavailable.filter((entry) =>
        draft.folders.some((folder) => sameWorkspacePath(folder, entry)),
      ),
    [unavailable, draft.folders],
  );
  const remainingRoots = useMemo(
    () => (local ? missingWorkspaceRoots(draft.folders, usableRoots) : []),
    [local, draft.folders, usableRoots],
  );
  const emptyText =
    query.trim() !== ""
      ? texts.workspaceSearchEmpty
      : scope === "current"
        ? texts.workspaceCurrentScopeEmpty
        : texts.workspaceListEmpty;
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
      previous && previous !== "conflict" && previous !== "removed" && previous !== "stale"
        ? null
        : previous,
    );
  };

  const replaceFolders = (next: string[]): void => {
    changeDraft((previous) => ({ ...previous, folders: next }));
    setUnavailable((previous) => {
      if (previous.length === 0) return previous;
      const kept = previous.filter((entry) =>
        next.some((folder) => sameWorkspacePath(folder, entry)),
      );
      return kept.length === previous.length ? previous : kept;
    });
  };

  const addFoldersFromPaths = (paths: readonly string[]): void => {
    if (!foldersReady) return;
    const previous = draft.folders;
    const next = addWorkspaceFolders(previous, paths);
    if (next.length === previous.length) return;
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
  };

  const openEditor = (item: ManagedWorkspace, from: "list" | "direct"): void => {
    pendingRef.current = null;
    setPending(null);
    setOpenMenuKey(null);
    setBase(item);
    setDraft(draftFromWorkspace(item));
    setUnavailable([]);
    setProblem(null);
    setDiscardIntent(null);
    setOrigin(from);
    setView("edit");
    setListNotice(null);
    observedServerRef.current = workspaceFingerprint(item);
    lastCheckTokenRef.current = "";
    setCheckNonce((nonce) => nonce + 1);
  };

  const openCreate = (seed?: {
    title?: string;
    path?: string;
    folders?: readonly string[];
  }): void => {
    if (!local) return;
    pendingRef.current = null;
    setPending(null);
    setOpenMenuKey(null);
    setBase(undefined);
    setDraft(createWorkspaceDraft(seed ?? { path: workspace.path }));
    setUnavailable([]);
    setProblem(null);
    setDiscardIntent(null);
    setOrigin("create");
    setView("edit");
    setListNotice(null);
    observedServerRef.current = null;
    lastCheckTokenRef.current = "";
    setCheckNonce((nonce) => nonce + 1);
  };

  const goBackToList = (): void => {
    pendingRef.current = null;
    setPending(null);
    setOpenMenuKey(null);
    setBase(undefined);
    setDraft(createWorkspaceDraft());
    setUnavailable([]);
    setProblem(null);
    setDiscardIntent(null);
    setOrigin("list");
    setView("list");
    setListNotice(null);
    observedServerRef.current = null;
    lastCheckTokenRef.current = "";
    previousMenuRef.current = null;
  };

  const cancelNow = (): void => {
    if (origin === "direct") {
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

  const copyPath = (path: string): void => {
    copyText(path);
    flashCopied();
    setOpenMenuKey(null);
  };

  const revealPath = (path: string): void => {
    if (!local) return;
    if (send({ kind: "reveal", path })) setOpenMenuKey(null);
  };

  const save = (): void => {
    if (!management || pendingRef.current) return;
    if (!dirty || !titleValid || draft.folders.length === 0 || !foldersReady) return;
    if (blocked) return;
    const operation = workspaceSaveOperation(base, draft);
    setProblem(null);
    send(operation);
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpenMenuKey(null);
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        ".ws-menu-item:not(:disabled)",
      ),
    ];
    if (items.length === 0) return;
    const active = document.activeElement as HTMLButtonElement | null;
    const at = active ? items.indexOf(active) : -1;
    let next = 0;
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
    else if (event.key === "ArrowUp") next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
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
      if (result.error) {
        setUnavailable([]);
        setProblem(result.error);
        return;
      }
      if (sameFolderList(current.folders ?? [], draft.folders)) {
        setUnavailable(result.unavailable ?? []);
      }
      return;
    }
    if (operation.kind === "pick") {
      if (result.error) {
        setProblem(result.error);
        return;
      }
      if (result.path) addFoldersFromPaths([result.path]);
      return;
    }
    if (operation.kind === "reveal") {
      if (result.error) setProblem(result.error);
      return;
    }
    // save
    if (!result.error) {
      if (origin === "direct") {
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
    setProblem(result.error);
    if (result.error === "unavailable") bumpCheck();
    if (result.error === "stale") setOpenMenuKey(null);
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
    if (fingerprint === workspaceFingerprint(base)) {
      setProblem((previous) =>
        previous === "conflict" || previous === "removed" ? null : previous,
      );
      return;
    }
    if (workspaceDraftDirty(base, draft)) {
      setProblem("conflict");
      return;
    }
    setBase(item);
    setDraft(draftFromWorkspace(item));
    setUnavailable([]);
    setProblem((previous) =>
      previous === "removed" || previous === "conflict" || previous === "stale" ? null : previous,
    );
    setOpenMenuKey(null);
    lastCheckTokenRef.current = "";
    setCheckNonce((nonce) => nonce + 1);
  }, [management, view, base, draft, pending]);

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

  // 默认范围：有可用根目录时「当前 VS Code」，否则「全部 DSH」。用户亲手切换后不覆盖。
  useEffect(() => {
    if (!hasRoots) {
      if (scope === "current") setScope("all");
      return;
    }
    if (!scopeTouchedRef.current) setScope("current");
  }, [hasRoots, scope]);

  // initialId 变化（同一实例内）：直接进入对应工作区的编辑；找不到就回列表并提示。
  useEffect(() => {
    if (initialId === lastInitialIdRef.current) return;
    lastInitialIdRef.current = initialId;
    if (initialId === undefined) return;
    const item = management?.items.find((entry) => entry.workspaceId === initialId);
    if (item) {
      openEditor(item, "direct");
      return;
    }
    pendingRef.current = null;
    setPending(null);
    setBase(undefined);
    setDraft(createWorkspaceDraft());
    setProblem(null);
    setUnavailable([]);
    setOpenMenuKey(null);
    setOrigin("list");
    setView("list");
    setListNotice("missing");
    observedServerRef.current = null;
    lastCheckTokenRef.current = "";
  }, [initialId, management]);

  if (!management) {
    return (
      <>
        <div className="drawer-backdrop" onClick={onClose} />
        <div
          className="drawer ws-panel"
          role="dialog"
          aria-modal="true"
          aria-label={texts.workspaceManage}
        >
          <div className="drawer-head ws-head">
            <span className="ws-head-title">{texts.workspaceManage}</span>
            <span className="ws-spacer" />
            <button
              type="button"
              className="icon-btn"
              title={texts.close}
              aria-label={texts.close}
              onClick={onClose}
            >
              <IconClose size={14} />
            </button>
          </div>
          <div className="drawer-body ws-body">
            <div className="popover-empty">{texts.workspaceManageUnavailable}</div>
          </div>
        </div>
      </>
    );
  }

  const isCurrent = (item: ManagedWorkspace): boolean =>
    management.currentId !== undefined && management.currentId === item.workspaceId;

  return (
    <>
      <div className="drawer-backdrop" onClick={requestClose} />
      <div
        className="drawer ws-panel"
        role="dialog"
        aria-modal="true"
        aria-label={texts.workspaceManage}
      >
        {view === "list" ? (
          <>
            <div className="drawer-head ws-head">
              <span className="ws-head-title">{texts.workspaceManage}</span>
              <span className="ws-spacer" />
              <button
                type="button"
                className="icon-btn"
                title={local ? texts.workspaceNew : texts.workspaceNewDisabled}
                aria-label={texts.workspaceNew}
                disabled={!local}
                onClick={() => openCreate()}
              >
                <IconPlus size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title={texts.close}
                aria-label={texts.close}
                onClick={requestClose}
              >
                <IconClose size={14} />
              </button>
            </div>
            <label className="drawer-search-box ws-search">
              <IconSearch size={13} />
              <input
                ref={searchRef}
                className="drawer-search"
                value={query}
                placeholder={texts.workspaceSearchPlaceholder}
                aria-label={texts.workspaceSearchPlaceholder}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="ws-scope" role="group" aria-label={texts.workspaceScopeLabel}>
              <button
                type="button"
                className={`ws-scope-item${scope === "current" ? " is-selected" : ""}`}
                aria-pressed={scope === "current"}
                disabled={!hasRoots}
                title={hasRoots ? texts.workspaceScopeCurrent : texts.workspaceScopeNoRoots}
                onClick={() => {
                  scopeTouchedRef.current = true;
                  setScope("current");
                }}
              >
                {texts.workspaceScopeCurrent}
              </button>
              <button
                type="button"
                className={`ws-scope-item${scope === "all" ? " is-selected" : ""}`}
                aria-pressed={scope === "all"}
                onClick={() => {
                  scopeTouchedRef.current = true;
                  setScope("all");
                }}
              >
                {texts.workspaceScopeAll}
              </button>
            </div>
            <div
              className="drawer-body ws-body"
              role="region"
              aria-label={texts.workspaceListLabel}
            >
              {listNotice === "missing" ? (
                <div className="ws-notice" role="status">
                  {texts.workspaceItemMissing}
                </div>
              ) : null}
              {!local ? <p className="ws-note ws-list-note">{texts.workspaceRemoteNote}</p> : null}
              {rows.length === 0 ? (
                <div className="popover-empty">{emptyText}</div>
              ) : (
                <ul className="ws-list">
                  {rows.map((row) =>
                    row.kind === "workspace" ? (
                      <li
                        key={`workspace:${row.workspace.workspaceId}`}
                        className={`ws-row${isCurrent(row.workspace) ? " is-current" : ""}`}
                      >
                        <button
                          type="button"
                          className="ws-row-main"
                          aria-current={isCurrent(row.workspace) ? "true" : undefined}
                          onClick={() => openEditor(row.workspace, "list")}
                        >
                          <span className="ws-row-title-line">
                            <span className="ws-row-title">
                              {row.workspace.title || texts.untitled}
                            </span>
                            {isCurrent(row.workspace) ? (
                              <span className="ws-tag is-current">{texts.workspaceCurrentTag}</span>
                            ) : null}
                          </span>
                          <span className="ws-row-path" title={row.workspace.path}>
                            {row.workspace.path}
                          </span>
                          <span className="ws-row-meta">
                            <span>{texts.workspaceFolderCount(workspaceFolderCount(row.workspace))}</span>
                            <span aria-hidden="true">{" · "}</span>
                            <span>{texts.workspaceSessionCount(row.workspace.sessionCount)}</span>
                          </span>
                        </button>
                      </li>
                    ) : (
                      <li
                        key={`root:${normalizeWorkspacePath(row.path)}`}
                        className="ws-row ws-row-unregistered"
                      >
                        <button
                          type="button"
                          className="ws-row-main"
                          onClick={() =>
                            openCreate({
                              title: row.name || row.path,
                              folders: [row.path],
                            })
                          }
                        >
                          <span className="ws-row-title-line">
                            <span className="ws-row-title">{row.name || row.path}</span>
                            <span className="ws-tag">{texts.workspaceUnregistered}</span>
                          </span>
                          <span className="ws-row-path" title={row.path}>
                            {row.path}
                          </span>
                          <span className="ws-row-meta ws-root-action">
                            <IconPlus size={11} />
                            {texts.workspaceAddAsWorkspace}
                          </span>
                        </button>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="drawer-head ws-head">
              <button
                type="button"
                className="icon-btn"
                title={texts.workspaceBack}
                aria-label={texts.workspaceBack}
                disabled={saving}
                onClick={requestBack}
              >
                <IconChevronLeft size={14} />
              </button>
              <span className="ws-head-title">
                {base ? texts.workspaceEditTitle : texts.workspaceCreateTitle}
              </span>
              <span className="ws-spacer" />
              <button
                type="button"
                className="icon-btn"
                title={texts.close}
                aria-label={texts.close}
                disabled={saving}
                onClick={requestClose}
              >
                <IconClose size={14} />
              </button>
            </div>
            <div className="drawer-body ws-body ws-edit-body">
              <div className="ws-field">
                <label className="ws-field-label" htmlFor={nameId}>
                  {texts.workspaceName}
                </label>
                <input
                  id={nameId}
                  ref={nameRef}
                  className={`ws-input${titleValid ? "" : " is-invalid"}`}
                  type="text"
                  value={draft.title}
                  placeholder={texts.workspaceNamePlaceholder}
                  disabled={saving}
                  aria-invalid={titleValid ? undefined : true}
                  onChange={(event) =>
                    changeDraft((previous) => ({ ...previous, title: event.target.value }))
                  }
                />
                {!titleValid ? (
                  <div className="ws-field-error">{texts.workspaceNameRequired}</div>
                ) : null}
              </div>
              <div className="ws-section">
                <div className="ws-section-head">
                  <span className="ws-section-title">{texts.workspaceFolders}</span>
                  {draft.folders.length > 1 ? (
                    <span className="ws-section-meta">
                      {texts.workspaceAdditionalCount(draft.folders.length - 1)}
                    </span>
                  ) : null}
                </div>
                {draft.folders.length === 0 ? (
                  <p className="ws-empty-folders">{texts.workspaceNoFolders}</p>
                ) : (
                  <ul className="ws-folders" aria-label={texts.workspaceFoldersListLabel}>
                    {draft.folders.map((path, index) => {
                      const main = index === 0;
                      const pathKey = normalizeWorkspacePath(path);
                      const isUnavailable = isWorkspaceFolderUnavailable(unavailableNow, path);
                      const menuOpen = openMenuKey === pathKey;
                      return (
                        <li
                          key={pathKey}
                          className={`ws-folder${main ? " is-main" : ""}${isUnavailable ? " is-unavailable" : ""}`}
                        >
                          <div className="ws-folder-row">
                            <div className="ws-folder-main">
                              <div className="ws-folder-tags">
                                {main ? (
                                  <span className="ws-tag is-main">{texts.workspaceMainFolder}</span>
                                ) : null}
                                {isUnavailable ? (
                                  <span
                                    className="ws-tag is-warning"
                                    title={texts.workspaceFolderUnavailableHint}
                                  >
                                    <IconAlert size={11} />
                                    {texts.workspaceUnavailable}
                                  </span>
                                ) : null}
                              </div>
                              <span className="ws-folder-path" title={path}>
                                {path}
                              </span>
                            </div>
                            <button
                              ref={(node) => {
                                const map = menuTriggers.current;
                                if (node) map.set(pathKey, node);
                                else map.delete(pathKey);
                              }}
                              type="button"
                              className={`icon-btn ws-folder-menu-btn${menuOpen ? " is-active" : ""}`}
                              data-ws-menu-trigger=""
                              aria-haspopup="menu"
                              aria-expanded={menuOpen}
                              aria-label={texts.workspaceFolderActions(path)}
                              title={texts.workspaceFolderActions(path)}
                              disabled={saving}
                              onClick={() =>
                                setOpenMenuKey((current) => (current === pathKey ? null : pathKey))
                              }
                            >
                              <IconMore size={14} />
                            </button>
                          </div>
                          {menuOpen ? (
                            <div
                              ref={menuPanelRef}
                              className="ws-folder-menu"
                              role="menu"
                              aria-label={texts.workspaceFolderActions(path)}
                              onKeyDown={onMenuKeyDown}
                            >
                              <button
                                type="button"
                                role="menuitem"
                                className="ws-menu-item"
                                disabled={main || isUnavailable || !foldersReady || saving}
                                onClick={() => setMain(path)}
                              >
                                <IconFolder size={12} />
                                <span>{texts.workspaceSetMain}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="ws-menu-item"
                                onClick={() => copyPath(path)}
                              >
                                <IconCopy size={12} />
                                <span>{texts.workspaceCopyPath}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="ws-menu-item"
                                disabled={!local || busy || saving}
                                title={!local ? texts.workspaceLocalDisabled : undefined}
                                onClick={() => revealPath(path)}
                              >
                                <IconExternal size={12} />
                                <span>{texts.workspaceReveal}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="ws-menu-item is-danger"
                                disabled={draft.folders.length <= 1 || !foldersReady || saving}
                                onClick={() => removeFolderAt(path)}
                              >
                                <IconTrash size={12} />
                                <span>{texts.remove}</span>
                              </button>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!foldersReady ? (
                  <p className="ws-note" role="status">
                    {texts.workspaceFoldersPending}
                  </p>
                ) : null}
                {busy && !saving ? (
                  <p className="ws-note" role="status">
                    {pending?.operation.kind === "check"
                      ? texts.workspaceChecking
                      : texts.workspaceWorking}
                  </p>
                ) : null}
                <button
                  ref={addRef}
                  type="button"
                  className="ws-add-folder"
                  title={!local ? texts.workspaceLocalDisabled : undefined}
                  disabled={!local || busy || saving || !foldersReady}
                  onClick={pickFolder}
                >
                  <IconPlus size={12} />
                  <span>{texts.workspaceAddFolder}</span>
                </button>
                {!local ? <p className="ws-note">{texts.workspaceRemoteNote}</p> : null}
                {local && foldersReady && remainingRoots.length > 0 ? (
                  <div className="ws-roots">
                    <div className="ws-roots-head">
                      <span className="ws-roots-title">{texts.workspaceRootsToAdd}</span>
                      <button
                        type="button"
                        className="ws-link-btn"
                        disabled={saving}
                        onClick={addAllRoots}
                      >
                        {texts.workspaceAddAll}
                      </button>
                    </div>
                    <ul className="ws-root-list">
                      {remainingRoots.map((root) => (
                        <li key={normalizeWorkspacePath(root.path)} className="ws-root-row">
                          <div className="ws-root-info">
                            <span className="ws-root-name">{root.name || root.path}</span>
                            <span className="ws-root-path" title={root.path}>
                              {root.path}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="icon-btn"
                            title={texts.workspaceAddRoot(root.path)}
                            aria-label={texts.workspaceAddRoot(root.path)}
                            disabled={saving}
                            onClick={() => addFoldersFromPaths([root.path])}
                          >
                            <IconPlus size={12} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
              <p className="ws-effect-note">{texts.workspaceEffectNote}</p>
            </div>
            <div className="ws-edit-footer">
              {problemText ? (
                <div className="ws-problem" role="alert">
                  <span className="ws-problem-text">{problemText}</span>
                  {canReload ? (
                    <button type="button" className="ws-link-btn" onClick={requestReload}>
                      {texts.workspaceReload}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div className="ws-edit-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={saving}
                  onClick={requestCancel}
                >
                  {texts.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn-primary ws-save-btn"
                  disabled={!canSave}
                  onClick={save}
                >
                  {saving ? texts.workspaceSaving : texts.workspaceSave}
                </button>
              </div>
            </div>
            {discardIntent !== null ? (
              <div className="ws-confirm-layer">
                <div
                  className="ws-confirm-card"
                  role="alertdialog"
                  aria-modal="true"
                  aria-label={texts.workspaceDiscardTitle}
                >
                  <div className="ws-confirm-title">{texts.workspaceDiscardTitle}</div>
                  <p className="ws-confirm-body">{texts.workspaceDiscardBody}</p>
                  <div className="ws-confirm-actions">
                    <button
                      ref={stayRef}
                      type="button"
                      className="btn btn-primary"
                      onClick={stayEditing}
                    >
                      {texts.workspaceDiscardStay}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost ws-danger-btn"
                      onClick={confirmDiscard}
                    >
                      {texts.workspaceDiscardConfirm}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </>
  );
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
