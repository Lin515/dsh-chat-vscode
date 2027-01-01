/**
 * 控制面板纯模型离线回归（`src/controlPanelUi/model.ts`）。
 *
 * 覆盖草稿与宿主值的比较、字段校验、卡片状态派生，以及待生效配置的快捷动作映射：
 * 特别是新命令必须交还旧连接（只影响本窗口），不能用重启旧组或停止共享服务冒充应用；
 * 证书快捷动作按实际连接目标选择，桌面端不给系统证书重连。
 */
import assert from "node:assert";
import type {
  ControlPanelCapabilities,
  ControlPanelExternalState,
  ControlPanelLiveState,
  ControlPanelPending,
  ControlPanelSettings,
  ControlPanelViewState,
} from "../src/shared/controlPanel";
import {
  actionsLocked,
  analyzeDraft,
  desktopCardStatus,
  externalCardState,
  fieldValue,
  hostDraftValue,
  internalCardStatus,
  isDraftDirty,
  pendingShortcut,
  validateDraftValue,
  withDraft,
  withoutDraft,
} from "../src/controlPanelUi/model";

const SETTINGS: ControlPanelSettings = {
  autoConnect: true,
  command: "dsh web --port 0",
  url: "http://127.0.0.1:3080",
  desktopExecutable: "/Applications/DSH.app",
  supervisorIdleSec: 30,
  internalCaFile: "",
  externalCaFile: "",
  trustSystemCertificates: true,
};

const LIVE: ControlPanelLiveState = {
  connection: "stopped",
  internalRunning: false,
  desktopRunning: false,
  externalIsInternal: false,
  externalReachable: false,
  needsToken: false,
  unresponsive: false,
  busy: false,
};

const CAPABILITIES: ControlPanelCapabilities = {
  internalConfigured: true,
  externalConfigured: true,
  desktopConfigured: true,
  internalControlled: false,
  hasControlForRestart: false,
  externalState: "unreachable",
  canOpenBrowser: false,
  canOpenDesktop: true,
  desktopConnected: false,
  remote: false,
};

function view(input: {
  live?: Partial<ControlPanelLiveState>;
  settings?: Partial<ControlPanelSettings>;
  capabilities?: Partial<ControlPanelCapabilities>;
  pending?: Partial<ControlPanelPending>;
  panelBusy?: boolean;
} = {}): ControlPanelViewState {
  return {
    live: { ...LIVE, ...input.live },
    settings: { ...SETTINGS, ...input.settings },
    capabilities: { ...CAPABILITIES, ...input.capabilities },
    pending: {
      command: false,
      url: false,
      desktopExecutable: false,
      internalCaFile: false,
      externalCaFile: false,
      trustSystemCertificates: false,
      ...input.pending,
    },
    diagnostics: {},
    language: "zh",
  };
}

// ---------- 1. 草稿读写与宿主值跟随 ----------
{
  assert.strictEqual(hostDraftValue(SETTINGS, "autoConnect"), true);
  assert.strictEqual(hostDraftValue(SETTINGS, "supervisorIdleSec"), "30");
  assert.strictEqual(hostDraftValue(SETTINGS, "url"), "http://127.0.0.1:3080");
  const draft = withDraft({}, "command", "new command");
  assert.deepStrictEqual(draft, { command: "new command" });
  assert.notStrictEqual(withDraft(draft, "command", "x"), draft, "withDraft 返回新对象");
  assert.strictEqual(fieldValue(SETTINGS, draft, "command"), "new command");
  assert.strictEqual(fieldValue(SETTINGS, draft, "url"), SETTINGS.url, "未改动字段跟随宿主值");
  assert.strictEqual(withoutDraft(draft, "command").command, undefined);
  assert.strictEqual(withoutDraft(draft, "url"), draft, "没有草稿时原样返回");
}

// ---------- 2. 字段校验 ----------
{
  assert.deepStrictEqual(validateDraftValue("autoConnect", true), { ok: true, value: true });
  assert.deepStrictEqual(validateDraftValue("autoConnect", "true"), { ok: false, reason: "type" });
  assert.deepStrictEqual(validateDraftValue("supervisorIdleSec", " 30 "), { ok: true, value: 30 });
  for (const bad of ["", "4", "601", "5.5", "1e2", "-5", "abc"]) {
    assert.deepStrictEqual(validateDraftValue("supervisorIdleSec", bad), { ok: false, reason: "idle" }, bad);
  }
  assert.deepStrictEqual(validateDraftValue("command", "  dsh web  "), { ok: true, value: "dsh web" });
  assert.deepStrictEqual(validateDraftValue("url", "a\nb"), { ok: false, reason: "line" });
  assert.deepStrictEqual(validateDraftValue("desktopExecutable", "a\u0000b"), { ok: false, reason: "line" });
  assert.deepStrictEqual(validateDraftValue("command", 42), { ok: false, reason: "type" });
}

// ---------- 3. 脏检查与已接受草稿 ----------
{
  assert.strictEqual(isDraftDirty("url", "http://127.0.0.1:3080", undefined), false);
  assert.strictEqual(isDraftDirty("url", "http://127.0.0.1:3080", " http://127.0.0.1:3080 "), false);
  assert.strictEqual(isDraftDirty("url", "http://127.0.0.1:3080", "http://127.0.0.1:3081"), true);
  assert.strictEqual(isDraftDirty("supervisorIdleSec", 30, "30"), false);
  assert.strictEqual(isDraftDirty("supervisorIdleSec", 30, "4"), true);
  const analysis = analyzeDraft(
    SETTINGS,
    { url: "http://127.0.0.1:3081", command: "changed", supervisorIdleSec: "4" },
    { command: true },
  );
  assert.deepStrictEqual(analysis.dirty.sort(), ["supervisorIdleSec", "url"].sort(), "已接受的字段不再重复提交");
  assert.deepStrictEqual(Object.keys(analysis.invalid), ["supervisorIdleSec"]);
}

// ---------- 4. 三张卡片的状态派生 ----------
{
  assert.strictEqual(internalCardStatus(view()), "notRunning");
  assert.strictEqual(internalCardStatus(view({ capabilities: { internalConfigured: false } })), "unconfigured");
  assert.strictEqual(internalCardStatus(view({ live: { internalRunning: true } })), "running");
  assert.strictEqual(
    internalCardStatus(view({ live: { connection: "connected", target: "internal", internalRunning: true } })),
    "connected",
  );
  assert.strictEqual(
    internalCardStatus(view({ live: { connection: "connected", target: "external", internalRunning: true } })),
    "running",
    "连接到别的服务时内部卡不算已连接",
  );

  assert.strictEqual(desktopCardStatus(view()), "notRunning");
  assert.strictEqual(desktopCardStatus(view({ capabilities: { desktopConfigured: false } })), "unconfigured");
  assert.strictEqual(desktopCardStatus(view({ live: { desktopRunning: true } })), "running");
  assert.strictEqual(
    desktopCardStatus(view({
      live: { connection: "connected", target: "desktop" },
      capabilities: { desktopConnected: true },
    })),
    "connected",
  );
  assert.strictEqual(
    desktopCardStatus(view({
      live: { connection: "connected", target: "internal", desktopRunning: true },
      capabilities: { desktopConnected: true },
    })),
    "running",
  );

  const allStates: ControlPanelExternalState[] = [
    "unconfigured", "checking", "occupied", "unreachable", "available", "needsAuth", "connected",
  ];
  for (const state of allStates) {
    assert.strictEqual(
      externalCardState(view({ capabilities: { externalState: state } })),
      state,
      `外部卡片沿用宿主判定的 ${state}`,
    );
  }
  assert.strictEqual(
    externalCardState(view({ capabilities: { externalState: "available", externalConfigured: false } })),
    "unconfigured",
    "宿主报告未配置时外部卡是未配置",
  );
  assert.strictEqual(
    externalCardState(view({ settings: { url: "   " }, capabilities: { externalState: "available" } })),
    "unconfigured",
    "地址为空时外部卡是未配置",
  );
}

// ---------- 5. 忙态锁 ----------
{
  assert.strictEqual(actionsLocked(view(), false), false);
  assert.strictEqual(actionsLocked(view(), true), true);
  assert.strictEqual(actionsLocked(view({ live: { busy: true } }), false), true);
}

// ---------- 6. 待生效快捷动作 ----------
{
  const connectedInternal = view({
    live: { connection: "connected", target: "internal", internalRunning: true, baseUrl: "http://127.0.0.1:51234" },
    capabilities: { internalControlled: true, hasControlForRestart: true },
  });
  assert.strictEqual(pendingShortcut(connectedInternal, "command"), null, "没有待生效标记时不提供快捷动作");

  const pendingCommand = view({
    live: { connection: "connected", target: "internal", internalRunning: true, baseUrl: "http://127.0.0.1:51234" },
    capabilities: { internalControlled: true, hasControlForRestart: true },
    pending: { command: true },
  });
  const commandShortcut = pendingShortcut(pendingCommand, "command");
  assert.deepStrictEqual(commandShortcut, { kind: "action", id: "disconnect", action: "stopReconnect" });
  assert.notStrictEqual(commandShortcut?.action, "restartInternal", "新命令不能靠重启旧组应用");
  assert.notStrictEqual(commandShortcut?.action, "stopInternal", "不能把停止共享服务当配置应用");
  assert.notStrictEqual(commandShortcut?.action, "connectInternal", "也不能在旧连接还在时直接另起新组");
  assert.strictEqual(
    pendingShortcut(
      view({
        live: { connection: "connected", target: "external", internalRunning: true },
        capabilities: { internalControlled: true, hasControlForRestart: true },
        pending: { command: true },
      }),
      "command",
    ),
    null,
    "当前不连内部时，新命令没有可交还的内部连接",
  );

  const extConnected = view({
    live: { connection: "connected", target: "external", externalReachable: true },
    capabilities: { externalState: "connected" },
  });
  assert.deepStrictEqual(pendingShortcut(view({ settings: { url: "" }, live: { connection: "connected", target: "external" }, pending: { url: true } }), "url"), {
    kind: "action",
    id: "disconnect",
    action: "stopReconnect",
  });
  assert.strictEqual(
    pendingShortcut(view({ settings: { url: "" }, pending: { url: true } }), "url"),
    null,
    "没有连接外部时清空地址不需要断连",
  );
  for (const state of ["checking", "occupied", "unconfigured"] as const) {
    assert.strictEqual(
      pendingShortcut(view({ capabilities: { externalState: state }, pending: { url: true } }), "url"),
      null,
      `外部 ${state} 时不给连接快捷动作`,
    );
  }
  assert.deepStrictEqual(
    pendingShortcut(view({ capabilities: { externalState: "needsAuth" }, pending: { url: true } }), "url"),
    { kind: "action", id: "setToken", action: "setToken" },
  );
  for (const state of ["unreachable", "available"] as const) {
    assert.deepStrictEqual(
      pendingShortcut(view({ capabilities: { externalState: state }, pending: { url: true } }), "url"),
      { kind: "action", id: "connectExternal", action: "connectExternal" },
      `外部 ${state} 时仍可尝试连接`,
    );
  }
  assert.deepStrictEqual(pendingShortcut(extConnected, "url"), null, "没有待生效标记时 url 无快捷动作");
  assert.deepStrictEqual(
    pendingShortcut(view({ capabilities: { externalState: "connected" }, pending: { url: true } }), "url"),
    { kind: "action", id: "connectExternal", action: "connectExternal" },
    "换地址时仍由控制器预检切换，不谎称只是重连当前端点",
  );

  assert.deepStrictEqual(
    pendingShortcut(view({ live: { connection: "connected", target: "desktop" }, settings: { desktopExecutable: "" }, pending: { desktopExecutable: true } }), "desktopExecutable"),
    { kind: "action", id: "disconnect", action: "stopReconnect" },
  );
  assert.strictEqual(
    pendingShortcut(view({ settings: { desktopExecutable: "" }, pending: { desktopExecutable: true } }), "desktopExecutable"),
    null,
  );
  assert.deepStrictEqual(
    pendingShortcut(view({ capabilities: { desktopConfigured: true }, pending: { desktopExecutable: true } }), "desktopExecutable"),
    { kind: "action", id: "startDesktop", action: "startDesktop" },
  );
  assert.deepStrictEqual(
    pendingShortcut(view({ live: { desktopRunning: true }, pending: { desktopExecutable: true } }), "desktopExecutable"),
    { kind: "action", id: "reconnectDesktop", action: "connectDesktop" },
  );

  assert.deepStrictEqual(
    pendingShortcut(view({ pending: { internalCaFile: true } }), "internalCaFile"),
    { kind: "action", id: "reconnectInternal", action: "connectInternal" },
  );
  assert.strictEqual(
    pendingShortcut(view({ capabilities: { internalConfigured: false }, pending: { internalCaFile: true } }), "internalCaFile"),
    null,
  );
  assert.deepStrictEqual(
    pendingShortcut(view({ capabilities: { externalState: "available" }, pending: { externalCaFile: true } }), "externalCaFile"),
    { kind: "action", id: "reconnectExternal", action: "connectExternal" },
  );
  assert.deepStrictEqual(
    pendingShortcut(view({ capabilities: { externalState: "needsAuth" }, pending: { externalCaFile: true } }), "externalCaFile"),
    { kind: "action", id: "setToken", action: "setToken" },
  );

  const trustPending = { trustSystemCertificates: true };
  assert.deepStrictEqual(
    pendingShortcut(view({ live: { connection: "connected", target: "internal" }, pending: trustPending }), "trustSystemCertificates"),
    { kind: "action", id: "reconnectInternal", action: "connectInternal" },
  );
  assert.deepStrictEqual(
    pendingShortcut(view({ live: { connection: "connected", target: "external" }, capabilities: { externalState: "connected" }, pending: trustPending }), "trustSystemCertificates"),
    { kind: "action", id: "reconnectExternal", action: "connectExternal" },
  );
  assert.strictEqual(
    pendingShortcut(view({ live: { connection: "connected", target: "desktop", desktopRunning: true }, capabilities: { desktopConnected: true }, pending: trustPending }), "trustSystemCertificates"),
    null,
    "系统证书是连接目标下次生效，不给桌面端重连快捷动作",
  );
  assert.strictEqual(
    pendingShortcut(view({ pending: trustPending }), "trustSystemCertificates"),
    null,
    "未连接时没有可重连的目标",
  );
}

console.log("controlPanelModel: 草稿比较 / 字段校验 / 卡片状态 / 待生效快捷动作（新命令交还旧连接、证书按目标、桌面端不重连系统证书）通过");
