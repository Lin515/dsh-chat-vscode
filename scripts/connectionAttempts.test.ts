/**
 * 离线断言：**连接尝试的账本与收场**（`src/dsh/connectionAttempts.ts`）。
 *
 * 为什么是行为断言：这类缺陷从来不会让 typecheck 或别的断言变红——「点了停止过一会儿
 * 又连上了」「停止内部 DSH 把外部那条连接也收掉了」「停止之后心跳又接回来」都只在
 * 真实顺序里显形。所以这里**驱动真的 `ChatController`**（`vscode` 由 stub 顶替），
 * 只把两样东西换成替身：
 *
 * - **客户端**（构造函数的 `createClient` seam）：假客户端记下自己被 dispose 几次、
 *   能手动触发状态回调，于是「收了几次」「迟到的回调有没有写状态」都可断言；
 * - **管理器**（窄的假服务端）：记下 `stop()` 收到哪一档、`ensure()` 什么时候返回，
 *   于是「等待中的停止」「同后台占用有没有被误交还」都可断言。
 *
 * 覆盖的是长期不变量（逐条对着 `connectionAttempts.ts` 的意图表读）：等待中停止不建连接、
 * 换目标只中止等待（占用留着）、**当前客户端**的回调仍更新界面而**旧客户端**的回调一律被拒、
 * 收场不重复 dispose、迟到的完成与**迟到的失败**都不许覆盖/改写新连接、过期轮次不许接管客户端、
 * 过期轮次被放弃时只收它自己那条、外部目标下停内部后台不动本窗口连接、叫停之后心跳不许
 * 自动接回、显式动作能重新接上；模块面另钉终止动作的顺序与「放弃一轮不动不属于它的连接」。
 *
 * 运行：npm test（必须登记到 `esbuild.scripts.mjs` 的 entries，否则静默不跑）
 */
import assert from "node:assert";
import type { DshClient } from "../src/dsh/client";
import type { ConnectionRound } from "../src/dsh/connectionAttempts";
import { jsonSafeFrame, mergeWirePatch } from "../src/shared/wire";
import { UNRESPONSIVE_AFTER_MISSES } from "../src/dsh/serverLiveness";
import { setWarningResponder, warningCalls } from "./vscodeTestStub";

const { ChatController } = await import("../src/dsh/controller");
const { createConnectionAttempts } = await import("../src/dsh/connectionAttempts");
const { DshApiError, DshAuthError, DshLoginUnavailableError } = await import("../src/dsh/client");
const { DshTlsError } = await import("../src/dsh/transport");
const { WaitCancelledError } = await import("../src/dsh/supervisorManager");

// 停止/重启/有任务时切换的模态确认统一在 controller：这里自动点唯一的确认按钮。
// 明文 HTTP 的授权确认有两个以上按钮，不在本文件里，仍由默认取消处理。
setWarningResponder((call) => (call.options?.modal === true && call.items.length === 1 ? call.items[0] : undefined));

type StopCall = { release?: boolean; cancelWait?: boolean; askSupervisor?: boolean };

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 等排下的微任务跑完（替身的 promise 都是立刻 settle 的）。 */
async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function abortError(): Error {
  const error = new Error("authenticate aborted");
  error.name = "AbortError";
  return error;
}

/**
 * 假客户端：**不镜像 `DshClient`**，只在适配处按用到的面接上（`as unknown as DshClient`）。
 *
 * 连接这一路真正会碰到的只有：换 cookie（`authenticate`）、建连（`connect`）、
 * 状态回调、拉目录（`modelCatalog`）、拉会话列表（`listSessions`）、收自己（`dispose`）。
 */
class FakeClient {
  disposed = 0;
  readonly usedCookies: string[] = [];
  /** 非空时 `authenticate` 卡在这道闸上（模拟"换 cookie 要几秒"）。 */
  holdAuth: Promise<void> | undefined;
  /** 换 cookie 迟到失败（模拟"这一轮已经不作数了，auth 才 reject"）。 */
  authFailure: unknown;
  /** 每次 authenticate 收到的取消信号（凭此断言账本把同一轮的信号交给认证与重读重试）。 */
  readonly authSignals: (AbortSignal | undefined)[] = [];
  /** 为真时像真实 DshClient 一样在信号触发后迅速拒绝，而不是等 holdAuth 结束。 */
  honorAbort = false;
  private readonly listeners: ((state: string, error?: unknown) => void)[] = [];

  constructor(readonly baseUrl: string, readonly caFile?: string) {}

  async authenticate(signal?: AbortSignal): Promise<void> {
    this.authSignals.push(signal);
    if (signal?.aborted) throw abortError();
    if (this.holdAuth) {
      if (this.honorAbort && signal) {
        let onAbort: (() => void) | undefined;
        try {
          await Promise.race([
            this.holdAuth,
            new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(abortError());
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          ]);
        } finally {
          if (onAbort) signal.removeEventListener("abort", onAbort);
        }
      } else {
        await this.holdAuth;
      }
    }
    if (this.honorAbort && signal?.aborted) throw abortError();
    if (this.authFailure !== undefined) throw this.authFailure;
  }

  connect(): void {}

  receiveFrame = (): void => {};
  onDidReceiveFrame(listener: () => void): void {
    this.receiveFrame = listener;
  }

  onDidChangeState(listener: (state: string, error?: unknown) => void): void {
    this.listeners.push(listener);
  }

  /** 模拟服务端/传输层推来的状态（含被收掉之后迟到的那些）。 */
  emit(state: string, error?: unknown): void {
    for (const listener of [...this.listeners]) listener(state, error);
  }

  async modelCatalog(): Promise<{ groups: unknown[] }> {
    return { groups: [] };
  }

  async listSessions(): Promise<{ items: unknown[] }> {
    return { items: [] };
  }

  useSessionCookie(cookie: string): void {
    this.usedCookies.push(cookie);
  }

  /** `onConnected` 要开三条流；这里给"开了就完事"的替身句柄。 */
  followControl(): { cancel(): void } {
    return { cancel: () => undefined };
  }

  openStream(): { cancel(): void } {
    return { cancel: () => undefined };
  }

  openEvents(): { cancel(): void } {
    return { cancel: () => undefined };
  }

  async permissionCatalog(): Promise<unknown> {
    return undefined;
  }

  async request(): Promise<unknown> {
    return undefined;
  }

  dispose(): void {
    this.disposed += 1;
  }
}

interface Internals {
  connectionPatch(): { serverUnresponsive?: boolean; internalControlled?: boolean };
  promptForToken: () => Promise<string>;
  needsToken: boolean;
  connection: string;
  connectionDetail: string | undefined;
  client: unknown;
  target: { kind: string; mayStart: boolean; restarting?: boolean } | undefined;
  facts: {
    internalRunning: boolean;
    internalReady: boolean;
    internalConfigured: boolean;
    externalReachable: boolean;
  };
  userChoseConnection: boolean;
  attempts: { autoReconnect: boolean; retryable: boolean; inFlight: unknown };
  teardownStreams: () => void;
}

const INTERNAL_INFO = { baseUrl: "https://127.0.0.1:41001/", token: "start-token", ownership: "self" };
const NEW_INTERNAL_INFO = { baseUrl: "https://127.0.0.1:41002/", token: "restarted-token", ownership: "self" };
const EXTERNAL_INFO = { baseUrl: "https://external.example/", token: undefined, ownership: "external" };

function makeHarness(configure?: (client: FakeClient, token?: string) => void) {
  const clients: FakeClient[] = [];
  const stopCalls: StopCall[] = [];
  const restartCalls: { target?: string }[] = [];
  const ensureCalls: { start?: boolean; target?: string }[] = [];
  const ensures: { resolve: (info: unknown) => void }[] = [];
  let heartbeatHook: (() => void) | undefined;
  let teardowns = 0;
  let nextHold: Promise<void> | undefined;
  let probeUrlImpl: (url: string, target?: string) => Promise<boolean> = async () => true;
  // 显式切换外部前会做可达预检：默认让假外部服务可达，避免换目标用例被预检拦下。
  let probeExternalImpl: () => Promise<boolean> = async () => true;
  let statusInfo: unknown;
  let connected = false;
  let restartImpl: (options: { target?: string }) => Promise<unknown> = async () => undefined;
  let externalProbes = 0;
  let freshTokenImpl: (baseUrl: string) => string | undefined = () => undefined;
  let generation: string | undefined = "g1";
  const probeUrlCalls: { url: string; target?: string }[] = [];
  const secretStore = new Map<string, string>();
  const clientTokens: (string | undefined)[] = [];

  const server = {
    stop: (options: StopCall = {}) => {
      stopCalls.push({ ...options });
      // 管理器的 release 会断开占用，askSupervisor 会关掉这条控制连接；
      // cancelWait 只叫醒等待，不动连接（快照的 connected 保持原样）。
      if (options.askSupervisor === true || options.release === true) connected = false;
      return Promise.resolve(options.askSupervisor === true);
    },
    ensure: (options: { start?: boolean; target?: string }) => {
      ensureCalls.push({ ...options });
      const gate = deferred<unknown>();
      ensures.push({ resolve: gate.resolve });
      return gate.promise;
    },
    probeRunning: async () => ({ supervisorAlive: true, serverAlive: true }),
    probeExternal: async () => {
      externalProbes += 1;
      return probeExternalImpl();
    },
    probeUrl: (url: string, target?: string) => {
      probeUrlCalls.push({ url, target });
      return probeUrlImpl(url, target);
    },
    internalCaFile: "/certs/internal-ca.pem",
    externalCaFile: "/certs/external-ca.pem",
    snapshot: () => ({
      target: undefined,
      status: statusInfo ? { state: "ready", info: statusInfo } : { state: "stopped" },
      connected,
      startAllowed: true,
      stoppedByUser: false,
      detachedByUser: false,
      stopping: false,
      remembered: false,
      externalUrl: undefined,
      commandConfigured: true,
      generation,
    }),
    onHeartbeat: (hook: () => void) => {
      heartbeatHook = hook;
    },
    externalUrl: "https://external.example/",
    commandConfigured: true,
    get generation() {
      return generation;
    },
    activeBaseUrl: undefined as string | undefined,
    freshToken: (baseUrl: string) => freshTokenImpl(baseUrl),
    setAutoConnect: () => undefined,
    restart: (options: { target?: string } = {}) => {
      restartCalls.push({ ...options });
      return restartImpl(options);
    },
    dispose: () => undefined,
  };

  const memento = () => {
    const map = new Map<string, unknown>();
    return {
      get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
      keys: () => [...map.keys()],
      update: async (key: string, value: unknown) => {
        if (value === undefined) map.delete(key);
        else map.set(key, value);
      },
    };
  };

  const controller = new ChatController(
    server as never,
    () => undefined,
    memento() as never,
    memento() as never,
    {
      delete: async (key: string) => {
        secretStore.delete(key);
      },
      get: async (key: string) => secretStore.get(key),
      store: async (key: string, value: string) => {
        secretStore.set(key, value);
      },
    } as never,
    (baseUrl: string, token?: string, caFile?: string) => {
      const client = new FakeClient(baseUrl, caFile);
      client.holdAuth = nextHold;
      configure?.(client, token);
      clientTokens.push(token);
      clients.push(client);
      return client as unknown as DshClient;
    },
  );
  const internals = controller as unknown as Internals;
  // 收跟随流的次数：模块经 `teardownFollows` 回调到控制器的这个方法（实例属性优先）
  const realTeardown = internals.teardownStreams.bind(controller);
  internals.teardownStreams = () => {
    teardowns += 1;
    realTeardown();
  };

  return {
    controller,
    internals,
    clients,
    stopCalls,
    restartCalls,
    ensureCalls,
    /** 让下一个建出来的客户端卡在换 cookie 上。 */
    holdNextAuth: (hold: Promise<void>) => {
      nextHold = hold;
    },
    resolveEnsure: (index: number, info: unknown) => {
      const ownership = (info as { ownership?: unknown } | undefined)?.ownership;
      // 真实管理器的内部 ensure 会建立 supervisor 控制连接；外部 / 桌面端不持有内部连接。
      connected = ownership === "self" || ownership === "peer";
      ensures[index].resolve(info);
    },
    setConnected(value: boolean) {
      connected = value;
    },
    setCommandConfigured(value: boolean) {
      server.commandConfigured = value;
    },
    setRestart(fn: (options: { target?: string }) => Promise<unknown>) {
      restartImpl = fn;
    },
    setFreshToken(fn: (baseUrl: string) => string | undefined) {
      freshTokenImpl = fn;
    },
    setGeneration(value: string | undefined) {
      generation = value;
    },
    /** 给已连接心跳摆好端点与探测结果。 */
    setConnectedEndpoint(url: string, ownership: "self" | "peer" | "external" = "self") {
      server.activeBaseUrl = url;
      statusInfo = { baseUrl: url, token: "start-token", ownership };
    },
    /** 模拟守护进程退场后管理器清掉端点快照：status.info 与派生出的 activeBaseUrl 一起缺失。 */
    clearEndpointSnapshot() {
      server.activeBaseUrl = undefined;
      statusInfo = undefined;
    },
    setProbeUrl(fn: (url: string, target?: string) => Promise<boolean>) {
      probeUrlImpl = fn;
    },
    setProbeExternal(fn: () => Promise<boolean>) {
      probeExternalImpl = fn;
    },
    secrets: secretStore,
    tokens: clientTokens,
    externalProbes: () => externalProbes,
    probeUrlCalls,
    heartbeat: async () => {
      heartbeatHook?.();
      await flush();
    },
    teardowns: () => teardowns,
  };
}

type Harness = ReturnType<typeof makeHarness>;
type Surface = "modelCatalog" | "listSessions";
const SURFACES: readonly Surface[] = ["modelCatalog", "listSessions"];

function stubSurface(client: FakeClient, surface: Surface, handler: () => Promise<unknown>): void {
  (client as unknown as Record<Surface, () => Promise<unknown>>)[surface] = handler;
}

function stateOf(h: Harness): string {
  return `${h.internals.connection} / ${String(h.internals.connectionDetail)}`;
}

/** 交还占用的那次 stop 不能同时 cancelWait：管理器会先按取消等待返回，不释放占用。 */
function releasesOccupancy(h: Harness): boolean {
  return h.stopCalls.some((call) => call.release === true && call.cancelWait !== true);
}

function asksSupervisorToStop(h: Harness): boolean {
  return h.stopCalls.some((call) => call.askSupervisor === true);
}

/** 证书终态：错误态、客户端收场、交还占用、无自动重试，心跳后仍保持。 */
async function verifyTlsTerminal(h: Harness, label: string, detail: string, client: FakeClient): Promise<void> {
  check(
    `${label}：保留 error/${detail}、收掉当前客户端、关自动重试且不落 connected`,
    h.internals.connection === "error" &&
      h.internals.connectionDetail === detail &&
      h.internals.client === undefined &&
      client.disposed === 1 &&
      h.internals.attempts.retryable === false,
    `${stateOf(h)} / client=${h.internals.client === undefined ? "none" : "kept"} / disposed=${client.disposed} retryable=${h.internals.attempts.retryable}`,
  );
  check(
    `${label}：交还 supervisor 占用（release 不同时带 cancelWait），不 askSupervisor`,
    releasesOccupancy(h) && !asksSupervisorToStop(h),
    JSON.stringify(h.stopCalls),
  );
  await h.heartbeat();
  check(
    `${label}：心跳保持错误、不自动重试`,
    h.internals.connection === "error" &&
      h.internals.connectionDetail === detail &&
      h.ensureCalls.length === 1,
    `${stateOf(h)} / ensure=${h.ensureCalls.length}`,
  );
}

// 外部登录 503：原地址心跳重试不再弹框；停止或地址变更后不转交输入过的令牌。
for (const mode of ["retry", "stop", "change"]) {
  const tokens: (string | undefined)[] = [];
  const h = makeHarness((client, token) => {
    tokens.push(token);
    if (tokens.length === 1) client.listSessions = async () => { throw new DshAuthError("需要登录"); };
    if (tokens.length === 2) client.authFailure = new DshLoginUnavailableError();
  });
  let prompts = 0;
  h.internals.promptForToken = async () => { prompts++; return "entered"; };
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await first;
  assert.strictEqual(h.internals.connection, "connecting");
  assert.strictEqual(h.internals.attempts.retryable, true);
  assert.strictEqual(h.internals.needsToken, false);
  assert.strictEqual(h.clients[1].disposed, 1);
  if (mode === "stop") h.controller.stopReconnect();
  const next = mode === "stop" ? h.controller.connectExternal() : h.controller.ensureConnected({ start: false });
  await flush();
  h.resolveEnsure(1, mode === "change" ? { ...EXTERNAL_INFO, baseUrl: "https://another.example/" } : EXTERNAL_INFO);
  await next;
  assert.deepStrictEqual(tokens, [undefined, "entered", mode === "retry" ? "entered" : undefined]);
  assert.strictEqual(prompts, 1);
  assert.strictEqual(h.internals.connection, "connected");
}

// ---------- 1. 等待中的停止：这一轮不再建连接，界面回按钮态 ----------
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  check("前置：还没建客户端（这一轮还在等后台就绪）", h.clients.length === 0, `clients=${h.clients.length}`);

  h.controller.stopReconnect();
  check(
    "等待中停止：收场落到管理器上（cancelWait 让位 + release 交还占用且不同时带 cancelWait）",
    h.stopCalls.some((call) => call.cancelWait === true) && releasesOccupancy(h),
    JSON.stringify(h.stopCalls),
  );
  check(
    "等待中停止：不请守护进程收场（进程一个都不动）",
    !asksSupervisorToStop(h),
    JSON.stringify(h.stopCalls),
  );

  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  check("迟到的那一轮不再建客户端（作废在途轮生效）", h.clients.length === 0, `clients=${h.clients.length}`);
  check("界面停在按钮态，不被迟到的完成改回连接中", h.internals.connection === "stopped", h.internals.connection);
  check("自动路径的闸关着（心跳不许接回）", h.internals.attempts.autoReconnect === false);
}

// ---------- 2. 换目标：同一个后台的占用必须留着，旧客户端一次收干净 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const owned = h.clients[0];
  check("前置：连上内部后台", h.internals.connection === "connected" && h.internals.client === owned);

  const second = h.controller.connectExternal();
  await flush();
  check("换目标把上一条连接收干净（dispose 恰好一次）", owned.disposed === 1, `disposed=${owned.disposed}`);
  check(
    "换目标只中止在途等待，**不交还占用**（马上要接上的可能是同一个后台）",
    h.stopCalls.some((call) => call.cancelWait === true && call.release !== true) &&
      !h.stopCalls.some((call) => call.release === true),
    JSON.stringify(h.stopCalls),
  );

  h.resolveEnsure(1, EXTERNAL_INFO);
  await second;
  const external = h.clients[1];
  check(
    "新目标接上后界面是就绪、连接主体换成新客户端",
    h.internals.connection === "connected" && h.internals.client === external,
  );

  // 被换掉的那个客户端自己也带无限重连：它迟到的回调不许写任何全局状态
  owned.emit("disconnected");
  owned.emit("connecting");
  check(
    "旧客户端的迟到回调不许写状态（连接主体与界面都不动）",
    h.internals.connection === "connected" && h.internals.client === external,
    `${h.internals.connection} / ${h.internals.client === external ? "new" : "old"}`,
  );
}

// ---------- 3. 目标是外部时，「停止内部 DSH」是纯 no-op：不发请求、不动任何东西 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const second = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(1, EXTERNAL_INFO);
  await second;
  const external = h.clients[1];
  const teardownsBefore = h.teardowns();
  const stopsBefore = h.stopCalls.length;
  const ensureBefore = h.ensureCalls.length;
  const targetBefore = h.internals.target;

  const requested = await h.controller.stopServer();

  check(
    "非内部目标停止：返回 false，不向管理器发任何停止请求（不再为外部目标转发）",
    requested === false && h.stopCalls.length === stopsBefore,
    `requested=${requested} stops=${JSON.stringify(h.stopCalls.slice(stopsBefore))}`,
  );
  check(
    "非内部目标停止：不补连接、不改等待或目标",
    h.ensureCalls.length === ensureBefore && h.internals.target === targetBefore,
    `ensure=${h.ensureCalls.length} target=${JSON.stringify(h.internals.target)}`,
  );
  check("外部目标下不收本窗口的客户端", external.disposed === 0, `disposed=${external.disposed}`);
  check("外部目标下不收跟随流", h.teardowns() === teardownsBefore, `teardowns=${h.teardowns() - teardownsBefore}`);
  check("外部目标下界面不被拉回按钮态", h.internals.connection === "connected", h.internals.connection);
  check("外部目标下连接主体不变", h.internals.client === external);
  check("外部目标下也不关自动路径的闸（外部那条连接照旧自己重连）", h.internals.attempts.autoReconnect === true);
}

// ---------- 4. 停止之后：迟到的完成不接上，心跳也不许自动接回 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const owned = h.clients[0];

  const pending = h.controller.connectExternal();
  await flush();
  h.controller.stopReconnect();
  check("停止连接：交还占用（release 那一档，且不同时带 cancelWait）", releasesOccupancy(h), JSON.stringify(h.stopCalls));

  const ensureBefore = h.ensureCalls.length;
  await h.heartbeat();
  check(
    "停止之后心跳不许自动接回（不再 ensure 一轮）",
    h.ensureCalls.length === ensureBefore,
    `ensure=${h.ensureCalls.length - ensureBefore}`,
  );

  h.resolveEnsure(1, EXTERNAL_INFO);
  await pending;
  check("迟到的完成不建新连接", h.clients.length === 1, `clients=${h.clients.length}`);
  check("迟到的完成不改界面（停在按钮态）", h.internals.connection === "stopped", h.internals.connection);
  check("停止连接收掉了手里的客户端", owned.disposed === 1, `disposed=${owned.disposed}`);
}

// ---------- 5. 显式动作重新接上：闸重开、新客户端被接管 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  // 「停止连接」只在"连接中"那一档可点：先换一次目标把界面带回连接中
  const pending = h.controller.connectExternal();
  await flush();
  h.controller.stopReconnect();
  check("前置：叫停之后闸是关的", h.internals.attempts.autoReconnect === false);
  h.resolveEnsure(1, EXTERNAL_INFO);
  await pending;

  const again = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(2, INTERNAL_INFO);
  await again;
  const fresh = h.clients[h.clients.length - 1];
  check("显式动作重开自动路径的闸（用户要后台时不该被配置挡住）", h.internals.attempts.autoReconnect === true);
  check("显式动作接上并接管新客户端", h.internals.connection === "connected" && h.internals.client === fresh);
  check("新客户端没有被误收", fresh.disposed === 0, `disposed=${fresh.disposed}`);
}

// ---------- 6. 收场之后迟到的客户端：恰好收一次，不接管 ----------
{
  const h = makeHarness();
  const gate = deferred<void>();
  h.holdNextAuth(gate.promise);
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await flush();
  check(
    "前置：客户端已经建出来但还没接管（卡在换 cookie）",
    h.clients.length === 1 && h.internals.client === undefined,
    `clients=${h.clients.length}`,
  );

  h.controller.stopReconnect();
  gate.resolve();
  // 作废会立即结算旧轮的 finished；旧 body 的回收仍在它自己的异步尾巴里完成。
  await flush();
  await round;
  check("迟到的客户端恰好收一次（不 double dispose）", h.clients[0].disposed === 1, `disposed=${h.clients[0].disposed}`);
  check("迟到的客户端不被接管", h.internals.client === undefined);
  check("界面停在按钮态", h.internals.connection === "stopped", h.internals.connection);
}

// ---------- 7. 旧轮迟到 + 新目标补跑：旧轮不许覆盖新连接 ----------
{
  const h = makeHarness();
  const gate = deferred<void>();
  h.holdNextAuth(gate.promise);
  const stale = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await flush();
  check("前置：旧轮的客户端还没接管", h.clients.length === 1 && h.internals.client === undefined);

  h.controller.stopReconnect();
  const next = h.controller.connectExternal();
  await flush();
  gate.resolve();
  await flush();
  check(
    "旧轮结束后补跑一轮新目标（并发合并等的是旧轮结束，不是同时起两个客户端）",
    h.ensureCalls.length === 2 && h.ensureCalls[1].target === "external",
    JSON.stringify(h.ensureCalls),
  );

  h.resolveEnsure(1, EXTERNAL_INFO);
  await next;
  const fresh = h.clients[1];
  check("新轮接上并接管新客户端", h.internals.connection === "connected" && h.internals.client === fresh);
  check(
    "旧轮只收掉它自己那条（不 double dispose、不动新客户端）",
    h.clients[0].disposed === 1 && fresh.disposed === 0,
    `stale=${h.clients[0].disposed} fresh=${fresh.disposed}`,
  );
}

// ---------- 8. 模块面：终止动作的顺序是定死的 ----------
{
  const order: string[] = [];
  const client = new FakeClient("http://order.example/");
  client.dispose = () => {
    order.push("dispose");
  };
  let slot: unknown = client;
  const attempts = createConnectionAttempts({
    stop: async (options = {}) => {
      order.push(options.cancelWait ? "cancelWait" : "stop");
      return false;
    },
    teardownFollows: () => order.push("teardown"),
    markStopped: () => order.push("markStopped"),
    clientSlot: {
      get: () => slot as DshClient | undefined,
      set: (value) => {
        slot = value;
      },
    },
    createClient: () => {
      throw new Error("这一组不建客户端");
    },
    log: () => undefined,
  });

  await attempts.run({ target: "internal", mayStart: true }, async (round) => {
    round.adopt(client as unknown as DshClient);
  });
  order.length = 0;
  attempts.retarget();
  check(
    "终止顺序：作废在途轮 → 中止等待 → 收跟随流 → 收客户端",
    order.join(",") === "cancelWait,teardown,dispose",
    order.join(","),
  );
  check("终止之后账本里没有连接了（不会二次 dispose）", slot === undefined);
}

// ---------- 9. 模块面：放弃一轮不动不属于它的连接 ----------
{
  const stopCalls: StopCall[] = [];
  let teardowns = 0;
  const foreign = new FakeClient("http://foreign.example/");
  let slot: unknown = foreign;
  const attempts = createConnectionAttempts({
    stop: async (options = {}) => {
      stopCalls.push({ ...options });
      return false;
    },
    teardownFollows: () => {
      teardowns += 1;
    },
    markStopped: () => undefined,
    clientSlot: {
      get: () => slot as DshClient | undefined,
      set: (value) => {
        slot = value;
      },
    },
    createClient: () => {
      throw new Error("这一组不建客户端");
    },
    log: () => undefined,
  });

  let round: ConnectionRound | undefined;
  await attempts.run({ target: "internal", mayStart: false }, async (current) => {
    round = current;
  });
  attempts.abandon(round as ConnectionRound);

  check("放弃一轮：不碰账本里那条不属于它的连接", foreign.disposed === 0, `disposed=${foreign.disposed}`);
  check("放弃一轮：它什么都没建起来，就不收跟随流", teardowns === 0, `teardowns=${teardowns}`);
  check(
    "放弃一轮：仍然幂等地再交还一次占用（叫停之后那一轮可能已经把连接建起来了）",
    stopCalls.some((call) => call.release === true && call.cancelWait !== true),
    JSON.stringify(stopCalls),
  );
  check("放弃一轮：这一轮已经结束", attempts.inFlight === undefined);
}

// ---------- 13. 旧轮的**失败**迟到：不许把已经不作数的失败当成当前错误 ----------
{
  const h = makeHarness();
  const gate = deferred<void>();
  h.holdNextAuth(gate.promise);
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await flush();
  const stale = h.clients[0];
  stale.authFailure = new DshAuthError("换 cookie 迟到失败");
  check("前置：客户端已经建出来但还没接管（卡在换 cookie）", h.clients.length === 1 && h.internals.client === undefined);

  h.controller.stopReconnect();
  gate.resolve();
  await flush();
  await round;

  check("旧轮的迟到失败不改界面（停在按钮态，不进错误档）", h.internals.connection === "stopped", h.internals.connection);
  check("旧轮的迟到失败不写错误详情", h.internals.connectionDetail === undefined, String(h.internals.connectionDetail));
  check("旧轮的迟到失败不复活自动重试", h.internals.attempts.retryable === false);
  check("旧轮的那条客户端仍被收掉（不泄漏）", stale.disposed === 1, `disposed=${stale.disposed}`);
}

// ---------- 14. 连接正常结束后：**当前**客户端的后续状态回调仍要更新界面 ----------
//
// 这一条是"作废判据"的**正例**：只钉"旧回调被拒"的话，把判据写成"永远为假"也能全绿
// ——那正是这套守卫最容易退化的方向（掉线/恢复不再更新界面，而所有负例测试照样过）。
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  const owned = h.clients[0];
  check("前置：连上内部后台", h.internals.connection === "connected" && h.internals.client === owned);

  owned.emit("disconnected");
  check(
    "当前客户端掉线：界面跟着更新（连接中 + 掉线原因）",
    h.internals.connection === "connecting" && h.internals.connectionDetail === "@connectionLost",
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );

  owned.emit("connecting");
  check("当前客户端重连中：界面仍是连接中", h.internals.connection === "connecting", h.internals.connection);

  owned.emit("connected");
  check("当前客户端恢复：界面推回就绪", h.internals.connection === "connected", h.internals.connection);
  check("恢复不建第二个客户端、也不换连接主体", h.clients.length === 1 && h.internals.client === owned);
}

// ---------- 15. 换目标之后：**旧**客户端的回调仍然一律被拒 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const owned = h.clients[0];

  const second = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(1, EXTERNAL_INFO);
  await second;
  const external = h.clients[1];
  check("前置：已经连上外部", h.internals.connection === "connected" && h.internals.client === external);

  owned.emit("disconnected");
  check(
    "旧客户端迟到的掉线不改界面、不改重试闸",
    h.internals.connection === "connected" && h.internals.connectionDetail === undefined,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  owned.emit("connected");
  check("旧客户端迟到的恢复也不改界面", h.internals.connection === "connected" && h.internals.client === external);
}

/**
 * 模块面的最小台架：只记「谁被收了几次」「收了几次跟随流」「界面被拉回按钮态几次」
 * 「管理器收到哪些档」。用来钉那些**只有调用顺序错了才显形**的不变量。
 */
function moduleHarness() {
  const disposed: string[] = [];
  const stops: StopCall[] = [];
  let teardowns = 0;
  let stoppedMarks = 0;
  let slot: DshClient | undefined;
  const client = (name: string): DshClient => {
    const fake = new FakeClient(name);
    fake.dispose = () => {
      disposed.push(name);
    };
    return fake as unknown as DshClient;
  };
  const attempts = createConnectionAttempts({
    stop: async (options = {}) => {
      stops.push({ ...options });
      return false;
    },
    teardownFollows: () => {
      teardowns += 1;
    },
    markStopped: () => {
      stoppedMarks += 1;
    },
    clientSlot: {
      get: () => slot,
      set: (value) => {
        slot = value;
      },
    },
    createClient: () => {
      throw new Error("这一组不建客户端");
    },
    log: () => undefined,
  });
  return {
    attempts,
    client,
    count: (name: string) => disposed.filter((item) => item === name).length,
    stops,
    teardowns: () => teardowns,
    stoppedMarks: () => stoppedMarks,
    slot: () => slot,
  };
}

// ---------- 10. 模块面：收过的客户端不再收第二次（幂等） ----------
{
  const h = moduleHarness();
  const old = h.client("old");
  let round: ConnectionRound | undefined;
  await h.attempts.run({ target: "internal", mayStart: true }, async (current) => {
    round = current;
    current.adopt(old);
  });

  h.attempts.retarget();
  check("终止把账本里那条收掉（一次）", h.count("old") === 1 && h.slot() === undefined, `disposed=${h.count("old")}`);

  round?.discard(old);
  round?.discard();
  check("已结束的轮次再收同一个客户端是幂等的（总共只 dispose 一次）", h.count("old") === 1, `disposed=${h.count("old")}`);

  // 窗口释放走两遍（模块卸载与控制器 dispose 都调）也必须幂等
  const release = moduleHarness();
  const only = release.client("only");
  await release.attempts.run({ target: "internal", mayStart: true }, async (current) => {
    current.adopt(only);
  });
  release.attempts.dispose();
  release.attempts.dispose();
  check(
    "重复的窗口释放也幂等（客户端与跟随流各只收一次）",
    release.count("only") === 1 && release.teardowns() === 1,
    `disposed=${release.count("only")} teardowns=${release.teardowns()}`,
  );
}

// ---------- 11. 模块面：过期轮次不许接管客户端（不许覆盖账本里那条） ----------
{
  const h = moduleHarness();
  const current = h.client("current");
  const incoming = h.client("incoming");
  const gate = deferred<void>();
  let stale: ConnectionRound | undefined;
  const running = h.attempts.run({ target: "internal", mayStart: true }, async (round) => {
    stale = round;
    await gate.promise;
  });
  // 换目标：旧轮作废（它还没接管任何东西），新轮接管当前连接
  h.attempts.retarget();
  await h.attempts.run({ target: "external", mayStart: false }, async (round) => {
    round.adopt(current);
  });
  check("前置：账本里是新一轮接管的连接", h.slot() === current);

  const accepted = stale?.adopt(incoming);
  check("过期轮次的接管被拒绝（返回 false）", accepted === false, `accepted=${String(accepted)}`);
  check("它拿来的那条只被收掉", h.count("incoming") === 1, `disposed=${h.count("incoming")}`);
  check("账本里那条不动（当前连接没被换、也没被收）", h.slot() === current && h.count("current") === 0);
  gate.resolve();
  await running;
}

// ---------- 12. 模块面：过期轮次被放弃时不许撕新连接 ----------
{
  const h = moduleHarness();
  const old = h.client("old");
  const fresh = h.client("fresh");
  let oldRound: ConnectionRound | undefined;
  await h.attempts.run({ target: "internal", mayStart: true }, async (round) => {
    oldRound = round;
    round.adopt(old);
  });
  h.attempts.retarget();

  let newRound: ConnectionRound | undefined;
  await h.attempts.run({ target: "external", mayStart: false }, async (round) => {
    newRound = round;
    round.adopt(fresh);
  });
  check("前置：新轮已经接管新客户端", h.slot() === fresh);

  const stopsBefore = h.stops.length;
  const teardownsBefore = h.teardowns();
  h.attempts.abandon(oldRound as ConnectionRound);

  check("过期轮次被放弃：不动新客户端", h.count("fresh") === 0 && h.slot() === fresh, `fresh=${h.count("fresh")}`);
  check("过期轮次被放弃：不收新轮的跟随流", h.teardowns() === teardownsBefore, `teardowns=${h.teardowns() - teardownsBefore}`);
  check(
    "过期轮次被放弃：不交还当前占用（不给管理器发 release）",
    h.stops.length === stopsBefore,
    JSON.stringify(h.stops.slice(stopsBefore)),
  );
  check("过期轮次被放弃：不把界面拉回按钮态", h.stoppedMarks() === 0, `marks=${h.stoppedMarks()}`);
  check("过期轮次被放弃：只收掉它自己那条旧客户端（不重复 dispose）", h.count("old") === 1, `old=${h.count("old")}`);
  void newRound;
}

// ---------- 13. 证书错误（WSS 回调）：进错误按钮态、停自动重试、旧回调不覆盖、显式能重连 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const client = h.clients[0];
  check(
    "前置：内部客户端已连上，且拿到 manager.internalCaFile",
    h.internals.connection === "connected" && client.caFile === "/certs/internal-ca.pem",
    `caFile=${String(client.caFile)}`,
  );

  client.emit("disconnected", new DshTlsError("untrusted"));
  check(
    "WSS 证书失败：进入 error 按钮态并给出对应 @tls 标记",
    h.internals.connection === "error" && h.internals.connectionDetail === "@tlsUntrusted",
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  check("证书失败：关自动重试意图", h.internals.attempts.retryable === false);
  check("证书失败：当前客户端被收掉（不留下它继续退避重连）", client.disposed === 1, `disposed=${client.disposed}`);
  check("证书失败：不留下 needsToken", h.internals.needsToken === false);
  check("证书失败：没有自动发起下一轮", h.ensureCalls.length === 1, JSON.stringify(h.ensureCalls));

  client.emit("connected");
  client.emit("connecting");
  const probesBefore = h.externalProbes();
  await h.heartbeat();
  check(
    "错误态不被旧客户端迟到回调 / 心跳覆盖，也不自动重连",
    h.internals.connection === "error" && h.internals.connectionDetail === "@tlsUntrusted" && h.ensureCalls.length === 1,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)} / ensure=${h.ensureCalls.length}`,
  );
  check(
    "目标是内部时，错误态仍刷新外部按钮事实（只有已选外部的 TLS 终态才暂停）",
    h.externalProbes() > probesBefore,
    `${probesBefore} → ${h.externalProbes()}`,
  );

  const again = h.controller.connectInternal();
  await flush();
  check(
    "修好后显式重连：新开一轮（start:true）",
    h.ensureCalls.length === 2 && h.ensureCalls[1].start === true && h.ensureCalls[1].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(1, INTERNAL_INFO);
  await again;
  check("显式重连落地：新客户端被接管、回到 connected", h.internals.connection === "connected" && h.clients.length === 2 && h.clients[1].disposed === 0, `clients=${h.clients.length}`);
  client.emit("disconnected", new DshTlsError("expired"));
  check(
    "旧客户端的证书回调不再覆盖新连接",
    h.internals.connection === "connected" && h.internals.connectionDetail === undefined,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  h.controller.stopReconnect();
}

// ---------- 14. 证书错误（认证 HTTP）：报对应原因、不删已存 cookie、不弹令牌入口 ----------
{
  const h = makeHarness((client) => {
    client.listSessions = async () => {
      throw new DshTlsError("hostname");
    };
  });
  h.secrets.set("dshChat.session.https://external.example/", "saved-cookie");
  const pending = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await pending;
  check(
    "外部证书主机名不匹配：error + @tlsHostname",
    h.internals.connection === "error" && h.internals.connectionDetail === "@tlsHostname",
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  check(
    "外部认证 TLS 失败：外部客户端拿到 externalCaFile（不串用内部 CA）",
    h.clients[0].caFile === "/certs/external-ca.pem",
    `caFile=${String(h.clients[0].caFile)}`,
  );
  check(
    "这个用例确实走了保存的会话 cookie（listSessions 在 saved-cookie 路径上失败）",
    h.clients[0].usedCookies.includes("saved-cookie"),
    JSON.stringify(h.clients[0].usedCookies),
  );
  check("外部证书失败：不删已保存的 cookie", h.secrets.get("dshChat.session.https://external.example/") === "saved-cookie");
  check("外部证书失败：不置 needsToken、不自动重试", h.internals.needsToken === false && h.internals.attempts.retryable === false);
  check("外部证书失败：没有自动建第二个客户端", h.clients.length === 1 && h.clients[0].disposed === 1, `clients=${h.clients.length}`);
  check(
    "外部 HTTP 认证 TLS 终态：不额外交还内部占用（无 release、无 askSupervisor）",
    !h.stopCalls.some((call) => call.release === true) && !asksSupervisorToStop(h),
    JSON.stringify(h.stopCalls),
  );
  const probesBefore = h.externalProbes();
  await h.heartbeat();
  check(
    "外部认证 TLS 终态（先前 probe 成功也没关系）：心跳暂停探测、不自动重试、保持错误",
    h.externalProbes() === probesBefore &&
      h.ensureCalls.length === 1 &&
      h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsHostname",
    `${probesBefore} → ${h.externalProbes()} / ${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
}

// ---------- 14b. 已连接但服务卡死：连续多拍没有回应才提示，不断开、不重连、不动进程 ----------
{
  const unresponsive = (h: Harness) => h.internals.connectionPatch().serverUnresponsive === true;
  const h = makeHarness();
  const pending = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await pending;
  h.setConnectedEndpoint(INTERNAL_INFO.baseUrl);
  const client = h.clients[0];

  h.setProbeUrl(async () => false);
  for (let beat = 1; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  check("前几拍没有回应：先不提示（可能只是抖动）", !unresponsive(h));
  await h.heartbeat();
  check(
    "连续到数：标记无响应，连接状态与客户端原样保留",
    unresponsive(h) && h.internals.connection === "connected" && h.internals.client === client && client.disposed === 0,
    stateOf(h),
  );
  check(
    "……不自动重启、不停止、不另起连接",
    h.restartCalls.length === 0 && h.ensureCalls.length === 1 && !asksSupervisorToStop(h),
    JSON.stringify({ restart: h.restartCalls, ensure: h.ensureCalls }),
  );
  client.receiveFrame();
  check("两次心跳之间收到 WebSocket 消息：立即撤掉提示，不等下一拍", !unresponsive(h));
  h.setProbeUrl(async () => false);
  for (let beat = 1; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  client.receiveFrame();
  await h.heartbeat();
  check("两拍之间的消息会中断连续失败", !unresponsive(h));

  const delayed = deferred<boolean>();
  h.setProbeUrl(() => delayed.promise);
  await h.heartbeat();
  client.emit("disconnected");
  client.emit("connected");
  delayed.resolve(false);
  await flush();
  h.setProbeUrl(async () => false);
  for (let beat = 1; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  check("同一客户端断线重连：旧探测迟到不算新连接的一拍", !unresponsive(h));
  await h.heartbeat();
  check("新连接独立计满后提示", unresponsive(h));
  h.setProbeUrl(async () => true);
  await h.heartbeat();
  check("HTTP 回应一次就撤掉提示", !unresponsive(h));
  h.setProbeUrl(async () => false);
  for (let beat = 0; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
  check("前置：再次无响应", unresponsive(h));
  let releaseRestart!: () => void;
  h.setRestart(() => new Promise((resolve) => { releaseRestart = () => resolve(undefined); }));
  const restarting = h.controller.restart();
  await flush();
  check(
    "点「重启内部 DSH」：提示让位给重启中的文案，请求真的发给守护进程",
    !unresponsive(h) && h.restartCalls.length === 1 && h.internals.connectionDetail === "@restartingInternal",
    stateOf(h),
  );
  releaseRestart();
  await flush();
  h.resolveEnsure(1, NEW_INTERNAL_INFO);
  await restarting;
  check("重启接上新服务后不残留提示", h.internals.connection === "connected" && !unresponsive(h), stateOf(h));
}

// 管理器已无端点快照，WS 仍在：只探测原客户端，不重连、不提升权限。
for (const target of ["internal", "external"] as const) {
  const h = makeHarness();
  const internal = target === "internal";
  const pending = internal ? h.controller.connectInternal() : h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, internal ? INTERNAL_INFO : EXTERNAL_INFO);
  await pending;
  const client = h.clients[0];
  h.setConnectedEndpoint(client.baseUrl, internal ? "self" : "external");
  h.setConnected(false);
  h.clearEndpointSnapshot();
  if (internal) h.controller.onServerStatus({ state: "stopped", cause: "gone" });
  const patch = () => h.internals.connectionPatch();
  check(`${target}：控制已断开，客户端仍在线`, h.internals.connection === "connected" && !patch().internalControlled);
  const stops = h.stopCalls.length;
  const expectWarning = async () => {
    const before = h.probeUrlCalls.length;
    h.setProbeUrl(async () => false);
    for (let beat = 1; beat < UNRESPONSIVE_AFTER_MISSES; beat += 1) await h.heartbeat();
    check(`${target}：未满连续失败拍数不提示`, !patch().serverUnresponsive);
    await h.heartbeat();
    check(`${target}：每拍按原地址和目标体检，满额提示`,
      h.probeUrlCalls.length === before + UNRESPONSIVE_AFTER_MISSES &&
      h.probeUrlCalls.every(call => call.url === client.baseUrl && call.target === target) &&
      patch().serverUnresponsive === true, JSON.stringify(h.probeUrlCalls));
  };
  await expectWarning();
  if (internal) {
    check("缺少控制权时不能停止", !await h.controller.stopServer());
    await h.controller.restart();
    check("体检不授予内部控制权", !patch().internalControlled && h.controller.internalAction !== "stop");
  }
  h.setProbeUrl(async () => true);
  await h.heartbeat();
  check(`${target}：收到 HTTP 回应立即撤掉提示`, !patch().serverUnresponsive);
  const delayed = deferred<boolean>();
  h.setProbeUrl(() => delayed.promise);
  await h.heartbeat();
  client.emit("disconnected");
  client.emit("connected");
  delayed.resolve(false);
  await flush();
  await expectWarning(); // 旧连接迟到的失败不计入新连接。
  check(`${target}：只提示，不重启、不停止、不更换客户端`,
    h.internals.connection === "connected" && h.internals.client === client && client.disposed === 0 &&
    h.ensureCalls.length === 1 && h.restartCalls.length === 0 && h.stopCalls.length === stops, stateOf(h));
  h.controller.dispose();
}

// ---------- 15. 已连接心跳的证书失败晚于停止 / 换目标：不许污染当前连接 ----------
{
  const h = makeHarness();
  const pending = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await pending;
  h.setConnectedEndpoint(INTERNAL_INFO.baseUrl);
  let failProbe!: (error: unknown) => void;
  const probe = new Promise<boolean>((_resolve, reject) => {
    failProbe = reject;
  });
  h.setProbeUrl(() => probe);
  await h.heartbeat(); // 心跳卡在 probeUrl 上
  check(
    "内部目标心跳探测显式传 target=internal（由已连接端点归属决定）",
    h.probeUrlCalls.length === 1 && h.probeUrlCalls[0].target === "internal",
    JSON.stringify(h.probeUrlCalls),
  );
  await h.controller.stopServer(); // 用户停了内部后台
  check("前置：停止后界面是按钮态", h.internals.connection === "stopped", h.internals.connection);
  failProbe(new DshTlsError("untrusted"));
  await flush();
  check(
    "心跳探测的迟到证书失败不把已停止的界面拉进错误态",
    h.internals.connection === "stopped" && h.internals.connectionDetail === undefined,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
}
{
  const h = makeHarness();
  const pending = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await pending;
  h.setConnectedEndpoint(INTERNAL_INFO.baseUrl);
  let failProbe!: (error: unknown) => void;
  const probe = new Promise<boolean>((_resolve, reject) => {
    failProbe = reject;
  });
  h.setProbeUrl(() => probe);
  await h.heartbeat();
  const switching = h.controller.connectExternal();
  await flush();
  failProbe(new DshTlsError("untrusted"));
  await flush();
  check(
    "心跳探测的迟到证书失败不覆盖随后换上的外部目标（仍在连接中）",
    h.internals.connection === "connecting" && h.internals.connectionDetail === undefined,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  check("换目标后的那一轮仍然只按外部进行", h.ensureCalls.length === 2 && h.ensureCalls[1].target === "external", JSON.stringify(h.ensureCalls));
  h.resolveEnsure(1, EXTERNAL_INFO);
  await switching;
  h.controller.stopReconnect();
}

// ---------- 16. setToken 手工验证的 TLS 失败是独立探测：不改现有连接 / 重试 / 令牌状态 ----------
{
  const h = makeHarness((client, token) => {
    if (token === "entered-token") client.authFailure = new DshTlsError("caFile");
  });
  h.internals.promptForToken = async () => "entered-token";
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  const before = {
    connection: h.internals.connection,
    detail: h.internals.connectionDetail,
    retryable: h.internals.attempts.retryable,
    autoReconnect: h.internals.attempts.autoReconnect,
    needsToken: h.internals.needsToken,
    ensureCalls: h.ensureCalls.length,
    stops: h.stopCalls.length,
  };
  await h.controller.setToken();
  check(
    "setToken TLS 失败：现有内部连接仍是 connected、细节未变",
    h.internals.connection === "connected" && h.internals.connectionDetail === undefined && h.internals.client === original,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  check("setToken TLS 失败：现有客户端没有被收掉", original.disposed === 0, `disposed=${original.disposed}`);
  check(
    "setToken TLS 失败：重试闸 / needsToken / 管理器调用都没被改动",
    h.internals.attempts.retryable === before.retryable &&
      h.internals.attempts.autoReconnect === before.autoReconnect &&
      h.internals.needsToken === before.needsToken &&
      h.ensureCalls.length === before.ensureCalls &&
      h.stopCalls.length === before.stops,
    `retryable=${h.internals.attempts.retryable} auto=${h.internals.attempts.autoReconnect} needsToken=${h.internals.needsToken} ensure=${h.ensureCalls.length} stop=${h.stopCalls.length}`,
  );
  check(
    "setToken TLS 失败：独立探测客户端自己收掉（不泄漏）",
    h.clients.length === 2 && h.clients[1].disposed === 1 && h.clients[1].caFile === "/certs/external-ca.pem",
    `clients=${h.clients.length} disposed=${h.clients[1]?.disposed}`,
  );
  h.controller.stopReconnect();
}

// ---------- 17. 外部非 TLS 认证错误：不触发外部 TLS 终态暂停，心跳仍刷新外部按钮事实 ----------
{
  const h = makeHarness((client) => {
    client.listSessions = async () => {
      throw new DshAuthError("需要登录");
    };
  });
  h.internals.promptForToken = async () => undefined;
  const pending = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await pending;
  check(
    "前置：外部认证失败进入 error + @authNeedsToken",
    h.internals.connection === "error" &&
      h.internals.connectionDetail === "@authNeedsToken" &&
      h.internals.needsToken === true,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)} / needsToken=${h.internals.needsToken}`,
  );
  const probesBefore = h.externalProbes();
  await h.heartbeat();
  check(
    "外部非 TLS 错误：心跳仍探测外部地址（不误开 TLS 终态暂停）、不自动重连",
    h.externalProbes() > probesBefore && h.ensureCalls.length === 1 && h.internals.connection === "error",
    `${probesBefore} → ${h.externalProbes()} / ensure=${h.ensureCalls.length}`,
  );
}

// ---------- 18. 外部 WSS TLS 失败（先前 probe 成功）：心跳暂停探测，显式重连可恢复 ----------
{
  const h = makeHarness();
  h.setProbeExternal(async () => true);
  const pending = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await pending;
  const ext = h.clients[0];
  check("前置：外部连接正常，且探测成功过", h.internals.connection === "connected" && h.externalProbes() > 0, h.internals.connection);

  ext.emit("disconnected", new DshTlsError("untrusted"));
  check(
    "外部 WSS TLS 失败：error + @tlsUntrusted，不依赖 facts 里的 probe 结论",
    h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsUntrusted" &&
      ext.disposed === 1 &&
      h.internals.attempts.retryable === false,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  check(
    "外部 WSS TLS 终态：不额外交还内部占用（无 release、无 askSupervisor）",
    !h.stopCalls.some((call) => call.release === true) && !asksSupervisorToStop(h),
    JSON.stringify(h.stopCalls),
  );
  const probesBefore = h.externalProbes();
  await h.heartbeat();
  check(
    "外部 WSS TLS 终态：即使先前 probe 成功，后续心跳也暂停外部探测、不自动重连",
    h.externalProbes() === probesBefore &&
      h.ensureCalls.length === 1 &&
      h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsUntrusted",
    `${probesBefore} → ${h.externalProbes()} / ensure=${h.ensureCalls.length}`,
  );

  const again = h.controller.connectExternal();
  await flush();
  check(
    "外部 TLS 终态后显式连接：撤销暂停、重新探测并开新一轮",
    h.externalProbes() > probesBefore &&
      h.ensureCalls.length === 2 &&
      h.ensureCalls[1].target === "external" &&
      h.ensureCalls[1].start === false,
    `${probesBefore} → ${h.externalProbes()} / ${JSON.stringify(h.ensureCalls)}`,
  );
  h.resolveEnsure(1, EXTERNAL_INFO);
  await again;
  await flush();
  check("外部 TLS 终态后显式重连恢复 connected", h.internals.connection === "connected" && h.clients.length === 2, `${h.internals.connection} / clients=${h.clients.length}`);
  h.controller.stopReconnect();
}

// ---------- 19. 外部已连接心跳 TLS 失败：同样形成外部 TLS 终态，暂停后续心跳探测 ----------
{
  const h = makeHarness();
  h.setProbeExternal(async () => true);
  const pending = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await pending;
  const ext = h.clients[0];
  h.setConnectedEndpoint(EXTERNAL_INFO.baseUrl, "external");
  h.setProbeUrl(async () => {
    throw new DshTlsError("hostname");
  });
  await h.heartbeat();
  check(
    "外部目标心跳探测显式传 target=external",
    h.probeUrlCalls.length === 1 && h.probeUrlCalls[0].target === "external",
    JSON.stringify(h.probeUrlCalls),
  );
  check(
    "外部已连接心跳 TLS 失败：error + @tlsHostname，客户端被收掉并停重试",
    h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsHostname" &&
      ext.disposed === 1 &&
      h.internals.attempts.retryable === false,
    `${h.internals.connection} / ${String(h.internals.connectionDetail)}`,
  );
  const probesBefore = h.externalProbes();
  await h.heartbeat();
  check(
    "外部已连接心跳 TLS 终态：后续心跳暂停外部探测、不自动重连",
    h.externalProbes() === probesBefore &&
      h.ensureCalls.length === 1 &&
      h.internals.connection === "error" &&
      h.internals.connectionDetail === "@tlsHostname",
    `${probesBefore} → ${h.externalProbes()} / ensure=${h.ensureCalls.length}`,
  );

  h.setProbeUrl(async () => true);
  const again = h.controller.connectExternal();
  await flush();
  check(
    "心跳 TLS 终态后显式重连：重新探测并开新轮",
    h.externalProbes() > probesBefore && h.ensureCalls.length === 2 && h.ensureCalls[1].target === "external",
    `${probesBefore} → ${h.externalProbes()} / ${JSON.stringify(h.ensureCalls)}`,
  );
  h.resolveEnsure(1, EXTERNAL_INFO);
  await again;
  await flush();
  check("心跳 TLS 终态后显式重连恢复 connected", h.internals.connection === "connected" && h.clients.length === 2, `${h.internals.connection} / clients=${h.clients.length}`);
  h.controller.stopReconnect();
}

// ---------- 20. 内部认证成功后首次 modelCatalog / listSessions 报证书过期：不许被吞成 connected ----------
for (const surface of SURFACES) {
  const h = makeHarness((client) => {
    stubSurface(client, surface, async () => {
      throw new DshTlsError("expired");
    });
  });
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  await verifyTlsTerminal(h, `内部首次 ${surface} 报证书过期`, "@tlsExpired", h.clients[0]);
}

// ---------- 21. 首次 modelCatalog / listSessions 的普通业务错误仍容错 ----------
for (const surface of SURFACES) {
  const h = makeHarness((client) => {
    stubSurface(client, surface, async () => {
      throw new DshApiError("surface/unavailable", "普通业务失败");
    });
  });
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  const client = h.clients[0];
  check(
    `普通业务错误（${surface}）：不升级为证书终态，连接仍 connected`,
    h.internals.connection === "connected" &&
      h.internals.connectionDetail === undefined &&
      h.internals.client === client,
    stateOf(h),
  );
  check(
    `普通业务错误（${surface}）：当前客户端不被收掉、不按终态交还占用、不重开一轮`,
    client.disposed === 0 &&
      !h.stopCalls.some((call) => call.release === true) &&
      !asksSupervisorToStop(h) &&
      h.ensureCalls.length === 1,
    `disposed=${client.disposed} stops=${JSON.stringify(h.stopCalls)} ensure=${h.ensureCalls.length}`,
  );
}

// ---------- 22. 旧轮迟到的证书过期不许污染已经让位的新轮 ----------
for (const surface of SURFACES) {
  const gate = deferred<void>();
  let entered = 0;
  let firstClient = true;
  const h = makeHarness((client) => {
    if (!firstClient) return;
    firstClient = false;
    stubSurface(client, surface, async () => {
      entered += 1;
      await gate.promise;
      return surface === "modelCatalog" ? { groups: [] } : { items: [] };
    });
  });
  const staleRound = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await flush();
  const staleClient = h.clients[0];
  check(
    `旧轮（${surface}）前置：内部客户端已接管并卡在首个 ${surface}`,
    entered === 1 && h.clients.length === 1 && h.internals.client === staleClient && staleClient.disposed === 0,
    `entered=${entered} clients=${h.clients.length} disposed=${staleClient.disposed}`,
  );

  const next = h.controller.connectExternal();
  await flush();
  gate.reject(new DshTlsError("expired"));
  await flush();
  await staleRound;
  check(
    `旧轮 ${surface} 迟到证书过期：不写进新轮的 connecting / 错误详情、不关新轮重试`,
    h.internals.connection === "connecting" &&
      h.internals.connectionDetail === undefined &&
      h.internals.attempts.retryable === true &&
      h.ensureCalls.length === 2 &&
      h.ensureCalls[1].target === "external",
    `${stateOf(h)} / retryable=${h.internals.attempts.retryable} / ${JSON.stringify(h.ensureCalls)}`,
  );
  check(
    `旧轮 ${surface} 迟到证书过期：只收自己一次，不为旧轮交还占用、不请 supervisor`,
    staleClient.disposed === 1 &&
      !h.stopCalls.some((call) => call.release === true) &&
      !asksSupervisorToStop(h),
    `disposed=${staleClient.disposed} stops=${JSON.stringify(h.stopCalls)}`,
  );
  h.resolveEnsure(1, EXTERNAL_INFO);
  await next;
  await flush();
  const freshClient = h.clients[1];
  check(
    `旧轮 ${surface} 迟到证书过期后，新轮仍接上且不被误收`,
    h.internals.connection === "connected" &&
      h.internals.connectionDetail === undefined &&
      h.internals.client === freshClient &&
      freshClient.disposed === 0,
    `${stateOf(h)} / fresh=${freshClient.disposed}`,
  );
}

// ---------- 23. 内部 self / peer 的 HTTP 认证或 WSS 证书终态交还本窗口 supervisor 占用 ----------
for (const ownership of ["self", "peer"] as const) {
  for (const stage of ["http", "wss"] as const) {
    const info = { ...INTERNAL_INFO, ownership };
    const h = makeHarness(
      stage === "http"
        ? (client: FakeClient) => {
            client.authFailure = new DshTlsError("expired");
          }
        : undefined,
    );
    h.setConnectedEndpoint(info.baseUrl, ownership);
    const round = h.controller.connectInternal();
    await flush();
    h.resolveEnsure(0, info);
    await round;
    const client = h.clients[0];
    const label = `内部 ${ownership} ${stage === "http" ? "HTTP 认证" : "WSS"} 证书终态`;
    let detail = "@tlsExpired";
    if (stage === "wss") {
      check(`${label} 前置：已经 connected`, h.internals.connection === "connected" && h.internals.client === client, stateOf(h));
      client.emit("disconnected", new DshTlsError("untrusted"));
      detail = "@tlsUntrusted";
    }
    await verifyTlsTerminal(h, label, detail, client);
  }
}

// ---------- 24. 内部命令动作与投影共用「内部目标 + 已配置 + 实际控制连接」判据 ----------
{
  const h = makeHarness();
  const actions: string[] = [];
  let view: { internalControlled?: boolean } = {};
  const actionSub = h.controller.onDidChangeInternalAction((action) => actions.push(action));
  const frameSub = h.controller.subscribe((_target, frame) => {
    if (frame.type === "patch" && "internalControlled" in frame.patch) {
      // 模拟 VS Code 序列化：断开时若丢失清空字段，界面会一直保留重启入口。
      view = mergeWirePatch(view, JSON.parse(JSON.stringify(jsonSafeFrame(frame))).patch);
    }
  });
  check("已配置且无守护 → start", h.controller.internalAction === "start", h.controller.internalAction);
  const round = h.controller.connectInternal();
  await flush();
  check(
    "有守护但未持有控制连接 → connect，且动作监听收到通知",
    h.controller.internalAction === "connect" && actions.at(-1) === "connect",
    `${h.controller.internalAction} / ${JSON.stringify(actions)}`,
  );
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  check("实际持有控制连接后 getter 立即 → stop", h.controller.internalAction === "stop", h.controller.internalAction);
  h.internals.facts.internalRunning = false;
  check("facts 滞后为无守护也不清掉 stop（控制连接证明已运行）", h.controller.internalAction === "stop", h.controller.internalAction);
  h.controller.onControlConnectionChanged();
  check(
    "onControlConnectionChanged 通知 stop 并刷新 webview 的 internalControlled:true",
    actions.at(-1) === "stop" && view.internalControlled === true,
    `${JSON.stringify(actions)} / ${String(view.internalControlled)}`,
  );
  const switching = h.controller.connectExternal();
  await flush();
  h.controller.onControlConnectionChanged();
  check(
    "目标切到外部后即使快照连接仍在，internalControlled 也为空且动作不是 stop",
    view.internalControlled === undefined && h.controller.internalAction !== "stop",
    `${String(view.internalControlled)} / ${h.controller.internalAction}`,
  );
  h.resolveEnsure(1, EXTERNAL_INFO);
  await switching;
  h.controller.onControlConnectionChanged();
  check("外部目标连上后 internalControlled 继续为空", view.internalControlled === undefined, String(view.internalControlled));
  actionSub.dispose();
  const count = actions.length;
  h.internals.facts.internalRunning = true;
  h.controller.onControlConnectionChanged();
  check("dispose 后不再收到内部动作通知", actions.length === count, `${count} → ${actions.length}`);
  frameSub.dispose();
  h.controller.dispose();
}
{
  const h = makeHarness();
  h.setCommandConfigured(false);
  check("未配置内部命令 → disabled", h.controller.internalAction === "disabled", h.controller.internalAction);
  const round = h.controller.connectInternal();
  await round;
  check("disabled 时 connectInternal 不发起管理器连接", h.ensureCalls.length === 0 && h.clients.length === 0, JSON.stringify(h.ensureCalls));
  h.controller.dispose();
}
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  const projected: (boolean | undefined)[] = [];
  const frameSub = h.controller.subscribe((_target, frame) => {
    if (frame.type === "patch" && "internalControlled" in frame.patch) {
      projected.push((frame.patch as { internalControlled?: boolean }).internalControlled);
    }
  });
  h.setCommandConfigured(false);
  h.controller.onControlConnectionChanged();
  check(
    "命令未配置时即使目标内部且快照连接仍在，也不投影 internalControlled 且动作 disabled",
    projected.at(-1) === undefined && h.controller.internalAction === "disabled",
    `${String(projected.at(-1))} / ${h.controller.internalAction}`,
  );
  frameSub.dispose();
  h.controller.dispose();
}

// ---------- 25. 停止门禁：无控制连接是纯 no-op；实际持有才收场 ----------
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  const targetBefore = h.internals.target;
  const autoBefore = h.internals.attempts.autoReconnect;
  const retryBefore = h.internals.attempts.retryable;
  const stopsBefore = h.stopCalls.length;
  const requested = await h.controller.stopServer();
  check(
    "目标内部但尚未持有控制连接：stopServer 返回 false，不发停止请求",
    requested === false && h.stopCalls.length === stopsBefore,
    `requested=${requested} stops=${JSON.stringify(h.stopCalls.slice(stopsBefore))}`,
  );
  check(
    "失效停止不影响在途等待 / 客户端 / 目标 / 两道闸",
    h.internals.target === targetBefore &&
      h.internals.attempts.autoReconnect === autoBefore &&
      h.internals.attempts.retryable === retryBefore &&
      h.clients.length === 0 &&
      h.ensureCalls.length === 1,
    `target=${JSON.stringify(h.internals.target)} auto=${h.internals.attempts.autoReconnect} clients=${h.clients.length}`,
  );
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  const owned = h.clients[0];
  check("前置：等待之后仍照常接上内部连接", h.internals.connection === "connected" && h.internals.client === owned, stateOf(h));
  const stopped = await h.controller.stopServer();
  const last = h.stopCalls[h.stopCalls.length - 1];
  check(
    "目标内部且实际持有控制连接：stopServer 返回 true，按 cancelWait + askSupervisor 请求",
    stopped === true && last?.cancelWait === true && last?.askSupervisor === true,
    `stopped=${stopped} stops=${JSON.stringify(h.stopCalls)}`,
  );
  check(
    "有效停止：收掉客户端、关自动重连与重试、回按钮态",
    owned.disposed === 1 &&
      h.internals.connection === "stopped" &&
      h.internals.attempts.autoReconnect === false &&
      h.internals.attempts.retryable === false,
    `${stateOf(h)} disposed=${owned.disposed}`,
  );
  h.controller.dispose();
}
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  const owned = h.clients[0];
  h.setCommandConfigured(false);
  const targetBefore = h.internals.target;
  const stopsBefore = h.stopCalls.length;
  const stopped = await h.controller.stopServer();
  await h.controller.restart();
  check(
    "命令未配置：即使目标内部且快照连接仍在，停止 / 重启均为 no-op",
    stopped === false &&
      h.stopCalls.length === stopsBefore &&
      h.restartCalls.length === 0 &&
      owned.disposed === 0 &&
      h.internals.connection === "connected" &&
      h.internals.target === targetBefore,
    `stopped=${stopped} stops=${h.stopCalls.length} restarts=${h.restartCalls.length} state=${stateOf(h)}`,
  );
  h.controller.dispose();
}

// ---------- 26. 重启门禁：无目标 / 非内部 / 无控制连接都不动任何状态 ----------
{
  const h = makeHarness();
  await h.controller.restart();
  check(
    "没有目标与控制连接：restart 不发管理器请求、不补连接",
    h.restartCalls.length === 0 && h.ensureCalls.length === 0 && h.stopCalls.length === 0 && h.internals.target === undefined,
    `restart=${h.restartCalls.length} ensure=${h.ensureCalls.length}`,
  );
  const external = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_INFO);
  await external;
  const ext = h.clients[0];
  await h.controller.restart();
  check(
    "外部目标：restart 不调用管理器、不改已连接的外部客户端与目标",
    h.restartCalls.length === 0 &&
      h.ensureCalls.length === 1 &&
      h.internals.connection === "connected" &&
      h.internals.client === ext &&
      ext.disposed === 0 &&
      h.internals.target?.kind === "external",
    `restarts=${h.restartCalls.length} ensures=${h.ensureCalls.length} ${stateOf(h)}`,
  );
  h.controller.dispose();
}
{
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  const targetBefore = h.internals.target;
  const autoBefore = h.internals.attempts.autoReconnect;
  const retryBefore = h.internals.attempts.retryable;
  const stopsBefore = h.stopCalls.length;
  await h.controller.restart();
  check(
    "内部目标但未持有控制连接：restart 是 no-op，不干扰在途等待 / 客户端 / 目标 / 两道闸",
    h.restartCalls.length === 0 &&
      h.stopCalls.length === stopsBefore &&
      h.clients.length === 0 &&
      h.internals.target === targetBefore &&
      h.internals.attempts.autoReconnect === autoBefore &&
      h.internals.attempts.retryable === retryBefore,
    `restart=${h.restartCalls.length} stops=${h.stopCalls.length} clients=${h.clients.length}`,
  );
  h.resolveEnsure(0, INTERNAL_INFO);
  await round;
  check("前置在途等待随后照常完成", h.internals.connection === "connected", stateOf(h));
  h.controller.dispose();
}

// ---------- 27. 正常成功重启：旧客户端收掉，完成后仍允许 start:true 接回内部 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  const gate = deferred<void>();
  h.setRestart(async () => {
    await gate.promise;
    return INTERNAL_INFO;
  });
  const restarting = h.controller.restart();
  await flush();
  check(
    "持有内部控制的正常路径：发出 target=internal 的重启请求并只收旧客户端",
    h.restartCalls.length === 1 &&
      h.restartCalls[0].target === "internal" &&
      original.disposed === 1 &&
      h.internals.connection === "connecting" &&
      h.internals.connectionDetail === "@restartingInternal",
    `restarts=${JSON.stringify(h.restartCalls)} disposed=${original.disposed} ${stateOf(h)}`,
  );
  await h.heartbeat();
  check(
    "重启等待跨过心跳时，不抢先连旧端点或取代重启后的恢复轮",
    h.ensureCalls.length === 1 && h.internals.connectionDetail === "@restartingInternal",
    JSON.stringify(h.ensureCalls),
  );
  gate.resolve();
  await flush();
  await flush();
  check(
    "重启成功后仍显式按 start:true 接回内部",
    h.ensureCalls.length === 2 && h.ensureCalls[1].start === true && h.ensureCalls[1].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(1, INTERNAL_INFO);
  await restarting;
  await flush();
  const fresh = h.clients[1];
  check(
    "重启成功落地：新客户端 connected 且未被误收",
    h.internals.connection === "connected" && h.internals.client === fresh && fresh.disposed === 0,
    `${stateOf(h)} fresh=${fresh?.disposed}`,
  );
  h.controller.dispose();
}

// ---------- 28. 重启途中切到外部：旧轮迟到（成功或取消）不覆盖新目标、不再接回内部 ----------
for (const outcome of ["success", "cancel"] as const) {
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  let release!: (error?: unknown) => void;
  h.setRestart(
    () =>
      new Promise((resolve, reject) => {
        release = (error?: unknown) => (error === undefined ? resolve(INTERNAL_INFO) : reject(error));
      }),
  );
  const restarting = h.controller.restart();
  await flush();
  const switching = h.controller.connectExternal();
  await flush();
  const ensureBefore = h.ensureCalls.length;
  release(outcome === "cancel" ? new WaitCancelledError() : undefined);
  await restarting;
  await flush();
  check(
    `重启途中切到外部（旧轮 ${outcome === "cancel" ? "取消迟到" : "成功迟到"}）：不改写新目标的连接中与两道闸`,
    h.internals.connection === "connecting" &&
      h.internals.connectionDetail === undefined &&
      h.internals.target?.kind === "external" &&
      h.internals.attempts.autoReconnect === true &&
      h.internals.attempts.retryable === true,
    `${stateOf(h)} target=${h.internals.target?.kind} auto=${h.internals.attempts.autoReconnect} retry=${h.internals.attempts.retryable}`,
  );
  check(
    `重启途中切到外部（旧轮 ${outcome === "cancel" ? "取消迟到" : "成功迟到"}）：不自动再发起内部 start:true`,
    h.ensureCalls.length === ensureBefore &&
      h.ensureCalls[ensureBefore - 1]?.target === "external" &&
      h.restartCalls.length === 1 &&
      h.clients.length === 1,
    `ensure=${JSON.stringify(h.ensureCalls)} clients=${h.clients.length}`,
  );
  h.resolveEnsure(1, EXTERNAL_INFO);
  await switching;
  await flush();
  check(
    `切换后的外部轮照常落地（旧轮 ${outcome === "cancel" ? "取消迟到" : "成功迟到"}）`,
    h.internals.connection === "connected" && h.internals.client === h.clients[1],
    stateOf(h),
  );
  h.controller.dispose();
}

// ---------- 29. 重启途中用户停止：旧轮迟到不覆盖停止态、不补内部连接 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  let rejectRestart!: (error: unknown) => void;
  h.setRestart(
    () =>
      new Promise((_resolve, reject) => {
        rejectRestart = reject;
      }),
  );
  const restarting = h.controller.restart();
  await flush();
  h.controller.stopReconnect();
  await flush();
  check(
    "重启途中停止连接：回按钮态并关闭自动重连",
    h.internals.connection === "stopped" &&
      h.internals.attempts.autoReconnect === false &&
      h.internals.attempts.retryable === false,
    `${stateOf(h)} auto=${h.internals.attempts.autoReconnect} retry=${h.internals.attempts.retryable}`,
  );
  const ensureBefore = h.ensureCalls.length;
  rejectRestart(new WaitCancelledError());
  await restarting;
  await flush();
  check(
    "用户停止后旧轮迟到：保持停止态、不补内部连接、不再请求管理器",
    h.internals.connection === "stopped" &&
      h.internals.connectionDetail === undefined &&
      h.ensureCalls.length === ensureBefore &&
      h.clients.length === 1 &&
      h.restartCalls.length === 1,
    `${stateOf(h)} ensure=${h.ensureCalls.length} clients=${h.clients.length}`,
  );
  h.controller.dispose();
}

// ---------- 30. 持有控制但旧认证尚未结束即重启：立即作废旧轮，老结果先到 / 晚到 / 失败 / 不返回都不影响新服务 ----------
for (const outcome of ["success-early", "failure-early", "success-late", "failure-late", "never"] as const) {
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  check(
    `[${outcome}] 前置：本窗口持有内部控制连接`,
    h.internals.connection === "connected" && h.internals.client === original && h.controller.internalAction === "stop",
    `${stateOf(h)} action=${h.controller.internalAction}`,
  );

  // 旧连接掉线后，一轮自动重试已经开始认证旧服务（可能卡在没有时限的换 cookie / 令牌请求上）。
  original.emit("disconnected");
  const oldAuth = deferred<void>();
  h.holdNextAuth(oldAuth.promise);
  const retry = h.controller.ensureConnected({ start: false, target: "internal" });
  await flush();
  h.resolveEnsure(1, INTERNAL_INFO);
  await flush();
  const oldClient = h.clients[1];
  const oldRound = h.internals.attempts.inFlight as ConnectionRound | undefined;
  const signal = oldClient.authSignals[0];
  check(
    `[${outcome}] 前置：旧认证正持有这一轮的取消信号且尚未结束`,
    oldRound !== undefined &&
      signal !== undefined &&
      signal === oldRound.signal &&
      signal.aborted === false &&
      oldClient.disposed === 0 &&
      original.disposed === 1,
    `round=${oldRound?.id ?? "none"} signal=${signal !== undefined} aborted=${signal?.aborted} disposed=${oldClient.disposed}/${original.disposed}`,
  );
  await h.heartbeat();
  check(
    `[${outcome}] 普通心跳在旧认证在途时只合并进这一轮，不另建客户端或新轮`,
    h.ensureCalls.length === 2 && h.internals.attempts.inFlight === oldRound && h.clients.length === 2,
    `ensure=${h.ensureCalls.length} inFlight=${String(h.internals.attempts.inFlight === oldRound)} clients=${h.clients.length}`,
  );
  // 后续新一轮不能继续被只给旧轮设的 holdAuth 卡住。
  h.holdNextAuth(Promise.resolve());
  const teardownsBeforeRestart = h.teardowns();
  const restartGate = deferred<void>();
  h.setRestart(async () => {
    await restartGate.promise;
    return { ...NEW_INTERNAL_INFO };
  });

  const restarting = h.controller.restart();
  await flush();
  check(
    `[${outcome}] 重启门禁通过后立即作废旧轮：触发取消信号、清空 inFlight、收掉旧客户端，且不交还控制占用`,
    h.restartCalls.length === 1 &&
      h.restartCalls[0].target === "internal" &&
      signal?.aborted === true &&
      h.internals.attempts.inFlight === undefined &&
      h.internals.connection === "connecting" &&
      h.internals.connectionDetail === "@restartingInternal" &&
      !h.stopCalls.some((call) => call.release === true || call.askSupervisor === true) &&
      h.clients.length === 2 &&
      h.teardowns() === teardownsBeforeRestart + 1,
    `restarts=${JSON.stringify(h.restartCalls)} aborted=${signal?.aborted} inFlight=${String(h.internals.attempts.inFlight)} ${stateOf(h)} stops=${JSON.stringify(h.stopCalls)} teardowns=${h.teardowns() - teardownsBeforeRestart}`,
  );
  // 被作废的旧轮立即结算 finished：等它的调用方不再被旧认证拖住。
  let oldRunSettled = false;
  void retry.then(() => {
    oldRunSettled = true;
  });
  await flush();
  check(`[${outcome}] 作废后旧轮 finished 立即结算（旧认证不返回也不阻塞等待者）`, oldRunSettled === true);

  if (outcome.endsWith("-early")) {
    if (outcome.startsWith("success")) oldAuth.resolve();
    else oldAuth.reject(new DshAuthError("旧令牌认证失败"));
    await flush();
    check(
      `[${outcome}] 旧结果早到：只回收旧客户端，不改写重启等待态、目标与两道闸`,
      oldClient.disposed === 1 &&
        h.internals.target?.restarting === true &&
        h.internals.connection === "connecting" &&
        h.internals.connectionDetail === "@restartingInternal" &&
        h.internals.attempts.autoReconnect === true &&
        h.internals.attempts.retryable === true &&
        h.ensureCalls.length === 2 &&
        h.clients.length === 2 &&
        h.internals.client === undefined,
      `disposed=${oldClient.disposed} ${stateOf(h)} ensure=${h.ensureCalls.length} clients=${h.clients.length}`,
    );
  }

  restartGate.resolve();
  await flush();
  check(
    `[${outcome}] 新服务就绪后按 start:true 重新认证内部`,
    h.ensureCalls.length === 3 &&
      h.ensureCalls[2].start === true &&
      h.ensureCalls[2].target === "internal" &&
      h.clients.length === 2,
    `ensure=${JSON.stringify(h.ensureCalls)} clients=${h.clients.length}`,
  );
  h.resolveEnsure(2, NEW_INTERNAL_INFO);
  await restarting;
  await flush();
  const fresh = h.clients[2];
  check(
    `[${outcome}] 旧认证未结束时仍能先连上新服务：新客户端接管、旧客户端不被误收`,
    h.internals.connection === "connected" &&
      h.internals.client === fresh &&
      fresh.disposed === 0 &&
      fresh.baseUrl === NEW_INTERNAL_INFO.baseUrl &&
      h.internals.target?.kind === "internal" &&
      h.internals.target?.restarting !== true,
    `${stateOf(h)} fresh=${fresh?.baseUrl} disposed=${fresh?.disposed}`,
  );

  if (outcome.endsWith("-late")) {
    if (outcome.startsWith("success")) oldAuth.resolve();
    else oldAuth.reject(new DshAuthError("旧令牌认证失败"));
    await flush();
  }
  // 旧客户端（已接管过的原连接与被作废的认证轮）的迟到回调也不能改写新连接。
  original.emit("disconnected");
  original.emit("connected");
  await flush();
  check(
    `[${outcome}] 老结果迟到 / 失败 / 不返回都不覆盖新连接、不触发再一轮、不复活错误态`,
    h.internals.connection === "connected" &&
      h.internals.client === fresh &&
      fresh.disposed === 0 &&
      h.internals.connectionDetail === undefined &&
      h.internals.attempts.autoReconnect === true &&
      h.internals.attempts.retryable === true &&
      h.ensureCalls.length === 3 &&
      h.clients.length === 3 &&
      (outcome === "never" || oldClient.disposed === 1),
    `${stateOf(h)} client=${h.internals.client === fresh ? "fresh" : "other"} oldDisposed=${oldClient.disposed} ensure=${h.ensureCalls.length} clients=${h.clients.length}`,
  );

  // 新连接上的普通心跳只按新端点体检，不重建、不回到旧端点。
  h.setConnectedEndpoint(NEW_INTERNAL_INFO.baseUrl, "self");
  await h.heartbeat();
  check(
    `[${outcome}] 重启恢复后的心跳保持新连接（不新建、不接回旧端点）`,
    h.internals.connection === "connected" &&
      h.internals.client === fresh &&
      h.ensureCalls.length === 3 &&
      h.clients.length === 3 &&
      h.internals.attempts.inFlight === undefined,
    `${stateOf(h)} ensure=${h.ensureCalls.length} clients=${h.clients.length}`,
  );
  h.controller.dispose();
}

// ---------- 30b. 重启取消旧认证：响应取消信号的客户端在旧请求返回前就被回收 ----------
{
  let abortOld = false;
  const h = makeHarness((client) => {
    if (abortOld) client.honorAbort = true;
  });
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  original.emit("disconnected");
  abortOld = true;
  const never = deferred<void>();
  h.holdNextAuth(never.promise);
  const retry = h.controller.ensureConnected({ start: false, target: "internal" });
  await flush();
  h.resolveEnsure(1, INTERNAL_INFO);
  await flush();
  const oldClient = h.clients[1];
  const signal = oldClient.authSignals[0];
  check(
    "前置：旧认证可响应取消信号且正卡在请求上",
    oldClient.honorAbort === true && signal !== undefined && signal.aborted === false && oldClient.disposed === 0,
    `honorAbort=${oldClient.honorAbort} aborted=${signal?.aborted} disposed=${oldClient.disposed}`,
  );
  h.holdNextAuth(Promise.resolve());
  const restartGate = deferred<void>();
  h.setRestart(async () => {
    await restartGate.promise;
    return { ...NEW_INTERNAL_INFO };
  });
  const restarting = h.controller.restart();
  await flush();
  await retry;
  await flush();
  check(
    "重启触发取消后，旧认证客户端在旧请求 promise 返回前即被回收一次，且不写错误态",
    signal?.aborted === true &&
      oldClient.disposed === 1 &&
      original.disposed === 1 &&
      h.internals.connection === "connecting" &&
      h.internals.connectionDetail === "@restartingInternal" &&
      h.internals.attempts.inFlight === undefined,
    `aborted=${signal?.aborted} disposed=${oldClient.disposed}/${original.disposed} ${stateOf(h)}`,
  );
  restartGate.resolve();
  await flush();
  h.resolveEnsure(2, NEW_INTERNAL_INFO);
  await restarting;
  await flush();
  const fresh = h.clients[2];
  check(
    "取消旧认证后仍能接上新服务，旧客户端不二次回收",
    h.internals.connection === "connected" &&
      h.internals.client === fresh &&
      fresh.disposed === 0 &&
      oldClient.disposed === 1 &&
      h.ensureCalls.length === 3,
    `${stateOf(h)} oldDisposed=${oldClient.disposed} freshDisposed=${fresh?.disposed}`,
  );
  never.resolve();
  await flush();
  check("旧请求残留 promise 结算后不重复回收、不改新状态", oldClient.disposed === 1 && h.internals.connection === "connected");
  h.controller.dispose();
}

// ---------- 31. 重启后，等旧轮结束的显式补跑请求不得抢先建连、覆盖重启或复活 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  original.emit("disconnected");
  const oldAuth = deferred<void>();
  h.holdNextAuth(oldAuth.promise);
  const retry = h.controller.ensureConnected({ start: false, target: "internal" });
  await flush();
  h.resolveEnsure(1, INTERNAL_INFO);
  await flush();
  const oldClient = h.clients[1];
  const oldRound = h.internals.attempts.inFlight as ConnectionRound;
  h.holdNextAuth(Promise.resolve());

  // 显式 start:true 请求撞上一轮没有启动许可的旧轮：旧实现会等旧轮结束再补跑。
  const explicit = h.controller.ensureConnected({ start: true, target: "internal" });
  await flush();
  await h.heartbeat();
  check(
    "前置：显式补跑请求与心跳都合并在旧认证轮上，尚未另发 ensure",
    h.ensureCalls.length === 2 && h.internals.attempts.inFlight === oldRound && oldClient.disposed === 0,
    `ensure=${h.ensureCalls.length} disposed=${oldClient.disposed}`,
  );

  const restartGate = deferred<void>();
  h.setRestart(async () => {
    await restartGate.promise;
    return { ...NEW_INTERNAL_INFO };
  });
  const restarting = h.controller.restart();
  await flush();
  check(
    "重启立即作废旧轮：信号中止、inFlight 清空，旧认证客户端尚未返回",
    oldRound.signal.aborted === true && h.internals.attempts.inFlight === undefined && oldClient.disposed === 0,
    `aborted=${oldRound.signal.aborted} inFlight=${String(h.internals.attempts.inFlight)} disposed=${oldClient.disposed}`,
  );
  // 旧认证迟到成功，唤醒等它结束的显式补跑请求。
  oldAuth.resolve();
  await flush();
  await retry;
  await explicit;
  await flush();
  check(
    "旧轮作废后，等它的显式补跑请求不启动新一轮、不覆盖重启目标",
    h.ensureCalls.length === 2 &&
      h.clients.length === 2 &&
      h.internals.target?.restarting === true &&
      h.internals.connection === "connecting" &&
      h.internals.connectionDetail === "@restartingInternal" &&
      h.internals.attempts.autoReconnect === true &&
      oldClient.disposed === 1,
    `ensure=${JSON.stringify(h.ensureCalls)} clients=${h.clients.length} target=${JSON.stringify(h.internals.target)} ${stateOf(h)} oldDisposed=${oldClient.disposed}`,
  );

  restartGate.resolve();
  await flush();
  check(
    "重启等待新服务结束后才由重启自己发起 start:true 内部轮",
    h.ensureCalls.length === 3 && h.ensureCalls[2].start === true && h.ensureCalls[2].target === "internal",
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(2, NEW_INTERNAL_INFO);
  await restarting;
  await flush();
  const fresh = h.clients[2];
  check(
    "显式补跑请求既未抢占也未复活：最终只有重启恢复的新连接",
    h.internals.connection === "connected" &&
      h.internals.client === fresh &&
      fresh.disposed === 0 &&
      h.ensureCalls.length === 3 &&
      h.clients.length === 3,
    `${stateOf(h)} ensure=${h.ensureCalls.length} clients=${h.clients.length}`,
  );
  h.controller.dispose();
}

// ---------- 32. 等待旧轮的显式补跑请求：停止 / 窗口释放优先，旧认证迟到结束不得把连接复活 ----------
for (const mode of ["stop", "dispose"] as const) {
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  const original = h.clients[0];
  original.emit("disconnected");
  const oldAuth = deferred<void>();
  h.holdNextAuth(oldAuth.promise);
  const retry = h.controller.ensureConnected({ start: false, target: "internal" });
  await flush();
  h.resolveEnsure(1, INTERNAL_INFO);
  await flush();
  const oldClient = h.clients[1];
  const oldRound = h.internals.attempts.inFlight as ConnectionRound;
  h.holdNextAuth(Promise.resolve());
  const explicit = h.controller.ensureConnected({ start: true, target: "internal" });
  await flush();
  check(
    `[${mode}] 前置：显式补跑请求正等待旧认证轮结束`,
    h.ensureCalls.length === 2 && h.internals.attempts.inFlight === oldRound,
    `ensure=${h.ensureCalls.length}`,
  );

  if (mode === "stop") h.controller.stopReconnect();
  else h.controller.dispose();
  await flush();
  check(
    `[${mode}] 立即触发旧轮取消信号并清空 inFlight`,
    oldRound.signal.aborted === true && h.internals.attempts.inFlight === undefined,
    `aborted=${oldRound.signal.aborted} inFlight=${String(h.internals.attempts.inFlight)}`,
  );
  // 真实取消之外的兜底：即使旧认证实现忽略信号、迟到返回成功，也不得接管或重启。
  oldAuth.resolve();
  await flush();
  await retry;
  await explicit;
  await flush();
  check(
    `[${mode}] 旧认证迟到结果不覆盖停止 / 释放、不补跑、不建新客户端，旧客户端只收一次`,
    h.ensureCalls.length === 2 &&
      h.clients.length === 2 &&
      oldClient.disposed === 1 &&
      (mode === "stop"
        ? h.internals.connection === "stopped" &&
          h.internals.connectionDetail === undefined &&
          h.internals.attempts.autoReconnect === false &&
          h.internals.attempts.retryable === false
        : h.internals.client === undefined),
    `${stateOf(h)} ensure=${h.ensureCalls.length} clients=${h.clients.length} disposed=${oldClient.disposed} auto=${h.internals.attempts.autoReconnect}`,
  );
  if (mode === "stop") h.controller.dispose();
}

// ---------- 33. 内部令牌重读重试：同一轮取消信号贯穿两次 authenticate，作废时真实取消并回收 ----------
{
  // 成功路径：第一次令牌被拒，重读会合令牌后第二次认证成功，两次拿到同一个信号。
  const h = makeHarness((client, token) => {
    if (token === "start-token") client.authFailure = new DshAuthError("启动令牌已被轮换");
  });
  h.setFreshToken((baseUrl) => (baseUrl === INTERNAL_INFO.baseUrl ? "fresh-token" : undefined));
  const connecting = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await connecting;
  await flush();
  const firstAttempt = h.clients[0];
  const secondAttempt = h.clients[1];
  check(
    "内部认证首次被拒后重读令牌重试：两次 authenticate 收到同一轮的同一个取消信号",
    h.tokens.length === 2 &&
      h.tokens[0] === "start-token" &&
      h.tokens[1] === "fresh-token" &&
      firstAttempt.authSignals.length === 1 &&
      secondAttempt.authSignals.length === 1 &&
      firstAttempt.authSignals[0] !== undefined &&
      firstAttempt.authSignals[0] === secondAttempt.authSignals[0] &&
      firstAttempt.authSignals[0].aborted === false,
    `tokens=${JSON.stringify(h.tokens)} signals=${firstAttempt.authSignals.length}/${secondAttempt.authSignals.length}`,
  );
  check(
    "令牌重读重试成功：第一次客户端回收一次、第二次客户端接管",
    firstAttempt.disposed === 1 &&
      secondAttempt.disposed === 0 &&
      h.internals.connection === "connected" &&
      h.internals.client === secondAttempt,
    `disposed=${firstAttempt.disposed}/${secondAttempt.disposed} ${stateOf(h)}`,
  );
  h.controller.dispose();
}
{
  // 取消路径：第二次认证卡在旧令牌请求上时停止连接——信号触发真实取消，客户端只回收一次。
  const gate = deferred<void>();
  const h = makeHarness((client, token) => {
    if (token === "start-token") client.authFailure = new DshAuthError("启动令牌已被轮换");
    if (token === "fresh-token") {
      client.holdAuth = gate.promise;
      client.honorAbort = true;
    }
  });
  h.setFreshToken((baseUrl) => (baseUrl === INTERNAL_INFO.baseUrl ? "fresh-token" : undefined));
  const connecting = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await flush();
  const firstAttempt = h.clients[0];
  const secondAttempt = h.clients[1];
  const round = h.internals.attempts.inFlight as ConnectionRound;
  const signal = secondAttempt.authSignals[0];
  check(
    "前置：令牌重读后的第二次认证正等待，且持有与第一轮相同的未中止信号",
    h.clients.length === 2 &&
      round !== undefined &&
      signal !== undefined &&
      signal === round.signal &&
      signal === firstAttempt.authSignals[0] &&
      signal.aborted === false &&
      firstAttempt.disposed === 1 &&
      secondAttempt.disposed === 0,
    `clients=${h.clients.length} aborted=${signal?.aborted} disposed=${firstAttempt.disposed}/${secondAttempt.disposed}`,
  );
  h.controller.stopReconnect();
  await flush();
  await connecting;
  await flush();
  check(
    "重读令牌重试途中停止：取消信号立即中止第二次认证、回收客户端，不写成错误态也不复活",
    signal?.aborted === true &&
      secondAttempt.disposed === 1 &&
      firstAttempt.disposed === 1 &&
      h.ensureCalls.length === 1 &&
      h.clients.length === 2 &&
      h.internals.connection === "stopped" &&
      h.internals.connectionDetail === undefined &&
      h.internals.attempts.autoReconnect === false &&
      h.internals.attempts.retryable === false &&
      h.internals.attempts.inFlight === undefined,
    `aborted=${signal?.aborted} disposed=${firstAttempt.disposed}/${secondAttempt.disposed} ensure=${h.ensureCalls.length} ${stateOf(h)}`,
  );
  gate.resolve();
  await flush();
  check(
    "取消已落定后旧认证的残留 promise 结算不再回收第二次、不改状态",
    secondAttempt.disposed === 1 && h.internals.connection === "stopped" && h.clients.length === 2,
    `disposed=${secondAttempt.disposed} ${stateOf(h)}`,
  );
  h.controller.dispose();
}

// ---------- 34. 模块面：作废 / 停止 / 释放立即触发取消信号并清掉 inFlight；旧轮迟到完成不碰新轮 ----------
{
  const h = moduleHarness();
  const oldGate = deferred<void>();
  let oldRound: ConnectionRound | undefined;
  const oldRun = h.attempts.run({ target: "internal", mayStart: false }, async (round) => {
    oldRound = round;
    await oldGate.promise;
  });
  check(
    "前置：轮次有未触发的取消信号且正在 inFlight",
    oldRound !== undefined && oldRound.signal.aborted === false && h.attempts.inFlight === oldRound,
  );
  h.attempts.retarget();
  check("retarget 同步触发旧轮的取消信号", oldRound?.signal.aborted === true);
  check("retarget 立即清掉在途记账（不等旧 body 结束）", h.attempts.inFlight === undefined);
  let oldFinished = false;
  void oldRun.then(() => {
    oldFinished = true;
  });
  await flush();
  check("作废即结算旧轮 finished：等它的并发调用方不被永不返回的旧认证卡住", oldFinished === true);

  const newGate = deferred<void>();
  const newClient = h.client("new");
  let newRound: ConnectionRound | undefined;
  const newRun = h.attempts.run({ target: "internal", mayStart: true }, async (round) => {
    newRound = round;
    round.adopt(newClient);
    await newGate.promise;
  });
  check("作废后立即可起新轮（旧 body 仍在跑也不阻塞）", h.attempts.inFlight === newRound && newRound?.stale() === false);
  oldGate.resolve();
  await flush();
  await oldRun;
  check(
    "旧轮迟到结束不清新轮的 inFlight，也不动新轮接管的客户端",
    h.attempts.inFlight === newRound && h.slot() === newClient && h.count("new") === 0,
    `inFlight=${String(h.attempts.inFlight === newRound)} slot=${String(h.slot() === newClient)} disposed=${h.count("new")}`,
  );
  newGate.resolve();
  await newRun;
  check("新轮正常结束后仍保留当前连接（只清 inFlight，不像旧轮那样被误收）", h.slot() === newClient && h.count("new") === 0);

  const stopped = moduleHarness();
  const stopGate = deferred<void>();
  let stopRound: ConnectionRound | undefined;
  const stopRun = stopped.attempts.run({ target: "internal", mayStart: false }, async (round) => {
    stopRound = round;
    await stopGate.promise;
  });
  stopped.attempts.stopByUser();
  check(
    "stopByUser 同步触发取消信号并清空 inFlight",
    stopRound?.signal.aborted === true && stopped.attempts.inFlight === undefined,
    `aborted=${stopRound?.signal.aborted} inFlight=${String(stopped.attempts.inFlight)}`,
  );
  stopGate.resolve();
  await stopRun;

  const released = moduleHarness();
  const releaseGate = deferred<void>();
  let releaseRound: ConnectionRound | undefined;
  const releaseRun = released.attempts.run({ target: "internal", mayStart: false }, async (round) => {
    releaseRound = round;
    await releaseGate.promise;
  });
  released.attempts.dispose();
  check(
    "dispose 同步触发取消信号并清空 inFlight（窗口释放不再等旧认证）",
    releaseRound?.signal.aborted === true && released.attempts.inFlight === undefined,
    `aborted=${releaseRound?.signal.aborted} inFlight=${String(released.attempts.inFlight)}`,
  );
  releaseGate.resolve();
  await releaseRun;
}

// ---------- 停止/重启确认返回：原控制连接与世代必须仍在，期间换代/用户停止不得执行旧确认 ----------
{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  await flush();
  let release: ((value: unknown) => void) | undefined;
  setWarningResponder((call) =>
    call.options?.modal === true && call.items.length === 1
      ? new Promise<unknown>((resolve) => {
          release = resolve;
        })
      : undefined,
  );
  const stopping = h.controller.stopServer();
  await flush();
  const asked = release !== undefined;
  h.setGeneration("g2");
  release?.(warningCalls[warningCalls.length - 1]?.items[0]);
  const requested = await stopping;
  check(
    "停止确认等待期间内部世代已变（新组）：旧停止确认不执行、不发 askSupervisor",
    asked && requested === false && !h.stopCalls.some((call) => call.askSupervisor === true),
    `asked=${asked} requested=${requested} stops=${JSON.stringify(h.stopCalls)}`,
  );
  setWarningResponder((call) => (call.options?.modal === true && call.items.length === 1 ? call.items[0] : undefined));
  h.controller.dispose();
  await flush();
}

{
  const h = makeHarness();
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_INFO);
  await first;
  await flush();
  let release: ((value: unknown) => void) | undefined;
  setWarningResponder((call) =>
    call.options?.modal === true && call.items.length === 1
      ? new Promise<unknown>((resolve) => {
          release = resolve;
        })
      : undefined,
  );
  const restarting = h.controller.restart();
  await flush();
  const asked = release !== undefined;
  h.controller.stopReconnect();
  release?.(warningCalls[warningCalls.length - 1]?.items[0]);
  await restarting;
  check(
    "重启确认等待期间用户停止：旧重启确认不执行、不请求管理器重启，连接保持已停止",
    asked && h.restartCalls.length === 0 && h.internals.connection === "stopped" && h.internals.attempts.autoReconnect === false,
    `asked=${asked} restarts=${JSON.stringify(h.restartCalls)} ${h.internals.connection} auto=${h.internals.attempts.autoReconnect}`,
  );
  setWarningResponder((call) => (call.options?.modal === true && call.items.length === 1 ? call.items[0] : undefined));
  h.controller.dispose();
  await flush();
}

if (failures > 0) {
  console.error(`\n✗ 连接尝试的账本与收场：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ 连接尝试的账本与收场（等待中停止 / 换目标留占用 / 当前客户端回调仍更新界面 / 旧回调不写状态 / 迟到完成不覆盖 / 迟到失败不当当前错误 / 收场恰好一次 / 过期轮次不许接管 / 过期轮次被放弃不撕新连接 / 外部目标不动连接 / 心跳不接回 / 显式重连 / 终止顺序 / 放弃不动别人的连接）全通过",
  );
  assert.ok(true);
}
