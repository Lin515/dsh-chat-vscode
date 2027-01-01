/**
 * 离线断言：**自动连接只在扩展启动时做一次**（用户 2026-10-18 口径）。
 *
 * 报障现场：A 窗口点「停止内部 DSH」之后，B 窗口过一会儿又拉起一套新 supervisor。
 * 根因不止一处，本文件钉**控制器这一侧**的三条来路（管理器那一侧的心跳由
 * `supervisorNoRespawn.test.ts` 用真 socket 假守护进程钉）：
 *
 * 1. `autoConnect()` 原来每调一次就重新选路 + `ensureConnected(plan.start)`——而
 *    `startup()` 的清文档锁是异步的、`ready`/恢复 hint 可能更早、激活期里用户也可能
 *    自己动过连接，于是"启动时那一次"有机会变成好几次；
 * 2. `handleHeartbeat()` 未连接时原先沿用 `this.target.mayStart`（激活期那次"允许拉起"的
 *    许可），于是后台没了之后每 5 秒 spawn 一次。现在心跳只按**原目标接着接**：发出去的
 *    是 `start: false`，暂缺内部后台时一个字都不发起（重连意图留着，下个心跳再探）；
 * 3. `dshChat.autoConnect` 改开时立刻 `autoConnect(true)`——用户改配置不是"我要起一套"。
 *
 * 2026-10-19 再补一条选路的**前提**：`dshChat.command` 留空 = 没有内部那一轴，激活期选路
 * 连"内部"那一档都不碰（落到别的轴；一条都没有时一次 `ensure` 都不发起、落按钮态）。
 * 这正对应用户报的"我都没配启动命令，它怎么自己起来一套"。
 *
 * 另钉两条**收场**语义（用户 2026-10-18 澄清）：使用过程中的普通断连**保留对原端点的自动
 * 重连**（不重新选路、不 spawn），只有守护进程亲口告别（`cause` 为 `stop`/`idle`）或用户点了
 * 停止才算终结、才回按钮态；同一个守护进程换了端点才重建客户端。
 *
 * 还有一条**时序**：`startup()` 要先异步清完文档锁才发起激活期那次连接，而聊天页面
 * （webview）的 `ready` 完全可能更早。那一趟必须**不消费**恢复 hint：烧掉它，连接落地后
 * `onConnected` 只会补一条空壳，用户的历史会话再没有人接回来。
 *
 * 桌面端同端点心跳换票：管理器重签后的新票只原地更新仍是当前客户端的 cookie（已连接 /
 * 断线重连）；迟到探测、换目标（含同地址非桌面客户端）、停止或换端口时不得写错客户端，
 * 也不得复活已停止的连接。
 *
 * 驱动的是**真 `ChatController`**（`vscode` 由 esbuild alias 指到 `vscodeTestStub`），
 * 只有管理器与客户端是假的：`createClient` 是控制器里唯一的造客户端 seam（见
 * `connectionAttempts.ts`）。全程离线、不起真实 DSH、不发真实模型消息、不消耗 token。
 *
 * 选路断言把 `supervisorAlive` 与 `serverAlive` 作为两个独立事实注入，让真
 * `autoConnect` 走 `probeFacts` → `chooseTarget`，不用合成的 `internalReady` 代替探测：
 * 守护进程活着但 TCP 不通时不得选成"内部已就绪"，而桌面端可接则走桌面、否则等待内部；
 * 内部 TCP 可达时优先于桌面端，外部可达仍优先一切，且这些接入都不允许拉起进程。
 *
 * 运行：npm test（必须登记到 `esbuild.scripts.mjs` 的 entries，否则静默不跑）
 */
import assert from "node:assert";
import { UNRESPONSIVE_AFTER_MISSES } from "../src/dsh/serverLiveness";
import { setWarningResponder, warningCalls } from "./vscodeTestStub";

process.on("unhandledRejection", (error) => {
  console.error("[autoConnectOnce] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");
const { DshTlsError } = await import("../src/dsh/transport");

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** 让所有已经排上队的微任务跑完（这些链几乎全是同步代码 + 立即 resolve 的假 RPC）。 */
async function settle(rounds = 12): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

const CWD = "C:\\work\\demo";
/** 关闭窗口前那条历史会话（已经说过话，`blank=false`）：恢复认领会把它接回来。 */
const HISTORY = "session-history";
const INTERNAL_INFO = { baseUrl: "http://127.0.0.1:41001/", token: "token-from-file", ownership: "self" as const };

/**
 * 假客户端：只实现控制器连接链会碰到的成员。
 *
 * 会话行那部分与 `blankRestoreRace.test.ts` 同形（`session/create` 造 blank 行、
 * `session/list` 只在被查时才交出新值），因为本文件最后一条断言要走
 * 「连接落地 → 唤醒恢复 hint → 接回历史会话」。
 *
 * `emit()` 是假客户端自己的：真实的 `DshClient` 由 ws 状态变化回调，
 * 这里由断言直接推，才能把"连接落地"这一刻摆在指定位置上。
 */
class FakeClient {
  disposed = 0;
  /** 生产里 `DshClient` 也留着一份（已去尾斜杠）——心跳靠它判"端点变没变"。 */
  readonly baseUrl: string;
  /** 与 `DshClient` 同口径：票由 `useSessionCookie` 写入，后续请求与 ws 重连读这一份。 */
  private cookie = "";
  readonly cookieUses: string[] = [];
  readonly calls: string[] = [];
  readonly rows: { sessionId: string; cwd: string; blank: boolean; updatedAt: number; running: boolean }[];
  private readonly listeners: ((state: string) => void)[] = [];

  constructor(baseUrl: string, seed: { sessionId: string; blank?: boolean }[] = []) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.rows = seed.map((row, index) => ({
      sessionId: row.sessionId,
      cwd: CWD,
      blank: row.blank !== false,
      updatedAt: Date.now() + index,
      running: false,
    }));
  }

  emit(state: string): void {
    for (const listener of [...this.listeners]) listener(state);
  }

  async authenticate(): Promise<void> {}
  get sessionCookie(): string { return this.cookie; }
  useSessionCookie(cookie: string): void {
    this.cookie = cookie;
    this.cookieUses.push(cookie);
  }
  connect(): void {}
  onDidReceiveFrame(): void {}
  onDidChangeState(listener: (state: string) => void): void {
    this.listeners.push(listener);
  }
  dispose(): void {
    this.disposed += 1;
  }
  async modelCatalog(): Promise<{ groups: unknown[] }> {
    return { groups: [] };
  }
  async permissionCatalog(): Promise<unknown> {
    return undefined;
  }
  async createSession(target: { workspaceId?: string; cwd?: string }, reuse?: string): Promise<{ sessionId: string }> {
    this.calls.push("session/create");
    // 指名复用一条已有会话：服务端认得它就**还是那条**（见 controller 的 adoptBlankShell）
    if (reuse !== undefined && this.rows.some((row) => row.sessionId === reuse)) return { sessionId: reuse };
    const sessionId = `session-${this.rows.length + 1}`;
    this.rows.push({ sessionId, cwd: target.cwd ?? "", blank: true, updatedAt: Date.now() + this.rows.length, running: false });
    return { sessionId };
  }
  async listSessions(): Promise<{ items: unknown[] }> {
    this.calls.push("session/list");
    return { items: this.rows.map((row) => ({ ...row })) };
  }
  async request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    this.calls.push(method);
    if (method === "workspace/create") return { workspace: { workspaceId: "ws-1" } };
    if (method === "agentPresets/list") return { presets: [] };
    if (method === "session/projections") return { values: {} };
    const agentId = String(params?.agentId ?? "");
    if (this.rows.some((row) => row.sessionId === agentId)) {
      if (method === "commands/list") return [{ name: "plan", description: "切换计划模式" }];
      if (method === "fileReferences/list") return [];
      if (method === "sessionReferenceResolver/candidates") return [];
      if (method === "skills/list") return { skills: [] };
      return undefined;
    }
    return undefined;
  }
  async sessionProjections(): Promise<{ values: Record<string, unknown> }> {
    return { values: {} };
  }
  async getJson(): Promise<undefined> {
    return undefined;
  }
  async settingsDescribe(): Promise<{ namespaces: unknown[] }> {
    return { namespaces: [] };
  }
  followSession(): { cancel(): void } {
    return { cancel() {} };
  }
  followJobs(): { cancel(): void } {
    return { cancel() {} };
  }
  followControl(): { cancel(): void } {
    return { cancel() {} };
  }
  openStream(): { cancel(): void } {
    return { cancel() {} };
  }
  openEvents(): { cancel(): void } {
    return { cancel() {} };
  }
}

const fakeMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

/** 控制器内部字段（编译产物里没有 `private`；断言要读状态、也要按现场顺序摆位置）。 */
interface ControllerInternals {
  facts: { externalConfigured: boolean; externalReachable: boolean; externalTlsReason?: string };
  connection: string;
  connectionDetail: string | undefined;
  client: FakeClient | undefined;
  target: { kind: string; mayStart: boolean } | undefined;
  attempts: { autoReconnect: boolean; retryable: boolean };
  userChoseConnection: boolean;
  restoreHints: Map<string, { sessionId: string }>;
  viewSessions: Map<string, string>;
  bindView(viewId: string): void;
  handle(message: { type: "ready" }, viewId: string): Promise<void>;
  onServerStatus(status: { state: string; detail?: string; cause?: string }): void;
}

interface Harness {
  controller: InstanceType<typeof ChatController>;
  internals: ControllerInternals;
  clients: FakeClient[];
  /** 每一次 `server.ensure()` 的调用参数（按发生顺序）——"有没有发起连接/拉起后台"的判据。 */
  ensureCalls: { start?: boolean; target?: string }[];
  /** 每一次 `server.stop()` 的调用参数。 */
  stopCalls: Record<string, unknown>[];
  /** `setAutoConnect` 收到的值（热配置只该动这里）。 */
  autoConnectValues: boolean[];
  /** 控制器写出的开发日志（断言票值没有被记进去）。 */
  logs: string[];
  /** 两轴探测被执行了几次（"重复调用有没有重新选路"的判据）。 */
  probeCalls(): number;
  /** 还被闸门卡住的桌面端探测数。 */
  pendingDesktopProbes(): number;
  /** 外部 HTTP 探测被执行了几次。 */
  externalProbeCalls(): number;
  /** 每次 `probeRunning()` 收到的参数（归属复核 cached/force 的判据）。 */
  probeRunningCalls: unknown[];
  /** 改内部是否占用外部地址（模拟内部退场、其它外部服务接管同一端口）。 */
  setExternalIsInternal(value: boolean): void;
  resolveEnsure(index: number, info: unknown): void;
  setSupervisorAlive(value: boolean): void;
  /** 只改内部服务端口是否 TCP 可达，不改守护进程存活。 */
  setServerAlive(value: boolean): void;
  /** 管理器快照里那份"内部就绪"的记忆（心跳用它判端点变没变）。 */
  setStatusInfo(info: unknown): void;
  setDesktopUrl(url: string): void;
  /** 后续桌面端探测交回的新票（非空 `name=value`，模拟管理器重签后的结果）。 */
  setDesktopCookie(cookie: string): void;
  /** 让接下来第 `skip + 1` 次桌面端探测卡在闸门里（0 = 下一次）。 */
  holdDesktopProbeAfter(skip?: number): void;
  /** 桌面端发现还能不能落到「可连接」。 */
  setDesktopAttachable(value: boolean, cached?: boolean): void;
  /** 直接问某个地址时有没有回应（桌面端发现失败后的确认）。 */
  setUrlAnswering(value: boolean): void;
  urlProbes: string[];
  releaseDesktopProbe(): void;
  /**
   * 给控制器一个"能用的工作目录"（`hasWorkspaceDir()` 只认打开的文件夹或 `newSessionCwd`）。
   * 建空壳那条自动路径必须有它，否则窗口停在"无会话的空态"，与"有没有连上"无关。
   */
  setWorkspaceDir(dir: string): void;
  /** 卡住下一次 `probeRunning()`（模拟"探测要发一次 HTTP，还没来得及回来"）。 */
  holdProbe(): void;
  releaseProbe(): void;
  /** 热改外部配置地址（不触发连接；调用方需要时再调 controller.serviceSettingsChanged）。 */
  setExternalUrl(url: string | undefined): void;
  /** 设置管理器快照里的已采用配置、待生效项与内部世代（热改待生效/切换判据用）。 */
  setAppliedSettings(value: unknown): void;
  setServiceSettings(value: unknown): void;
  setPendingSettings(value: string[]): void;
  setGeneration(value: string | undefined): void;
  setProbeUrl(fn: (url: string, target?: string, security?: unknown) => Promise<boolean>): void;
  heartbeat(rounds?: number): Promise<void>;
}

interface Deferred {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeHarness(
  options: {
    seed?: { sessionId: string; blank?: boolean }[];
    /** 内部守护进程进程是否存活（`probeRunning().supervisorAlive`）。 */
    supervisorAlive?: boolean;
    /** 内部服务端口是否 TCP 可达（`probeRunning().serverAlive`）；与守护进程存活独立注入，不按它推导。 */
    serverAlive?: boolean;
    /** 内部那一轴存不存在（`dshChat.command` 留空时为 false，用户 2026-10-19 口径）。 */
    commandConfigured?: boolean;
    /** 桌面端那一轴是否配置（默认跟随 `desktopAttachable`，两者分开可表示"配了但接不上"）。 */
    desktopConfigured?: boolean;
    /** 桌面端这一刻可连接（选路会落到它）；未配置时即使 true 也不选桌面端。 */
    desktopAttachable?: boolean;
    /** 外部地址配置（激活选路时用它；提供 probeExternal 可制造证书错误）。 */
    externalUrl?: string;
    externalIsInternal?: boolean;
    probeExternal?: () => Promise<boolean>;
  } = {},
): Harness {
  const ensureCalls: { start?: boolean; target?: string }[] = [];
  const stopCalls: Record<string, unknown>[] = [];
  const autoConnectValues: boolean[] = [];
  const logs: string[] = [];
  const clientGates: Deferred[] = [];
  const clients: FakeClient[] = [];
  let supervisorAlive = options.supervisorAlive ?? false;
  let serverAlive = options.serverAlive ?? false;
  let statusInfo: unknown;
  let connected = false;
  let probeUrlImpl: ((url: string, target?: string, security?: unknown) => Promise<boolean>) | undefined;
  let heartbeatHook: (() => void) | undefined;
  let holdNextProbe = false;
  let probeCount = 0;
  let desktopProbeHoldAfter: number | undefined;
  const desktopProbeGates: Deferred[] = [];
  let externalProbeCount = 0;
  let externalIsInternal = options.externalIsInternal === true;
  let generation: string | undefined;
  let appliedSettings: unknown;
  let serviceSettings: unknown;
  let pendingSettings: string[] = [];
  const probeRunningCalls: unknown[] = [];
  const probeGates: Deferred[] = [];
  let desktopAttachable = options.desktopAttachable === true;
  let desktopCached = false;
  let urlAnswering = true;
  const urlProbes: string[] = [];
  const desktopConfigured = options.desktopConfigured ?? (options.desktopAttachable === true);
  let desktopUrl = "http://127.0.0.1:7777/";
  let desktopCookie = "desktop-cookie";

  const server = {
    externalUrl: options.externalUrl,
    commandConfigured: options.commandConfigured ?? true,
    desktopConfigured,
    internalCaFile: undefined as string | undefined,
    externalCaFile: undefined as string | undefined,
    trustSystemCertificates: true,
    applyClientSecurity: () => true,
    async probeRunning(probeOptions?: unknown) {
      probeCount += 1;
      probeRunningCalls.push(probeOptions);
      if (holdNextProbe) {
        holdNextProbe = false;
        const gate = deferred();
        probeGates.push(gate);
        await gate.promise;
      }
      return { hasState: supervisorAlive, supervisorAlive, serverAlive, starting: false, externalIsInternal };
    },
    async probeExternal() {
      externalProbeCount += 1;
      return options.probeExternal ? options.probeExternal() : false;
    },
    async probeUrl(url: string, target: string, security?: unknown) {
      urlProbes.push(`${target} ${url}`);
      if (probeUrlImpl) return probeUrlImpl(url, target, security);
      return urlAnswering;
    },
    async probeDesktop() {
      // 结果代表发起时看到的端点与票：卡住时用户换了端口 / 票，旧探测回来仍是旧快照。
      const result = desktopAttachable ? { kind: "attached", baseUrl: desktopUrl, cookie: desktopCookie, cached: desktopCached } : { kind: "not-running" };
      if (desktopProbeHoldAfter !== undefined && desktopProbeHoldAfter-- === 0) {
        desktopProbeHoldAfter = undefined;
        const gate = deferred();
        desktopProbeGates.push(gate);
        await gate.promise;
      }
      return result;
    },
    snapshot() {
      return {
        target: undefined,
        status: { state: "stopped", info: statusInfo },
        connected,
        startAllowed: true,
        generation,
        appliedSettings,
        serviceSettings,
        pendingSettings,
      };
    },
    get generation() {
      return generation;
    },
    onHeartbeat(hook: () => void) {
      heartbeatHook = hook;
    },
    setAutoConnect(value: boolean) {
      autoConnectValues.push(value);
    },
    freshToken() {
      return "token-from-file";
    },
    async ensure(options: { start?: boolean; target?: string } = {}) {
      ensureCalls.push({ ...options });
      const gate = deferred();
      clientGates.push(gate);
      return gate.promise;
    },
    async stop(options: Record<string, unknown> = {}) {
      stopCalls.push({ ...options });
      if (options.askSupervisor === true || options.release === true) connected = false;
      return false;
    },
    async restart() {
      return INTERNAL_INFO;
    },
    dispose() {},
  };

  const controller = new ChatController(
    server as never,
    (line: string) => {
      logs.push(line);
    },
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
    ((baseUrl: string, _token: string | undefined) => {
      const client = new FakeClient(baseUrl, options.seed ?? []);
      clients.push(client);
      return client as never;
    }) as never,
  );

  return {
    controller,
    internals: controller as unknown as ControllerInternals,
    clients,
    ensureCalls,
    stopCalls,
    autoConnectValues,
    logs,
    probeCalls: () => probeCount,
    pendingDesktopProbes: () => desktopProbeGates.length,
    externalProbeCalls: () => externalProbeCount,
    probeRunningCalls,
    setExternalIsInternal(value: boolean) {
      externalIsInternal = value;
    },
    resolveEnsure(index: number, info: unknown) {
      const ownership = (info as { ownership?: unknown } | undefined)?.ownership;
      connected = ownership === "self" || ownership === "peer";
      clientGates[index]?.resolve(info);
    },
    setSupervisorAlive(value: boolean) {
      supervisorAlive = value;
    },
    setServerAlive(value: boolean) {
      serverAlive = value;
    },
    setWorkspaceDir(dir: string) {
      (controller as unknown as { newSessionCwd?: string }).newSessionCwd = dir;
    },
    setStatusInfo(info: unknown) {
      statusInfo = info;
    },
    setDesktopUrl(url: string) {
      desktopUrl = url;
    },
    setDesktopCookie(cookie: string) {
      desktopCookie = cookie;
    },
    urlProbes,
    setDesktopAttachable(value: boolean, cached = false) {
      desktopAttachable = value;
      desktopCached = cached;
    },
    setUrlAnswering(value: boolean) {
      urlAnswering = value;
    },
    holdDesktopProbeAfter(skip = 0) {
      desktopProbeHoldAfter = skip;
    },
    releaseDesktopProbe() {
      for (const gate of desktopProbeGates.splice(0)) gate.resolve(undefined);
    },
    holdProbe() {
      holdNextProbe = true;
    },
    releaseProbe() {
      for (const gate of probeGates.splice(0)) gate.resolve(undefined);
    },
    setExternalUrl(url: string | undefined) {
      server.externalUrl = url;
    },
    setAppliedSettings(value: unknown) {
      appliedSettings = value;
    },
    setServiceSettings(value: unknown) {
      serviceSettings = value;
    },
    setPendingSettings(value: string[]) {
      pendingSettings = value;
    },
    setGeneration(value: string | undefined) {
      generation = value;
    },
    setProbeUrl(fn: (url: string, target?: string, security?: unknown) => Promise<boolean>) {
      probeUrlImpl = fn;
    },
    async heartbeat(rounds = 6) {
      heartbeatHook?.();
      await settle(rounds);
    },
  };
}

/** 起一条已连接的桌面端：走真实连接入口，再把管理器那轮 ensure 的结果交回来。 */
async function connectedDesktopHarness(
  initialCookie: string,
  options: Parameters<typeof makeHarness>[0] = {},
): Promise<Harness> {
  const h = makeHarness({ commandConfigured: false, desktopAttachable: true, ...options });
  const connecting = h.controller.connectDesktop();
  await settle(2);
  h.resolveEnsure(0, { baseUrl: "http://127.0.0.1:7777/", cookie: initialCookie, ownership: "desktop" });
  await connecting;
  await settle(12);
  return h;
}

/** 起一条已连接的外部目标（走真实显式连接入口），供同 kind 切换/令牌/归属回归使用。 */
async function connectedExternalHarness(
  url: string,
  probeExternal?: () => Promise<boolean>,
): Promise<Harness> {
  const h = makeHarness({ externalUrl: url, probeExternal });
  const connecting = h.controller.connectExternal();
  await settle(4);
  h.resolveEnsure(0, { baseUrl: url, ownership: "external" });
  await connecting;
  await settle(24);
  return h;
}

console.log("autoConnectOnce: 自动连接只在扩展启动时做一次（驱动真控制器，offline stub）");

// ---------- 一、激活期那一次：重复调用只返回同一条链，不重新选路 ----------
{
  const h = makeHarness({ supervisorAlive: false });
  const first = h.controller.autoConnect(true);
  await settle(2);
  check(
    "激活期选路：内部后台不在 → 只拉起内部（start:true，这一次允许 spawn）",
    h.ensureCalls.length === 1 && h.ensureCalls[0].start === true && h.ensureCalls[0].target === "internal",
    JSON.stringify(h.ensureCalls),
  );

  const second = h.controller.autoConnect(true);
  const third = h.controller.autoConnect(false);
  await settle(2);
  check("重复调用没有多出任何一轮 ensure", h.ensureCalls.length === 1, JSON.stringify(h.ensureCalls));
  check(
    "重复调用也不再探测（两轴探测只做了一次——「稍后再连一次」的入口已经关上）",
    h.probeCalls() === 1,
    `probe=${h.probeCalls()}`,
  );
  let repeatSettled = 0;
  void second.then(() => {
    repeatSettled += 1;
  });
  void third.then(() => {
    repeatSettled += 1;
  });

  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  await settle();
  check(
    "重复调用随同一条链一起结算（不是各自一条新链）",
    repeatSettled === 2,
    `settled=${repeatSettled}`,
  );
  check("那唯一一轮连线照常落地（连上了）", h.internals.connection === "connected", h.internals.connection);
  check("只有一条客户端（没有并发建第二条连接）", h.clients.length === 1, `clients=${h.clients.length}`);

  await h.controller.autoConnect(true);
  await settle();
  check(
    "连上之后再调一次也不发起新一轮（连 ensure 都不多一条）",
    h.ensureCalls.length === 1 && h.clients.length === 1,
    `ensure=${JSON.stringify(h.ensureCalls)} clients=${h.clients.length}`,
  );
}

// ---------- 二、autoConnect 关着：完全不自动连（只显示按钮） ----------
{
  const h = makeHarness({ supervisorAlive: false });
  await h.controller.autoConnect(false);
  await settle();
  check("关着时不发起任何连接（一次 ensure 都没有）", h.ensureCalls.length === 0, JSON.stringify(h.ensureCalls));
  check("关着时状态是按钮态", h.internals.connection === "stopped", h.internals.connection);
  check("关着时没有选定目标（心跳不许自己接）", h.internals.target === undefined, JSON.stringify(h.internals.target));
}

// ---------- 三、迟到的自动选路让位给用户显式动作 ----------
{
  const h = makeHarness({ supervisorAlive: true });
  h.holdProbe();
  const activation = h.controller.autoConnect(true); // 探测（HTTP）卡在这里
  await settle(2);
  check("前置：激活期选路在探测里，还没发起连接", h.ensureCalls.length === 0, JSON.stringify(h.ensureCalls));

  const userConnect = h.controller.connectInternal(); // 用户此刻自己点了「连接内部 DSH」
  await settle(2);
  check(
    "用户显式连接自己走了一轮（start:true；不受激活期那次影响）",
    h.ensureCalls.length === 1 && h.ensureCalls[0].start === true && h.ensureCalls[0].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  // 到这一刻为止收到的 `cancelWait` 全是"换目标时作废旧轮次"的记账（用户自己那一下也在内）
  const stopsBeforeLateProbe = h.stopCalls.length;

  h.releaseProbe(); // 迟到的探测结果回来了
  await activation;
  await settle(2);
  check(
    "迟到的自动选路一个字都不改：没有多出第二轮 ensure（连 retarget 都没做）",
    h.ensureCalls.length === 1,
    JSON.stringify(h.ensureCalls),
  );
  check(
    "迟到的自动选路没有把用户那一轮作废（stop 调用数没有增加）",
    h.stopCalls.length === stopsBeforeLateProbe,
    `before=${stopsBeforeLateProbe} after=${h.stopCalls.length}`,
  );
  check("目标仍是用户选的那一个（内部）", h.controller.connectTarget === "internal", String(h.controller.connectTarget));
  check("用户那一轮没有多建客户端（还是只有那一条在飞）", h.clients.length === 0, `clients=${h.clients.length}`);

  // 收场：用户那一轮以「停止连接」结束（避免断言结尾挂着在飞 promise）
  h.controller.stopReconnect();
  h.resolveEnsure(0, INTERNAL_INFO);
  await settle(4);
  await userConnect;
  await settle(2);
}

// ---------- 四、连上之后的失联：按原目标接着接（不重建第二个客户端、绝不拉起） ----------
//
// 用户口径：使用过程中断连，**自动重连要保留**，但只重连原来那条连接——不重新选路、
// 不因为"内部后台这一刻不在"就去 spawn 一套新的。
{
  const h = makeHarness({ supervisorAlive: false });
  const activation = h.controller.autoConnect(true); // 激活期允许拉起（mayStart:true）
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle();
  check("前置：激活期那一次连上了", h.internals.connection === "connected", h.internals.connection);
  check(
    "前置：粘性目标是内部，且「允许启动」还挂在上面",
    h.internals.target?.kind === "internal" && h.internals.target?.mayStart === true,
    JSON.stringify(h.internals.target),
  );

  h.clients[0].emit("disconnected"); // 掉线：连接类，仍可重试
  await settle();
  check(
    "前置：掉线后回到 connecting 且这一轮仍可重试",
    h.internals.connection === "connecting" && h.internals.attempts.retryable,
    `${h.internals.connection} retryable=${h.internals.attempts.retryable}`,
  );

  // 会合状态此刻读不到（守护进程换代 / dsh 正在重启）：管理器报 stopped，但 cause 是 `gone`
  h.controller.onServerStatus({ state: "stopped", detail: "server not running", cause: "gone" } as never);
  await settle();
  check(
    "一般失联不切按钮态：连接条仍停在「连接中」（后台可能马上就回来）",
    h.internals.connection === "connecting",
    h.internals.connection,
  );
  check(
    "一般失联不动重连意图",
    h.internals.attempts.retryable && h.internals.attempts.autoReconnect,
    `retryable=${h.internals.attempts.retryable} autoReconnect=${h.internals.attempts.autoReconnect}`,
  );
  check(
    "……手里那条客户端没有被收掉（它的 ws 自己在退避重连）",
    h.clients[0].disposed === 0,
    `disposed=${h.clients[0].disposed}`,
  );

  h.setSupervisorAlive(false); // 整套后台这一刻不在
  await h.heartbeat();
  await h.heartbeat();
  check(
    "心跳：后台这一刻不在也**一个字都不发起**（绝不 spawn，也不重建第二个客户端）",
    h.ensureCalls.length === 1,
    JSON.stringify(h.ensureCalls),
  );
  check(
    "……客户端仍留在手里（下个心跳再来问）",
    h.clients.length === 1 && h.clients[0].disposed === 0,
    `clients=${h.clients.length} disposed=${h.clients[0].disposed}`,
  );

  h.setSupervisorAlive(true); // 后台回来了
  h.setStatusInfo(INTERNAL_INFO);
  await h.heartbeat();
  check(
    "后台回来、端点没变：仍不重建（让手里那条 ws 自己接回去）",
    h.ensureCalls.length === 1,
    JSON.stringify(h.ensureCalls),
  );

  h.clients[0].emit("connected"); // ws 自己接回来了（生产里由 DshClient 推来）
  await settle(12);
  check("恢复后回到 connected", h.internals.connection === "connected", h.internals.connection);
  h.controller.stopReconnect();
  await settle(2);
}

// ---------- 五、改 dshChat.autoConnect 只改许可，不触发连接 ----------
{
  const h = makeHarness({ supervisorAlive: true });
  h.controller.applyAutoConnect(false);
  h.controller.applyAutoConnect(true);
  await settle(2);
  check(
    "改开关只是把许可交给管理器（setAutoConnect 收到 false、true）",
    h.autoConnectValues.join(",") === "false,true",
    h.autoConnectValues.join(",") || "（一次都没收到）",
  );
  check("改开关**不发起任何连接**（ensure 一次都没有）", h.ensureCalls.length === 0, JSON.stringify(h.ensureCalls));
  check("改开关不打断已有连接（没有 stop 调用）", h.stopCalls.length === 0, JSON.stringify(h.stopCalls));
}

// ---------- 六、ready 早于激活期连接：hint 留着，连接落地后接回历史会话 ----------
//
// 现场顺序：`startup()` 要先异步清完文档锁才发起激活期那次连接，而 webview 的 `ready`
// 更早到。这一刻接不了——但"用户上次开的就是这条会话"仍然有效，不许烧掉 hint。
{
  const h = makeHarness({ supervisorAlive: false, seed: [{ sessionId: HISTORY, blank: false }] });
  h.internals.bindView("v1");
  h.internals.restoreHints.set("v1", { sessionId: HISTORY });

  await h.internals.handle({ type: "ready" }, "v1");
  await settle();
  check(
    "ready 早于激活期连接：这一刻**不消费**恢复 hint（留着等连接落地）",
    h.internals.restoreHints.has("v1"),
    h.internals.restoreHints.has("v1") ? "hint 还留着" : "hint 被烧掉了",
  );
  check("……也没有趁机自己连一次（一次 ensure 都没发起）", h.ensureCalls.length === 0, JSON.stringify(h.ensureCalls));
  check("……窗口也没有被补成空壳", h.internals.viewSessions.get("v1") === undefined, String(h.internals.viewSessions.get("v1")));

  const activation = h.controller.autoConnect(true);
  await settle(2);
  check("激活期连接照常发起（唯一一轮）", h.ensureCalls.length === 1, JSON.stringify(h.ensureCalls));
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle(2);
  h.clients[0].emit("connected"); // 连接落地（生产里由 DshClient 的 ws 状态推来）
  await settle(16);

  check(
    "连接落地后 hint 被消费，并接回**历史**会话",
    h.internals.viewSessions.get("v1") === HISTORY,
    String(h.internals.viewSessions.get("v1")),
  );
  check("hint 已经消费掉了（不再排着队）", !h.internals.restoreHints.has("v1"));
  check(
    "没有被空壳顶掉：服务端没有多出会话（仍只有那条历史会话）",
    h.clients[0].rows.length === 1 && h.clients[0].rows[0].sessionId === HISTORY,
    h.clients[0].rows.map((row) => row.sessionId).join(","),
  );
}

// ---------- 七、已知终结（守护进程亲口告别 stop）：当场收场，不再被旧回调推回连接中 ----------
//
// 这里刻意**不靠探测**下结论：守护进程退场途中，`probeRunning()` 仍可能读到即将消失的会合
// 状态（`supervisorAlive: true`）——按探测判据那一趟就不敢收，此后管理器也不会再报一次
// stopped，旧客户端自己的 ws 退避重连就把连接条永远按在"连接中"。终结信号是结构化的
// （`ServerStatus.cause`），所以这一档是确定的。
{
  const h = makeHarness({ supervisorAlive: false });
  const activation = h.controller.autoConnect(true);
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle();
  check("前置：激活期那一次连上了", h.internals.connection === "connected", h.internals.connection);

  h.controller.onServerStatus({ state: "stopped", detail: "supervisor stop", cause: "stop" } as never);
  await settle(4);
  check(
    "守护进程亲口告别（stop）：立刻收掉连接、回按钮态",
    h.internals.connection === "stopped",
    h.internals.connection,
  );
  check(
    "……重连意图一起关掉（自动重连与重试都不再继续）",
    !h.internals.attempts.retryable && !h.internals.attempts.autoReconnect,
    `retryable=${h.internals.attempts.retryable} autoReconnect=${h.internals.attempts.autoReconnect}`,
  );
  check(
    "……客户端当场 dispose（不由它的 ws 退避重连把界面推回连接中）",
    h.clients[0].disposed === 1,
    `disposed=${h.clients[0].disposed}`,
  );

  h.clients[0].emit("connecting"); // 旧客户端的迟到回调
  await settle(4);
  check(
    "旧客户端的迟到回调写不进状态（轮次判据）：界面仍停在按钮态",
    h.internals.connection === "stopped",
    h.internals.connection,
  );

  h.setSupervisorAlive(true); // 即使这一刻探测仍说后台还在
  await h.heartbeat();
  check(
    "终结之后心跳也不再接回（不给按钮态偷偷续命，也不 spawn）",
    h.ensureCalls.length === 1 && h.internals.connection === "stopped",
    `ensure=${JSON.stringify(h.ensureCalls)} connection=${h.internals.connection}`,
  );

  const again = h.controller.connectInternal(); // 用户随后自己点了「连接内部 DSH」
  await settle(2);
  check(
    "用户随后显式连接照常发起（start:true；终结不是永久封锁）",
    h.ensureCalls.length === 2 && h.ensureCalls[1].start === true && h.ensureCalls[1].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(1, INTERNAL_INFO);
  await again;
  await settle(4);
  check(
    "显式重连真的建起了一条新连接（新客户端，旧的那条不再复用）",
    h.clients.length === 2 && h.internals.connection === "connected",
    `clients=${h.clients.length} connection=${h.internals.connection}`,
  );
  h.controller.stopReconnect();
  await settle(2);
}

// ---------- 八、同一个守护进程重起了 dsh（端点变了）才重建客户端 ----------
{
  const h = makeHarness({ supervisorAlive: false });
  const activation = h.controller.autoConnect(true);
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle();
  h.clients[0].emit("disconnected");
  await settle();

  const moved = { baseUrl: "http://127.0.0.1:41002/", token: "token-from-file", ownership: "self" as const };
  h.setSupervisorAlive(true);
  h.setStatusInfo(moved);
  await h.heartbeat();
  check(
    "端点变了（新端口）：心跳发起新一轮，而且仍是 start:false——只接上，不拉起",
    h.ensureCalls.length === 2 && h.ensureCalls[1].start === false && h.ensureCalls[1].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(1, moved);
  await settle(6);
  check(
    "旧客户端被收掉、另起了第二个（换地址 = 上一条不再作数）",
    h.clients.length === 2 && h.clients[0].disposed === 1,
    `clients=${h.clients.length} disposed=${h.clients[0].disposed}`,
  );
  check("新一轮按新地址落地", h.internals.connection === "connected", h.internals.connection);
  h.controller.stopReconnect();
  await settle(2);
}

// ---------- 九、激活期前的失效停止调用不干扰自动选路；真正的「停止连接」仍让位 ----------
{
  // 甲：没有控制连接时的 stopServer 是纯 no-op，不能把激活期那次自动选路挡掉
  const h = makeHarness({ supervisorAlive: false });
  const requested = await h.controller.stopServer();
  await settle(2);
  check(
    "激活前无控制连接：停止内部 DSH 返回 false 且不记为「用户已选连接」",
    requested === false && h.internals.userChoseConnection === false,
    `requested=${requested} userChose=${h.internals.userChoseConnection}`,
  );
  const activation = h.controller.autoConnect(true);
  await settle(4);
  check(
    "失效停止不影响激活期选路：仍按内部 start:true 发起唯一一轮",
    h.ensureCalls.length === 1 && h.ensureCalls[0].start === true && h.ensureCalls[0].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle(4);
  h.controller.stopReconnect();
  await settle(2);
}
{
  // 乙：停止发生在**探测等待中**（两轴探测要发一次 HTTP，用户就在那一下点了停止）
  const h = makeHarness({ supervisorAlive: false });
  h.holdProbe();
  const activation = h.controller.autoConnect(true);
  await settle(2);
  h.controller.stopReconnect();
  await settle(2);
  h.releaseProbe();
  await activation;
  await settle(4);
  check(
    "探测期间用户点过「停止连接」：迟到的选路让位（0 ensure）",
    h.ensureCalls.length === 0,
    JSON.stringify(h.ensureCalls),
  );
  check("……目标也没被它写下去", h.internals.target === undefined, JSON.stringify(h.internals.target));
}

// ---------- 十、自动补壳在等激活期时用户点「+」：显式请求能把这一轮升档 ----------
{
  const h = makeHarness({ supervisorAlive: false });
  h.setWorkspaceDir(CWD);
  h.internals.bindView("v1");
  h.holdProbe();
  const activation = h.controller.autoConnect(true); // 激活期卡在探测里
  await settle(2);

  const ready = h.internals.handle({ type: "ready" }, "v1"); // 自动补壳：等激活期那次连接
  await settle(4);
  check("前置：自动补壳在等激活期，自己没发起 ensure", h.ensureCalls.length === 0, JSON.stringify(h.ensureCalls));

  const userNew = h.controller.newSession("v1"); // 用户点「+」
  await settle(2);
  check(
    "用户显式新建把在飞的自动补壳**升档**：发出的是 start:true（改前会并进自动的 start:false，按钮就按不动了）",
    h.ensureCalls.length === 1 && h.ensureCalls[0].start === true && h.ensureCalls[0].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  check("……并且记下了「用户动过连接」", h.internals.userChoseConnection, String(h.internals.userChoseConnection));

  h.resolveEnsure(0, INTERNAL_INFO);
  await settle(6);
  h.releaseProbe();
  await activation;
  await userNew;
  await ready;
  await settle(8);
  check(
    "用户的新建落地：窗口绑到一条会话上（不是空等）",
    h.internals.viewSessions.get("v1") !== undefined,
    String(h.internals.viewSessions.get("v1")),
  );
}

// ---------- 十一、恢复在等连接期间用户自己选了：迟到的恢复不许盖掉他 ----------
{
  const OTHER = "session-other";
  const h = makeHarness({
    supervisorAlive: false,
    seed: [
      { sessionId: HISTORY, blank: false },
      { sessionId: OTHER, blank: false },
    ],
  });
  h.setWorkspaceDir(CWD);
  h.internals.bindView("v1");
  h.internals.restoreHints.set("v1", { sessionId: HISTORY });

  h.holdProbe();
  const activation = h.controller.autoConnect(true);
  await settle(2);
  const ready = h.internals.handle({ type: "ready" }, "v1"); // 认领 hint，卡在等激活期连接
  await settle(4);
  check(
    "前置：恢复还在等连接（hint 已认领、还没有落地）",
    !h.internals.restoreHints.has("v1") && h.internals.viewSessions.get("v1") === undefined,
    `hint=${h.internals.restoreHints.has("v1")} view=${String(h.internals.viewSessions.get("v1"))}`,
  );

  const userNew = h.controller.newSession("v1"); // 用户此刻自己点了「+」（显式选择）
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await settle(6);
  h.releaseProbe();
  await activation;
  await ready;
  await userNew;
  await settle(8);

  check(
    "迟到的恢复作废：窗口没有被拉回那条历史会话",
    h.internals.viewSessions.get("v1") !== HISTORY && h.internals.viewSessions.get("v1") !== undefined,
    String(h.internals.viewSessions.get("v1")),
  );
  check("恢复也不再挂在账上（认领已收口）", !h.internals.restoreHints.has("v1"));
}

// ---------- 十二、空启动命令 = 没有内部那一轴：激活期选路连内部那一档都不碰 ----------
//
// 用户 2026-10-19 口径：`dshChat.command` 留空就是在说"我不要内部 DSH"。此时激活期选路
// 要么落到别的轴（桌面端），要么**没有可选项**（一次 ensure 都不发起、落按钮态）——
// 两条都不许拿空命令去连内部或拉起内部。
{
  const withDesktop = makeHarness({ supervisorAlive: false, commandConfigured: false, desktopAttachable: true });
  const activation = withDesktop.controller.autoConnect(true);
  await settle(4);
  check(
    "空命令 + 桌面端可连接 → 选路落到桌面端（它已经在跑，只接上：start:false）",
    withDesktop.ensureCalls.length === 1 &&
      withDesktop.ensureCalls[0].target === "desktop" &&
      withDesktop.ensureCalls[0].start === false,
    JSON.stringify(withDesktop.ensureCalls),
  );
  check(
    "空命令时**没有**任何一轮连内部（那正是拿空命令去 spawn 的来路）",
    withDesktop.ensureCalls.every((call) => call.target !== "internal"),
    JSON.stringify(withDesktop.ensureCalls),
  );
  check(
    "粘性目标粘在桌面端上（不许再自动拉起任何东西）",
    withDesktop.internals.target?.kind === "desktop" && withDesktop.internals.target?.mayStart === false,
    JSON.stringify(withDesktop.internals.target),
  );
  // 让那一轮落地，别把在飞的 ensure 留在外面（否则脚本结尾会报 unsettled top-level await）
  withDesktop.resolveEnsure(0, {
    baseUrl: "http://127.0.0.1:7777/",
    cookie: "desktop-cookie",
    ownership: "desktop",
  });
  await activation;
  await settle(4);

  const nothing = makeHarness({ supervisorAlive: false, commandConfigured: false, desktopAttachable: false });
  await nothing.controller.autoConnect(true);
  await settle(4);
  check(
    "空命令 + 没有别的轴 → 没有可选项：一次 ensure 都不发起",
    nothing.ensureCalls.length === 0,
    JSON.stringify(nothing.ensureCalls),
  );
  check(
    "没有可选项 → 落按钮态且不粘任何目标",
    nothing.internals.connection === "stopped" && nothing.internals.target === undefined,
    `${nothing.internals.connection} / ${JSON.stringify(nothing.internals.target)}`,
  );
}

// ---------- 十三、关掉自动连接后首次新建：选出的桌面端仍是粘性目标，换口只接上 ----------
{
  const h = makeHarness({ commandConfigured: false, desktopAttachable: true });
  h.setWorkspaceDir(CWD);
  h.internals.bindView("v1");
  await h.controller.autoConnect(false);
  const userNew = h.controller.newSession("v1");
  await settle(4);
  check("首次新建选桌面端且允许启动", h.ensureCalls[0]?.target === "desktop" && h.ensureCalls[0]?.start === true, JSON.stringify(h.ensureCalls));
  const desktopInfo = (baseUrl: string, cookie = "desktop-cookie") => ({ baseUrl, cookie, ownership: "desktop" });
  h.resolveEnsure(0, desktopInfo("http://127.0.0.1:7777/"));
  await userNew;
  await settle();
  check("通用入口保存桌面端粘性目标", h.internals.target?.kind === "desktop", JSON.stringify(h.internals.target));
  check("首次连接成功", h.internals.connection === "connected", h.internals.connection);

  h.setDesktopCookie("dsh-desktop-cookie-new-port");
  h.setDesktopUrl("http://127.0.0.1:8888/");
  h.clients[0].emit("disconnected");
  await h.heartbeat();
  check(
    "桌面端换口后心跳重连原目标且禁止启动，新票不写进仍在手里的旧客户端",
    h.ensureCalls.length === 2 && h.ensureCalls[1].target === "desktop" && h.ensureCalls[1].start === false &&
      h.clients[0].sessionCookie === "desktop-cookie" && h.clients[0].cookieUses.join(",") === "desktop-cookie",
    `${JSON.stringify(h.ensureCalls)} cookie=${h.clients[0].sessionCookie}`,
  );
  h.resolveEnsure(1, desktopInfo("http://127.0.0.1:8888/", "dsh-desktop-cookie-new-port"));
  await settle();
  check(
    "旧客户端收掉、新客户端接上新端口并用新票",
    h.clients.length === 2 && h.clients[0].disposed === 1 &&
      h.clients[1].baseUrl === "http://127.0.0.1:8888" && h.clients[1].sessionCookie === "dsh-desktop-cookie-new-port",
    `clients=${h.clients.length} disposed=${h.clients[0].disposed} cookie=${h.clients[1]?.sessionCookie}`,
  );
  check("换口后恢复已连接", h.internals.connection === "connected", h.internals.connection);
  h.controller.dispose();
}

// ---------- 十四、激活期外部探测拿到明确证书错误：直接展示并停下，不再做第二次握手 ----------
{
  let probeExternal: () => Promise<boolean> = async () => {
    throw new DshTlsError("untrusted");
  };
  const h = makeHarness({
    supervisorAlive: false,
    externalUrl: "https://external.example/",
    probeExternal: () => probeExternal(),
  });
  const activation = h.controller.autoConnect(true);
  await activation;
  await settle(4);
  check(
    "激活期外部证书错误：直接落 error + @tlsUntrusted（不二次 ensure 握手）",
    h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsUntrusted" &&
      h.ensureCalls.length === 0 &&
      h.clients.length === 0,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)} / ensure=${JSON.stringify(h.ensureCalls)}`,
  );
  check("激活期外部证书错误：外部探测只做一次、目标粘在外部", h.externalProbeCalls() === 1 && h.internals.target?.kind === "external", `probes=${h.externalProbeCalls()} target=${h.internals.target?.kind}`);
  check("激活期外部证书错误：不自动重试", h.internals.attempts.retryable === false);

  await h.heartbeat();
  check(
    "外部 TLS 错误终态：心跳暂停打不受信端点，也不偷偷重连",
    h.externalProbeCalls() === 1 && h.ensureCalls.length === 0 && h.internals.connection === "error",
    `probes=${h.externalProbeCalls()} ensure=${h.ensureCalls.length}`,
  );

  probeExternal = async () => true; // 证书修好
  const again = h.controller.connectExternal();
  await settle(4);
  check(
    "证书修好后显式重连：重新探测并开一轮外部连接",
    h.externalProbeCalls() > 1 && h.ensureCalls.length === 1 && h.ensureCalls[0].target === "external" && h.ensureCalls[0].start === false,
    `probes=${h.externalProbeCalls()} ensure=${JSON.stringify(h.ensureCalls)}`,
  );
  h.resolveEnsure(0, { baseUrl: "https://external.example/", ownership: "external" });
  await again;
  await settle(4);
  check("证书修好后显式重连落地：回到 connected", h.internals.connection === "connected", h.internals.connection);
  h.controller.stopReconnect();
}

// ---------- 十五、激活期选路：守护进程存活与 TCP 可达独立注入，按真实探测事实选目标 ----------
//
// 把关的是整条生产链：`autoConnect` → `probeFacts` → `chooseTarget` →
// `ensureConnected`。`probeRunning()` 分别交回守护进程存活与端口 TCP 可达，像真管理器
// 那样"守护进程还在，但服务还没起来"只表示 internalRunning，不等于 internalReady：
// 这时桌面端可接就走桌面，接不上就等内部（只接不拉起）；内部 TCP 可达则优先于桌面，
// 外部可达仍排在它们前面。每一档都不允许 `start:true`，重复调用也不能再探一轮或再起一轮。
{
  const EXTERNAL_URL = "https://external.example/";
  type RoutedTarget = "internal" | "external" | "desktop";
  const routedInfo = (target: RoutedTarget): unknown => {
    switch (target) {
      case "internal":
        return INTERNAL_INFO;
      case "external":
        return { baseUrl: EXTERNAL_URL, ownership: "external" };
      case "desktop":
        return { baseUrl: "http://127.0.0.1:7777/", cookie: "desktop-cookie", ownership: "desktop" };
    }
  };

  async function expectActivationRoute(
    label: string,
    options: Parameters<typeof makeHarness>[0],
    expected: RoutedTarget,
  ): Promise<void> {
    const h = makeHarness(options);
    const activation = h.controller.autoConnect(true);
    await settle(4);
    if (options?.externalIsInternal) {
      check(`${label}：不做外部 HTTP 探测，不保留外部状态`,
        h.externalProbeCalls() === 0 && !h.internals.facts.externalConfigured && !h.internals.facts.externalReachable);
    }
    check(
      `${label} → 选 ${expected} 且只接入（start:false）`,
      h.ensureCalls.length === 1 && h.ensureCalls[0]?.target === expected && h.ensureCalls[0]?.start === false,
      JSON.stringify(h.ensureCalls),
    );
    check(
      `${label}：目标粘在 ${expected}，不允许自动拉起`,
      h.internals.target?.kind === expected && h.internals.target?.mayStart === false,
      JSON.stringify(h.internals.target),
    );
    check(
      `${label}：首轮只探测一次、只 ensure 一次`,
      h.probeCalls() === 1 && h.ensureCalls.length === 1,
      `probe=${h.probeCalls()} ensure=${h.ensureCalls.length}`,
    );

    const duplicate = h.controller.autoConnect(true);
    await settle(2);
    check(
      `${label}：重复调用不重新探测、不新增 ensure`,
      h.probeCalls() === 1 && h.ensureCalls.length === 1,
      `probe=${h.probeCalls()} ensure=${JSON.stringify(h.ensureCalls)}`,
    );

    h.resolveEnsure(0, routedInfo(expected));
    await activation;
    await duplicate;
    await settle();
    check(
      `${label}：唯一那轮落地为 connected，且只有一条客户端`,
      h.internals.connection === "connected" && h.clients.length === 1,
      `${h.internals.connection} clients=${h.clients.length}`,
    );
    h.controller.stopReconnect();
    await settle(2);
  }

  await expectActivationRoute(
    "窗口重载：外部 URL 指向正在运行的内部服务",
    {
      externalUrl: INTERNAL_INFO.baseUrl,
      externalIsInternal: true,
      probeExternal: async () => true,
      supervisorAlive: true,
      serverAlive: true,
    },
    "internal",
  );
  await expectActivationRoute(
    "同址但监听者不归本组守护进程管理",
    { externalUrl: INTERNAL_INFO.baseUrl, probeExternal: async () => true, supervisorAlive: true, serverAlive: true },
    "external",
  );
  await expectActivationRoute(
    "外部不可达 + 守护存活但内部 TCP 不通 + 桌面可接",
    {
      externalUrl: EXTERNAL_URL,
      supervisorAlive: true,
      serverAlive: false,
      desktopConfigured: true,
      desktopAttachable: true,
    },
    "desktop",
  );
  await expectActivationRoute(
    "外部不可达 + 守护存活但内部 TCP 不通 + 桌面已配置但不可接 → 等待内部",
    {
      externalUrl: EXTERNAL_URL,
      supervisorAlive: true,
      serverAlive: false,
      desktopConfigured: true,
      desktopAttachable: false,
    },
    "internal",
  );
  await expectActivationRoute(
    "外部不可达 + 守护存活且内部 TCP 可达 + 桌面可接 → 优先内部",
    {
      externalUrl: EXTERNAL_URL,
      supervisorAlive: true,
      serverAlive: true,
      desktopConfigured: true,
      desktopAttachable: true,
    },
    "internal",
  );
  await expectActivationRoute(
    "外部可达 + 守护存活且内部 TCP 可达 + 桌面可接 → 仍优先外部",
    {
      externalUrl: EXTERNAL_URL,
      probeExternal: async () => true,
      supervisorAlive: true,
      serverAlive: true,
      desktopConfigured: true,
      desktopAttachable: true,
    },
    "external",
  );
}

// 关闭自动连接也要按实际归属展示入口，守护进程退出后可重新发现同址外部服务。
{
  const options = {
    externalUrl: INTERNAL_INFO.baseUrl, externalIsInternal: true, supervisorAlive: true, serverAlive: true,
    probeExternal: async () => true,
  };
  const h = makeHarness(options);
  h.internals.facts.externalTlsReason = "untrusted";
  await h.controller.autoConnect(false);
  check("同址已托管：外部入口停用，清除先前的外部证书错误",
    !h.internals.facts.externalConfigured && !h.internals.facts.externalTlsReason && h.externalProbeCalls() === 0);
  void h.controller.connectExternal();
  await settle();
  check("命令面板不能绕过外部停用状态", h.ensureCalls.length === 0 && !h.internals.target);
  h.setExternalIsInternal(false);
  h.setSupervisorAlive(false);
  await h.heartbeat();
  check("其它程序接管端口后恢复外部入口，不自动换目标",
    h.internals.facts.externalConfigured && h.internals.facts.externalReachable && h.externalProbeCalls() === 1 && h.ensureCalls.length === 0);
  h.controller.dispose();
}

// 外部归属与周期探测日志：同一结论只报一次，状态变化才再报。
//
// 报障现场：外部地址由内部 DSH 管理时，5 秒心跳每拍都重复写同一行，把其它日志淹了。
// 归属是状态，不是事件：只有刚检测到由内部管理、或解除管理时才该落日志。
{
  const h = makeHarness({
    externalUrl: INTERNAL_INFO.baseUrl,
    externalIsInternal: true,
    supervisorAlive: true,
    serverAlive: true,
    probeExternal: async () => true,
  });
  const managed = () => h.logs.filter((line) => line.includes("外部地址由本组内部守护进程管理")).length;
  const released = () => h.logs.filter((line) => line.includes("外部地址已不再由本组内部守护进程管理")).length;
  await h.controller.autoConnect(false);
  check("首次探测到外部地址由本组内部管理：写一条日志", managed() === 1 && released() === 0, h.logs.join(" | "));
  for (let beat = 0; beat < 4; beat += 1) await h.heartbeat();
  check("归属不变时心跳不重复写日志", managed() === 1 && released() === 0, `managed=${managed()} released=${released()}`);
  h.setExternalIsInternal(false);
  h.setSupervisorAlive(false);
  h.setServerAlive(false);
  await h.heartbeat();
  check("解除管理：写一条解除日志", managed() === 1 && released() === 1, `managed=${managed()} released=${released()}`);
  for (let beat = 0; beat < 4; beat += 1) await h.heartbeat();
  check("解除后心跳不重复写解除日志", managed() === 1 && released() === 1, `managed=${managed()} released=${released()}`);
  h.setExternalIsInternal(true);
  h.setSupervisorAlive(true);
  h.setServerAlive(true);
  await h.heartbeat();
  check("再次由内部管理：归属变化才再写一条", managed() === 2 && released() === 1, `managed=${managed()} released=${released()}`);
  h.controller.dispose();
}

// 外部探测异常：同一错误每拍心跳只报一次；恢复后再次出现仍会重新报。
{
  let failing = true;
  const h = makeHarness({
    externalUrl: "https://external.example/",
    probeExternal: async () => {
      if (failing) throw new Error("probe boom");
      return true;
    },
  });
  const count = () => h.logs.filter((line) => line.includes("外部地址探测异常（按不可达处理）")).length;
  await h.controller.autoConnect(false);
  for (let beat = 0; beat < 4; beat += 1) await h.heartbeat();
  check("外部探测异常同一错误不重复写", count() === 1, `count=${count()} logs=${h.logs.join(" | ")}`);
  failing = false;
  await h.heartbeat();
  failing = true;
  await h.heartbeat();
  await h.heartbeat();
  check("异常恢复后再次出现重新写，随后重复不再写", count() === 2, `count=${count()} logs=${h.logs.join(" | ")}`);
  h.controller.dispose();
}

// 已连接心跳的探活异常：同一失败不每拍刷日志；恢复后再次失败会重新记。
{
  const h = await connectedExternalHarness("https://external.example/", async () => true);
  const count = () => h.logs.filter((line) => line.includes("心跳连接体检失败（按不可用处理）")).length;
  h.setProbeUrl(async () => { throw new Error("heartbeat boom"); });
  for (let beat = 0; beat < 4; beat += 1) await h.heartbeat();
  check("心跳体检失败同一错误不重复写", count() === 1, `count=${count()} logs=${h.logs.join(" | ")}`);
  h.setProbeUrl(async () => true);
  await h.heartbeat();
  h.setProbeUrl(async () => { throw new Error("heartbeat boom"); });
  await h.heartbeat();
  await h.heartbeat();
  check("心跳恢复后再次失败重新写，随后重复不再写", count() === 2, `count=${count()} logs=${h.logs.join(" | ")}`);
  h.controller.dispose();
  await settle(2);
}

// 桌面端这一拍不计的探活异常也不每拍重报。
{
  const h = await connectedDesktopHarness("dsh-desktop-cookie-answer-check");
  const count = () => h.logs.filter((line) => line.includes("桌面端回应检查异常（这一拍不计）")).length;
  h.setDesktopAttachable(false);
  h.setProbeUrl(async () => { throw new Error("desktop answer boom"); });
  for (let beat = 0; beat < 4; beat += 1) await h.heartbeat();
  check("桌面端回应检查异常同一错误不重复写", count() === 1, `count=${count()} logs=${h.logs.join(" | ")}`);
  h.setProbeUrl(async () => true);
  await h.heartbeat();
  h.setProbeUrl(async () => { throw new Error("desktop answer boom"); });
  await h.heartbeat();
  await h.heartbeat();
  check("桌面端回应恢复后再次异常重新写，随后重复不再写", count() === 2, `count=${count()} logs=${h.logs.join(" | ")}`);
  h.controller.dispose();
  await settle(2);
}

// ---------- 十六、桌面端同端点心跳换票：只原地更新当前客户端的 cookie ----------
// 票临近过期时管理器会重签；已连接 / 断线重连都要把新票装回当前客户端（不重建连接）。
// 迟到探测、换目标（含同地址非桌面客户端）、停止或换端口不许写错，也不许复活停止的连接。

for (const [label, disconnected, oldCookie, newCookie] of [
  ["已连接", false, "dsh-desktop-cookie-issued-connected", "dsh-desktop-cookie-renewed-connected"],
  ["断线重连", true, "dsh-desktop-cookie-issued-retry", "dsh-desktop-cookie-renewed-retry"],
] as const) {
  const h = await connectedDesktopHarness(oldCookie);
  const client = h.clients[0];
  if (disconnected) { client.emit("disconnected"); await settle(12); }
  h.setDesktopCookie(newCookie);
  await h.heartbeat(30);
  const afterFirst = client.cookieUses.join(",");
  await h.heartbeat(30);
  check(
    `${label}桌面端同端点心跳：新票原地装回当前客户端，票没变不重写，票值不入日志`,
    client.sessionCookie === newCookie && afterFirst === `${oldCookie},${newCookie}` && client.cookieUses.length === 2 &&
      !h.logs.some((line) => line.includes(oldCookie) || line.includes(newCookie)),
    `cookie=${client.sessionCookie} uses=${client.cookieUses.join(",")}`,
  );
  check(
    `……${label}不重建、不断开、不新增 ensure`,
    h.clients.length === 1 && client.disposed === 0 && h.ensureCalls.length === 1 && h.internals.client === client &&
      h.internals.connection === (disconnected ? "connecting" : "connected"),
    `connection=${h.internals.connection} disposed=${client.disposed} ensure=${JSON.stringify(h.ensureCalls)}`,
  );
  h.controller.dispose();
  await settle(2);
}

// 桌面端卡死：发现流程失败本身不算数，直接问那个地址也没有回应才计；扩展不拉起、不重连。
{
  const h = await connectedDesktopHarness("dsh-desktop-cookie-unresponsive");
  const unresponsive = () =>
    (h.controller as unknown as { connectionPatch(): { serverUnresponsive?: boolean } }).connectionPatch().serverUnresponsive === true;
  h.setDesktopAttachable(false);
  for (let beat = 0; beat < UNRESPONSIVE_AFTER_MISSES + 1; beat += 1) await h.heartbeat(20);
  check(
    "桌面端发现失败但地址仍有回应：不提示",
    !unresponsive() && h.urlProbes.length > 0 && h.urlProbes.every((probe) => probe === "desktop http://127.0.0.1:7777"),
    JSON.stringify(h.urlProbes),
  );
  h.setUrlAnswering(false);
  h.setDesktopAttachable(true, true);
  await h.heartbeat(20);
  h.setDesktopAttachable(false);
  for (let beat = 1; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat(20);
  check(
    "桌面端缓存的成功不算本拍回应：连续失败到数即提示，不重建、不断开、不拉起",
    unresponsive() && h.internals.connection === "connected" && h.clients.length === 1 && h.clients[0].disposed === 0 && h.ensureCalls.length === 1,
    `connection=${h.internals.connection} ensure=${JSON.stringify(h.ensureCalls)}`,
  );
  h.setDesktopAttachable(true);
  await h.heartbeat(20);
  check("桌面端恢复：提示撤掉", !unresponsive());
  h.controller.dispose();
  await settle(2);
}

// 迟到探测跨到同地址的另一条连接：已连接 / 断线重连都不许写给旧或新的外部客户端。
for (const disconnected of [false, true]) {
  const label = disconnected ? "断线重连" : "已连接";
  const oldCookie = `dsh-desktop-cookie-issued-${disconnected ? "retry" : "connected"}-switch`;
  const renewedCookie = `dsh-desktop-cookie-for-external-${disconnected ? "retry" : "connected"}`;
  // 切换预检要求外部地址可达：这里让匿名探活成功，才能进入真正的切换（旧桌面探测迟到）。
  const h = await connectedDesktopHarness(oldCookie, { externalUrl: "http://127.0.0.1:7777/", probeExternal: async () => true });
  const oldClient = h.clients[0];
  if (disconnected) { oldClient.emit("disconnected"); await settle(12); }
  h.setDesktopCookie(renewedCookie);
  h.holdDesktopProbeAfter(disconnected ? 1 : 0); // 断线第一拍 probeFacts 不卡，卡住分支自己那次探测
  await h.heartbeat(20);
  const held = h.pendingDesktopProbes() === 1 && h.internals.client === oldClient;
  const switching = h.controller.connectExternal();
  await settle(4);
  h.resolveEnsure(1, { baseUrl: "http://127.0.0.1:7777/", ownership: "external" });
  await switching;
  await settle(24);
  const externalClient = h.clients[1];
  h.releaseDesktopProbe();
  await settle(30);
  check(
    `${label}迟到探测不写旧桌面客户端，也不写给切换后同地址的外部客户端；不补发 ensure`,
    held && oldClient.sessionCookie === oldCookie && oldClient.cookieUses.join(",") === oldCookie &&
      externalClient !== undefined && h.internals.client === externalClient && externalClient.sessionCookie === "" &&
      externalClient.cookieUses.length === 0 && h.ensureCalls.length === 2 && h.clients.length === 2 &&
      h.internals.target?.kind === "external",
    `held=${held} old=${oldClient.sessionCookie} external=${externalClient?.sessionCookie} ensure=${JSON.stringify(h.ensureCalls)} target=${h.internals.target?.kind}`,
  );
  h.controller.dispose();
  await settle(2);
}

{
  const oldCookie = "dsh-desktop-cookie-issued-stop";
  const h = await connectedDesktopHarness(oldCookie);
  const client = h.clients[0];
  client.emit("disconnected");
  await settle(12);
  h.setDesktopCookie("dsh-desktop-cookie-after-stop");
  h.holdDesktopProbeAfter(1);
  await h.heartbeat(20);
  const held = h.pendingDesktopProbes() === 1 && h.internals.connection === "connecting";
  h.controller.stopReconnect();
  await settle(12);
  h.releaseDesktopProbe();
  await settle(30);
  check(
    "手动停止后迟到的断线心跳不写旧客户端，也不再 ensure 复活连接",
    held && client.sessionCookie === oldCookie && client.cookieUses.join(",") === oldCookie && client.disposed === 1 &&
      h.ensureCalls.length === 1 && h.internals.connection === "stopped" && h.internals.client === undefined,
    `held=${held} cookie=${client.sessionCookie} ensure=${JSON.stringify(h.ensureCalls)} connection=${h.internals.connection}`,
  );
  h.controller.dispose();
  await settle(2);
}

{
  const oldCookie = "dsh-desktop-cookie-issued-stale";
  const h = await connectedDesktopHarness(oldCookie);
  const oldClient = h.clients[0];
  h.setDesktopCookie("dsh-desktop-cookie-stale-probe");
  h.holdDesktopProbeAfter(0);
  await h.heartbeat(20);
  const held = h.pendingDesktopProbes() === 1;
  const reopening = h.controller.connectDesktop();
  await settle(2);
  h.resolveEnsure(1, { baseUrl: "http://127.0.0.1:7777/", cookie: "dsh-desktop-cookie-latest-reconnect", ownership: "desktop" });
  await reopening;
  await settle(24);
  const newClient = h.clients[1];
  h.releaseDesktopProbe();
  await settle(30);
  check(
    "旧异步心跳不把旧票写给已接管的新桌面客户端，也不补发 ensure",
    held && newClient !== undefined && newClient.sessionCookie === "dsh-desktop-cookie-latest-reconnect" &&
      newClient.cookieUses.join(",") === "dsh-desktop-cookie-latest-reconnect" &&
      oldClient.sessionCookie === oldCookie && oldClient.cookieUses.join(",") === oldCookie &&
      h.ensureCalls.length === 2 && h.clients.length === 2 && h.internals.client === newClient,
    `held=${held} new=${newClient?.sessionCookie} old=${oldClient.sessionCookie} ensure=${JSON.stringify(h.ensureCalls)}`,
  );
  h.controller.dispose();
  await settle(2);
}
// ---------- 十七、F1：配置与归属分离；内部退出、外部接管后不因旧缓存拒连 ----------
{
  const externalReachable = true;
  const h = makeHarness({
    supervisorAlive: true,
    serverAlive: true,
    externalUrl: "http://127.0.0.1:3080/",
    externalIsInternal: true,
    desktopConfigured: true,
    desktopAttachable: true,
    probeExternal: async () => externalReachable,
  });
  const activation = h.controller.autoConnect(true);
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle();
  check(
    "F1 前置：内部占用外部地址时连内部，外部入口停用",
    h.internals.connection === "connected" && h.controller.connectTarget === "internal" && h.internals.facts.externalConfigured === false,
    `connection=${h.internals.connection} target=${h.controller.connectTarget} externalConfigured=${h.internals.facts.externalConfigured}`,
  );
  // 用户显式切到桌面端
  const switching = h.controller.connectDesktop();
  await settle(2);
  h.resolveEnsure(1, { baseUrl: "http://127.0.0.1:7777/", cookie: "desktop-cookie", ownership: "desktop" });
  await switching;
  await settle(20);
  check(
    "F1 前置：已切到桌面端（内部仍占着外部地址）",
    h.controller.connectTarget === "desktop" && h.internals.connection === "connected",
    `target=${h.controller.connectTarget} connection=${h.internals.connection}`,
  );
  // 内部退场、其它外部服务接管原 3080
  h.setSupervisorAlive(false);
  h.setServerAlive(false);
  h.setExternalIsInternal(false);
  const desktopClient = h.internals.client;
  const ensuresBefore = h.ensureCalls.length;
  const hasRefresh = typeof (h.controller as unknown as { refreshControlPanel?: () => Promise<void> }).refreshControlPanel === "function";
  if (hasRefresh) await h.controller.refreshControlPanel();
  await settle(6);
  const state = (h.controller as unknown as { controlPanelState?: { externalIsInternal: boolean; externalReachable: boolean } }).controlPanelState;
  check(
    "F1 打开/刷新面板强制复核归属：内部退出、外部接管后 externalIsInternal=false、外部可达",
    hasRefresh && state?.externalIsInternal === false && state?.externalReachable === true,
    JSON.stringify(state),
  );
  check(
    "F1 刷新只读：不新增 ensure、不改目标、不打断桌面连接",
    h.ensureCalls.length === ensuresBefore && h.controller.connectTarget === "desktop" &&
      h.internals.connection === "connected" && desktopClient !== undefined && desktopClient.disposed === 0 && h.internals.client === desktopClient,
    `ensure=${JSON.stringify(h.ensureCalls)} target=${h.controller.connectTarget} connection=${h.internals.connection}`,
  );
  const connect = h.controller.connectExternal();
  await settle(6);
  check(
    "F1 显式连接外部不再被旧归属缓存拒绝（发出外部 ensure）",
    h.ensureCalls.length === ensuresBefore + 1 && h.ensureCalls[ensuresBefore]?.target === "external",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(ensuresBefore, { baseUrl: "http://127.0.0.1:3080/", ownership: "external" });
  await connect;
  await settle();
  check(
    "F1 外部接管后成功连上外部，实际地址不是配置冒充",
    h.controller.connectTarget === "external" && h.internals.connection === "connected" &&
      (h.controller as unknown as { controlPanelState?: { target?: string; baseUrl?: string } }).controlPanelState?.baseUrl === "http://127.0.0.1:3080",
    `target=${h.controller.connectTarget} connection=${h.internals.connection} state=${JSON.stringify((h.controller as unknown as { controlPanelState?: unknown }).controlPanelState)}`,
  );
  h.controller.dispose();
  await settle(2);
}

// F1b：从未选过目标（autoConnect 关闭、旧事实缓存外部被内部占用）时，显式连接外部也必须先复核归属。
{
  const externalReachable = true;
  const h = makeHarness({
    supervisorAlive: false,
    serverAlive: false,
    externalUrl: "http://127.0.0.1:3080/",
    externalIsInternal: true,
    probeExternal: async () => externalReachable,
  });
  await h.controller.autoConnect(false);
  check("F1b 前置：外部被内部分配占用，外部入口停用", !h.internals.facts.externalConfigured && h.externalProbeCalls() === 0);
  h.setExternalIsInternal(false);
  const connecting = h.controller.connectExternal();
  await settle(6);
  check(
    "F1b 无目标时显式连接外部强制复核归属后发起连接",
    h.ensureCalls.length === 1 && h.ensureCalls[0]?.target === "external",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(0, { baseUrl: "http://127.0.0.1:3080/", ownership: "external" });
  await connecting;
  await settle();
  check("F1b 外部接管后连上外部", h.internals.connection === "connected" && h.controller.connectTarget === "external");
  h.controller.dispose();
  await settle(2);
}

// ---------- 十八、已连接态的「断开本窗口」：只交还本窗，不请求后台停止 ----------
{
  const h = makeHarness({ supervisorAlive: true, serverAlive: true });
  const activation = h.controller.autoConnect(true);
  await settle(2);
  h.resolveEnsure(0, INTERNAL_INFO);
  await activation;
  await settle();
  const client = h.internals.client;
  check("前置：已连接内部", h.internals.connection === "connected" && client !== undefined);
  const stopsBefore = h.stopCalls.length;
  h.controller.stopReconnect();
  await settle(6);
  check(
    "已连接态断开本窗口：收掉当前客户端、回按钮态、置闸不再自动重连，只交还本窗占用",
    h.internals.connection === "stopped" && h.internals.client === undefined && client!.disposed >= 1 &&
      !h.internals.attempts.autoReconnect && !h.internals.attempts.retryable &&
      h.stopCalls.length === stopsBefore + 2 && h.stopCalls[stopsBefore]?.cancelWait === true &&
      h.stopCalls[stopsBefore + 1]?.release === true && h.stopCalls[stopsBefore + 1]?.askSupervisor !== true,
    `connection=${h.internals.connection} disposed=${client?.disposed} auto=${h.internals.attempts.autoReconnect} stops=${JSON.stringify(h.stopCalls)}`,
  );
  check("断开后不新增 ensure、不拉起任何东西", h.ensureCalls.length === 1, JSON.stringify(h.ensureCalls));
  h.controller.dispose();
  await settle(2);
}

// ---------- 十九、并发只读刷新/心跳不取消激活期自动选路 ----------
{
  const gate = deferred();
  let probeCalls = 0;
  const h = makeHarness({
    externalUrl: "http://external.example/",
    probeExternal: async () => {
      probeCalls += 1;
      if (probeCalls === 1) return gate.promise as Promise<boolean>;
      return true;
    },
  });
  const activation = h.controller.autoConnect(true);
  await settle(8);
  const inProbe = probeCalls === 1 && h.ensureCalls.length === 0;
  const refresh = h.controller.refreshControlPanel();
  await h.heartbeat();
  await refresh;
  await settle(2);
  gate.resolve(true);
  await settle(16);
  check(
    "激活选路等待外部探测时并发刷新面板/心跳：只读探测序号推进不再取消自动连接",
    inProbe && h.ensureCalls.length === 1 && h.ensureCalls[0]?.target === "external" && h.controller.connectTarget === "external",
    `inProbe=${inProbe} ensures=${JSON.stringify(h.ensureCalls)} target=${h.controller.connectTarget}`,
  );
  h.resolveEnsure(0, { baseUrl: "http://external.example/", ownership: "external" });
  await activation;
  await settle(4);
  check("并发只读探测后激活期自动连接照常落地", h.internals.connection === "connected", h.internals.connection);
  h.controller.dispose();
  await settle(2);
}

// ---------- 二十、外部同 kind A→B：预检失败保留原连接；预检等待期间停止取消旧意图 ----------
for (const mode of ["precheck-fail", "stop-during-precheck", "dispose-during-precheck"] as const) {
  const A = "http://127.0.0.1:4010/";
  const B = "http://127.0.0.1:4020/";
  const gate = deferred();
  let gated = false;
  let reachable = true;
  const h = await connectedExternalHarness(A, async () => (gated ? (gate.promise as Promise<boolean>) : reachable));
  const original = h.internals.client!;
  h.setExternalUrl(B);
  h.controller.serviceSettingsChanged();
  await settle(10);
  if (mode === "precheck-fail") reachable = false;
  if (mode === "stop-during-precheck") gated = true;
  if (mode === "dispose-during-precheck") gated = true;
  const switching = h.controller.connectExternal();
  await settle(4);
  if (mode === "stop-during-precheck") {
    check("前置：A→B 预检卡在外部探测、尚未发起第二轮 ensure", h.ensureCalls.length === 1, `ensures=${h.ensureCalls.length}`);
    h.controller.stopReconnect();
    await settle(2);
    gate.resolve(true);
  } else if (mode === "dispose-during-precheck") {
    h.controller.dispose();
    gate.resolve(true);
  }
  await switching;
  await settle(12);
  if (mode === "precheck-fail") {
    check(
      "当前外部 A 配置改 B（同 kind）：预检失败只提示并保留原连接",
      h.ensureCalls.length === 1 && h.internals.connection === "connected" && h.internals.client === original && original.disposed === 0 && h.controller.connectTarget === "external",
      `ensures=${h.ensureCalls.length} ${h.internals.connection} disposed=${original.disposed} target=${h.controller.connectTarget}`,
    );
  } else if (mode === "stop-during-precheck") {
    check(
      "A→B 预检等待期间用户停止：旧切换意图不得继续连接 B",
      h.ensureCalls.length === 1 && h.internals.connection === "stopped" && original.disposed === 1 && h.internals.target?.kind === "external",
      `ensures=${JSON.stringify(h.ensureCalls)} ${h.internals.connection} disposed=${original.disposed} target=${h.internals.target?.kind}`,
    );
  } else {
    check(
      "A→B 预检等待期间窗口释放：旧切换意图不再发起连接",
      h.ensureCalls.length === 1 && original.disposed === 1,
      `ensures=${JSON.stringify(h.ensureCalls)} disposed=${original.disposed}`,
    );
  }
  if (mode === "precheck-fail") h.controller.dispose();
  await settle(2);
  setWarningResponder(() => undefined);
}

// ---------- 二十一、任务确认等待期间配置换代：旧切换不得落到新配置/新连接 ----------
{
  const A = "http://127.0.0.1:4010/";
  const B = "http://127.0.0.1:4020/";
  const C = "http://127.0.0.1:4030/";
  const h = await connectedExternalHarness(A, async () => true);
  const original = h.internals.client!;
  h.setExternalUrl(B);
  h.controller.serviceSettingsChanged();
  await settle(10);
  (h.controller as unknown as { pendingSends: Map<string, unknown> }).pendingSends.set("task", {});
  let releaseConfirm: ((value: unknown) => void) | undefined;
  setWarningResponder((call) => {
    if (call.options?.modal === true && call.items.length === 1) {
      return new Promise<unknown>((resolve) => {
        releaseConfirm = resolve;
      });
    }
    return undefined;
  });
  const switching = h.controller.connectExternal();
  await settle(8);
  const waiting = releaseConfirm !== undefined && warningCalls.length >= 1 && h.ensureCalls.length === 1;
  h.setExternalUrl(C);
  h.controller.serviceSettingsChanged();
  releaseConfirm?.(warningCalls[warningCalls.length - 1]?.items[0]);
  await switching;
  await settle(12);
  setWarningResponder(() => undefined);
  check(
    "外部 A→B 有任务等待确认期间配置换代：旧切换不继续，原 A 连接不被收掉",
    waiting && h.ensureCalls.length === 1 && h.internals.connection === "connected" && h.internals.client === original && original.disposed === 0,
    `waiting=${waiting} ensures=${JSON.stringify(h.ensureCalls)} ${h.internals.connection} disposed=${original.disposed}`,
  );
  h.controller.dispose();
  await settle(2);
}

// ---------- 二十二、归属复核等待期间另一切换：旧外部切换不得继续 ----------
{
  const h = makeHarness({ supervisorAlive: true, serverAlive: true, externalUrl: "http://external.example/", desktopConfigured: true, desktopAttachable: true });
  const first = h.controller.connectInternal();
  await settle(3);
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  await settle(16);
  h.holdProbe();
  const externalSwitch = h.controller.connectExternal();
  await settle(3);
  const desktopSwitch = h.controller.connectDesktop();
  await settle(6);
  h.resolveEnsure(1, { baseUrl: "http://127.0.0.1:7777/", cookie: "desktop-cookie", ownership: "desktop" });
  await desktopSwitch;
  await settle(12);
  h.releaseProbe();
  await externalSwitch;
  await settle(12);
  check(
    "外部切换卡在归属复核时用户另切桌面端：旧外部切换不继续、不追加 external ensure",
    h.ensureCalls.length === 2 && h.ensureCalls[1]?.target === "desktop" && h.controller.connectTarget === "desktop" && h.internals.connection === "connected",
    `ensures=${JSON.stringify(h.ensureCalls)} target=${h.controller.connectTarget} ${h.internals.connection}`,
  );
  h.controller.dispose();
  await settle(2);
}

// ---------- 二十三、被动外部重连保留原端点、CA 待生效不体检旧连接、桌面端热改不切新 exe ----------
{
  const A = "http://127.0.0.1:4010/";
  const B = "http://127.0.0.1:4020/";
  const h = makeHarness({ externalUrl: B, supervisorAlive: false });
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.connection = "connecting";
  (h.internals.attempts as unknown as { markRetry(value: boolean): void }).markRetry(true);
  h.setAppliedSettings({ target: "external", baseUrl: A });
  h.controller.serviceSettingsChanged();
  await settle(6);
  await h.heartbeat();
  await settle(6);
  check(
    "配置已从 A 改到 B：未连接且无客户端时被动心跳不自动切到新地址 B",
    h.ensureCalls.length === 0 && h.controller.connectTarget === "external",
    `ensures=${JSON.stringify(h.ensureCalls)} target=${h.controller.connectTarget}`,
  );
  h.setExternalUrl(A);
  h.controller.serviceSettingsChanged();
  await settle(6);
  await h.heartbeat();
  await settle(8);
  check(
    "配置回到原端点 A：被动重连仍只按原端点接上且 start:false 不拉起",
    h.ensureCalls.length === 1 && h.ensureCalls[0]?.target === "external" && h.ensureCalls[0]?.start === false,
    JSON.stringify(h.ensureCalls),
  );
  h.controller.dispose();
  await settle(2);
}

{
  const h = makeHarness({ supervisorAlive: true, serverAlive: true });
  const first = h.controller.connectInternal();
  await settle(3);
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  await settle(20);
  const client = h.internals.client!;
  h.setPendingSettings(["internalCaFile"]);
  h.setAppliedSettings({
    target: "internal",
    baseUrl: INTERNAL_INFO.baseUrl,
    internalCaFile: "/certs/applied-internal-ca.pem",
    trustSystemCertificates: true,
  });
  const seenSecurity: unknown[] = [];
  h.setProbeUrl(async (_url, _target, security) => {
    seenSecurity.push(security);
    // 用新配置（未传旧连接建立时的 CA）体检会模拟成证书终态；用已生效的旧参数才得到"没回应"。
    if ((security as { internalCaFile?: string } | undefined)?.internalCaFile !== "/certs/applied-internal-ca.pem") {
      throw new DshTlsError("untrusted");
    }
    return false;
  });
  for (let beat = 0; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  await settle(8);
  const unresponsive = () =>
    (h.controller as unknown as { connectionPatch(): { serverUnresponsive?: boolean } }).connectionPatch().serverUnresponsive === true;
  check(
    "已连接内部且 CA 待生效：心跳用建立连接时的旧 CA 探测当前端点，不误报 TLS 终态、连续 6 拍无回应照常提示",
    h.internals.connection === "connected" &&
      h.internals.client === client &&
      client.disposed === 0 &&
      h.ensureCalls.length === 1 &&
      seenSecurity.length === UNRESPONSIVE_AFTER_MISSES &&
      seenSecurity.every(
        (security) =>
          (security as { internalCaFile?: string; trustSystemCertificates?: boolean } | undefined)?.internalCaFile ===
            "/certs/applied-internal-ca.pem" &&
          (security as { trustSystemCertificates?: boolean }).trustSystemCertificates === true,
      ) &&
      unresponsive(),
    `${h.internals.connection} disposed=${client.disposed} probes=${JSON.stringify(h.urlProbes)} security=${JSON.stringify(seenSecurity)} unresponsive=${unresponsive()}`,
  );
  h.controller.dispose();
  await settle(2);
}

{
  const h = await connectedDesktopHarness("desktop-cookie");
  const original = h.internals.client!;
  h.setPendingSettings(["desktopExecutable"]);
  h.setDesktopUrl("http://127.0.0.1:8888/");
  h.setDesktopCookie("dsh-desktop-cookie-new-port");
  await h.heartbeat();
  await settle(8);
  check(
    "桌面端可执行文件待生效：已连接心跳不自动切到新端点/新 exe，原连接保留",
    h.ensureCalls.length === 1 && h.internals.connection === "connected" && h.internals.client === original && original.disposed === 0 && original.sessionCookie === "desktop-cookie",
    `ensures=${JSON.stringify(h.ensureCalls)} ${h.internals.connection} disposed=${original.disposed} cookie=${original.sessionCookie}`,
  );
  h.controller.dispose();
  await settle(2);
}

{
  const h = await connectedDesktopHarness("dsh-desktop-cookie-trust-pending");
  const original = h.internals.client!;
  h.setPendingSettings(["trustSystemCertificates"]);
  h.setAppliedSettings({
    target: "desktop",
    baseUrl: "http://127.0.0.1:7777/",
    trustSystemCertificates: true,
  });
  const seenSecurity: unknown[] = [];
  h.setProbeUrl(async (_url, _target, security) => {
    seenSecurity.push(security);
    // 新系统信任（未传旧参数）视为证书终态；旧连接建立时信任系统证书才得到"没回应"。
    if ((security as { trustSystemCertificates?: boolean } | undefined)?.trustSystemCertificates !== true) {
      throw new DshTlsError("untrusted");
    }
    return false;
  });
  h.setDesktopAttachable(false);
  for (let beat = 0; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  await settle(8);
  const unresponsive = () =>
    (h.controller as unknown as { connectionPatch(): { serverUnresponsive?: boolean } }).connectionPatch().serverUnresponsive === true;
  check(
    "已连接桌面端且系统信任待生效：发现不被冻结，原地址 probeUrl 仍传已建立连接的旧安全快照，连续无回应照常提示",
    h.internals.connection === "connected" &&
      h.internals.client === original &&
      original.disposed === 0 &&
      h.ensureCalls.length === 1 &&
      seenSecurity.length === UNRESPONSIVE_AFTER_MISSES &&
      seenSecurity.every((security) => (security as { trustSystemCertificates?: boolean } | undefined)?.trustSystemCertificates === true) &&
      h.urlProbes.length === UNRESPONSIVE_AFTER_MISSES &&
      unresponsive(),
    `${h.internals.connection} disposed=${original.disposed} probes=${JSON.stringify(h.urlProbes)} security=${JSON.stringify(seenSecurity)} unresponsive=${unresponsive()}`,
  );
  // 系统信任持续待生效不冻结桌面发现：可发现新端点时仍按正常主动重连跟随。
  h.setProbeUrl(async () => true);
  h.setDesktopAttachable(true);
  h.setDesktopUrl("http://127.0.0.1:8888/");
  h.setDesktopCookie("dsh-desktop-cookie-trust-pending-new-port");
  const beat = h.heartbeat();
  await settle(8);
  h.resolveEnsure(1, {
    baseUrl: "http://127.0.0.1:8888/",
    cookie: "dsh-desktop-cookie-trust-pending-new-port",
    ownership: "desktop",
  });
  await beat;
  await settle(20);
  const reconnected = h.internals.client;
  check(
    "系统信任持续待生效不冻结桌面端发现：心跳仍跟随新端点重建连接",
    reconnected !== undefined &&
      reconnected !== original &&
      reconnected.baseUrl === "http://127.0.0.1:8888" &&
      reconnected.sessionCookie === "dsh-desktop-cookie-trust-pending-new-port" &&
      h.ensureCalls.length === 2 &&
      h.ensureCalls[1]?.target === "desktop",
    `client=${reconnected?.baseUrl} cookie=${reconnected?.sessionCookie} ensures=${JSON.stringify(h.ensureCalls)}`,
  );
  h.controller.dispose();
  await settle(2);
}

{
  const h = makeHarness({ commandConfigured: false, desktopAttachable: true });
  h.internals.target = { kind: "desktop", mayStart: false };
  h.internals.connection = "connecting";
  (h.internals.attempts as unknown as { markRetry(value: boolean): void }).markRetry(true);
  h.setPendingSettings(["desktopExecutable"]);
  await h.heartbeat();
  await settle(8);
  check(
    "未建立的初次桌面连接不因可执行文件待生效被心跳保护当成已有连接拦下",
    h.ensureCalls.length === 1 && h.ensureCalls[0]?.target === "desktop" && h.ensureCalls[0]?.start === false,
    `ensures=${JSON.stringify(h.ensureCalls)}`,
  );
  h.resolveEnsure(0, { baseUrl: "http://127.0.0.1:7777/", cookie: "dsh-desktop-cookie", ownership: "desktop" });
  await settle(16);
  h.controller.dispose();
  await settle(2);
}

{
  // 已连接桌面端时手动设置外部令牌：只保存凭据，成功保存清掉旧待认证标记，不重连、不打断桌面连接。
  const external = "https://external.example/";
  const h = await connectedDesktopHarness("dsh-desktop-cookie-token", { externalUrl: external });
  const original = h.internals.client!;
  h.internals.needsToken = true;
  (h.internals as unknown as { pendingAuthBaseUrl?: string }).pendingAuthBaseUrl = external;
  (h.internals as unknown as { promptForToken: () => Promise<string | undefined> }).promptForToken = async () => "entered";
  await h.controller.setToken();
  await settle(8);
  check(
    "已连接桌面端时设置令牌成功：清旧待认证标记、不重连、不打断原桌面连接",
    h.internals.needsToken === false &&
      (h.internals as unknown as { pendingAuthBaseUrl?: string }).pendingAuthBaseUrl === undefined &&
      h.ensureCalls.length === 1 &&
      h.internals.connection === "connected" &&
      h.internals.client === original &&
      original.disposed === 0,
    `needsToken=${h.internals.needsToken} ensures=${JSON.stringify(h.ensureCalls)} ${h.internals.connection} disposed=${original.disposed}`,
  );
  h.controller.dispose();
  await settle(2);
}

if (failures > 0) {
  console.error(`\n✗ 自动连接只在扩展启动时做一次：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ 自动连接只在扩展启动时做一次（重复调用只一条链 / 关掉不自动连 / 迟到选路让位 / 用户先停则一次都不连 / 普通断连按原目标接着接、绝不重建与拉起 / 热配置不触发连接 / 已知终结才回按钮态 / 换端点才重建 / ready 早于连接仍能接回历史会话 / 自动补壳不压用户动作 / 迟到的恢复作废 / 空命令时连内部那一档都不碰 / 守护存活与 TCP 可达分别注入时外部、内部、桌面选路优先级正确且只接不拉起 / 桌面端同端点心跳只原地换票、旧探测不写错客户端也不复活停止的连接）全通过",
  );
  assert.ok(true);
}
