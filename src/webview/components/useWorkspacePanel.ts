import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceView } from "../../shared/chat";
import type { ManagedWorkspace, WorkspaceResult } from "../../shared/workspaceManagement";
import { post } from "../bridge";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { useTexts } from "../texts";
import {
  nextWorkspaceRequestId,
  normalizeWorkspacePath,
  workspaceListRows,
  workspaceProblemTextKey,
} from "../workspaceEditor";
import {
  createWorkspacePanelState,
  readWorkspacePanel,
  stepWorkspacePanel,
  type WorkspacePanelEvent,
  type WorkspaceRequestIntent,
} from "./workspacePanelState";

export interface WorkspacePanelProps {
  workspace: WorkspaceView;
  initialId?: string;
  result?: WorkspaceResult;
  onClose: () => void;
}

type DiscardIntent = "close" | "back" | "cancel" | "reload";
type FocusTarget = { kind: "folder"; pathKey: string } | { kind: "add" };

/** React 适配器：把用户操作 / 宿主帧交给编辑状态机，负责 IPC、确认卡、菜单与焦点。 */
export function useWorkspacePanel({ workspace, initialId, result, onClose }: WorkspacePanelProps) {
  const texts = useTexts();
  const { management, path, roots } = workspace;
  const snapshot = useMemo(() => ({ management, path, roots }), [management, path, roots]);
  const [editor, setEditor] = useState(() => createWorkspacePanelState(snapshot, initialId));
  // 同一渲染中的连续事件也从最新状态出发；发送前同步占槽，不等 React 提交。
  const editorRef = useRef(editor);
  const [query, setQuery] = useState("");
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [discardIntent, setDiscardIntent] = useState<DiscardIntent | null>(null);
  const [focusTick, setFocusTick] = useState(0);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const stayRef = useRef<HTMLButtonElement | null>(null);
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const menuTriggers = useRef(new Map<string, HTMLButtonElement>());
  const previousMenuRef = useRef<string | null>(null);
  const skipMenuRestoreRef = useRef(false);
  const pendingFocusRef = useRef<FocusTarget | null>(null);

  const panel = readWorkspacePanel(editor);
  const { view, base, origin, draft, mode, problem } = panel;
  const rows = useMemo(() => workspaceListRows(management, roots, query), [management, roots, query]);
  const emptyText = query.trim() !== ""
    ? texts.workspaceSearchEmpty
    : mode === "all"
      ? texts.workspaceListEmpty
      : texts.workspaceCurrentScopeEmpty;

  const requestFocus = useCallback((path: string | undefined): void => {
    pendingFocusRef.current = path ? { kind: "folder", pathKey: normalizeWorkspacePath(path) } : { kind: "add" };
    setFocusTick((tick) => tick + 1);
  }, []);

  const advance = useCallback((event: WorkspacePanelEvent): boolean => {
    const { state, request, change } = stepWorkspacePanel(editorRef.current, event);
    if (state !== editorRef.current) {
      editorRef.current = state;
      setEditor(state);
    }
    switch (change?.kind) {
      case "landing":
      case "close":
        setOpenMenuKey(null);
        setDiscardIntent(null);
        previousMenuRef.current = null;
        skipMenuRestoreRef.current = false;
        pendingFocusRef.current = null;
        if (change.kind === "close") onClose();
        break;
      case "reload":
      case "mirror":
      case "reordered":
      case "save-stale":
        setOpenMenuKey(null);
        break;
      case "added":
        requestFocus(change.path);
        break;
      case "removed":
        skipMenuRestoreRef.current = true;
        setOpenMenuKey(null);
        requestFocus(state.draft.folders[Math.min(change.at, state.draft.folders.length - 1)]);
        break;
    }
    if (!request) return false;
    post(request);
    return true;
  }, [onClose, requestFocus]);

  const send = useCallback((intent: WorkspaceRequestIntent): boolean => {
    return advance({ type: "request", intent, requestId: nextWorkspaceRequestId(management?.generation ?? 0) });
  }, [advance, management?.generation]);

  const requestExit = (intent: DiscardIntent): void => {
    const { view, dirty, saving } = readWorkspacePanel(editorRef.current);
    if (saving) return;
    if (view === "edit" && dirty) {
      setDiscardIntent(intent);
      return;
    }
    if (intent === "close") onClose();
    else advance({ type: intent });
  };

  const stayEditing = (): void => {
    setDiscardIntent(null);
    nameRef.current?.focus();
  };

  const requestClose = (): void => {
    if (discardIntent !== null) stayEditing();
    else requestExit("close");
  };

  const confirmDiscard = (): void => {
    const intent = discardIntent;
    setDiscardIntent(null);
    if (intent === "close") onClose();
    else if (intent !== null) advance({ type: intent });
  };

  // ESC 归抽屉：目录菜单自己先收；有放弃确认时 ESC 只收起确认。
  useEscapeLayer(ESC_LAYER.drawer, true, requestClose);

  // 同一批 React 属性同时包含镜像与回执时，只交给状态机一次，统一决定应用顺序。
  useEffect(() => {
    advance({ type: "observe", snapshot, result });
  }, [snapshot, result, advance]);

  // 请求资格由状态机判断：适配器只在编辑状态提交后给它一次发送校验的机会。
  useEffect(() => {
    send({ kind: "check" });
  }, [editor, send]);

  useEffect(() => {
    if (view !== "edit") return;
    const onFocus = (): void => { advance({ type: "refocus" }); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [view, advance]);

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
    else addRef.current?.focus();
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

  return {
    state: {
      ...panel,
      query,
      openMenuKey,
      discardIntent,
      problemText: problem ? texts[workspaceProblemTextKey(problem)] : null,
      rows,
      emptyText,
    },
    refs: { searchRef, nameRef, addRef, stayRef, menuPanelRef, menuTriggers },
    actions: {
      setQuery,
      setOpenMenuKey,
      changeTitle: (title: string) => advance({ type: "rename", title }),
      addFoldersFromPaths: (paths: readonly string[]) => advance({ type: "importRoots", paths }),
      toggleVscodeRoot: (path: string): void => {
        if (send({ kind: "toggleRoot", path })) setOpenMenuKey(null);
      },
      addAllRoots: () => advance({ type: "importRoots" }),
      pickFolder: () => send({ kind: "pick" }),
      revealPath: (path: string): void => {
        if (send({ kind: "reveal", path })) setOpenMenuKey(null);
      },
      save: () => send({ kind: "save" }),
      setMain: (path: string) => advance({ type: "setMain", path }),
      removeFolderAt: (path: string) => advance({ type: "remove", path }),
      openEditor: (item: ManagedWorkspace, origin: "list" | "direct") =>
        advance({ type: "open", workspaceId: item.workspaceId, origin }),
      openCreate: (seed?: { title?: string; path?: string; folders?: readonly string[] }) =>
        advance({ type: "create", seed }),
      openListCreate: () => advance({ type: "createFromList" }),
      requestReload: () => requestExit("reload"),
      requestCancel: () => requestExit("cancel"),
      requestBack: () => requestExit("back"),
      requestClose,
      stayEditing,
      confirmDiscard,
    },
  };
}

/** 抽屉唯一的交互端口：状态、DOM ref 与动作都由这里交给列表 / 编辑视图。 */
export type WorkspacePanelPort = ReturnType<typeof useWorkspacePanel>;
