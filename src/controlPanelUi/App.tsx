import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  CONTROL_PANEL_SETTING_KEYS,
  CONTROL_PANEL_SETTING_SCOPES,
  type ControlPanelAction,
  type ControlPanelDiagnostics,
  type ControlPanelExternalState,
  type ControlPanelOwnership,
  type ControlPanelSettingKey,
  type ControlPanelSettingsErrorCode,
  type ControlPanelTarget,
  type ControlPanelViewState,
} from "../shared/controlPanel";
import { IDLE_SEC_MAX, IDLE_SEC_MIN, isMultiline } from "../shared/serviceSettings";
import { dictionaryFor, normalizeLocale, type Locale, type Texts } from "../webview/texts";
import {
  IconAlert,
  IconCheck,
  IconCopy,
  IconDesktop,
  IconDsh,
  IconExternal,
  IconGlobe,
  IconInfo,
  IconKey,
  IconLogs,
  IconPlug,
  IconRefresh,
} from "../webview/icons";
import { postPanel, subscribePanel } from "./bridge";
import {
  actionsLocked,
  analyzeDraft,
  desktopCardStatus,
  externalCardState,
  fieldValue,
  internalCardStatus,
  isBooleanSetting,
  isDraftDirty,
  pendingShortcut,
  validateDraftValue,
  withDraft,
  withoutDraft,
  type ControlPanelDraft,
  type PendingShortcutId,
  type SettingDraftValue,
  type SettingInvalidReason,
} from "./model";

/**
 * DSH 控制面板页面（独立编辑器标签页，src/controlPanelUi/main.tsx 挂载）。
 *
 * 页面只负责呈现与收集输入：
 * - 设置编辑先落本地草稿，保存时逐字段发 setSetting；草稿在宿主推送之间保留，
 *   未改动的字段跟随宿主下发的原生设置原值；
 * - 服务动作只发 action 帧，确认、预检、切换与失败提示全部由控制器 / 宿主负责；
 * - 刷新按钮发 refresh（只读强复核），打开页面只发 ready。
 *
 * 面板不轮询、不主动探测、不拉连接：打开、刷新、心跳都不启动、切换或接管连接。
 */

const INITIAL_LOCALE: Locale = normalizeLocale(
  typeof navigator !== "undefined" ? navigator.language : undefined,
);

let requestScope: string | undefined;
let requestSequence = 0;

/** 页面级唯一的请求标识：页面重开后，旧页面的过期回帧不会与新请求重合。 */
function nextRequestId(): string {
  if (requestScope === undefined) {
    requestScope =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
  requestSequence += 1;
  return `${requestScope}:${requestSequence}`;
}

type Tone = "neutral" | "success" | "warning" | "danger" | "info";

interface Notice {
  id: number;
  tone: "ok" | "error";
  text: string;
}

function Pill({
  tone = "neutral",
  dot = false,
  icon,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className={"cp-pill cp-pill-" + tone}>
      {dot ? <span className="cp-pill-dot" aria-hidden="true" /> : null}
      {icon}
      <span className="cp-pill-text">{children}</span>
    </span>
  );
}

function ActionButton({
  variant = "secondary",
  small = false,
  onClick,
  disabled = false,
  title,
  icon,
  children,
  type = "button",
}: {
  variant?: "primary" | "secondary" | "ghost";
  small?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  icon?: ReactNode;
  children: ReactNode;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={"cp-btn cp-btn-" + variant + (small ? " cp-btn-small" : "")}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {icon}
      <span className="cp-btn-label">{children}</span>
    </button>
  );
}

function connectionLabel(t: Texts, status: ControlPanelViewState["live"]["connection"]): string {
  switch (status) {
    case "connected":
      return t.controlPanelConnectionConnected;
    case "connecting":
      return t.controlPanelConnectionConnecting;
    case "error":
      return t.controlPanelConnectionError;
    default:
      return t.controlPanelConnectionStopped;
  }
}

function connectionTone(status: ControlPanelViewState["live"]["connection"]): Tone {
  switch (status) {
    case "connected":
      return "success";
    case "connecting":
      return "info";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

function targetLabel(t: Texts, target: ControlPanelTarget | undefined): string {
  switch (target) {
    case "internal":
      return t.controlPanelTargetInternal;
    case "external":
      return t.controlPanelTargetExternal;
    case "desktop":
      return t.controlPanelTargetDesktop;
    default:
      return t.controlPanelTargetNone;
  }
}

function targetIcon(target: ControlPanelTarget | undefined): ReactNode {
  if (target === "internal") return <IconPlug size={13} />;
  if (target === "external") return <IconGlobe size={13} />;
  if (target === "desktop") return <IconDesktop size={13} />;
  return <IconInfo size={13} />;
}

function settingText(t: Texts, key: ControlPanelSettingKey): [label: string, description: string] {
  switch (key) {
    case "autoConnect": return [t.controlPanelSettingAutoConnect, t.controlPanelSettingAutoConnectDesc];
    case "command": return [t.controlPanelSettingCommand, t.controlPanelSettingCommandDesc];
    case "url": return [t.controlPanelSettingUrl, t.controlPanelSettingUrlDesc];
    case "desktopExecutable": return [t.controlPanelSettingDesktopExecutable, t.controlPanelSettingDesktopExecutableDesc];
    case "supervisorIdleSec": return [t.controlPanelSettingIdle, t.controlPanelSettingIdleDesc];
    case "internalCaFile": return [t.controlPanelSettingInternalCa, t.controlPanelSettingInternalCaDesc];
    case "externalCaFile": return [t.controlPanelSettingExternalCa, t.controlPanelSettingExternalCaDesc];
    case "trustSystemCertificates": return [t.controlPanelSettingTrustSystem, t.controlPanelSettingTrustSystemDesc];
  }
}

function shortcutLabel(t: Texts, id: PendingShortcutId): string {
  switch (id) {
    case "reconnectInternal":
      return t.controlPanelReconnectInternal;
    case "connectExternal":
      return t.controlPanelConnectExternal;
    case "reconnectExternal":
      return t.controlPanelReconnectExternal;
    case "setToken":
      return t.controlPanelSetToken;
    case "startDesktop":
      return t.controlPanelStartAndConnect;
    case "reconnectDesktop":
      return t.controlPanelReconnectDesktop;
    case "disconnect":
      return t.controlPanelDisconnect;
  }
}

function localErrorText(t: Texts, reason: SettingInvalidReason): string {
  if (reason === "idle") return t.controlPanelSettingInvalidIdle;
  if (reason === "line") return t.controlPanelSettingInvalidLine;
  return t.controlPanelSettingInvalidType;
}

function hostErrorText(t: Texts, code: ControlPanelSettingsErrorCode): string {
  if (code === "invalid") return t.controlPanelSettingInvalid;
  if (code === "unavailable") return t.controlPanelSettingUnavailable;
  return t.controlPanelSettingSaveFailed;
}

function externalTone(state: ControlPanelExternalState): Tone {
  switch (state) {
    case "connected":
    case "available":
      return "success";
    case "unreachable":
    case "needsAuth":
    case "occupied":
      return "warning";
    case "checking":
      return "info";
    default:
      return "neutral";
  }
}

function externalStatusLabel(t: Texts, state: ControlPanelExternalState): string {
  switch (state) {
    case "unconfigured":
      return t.controlPanelUnconfigured;
    case "checking":
      return t.controlPanelChecking;
    case "occupied":
      return t.controlPanelOccupied;
    case "unreachable":
      return t.controlPanelUnreachable;
    case "available":
      return t.controlPanelAvailable;
    case "needsAuth":
      return t.controlPanelNeedsAuth;
    case "connected":
      return t.controlPanelConnected;
  }
}

function externalHint(t: Texts, state: ControlPanelExternalState): string {
  switch (state) {
    case "unconfigured":
      return t.controlPanelExternalNotConfiguredHint;
    case "checking":
      return t.controlPanelExternalCheckingHint;
    case "occupied":
      return t.controlPanelExternalOccupiedHint;
    case "unreachable":
      return t.controlPanelExternalUnreachableHint;
    case "available":
      return t.controlPanelExternalAvailableHint;
    case "needsAuth":
      return t.controlPanelExternalNeedsAuthHint;
    case "connected":
      return t.controlPanelExternalConnectedHint;
  }
}

function ownershipLabel(t: Texts, ownership: ControlPanelOwnership | undefined): string {
  switch (ownership) {
    case "self":
      return t.controlPanelOwnershipSelf;
    case "peer":
      return t.controlPanelOwnershipPeer;
    case "external":
      return t.controlPanelOwnershipExternal;
    case "desktop":
      return t.controlPanelOwnershipDesktop;
    default:
      return t.controlPanelOwnershipUnknown;
  }
}

function postSetting(key: ControlPanelSettingKey, value: string | number | boolean): void {
  if (isBooleanSetting(key)) {
    postPanel({ type: "setSetting", key, value: value as boolean });
  } else if (key === "supervisorIdleSec") {
    postPanel({ type: "setSetting", key, value: value as number });
  } else {
    postPanel({ type: "setSetting", key, value: value as string });
  }
}

function processText(t: Texts, diagnostics: ControlPanelDiagnostics): string {
  const parts: string[] = [];
  const processes = diagnostics.processes;
  if (processes && typeof processes.supervisorPid === "number") {
    parts.push(t.controlPanelDiagProcessSupervisor(processes.supervisorPid));
  }
  if (processes && typeof processes.serverPid === "number") {
    parts.push(t.controlPanelDiagProcessServer(processes.serverPid));
  }
  return parts.length ? parts.join(t.controlPanelDiagProcessSeparator) : t.controlPanelDiagNone;
}

export function App() {
  const [state, setState] = useState<ControlPanelViewState | null>(null);
  const [locale, setLocale] = useState<Locale>(INITIAL_LOCALE);
  const [draft, setDraft] = useState<ControlPanelDraft>({});
  const [accepted, setAccepted] = useState<Partial<Record<ControlPanelSettingKey, boolean>>>({});
  const [savingKeys, setSavingKeys] = useState<ControlPanelSettingKey[]>([]);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<ControlPanelSettingKey, ControlPanelSettingsErrorCode>>
  >({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState<ControlPanelAction | null>(null);
  const [externalChanged, setExternalChanged] = useState(false);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [flashDiagnostics, setFlashDiagnostics] = useState(false);

  const texts = useMemo(() => dictionaryFor(locale), [locale]);
  const textsRef = useRef(texts);
  textsRef.current = texts;

  const stateRef = useRef(state);
  stateRef.current = state;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const acceptedRef = useRef(accepted);
  acceptedRef.current = accepted;
  const savingKeysRef = useRef(savingKeys);
  savingKeysRef.current = savingKeys;

  const sentValuesRef = useRef(new Map<ControlPanelSettingKey, string | number | boolean>());
  const saveBatchRef = useRef<{ outstanding: number; failed: boolean } | null>(null);
  const noticeIdRef = useRef(0);
  const previousSettingsRef = useRef<ControlPanelViewState["settings"] | null>(null);
  const refreshTimerRef = useRef<number | undefined>(undefined);
  const actionTimerRef = useRef<number | undefined>(undefined);
  const refreshRequestIdRef = useRef<string | null>(null);
  const actionRequestIdRef = useRef<string | null>(null);
  const pendingActionRef = useRef<ControlPanelAction | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const flashTimerRef = useRef<number | undefined>(undefined);
  const diagnosticsRef = useRef<HTMLElement | null>(null);
  const diagnosticsHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const announce = useCallback((tone: Notice["tone"], text: string) => {
    noticeIdRef.current += 1;
    setNotice({ id: noticeIdRef.current, tone, text });
  }, []);

  const clearTimer = (ref: { current: number | undefined }) => {
    if (ref.current !== undefined) {
      window.clearTimeout(ref.current);
      ref.current = undefined;
    }
  };

  useEffect(() => {
    const unsubscribe = subscribePanel((message) => {
      if (message.type === "state") {
        const next = message.state;
        stateRef.current = next;
        setState(next);
        setLocale(next.language);

        // 只有对应请求的最终 state 回帧才结束本地等待态；普通快照、复核开始、
        // 写设置、其它请求与过期回帧都不结算当前刷新 / 动作。
        if (message.requestId !== undefined) {
          if (refreshRequestIdRef.current === message.requestId) {
            refreshRequestIdRef.current = null;
            clearTimer(refreshTimerRef);
            setRefreshing(false);
          }
          if (actionRequestIdRef.current === message.requestId) {
            actionRequestIdRef.current = null;
            pendingActionRef.current = null;
            clearTimer(actionTimerRef);
            setPendingAction(null);
          }
        }

        // 已保存的字段在下一份宿主状态到达后结算：撤销草稿、清掉接受态，显示宿主值。
        // 不能拿 sent === next.settings[key] 作唯一判据：含令牌的设置经宿主脱敏后，
        // 状态里的值（例如 `<***>`）永远不等于面板发出的原文，草稿会永远留着。
        let nextDraft = draftRef.current;
        let draftChanged = false;
        const nextAccepted = { ...acceptedRef.current };
        let acceptedChanged = false;
        for (const key of CONTROL_PANEL_SETTING_KEYS) {
          if (!nextAccepted[key]) continue;
          delete nextAccepted[key];
          sentValuesRef.current.delete(key);
          nextDraft = withoutDraft(nextDraft, key);
          draftChanged = true;
          acceptedChanged = true;
        }
        if (draftChanged) {
          draftRef.current = nextDraft;
          setDraft(nextDraft);
        }
        if (acceptedChanged) {
          acceptedRef.current = nextAccepted;
          setAccepted(nextAccepted);
        }
        return;
      }

      if (message.type === "settingsResult") {
        const key = message.key;
        if (key) {
          const nextSaving = savingKeysRef.current.filter((item) => item !== key);
          savingKeysRef.current = nextSaving;
          setSavingKeys(nextSaving);
          if (message.ok) {
            const nextAccepted = { ...acceptedRef.current, [key]: true };
            const current = stateRef.current;
            if (current && sentValuesRef.current.get(key) === current.settings[key]) {
              // 未脱敏且宿主 state 已经先到：不必再等下一帧。脱敏值无法逐字相等，
              // 留在 accepted 里，等下一份 state 到达时由上面的无条件结算清掉。
              delete nextAccepted[key];
              sentValuesRef.current.delete(key);
              const nextDraft = withoutDraft(draftRef.current, key);
              draftRef.current = nextDraft;
              setDraft(nextDraft);
            }
            acceptedRef.current = nextAccepted;
            setAccepted(nextAccepted);
            setFieldErrors((prev) => {
              if (!(key in prev)) return prev;
              const nextErrors = { ...prev };
              delete nextErrors[key];
              return nextErrors;
            });
          } else {
            setFieldErrors((prev) => ({ ...prev, [key]: message.code ?? "failed" }));
          }
        }
        const batch = saveBatchRef.current;
        if (batch) {
          batch.outstanding = Math.max(0, batch.outstanding - 1);
          if (!message.ok) batch.failed = true;
          if (batch.outstanding === 0) {
            saveBatchRef.current = null;
            announce(
              batch.failed ? "error" : "ok",
              batch.failed ? textsRef.current.controlPanelSettingSaveFailed : textsRef.current.controlPanelSettingsSaved,
            );
          }
        } else if (!message.ok) {
          announce("error", textsRef.current.controlPanelSettingSaveFailed);
        }
        return;
      }

      if (message.type === "copyResult") {
        setCopied(message.ok ? "ok" : "failed");
        announce(
          message.ok ? "ok" : "error",
          message.ok
            ? textsRef.current.controlPanelDiagnosticsCopied
            : textsRef.current.controlPanelDiagnosticsCopyFailed,
        );
        clearTimer(copyTimerRef);
        copyTimerRef.current = window.setTimeout(() => setCopied(null), 1600);
        return;
      }

      if (message.type === "focus") {
        setFocusTick((tick) => tick + 1);
      }
    });

    postPanel({ type: "ready" });
    return () => {
      unsubscribe();
      clearTimer(refreshTimerRef);
      clearTimer(actionTimerRef);
      clearTimer(copyTimerRef);
      clearTimer(flashTimerRef);
      refreshRequestIdRef.current = null;
      actionRequestIdRef.current = null;
      pendingActionRef.current = null;
    };
    // announce 用 ref 与 setState，引用稳定；订阅只建一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [announce]);

  // 提示自动消失（新的提示会重置计时）。
  useEffect(() => {
    if (!notice) return;
    const id = notice.id;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current?.id === id ? null : current));
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // 宿主原生设置在面板打开期间被别处修改：未保存的草稿保留并提示。
  useEffect(() => {
    if (!state) return;
    const previous = previousSettingsRef.current;
    previousSettingsRef.current = state.settings;
    if (!previous) return;
    const currentDraft = draftRef.current;
    let changed = false;
    for (const key of CONTROL_PANEL_SETTING_KEYS) {
      if (previous[key] === state.settings[key]) continue;
      const draftValue = currentDraft[key];
      if (draftValue === undefined) continue;
      if (isDraftDirty(key, state.settings[key], draftValue)) changed = true;
    }
    if (changed) setExternalChanged(true);
  }, [state]);

  const loaded = state !== null;
  useEffect(() => {
    if (focusTick === 0 || !loaded) return;
    const heading = diagnosticsHeadingRef.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    const reduced = typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    diagnosticsRef.current?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    setFlashDiagnostics(true);
    clearTimer(flashTimerRef);
    flashTimerRef.current = window.setTimeout(() => setFlashDiagnostics(false), 1800);
  }, [focusTick, loaded]);

  const analysis = useMemo(
    () => {
      if (!state) return null;
      // 保留编辑中的草稿，但原生多行命令不参与本次校验或提交。
      const editable = state.capabilities.commandMultiline ? withoutDraft(draft, "command") : draft;
      return analyzeDraft(state.settings, editable, accepted);
    },
    [state, draft, accepted],
  );

  useEffect(() => {
    if (!externalChanged || !analysis) return;
    if (analysis.dirty.length === 0 && savingKeysRef.current.length === 0) setExternalChanged(false);
  }, [externalChanged, analysis]);

  if (!state) {
    return (
      <div className="cp-root">
        <div className="cp-frame">
          <div className="cp-page">
            <div className="cp-loading" role="status">
              <span className="cp-loading-dot" aria-hidden="true" />
              {texts.controlPanelLoading}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const live = state.live;
  const cap = state.capabilities;
  const settings = state.settings;
  const saving = savingKeys.length > 0;
  const locked = actionsLocked(state, pendingAction !== null);
  const disconnectDisabled = pendingAction === "stopReconnect";
  const dirtyKeys = analysis?.dirty ?? [];
  const invalidCount = analysis ? Object.keys(analysis.invalid).length : 0;

  const refresh = () => {
    if (refreshRequestIdRef.current !== null) return;
    const requestId = nextRequestId();
    refreshRequestIdRef.current = requestId;
    setRefreshing(true);
    clearTimer(refreshTimerRef);
    refreshTimerRef.current = window.setTimeout(() => {
      if (refreshRequestIdRef.current !== requestId) return;
      refreshRequestIdRef.current = null;
      refreshTimerRef.current = undefined;
      setRefreshing(false);
    }, 20000);
    postPanel({ type: "refresh", requestId });
  };

  const runAction = (action: ControlPanelAction) => {
    const current = pendingActionRef.current;
    // 断开/停止连接可以覆盖仍在等待的其它动作；已经在断开时禁止重复发送。
    if (current === "stopReconnect") return;
    if (current !== null && action !== "stopReconnect") return;
    const requestId = nextRequestId();
    actionRequestIdRef.current = requestId;
    pendingActionRef.current = action;
    setPendingAction(action);
    clearTimer(actionTimerRef);
    actionTimerRef.current = window.setTimeout(() => {
      if (actionRequestIdRef.current !== requestId) return;
      actionRequestIdRef.current = null;
      pendingActionRef.current = null;
      actionTimerRef.current = undefined;
      setPendingAction(null);
    }, 30000);
    postPanel({ type: "action", action, requestId });
  };

  const changeField = (key: ControlPanelSettingKey, value: SettingDraftValue) => {
    if (savingKeys.length > 0) return;
    const nextDraft = withDraft(draftRef.current, key, value);
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    if (acceptedRef.current[key]) {
      const nextAccepted = { ...acceptedRef.current };
      delete nextAccepted[key];
      acceptedRef.current = nextAccepted;
      setAccepted(nextAccepted);
    }
    if (key in fieldErrors) {
      setFieldErrors((prev) => {
        if (!(key in prev)) return prev;
        const nextErrors = { ...prev };
        delete nextErrors[key];
        return nextErrors;
      });
    }
  };

  const resetForm = () => {
    if (savingKeys.length > 0) return;
    draftRef.current = {};
    setDraft({});
    acceptedRef.current = {};
    setAccepted({});
    setFieldErrors({});
    setExternalChanged(false);
  };

  const saveSettings = () => {
    if (!analysis || savingKeys.length > 0 || analysis.dirty.length === 0 || Object.keys(analysis.invalid).length > 0) {
      return;
    }
    const updates: Array<{ key: ControlPanelSettingKey; value: string | number | boolean }> = [];
    for (const key of analysis.dirty) {
      const draftValue = draft[key];
      if (draftValue === undefined) continue;
      const checked = validateDraftValue(key, draftValue);
      if (!checked.ok || checked.value === undefined) continue;
      sentValuesRef.current.set(key, checked.value);
      updates.push({ key, value: checked.value });
    }
    if (!updates.length) return;
    saveBatchRef.current = { outstanding: updates.length, failed: false };
    savingKeysRef.current = updates.map((item) => item.key);
    setSavingKeys(savingKeysRef.current);
    setFieldErrors({});
    setExternalChanged(false);
    for (const update of updates) postSetting(update.key, update.value);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    saveSettings();
  };

  const openAction: ControlPanelAction = live.target === "desktop" ? "openDesktop" : "openInBrowser";
  const openLabel = live.target === "desktop" ? texts.openDesktop : texts.controlPanelOpenInBrowser;
  const openEnabled = live.connection === "connected" &&
    (live.target === "desktop" ? cap.canOpenDesktop : cap.canOpenBrowser);

  // ---------- 内部卡 ----------
  const internalStatus = internalCardStatus(state);
  const internalActive = internalStatus === "connected";
  const internalHint =
    internalStatus === "connected"
      ? ""
      : internalStatus === "running"
        ? texts.controlPanelInternalRunningHint
        : internalStatus === "notRunning"
          ? texts.controlPanelInternalNotRunningHint
          : texts.controlPanelInternalNotConfiguredHint;
  const internalTone: Tone =
    internalStatus === "connected" ? "success" : internalStatus === "running" ? "info" : "neutral";
  const internalStatusText =
    internalStatus === "connected"
      ? texts.controlPanelConnected
      : internalStatus === "running"
        ? texts.controlPanelRunning
        : internalStatus === "notRunning"
          ? texts.controlPanelNotRunning
          : texts.controlPanelUnconfigured;
  const internalConnecting = live.connection === "connecting" && live.target === "internal";
  const showInternalControls = cap.internalConfigured || live.internalRunning;
  const internalConnectedElsewhere = live.connection === "connected" && live.target !== "internal";
  const internalPrimaryLabel = !live.internalRunning
    ? texts.controlPanelStartAndConnect
    : internalConnectedElsewhere
      ? texts.controlPanelSwitchHere
      : texts.controlPanelConnectInternal;

  // ---------- 外部卡 ----------
  const externalState = externalCardState(state);
  const externalConnectedHere =
    externalState === "connected" && live.connection === "connected" && live.target === "external";
  const externalCanConnect =
    externalState === "unreachable" || externalState === "available" || externalState === "connected";
  const externalPrimaryDisabled =
    locked || (externalState !== "needsAuth" && !externalCanConnect);
  const externalCanSetToken =
    !cap.externalChecking && cap.externalConfigured &&
    (externalState === "available" || externalState === "connected" || externalState === "needsAuth");
  const externalSwitchesHere = live.connection === "connected" && externalState !== "connected";
  const externalPrimaryLabel = externalSwitchesHere
    ? texts.controlPanelSwitchHere
    : texts.controlPanelConnectExternal;

  // ---------- 桌面端卡 ----------
  const desktopStatus = desktopCardStatus(state);
  const desktopActive = desktopStatus === "connected";
  const desktopHint =
    desktopStatus === "connected"
      ? texts.controlPanelDesktopConnectedHint
      : desktopStatus === "running"
        ? texts.controlPanelDesktopRunningHint
        : desktopStatus === "notRunning"
          ? texts.controlPanelDesktopNotRunningHint
          : texts.controlPanelDesktopNotConfiguredHint;
  const desktopTone: Tone = desktopStatus === "connected" ? "success" : desktopStatus === "running" ? "info" : "neutral";
  const desktopStatusText =
    desktopStatus === "connected"
      ? texts.controlPanelConnected
      : desktopStatus === "running"
        ? texts.controlPanelRunning
        : desktopStatus === "notRunning"
          ? texts.controlPanelNotRunning
          : texts.controlPanelUnconfigured;
  const desktopConnecting = live.connection === "connecting" && live.target === "desktop";
  const desktopConnectedElsewhere = live.connection === "connected" && live.target !== "desktop";
  const desktopPrimaryLabel = !live.desktopRunning
    ? texts.controlPanelStartAndConnect
    : desktopConnectedElsewhere
      ? texts.controlPanelSwitchHere
      : texts.controlPanelConnectDesktop;

  // ---------- 诊断行 ----------
  const diagnostics = state.diagnostics;
  const diagnosticRows: Array<{ label: string; value: ReactNode; pre?: boolean }> = [];
  if (diagnostics.serverState !== undefined) {
    diagnosticRows.push({ label: texts.controlPanelDiagServerState, value: diagnostics.serverState });
  }
  if (diagnostics.target !== undefined) {
    diagnosticRows.push({ label: texts.controlPanelDiagTarget, value: targetLabel(texts, diagnostics.target) });
  }
  if (diagnostics.baseUrl) {
    diagnosticRows.push({ label: texts.controlPanelDiagActualAddress, value: <code>{diagnostics.baseUrl}</code> });
  }
  if (diagnostics.ownership !== undefined) {
    diagnosticRows.push({ label: texts.controlPanelDiagOwnership, value: ownershipLabel(texts, diagnostics.ownership) });
  }
  if (diagnostics.hostCount !== undefined) {
    diagnosticRows.push({ label: texts.controlPanelDiagHostCount, value: texts.controlPanelHostCount(diagnostics.hostCount) });
  }
  if (diagnostics.detail) {
    diagnosticRows.push({ label: texts.controlPanelDiagDetail, value: diagnostics.detail, pre: true });
  }
  if (diagnostics.processes !== undefined) {
    diagnosticRows.push({
      label: texts.controlPanelDiagProcesses,
      value: <span className="cp-mono">{processText(texts, diagnostics)}</span>,
    });
  }
  if (diagnostics.rendezvousDirectory) {
    diagnosticRows.push({
      label: texts.controlPanelDiagRendezvous,
      value: <code>{diagnostics.rendezvousDirectory}</code>,
    });
  }
  if (diagnostics.logPath) {
    diagnosticRows.push({ label: texts.controlPanelDiagSupervisorLog, value: <code>{diagnostics.logPath}</code> });
  }
  if (diagnostics.extensionLogChannel) {
    diagnosticRows.push({ label: texts.controlPanelDiagExtensionLog, value: diagnostics.extensionLogChannel });
  }

  return (
    <div className="cp-root" lang={locale === "zh" ? "zh-CN" : "en"}>
      <div className="cp-frame">
        <div className="cp-page">
        <header className="cp-header">
          <div className="cp-brand">
            <span className="cp-brand-icon" aria-hidden="true">
              <IconDsh size={22} />
            </span>
            <div className="cp-brand-text">
              <h1>{texts.controlPanel}</h1>
              <p>{texts.controlPanelSubtitle}</p>
            </div>
          </div>
          <div className="cp-head-actions">
            <ActionButton
              variant="secondary"
              onClick={refresh}
              disabled={refreshing}
              title={texts.controlPanelRefreshHint}
              icon={<IconRefresh size={14} />}
            >
              {refreshing ? texts.controlPanelRefreshing : texts.controlPanelRefresh}
            </ActionButton>
            <ActionButton
              variant="secondary"
              onClick={() => runAction("showLogs")}
              title={texts.controlPanelViewLogs}
              icon={<IconLogs size={14} />}
            >
              {texts.controlPanelViewLogs}
            </ActionButton>
          </div>
        </header>

        <main className="cp-main">
          <section className="cp-section" aria-labelledby="cp-connection-title">
            <div className="cp-section-head">
              <h2 id="cp-connection-title">{texts.controlPanelSectionConnection}</h2>
            </div>
            <div className="cp-card cp-connection-card">
              <div className="cp-connection-main">
                <div className="cp-connection-line">
                  <Pill tone={connectionTone(live.connection)} dot>
                    {connectionLabel(texts, live.connection)}
                  </Pill>
                  <span className="cp-target" title={targetLabel(texts, live.target)}>
                    {targetIcon(live.target)}
                    <span>{targetLabel(texts, live.target)}</span>
                  </span>
                  {live.unresponsive ? (
                    <Pill tone="warning" icon={<IconAlert size={13} />}>
                      {texts.controlPanelUnresponsive}
                    </Pill>
                  ) : null}
                  {live.busy ? (
                    <Pill tone="info" icon={<IconInfo size={13} />}>
                      {texts.controlPanelBusy}
                    </Pill>
                  ) : null}
                </div>
                <div className="cp-kv">
                  <span className="cp-kv-label">{texts.controlPanelActualAddress}</span>
                  {live.baseUrl ? (
                    <code className="cp-kv-code">{live.baseUrl}</code>
                  ) : (
                    <span className="cp-muted">{texts.controlPanelNoActualAddress}</span>
                  )}
                </div>
                {live.detail ? (
                  <div className="cp-detail">
                    <span className="cp-kv-label">{texts.controlPanelDetail}</span>
                    <div className="cp-detail-text">{live.detail}</div>
                  </div>
                ) : null}
              </div>
              <div className="cp-connection-actions">
                {live.connection === "connected" ? (
                  <ActionButton
                    variant="primary"
                    onClick={() => runAction(openAction)}
                    disabled={pendingAction !== null || !openEnabled}
                    icon={live.target === "desktop" ? <IconDesktop size={14} /> : <IconExternal size={14} />}
                  >
                    {openLabel}
                  </ActionButton>
                ) : null}
                {live.connection === "connecting" ? (
                  <ActionButton
                    variant="secondary"
                    onClick={() => runAction("stopReconnect")}
                    disabled={disconnectDisabled}
                    title={texts.controlPanelDisconnectHint}
                    icon={<IconPlug size={14} />}
                  >
                    {texts.stopReconnect}
                  </ActionButton>
                ) : null}
                {live.connection === "connected" ? (
                  <ActionButton
                    variant="secondary"
                    onClick={() => runAction("stopReconnect")}
                    disabled={disconnectDisabled}
                    title={texts.controlPanelDisconnectHint}
                    icon={<IconPlug size={14} />}
                  >
                    {texts.controlPanelDisconnect}
                  </ActionButton>
                ) : null}
              </div>
            </div>
          </section>

          <section className="cp-section" aria-labelledby="cp-services-title">
            <div className="cp-section-head">
              <h2 id="cp-services-title">{texts.controlPanelSectionServices}</h2>
            </div>
            <div className="cp-cards">
              <article className="cp-card cp-service" aria-labelledby="cp-internal-title" data-service="internal">
                <header className="cp-card-head">
                  <div className="cp-card-title">
                    <span className="cp-card-icon" aria-hidden="true">
                      <IconPlug size={16} />
                    </span>
                    <h3 id="cp-internal-title">{texts.controlPanelTargetInternal}</h3>
                  </div>
                  <Pill tone={internalTone} dot>
                    {internalStatusText}
                  </Pill>
                </header>
                <p className="cp-card-desc">{texts.controlPanelInternalDescription}</p>
                {internalHint ? <p className="cp-card-hint">{internalHint}</p> : null}
                {cap.internalControlled ? (
                  <div className="cp-badges">
                    <Pill tone="success" icon={<IconCheck size={13} />}>
                      {texts.controlPanelControlled}
                    </Pill>
                  </div>
                ) : null}
                {live.internalRunning && !cap.internalControlled ? (
                  <p className="cp-card-note cp-card-warn">
                    <IconAlert size={13} />
                    <span>{texts.controlPanelInternalNoControlHint}</span>
                  </p>
                ) : null}
                <div className="cp-card-actions">
                  {!internalActive ? (
                    internalConnecting ? (
                      <ActionButton variant="primary" disabled icon={<IconPlug size={14} />}>
                        {texts.connectingInternal}
                      </ActionButton>
                    ) : (
                      <ActionButton
                        variant="primary"
                        onClick={() => runAction(live.internalRunning ? "connectInternal" : "startInternal")}
                        disabled={locked || !cap.internalConfigured}
                        title={!cap.internalConfigured ? texts.controlPanelInternalNotConfiguredHint : undefined}
                        icon={<IconPlug size={14} />}
                      >
                        {internalPrimaryLabel}
                      </ActionButton>
                    )
                  ) : null}
                  {showInternalControls ? (
                    <>
                      <ActionButton
                        variant="secondary"
                        onClick={() => runAction("stopInternal")}
                        disabled={locked || !cap.internalControlled}
                        title={!cap.internalControlled ? texts.controlPanelStopNeedsControl : undefined}
                        icon={<IconInfo size={14} />}
                      >
                        {texts.controlPanelStopInternal}
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        onClick={() => runAction("restartInternal")}
                        disabled={locked || !cap.hasControlForRestart}
                        title={!cap.hasControlForRestart ? texts.controlPanelStopNeedsControl : undefined}
                        icon={<IconRefresh size={14} />}
                      >
                        {texts.controlPanelRestartInternal}
                      </ActionButton>
                    </>
                  ) : null}
                </div>
              </article>

              <article className="cp-card cp-service" aria-labelledby="cp-external-title" data-service="external">
                <header className="cp-card-head">
                  <div className="cp-card-title">
                    <span className="cp-card-icon" aria-hidden="true">
                      <IconGlobe size={16} />
                    </span>
                    <h3 id="cp-external-title">{texts.controlPanelTargetExternal}</h3>
                  </div>
                  <Pill tone={externalTone(externalState)} dot>
                    {externalStatusLabel(texts, externalState)}
                  </Pill>
                </header>
                <p className="cp-card-desc">{texts.controlPanelExternalDescription}</p>
                <p className="cp-card-hint">{externalHint(texts, externalState)}</p>
                <div className="cp-badges">
                  {externalConnectedHere ? (
                    <Pill tone="info" icon={<IconCheck size={13} />}>
                      {texts.controlPanelCurrentTarget}
                    </Pill>
                  ) : null}
                </div>
                <dl className="cp-card-facts">
                  <div>
                    <dt>{texts.controlPanelConfiguredAddress}</dt>
                    <dd>
                      {settings.url.trim() ? (
                        <code>{settings.url.trim()}</code>
                      ) : (
                        <span className="cp-muted">{texts.controlPanelNotSet}</span>
                      )}
                    </dd>
                  </div>
                  {externalConnectedHere && live.baseUrl ? (
                    <div>
                      <dt>{texts.controlPanelActualAddress}</dt>
                      <dd>
                        <code>{live.baseUrl}</code>
                      </dd>
                    </div>
                  ) : null}
                </dl>
                <div className="cp-card-actions">
                  {externalState === "needsAuth" ? null : externalConnectedHere ? (
                    <ActionButton
                      variant="primary"
                      onClick={() => runAction("stopReconnect")}
                      disabled={disconnectDisabled}
                      title={texts.controlPanelDisconnectHint}
                      icon={<IconPlug size={14} />}
                    >
                      {texts.controlPanelDisconnect}
                    </ActionButton>
                  ) : (
                    <ActionButton
                      variant="primary"
                      onClick={() => runAction("connectExternal")}
                      disabled={externalPrimaryDisabled}
                      title={!externalCanConnect ? externalHint(texts, externalState) : undefined}
                      icon={<IconGlobe size={14} />}
                    >
                      {externalPrimaryLabel}
                    </ActionButton>
                  )}
                  {externalCanSetToken ? (
                    <ActionButton
                      variant={externalState === "needsAuth" ? "primary" : "secondary"}
                      onClick={() => runAction("setToken")}
                      disabled={locked}
                      icon={<IconKey size={14} />}
                    >
                      {texts.controlPanelSetToken}
                    </ActionButton>
                  ) : null}
                </div>
              </article>

              <article className="cp-card cp-service" aria-labelledby="cp-desktop-title" data-service="desktop">
                <header className="cp-card-head">
                  <div className="cp-card-title">
                    <span className="cp-card-icon" aria-hidden="true">
                      <IconDesktop size={16} />
                    </span>
                    <h3 id="cp-desktop-title">{texts.controlPanelTargetDesktop}</h3>
                  </div>
                  <Pill tone={desktopTone} dot>
                    {desktopStatusText}
                  </Pill>
                </header>
                <p className="cp-card-desc">{texts.controlPanelDesktopDescription}</p>
                <p className="cp-card-hint">{desktopHint}</p>
                <div className="cp-badges">
                  {desktopActive ? (
                    <Pill tone="info" icon={<IconCheck size={13} />}>
                      {texts.controlPanelCurrentTarget}
                    </Pill>
                  ) : null}
                </div>
                <dl className="cp-card-facts">
                  <div>
                    <dt>{texts.controlPanelConfiguredExecutable}</dt>
                    <dd>
                      {settings.desktopExecutable.trim() ? (
                        <code>{settings.desktopExecutable.trim()}</code>
                      ) : (
                        <span className="cp-muted">{texts.controlPanelNotSet}</span>
                      )}
                    </dd>
                  </div>
                </dl>
                <div className="cp-card-actions">
                  {desktopConnecting ? (
                    <ActionButton variant="primary" disabled icon={<IconDesktop size={14} />}>
                      {texts.connectingDesktop}
                    </ActionButton>
                  ) : desktopActive ? (
                    <ActionButton
                      variant="primary"
                      onClick={() => runAction("stopReconnect")}
                      disabled={disconnectDisabled}
                      title={texts.controlPanelDisconnectHint}
                      icon={<IconPlug size={14} />}
                    >
                      {texts.controlPanelDisconnect}
                    </ActionButton>
                  ) : (
                    <ActionButton
                      variant="primary"
                      onClick={() => runAction(live.desktopRunning ? "connectDesktop" : "startDesktop")}
                      disabled={locked || !cap.desktopConfigured}
                      title={!cap.desktopConfigured ? texts.controlPanelDesktopNotConfiguredHint : undefined}
                      icon={<IconDesktop size={14} />}
                    >
                      {desktopPrimaryLabel}
                    </ActionButton>
                  )}
                  <ActionButton
                    variant="secondary"
                    onClick={() => runAction("openDesktop")}
                    disabled={pendingAction !== null || !cap.canOpenDesktop}
                    icon={<IconExternal size={14} />}
                  >
                    {texts.controlPanelOpenDesktopButton}
                  </ActionButton>
                </div>
              </article>
            </div>
          </section>

          <section className="cp-section" aria-labelledby="cp-settings-title">
            <div className="cp-section-head">
              <h2 id="cp-settings-title">{texts.controlPanelSectionSettings}</h2>
              <div className="cp-head-actions">
                <ActionButton
                  variant="ghost"
                  small
                  onClick={() => postPanel({ type: "openNativeSettings" })}
                  title={texts.controlPanelOpenNativeSettings}
                  icon={<IconExternal size={14} />}
                >
                  {texts.controlPanelOpenNativeSettings}
                </ActionButton>
              </div>
            </div>
            <p className="cp-section-intro">{texts.controlPanelSettingsIntro}</p>
            <p className="cp-section-note">
              <IconInfo size={14} />
              <span>{texts.controlPanelSettingsWindowNote}</span>
            </p>
            {cap.remote ? (
              <p className="cp-section-note cp-section-note-remote">
                <IconGlobe size={14} />
                <span>{texts.controlPanelSettingsRemoteNote}</span>
              </p>
            ) : null}
            {externalChanged ? (
              <div className="cp-banner" role="status">
                <IconAlert size={15} />
                <span className="cp-banner-text">{texts.controlPanelExternalChanged}</span>
                <ActionButton variant="secondary" small onClick={resetForm} disabled={saving}>
                  {texts.controlPanelLoadLatest}
                </ActionButton>
              </div>
            ) : null}
            <form className="cp-form" onSubmit={onSubmit} noValidate>
              {CONTROL_PANEL_SETTING_KEYS.map((key) => {
                const booleanField = isBooleanSetting(key);
                const [label, description] = settingText(texts, key);
                const multiline = key === "command" && cap.commandMultiline;
                const value = fieldValue(settings, draft, key);
                const scope =
                  CONTROL_PANEL_SETTING_SCOPES[key] === "window"
                    ? texts.controlPanelScopeWindow
                    : texts.controlPanelScopeMachine;
                const rawDraft = multiline ? undefined : draft[key];
                const dirty = !accepted[key] && rawDraft !== undefined &&
                  isDraftDirty(key, settings[key], rawDraft);
                const pendingKey = key === "autoConnect" || key === "supervisorIdleSec" ? undefined : key;
                const pending = pendingKey !== undefined ? state.pending[pendingKey] === true : false;
                const shortcut = pendingKey !== undefined && pending ? pendingShortcut(state, pendingKey) : null;
                const validation = rawDraft !== undefined ? validateDraftValue(key, rawDraft) : null;
                const localReason = validation && !validation.ok ? validation.reason : undefined;
                const hostError = fieldErrors[key];
                const errorText = localReason
                  ? localErrorText(texts, localReason)
                  : hostError
                    ? hostErrorText(texts, hostError)
                    : null;
                const inputId = "cp-setting-" + key;
                const descId = inputId + "-desc";
                const errorId = inputId + "-error";
                const describedBy = errorText ? descId + " " + errorId : descId;
                const shortcutLocked = shortcut?.action === "stopReconnect" ? disconnectDisabled : locked;
                return (
                  <div
                    className={"cp-field" + (errorText ? " is-invalid" : "") + (booleanField ? " cp-field-toggle" : "")}
                    key={key}
                    data-setting={key}
                  >
                    <div className="cp-field-head">
                      {booleanField ? (
                        <label className="cp-check" htmlFor={inputId}>
                          <input
                            id={inputId}
                            className="cp-checkbox"
                            type="checkbox"
                            checked={value === true}
                            onChange={(event) => changeField(key, event.target.checked)}
                            disabled={saving}
                            aria-describedby={describedBy}
                          />
                          <span className="cp-field-label">{label}</span>
                        </label>
                      ) : (
                        <label className="cp-field-label" htmlFor={inputId}>
                          {label}
                        </label>
                      )}
                      <div className="cp-field-badges">
                        <Pill tone="neutral">{scope}</Pill>
                        {dirty ? <Pill tone="warning">{texts.controlPanelUnsaved}</Pill> : null}
                        {pending ? <Pill tone="info" dot>{texts.controlPanelPending}</Pill> : null}
                      </div>
                    </div>
                    {booleanField ? null : (
                      <input
                        id={inputId}
                        className="cp-input"
                        type={key === "supervisorIdleSec" ? "number" : "text"}
                        value={!multiline && typeof value === "string" ? value : ""}
                        onChange={(event) => changeField(key, event.target.value)}
                        onPaste={(event) => {
                          if (!isMultiline(event.clipboardData.getData("text/plain"))) return;
                          event.preventDefault();
                          announce("error", texts.controlPanelSettingInvalidLine);
                        }}
                        disabled={saving || multiline}
                        spellCheck={false}
                        autoComplete="off"
                        {...(key === "supervisorIdleSec" ? { min: IDLE_SEC_MIN, max: IDLE_SEC_MAX, step: 1, inputMode: "numeric" as const } : {})}
                        aria-invalid={errorText ? true : undefined}
                        aria-describedby={describedBy}
                      />
                    )}
                    <p className="cp-field-desc" id={descId}>
                      {multiline ? texts.controlPanelSettingCommandMultiline : description}
                    </p>
                    {pending ? (
                      <div className="cp-pending-row">
                        <Pill tone="info" dot>
                          {texts.controlPanelPending}
                        </Pill>
                        {key === "command" ? (
                          <span className="cp-pending-hint">{texts.controlPanelPendingCommandHint}</span>
                        ) : null}
                        {shortcut !== null ? (
                          <span className="cp-pending-apply">
                            <span className="cp-pending-label">{texts.controlPanelApplyPending}</span>
                            <ActionButton
                              variant="secondary"
                              small
                              onClick={() => runAction(shortcut.action)}
                              disabled={shortcutLocked}
                              icon={<IconRefresh size={13} />}
                            >
                              {shortcutLabel(texts, shortcut.id)}
                            </ActionButton>
                          </span>
                        ) : null}
                        {shortcut !== null && key !== "command" && shortcut.action !== "stopReconnect" ? (
                          <span className="cp-pending-hint">{texts.controlPanelPendingSwitchHint}</span>
                        ) : null}
                      </div>
                    ) : null}
                    {errorText ? (
                      <p className="cp-field-error" id={errorId} role="alert">
                        <IconAlert size={13} />
                        <span>{errorText}</span>
                      </p>
                    ) : null}
                  </div>
                );
              })}
              <div className="cp-form-footer">
                <span className="cp-form-status" role="status" aria-live="polite">
                  {saving
                    ? texts.controlPanelSaving
                    : dirtyKeys.length > 0
                      ? texts.controlPanelDirtyCount(dirtyKeys.length)
                      : ""}
                </span>
                <div className="cp-form-actions">
                  <ActionButton
                    variant="ghost"
                    onClick={resetForm}
                    disabled={saving || dirtyKeys.length === 0}
                  >
                    {texts.controlPanelDiscard}
                  </ActionButton>
                  <ActionButton
                    variant="primary"
                    type="submit"
                    disabled={saving || dirtyKeys.length === 0 || invalidCount > 0}
                  >
                    {saving ? texts.controlPanelSaving : texts.controlPanelSave}
                  </ActionButton>
                </div>
              </div>
            </form>
          </section>

          <section
            className={"cp-section cp-diagnostics" + (flashDiagnostics ? " is-focus-flash" : "")}
            aria-labelledby="cp-diagnostics-title"
            ref={diagnosticsRef}
          >
            <div className="cp-section-head">
              <h2 id="cp-diagnostics-title" tabIndex={-1} ref={diagnosticsHeadingRef}>
                {texts.controlPanelSectionDiagnostics}
              </h2>
              <div className="cp-head-actions">
                <ActionButton
                  variant="secondary"
                  small
                  onClick={() => postPanel({ type: "copyDiagnostics" })}
                  title={texts.controlPanelCopyDiagnostics}
                  icon={copied === "ok" ? <IconCheck size={14} /> : <IconCopy size={14} />}
                >
                  {texts.controlPanelCopyDiagnostics}
                </ActionButton>
              </div>
            </div>
            <p className="cp-section-intro">{texts.controlPanelDiagnosticsIntro}</p>
            <div className="cp-diagnostics-body">
              {diagnosticRows.length ? (
                <dl className="cp-diag-list">
                  {diagnosticRows.map((row, index) => (
                    <div className="cp-diag-row" key={row.label + ":" + index}>
                      <dt>{row.label}</dt>
                      <dd className={row.pre ? "cp-pre" : undefined}>{row.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {diagnostics.logTail ? (
                <div className="cp-logtail">
                  <div className="cp-logtail-label">{texts.controlPanelDiagLogTail}</div>
                  <pre>{diagnostics.logTail}</pre>
                </div>
              ) : null}
              {!diagnosticRows.length && !diagnostics.logTail ? (
                <p className="cp-empty">{texts.controlPanelDiagEmpty}</p>
              ) : null}
            </div>
          </section>
        </main>
        </div>
      </div>

      {notice ? (
        <div
          className={"cp-toast cp-toast-" + notice.tone}
          role={notice.tone === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {notice.tone === "error" ? <IconAlert size={14} /> : <IconCheck size={14} />}
          <span>{notice.text}</span>
        </div>
      ) : null}
    </div>
  );
}
