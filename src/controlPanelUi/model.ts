import type {
  ControlPanelAction,
  ControlPanelExternalState,
  ControlPanelSettingKey,
  ControlPanelSettings,
  ControlPanelViewState,
} from "../shared/controlPanel";

/**
 * 控制面板的纯界面模型：草稿与原生设置的比较、逐字段校验、待生效项的
 * 快捷动作选择。全部是不碰 DOM 的纯函数，离线回归可直接驱动（scripts/controlPanelModel.test.ts）。
 *
 * 草稿只覆盖用户改过的字段：未改动的字段始终跟随宿主推送的原生设置原值，
 * 因此在 VS Code 设置页里改了设置，面板会立即显示新值；已改动的草稿绝不会被
 * 宿主推送覆盖（"保留编辑中数据"）。
 */

export type SettingDraftValue = string | boolean;
export type ControlPanelDraft = Partial<Record<ControlPanelSettingKey, SettingDraftValue>>;

export const BOOLEAN_SETTING_KEYS: readonly ControlPanelSettingKey[] = [
  "autoConnect",
  "trustSystemCertificates",
];

export const TEXT_SETTING_KEYS: readonly ControlPanelSettingKey[] = [
  "command",
  "url",
  "desktopExecutable",
  "internalCaFile",
  "externalCaFile",
];

/** 待生效项在界面上的快捷操作 id（决定按钮文案；动作本身仍是 ControlPanelAction）。 */
export type PendingShortcutId =
  | "restartInternal"
  | "connectInternal"
  | "stopInternal"
  | "reconnectInternal"
  | "connectExternal"
  | "reconnectExternal"
  | "setToken"
  | "startDesktop"
  | "reconnectDesktop"
  | "disconnect";

export type PendingShortcut =
  | { kind: "action"; id: PendingShortcutId; action: ControlPanelAction; hint?: "needsControl" }
  | { kind: "hint"; hint: "needsControl" };

export type PendingSettingKey =
  | "command"
  | "url"
  | "desktopExecutable"
  | "internalCaFile"
  | "externalCaFile"
  | "trustSystemCertificates";

export type SettingInvalidReason = "type" | "idle" | "line";

export interface SettingValidation {
  ok: boolean;
  /** 校验通过时的归一化值（文本去首尾空白、数字转为 number）。 */
  value?: string | number | boolean;
  reason?: SettingInvalidReason;
}

/** 原生设置在表单里的展示值（布尔用开关、数字用原始数字串、其余是文本）。 */
export function hostDraftValue(
  settings: ControlPanelSettings,
  key: ControlPanelSettingKey,
): SettingDraftValue {
  switch (key) {
    case "autoConnect":
      return settings.autoConnect;
    case "trustSystemCertificates":
      return settings.trustSystemCertificates;
    case "supervisorIdleSec":
      return String(settings.supervisorIdleSec);
    default:
      return settings[key];
  }
}

/** 某个字段此刻显示的值：优先用户的草稿，否则跟随宿主设置。 */
export function fieldValue(
  settings: ControlPanelSettings,
  draft: ControlPanelDraft,
  key: ControlPanelSettingKey,
): SettingDraftValue {
  return draft[key] ?? hostDraftValue(settings, key);
}

/** 写入一条草稿，返回新对象（不修改入参）。 */
export function withDraft(
  draft: ControlPanelDraft,
  key: ControlPanelSettingKey,
  value: SettingDraftValue,
): ControlPanelDraft {
  return { ...draft, [key]: value };
}

/** 去掉一条草稿，让该字段重新跟随宿主设置。 */
export function withoutDraft(draft: ControlPanelDraft, key: ControlPanelSettingKey): ControlPanelDraft {
  if (!(key in draft)) return draft;
  const next = { ...draft };
  delete next[key];
  return next;
}

/**
 * 校验一条草稿值，通过时给出写回原生配置的归一化值。
 *
 * 界面只做轻量校验：数字范围是原生清单的硬约束（5–600），文本字段只拒绝换行 / NUL。
 * 地址、命令、路径的语义校验由宿主的设置写入逻辑负责（失败回 settingsResult）。
 */
export function validateDraftValue(
  key: ControlPanelSettingKey,
  draftValue: SettingDraftValue,
): SettingValidation {
  if (key === "autoConnect" || key === "trustSystemCertificates") {
    if (typeof draftValue !== "boolean") return { ok: false, reason: "type" };
    return { ok: true, value: draftValue };
  }
  if (key === "supervisorIdleSec") {
    if (typeof draftValue !== "string") return { ok: false, reason: "type" };
    const trimmed = draftValue.trim();
    if (!/^[0-9]+$/.test(trimmed)) return { ok: false, reason: "idle" };
    const seconds = Number(trimmed);
    if (!Number.isSafeInteger(seconds) || seconds < 5 || seconds > 600) return { ok: false, reason: "idle" };
    return { ok: true, value: seconds };
  }
  if (typeof draftValue !== "string") return { ok: false, reason: "type" };
  if (/[\r\n\u0000]/.test(draftValue)) return { ok: false, reason: "line" };
  return { ok: true, value: draftValue.trim() };
}

/** 一条草稿相对宿主设置是否"脏"（按归一化后的值比较，空白差异不算修改）。 */
export function isDraftDirty(
  key: ControlPanelSettingKey,
  hostValue: string | number | boolean,
  draftValue: SettingDraftValue | undefined,
): boolean {
  if (draftValue === undefined) return false;
  const checked = validateDraftValue(key, draftValue);
  if (checked.ok) return checked.value !== hostValue;
  // 无效草稿同样算未保存（保存按钮由 invalidKeys 拦住），除非它只是宿主值的原样重写。
  return typeof draftValue === "string" ? draftValue.trim() !== String(hostValue).trim() : true;
}

export interface DraftAnalysis {
  /** 已填写、未接受、相对宿主设置发生变化的字段。 */
  dirty: ControlPanelSettingKey[];
  /** 逐字段校验错误（只列有草稿且校验不通过的字段）。 */
  invalid: Partial<Record<ControlPanelSettingKey, SettingInvalidReason>>;
}

/**
 * 汇总草稿：哪些字段待保存、哪些不合法。
 *
 * `accepted` 是宿主已回 settingsResult ok、但新 state 还没到的字段：它们仍脏，
 * 但不再重复提交，也不计入"未保存"数量。
 */
export function analyzeDraft(
  settings: ControlPanelSettings,
  draft: ControlPanelDraft,
  accepted: Partial<Record<ControlPanelSettingKey, boolean>> = {},
): DraftAnalysis {
  const dirty: ControlPanelSettingKey[] = [];
  const invalid: Partial<Record<ControlPanelSettingKey, SettingInvalidReason>> = {};
  for (const key of Object.keys(draft) as ControlPanelSettingKey[]) {
    const draftValue = draft[key];
    if (draftValue === undefined) continue;
    const checked = validateDraftValue(key, draftValue);
    if (!checked.ok) invalid[key] = checked.reason ?? "type";
    if (accepted[key]) continue;
    if (isDraftDirty(key, settings[key], draftValue)) dirty.push(key);
  }
  return { dirty, invalid };
}

export type InternalCardStatus = "connected" | "running" | "notRunning" | "unconfigured";
export type DesktopCardStatus = "connected" | "running" | "notRunning" | "unconfigured";

/** 内部服务卡片的展示态（"已连接"仅当前连接的目标是内部 DSH）。 */
export function internalCardStatus(state: ControlPanelViewState): InternalCardStatus {
  const { live, capabilities } = state;
  if (live.connection === "connected" && live.target === "internal") return "connected";
  if (live.internalRunning) return "running";
  return capabilities.internalConfigured ? "notRunning" : "unconfigured";
}

/** 桌面端服务卡片的展示态。 */
export function desktopCardStatus(state: ControlPanelViewState): DesktopCardStatus {
  const { live, capabilities } = state;
  if (capabilities.desktopConnected && live.connection === "connected") return "connected";
  if (live.desktopRunning) return "running";
  return capabilities.desktopConfigured ? "notRunning" : "unconfigured";
}

/** 外部服务卡片的展示态：配置为空或宿主报告未配置时一律是 unconfigured。 */
export function externalCardState(state: ControlPanelViewState): ControlPanelExternalState {
  const { capabilities, settings } = state;
  if (!capabilities.externalConfigured || settings.url.trim() === "") return "unconfigured";
  return capabilities.externalState;
}

/** 是否要禁用服务动作按钮（控制器正忙，或面板已发出一个动作在等回帧）。 */
export function actionsLocked(state: ControlPanelViewState, panelBusy: boolean): boolean {
  return panelBusy || state.live.busy;
}

/**
 * 待生效字段的快捷操作。
 *
 * 每个动作都只是现成动作 id 的复用；确认、切换预检、任务确认全部留给控制器。
 * 返回 null 表示当前没有安全的快捷操作（例如新地址正被内部占用，宿主不会让你
 * 把它当外部服务连接）。
 */
export function pendingShortcut(
  state: ControlPanelViewState,
  key: PendingSettingKey,
): PendingShortcut | null {
  if (!state.pending[key]) return null;
  const { live, settings, capabilities: cap } = state;
  const connectedTarget = live.connection === "connected" ? live.target : undefined;

  const externalApply = (reconnect: boolean): PendingShortcut | null => {
    switch (cap.externalState) {
      case "occupied":
      case "checking":
      case "unconfigured":
        return null;
      case "needsAuth":
        return { kind: "action", id: "setToken", action: "setToken" };
      default:
        return {
          kind: "action",
          id: reconnect ? "reconnectExternal" : "connectExternal",
          action: "connectExternal",
        };
    }
  };

  switch (key) {
    case "command": {
      if (!live.internalRunning) return null;
      if (settings.command.trim() === "") {
        return cap.internalControlled
          ? { kind: "action", id: "stopInternal", action: "stopInternal" }
          : { kind: "hint", hint: "needsControl" };
      }
      if (cap.hasControlForRestart || cap.internalControlled) {
        return { kind: "action", id: "restartInternal", action: "restartInternal" };
      }
      return cap.internalConfigured
        ? { kind: "action", id: "connectInternal", action: "connectInternal", hint: "needsControl" }
        : { kind: "hint", hint: "needsControl" };
    }
    case "url": {
      if (settings.url.trim() === "") {
        return connectedTarget === "external"
          ? { kind: "action", id: "disconnect", action: "stopReconnect" }
          : null;
      }
      return externalApply(false);
    }
    case "desktopExecutable": {
      if (settings.desktopExecutable.trim() === "") {
        return connectedTarget === "desktop"
          ? { kind: "action", id: "disconnect", action: "stopReconnect" }
          : null;
      }
      return live.desktopRunning
        ? { kind: "action", id: "reconnectDesktop", action: "connectDesktop" }
        : { kind: "action", id: "startDesktop", action: "startDesktop" };
    }
    case "internalCaFile":
      return cap.internalConfigured
        ? { kind: "action", id: "reconnectInternal", action: "connectInternal" }
        : null;
    case "externalCaFile":
      return externalApply(true);
    case "trustSystemCertificates": {
      if (connectedTarget === "internal" && cap.internalConfigured) {
        return { kind: "action", id: "reconnectInternal", action: "connectInternal" };
      }
      if (connectedTarget === "external") return externalApply(true);
      if (connectedTarget === "desktop" && cap.desktopConfigured) {
        return { kind: "action", id: "reconnectDesktop", action: "connectDesktop" };
      }
      return null;
    }
  }
}
