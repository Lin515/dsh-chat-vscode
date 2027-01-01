/**
 * 控制面板离线预览夹具的纯生成逻辑（真实宿主 `buildControlPanelViewState` →
 * `test/preview/control-panel-frames.json`）。
 *
 * 夹具只含占位命令、回环地址与假 PID，不读取本机配置、不包含访问令牌或真实用户路径。
 * 每个场景分别按中文与英文各调用一次真实宿主组装函数，预览页只回放产物，不改写字段。
 *
 * 纯模块、无顶层副作用：CLI 入口是 [previewControlPanelFramesCli.ts](<previewControlPanelFramesCli.ts>)。
 */
import {
  buildControlPanelViewState,
  type ControlPanelViewInput,
  type PanelServerSnapshot,
} from "../src/controlPanel/view";
import type {
  ControlPanelLiveState,
  ControlPanelSettings,
  ControlPanelViewState,
} from "../src/shared/controlPanel";

export const CONTROL_PANEL_PREVIEW_GENERATED_BY = "scripts/previewControlPanelFramesCli.ts";

export type ControlPanelPreviewLanguage = "zh" | "en";

export interface ControlPanelPreviewFixture {
  generatedBy: typeof CONTROL_PANEL_PREVIEW_GENERATED_BY;
  source: "buildControlPanelViewState";
  scenarios: string[];
  states: Record<string, Record<ControlPanelPreviewLanguage, ControlPanelViewState>>;
}

const DEFAULT_SETTINGS: ControlPanelSettings = {
  autoConnect: true,
  command: "dsh web --port 0",
  url: "",
  desktopExecutable: "",
  supervisorIdleSec: 30,
  internalCaFile: "",
  externalCaFile: "",
  trustSystemCertificates: true,
};

const DEFAULT_LIVE: ControlPanelLiveState = {
  connection: "stopped",
  internalRunning: false,
  desktopRunning: false,
  externalIsInternal: false,
  externalReachable: false,
  needsToken: false,
  unresponsive: false,
  busy: false,
};

const PREVIEW_DIRECTORY = "preview/supervisor";
const PREVIEW_LOG = "preview/supervisor.log";
const PREVIEW_LOG_TAIL = "preview: supervisor ready\npreview: dsh listening on 127.0.0.1:51234";

interface ScenarioSpec {
  settings?: Partial<ControlPanelSettings>;
  live?: Partial<ControlPanelLiveState>;
  server?: Partial<PanelServerSnapshot>;
  internalAction?: ControlPanelViewInput["internalAction"];
  remote?: boolean;
  pendingSettings?: readonly string[];
  logTail?: string;
}

const INTERNAL_URL = "http://127.0.0.1:51234";
const EXTERNAL_URL = "http://127.0.0.1:3080";
const DESKTOP_URL = "http://127.0.0.1:52700";
const DESKTOP_EXECUTABLE = "/Applications/DSH.app";

function serverOf(spec: ScenarioSpec, defaults: Partial<PanelServerSnapshot>): PanelServerSnapshot {
  return {
    rendezvousDirectory: PREVIEW_DIRECTORY,
    logPath: PREVIEW_LOG,
    status: { state: "stopped" },
    ...defaults,
    pendingSettings: spec.pendingSettings ?? [],
    ...spec.server,
  };
}

/** 每个场景的说明性字段；`buildControlPanelViewState` 负责派生 capabilities / pending / 诊断。 */
const SPECS: Record<string, ScenarioSpec> = {
  "internal-connected": {
    settings: { url: EXTERNAL_URL, desktopExecutable: DESKTOP_EXECUTABLE },
    live: { connection: "connected", target: "internal", baseUrl: INTERNAL_URL, internalRunning: true },
    server: {
      target: "internal",
      status: { state: "ready", info: { baseUrl: INTERNAL_URL, ownership: "self" } },
      ownership: "self",
      activeBaseUrl: INTERNAL_URL,
      hostCount: 1,
      state: { supervisorPid: 4321, serverPid: 4322 },
    },
    internalAction: "stop",
    logTail: PREVIEW_LOG_TAIL,
  },
  "internal-connected-external-available": {
    settings: { url: EXTERNAL_URL, desktopExecutable: DESKTOP_EXECUTABLE },
    live: {
      connection: "connected",
      target: "internal",
      baseUrl: INTERNAL_URL,
      internalRunning: true,
      externalReachable: true,
    },
    server: {
      target: "internal",
      status: { state: "ready", info: { baseUrl: INTERNAL_URL, ownership: "self" } },
      ownership: "self",
      activeBaseUrl: INTERNAL_URL,
      hostCount: 1,
      state: { supervisorPid: 4321, serverPid: 4322 },
    },
    internalAction: "stop",
    logTail: PREVIEW_LOG_TAIL,
  },
  "multiline-command": {
    settings: { command: "export SAMPLE=1\ndsh web" },
    server: {},
    internalAction: "start",
  },
  "pending-command": {
    settings: { command: "dsh web --port 0 --updated", url: EXTERNAL_URL },
    live: { connection: "connected", target: "internal", baseUrl: INTERNAL_URL, internalRunning: true },
    server: {
      target: "internal",
      status: { state: "ready", info: { baseUrl: INTERNAL_URL, ownership: "self" } },
      ownership: "self",
      activeBaseUrl: INTERNAL_URL,
      hostCount: 1,
      state: { supervisorPid: 4321, serverPid: 4322 },
    },
    internalAction: "stop",
    pendingSettings: ["command"],
    logTail: PREVIEW_LOG_TAIL,
  },
  "internal-no-control": {
    settings: { url: "", desktopExecutable: "" },
    live: {
      connection: "connected",
      target: "internal",
      baseUrl: INTERNAL_URL,
      internalRunning: true,
      unresponsive: true,
      detail: "preview: the server did not answer the last health check",
    },
    server: {
      target: "internal",
      status: { state: "ready", info: { baseUrl: INTERNAL_URL, ownership: "peer" } },
      ownership: "peer",
      activeBaseUrl: INTERNAL_URL,
      hostCount: 2,
      state: { supervisorPid: 4321, serverPid: 4322 },
    },
    internalAction: "start",
    logTail: PREVIEW_LOG_TAIL,
  },
  "external-occupied": {
    settings: { url: INTERNAL_URL },
    live: { internalRunning: true, externalIsInternal: true },
    server: { target: "internal", status: { state: "ready", detail: "preview: internal DSH owns the configured external address" } },
    internalAction: "stop",
    pendingSettings: ["url"],
    logTail: PREVIEW_LOG_TAIL,
  },
  "external-checking": {
    settings: { url: EXTERNAL_URL },
    live: { connection: "connecting", target: "external" },
    server: { target: "external", status: { state: "connecting" } },
    internalAction: "start",
  },
  "external-needs-auth": {
    settings: { url: EXTERNAL_URL },
    live: { connection: "stopped", target: "external", externalReachable: true, needsToken: true },
    server: { target: "external", status: { state: "stopped", detail: "preview: access token required" } },
    internalAction: "start",
  },
  "external-pending-url": {
    settings: { url: "http://127.0.0.1:3081" },
    live: { connection: "stopped", externalReachable: true },
    server: { target: "external", status: { state: "stopped" } },
    internalAction: "start",
    pendingSettings: ["url"],
  },
  "external-pending-tls": {
    settings: {
      url: "https://127.0.0.1:3443",
      desktopExecutable: DESKTOP_EXECUTABLE,
      externalCaFile: "preview/external-ca.pem",
      trustSystemCertificates: false,
    },
    live: {
      connection: "connected",
      target: "external",
      baseUrl: "https://127.0.0.1:3443",
      desktopRunning: true,
      externalReachable: true,
    },
    server: {
      target: "external",
      status: { state: "ready", info: { baseUrl: "https://127.0.0.1:3443", ownership: "external" } },
      ownership: "external",
      activeBaseUrl: "https://127.0.0.1:3443",
    },
    internalAction: "start",
    pendingSettings: ["externalCaFile", "trustSystemCertificates"],
  },
  "desktop-connected": {
    settings: { desktopExecutable: DESKTOP_EXECUTABLE, url: "" },
    live: { connection: "connected", target: "desktop", baseUrl: DESKTOP_URL, desktopRunning: true },
    server: {
      target: "desktop",
      status: { state: "ready", info: { baseUrl: DESKTOP_URL, ownership: "desktop" } },
      ownership: "desktop",
      activeBaseUrl: DESKTOP_URL,
    },
    internalAction: "start",
  },
  "desktop-pending-exe": {
    settings: { desktopExecutable: DESKTOP_EXECUTABLE, url: "" },
    live: { connection: "connected", target: "desktop", baseUrl: DESKTOP_URL, desktopRunning: true },
    server: {
      target: "desktop",
      status: { state: "ready", info: { baseUrl: DESKTOP_URL, ownership: "desktop" } },
      ownership: "desktop",
      activeBaseUrl: DESKTOP_URL,
    },
    internalAction: "start",
    pendingSettings: ["desktopExecutable"],
  },
  "remote-external": {
    settings: { url: "https://127.0.0.1:3443", desktopExecutable: DESKTOP_EXECUTABLE },
    live: {
      connection: "connected",
      target: "external",
      baseUrl: "https://127.0.0.1:3443",
      externalReachable: true,
    },
    server: {
      target: "external",
      status: { state: "ready", info: { baseUrl: "https://127.0.0.1:3443", ownership: "external" } },
      ownership: "external",
      activeBaseUrl: "https://127.0.0.1:3443",
    },
    internalAction: "start",
    remote: true,
  },
  unconfigured: {
    settings: { autoConnect: false, command: "", url: "", desktopExecutable: "" },
    server: {},
    internalAction: "disabled",
  },
};

/** 预览页选择器使用的固定场景顺序。 */
export const CONTROL_PANEL_PREVIEW_SCENARIOS = Object.keys(SPECS);

/** 用真实宿主组装函数生成双语状态；不合成或改写任何字段。 */
export function buildPreviewControlPanelFrames(): ControlPanelPreviewFixture {
  const states: ControlPanelPreviewFixture["states"] = {};
  for (const id of CONTROL_PANEL_PREVIEW_SCENARIOS) {
    const spec = SPECS[id]!;
    const settings: ControlPanelSettings = { ...DEFAULT_SETTINGS, ...spec.settings };
    const live: ControlPanelLiveState = { ...DEFAULT_LIVE, ...spec.live };
    const server = serverOf(spec, {});
    const reader = {
      get<T>(key: string): T | undefined {
        return (settings as unknown as Record<string, unknown>)[key] as T | undefined;
      },
    };
    const build = (language: ControlPanelPreviewLanguage): ControlPanelViewState =>
      buildControlPanelViewState({
        live: { ...live },
        reader,
        server,
        internalAction: spec.internalAction ?? "disabled",
        remote: spec.remote ?? false,
        language,
        logTail: spec.logTail,
      });
    states[id] = { zh: build("zh"), en: build("en") };
  }
  return {
    generatedBy: CONTROL_PANEL_PREVIEW_GENERATED_BY,
    source: "buildControlPanelViewState",
    scenarios: CONTROL_PANEL_PREVIEW_SCENARIOS,
    states,
  };
}

export function renderPreviewControlPanelFrames(fixture: ControlPanelPreviewFixture): string {
  return JSON.stringify(fixture, null, 2) + "\n";
}
