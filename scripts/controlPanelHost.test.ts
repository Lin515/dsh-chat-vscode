/**
 * 控制面板宿主与共享设置的离线断言（不启动真实 DSH、不连网络、不弹真实窗口）。
 *
 * 覆盖：
 * 1. 原生设置读取的坏类型回落、逐字段校验、写入作用域（machine 只写 Global；
 *    autoConnect 保留已有工作区覆盖）；
 * 2. 视图派生：外部展示态、能力位、待生效、实际连接地址不拿配置冒充、诊断脱敏且不含命令原文；
 * 3. 编辑器单例面板宿主：CSP/本地资源、ready/refresh/action 必回帧、可见时才轮询且只读
 *    便宜快照不重复强制探测、隐藏停轮询、设置写回与错误码、动作映射不弹宿主提示、
 *    复制诊断（脱敏）、旧诊断命令聚焦、关闭/重新打开、恢复序列化器与释放清理。
 *
 * 运行：npm test（`esbuild.scripts.mjs` 的 entries 登记为 build/control-panel-host.test.mjs）
 */
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { SupervisorManager, groupForConfig } from "../src/dsh/supervisorManager";
import {
  CONTROL_PANEL_ACTIONS,
  CONTROL_PANEL_SETTING_KEYS,
  CONTROL_PANEL_VIEW_TYPE,
  type ControlPanelLiveState,
} from "../src/shared/controlPanel";
import {
  autoConnectWriteScope,
  isServiceSettingKey,
  readControlPanelSettings,
  readServiceSettings,
  validateControlPanelSetting,
  writeScopeFor,
} from "../src/controlPanel/settings";
import {
  buildControlPanelViewState,
  capabilitiesOf,
  diagnosticsCopyText,
  diagnosticsOf,
  externalStateOf,
  ownershipOf,
  pendingOf,
  redactPanelText,
  resolvePanelLanguage,
} from "../src/controlPanel/view";
import {
  ControlPanelHost,
  type ControlPanelController,
  type ControlPanelServer,
} from "../src/controlPanel/host";
import {
  configUpdates,
  createdWebviewPanels,
  createFakeWebviewPanel,
  env,
  executedCommands,
  informationMessages,
  nativeErrors,
  resetTestConfig,
  setTestConfigValue,
  setTestWorkspaceConfigValue,
  webviewPanelSerializers,
  type FakeWebviewPanel,
} from "./vscodeTestStub";
import type { PanelServerSnapshot } from "../src/controlPanel/view";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitFor(check: () => boolean, label: string, timeout = 1500): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`);
    await sleep(5);
  }
}
function reader(values: Record<string, unknown>) {
  return {
    get<T>(key: string): T | undefined {
      return values[key] as T | undefined;
    },
  };
}
function liveState(over: Partial<ControlPanelLiveState> = {}): ControlPanelLiveState {
  return {
    connection: "stopped",
    internalRunning: false,
    desktopRunning: false,
    externalIsInternal: false,
    externalReachable: false,
    needsToken: false,
    unresponsive: false,
    busy: false,
    ...over,
  };
}
function serverSnapshot(over: Partial<PanelServerSnapshot> = {}): PanelServerSnapshot {
  return {
    target: "internal",
    status: { state: "ready", info: { baseUrl: "http://127.0.0.1:4000", ownership: "self" } },
    ownership: "self",
    activeBaseUrl: "http://127.0.0.1:4000",
    externalUrl: "http://127.0.0.1:3080",
    hostCount: 2,
    state: { supervisorPid: 111, serverPid: 222 },
    pendingSettings: [],
    rendezvousDirectory: "/rendezvous/demo",
    logPath: "/rendezvous/demo/supervisor.log",
    ...over,
  };
}
function settingsValues(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    autoConnect: true,
    command: "dsh web --port 0 --no-open",
    url: "http://127.0.0.1:3080",
    desktopExecutable: "",
    supervisorIdleSec: 10,
    internalCaFile: "",
    externalCaFile: "",
    trustSystemCertificates: true,
    language: "zh-cn",
    ...over,
  };
}
function frames(panel: FakeWebviewPanel): Array<Record<string, unknown>> {
  return panel.webview.postedMessages as Array<Record<string, unknown>>;
}
function stateFrames(panel: FakeWebviewPanel): Array<Record<string, unknown>> {
  return frames(panel).filter((message) => message?.type === "state");
}
function results(panel: FakeWebviewPanel, type: string): Array<Record<string, unknown>> {
  return frames(panel).filter((message) => message?.type === type);
}

// ---------- 1. 设置读取：原生 JSON 的错类型不能打断面板 ----------
{
  const read = readControlPanelSettings(
    reader({
      autoConnect: "yes",
      command: 42,
      url: null,
      desktopExecutable: ["x"],
      supervisorIdleSec: "10",
      internalCaFile: true,
      externalCaFile: {},
      trustSystemCertificates: "false",
      language: 7,
    }),
  );
  assert.strictEqual(read.autoConnect, true, "错类型的 autoConnect 回落到默认 true");
  assert.strictEqual(read.command, "", "错类型的 command 回落到空串（不回落清单默认命令）");
  assert.strictEqual(read.url, "", "错类型的 url 回落到空串");
  assert.strictEqual(read.desktopExecutable, "", "错类型的 desktopExecutable 回落到空串");
  assert.strictEqual(read.supervisorIdleSec, 10, "错类型的 supervisorIdleSec 回落到默认 10");
  assert.strictEqual(read.internalCaFile, "", "错类型的 CA 路径回落到空串");
  assert.strictEqual(read.externalCaFile, "", "错类型的 CA 路径回落到空串");
  assert.strictEqual(read.trustSystemCertificates, true, "错类型的 trustSystemCertificates 回落到 true");
  const valid = readControlPanelSettings(reader(settingsValues({ autoConnect: false, command: "x y", url: "https://example.test" })));
  assert.deepStrictEqual(valid, {
    autoConnect: false,
    command: "x y",
    url: "https://example.test",
    desktopExecutable: "",
    supervisorIdleSec: 10,
    internalCaFile: "",
    externalCaFile: "",
    trustSystemCertificates: true,
  });
  const service = readServiceSettings(reader(settingsValues({ supervisorIdleSec: 42, internalCaFile: "/ca.pem" })), "group-1");
  assert.deepStrictEqual(service, {
    command: "dsh web --port 0 --no-open",
    url: "http://127.0.0.1:3080",
    desktopExecutable: "",
    internalCaFile: "/ca.pem",
    externalCaFile: "",
    trustSystemCertificates: true,
    idleSec: 42,
    group: "group-1",
  });
  console.log("controlPanel: 原生设置读取逐项拒绝错类型并回落默认值 ✓");
}

// ---------- 2. 逐字段校验 ----------
{
  const ok = (key: unknown, value: unknown, expected: unknown, label: string) => {
    const result = validateControlPanelSetting(key, value);
    assert.ok(result.ok, `${label} 应通过校验`);
    assert.deepStrictEqual(result.value, expected, `${label} 的写回值`);
  };
  const bad = (key: unknown, value: unknown, code: string, label: string) => {
    const result = validateControlPanelSetting(key, value);
    assert.ok(!result.ok, `${label} 应被拒绝`);
    assert.strictEqual(result.code, code, `${label} 的拒绝原因`);
  };

  ok("autoConnect", false, false, "autoConnect 布尔");
  ok("trustSystemCertificates", true, true, "trustSystemCertificates 布尔");
  bad("autoConnect", "true", "invalidType", "autoConnect 字符串");
  bad("trustSystemCertificates", 1, "invalidType", "trustSystemCertificates 数字");

  ok("supervisorIdleSec", 5, 5, "空闲阈值下限");
  ok("supervisorIdleSec", 600, 600, "空闲阈值上限");
  bad("supervisorIdleSec", 4, "outOfRange", "空闲阈值下限外");
  bad("supervisorIdleSec", 601, "outOfRange", "空闲阈值上限外");
  bad("supervisorIdleSec", 5.5, "outOfRange", "空闲阈值小数");
  bad("supervisorIdleSec", "10", "invalidType", "空闲阈值字符串");
  bad("supervisorIdleSec", Number.NaN, "invalidType", "空闲阈值 NaN");

  ok("command", "", "", "空命令");
  ok("command", "  dsh web --port 0  ", "dsh web --port 0", "面板命令去首尾空白");
  bad("command", "a\nb", "controlCharacter", "命令换行");
  bad("command", "a\rb", "controlCharacter", "命令回车");
  bad("command", 5, "invalidType", "命令数字");
  bad("command", "x\u0000y", "controlCharacter", "命令 NUL");
  bad("command", "x".repeat(8193), "tooLong", "命令过长");

  ok("url", "", "", "空外部地址");
  ok("url", "http://127.0.0.1:3080", "http://127.0.0.1:3080", "HTTP 根地址");
  ok("url", "  https://example.test/prefix/  ", "https://example.test/prefix/", "地址去首尾空白");
  bad("url", "ftp://example.test", "invalidUrl", "非 HTTP(S)");
  bad("url", "http://user:pass@example.test", "invalidUrl", "带用户信息");
  bad("url", "http://example.test/?token=abc", "invalidUrl", "带查询串/令牌");
  bad("url", "http://example.test/#frag", "invalidUrl", "带片段");
  bad("url", "not a url", "invalidUrl", "无法解析");
  bad("url", 3, "invalidType", "地址数字");
  bad("url", "http://example.test/\u0007", "controlCharacter", "地址控制字符");

  ok("desktopExecutable", "  /Applications/DSH.app  ", "/Applications/DSH.app", "桌面端路径去空白");
  ok("desktopExecutable", "", "", "空桌面端路径");
  bad("desktopExecutable", "C:\\x\u0000y", "controlCharacter", "桌面端路径控制字符");
  bad("desktopExecutable", 1, "invalidType", "桌面端路径数字");

  const absolute = join(tmpdir(), "ca-demo.pem");
  ok("internalCaFile", `  ${absolute}  `, absolute, "内部 CA 绝对路径");
  ok("externalCaFile", "", "", "空外部 CA");
  bad("internalCaFile", "relative/ca.pem", "invalidPath", "相对 CA 路径");
  bad("externalCaFile", 12, "invalidType", "外部 CA 数字");
  bad("externalCaFile", `${absolute}\nX`, "controlCharacter", "CA 路径内部换行");
  bad("unknown", "x", "unknownSetting", "未知设置键");
  bad("__proto__", "x", "unknownSetting", "原型键");

  for (const key of CONTROL_PANEL_SETTING_KEYS) {
    assert.strictEqual(typeof key, "string");
  }
  assert.strictEqual(isServiceSettingKey("autoConnect"), false, "autoConnect 不走服务设置热更新");
  assert.strictEqual(isServiceSettingKey("command"), true);
  console.log("controlPanel: 设置键逐字段校验（类型/范围/URL/CA 绝对路径/控制字符）✓");
}

// ---------- 3. 写入作用域：machine 只写 Global，autoConnect 保留工作区覆盖 ----------
{
  assert.strictEqual(autoConnectWriteScope({ workspaceValue: false }), "workspace", "已有工作区覆盖继续写工作区");
  assert.strictEqual(autoConnectWriteScope({ globalValue: true }), "global", "只有用户级值写用户级");
  assert.strictEqual(autoConnectWriteScope(undefined), "global", "没写过时写用户级");
  assert.strictEqual(
    autoConnectWriteScope({ globalValue: true, workspaceValue: false }),
    "workspace",
    "两层都有值时工作区覆盖生效，继续写工作区",
  );
  for (const key of CONTROL_PANEL_SETTING_KEYS) {
    if (key === "autoConnect") continue;
    assert.strictEqual(writeScopeFor(key, { workspaceValue: "evil" }), "global", `${key} 是 machine，忽略工作区覆盖`);
  }
  assert.strictEqual(writeScopeFor("autoConnect", { workspaceValue: true }), "workspace");
  console.log("controlPanel: machine 设置只写 Global，autoConnect 保留既有工作区覆盖 ✓");
}

// ---------- 4. 视图派生（纯函数） ----------
{
  const configured = settingsValues({ command: "dsh web --api-key TOP_SECRET_COMMAND", url: "http://127.0.0.1:3080" });

  // 外部展示态：内部占用优先于可达；需要令牌；检测中；已配置/未配置。
  assert.strictEqual(externalStateOf(liveState({ target: "external", connection: "connected" }), true), "connected");
  assert.strictEqual(externalStateOf(liveState({ externalReachable: true }), false), "unconfigured");
  assert.strictEqual(
    externalStateOf(liveState({ externalIsInternal: true, externalReachable: true }), true),
    "occupied",
    "内部曾占外部地址：即使探测可达也不能显示成可用外部服务",
  );
  assert.strictEqual(externalStateOf(liveState({ needsToken: true, externalReachable: true }), true), "needsAuth");
  assert.strictEqual(externalStateOf(liveState({ target: "external", connection: "connecting" }), true), "checking");
  assert.strictEqual(externalStateOf(liveState({ externalReachable: true }), true), "available");
  assert.strictEqual(externalStateOf(liveState({ externalReachable: false }), true), "unreachable");

  // 配置与实际分开：实际连着外部 A、地址已改为 B（url 待生效）时按 B 的真实状态展示。
  const connectedExternal = liveState({
    connection: "connected",
    target: "external",
    baseUrl: "http://127.0.0.1:3080",
    externalReachable: true,
  });
  assert.strictEqual(
    externalStateOf(connectedExternal, true, { differentEndpoint: true }),
    "available",
    "URL 待生效时不把旧外部连接当作新配置已连接",
  );
  assert.strictEqual(
    externalStateOf(connectedExternal, false, { differentEndpoint: true }),
    "unconfigured",
    "URL 留空优先于旧外部连接",
  );
  assert.strictEqual(
    externalStateOf({ ...connectedExternal, externalIsInternal: true }, true, { differentEndpoint: true }),
    "occupied",
    "新地址被内部占用优先于旧连接",
  );
  assert.strictEqual(
    externalStateOf({ ...connectedExternal, needsToken: true }, true, { differentEndpoint: true }),
    "needsAuth",
    "新地址需要认证优先于旧连接",
  );
  assert.strictEqual(
    externalStateOf({ ...connectedExternal, externalReachable: false }, true, { differentEndpoint: true }),
    "unreachable",
    "新地址不可达时不沿用旧连接的已连接",
  );
  assert.strictEqual(
    externalStateOf(connectedExternal, true),
    "connected",
    "配置与实际相同时保持已连接",
  );
  assert.strictEqual(
    externalStateOf({ ...connectedExternal, externalIsInternal: true }, true),
    "occupied",
    "同一配置下内部占用也优先于旧连接",
  );
  assert.strictEqual(
    externalStateOf({ ...connectedExternal, needsToken: true }, true),
    "needsAuth",
    "同一配置下需要认证也优先于旧连接",
  );
  assert.strictEqual(
    externalStateOf(connectedExternal, true, { checking: true }),
    "connected",
    "复核期间同址仍显示已连接，保留断开操作",
  );
  assert.strictEqual(
    externalStateOf(connectedExternal, true, { differentEndpoint: true, checking: true }),
    "checking",
    "复核新配置的外部地址时不能沿用旧连接",
  );
  assert.strictEqual(
    externalStateOf(liveState({ externalReachable: true, busy: true }), true, { checking: false }),
    "available",
    "普通动作忙不当作检测中",
  );

  // 能力位：只有 internalAction=stop 才许可停止/重启内部。
  const settings = readControlPanelSettings(reader(configured));
  const stopped = capabilitiesOf(
    liveState({ connection: "connected", target: "internal", baseUrl: "http://127.0.0.1:4000", internalRunning: true }),
    settings,
    "stop",
    true,
  );
  assert.strictEqual(stopped.internalControlled, true, "持有内部控制连接才置 internalControlled");
  assert.strictEqual(stopped.hasControlForRestart, true);
  assert.strictEqual(stopped.canOpenBrowser, true, "已连接内部可以在浏览器打开");
  assert.strictEqual(stopped.internalConfigured, true);
  assert.strictEqual(stopped.externalConfigured, true);
  assert.strictEqual(stopped.desktopConfigured, false);
  assert.strictEqual(stopped.canOpenDesktop, false, "未配置桌面端不可打开");
  assert.strictEqual(stopped.remote, true, "Remote 标志原样传递");
  const notControlled = capabilitiesOf(
    liveState({ connection: "stopped", internalRunning: true }),
    settings,
    "connect",
    false,
  );
  assert.strictEqual(notControlled.internalControlled, false, "没有活控制连接时不许可停止");
  assert.strictEqual(notControlled.hasControlForRestart, false, "不能重启");
  assert.strictEqual(notControlled.canOpenBrowser, false, "未连接不可在浏览器打开发起");
  assert.strictEqual(notControlled.externalState, "unreachable");
  const desktop = capabilitiesOf(
    liveState({ connection: "connected", target: "desktop", baseUrl: "http://127.0.0.1:5000", desktopRunning: true }),
    readControlPanelSettings(reader(settingsValues({ desktopExecutable: "C:/Apps/DSH.exe" }))),
    "disabled",
    false,
  );
  assert.strictEqual(desktop.desktopConfigured, true);
  assert.strictEqual(desktop.canOpenDesktop, true);
  assert.strictEqual(desktop.canOpenBrowser, false, "桌面端目标不用浏览器打开");
  assert.strictEqual(desktop.desktopConnected, true);

  assert.deepStrictEqual(pendingOf(["command", "url", "trustSystemCertificates", "idleSec"]), {
    command: true,
    url: true,
    desktopExecutable: false,
    internalCaFile: false,
    externalCaFile: false,
    trustSystemCertificates: true,
  });
  assert.strictEqual(ownershipOf({ target: "external" }, { ownership: "self", status: { state: "ready" } }), "external");
  assert.strictEqual(ownershipOf({ target: "internal" }, { ownership: "peer", status: { state: "ready" } }), "peer");
  assert.strictEqual(ownershipOf({}, { status: { state: "stopped" } }), undefined);

  assert.strictEqual(resolvePanelLanguage("zh-cn", "en-US"), "zh");
  assert.strictEqual(resolvePanelLanguage("en", "zh-cn"), "en");
  assert.strictEqual(resolvePanelLanguage("auto", "zh-cn"), "zh");
  assert.strictEqual(resolvePanelLanguage("auto", "en-US"), "en");
  assert.strictEqual(resolvePanelLanguage(42, "fr-FR"), "en");
  console.log("controlPanel: 外部展示态/能力位/待生效/语言派生 ✓");
}

// ---------- 5. 视图状态：实际连接不拿配置冒充，诊断已脱敏且不含命令原文 ----------
{
  const snapshot = serverSnapshot({
    pendingSettings: ["command", "internalCaFile"],
    state: { supervisorPid: 111, serverPid: 222 },
  });
  const live = liveState({
    connection: "connected",
    target: "internal",
    baseUrl: "http://127.0.0.1:4100",
    detail: "日志尾部\ndsh web: http://127.0.0.1:4100/?token=DETAIL_SECRET",
    internalRunning: true,
  });
  const state = buildControlPanelViewState({
    live,
    reader: reader(settingsValues({ command: "dsh web --api-key TOP_SECRET_COMMAND" })),
    server: snapshot,
    internalAction: "stop",
    remote: false,
    language: "en",
    logTail: "dsh web: http://127.0.0.1:4100/?token=TAIL_SECRET\nready",
  });
  assert.strictEqual(state.live.baseUrl, "http://127.0.0.1:4100", "live 取实际连接地址");
  assert.strictEqual(state.settings.url, "http://127.0.0.1:3080", "settings 才是配置地址");
  assert.notStrictEqual(state.live.baseUrl, state.settings.url);
  assert.strictEqual(state.pending.command, true);
  assert.strictEqual(state.pending.internalCaFile, true);
  assert.strictEqual(state.pending.url, false);
  assert.strictEqual(state.diagnostics.serverState, "ready");
  assert.strictEqual(state.diagnostics.target, "internal");
  assert.strictEqual(state.diagnostics.ownership, "self");
  assert.strictEqual(state.diagnostics.hostCount, 2);
  assert.deepStrictEqual(state.diagnostics.processes, { supervisorPid: 111, serverPid: 222 });
  assert.ok(state.diagnostics.detail?.includes("DETAIL_SECRET") === false, "detail 里的启动令牌被隐去");
  assert.ok(state.diagnostics.detail?.includes("<***>") === true);
  assert.ok(state.diagnostics.logTail?.includes("TAIL_SECRET") === false, "日志尾部里的启动令牌被隐去");
  assert.ok(state.diagnostics.logTail?.includes("<***>") === true);
  assert.ok(state.live.detail?.includes("DETAIL_SECRET") === false, "live.detail 下发前同样脱敏");
  assert.ok(state.live.detail?.includes("<***>") === true);
  assert.ok(state.settings.command.includes("TOP_SECRET_COMMAND") === false, "配置预览不泄露命令里的令牌");
  assert.ok(state.settings.command.includes("<***>") === true);
  assert.ok(
    !JSON.stringify(state).includes("DETAIL_SECRET") && !JSON.stringify(state).includes("TOP_SECRET_COMMAND"),
    "整份下发状态不在任何字段泄露令牌",
  );
  const diagnosticJson = JSON.stringify(state.diagnostics);
  assert.ok(!diagnosticJson.includes("TOP_SECRET_COMMAND"), "结构化诊断不含启动命令原文");
  assert.ok(!("command" in state.diagnostics), "诊断没有 command 字段");

  const text = diagnosticsCopyText(state.diagnostics, (message, ...args) =>
    args.reduce<string>((line, value, index) => line.replaceAll(`{${index}}`, String(value)), message),
  );
  assert.ok(text.includes("Server state: ready"), "复制文本含服务状态");
  assert.ok(text.includes("internal DSH (supervisor)"), "复制文本含目标");
  assert.ok(text.includes("http://127.0.0.1:4100"), "复制文本含实际地址");
  assert.ok(text.includes("DETAIL_SECRET") === false && text.includes("TAIL_SECRET") === false, "复制文本不含令牌");
  assert.ok(text.includes("<***>"), "复制文本保留隐去标记");
  assert.ok(!text.includes("TOP_SECRET_COMMAND"), "复制文本不含命令");
  assert.ok(text.includes("Supervisor directory: /rendezvous/demo"));

  const external = buildControlPanelViewState({
    live: liveState({ connection: "connected", target: "external", baseUrl: "http://127.0.0.1:3080" }),
    reader: reader(settingsValues()),
    server: serverSnapshot({ target: "external", ownership: undefined, hostCount: undefined, status: { state: "ready", info: { baseUrl: "http://127.0.0.1:3080", ownership: "external" } } }),
    internalAction: "disabled",
    remote: false,
    language: "zh",
  });
  assert.strictEqual(external.diagnostics.ownership, "external");
  assert.strictEqual(external.capabilities.externalState, "connected");
  assert.strictEqual(external.capabilities.internalControlled, false);

  for (const target of ["external", "desktop"] as const) {
    const disconnected = diagnosticsOf({
      live: liveState({ target, connection: "stopped" }),
      server: serverSnapshot({ target, status: { state: "ready" } }),
      logTail: "cached supervisor output",
    });
    assert.strictEqual(disconnected.baseUrl, undefined, "断开后不回填管理器记住的端点");
    assert.strictEqual(disconnected.serverState, undefined, "不把上一次 ready 当作当前状态");
    assert.strictEqual(disconnected.logTail, undefined, "切走后不下发缓存的内部日志");
  }

  // 实际连接 A、配置改为 B（url 待生效）：顶部实际连接仍是 A，卡片展示 B 的真实状态。
  const pendingUrl = buildControlPanelViewState({
    live: liveState({
      connection: "connected",
      target: "external",
      baseUrl: "http://127.0.0.1:3080",
      externalReachable: false,
    }),
    reader: reader(settingsValues({ url: "http://127.0.0.1:4081" })),
    server: serverSnapshot({
      target: "external",
      externalUrl: "http://127.0.0.1:4081",
      ownership: undefined,
      hostCount: undefined,
      status: { state: "ready", info: { baseUrl: "http://127.0.0.1:3080", ownership: "external" } },
      pendingSettings: ["url"],
    }),
    internalAction: "disabled",
    remote: false,
    language: "en",
  });
  assert.strictEqual(pendingUrl.live.connection, "connected", "顶部实际连接摘要保持已连接");
  assert.strictEqual(pendingUrl.live.baseUrl, "http://127.0.0.1:3080", "实际连接地址仍是旧端点");
  assert.strictEqual(pendingUrl.pending.url, true, "配置地址待生效");
  assert.strictEqual(pendingUrl.settings.url, "http://127.0.0.1:4081", "卡片配置地址来自 settings");
  assert.strictEqual(pendingUrl.capabilities.externalState, "unreachable", "卡片展示新配置地址的真实状态");

  // 复核同一地址仍可断开，不能借待生效标志推断当前端点。
  const sameUrlInput = {
    live: liveState({
      connection: "connected",
      target: "external",
      baseUrl: "http://127.0.0.1:3080",
      externalReachable: true,
    }),
    reader: reader(settingsValues({ url: "http://127.0.0.1:3080" })),
    server: serverSnapshot({ target: "external", pendingSettings: [] }),
    internalAction: "disabled" as const,
    remote: false,
    language: "en" as const,
  };
  assert.strictEqual(
    buildControlPanelViewState(sameUrlInput).capabilities.externalState,
    "connected",
    "配置与实际相同保持已连接",
  );
  const rechecking = buildControlPanelViewState({ ...sameUrlInput, checking: true });
  assert.strictEqual(rechecking.capabilities.externalState, "connected", "同址复核仍可断开");
  assert.strictEqual(rechecking.capabilities.externalChecking, true, "复核期间禁用依赖归属的动作");
  const changedAddress = buildControlPanelViewState({
    ...sameUrlInput,
    reader: reader(settingsValues({ url: "http://127.0.0.1:4081" })),
    server: serverSnapshot({ externalUrl: "http://127.0.0.1:3080", pendingSettings: [] }),
    checking: true,
  });
  assert.strictEqual(changedAddress.capabilities.externalState, "checking", "没有待生效标记也不能把 A 当 B");
  const equivalentAddress = buildControlPanelViewState({
    ...sameUrlInput,
    reader: reader(settingsValues({ url: "http://127.0.0.1:3080/?token=EXAMPLE" })),
    checking: true,
  });
  assert.strictEqual(equivalentAddress.capabilities.externalState, "connected", "同址比较复用管理器的去凭据与尾斜杠规则");

  // 用户把登录链接/凭据误填进配置：设置预览、live、诊断与整份下发都不得带原文。
  const leakState = buildControlPanelViewState({
    live: liveState({
      connection: "error",
      baseUrl: "http://alice:USERINFO_SECRET@127.0.0.1:4100/?token=LIVE_SECRET",
      detail: "login https://host/login?access_token=DETAIL_ACCESS_SECRET and https://host/?token=DETAIL_SECRET",
    }),
    reader: reader(
      settingsValues({
        command: "API_KEY=ENV_SECRET dsh web --token CLI_SECRET --port 4100",
        url: "http://bob:PASSWORD_SECRET@127.0.0.1:3080/?token=URL_SECRET&mode=x",
      }),
    ),
    server: serverSnapshot(),
    internalAction: "disabled",
    remote: false,
    language: "en",
  });
  const leakJson = JSON.stringify(leakState);
  for (const secret of [
    "USERINFO_SECRET",
    "LIVE_SECRET",
    "DETAIL_ACCESS_SECRET",
    "DETAIL_SECRET",
    "ENV_SECRET",
    "CLI_SECRET",
    "PASSWORD_SECRET",
    "URL_SECRET",
  ]) {
    assert.ok(!leakJson.includes(secret), `下发状态不含凭据 ${secret}`);
  }
  assert.ok(leakJson.includes("<***>"), "脱敏保留隐去标记");
  assert.ok(leakState.settings.command.includes("--port 4100"), "普通命令参数不被脱敏");
  assert.ok(leakState.settings.url.includes("mode=x"), "不含凭据的查询参数保留");
  assert.ok(leakState.settings.url.includes("http://<***>@"), "URL userinfo（含用户名与密码）整体隐去");
  assert.strictEqual(leakState.capabilities.externalConfigured, true, "脱敏后的预览仍正确派生能力位");

  // 已知凭据形式（合成输入）：带空格引号参数、带引号环境变量、请求头与仅 userinfo 的 URL。
  const credentialInputs: Array<[string, string[]]> = [
    ['dsh web --token "TWO WORD SECRET"', ["TWO WORD SECRET"]],
    ["dsh web --api-key='QUOTED SECRET'", ["QUOTED SECRET"]],
    ['TOKEN="ENV QUOTED SECRET" dsh web', ["ENV QUOTED SECRET"]],
    ["TOKEN='ENV SINGLE SECRET'", ["ENV SINGLE SECRET"]],
    ["Authorization: Bearer HEADER_SECRET", ["HEADER_SECRET"]],
    ["Authorization: Basic dXNlcjpwYXNz", ["dXNlcjpwYXNz"]],
    ["Authorization: ApiKey CUSTOM_SECRET", ["CUSTOM_SECRET"]],
    ['Proxy-Authorization: Digest username="demo", response="DIGEST_SECRET"', ["demo", "DIGEST_SECRET"]],
    ["env api_key=LOWER_SECRET dsh web", ["LOWER_SECRET"]],
    ['set "Dsh_Token=FIRST SECOND" && dsh web', ["FIRST", "SECOND"]],
    ["Cookie: session=COOKIE_SECRET; theme=dark", ["COOKIE_SECRET"]],
    ["Set-Cookie: sid=SET_COOKIE_SECRET; HttpOnly", ["SET_COOKIE_SECRET"]],
    ["https://ONLY_USERINFO_SECRET@example.test/", ["ONLY_USERINFO_SECRET"]],
    ["https://user:PASSWORD_SECRET@example.test/path", ["user:PASSWORD_SECRET", "PASSWORD_SECRET"]],
    ["https://example.test/?token=QUERY_SECRET&mode=x", ["QUERY_SECRET"]],
    ["https://example.test/?CUSTOM_TOKEN=MIXED_SECRET&mode=x", ["MIXED_SECRET"]],
  ];
  for (const [input, secrets] of credentialInputs) {
    const output = redactPanelText(input);
    for (const secret of secrets) {
      assert.ok(!output.includes(secret), `脱敏输出不含 ${secret}：${input}`);
    }
    assert.ok(output.includes("<***>"), `脱敏输出保留隐去标记：${input}`);
  }
  assert.ok(redactPanelText('dsh web --token "TWO WORD SECRET"').includes("dsh web --token <***>"), "带空格引号参数保留参数名");
  assert.strictEqual(redactPanelText("Authorization: Custom data\nready"), "Authorization: <***>\nready");
  assert.ok(redactPanelText("https://example.test/?token=QUERY_SECRET&mode=x").includes("mode=x"), "无凭据查询参数保留");
  const mailUrl = "https://example.com/?email=user@example.com&mode=x";
  assert.strictEqual(redactPanelText(mailUrl), mailUrl, "无 userinfo 的邮箱查询参数不误判为 URL 凭据");
  console.log("controlPanel: 视图合并/诊断脱敏（不含命令与令牌）/复制文本 ✓");
}

// 管理器与面板联合验证：在外部连接等待期间继续改设置，迟到的成功只采用这一轮的值。
{
  const manager = new SupervisorManager({
    command: "", group: groupForConfig(""), url: "https://a.example", autoConnect: false, log: () => {},
  });
  try {
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    manager.probeUrl = async () => { await gate; return true; };
    const command = "dsh web";
    const requested = { ...manager.serviceSettings, url: "https://b.example/", externalCaFile: "before.pem" };
    manager.updateServiceSettings(requested);
    const waiting = manager.ensure({ target: "external", start: false });
    manager.updateServiceSettings({
      ...requested, url: "https://c.example", externalCaFile: "after.pem", command, group: groupForConfig(command),
    });
    resume();
    const { baseUrl } = await waiting;
    assert.strictEqual(baseUrl, "https://b.example");
    assert.ok(manager.applyClientSecurity("external", baseUrl, { externalCaFile: "before.pem", trustSystemCertificates: true }));
    const panelState = () => buildControlPanelViewState({
      live: liveState({ connection: "connected", target: "external", baseUrl }),
      reader: reader({ ...manager.serviceSettings }),
      server: manager.snapshot(),
      internalAction: "start", remote: false, language: "zh", checking: true,
    });
    const changed = panelState();
    assert.ok(changed.pending.url && changed.pending.externalCaFile && changed.pending.command);
    assert.strictEqual(changed.capabilities.externalState, "checking");
    manager.updateServiceSettings({ ...requested, command, group: groupForConfig(command) });
    const reverted = panelState();
    assert.strictEqual(reverted.capabilities.externalState, "connected");
    assert.ok(!reverted.pending.url && !reverted.pending.externalCaFile && reverted.pending.command);
    await manager.stop({ release: true });
    assert.deepStrictEqual(manager.pendingServiceSettings, ["command"], "断开外部不清除尚未采用的内部命令");
    manager.updateServiceSettings(requested);
    assert.deepStrictEqual(manager.pendingServiceSettings, [], "恢复已采用值就撤销待生效");
  } finally {
    manager.dispose();
  }
}

// ---------- 6. 面板宿主（编辑器单例、消息、设置、复制、清理） ----------
class FakeController implements ControlPanelController {
  live: ControlPanelLiveState = liveState({ connection: "stopped", internalRunning: true, desktopRunning: false, externalReachable: true });
  action: "disabled" | "start" | "connect" | "stop" = "connect";
  calls: string[] = [];
  refreshes = 0;
  get controlPanelState(): ControlPanelLiveState {
    return this.live;
  }
  get internalAction(): "disabled" | "start" | "connect" | "stop" {
    return this.action;
  }
  async refreshControlPanel(): Promise<void> {
    this.calls.push("refreshControlPanel");
    this.refreshes += 1;
  }
  async startInternal(): Promise<void> {
    this.calls.push("startInternal");
  }
  async connectInternal(): Promise<void> {
    this.calls.push("connectInternal");
  }
  async connectExternal(): Promise<void> {
    this.calls.push("connectExternal");
  }
  async startDesktop(): Promise<void> {
    this.calls.push("startDesktop");
  }
  async connectDesktop(): Promise<void> {
    this.calls.push("connectDesktop");
  }
  async restart(): Promise<void> {
    this.calls.push("restart");
  }
  async stopServer(): Promise<boolean> {
    this.calls.push("stopServer");
    return true;
  }
  stopReconnect(): void {
    this.calls.push("stopReconnect");
  }
  async setToken(): Promise<void> {
    this.calls.push("setToken");
  }
  async openInBrowser(): Promise<void> {
    this.calls.push("openInBrowser");
  }
  async openDesktop(): Promise<void> {
    this.calls.push("openDesktop");
  }
}
class FakeServer implements ControlPanelServer {
  value: PanelServerSnapshot = serverSnapshot({ ownership: undefined, target: undefined, activeBaseUrl: undefined, state: undefined, status: { state: "stopped" }, hostCount: undefined });
  logTailCalls = 0;
  logTailText = [
    "dsh web: http://127.0.0.1:4100/?token=COPY_SECRET",
    "Authorization: Bearer HEADER_SECRET",
    "Cookie: session=COOKIE_SECRET; theme=dark",
    'dsh web --token "TWO WORD SECRET" --api-key=\'QUOTED_SECRET\'',
    'TOKEN="ENV QUOTED SECRET"',
    "https://ONLY_USERINFO_SECRET@example.test/",
    "ready",
  ].join("\n");
  snapshot(): PanelServerSnapshot {
    return this.value;
  }
  logTail(): string {
    this.logTailCalls += 1;
    return this.logTailText;
  }
}
function createHarness(pollIntervalMs = 10) {
  const controller = new FakeController();
  const server = new FakeServer();
  const logs: string[] = [];
  let applied = 0;
  const host = new ControlPanelHost({
    controller,
    server,
    config: () => vscode.workspace.getConfiguration("dshChat") as unknown as vscode.WorkspaceConfiguration,
    extensionUri: vscode.Uri.file(join(tmpdir(), "dsh-chat-ext")),
    log: (line) => logs.push(line),
    pollIntervalMs,
    applySettings: () => {
      applied += 1;
    },
  });
  return { host, controller, server, logs, appliedCount: () => applied };
}

{
  resetTestConfig();
  for (const [key, value] of Object.entries(settingsValues())) setTestConfigValue(key, value);
  setTestConfigValue("language", "zh-cn");
  createdWebviewPanels.length = 0;
  executedCommands.length = 0;
  informationMessages.length = 0;
  nativeErrors.length = 0;
  env.remoteName = undefined;
  env.language = "zh-cn";
  const harness = createHarness(10);
  const { host, controller, server } = harness;

  const registration = host.registerSerializer();
  assert.ok(webviewPanelSerializers.has(CONTROL_PANEL_VIEW_TYPE), "激活期同步登记控制面板恢复序列化器");

  const panel = host.open() as unknown as FakeWebviewPanel;
  assert.strictEqual(createdWebviewPanels.length, 1, "第一次打开创建控制面板标签页");
  assert.strictEqual(createdWebviewPanels[0].viewType, CONTROL_PANEL_VIEW_TYPE);
  assert.strictEqual(createdWebviewPanels[0].title, "DSH Control Panel");
  assert.strictEqual(createdWebviewPanels[0].panel, panel);
  assert.deepStrictEqual(createdWebviewPanels[0].viewColumn, vscode.ViewColumn.Active);
  assert.strictEqual(createdWebviewPanels[0].preserveFocus, false, "打开命令要聚焦面板");
  const options = panel.webview.options as { enableScripts?: boolean; retainContextWhenHidden?: boolean; localResourceRoots?: unknown[] };
  assert.strictEqual(options.enableScripts, true, "面板需要脚本");
  assert.strictEqual(options.retainContextWhenHidden, true, "切换标签时保持面板页面");
  assert.strictEqual(options.localResourceRoots?.length, 1, "只放行 dist 本地资源根");
  const html = panel.webview.html;
  assert.ok(html.includes("default-src 'none'"), "CSP 默认拒绝");
  assert.ok(/script-src 'nonce-[A-Za-z0-9+/=]+'/.test(html), "脚本只允许随机 nonce");
  assert.ok(!html.includes("'unsafe-eval'") && !html.includes("unsafe-eval"), "不是 unsafe-eval");
  assert.ok(/style-src vscode-webview:\/\/test 'unsafe-inline'/.test(html), "样式只允许 webview 源与内联");
  assert.ok(/<script nonce="[^"]+" src="[^"]+"><\/script>/.test(html), "加载带 nonce 的独立面板脚本");
  assert.ok(/<link rel="stylesheet" href="[^"]+" \/>/.test(html), "加载独立面板样式");
  assert.ok(html.includes('id="root"'), "面板挂载点 root");

  // 未 ready 前不推帧；ready 触发一次只读强复核，并回两帧（先便宜快照，再结算帧）。
  await sleep(30);
  assert.strictEqual(stateFrames(panel).length, 0, "ready 之前不向面板推状态");
  panel.fireMessage({ type: "ready" });
  await waitFor(() => controller.refreshes === 1 && stateFrames(panel).length >= 2, "ready 回帧与只读复核");
  assert.strictEqual(controller.refreshes, 1, "打开只复核一次（dedupe）");
  const first = stateFrames(panel)[0].state as Record<string, any>;
  assert.strictEqual(first.live.connection, "stopped");
  assert.strictEqual(first.language, "zh");
  assert.strictEqual(first.settings.command, "dsh web --port 0 --no-open");
  assert.strictEqual(first.capabilities.internalConfigured, true);
  assert.strictEqual(first.capabilities.internalControlled, false);
  assert.strictEqual(first.capabilities.externalState, "available");
  assert.strictEqual(first.pending.command, false);
  assert.strictEqual(first.diagnostics.serverState, "stopped");
  assert.ok(!JSON.stringify(first.diagnostics).includes("dsh web --port 0 --no-open"), "诊断不含命令");

  // 可见时的短定时只读便宜快照：状态变化按变化推送，不再强制探测。
  const refreshesBeforePoll = controller.refreshes;
  const logTailCallsBeforePoll = server.logTailCalls;
  const beforePoll = stateFrames(panel).length;
  controller.live = liveState({ connection: "connecting", target: "internal", internalRunning: true });
  await waitFor(() => stateFrames(panel).length > beforePoll, "定时按变化推送");
  assert.strictEqual(controller.refreshes, refreshesBeforePoll, "定时轮询不调用 refreshControlPanel（不反复强制检测）");
  assert.strictEqual(server.logTailCalls, logTailCallsBeforePoll, "定时轮询不反复读日志文件");
  assert.strictEqual((stateFrames(panel).at(-1)!.state as any).live.connection, "connecting");
  assert.ok((stateFrames(panel).at(-1)!.state as any).diagnostics.logTail, "切换前已有内部日志缓存");
  controller.live = liveState({ connection: "connected", target: "external" });
  await waitFor(() => (stateFrames(panel).at(-1)!.state as any).live.target === "external", "面板外切换目标");
  assert.strictEqual((stateFrames(panel).at(-1)!.state as any).diagnostics.logTail, undefined);
  assert.strictEqual(server.logTailCalls, logTailCallsBeforePoll, "切走时过滤缓存，不额外读日志");

  // 隐藏时停轮询；重新可见时立刻补变化帧，仍然不强制探测。
  panel.setVisible(false);
  const hiddenCount = stateFrames(panel).length;
  controller.live = liveState({ connection: "connected", target: "internal", baseUrl: "http://127.0.0.1:4100", internalRunning: true });
  await sleep(45);
  assert.strictEqual(stateFrames(panel).length, hiddenCount, "不可见时不推送也不轮询");
  panel.setVisible(true);
  await waitFor(() => stateFrames(panel).length > hiddenCount, "重新可见立即补帧");
  assert.strictEqual((stateFrames(panel).at(-1)!.state as any).live.baseUrl, "http://127.0.0.1:4100");
  assert.strictEqual(controller.refreshes, refreshesBeforePoll, "可见性变化不强制复检");

  // refresh：带 requestId 的最终回帧即便状态没变也必发；复核开始（checking）帧不带 requestId。
  const beforeRefresh = stateFrames(panel).length;
  panel.fireMessage({ type: "refresh", requestId: "refresh-1" });
  await waitFor(
    () => controller.refreshes === 2 && stateFrames(panel).slice(beforeRefresh).some((m) => m.requestId === "refresh-1"),
    "refresh 强制回帧",
  );
  assert.strictEqual(controller.refreshes, 2);
  const refreshFrames = stateFrames(panel).slice(beforeRefresh);
  assert.strictEqual(refreshFrames.filter((m) => m.requestId === "refresh-1").length, 1, "refresh 只由最终回帧携带 requestId");
  const refreshFinalIndex = refreshFrames.findIndex((m) => m.requestId === "refresh-1");
  assert.ok(refreshFinalIndex >= 0, "refresh 最终回帧存在");
  assert.ok(
    refreshFrames.slice(0, refreshFinalIndex).every((m) => m.requestId === undefined),
    "复核开始等中间帧不携带 requestId",
  );

  // 设置写回：有效值写 Global 并立即应用；无效值只回 settingsResult，不写配置。
  const updatesBefore = configUpdates.length;
  panel.fireMessage({ type: "setSetting", key: "supervisorIdleSec", value: 42 });
  await waitFor(
    () => results(panel, "settingsResult").some((r) => r.ok === true && r.key === "supervisorIdleSec"),
    "合法设置回执",
  );
  assert.deepStrictEqual(configUpdates.at(-1), {
    key: "supervisorIdleSec",
    value: 42,
    target: vscode.ConfigurationTarget.Global,
  });
  assert.strictEqual(harness.appliedCount(), 1, "写入后立即应用当前配置");
  await waitFor(
    () => stateFrames(panel).some((m) => (m.state as any).settings.supervisorIdleSec === 42),
    "设置写回后推新 state",
  );
  const original = 'dsh web --token "MULTILINE\r\nSECRET"';
  setTestConfigValue("command", original);
  await waitFor(() => (stateFrames(panel).at(-1)!.state as any).capabilities.commandMultiline === true, "原生多行标志不受脱敏影响");
  assert.strictEqual((stateFrames(panel).at(-1)!.state as any).settings.command, "", "多行命令不下发");
  panel.fireMessage({ type: "setSetting", key: "command", value: "stale draft" });
  await waitFor(() => results(panel, "settingsResult").some((r) => r.key === "command" && r.code === "invalid"), "原生命令已改多行，拒绝旧草稿");
  assert.strictEqual(vscode.workspace.getConfiguration("dshChat").get("command"), original);
  setTestConfigValue("command", "dsh web");
  const updatesBeforeInvalid = configUpdates.length;
  panel.fireMessage({ type: "setSetting", key: "url", value: "ftp://example.test" });
  await waitFor(
    () => results(panel, "settingsResult").some((r) => r.ok === false && r.key === "url" && r.code === "invalid"),
    "无效设置回执",
  );
  assert.strictEqual(configUpdates.length, updatesBeforeInvalid, "无效设置不写原生配置");
  assert.strictEqual(harness.appliedCount(), 1, "无效设置不应用");

  // 面板只拿到脱敏预览：把带隐去标记的显示值写回会覆盖真实令牌，必须拒绝且不应用。
  setTestConfigValue("url", "http://127.0.0.1:4321/?token=REAL_URL_SECRET");
  panel.fireMessage({ type: "setSetting", key: "url", value: "http://127.0.0.1:4321/?token=<***>" });
  await waitFor(
    () =>
      results(panel, "settingsResult").some(
        (r) => r.ok === false && r.key === "url" && r.code === "invalid",
      ),
    "带隐去标记的显示值回执",
  );
  assert.strictEqual(configUpdates.length, updatesBeforeInvalid, "带隐去标记的值不写原生配置");
  assert.strictEqual(harness.appliedCount(), 1, "带隐去标记的值不应用设置");
  const rawUrlUpdates = configUpdates.filter((u) => u.key === "url").length;
  assert.strictEqual(rawUrlUpdates, 0, "带隐去标记的值没有覆盖真实 URL");

  // 重新输入完整真实值可以保存：写入原生设置的是真实值，推回面板的是脱敏预览。
  panel.fireMessage({
    type: "setSetting",
    key: "command",
    value: "dsh web --token NEW_COMMAND_SECRET --port 1",
  });
  await waitFor(
    () => results(panel, "settingsResult").some((r) => r.ok === true && r.key === "command"),
    "含令牌命令写入回执",
  );
  assert.strictEqual(
    configUpdates.at(-1)?.value,
    "dsh web --token NEW_COMMAND_SECRET --port 1",
    "原生设置写入用户输入的完整真实值（不是脱敏预览）",
  );
  await waitFor(
    () =>
      stateFrames(panel).some((m) => {
        const command = (m.state as any).settings.command as string;
        return command.includes("<***>") && !command.includes("NEW_COMMAND_SECRET");
      }),
    "写入成功后推回的 state 只含脱敏后的命令预览",
  );
  const allPanelJson = JSON.stringify(frames(panel));
  assert.ok(!allPanelJson.includes("NEW_COMMAND_SECRET"), "发给面板的全部帧都不含命令里的真实令牌");

  const updatesBeforeUnknown = configUpdates.length;
  panel.fireMessage({ type: "setSetting", key: "notASetting", value: 1 });
  await waitFor(
    () => results(panel, "settingsResult").some((r) => r.ok === false && !("key" in r)),
    "未知设置键回执",
  );
  assert.strictEqual(configUpdates.length, updatesBeforeUnknown, "未知设置不改配置");

  // machine 设置即使有工作区覆盖也只写用户级（Global）；autoConnect 则保留工作区覆盖。
  setTestWorkspaceConfigValue("url", "http://workspace.example");
  panel.fireMessage({ type: "setSetting", key: "url", value: "http://127.0.0.1:4321" });
  await waitFor(
    () => results(panel, "settingsResult").filter((r) => r.ok === true && r.key === "url").length >= 1,
    "url 写入回执",
  );
  assert.strictEqual(configUpdates.at(-1)?.target, vscode.ConfigurationTarget.Global, "machine 的 url 不受工作区覆盖影响");
  setTestWorkspaceConfigValue("url", undefined);

  const appliedBeforeAutoConnect = harness.appliedCount();
  setTestWorkspaceConfigValue("autoConnect", true);
  panel.fireMessage({ type: "setSetting", key: "autoConnect", value: false });
  await waitFor(
    () => results(panel, "settingsResult").some((r) => r.ok === true && r.key === "autoConnect"),
    "autoConnect 写入回执",
  );
  assert.deepStrictEqual(configUpdates.at(-1), {
    key: "autoConnect",
    value: false,
    target: vscode.ConfigurationTarget.Workspace,
  });
  setTestWorkspaceConfigValue("autoConnect", undefined);
  panel.fireMessage({ type: "setSetting", key: "autoConnect", value: true });
  await waitFor(
    () => results(panel, "settingsResult").filter((r) => r.ok === true && r.key === "autoConnect").length >= 2,
    "autoConnect 无覆盖时写入回执",
  );
  assert.strictEqual(configUpdates.at(-1)?.target, vscode.ConfigurationTarget.Global, "没有工作区覆盖时写用户级");
  assert.strictEqual(harness.appliedCount(), appliedBeforeAutoConnect, "只改 autoConnect 不触发共享服务设置热更新");

  // 动作映射：全部交给控制器；宿主不按返回值弹任何原生提示。
  const expected: Record<string, string> = {
    startInternal: "startInternal",
    connectInternal: "connectInternal",
    connectExternal: "connectExternal",
    startDesktop: "startDesktop",
    connectDesktop: "connectDesktop",
    restartInternal: "restart",
    stopInternal: "stopServer",
    stopReconnect: "stopReconnect",
    setToken: "setToken",
    openInBrowser: "openInBrowser",
    openDesktop: "openDesktop",
  };
  for (const action of CONTROL_PANEL_ACTIONS) {
    const callsBefore = controller.calls.length;
    const statesBefore = stateFrames(panel).length;
    const requestId = `action-${action}`;
    panel.fireMessage({ type: "action", action, requestId });
    if (action === "showLogs") {
      await waitFor(
        () =>
          executedCommands.includes("dshChat.showLogs") &&
          stateFrames(panel).slice(statesBefore).some((m) => m.requestId === requestId),
        `动作 ${action} 接线`,
      );
    } else {
      await waitFor(
        () =>
          controller.calls.length > callsBefore &&
          controller.calls.at(-1) === expected[action] &&
          stateFrames(panel).slice(statesBefore).some((m) => m.requestId === requestId),
        `动作 ${action} 接线`,
      );
    }
    const actionFrames = stateFrames(panel).slice(statesBefore);
    assert.strictEqual(actionFrames.filter((m) => m.requestId === requestId).length, 1, `动作 ${action} 只由最终回帧携带 requestId`);
    const finalIndex = actionFrames.findIndex((m) => m.requestId === requestId);
    assert.ok(finalIndex >= 0, `动作 ${action} 最终回帧存在`);
    assert.ok(actionFrames.slice(0, finalIndex).every((m) => m.requestId === undefined), `动作 ${action} 之前的普通帧不带 requestId`);
  }
  assert.strictEqual(informationMessages.length, 0, "宿主不因面板动作弹信息提示（成功/取消/无权均由控制器处理）");
  assert.strictEqual(nativeErrors.length, 0, "宿主不因面板动作弹错误提示");
  assert.strictEqual(controller.refreshes, 2, "动作不触发强制探测");

  // 动作抛异常也走 finally 回帧，并带回原 requestId 让面板结算等待。
  {
    const originalConnectExternal = controller.connectExternal;
    controller.connectExternal = async () => {
      controller.calls.push("connectExternalThrows");
      throw new Error("simulated action failure");
    };
    try {
      const statesBeforeError = stateFrames(panel).length;
      panel.fireMessage({ type: "action", action: "connectExternal", requestId: "action-error" });
      await waitFor(
        () => stateFrames(panel).slice(statesBeforeError).some((m) => m.requestId === "action-error"),
        "动作异常仍以最终回帧结算",
      );
      const errorFrames = stateFrames(panel).slice(statesBeforeError).filter((m) => m.requestId === "action-error");
      assert.strictEqual(errorFrames.length, 1, "动作异常只回一帧带 requestId 的 state");
      assert.ok(
        harness.logs.some((line) => line.includes("connectExternal") && line.includes("simulated action failure")),
        "动作异常留在宿主日志",
      );
    } finally {
      controller.connectExternal = originalConnectExternal;
    }
  }

  // 兼容未携带 requestId 的旧请求：仍回整份 state，但不伪造请求标识。
  {
    const statesBeforeNoId = stateFrames(panel).length;
    panel.fireMessage({ type: "action", action: "openDesktop" });
    await waitFor(() => stateFrames(panel).length > statesBeforeNoId, "无 requestId 的动作仍回帧");
    const noIdFrame = stateFrames(panel).slice(statesBeforeNoId).at(-1)!;
    assert.strictEqual(noIdFrame.requestId, undefined, "未携带 requestId 的动作不回填标识");
  }

  const callsBeforeInvalidAction = controller.calls.length;
  const statesBeforeInvalidAction = stateFrames(panel).length;
  panel.fireMessage({ type: "action", action: "deleteEverything" });
  await sleep(25);
  assert.strictEqual(controller.calls.length, callsBeforeInvalidAction, "未知动作不调用控制器");
  assert.strictEqual(stateFrames(panel).length, statesBeforeInvalidAction, "未知动作不回帧");

  // 复制诊断：文本由宿主生成，令牌被隐去，不含启动命令；剪贴板失败回 copyResult ok:false。
  let copied = "";
  const originalWriteText = env.clipboard.writeText;
  env.clipboard.writeText = async (text: string) => {
    copied = text;
  };
  panel.fireMessage({ type: "copyDiagnostics" });
  await waitFor(() => results(panel, "copyResult").some((r) => r.ok === true), "复制成功回执");
  assert.ok(copied.includes("COPY_SECRET") === false, "复制文本隐去日志令牌");
  assert.ok(copied.includes("<***>"), "复制文本保留隐去标记");
  for (const secret of ["HEADER_SECRET", "COOKIE_SECRET", "TWO WORD SECRET", "QUOTED_SECRET", "ENV QUOTED SECRET", "ONLY_USERINFO_SECRET"]) {
    assert.ok(!copied.includes(secret), `复制文本不含日志尾部凭据 ${secret}`);
  }
  assert.ok(!JSON.stringify(stateFrames(panel)).includes("HEADER_SECRET"), "状态帧里的日志尾部在读取时已脱敏");
  assert.ok(!copied.includes("dsh web --port 0 --no-open"), "复制文本不含启动命令");
  env.clipboard.writeText = async () => {
    throw new Error("clipboard unavailable");
  };
  panel.fireMessage({ type: "copyDiagnostics" });
  await waitFor(() => results(panel, "copyResult").some((r) => r.ok === false), "复制失败回执");
  env.clipboard.writeText = originalWriteText;

  // 打开原生设置：固定命令与固定查询。
  panel.fireMessage({ type: "openNativeSettings" });
  await waitFor(() => executedCommands.includes("workbench.action.openSettings"), "打开原生设置");

  // 单例：再次打开不新建标签，带到前台并聚焦；旧诊断别名聚焦诊断区。
  const panelFramesBefore = frames(panel).length;
  const same = host.open();
  assert.strictEqual(same, panel, "再次打开返回同一面板");
  assert.strictEqual(createdWebviewPanels.length, 1, "单例：不创建第二个标签页");
  assert.ok(panel.revealCalls.length >= 1, "再次打开要 reveal 已有面板");
  assert.strictEqual(panel.revealCalls.at(-1)?.preserveFocus, false);
  const refreshBeforeAlias = controller.refreshes;
  host.open("diagnostics");
  await waitFor(() => frames(panel).length > panelFramesBefore, "打开带回时回帧");
  await waitFor(() => frames(panel).some((m) => m.type === "focus" && m.section === "diagnostics"), "旧诊断命令聚焦诊断区");
  await waitFor(() => controller.refreshes > refreshBeforeAlias, "打开/带前也做只读复核");
  assert.strictEqual(createdWebviewPanels.length, 1);

  // 已存在但隐藏的面板：诊断焦点要等真正可见后才发，隐藏期间不丢失也不提前 post。
  {
    panel.setVisible(false);
    const savedReveal = panel.reveal;
    const focusBeforeHidden = frames(panel).filter((m) => m.type === "focus").length;
    // 模拟 reveal 已请求但可见性尚未变化（VS Code 的可见性事件稍后才到）。
    panel.reveal = (column?: unknown, preserveFocus?: unknown) => {
      panel.revealCalls.push({ viewColumn: column, preserveFocus });
    };
    try {
      host.open("diagnostics");
      await sleep(20);
      assert.strictEqual(
        frames(panel).filter((m) => m.type === "focus").length,
        focusBeforeHidden,
        "隐藏且尚未可见时不提前发送 focus",
      );
      panel.setVisible(true);
      await waitFor(
        () => frames(panel).filter((m) => m.type === "focus").length === focusBeforeHidden + 1,
        "面板重新可见后补发诊断焦点",
      );
    } finally {
      panel.reveal = savedReveal;
    }
  }

  // 关闭面板：宿主清理引用与轮询；重新打开是新面板，旧面板不再收到帧。
  panel.fireDispose();
  assert.strictEqual(host.hasPanel, false, "面板关闭后宿主不再持有它");
  const deadFrames = frames(panel).length;
  controller.live = liveState({ connection: "stopped" });
  await sleep(35);
  assert.strictEqual(frames(panel).length, deadFrames, "关闭后的旧面板不再收到帧");
  const panel2 = host.open() as unknown as FakeWebviewPanel;
  assert.strictEqual(createdWebviewPanels.length, 2, "关闭后重新打开创建新面板");
  panel2.fireMessage({ type: "ready" });
  await waitFor(() => stateFrames(panel2).length > 0, "重新打开后 ready 回帧");
  assert.strictEqual(host.hasPanel, true);

  // 恢复序列化器：已有实例时第二份恢复面板被关掉；无实例时接管恢复面板。
  const duplicate = createFakeWebviewPanel(-1, true);
  await webviewPanelSerializers.get(CONTROL_PANEL_VIEW_TYPE)!.deserializeWebviewPanel(duplicate);
  assert.strictEqual(duplicate.visible, false, "单例：已有的面板存在时恢复出的第二份立即关闭");
  panel2.fireDispose();
  const restored = createFakeWebviewPanel(-1, false);
  await webviewPanelSerializers.get(CONTROL_PANEL_VIEW_TYPE)!.deserializeWebviewPanel(restored);
  assert.strictEqual(host.hasPanel, true, "无实例时接管恢复的面板");
  assert.ok(restored.webview.html.includes('id="root"'), "恢复面板也注入 HTML");
  restored.fireMessage({ type: "ready" });
  // ready 先给一帧便宜快照，只读复核结算后再回一帧；等两帧都到齐再断言后续不轮询。
  await waitFor(() => stateFrames(restored).length >= 2, "恢复面板 ready 回帧");
  const restoredFrames = frames(restored).length;
  controller.live = liveState({ connection: "connecting", target: "external" });
  await sleep(35);
  assert.strictEqual(frames(restored).length, restoredFrames, "恢复时不可见的面板不轮询");
  restored.setVisible(true);
  await waitFor(() => frames(restored).length > restoredFrames, "恢复面板可见后才推帧");

  // 释放：面板、序列化器、轮询都清理；释放后的消息不再执行动作。
  const callsBeforeDispose = controller.calls.length;
  host.dispose();
  assert.strictEqual(restored.visible, false, "宿主释放时关闭自己持有的面板");
  assert.strictEqual(webviewPanelSerializers.has(CONTROL_PANEL_VIEW_TYPE), false, "宿主释放时注销序列化器");
  registration.dispose();
  restored.fireMessage({ type: "action", action: "startInternal" });
  await sleep(30);
  assert.strictEqual(controller.calls.length, callsBeforeDispose, "释放后的 webview 消息不执行动作");
  assert.strictEqual(host.open(), undefined, "释放后不再创建面板");
  console.log("controlPanel: 单例面板/消息回帧/可见性轮询/设置写回/动作映射/复制/恢复/清理 ✓");
}

// ---------- 7. 新面板带诊断区打开：ready 后先聚焦诊断区再回状态 ----------
{
  resetTestConfig();
  for (const [key, value] of Object.entries(settingsValues())) setTestConfigValue(key, value);
  createdWebviewPanels.length = 0;
  const harness = createHarness(10);
  const panel = harness.host.open("diagnostics") as unknown as FakeWebviewPanel;
  panel.fireMessage({ type: "ready" });
  await waitFor(() => stateFrames(panel).length > 0, "诊断别名打开后回帧");
  const focusIndex = frames(panel).findIndex((m) => m.type === "focus" && m.section === "diagnostics");
  const stateIndex = frames(panel).findIndex((m) => m.type === "state");
  assert.ok(focusIndex >= 0, "旧诊断命令打开新面板时下发聚焦诊断区");
  assert.ok(focusIndex < stateIndex, "先聚焦诊断区，再回状态帧");
  // 屏幕外新面板（未 ready 前被隐藏）也只在可见后轮询。这里只验证清理。
  harness.host.dispose();
  console.log("controlPanel: 旧诊断命令打开新面板聚焦诊断区 ✓");
}

// ---------- 8. 打开/刷新复核期间展示 checking；普通动作忙不算 ----------
{
  resetTestConfig();
  for (const [key, value] of Object.entries(settingsValues())) setTestConfigValue(key, value);
  setTestConfigValue("language", "zh-cn");
  createdWebviewPanels.length = 0;
  executedCommands.length = 0;
  env.remoteName = undefined;
  env.language = "zh-cn";
  const controller = new FakeController();
  controller.live = liveState({ connection: "stopped", externalReachable: true });
  controller.action = "start";
  const server = new FakeServer();
  server.value = serverSnapshot({ pendingSettings: [] });
  let releaseRefresh: (() => void) | undefined;
  let markEntered: () => void = () => {};
  controller.refreshControlPanel = async () => {
    controller.calls.push("refreshControlPanel");
    controller.refreshes += 1;
    await new Promise<void>((resolve) => {
      releaseRefresh = resolve;
      markEntered();
    });
  };
  const host = new ControlPanelHost({
    controller,
    server,
    config: () => vscode.workspace.getConfiguration("dshChat") as unknown as vscode.WorkspaceConfiguration,
    extensionUri: vscode.Uri.file(join(tmpdir(), "dsh-chat-ext")),
    pollIntervalMs: 10,
  });
  const panel = host.open() as unknown as FakeWebviewPanel;

  // 打开面板（ready）触发只读复核：复核未结算前外部展示态是 checking，不是旧事实。
  const readyEntered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  panel.fireMessage({ type: "ready" });
  await readyEntered;
  await waitFor(
    () => stateFrames(panel).some((m) => (m.state as any).capabilities.externalState === "checking"),
    "打开面板复核中回 checking",
  );
  const checkingOnReady = stateFrames(panel).at(-1)!.state as any;
  assert.strictEqual(checkingOnReady.capabilities.externalState, "checking");
  assert.strictEqual(checkingOnReady.live.connection, "stopped");
  assert.strictEqual(checkingOnReady.live.busy, false, "复核中的 checking 不依赖普通动作忙");
  releaseRefresh!();
  await waitFor(
    () => (stateFrames(panel).at(-1)!.state as any).capabilities.externalState === "available",
    "复核结算后回真实状态",
  );

  // 手动刷新同样在复核进行中给出 checking。
  const framesBeforeManual = stateFrames(panel).length;
  const manualEntered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  panel.fireMessage({ type: "refresh", requestId: "manual-refresh" });
  await manualEntered;
  await waitFor(
    () =>
      stateFrames(panel)
        .slice(framesBeforeManual)
        .some((m) => (m.state as any).capabilities.externalState === "checking"),
    "手动刷新复核中回 checking",
  );
  const manualChecking = stateFrames(panel)
    .slice(framesBeforeManual)
    .find((m) => (m.state as any).capabilities.externalState === "checking");
  assert.strictEqual(manualChecking?.requestId, undefined, "复核开始（checking）帧不带 requestId");
  releaseRefresh!();
  await waitFor(
    () => stateFrames(panel).slice(framesBeforeManual).some((m) => m.requestId === "manual-refresh"),
    "手动刷新结束后以最终回帧结算",
  );
  const manualFinal = stateFrames(panel).slice(framesBeforeManual).find((m) => m.requestId === "manual-refresh")!;
  assert.strictEqual((manualFinal.state as any).capabilities.externalState, "available", "手动刷新最终回帧是复核后的真实状态");
  assert.strictEqual(controller.refreshes, 2, "打开与手动刷新各复核一次");

  // 普通动作忙（live.busy）且没有只读复核时，不把外部展示态说成 checking。
  controller.live = liveState({
    connection: "connected",
    target: "internal",
    baseUrl: "http://127.0.0.1:4100",
    internalRunning: true,
    externalReachable: true,
    busy: true,
  });
  await waitFor(() => (stateFrames(panel).at(-1)!.state as any).live.busy === true, "普通动作忙帧");
  const busyState = stateFrames(panel).at(-1)!.state as any;
  assert.strictEqual(busyState.capabilities.externalState, "available", "普通动作忙不当作检测中");
  host.dispose();
  console.log("controlPanel: 只读复核期间外部展示态为 checking，普通动作忙不算 ✓");
}

console.log("\ncontrolPanel: all assertions passed");
