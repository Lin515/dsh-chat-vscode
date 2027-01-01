/**
 * 离线回归：明文 HTTP + 自定义 CA 的凭据确认，以及 controller 真实路径上的 CA 分工。
 *
 * 驱动真的 `ChatController`（`vscode` 由 esbuild alias 指到 [vscodeTestStub.ts](<vscodeTestStub.ts>)），
 * 只把管理器与客户端换成记账的替身：
 *  - `SupervisorManager` 的客户端创建 seam 记下每个客户端收到的 `(baseUrl, token, caFile)`；
 *  - 假管理器记下 `ensure()` / `stop()` / `probeUrl(url, target)` / `freshToken(expectedBaseUrl)`；
 *  - `vscode.window.showWarningMessage` 由 stub 记录 `(message, options, ...items)`，默认返回
 *    `undefined`（等同 ESC/关闭），场景可让用户点某个按钮（返回传入的那个按钮对象）。
 *
 * 覆盖的行为（逐条对着安全需求）：
 *  - 内部 self / peer 用 `internalCaFile`，外部保存 cookie / 启动令牌 / `setToken` 手输用
 *    `externalCaFile`，桌面端不读自定义 CA 也不弹明文确认；
 *  - 仅在「对应目标配置了 CA 且地址是明文 HTTP」时，在创建任何客户端 / 发送凭据前弹原生
 *    模态确认：使用 `MessageItem` 对象、允许按钮在最后、默认关闭/ESC/首项都不放行；
 *  - 同名新对象不能冒充用户点中允许项；取消不发送、不建客户端、不自动重试；
 *  - 允许只在当前连接生命周期内同目标同 origin 的自动重试复用；停止、换目标、换 origin
 *    重新确认；弹窗经过停止后迟到的允许作废；显式 `setToken` 每次都重新确认；
 *  - `openInBrowser` 内外混合时绝不把 `freshToken` 的内部令牌带到外部地址；带令牌的内部
 *    明文打开先确认，取消不打开浏览器（凭据不出站），已许可的同端点打开不重复弹；
 *  - 匿名探活（manager/controller 心跳）不弹确认、不创建客户端。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）。
 */
import type { DshClient } from "../src/dsh/client";
import {
  executedCommands,
  nativeErrors,
  openedExternalUrls,
  resetWarnings,
  setWarningResponder,
  warningCalls,
  type WarningCallRecord,
} from "./vscodeTestStub";

const { ChatController } = await import("../src/dsh/controller");
const { DshAuthError, DshLoginUnavailableError } = await import("../src/dsh/client");

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** 等排下的微任务与 setImmediate 跑完（替身 promise 都是立刻 settle 的）。 */
async function flush(): Promise<void> {
  for (let index = 0; index < 4; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(`等待条件超时：${label}`);
}

/** 下一次警告先挂起，由场景决定用户点了什么（或直接关闭/ESC）。 */
function holdNextWarning(): {
  call(): WarningCallRecord;
  resolve(value: unknown): void;
} {
  let recorded: WarningCallRecord | undefined;
  let settle: ((value: unknown) => void) | undefined;
  setWarningResponder((call) => {
    recorded = call;
    return new Promise<unknown>((resolve) => {
      settle = resolve;
    });
  });
  return {
    call(): WarningCallRecord {
      if (!recorded) throw new Error("尚未弹出警告");
      return recorded;
    },
    resolve(value: unknown): void {
      if (!settle) throw new Error("警告尚未进入等待");
      settle(value);
    },
  };
}

/** 允许紧随其后的每一次确认（用户点最后一个按钮）。 */
function allowWarningByDefault(): void {
  setWarningResponder((call) => call.items[call.items.length - 1]);
}

const INTERNAL_CA = "/certs/internal-ca.pem";
const EXTERNAL_CA = "/certs/external-ca.pem";
const INTERNAL_HTTPS = "https://internal.example/";
const INTERNAL_HTTP = "http://internal.example/";
const EXTERNAL_HTTPS = "https://external.example/";
const EXTERNAL_HTTP = "http://external.example/";
const INTERNAL_HTTPS_INFO = { baseUrl: INTERNAL_HTTPS, token: "start-token", ownership: "self" };
const EXTERNAL_HTTPS_INFO = { baseUrl: EXTERNAL_HTTPS, ownership: "external" };
const INTERNAL_HTTP_INFO = { baseUrl: INTERNAL_HTTP, token: "start-token", ownership: "self" };
const EXTERNAL_HTTP_INFO = { baseUrl: EXTERNAL_HTTP, ownership: "external" };

/**
 * 假客户端：不镜像 `DshClient`，只覆盖控制器连接路径真正用到的面。
 * 记下构造时收到的 `(baseUrl, token, caFile)`，以及 cookie、dispose 次数与状态回调。
 */
class FakeClient {
  disposed = 0;
  readonly usedCookies: string[] = [];
  authFailure: unknown;
  loginFailure: unknown;
  private cookie = "";
  private readonly listeners: ((state: string, error?: unknown) => void)[] = [];

  constructor(
    readonly baseUrl: string,
    readonly caFile: string | undefined,
    readonly token: string | undefined,
  ) {}

  async authenticate(): Promise<void> {
    if (this.authFailure !== undefined) throw this.authFailure;
    if (!this.cookie) this.cookie = "issued-cookie";
  }

  connect(): void {}
  onDidReceiveFrame(): void {}

  onDidChangeState(listener: (state: string, error?: unknown) => void): void {
    this.listeners.push(listener);
  }

  emit(state: string, error?: unknown): void {
    for (const listener of [...this.listeners]) listener(state, error);
  }

  async modelCatalog(): Promise<{ groups: unknown[] }> {
    return { groups: [] };
  }

  async listSessions(): Promise<{ items: unknown[] }> {
    if (this.loginFailure !== undefined) throw this.loginFailure;
    return { items: [] };
  }

  useSessionCookie(cookie: string): void {
    this.usedCookies.push(cookie);
    this.cookie = cookie;
  }

  get sessionCookie(): string {
    return this.cookie;
  }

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
  promptForToken: (baseUrl: string, retry: boolean) => Promise<string | undefined>;
  needsToken: boolean;
  connection: string;
  connectionDetail: string | undefined;
  client: { baseUrl: string } | undefined;
  target: { kind: string; mayStart: boolean } | undefined;
  pendingAuthBaseUrl: string | undefined;
  facts: { internalRunning: boolean; internalReady: boolean; internalConfigured: boolean; externalReachable: boolean };
  consent: () => {
    revision: number;
    isAuthorized(risk: { target: string; origin: string }): boolean;
  };
  attempts: { autoReconnect: boolean; retryable: boolean; inFlight: unknown };
  teardownStreams: () => void;
}

interface HarnessOptions {
  externalUrl?: string;
  configure?: (client: FakeClient, token?: string) => void;
}

function makeHarness(options: HarnessOptions = {}) {
  const clients: FakeClient[] = [];
  const stopCalls: { release?: boolean; cancelWait?: boolean; askSupervisor?: boolean }[] = [];
  const ensureCalls: { start?: boolean; target?: string }[] = [];
  const ensures: { resolve: (info: unknown) => void }[] = [];
  const probeUrlCalls: { url: string; target?: string }[] = [];
  const appliedSecurityCalls: {
    target: string;
    baseUrl: string;
    security: { internalCaFile?: string; externalCaFile?: string; trustSystemCertificates: boolean };
  }[] = [];
  const freshTokenCalls: string[] = [];
  let heartbeatHook: (() => void) | undefined;
  let statusInfo: unknown;
  let externalProbes = 0;
  let externalIsInternal = false;
  let freshTokenImpl: (expectedBaseUrl: string) => string | undefined = () => undefined;
  let storeSecretImpl: ((key: string, value: string) => Promise<void>) | undefined;
  const secretStore = new Map<string, string>();

  const server = {
    stop: (stopOptions: { release?: boolean; cancelWait?: boolean; askSupervisor?: boolean } = {}) => {
      stopCalls.push({ ...stopOptions });
      return Promise.resolve(stopOptions.askSupervisor === true);
    },
    ensure: (ensureOptions: { start?: boolean; target?: string }) => {
      ensureCalls.push({ ...ensureOptions });
      const gate = deferred<unknown>();
      ensures.push({ resolve: gate.resolve });
      return gate.promise;
    },
    probeRunning: async () => ({ supervisorAlive: true, serverAlive: true, externalIsInternal }),
    probeExternal: async () => {
      externalProbes += 1;
      // 显式切换外部前会做可达预检：假外部服务默认可达。
      return true;
    },
    probeUrl: (url: string, target?: string) => {
      probeUrlCalls.push({ url, target });
      return Promise.resolve(true);
    },
    probeDesktop: async () => ({ kind: "not-running" }),
    internalCaFile: INTERNAL_CA as string | undefined,
    externalCaFile: EXTERNAL_CA as string | undefined,
    trustSystemCertificates: true,
    applyClientSecurity: (
      target: string,
      baseUrl: string,
      security: { internalCaFile?: string; externalCaFile?: string; trustSystemCertificates: boolean },
    ) => {
      appliedSecurityCalls.push({ target, baseUrl, security });
      return true;
    },
    freshToken: (expectedBaseUrl: string) => {
      freshTokenCalls.push(expectedBaseUrl);
      return freshTokenImpl(expectedBaseUrl);
    },
    snapshot: () => ({
      target: undefined,
      status: statusInfo ? { state: "ready", info: statusInfo } : { state: "stopped" },
      connected: false,
      startAllowed: true,
      stoppedByUser: false,
      detachedByUser: false,
      stopping: false,
      remembered: false,
      externalUrl: server.externalUrl,
      commandConfigured: true,
    }),
    onHeartbeat: (hook: () => void) => {
      heartbeatHook = hook;
    },
    externalUrl: options.externalUrl ?? EXTERNAL_HTTPS,
    commandConfigured: true,
    desktopConfigured: false,
    activeBaseUrl: undefined as string | undefined,
    setAutoConnect: () => undefined,
    restart: async () => undefined,
    openDesktopApp: async () => undefined,
    dropDesktopProbe: () => undefined,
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
        if (storeSecretImpl) {
          await storeSecretImpl(key, value);
          return;
        }
        secretStore.set(key, value);
      },
    } as never,
    (baseUrl: string, token?: string, caFile?: string) => {
      const client = new FakeClient(baseUrl, caFile, token);
      options.configure?.(client, token);
      clients.push(client);
      return client as unknown as DshClient;
    },
  );
  const internals = controller as unknown as Internals;

  return {
    controller,
    internals,
    server,
    clients,
    ensureCalls,
    stopCalls,
    secretStore,
    probeUrlCalls,
    appliedSecurityCalls,
    externalProbes: () => externalProbes,
    setExternalIsInternal(value: boolean) {
      externalIsInternal = value;
    },
    freshTokenCalls,
    setFreshToken(fn: (expectedBaseUrl: string) => string | undefined) {
      freshTokenImpl = fn;
    },
    setSecretStoreImpl(fn: ((key: string, value: string) => Promise<void>) | undefined) {
      storeSecretImpl = fn;
    },
    resolveEnsure(index: number, info: unknown) {
      ensures[index].resolve(info);
    },
    async heartbeat() {
      heartbeatHook?.();
      await flush();
    },
  };
}

/** 直接调私有入口：openInBrowser 的宿主接线与普通 handle 帧等价，测试不搭 Webview 壳。 */
function openInBrowser(harness: ReturnType<typeof makeHarness>): Promise<void> {
  return (harness.controller as unknown as { openInBrowser(): Promise<void> }).openInBrowser();
}

function isMessageItem(value: unknown): value is { title: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { title?: unknown }).title === "string" &&
    (value as { title: string }).title.trim().length > 0
  );
}

function checkWarningShape(label: string, call: WarningCallRecord, origin: string): void {
  check(`${label}：以模态警告弹出`, call.options?.modal === true, JSON.stringify(call.options));
  check(
    `${label}：按钮都是 MessageItem 对象且允许项在最后`,
    call.items.length === 2 && call.items.every(isMessageItem) && call.items[0] !== call.items[call.items.length - 1],
    `items=${call.items.length}`,
  );
  check(
    `${label}：不自行传 isCloseAffordance（取消由 VS Code 自动附加）`,
    call.items.every((item) => !("isCloseAffordance" in (item as object))),
    JSON.stringify(call.items),
  );
  check(
    `${label}：提示只展示安全 origin，不含路径 / 查询 / 用户信息`,
    call.message.includes(origin) &&
      !call.message.includes("token=") &&
      !call.message.includes("leaked") &&
      !call.message.includes("private"),
    call.message,
  );
}

// ---------- 1. 匿名探活：明文 HTTP + 已配 CA 也不弹确认、不建客户端 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  await h.heartbeat();
  check("外部明文 + CA 配置：心跳匿名探测照常发起", h.externalProbes() > 0, `probes=${h.externalProbes()}`);
  check("匿名探测不弹明文确认", warningCalls.length === 0, `warnings=${warningCalls.length}`);
  check("匿名探测不建客户端", h.clients.length === 0 && h.ensureCalls.length === 0, `clients=${h.clients.length}`);
}

// ---------- 2. 内部 / peer：CA 分工 + 明文 HTTP 确认 ----------
for (const ownership of ["self", "peer"] as const) {
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  const round = h.controller.connectInternal();
  await flush();
  check(`前置（${ownership}）：内部 ensure 已发起`, h.ensureCalls.length === 1 && h.ensureCalls[0].target === "internal");
  h.resolveEnsure(0, { ...INTERNAL_HTTPS_INFO, ownership });
  await round;
  const client = h.clients[0];
  check(
    `内部 ${ownership} 客户端拿到 internalCaFile`,
    h.clients.length === 1 && client.caFile === INTERNAL_CA,
    `caFile=${String(client?.caFile)}`,
  );
  check(`内部 ${ownership} 仍用会合启动令牌`, client.token === "start-token", `token=${String(client.token)}`);
  check(`内部 ${ownership} HTTPS 不弹明文确认`, warningCalls.length === 0);
  check(`内部 ${ownership} 已连接`, h.internals.connection === "connected", h.internals.connection);
}

{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  const riskyInternal = "http://leaked:secret@internal.example/private/path?token=leaked";
  const gate = holdNextWarning();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, { baseUrl: riskyInternal, token: "start-token", ownership: "self" });
  await flush();
  check("内部明文 + internalCaFile：在创建客户端前弹确认", warningCalls.length === 1 && h.clients.length === 0, `warnings=${warningCalls.length} clients=${h.clients.length}`);
  checkWarningShape("内部明文确认", gate.call(), "http://internal.example");
  gate.resolve(gate.call().items[1]);
  await round;
  await flush();
  check(
    "内部允许后才创建客户端：带 internalCaFile 与会合令牌",
    h.clients.length === 1 && h.clients[0].caFile === INTERNAL_CA && h.clients[0].token === "start-token",
    `clients=${h.clients.length} ca=${String(h.clients[0]?.caFile)}`,
  );
  check("内部允许后正常连接", h.internals.connection === "connected", h.internals.connection);
}

{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  const gate = holdNextWarning();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, { baseUrl: INTERNAL_HTTP, token: "start-token", ownership: "peer" });
  await flush();
  check("peer 接入同一套后台同样按内部目标弹确认", warningCalls.length === 1 && h.clients.length === 0, `warnings=${warningCalls.length}`);
  gate.resolve(gate.call().items[1]);
  await round;
  check(
    "peer 允许后也用 internalCaFile 与会合令牌",
    h.clients.length === 1 && h.clients[0].caFile === INTERNAL_CA && h.clients[0].token === "start-token" && h.internals.connection === "connected",
    `ca=${String(h.clients[0]?.caFile)}`,
  );
}

{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  h.server.internalCaFile = undefined;
  h.server.externalCaFile = EXTERNAL_CA;
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_HTTP_INFO);
  await round;
  check("只在外部配了 CA：内部明文不弹确认", warningCalls.length === 0, `warnings=${warningCalls.length}`);
  check("没有内部 CA 时内部客户端不传 CA", h.clients.length === 1 && h.clients[0].caFile === undefined);
  check("内部明文无内部 CA 正常连接", h.internals.connection === "connected");
}

// ---------- 3. 外部 HTTPS 路径的 CA 分工：cookie / 令牌 / setToken handinput ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  const key = `dshChat.session.${EXTERNAL_HTTPS}`;
  h.secretStore.set(key, "saved-cookie");
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTPS_INFO);
  await round;
  check(
    "外部保存 cookie 路径用 externalCaFile 并真正带上 cookie",
    h.clients.length === 1 && h.clients[0].caFile === EXTERNAL_CA && h.clients[0].usedCookies.includes("saved-cookie"),
    `ca=${String(h.clients[0]?.caFile)} cookies=${JSON.stringify(h.clients[0]?.usedCookies)}`,
  );
  check("外部 HTTPS 路径不弹明文确认", warningCalls.length === 0 && h.internals.connection === "connected");
}

{
  resetWarnings();
  const tokens: (string | undefined)[] = [];
  let created = 0;
  let prompts = 0;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTPS,
    configure: (client, token) => {
      tokens.push(token);
      created += 1;
      if (created === 1) {
        client.listSessions = async () => {
          throw new DshAuthError("需要登录");
        };
      }
    },
  });
  h.internals.promptForToken = async () => {
    prompts += 1;
    return "entered";
  };
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTPS_INFO);
  await round;
  check(
    "外部令牌认证路径：首个无令牌客户端与手输令牌客户端都拿 externalCaFile",
    tokens.join(",") === ",entered" && h.clients.length === 2 && h.clients.every((client) => client.caFile === EXTERNAL_CA),
    `tokens=${JSON.stringify(tokens)} ca=${JSON.stringify(h.clients.map((client) => client.caFile))}`,
  );
  check("外部令牌认证成功连接并落会话 cookie", prompts === 1 && h.internals.connection === "connected" && h.secretStore.get(`dshChat.session.${EXTERNAL_HTTPS}`) === "issued-cookie");
  check("外部令牌路径 HTTPS 不弹明文确认", warningCalls.length === 0);
}

{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.server.internalCaFile = INTERNAL_CA;
  h.server.externalCaFile = undefined;
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await round;
  check("只在内部配了 CA：外部明文不弹确认", warningCalls.length === 0, `warnings=${warningCalls.length}`);
  check("没有外部 CA 时外部客户端不传 CA", h.clients.length === 1 && h.clients[0].caFile === undefined);
  check("外部明文无外部 CA 正常连接", h.internals.connection === "connected");
}

// ---------- 4. 桌面端：不读自定义 CA、不弹明文确认 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.server.desktopConfigured = true;
  const round = h.controller.connectDesktop();
  await flush();
  check("前置：桌面端 ensure 按 desktop 目标发起", h.ensureCalls.length === 1 && h.ensureCalls[0].target === "desktop");
  h.resolveEnsure(0, { baseUrl: "http://desktop.example/", cookie: "desktop-cookie", ownership: "desktop" });
  await round;
  await flush();
  check("桌面端即使明文 HTTP 且两边都配了 CA 也不弹确认", warningCalls.length === 0, `warnings=${warningCalls.length}`);
  check(
    "桌面端不读取自定义 CA（两个 CA 都不传），仍用自己的自铸票",
    h.clients.length === 1 && h.clients[0].caFile === undefined && h.clients[0].usedCookies.includes("desktop-cookie"),
    `ca=${String(h.clients[0]?.caFile)} cookies=${JSON.stringify(h.clients[0]?.usedCookies)}`,
  );
  check("桌面端正常连接", h.internals.connection === "connected", h.internals.connection);
}

// ---------- 5. 外部明文 HTTP + externalCaFile：各凭据路径先确认 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const key = `dshChat.session.${EXTERNAL_HTTP}`;
  h.secretStore.set(key, "saved-cookie");
  const gate = holdNextWarning();
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await flush();
  check("外部保存 cookie 路径：确认前不创建客户端、不发送 cookie", warningCalls.length === 1 && h.clients.length === 0, `warnings=${warningCalls.length} clients=${h.clients.length}`);
  checkWarningShape("外部 cookie 明文确认", gate.call(), "http://external.example");
  gate.resolve(gate.call().items[1]);
  await round;
  await flush();
  check(
    "外部允许后 cookie 客户端拿 externalCaFile 并使用保存的 cookie",
    h.clients.length === 1 && h.clients[0].caFile === EXTERNAL_CA && h.clients[0].usedCookies.includes("saved-cookie"),
    `ca=${String(h.clients[0]?.caFile)} cookies=${JSON.stringify(h.clients[0]?.usedCookies)}`,
  );
  check("外部 cookie 路径允许后连接成功且未删除保存的 cookie", h.internals.connection === "connected" && h.secretStore.get(key) === "saved-cookie");
}

{
  resetWarnings();
  const tokens: (string | undefined)[] = [];
  let prompts = 0;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTP,
    configure: (client, token) => {
      tokens.push(token);
      if (tokens.length === 1) {
        client.listSessions = async () => {
          throw new DshAuthError("需要登录");
        };
      }
    },
  });
  h.internals.promptForToken = async () => {
    prompts += 1;
    return "entered";
  };
  const gate = holdNextWarning();
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await flush();
  check(
    "外部令牌/手输路径：确认前不建客户端、不弹令牌输入框",
    warningCalls.length === 1 && h.clients.length === 0 && prompts === 0,
    `warnings=${warningCalls.length} clients=${h.clients.length} prompts=${prompts}`,
  );
  gate.resolve(gate.call().items[1]);
  await round;
  await flush();
  check(
    "外部令牌路径允许后才发无令牌试探并弹输入；两个客户端都用 externalCaFile",
    tokens.join(",") === ",entered" && prompts === 1 && h.clients.length === 2 && h.clients.every((client) => client.caFile === EXTERNAL_CA),
    `tokens=${JSON.stringify(tokens)} prompts=${prompts} ca=${JSON.stringify(h.clients.map((client) => client.caFile))}`,
  );
  check("外部令牌路径允许后连接成功、落会话 cookie", h.internals.connection === "connected" && h.secretStore.get(`dshChat.session.${EXTERNAL_HTTP}`) === "issued-cookie");
}

// ---------- 6. 默认取消 / 首项取消 / 同名对象 / 过期弹窗 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await round;
  await flush();
  check("默认关闭/ESC（undefined）：不创建客户端、不发送凭据", warningCalls.length === 1 && h.clients.length === 0, `warnings=${warningCalls.length} clients=${h.clients.length}`);
  check(
    "取消确认：停在按钮态、关闭自动重试",
    h.internals.connection === "stopped" && h.internals.attempts.retryable === false,
    `${h.internals.connection} retryable=${h.internals.attempts.retryable}`,
  );
  check(
    "取消确认按停止连接收场：向管理器交还占用",
    h.stopCalls.some((call) => call.release === true),
    JSON.stringify(h.stopCalls),
  );
  check("取消不写 secret / needsToken", h.secretStore.size === 0 && h.internals.needsToken === false);
  const ensuresBefore = h.ensureCalls.length;
  const warningsBefore = warningCalls.length;
  await h.heartbeat();
  check(
    "取消后心跳不自动重试、不重新弹窗、不创建客户端",
    h.ensureCalls.length === ensuresBefore && warningCalls.length === warningsBefore && h.clients.length === 0,
    `ensure=${h.ensureCalls.length - ensuresBefore} warnings=${warningCalls.length - warningsBefore}`,
  );
}

{
  resetWarnings();
  setWarningResponder((call) => call.items[0]);
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const commandMark = executedCommands.length;
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await round;
  await flush();
  check(
    "点首项「取消并检查设置」：不创建客户端、不重试",
    warningCalls.length === 1 && h.clients.length === 0 && h.internals.connection === "stopped" && h.internals.attempts.retryable === false,
    `clients=${h.clients.length} ${h.internals.connection}`,
  );
  check(
    "首项是安全的选择：只打开对应 CA 设置入口，不发起连接",
    executedCommands.slice(commandMark).some((command) => command === "workbench.action.openSettings"),
    JSON.stringify(executedCommands.slice(commandMark)),
  );
  check("点首项后没有写任何 secret", h.secretStore.size === 0);
}

{
  resetWarnings();
  // 标题相同但不是 VS Code 回传的那个按钮对象，不能冒充用户明确允许。
  setWarningResponder((call) => ({ ...(call.items[call.items.length - 1] as object) }));
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await round;
  await flush();
  check(
    "同名新对象不能冒充允许（只有记录里传入的那个按钮对象才放行）",
    warningCalls.length === 1 && h.clients.length === 0 && h.internals.connection === "stopped" && h.internals.attempts.retryable === false,
    `clients=${h.clients.length} ${h.internals.connection}`,
  );
}

{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const gate = holdNextWarning();
  const round = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await flush();
  check("前置：外部明文确认弹窗正在等待", warningCalls.length === 1 && h.clients.length === 0);
  h.controller.stopReconnect();
  check("确认弹窗等待中停止：界面回按钮态、不建客户端", h.internals.connection === "stopped" && h.clients.length === 0);
  gate.resolve(gate.call().items[1]);
  await round;
  await flush();
  check(
    "弹窗经停止后迟到的允许作废：不建客户端、不写许可、不改状态",
    h.clients.length === 0 && h.internals.connection === "stopped" && h.secretStore.size === 0,
    `clients=${h.clients.length} ${h.internals.connection}`,
  );
  allowWarningByDefault();
  const again = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(1, EXTERNAL_HTTP_INFO);
  await again;
  await flush();
  check(
    "迟到允许未缓存：再次连接重新弹确认，允许后才连接",
    warningCalls.length === 2 && h.clients.length === 1 && h.internals.connection === "connected",
    `warnings=${warningCalls.length} clients=${h.clients.length} ${h.internals.connection}`,
  );
}

// ---------- 7. 明确允许：仅同目标同 origin 的自动重试复用；停止 / 换 origin / 换目标重问 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const tokens: (string | undefined)[] = [];
  let created = 0;
  let prompts = 0;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTP,
    configure: (client, token) => {
      tokens.push(token);
      created += 1;
      if (created === 1) {
        client.listSessions = async () => {
          throw new DshAuthError("需要登录");
        };
      }
      if (created === 2) client.authFailure = new DshLoginUnavailableError();
    },
  });
  h.internals.promptForToken = async () => {
    prompts += 1;
    return "entered";
  };
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await first;
  await flush();
  check(
    "首次外部明文连接在允许后继续：登录暂不可用进入自动重试态",
    warningCalls.length === 1 &&
      prompts === 1 &&
      h.internals.connection === "connecting" &&
      h.internals.attempts.retryable === true,
    `warnings=${warningCalls.length} prompts=${prompts} ${h.internals.connection}`,
  );
  const retry = h.controller.ensureConnected({ start: false });
  await flush();
  h.resolveEnsure(1, EXTERNAL_HTTP_INFO);
  await retry;
  await flush();
  check(
    "同目标同 origin 的自动重试复用许可，不重复弹确认",
    warningCalls.length === 1,
    `warnings=${warningCalls.length}`,
  );
  check(
    "自动重试仍用 externalCaFile，并复用刚输入的令牌",
    tokens.join(",") === ",entered,entered" &&
      h.clients.length === 3 &&
      h.clients.every((client) => client.caFile === EXTERNAL_CA) &&
      h.internals.connection === "connected",
    `tokens=${JSON.stringify(tokens)} ca=${JSON.stringify(h.clients.map((client) => client.caFile))}`,
  );
  h.controller.stopReconnect();
  const afterStop = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(2, EXTERNAL_HTTP_INFO);
  await afterStop;
  await flush();
  check(
    "停止后再连接重新弹确认（旧许可不跨连接生命周期）",
    warningCalls.length === 2 && h.clients.length === 4 && h.internals.connection === "connected",
    `warnings=${warningCalls.length} clients=${h.clients.length} ${h.internals.connection}`,
  );
}

{
  resetWarnings();
  allowWarningByDefault();
  let created = 0;
  const h = makeHarness({
    configure: (client) => {
      created += 1;
      if (created === 1) client.authFailure = new DshLoginUnavailableError();
    },
  });
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, { baseUrl: "http://internal-a.example/", token: "start-token", ownership: "self" });
  await first;
  await flush();
  check(
    "前置：内部明文允许后因可重试错误进入自动重试态",
    warningCalls.length === 1 && h.internals.connection === "connecting" && h.internals.attempts.retryable === true,
    `warnings=${warningCalls.length} ${h.internals.connection}`,
  );
  const retry = h.controller.ensureConnected({ start: false });
  await flush();
  h.resolveEnsure(1, { baseUrl: "http://internal-b.example/", token: "start-token", ownership: "self" });
  await retry;
  await flush();
  check(
    "同目标但 origin 变化：自动重试重新弹确认",
    warningCalls.length === 2,
    `warnings=${warningCalls.length}`,
  );
  check(
    "origin 变化允许后新客户端连接新 origin，仍带 internalCaFile",
    h.clients.length === 2 &&
      h.clients[1].baseUrl === "http://internal-b.example/" &&
      h.clients[1].caFile === INTERNAL_CA &&
      h.internals.connection === "connected",
    `clients=${h.clients.length} base=${h.clients[1]?.baseUrl} ${h.internals.connection}`,
  );
}

{
  resetWarnings();
  allowWarningByDefault();
  const shared = "http://shared.example/";
  const h = makeHarness({ externalUrl: shared });
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, { baseUrl: shared, token: "start-token", ownership: "self" });
  await first;
  check("前置：内部明文允许后已连接", warningCalls.length === 1 && h.internals.connection === "connected");
  const second = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(1, { baseUrl: shared, ownership: "external" });
  await second;
  await flush();
  check(
    "换目标（同 origin 也）重新弹确认，外部用 externalCaFile",
    warningCalls.length === 2 &&
      h.clients.length === 2 &&
      h.clients[1].caFile === EXTERNAL_CA &&
      h.internals.connection === "connected",
    `warnings=${warningCalls.length} ca=${String(h.clients[1]?.caFile)}`,
  );
}

// ---------- 8. setToken 手输：每次都重新确认；取消只中止本动作；允许后后续连接复用 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await first;
  await flush();
  const key = `dshChat.session.${EXTERNAL_HTTP}`;
  check(
    "前置：外部明文连接在允许后建立并保存会话 cookie",
    warningCalls.length === 1 && h.clients.length === 1 && h.clients[0].caFile === EXTERNAL_CA && h.secretStore.get(key) === "issued-cookie" && h.internals.connection === "connected",
    `warnings=${warningCalls.length} clients=${h.clients.length} secret=${String(h.secretStore.get(key))}`,
  );

  let prompts = 0;
  h.internals.promptForToken = async () => {
    prompts += 1;
    return "entered";
  };

  // 8a. 取消确认：输入框已弹过，但 token 不发送，现有连接一个字都不动。
  const gate = holdNextWarning();
  const pendingCancel = h.controller.setToken();
  await waitFor(() => warningCalls.length === 2, "setToken 第一次确认");
  check(
    "setToken 即使同目标同 origin 已许可也重新确认（显式手输每次问）",
    warningCalls.length === 2 && h.clients.length === 1 && prompts === 1,
    `warnings=${warningCalls.length} clients=${h.clients.length} prompts=${prompts}`,
  );
  checkWarningShape("setToken 明文确认", gate.call(), "http://external.example");
  check("setToken 确认前不创建探测客户端、不发送手输令牌", h.clients.length === 1);
  const ensuresAfterConnect = h.ensureCalls.length;
  const secretBefore = h.secretStore.get(key);
  gate.resolve(gate.call().items[0]);
  await pendingCancel;
  await flush();
  check(
    "setToken 取消确认：只中止本动作，现有连接未收、不写 secret、不重开连接、不改 needsToken",
    h.clients.length === 1 &&
      h.clients[0].disposed === 0 &&
      h.internals.connection === "connected" &&
      h.ensureCalls.length === ensuresAfterConnect &&
      h.secretStore.get(key) === secretBefore &&
      h.internals.needsToken === false,
    `clients=${h.clients.length} disposed=${h.clients[0]?.disposed} ${h.internals.connection} ensures=${h.ensureCalls.length - ensuresAfterConnect}`,
  );

  // 8b. 明确允许：探测客户端带手输令牌与 externalCaFile，验证通过后重开连接，且后续连接复用许可。
  allowWarningByDefault();
  const pendingAllow = h.controller.setToken();
  await waitFor(() => warningCalls.length === 3, "setToken 第二次确认");
  await waitFor(() => h.clients.length === 2, "setToken 探测客户端");
  check("setToken 再次显式手输仍会重新弹确认", warningCalls.length === 3, `warnings=${warningCalls.length}`);
  check(
    "允许后探测客户端带手输令牌和 externalCaFile，且探测结束自行收掉",
    h.clients.length === 2 &&
      h.clients[1].token === "entered" &&
      h.clients[1].caFile === EXTERNAL_CA &&
      h.clients[1].disposed === 1,
    `token=${String(h.clients[1]?.token)} ca=${String(h.clients[1]?.caFile)} disposed=${h.clients[1]?.disposed}`,
  );
  await waitFor(() => h.ensureCalls.length === ensuresAfterConnect + 1, "setToken 后重开连接");
  check(
    "setToken 校验通过后以显式动作重开连接",
    h.ensureCalls[ensuresAfterConnect].start === true && h.ensureCalls[ensuresAfterConnect].target === "external",
    JSON.stringify(h.ensureCalls[ensuresAfterConnect]),
  );
  h.resolveEnsure(ensuresAfterConnect, EXTERNAL_HTTP_INFO);
  await pendingAllow;
  await flush();
  check(
    "setToken 后的自动连接复用刚取得的许可，不重复弹窗",
    warningCalls.length === 3 && h.clients.length === 3 && h.internals.connection === "connected",
    `warnings=${warningCalls.length} clients=${h.clients.length} ${h.internals.connection}`,
  );
  check(
    "setToken 后的连接用 externalCaFile，旧连接与探测客户端都已收掉",
    h.clients[2].caFile === EXTERNAL_CA &&
      h.clients[0].disposed === 1 &&
      h.clients[1].disposed === 1 &&
      h.clients[2].disposed === 0,
    `ca=${String(h.clients[2]?.caFile)} disposed=${h.clients.map((client) => client.disposed).join(",")}`,
  );
}

// ---------- 8c. setToken 尚无旧许可：成功后的同端点重连与 reconnectPeer 都只复用本次确认 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = async () => "entered";
  h.internals.target = { kind: "external", mayStart: false };
  // 原待认证端点：只有这种错误态或当前实际连着同一外部地址，setToken 成功后才会重连。
  h.internals.connection = "error";
  h.internals.needsToken = true;
  h.internals.pendingAuthBaseUrl = EXTERNAL_HTTP;
  const pending = h.controller.setToken();
  await waitFor(() => h.ensureCalls.length === 1, "setToken 后重开连接");
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await pending;
  await flush();
  check(
    "setToken 独立确认成功后，同生命周期同外部端点重连复用本次许可：只弹一次",
    warningCalls.length === 1 && h.internals.connection === "connected" && h.clients.length === 2,
    `warnings=${warningCalls.length} clients=${h.clients.length} ${h.internals.connection}`,
  );
  const peerReconnect = h.controller.reconnectPeer(EXTERNAL_HTTP_INFO);
  await waitFor(() => h.ensureCalls.length === 2, "reconnectPeer 重接");
  h.resolveEnsure(1, EXTERNAL_HTTP_INFO);
  await peerReconnect;
  await flush();
  check(
    "reconnectPeer 同端点自动重试保留许可、不重复弹窗",
    warningCalls.length === 1 && h.internals.connection === "connected" && h.clients.length === 3,
    `warnings=${warningCalls.length} clients=${h.clients.length} ${h.internals.connection}`,
  );
}

// ---------- 8d. setToken 的令牌已返回但生命周期已变：不再用旧 cookie 请求 /api ----------
{
  resetWarnings();
  allowWarningByDefault();
  const authGate = deferred<void>();
  let listCalls = 0;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTP,
    configure: (client, token) => {
      if (token !== "entered") return;
      const authenticate = client.authenticate.bind(client);
      client.authenticate = async () => {
        await authGate.promise;
        await authenticate();
      };
      client.listSessions = async () => {
        listCalls += 1;
        return { items: [] };
      };
    },
  });
  h.internals.promptForToken = async () => "entered";
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.connection = "connecting";
  const pending = h.controller.setToken();
  await waitFor(() => h.clients.length === 1, "setToken 探测客户端");
  h.controller.stopReconnect();
  authGate.resolve();
  await pending;
  await flush();
  check(
    "旧轮令牌返回后已过期：不再请求 /api、不写 cookie、不重连",
    listCalls === 0 && h.secretStore.size === 0 && h.ensureCalls.length === 0 && h.clients[0].disposed === 1,
    `list=${listCalls} secrets=${h.secretStore.size} ensures=${h.ensureCalls.length} disposed=${h.clients[0]?.disposed}`,
  );
}

// ---------- 8e. 外部认证终态（取消输入令牌）后，显式动作必须重新询问明文许可 ----------
{
  resetWarnings();
  allowWarningByDefault();
  let prompts = 0;
  let firstTokenClient = true;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTP,
    configure: (client, token) => {
      if (token === undefined && firstTokenClient) {
        firstTokenClient = false;
        client.listSessions = async () => {
          throw new DshAuthError("需要登录");
        };
      }
    },
  });
  h.internals.promptForToken = async () => {
    prompts += 1;
    return undefined;
  };
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await first;
  await flush();
  check(
    "外部明文允许后取消输入令牌：进入需用户动作的终态",
    warningCalls.length === 1 && prompts === 1 && h.internals.connection === "error" && h.internals.needsToken === true,
    `warnings=${warningCalls.length} prompts=${prompts} ${h.internals.connection} needsToken=${h.internals.needsToken}`,
  );
  check(
    "取消输入令牌的终态作废刚取得的明文许可",
    !h.internals.consent().isAuthorized({ target: "external", origin: "http://external.example" }),
  );
  h.internals.promptForToken = async () => "entered";
  const explicit = h.controller.ensureConnected({ start: true });
  await flush();
  h.resolveEnsure(1, EXTERNAL_HTTP_INFO);
  await waitFor(() => warningCalls.length === 2, "显式动作重新确认明文许可");
  await explicit;
  await flush();
  check(
    "认证终态后的新显式连接重新询问明文许可并连接成功",
    warningCalls.length === 2 && h.internals.connection === "connected",
    `warnings=${warningCalls.length} ${h.internals.connection}`,
  );
}

// ---------- 8f. 停后残留 external 目标：setToken 只保存凭据，不重连、不清待认证以外的状态 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = async () => "entered";
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await first;
  await flush();
  check(
    "前置：取消明文确认后停在按钮态且自动重连意图关闭",
    warningCalls.length === 1 && h.internals.connection === "stopped" && h.internals.attempts.autoReconnect === false,
    `warnings=${warningCalls.length} ${h.internals.connection} auto=${h.internals.attempts.autoReconnect}`,
  );
  allowWarningByDefault();
  await h.controller.setToken();
  await flush();
  check(
    "停后残留 external 目标：令牌校验成功也只保存凭据，不重连、不打断按钮态",
    h.internals.connection === "stopped" &&
      h.ensureCalls.length === 1 &&
      h.clients.length === 1 &&
      h.clients[0].disposed === 1 &&
      h.secretStore.get(`dshChat.session.${EXTERNAL_HTTP}`) === "issued-cookie" &&
      warningCalls.length === 2,
    `warnings=${warningCalls.length} clients=${h.clients.length} ensures=${h.ensureCalls.length} ${h.internals.connection}`,
  );
  check("用户停止后不再把残留目标标成待认证", h.internals.needsToken === false);
}

// ---------- 8f2. 原外部端点认证失败（待认证续连）：setToken 成功后只续连该端点 ----------
{
  resetWarnings();
  allowWarningByDefault();
  let promptCalls = 0;
  let firstAuthClient = true;
  const h = makeHarness({
    externalUrl: EXTERNAL_HTTP,
    configure: (client, token) => {
      if (token !== undefined || !firstAuthClient) return;
      firstAuthClient = false;
      client.listSessions = async () => {
        throw new DshAuthError("需要登录");
      };
    },
  });
  h.internals.promptForToken = async () => {
    promptCalls += 1;
    return promptCalls === 1 ? undefined : "entered";
  };
  const first = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await first;
  await flush();
  check(
    "前置：取消输入令牌后原外部端点进入待认证错误态",
    h.internals.connection === "error" && h.internals.needsToken === true && promptCalls === 1,
    `${h.internals.connection} needsToken=${h.internals.needsToken} prompts=${promptCalls}`,
  );
  const pending = h.controller.setToken();
  await waitFor(() => h.ensureCalls.length === 2, "待认证端点 setToken 后重连");
  check(
    "待认证续连：仅重连同端点且以显式动作重新打开自动重连",
    h.ensureCalls[1]?.target === "external" && h.ensureCalls[1]?.start === true && h.internals.attempts.autoReconnect === true,
    JSON.stringify(h.ensureCalls),
  );
  h.resolveEnsure(1, EXTERNAL_HTTP_INFO);
  await pending;
  await flush();
  check(
    "待认证续连成功：连上原外部端点并写入会话凭据",
    h.internals.connection === "connected" &&
      h.internals.target?.kind === "external" &&
      h.secretStore.get(`dshChat.session.${EXTERNAL_HTTP}`) === "issued-cookie",
    `${h.internals.connection} target=${h.internals.target?.kind} secret=${String(h.secretStore.get(`dshChat.session.${EXTERNAL_HTTP}`))}`,
  );
}

// 外部证书错误只暂停普通心跳；配置变化与面板刷新仍可匿名探测，但不得发起连接。
{
  const { DshTlsError } = await import("../src/dsh/transport");
  const h = makeHarness();
  h.server.probeExternal = async () => { throw new DshTlsError("untrusted"); };
  await h.controller.autoConnect(true);
  check("前置：外部 TLS 失败停在错误态", h.internals.connectionDetail === "@tlsUntrusted");
  const probed: string[] = [];
  h.server.probeExternal = async () => {
    probed.push(h.server.externalUrl);
    return true;
  };
  h.server.externalUrl = "https://replacement.example/";
  h.controller.serviceSettingsChanged();
  await flush();
  check("外部 TLS 错误后更换地址：只读复核新地址", probed.length === 1 && probed[0] === h.server.externalUrl && h.controller.controlPanelState.externalReachable);
  await h.controller.refreshControlPanel();
  check("手动刷新仍复核外部地址", probed.length === 2 && probed[1] === h.server.externalUrl);
  await h.heartbeat();
  check("复核不解除 TLS 终态的自动重试限制", probed.length === 2 && h.ensureCalls.length === 0 && h.clients.length === 0 && h.internals.connection === "error");
  h.controller.dispose();
}

// 替换令牌失败不表示同址现有会话失效。
{
  resetWarnings();
  const h = makeHarness({
    configure(client, token) {
      if (token) client.authFailure = new DshAuthError("测试令牌被拒");
    },
  });
  const connect = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTPS_INFO);
  await connect;
  h.internals.promptForToken = async () => "rejected";
  await h.controller.setToken();
  check(
    "替换同址令牌失败：提示失败，保留有效连接，不标记待认证",
    warningCalls.length === 1 && h.clients.length === 2 && h.clients[1].disposed === 1 &&
      h.internals.client === h.clients[0] && h.internals.connection === "connected" &&
      !h.internals.needsToken && h.internals.pendingAuthBaseUrl === undefined && h.ensureCalls.length === 1,
  );
  h.controller.dispose();
}

// ---------- 8f3. 已连着外部 A、配置改到 B：setToken(B) 只存凭据，不打断当前 A 连接 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = async () => "entered";
  const connect = h.controller.connectExternal();
  await flush();
  h.resolveEnsure(0, EXTERNAL_HTTP_INFO);
  await connect;
  await flush();
  const original = h.clients[0];
  const other = "http://other.example/";
  h.server.externalUrl = other;
  h.controller.serviceSettingsChanged();
  await h.controller.setToken();
  await flush();
  check(
    "当前外部 A 仍在连接时给新配置地址 B 设置令牌：只保存 B 的凭据，A 连接不被收掉或重连",
    h.internals.connection === "connected" &&
      h.internals.client === original &&
      original.disposed === 0 &&
      h.clients.filter((client) => client.baseUrl === EXTERNAL_HTTP).length === 1 &&
      h.ensureCalls.length === 1 &&
      h.secretStore.get(`dshChat.session.${other}`) === "issued-cookie",
    `ensures=${h.ensureCalls.length} clients=${h.clients.map((client) => `${client.baseUrl}:${client.disposed}`).join(",")} ${h.internals.connection}`,
  );
}

// ---------- 8f4. 延迟输入期间同一地址被内部服务接管：发送令牌前复核归属，不发凭据 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const tokenGate = deferred<string | undefined>();
  let promptStarted = false;
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = () => {
    promptStarted = true;
    return tokenGate.promise;
  };
  const pending = h.controller.setToken();
  await waitFor(() => promptStarted, "setToken 等待输入令牌");
  h.setExternalIsInternal(true);
  tokenGate.resolve("entered");
  await pending;
  await flush();
  check(
    "延迟输入后内部服务接管同一地址：发送令牌前复核归属，不建探测客户端、不发令牌、不写 secret",
    h.clients.length === 0 && h.secretStore.size === 0 && h.ensureCalls.length === 0 && warningCalls.length === 0,
    `clients=${h.clients.length} secrets=${h.secretStore.size} ensures=${h.ensureCalls.length} warnings=${warningCalls.length}`,
  );
}

// ---------- 8i. 已处 stopped 的再次终态收场、以及 ensureConnected 目标切换，都让等待中的显式动作过期 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const tokenGate = deferred<string | undefined>();
  let prompts = 0;
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = () => {
    prompts += 1;
    return tokenGate.promise;
  };
  h.internals.target = undefined;
  h.internals.connection = "stopped";
  const pending = h.controller.setToken();
  await waitFor(() => prompts === 1, "setToken 等待输入令牌");
  const stopped = await h.controller.stopServer();
  check(
    "无目标且已处 stopped：stopServer 是失效 no-op，不提前作废等待中的 setToken",
    stopped === false,
    `stopped=${stopped}`,
  );
  // 真正过期等待的是已知终结（守护进程亲口告别），不是没有控制连接时的无效停止调用。
  h.controller.onServerStatus({ state: "stopped", detail: "supervisor stop", cause: "stop" } as never);
  await flush();
  tokenGate.resolve("entered");
  await pending;
  await flush();
  check(
    "守护进程已知终结后：等待输入的 setToken 旧应答作废",
    warningCalls.length === 0 &&
      h.clients.length === 0 &&
      h.ensureCalls.length === 0 &&
      h.secretStore.size === 0,
    `warnings=${warningCalls.length} clients=${h.clients.length} ensures=${h.ensureCalls.length} secrets=${h.secretStore.size}`,
  );
}

{
  resetWarnings();
  allowWarningByDefault();
  const tokenGate = deferred<string | undefined>();
  let prompts = 0;
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = () => {
    prompts += 1;
    return tokenGate.promise;
  };
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.connection = "stopped";
  const pending = h.controller.setToken();
  await waitFor(() => prompts === 1, "setToken 等待输入令牌（目标切换前）");
  const switching = h.controller.ensureConnected({ start: true, target: "desktop" });
  await waitFor(
    () => h.ensureCalls.length === 1 && h.ensureCalls[0].target === "desktop",
    "切到 desktop 等待 ensure",
  );
  tokenGate.resolve("entered");
  await pending;
  await flush();
  check(
    "ensureConnected 目标切到 desktop 后，等待输入的 setToken 旧应答在 ensure 返回前就作废",
    warningCalls.length === 0 &&
      h.clients.length === 0 &&
      h.secretStore.size === 0 &&
      h.internals.target?.kind === "desktop",
    `warnings=${warningCalls.length} clients=${h.clients.length} secrets=${h.secretStore.size} target=${h.internals.target?.kind}`,
  );
  h.resolveEnsure(0, { baseUrl: "http://desktop.example/", cookie: "desktop-cookie", ownership: "desktop" });
  await switching;
  await flush();
  check(
    "目标切换后的连接照常建立，旧 setToken 没有建客户端、写 secret 或弹确认",
    warningCalls.length === 0 &&
      h.clients.length === 1 &&
      h.clients[0].usedCookies.includes("desktop-cookie") &&
      h.secretStore.size === 0 &&
      h.internals.connection === "connected",
    `warnings=${warningCalls.length} clients=${h.clients.length} secrets=${h.secretStore.size} ${h.internals.connection}`,
  );
}

// ---------- 8g. setToken 尚无 target：只校验保存凭据，不自动连任何目标（用户 2027 口径） ----------
for (const [label, externalReachable] of [
  ["外部可达", true],
  ["外部不可达、内部已就绪", false],
] as const) {
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = async () => "entered";
  h.internals.target = undefined;
  h.internals.connection = "stopped";
  h.internals.facts.internalRunning = true;
  h.internals.facts.internalReady = true;
  h.internals.facts.internalConfigured = true;
  h.internals.facts.externalReachable = externalReachable;
  const key = `dshChat.session.${EXTERNAL_HTTP}`;
  h.internals.needsToken = true;
  h.internals.pendingAuthBaseUrl = EXTERNAL_HTTP;
  await h.controller.setToken();
  await flush();
  check(
    `8g ${label}：尚无目标时令牌校验成功只保存会话凭据、清掉旧待认证标记，不按选路自动连接`,
    h.secretStore.get(key) === "issued-cookie" &&
      h.internals.needsToken === false &&
      h.internals.pendingAuthBaseUrl === undefined &&
      h.ensureCalls.length === 0 &&
      h.internals.connection === "stopped" &&
      h.internals.target === undefined &&
      h.clients.length === 1 &&
      h.clients[0].disposed === 1,
    `secret=${String(h.secretStore.get(key))} ensures=${h.ensureCalls.length} ${h.internals.connection} clients=${h.clients.length}`,
  );
  check(
    `8g ${label}：只问一次明文确认，未把许可写入任何连接账本`,
    warningCalls.length === 1 &&
      !h.internals.consent().isAuthorized({ target: "external", origin: "http://external.example" }) &&
      !h.internals.consent().isAuthorized({ target: "internal", origin: "http://external.example" }),
    `warnings=${warningCalls.length}`,
  );
}

// ---------- 8g2. 当前连着内部：设置外部令牌成功清掉旧待认证标记，但不重连、不打断内部连接 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_HTTPS_INFO);
  await round;
  await flush();
  const original = h.clients[0];
  h.internals.needsToken = true;
  h.internals.pendingAuthBaseUrl = EXTERNAL_HTTPS;
  h.internals.promptForToken = async () => "entered";
  await h.controller.setToken();
  await flush();
  check(
    "8g2 当前连着内部时设置外部令牌成功：校验并保存凭据、清掉旧待认证标记、不重连不打断内部连接",
    h.secretStore.get(`dshChat.session.${EXTERNAL_HTTPS}`) === "issued-cookie" &&
      h.internals.needsToken === false &&
      h.internals.pendingAuthBaseUrl === undefined &&
      h.ensureCalls.length === 1 &&
      h.appliedSecurityCalls.length === 1 &&
      h.internals.connection === "connected" &&
      h.internals.client === original &&
      original.disposed === 0,
    `secret=${String(h.secretStore.get(`dshChat.session.${EXTERNAL_HTTPS}`))} needsToken=${h.internals.needsToken} pending=${String(h.internals.pendingAuthBaseUrl)} ensures=${h.ensureCalls.length} appliedCalls=${h.appliedSecurityCalls.length} ${h.internals.connection} disposed=${original.disposed}`,
  );
  h.controller.stopReconnect();
  await flush();
}

// ---------- 8g3. 外部地址确实变化：旧认证标记与 503 重试关联不带去新地址；同地址/仅尾斜杠不同保留 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const internals = h.internals as unknown as { loginRetry?: unknown };
  h.internals.needsToken = true;
  h.internals.pendingAuthBaseUrl = EXTERNAL_HTTP;
  internals.loginRetry = { baseUrl: EXTERNAL_HTTP, token: "old-token" };
  h.controller.serviceSettingsChanged();
  check(
    "8g3 外部地址未变：serviceSettingsChanged 保留同地址待认证标记与重试关联",
    h.internals.needsToken === true &&
      h.internals.pendingAuthBaseUrl === EXTERNAL_HTTP &&
      internals.loginRetry !== undefined,
    `needsToken=${h.internals.needsToken} pending=${String(h.internals.pendingAuthBaseUrl)} retry=${String(internals.loginRetry)}`,
  );
  const trailingOnly = EXTERNAL_HTTP.replace(/\/+$/u, "");
  h.server.externalUrl = trailingOnly;
  h.controller.serviceSettingsChanged();
  check(
    "8g3 仅差尾斜杠不算地址变化：仍保留同地址待认证标记",
    h.internals.needsToken === true &&
      h.internals.pendingAuthBaseUrl !== undefined &&
      internals.loginRetry !== undefined,
    `needsToken=${h.internals.needsToken} pending=${String(h.internals.pendingAuthBaseUrl)} retry=${String(internals.loginRetry)}`,
  );
  const other = "http://other.example/";
  h.server.externalUrl = other;
  h.controller.serviceSettingsChanged();
  check(
    "8g3 外部地址确实变化：清掉旧地址的 needsToken / pendingAuthBaseUrl / 503 重试关联，不发连接",
    h.internals.needsToken === false &&
      h.internals.pendingAuthBaseUrl === undefined &&
      internals.loginRetry === undefined &&
      h.ensureCalls.length === 0,
    `needsToken=${h.internals.needsToken} pending=${String(h.internals.pendingAuthBaseUrl)} retry=${String(internals.loginRetry)} ensures=${h.ensureCalls.length}`,
  );
}

// ---------- 8g4. setToken 首次归属复核尚未返回就停止：不再弹输入框、不发凭据 ----------
{
  resetWarnings();
  const gate = deferred<void>();
  let probeCalls = 0;
  const h = makeHarness({ externalUrl: EXTERNAL_HTTPS });
  let prompts = 0;
  h.internals.promptForToken = async () => {
    prompts += 1;
    return "entered";
  };
  h.server.probeRunning = async () => {
    probeCalls += 1;
    if (probeCalls === 1) await gate.promise;
    return { supervisorAlive: true, serverAlive: true, externalIsInternal: false };
  };
  const pending = h.controller.setToken();
  await flush();
  check("8g4 前置：setToken 卡在首次归属复核，尚未弹输入框", probeCalls === 1 && prompts === 0, `probes=${probeCalls} prompts=${prompts}`);
  h.controller.stopReconnect();
  gate.resolve();
  await pending;
  await flush();
  check(
    "8g4 首次归属复核期间已停止：不再弹令牌输入框、不建探测客户端、不写 secret",
    prompts === 0 && h.clients.length === 0 && h.secretStore.size === 0,
    `prompts=${prompts} clients=${h.clients.length} secrets=${h.secretStore.size}`,
  );
}

// ---------- 8g5. 显式重连内部（ensure 复用控制连接）：按新客户端创建时的安全参数写回已采用配置 ----------
{
  resetWarnings();
  let h!: ReturnType<typeof makeHarness>;
  let mutateBeforeSuccess = false;
  h = makeHarness({
    externalUrl: EXTERNAL_HTTPS,
    configure: (client) => {
      if (!mutateBeforeSuccess) return;
      client.modelCatalog = async () => {
        // 新客户端已按 new-internal-ca 创建；成功之前配置又改，写回的必须是创建时的快照。
        h.server.internalCaFile = "/certs/later-internal-ca.pem";
        h.server.trustSystemCertificates = true;
        return { groups: [] };
      };
    },
  });
  h.server.internalCaFile = "/certs/old-internal-ca.pem";
  h.server.trustSystemCertificates = true;
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_HTTPS_INFO);
  await first;
  await flush();
  h.server.internalCaFile = "/certs/new-internal-ca.pem";
  h.server.trustSystemCertificates = false;
  mutateBeforeSuccess = true;
  const again = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(1, INTERNAL_HTTPS_INFO);
  await again;
  await flush();
  const applied = h.appliedSecurityCalls;
  const last = applied[applied.length - 1];
  check(
    "8g5 内部重连复用控制连接：客户端按新 CA/信任创建，成功时写回创建时的安全快照（不是成功时又改的配置）",
    h.ensureCalls.length === 2 &&
      h.clients.length === 2 &&
      h.clients[1]?.caFile === "/certs/new-internal-ca.pem" &&
      applied.length === 2 &&
      last?.target === "internal" &&
      last.baseUrl === INTERNAL_HTTPS_INFO.baseUrl &&
      last.security.internalCaFile === "/certs/new-internal-ca.pem" &&
      last.security.trustSystemCertificates === false &&
      h.internals.connection === "connected",
    `ensures=${h.ensureCalls.length} clients=${h.clients.map((c) => String(c.caFile)).join(",")} applied=${JSON.stringify(applied)} ${h.internals.connection}`,
  );
  h.controller.stopReconnect();
  await flush();
}

// ---------- 8g6. 内部重连在成功前被停止：不得写回新安全参数 ----------
{
  resetWarnings();
  let h!: ReturnType<typeof makeHarness>;
  let holdModels = false;
  let releaseModels: (() => void) | undefined;
  h = makeHarness({
    externalUrl: EXTERNAL_HTTPS,
    configure: (client) => {
      if (!holdModels) return;
      client.modelCatalog = async () => {
        await new Promise<void>((resolve) => {
          releaseModels = resolve;
        });
        return { groups: [] };
      };
    },
  });
  h.server.internalCaFile = "/certs/old-internal-ca.pem";
  const first = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_HTTPS_INFO);
  await first;
  await flush();
  h.server.internalCaFile = "/certs/new-internal-ca.pem";
  holdModels = true;
  const again = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(1, INTERNAL_HTTPS_INFO);
  await flush();
  const waiting = h.clients.length === 2 && releaseModels !== undefined && h.appliedSecurityCalls.length === 1;
  h.controller.stopReconnect();
  releaseModels?.();
  await again;
  await flush();
  check(
    "8g6 内部重连在成功前已停止：新客户端作废，不写回它的安全参数",
    waiting && h.appliedSecurityCalls.length === 1 && h.internals.connection === "stopped",
    `waiting=${waiting} applied=${JSON.stringify(h.appliedSecurityCalls)} ${h.internals.connection}`,
  );
}

// ---------- 8h. setToken 保存会话失败：本地化原生错误、不泄密、不重连不写授权；过期静默 ----------
{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  const token = "manual-secret-token";
  h.internals.promptForToken = async () => token;
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.connection = "stopped";
  h.setSecretStoreImpl(async (_key, value) => {
    throw new Error(`secret store failed for ${token} / ${value}`);
  });
  const errorsBefore = nativeErrors.length;
  await h.controller.setToken();
  await flush();
  const shown = nativeErrors.slice(errorsBefore);
  check(
    "setToken 保存会话失败：弹原生错误提示且不泄露令牌 / cookie / 底层错误原文",
    shown.length === 1 &&
      shown[0].includes("Could not save the DSH session cookie securely") &&
      !shown[0].includes(token) &&
      !shown[0].includes("issued-cookie") &&
      !shown[0].includes("secret store failed"),
    JSON.stringify(shown),
  );
  check(
    "setToken 保存会话失败：不重连、不保留授权、探测客户端已收掉",
    h.ensureCalls.length === 0 &&
      h.secretStore.size === 0 &&
      h.clients.length === 1 &&
      h.clients[0].disposed === 1 &&
      h.internals.connection === "stopped" &&
      !h.internals.consent().isAuthorized({ target: "external", origin: "http://external.example" }),
    `ensures=${h.ensureCalls.length} secrets=${h.secretStore.size} clients=${h.clients.length} disposed=${h.clients[0]?.disposed} ${h.internals.connection}`,
  );
}

{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.internals.promptForToken = async () => "entered";
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.connection = "connecting";
  const started = deferred<void>();
  const release = deferred<void>();
  h.setSecretStoreImpl(async () => {
    started.resolve();
    await release.promise;
    throw new Error("secret store failed after lifecycle changed");
  });
  const errorsBefore = nativeErrors.length;
  const pending = h.controller.setToken();
  let storeStarted = false;
  void started.promise.then(() => {
    storeStarted = true;
  });
  await waitFor(() => storeStarted, "setToken 进入会话保存");
  h.controller.stopReconnect();
  release.resolve();
  await pending;
  await flush();
  check(
    "过期的 setToken 保存失败静默：不弹提示、不重连、不写 secret / 授权",
    nativeErrors.length === errorsBefore &&
      h.ensureCalls.length === 0 &&
      h.secretStore.size === 0 &&
      h.internals.connection === "stopped" &&
      !h.internals.consent().isAuthorized({ target: "external", origin: "http://external.example" }),
    `errors=${nativeErrors.length - errorsBefore} ensures=${h.ensureCalls.length} secrets=${h.secretStore.size} ${h.internals.connection}`,
  );
}

// ---------- 9. openInBrowser：内外混合不带内部令牌；带令牌的明文打开先确认 ----------
{
  resetWarnings();
  const h = makeHarness({ externalUrl: EXTERNAL_HTTP });
  h.server.activeBaseUrl = INTERNAL_HTTP;
  h.internals.target = { kind: "external", mayStart: false };
  h.internals.client = { baseUrl: EXTERNAL_HTTP };
  h.setFreshToken(() => "INTERNAL-STARTUP-TOKEN");
  const before = openedExternalUrls.length;
  await openInBrowser(h);
  const opened = openedExternalUrls.slice(before);
  check(
    "外部目标在浏览器打开：绝不为外部地址读取内部会合令牌",
    h.freshTokenCalls.length === 0,
    JSON.stringify(h.freshTokenCalls),
  );
  check(
    "只打开外部地址，不带内部启动令牌（即使会合文件里仍有内部令牌）",
    opened.length === 1 &&
      opened[0].startsWith(EXTERNAL_HTTP) &&
      !opened[0].includes("INTERNAL-STARTUP-TOKEN") &&
      !/[?&]token=/.test(opened[0]),
    JSON.stringify(opened),
  );
  check("没有令牌要发送的明文外部地址：不弹凭据确认", warningCalls.length === 0);

  // 没有客户端时，目标为外部也应用外部地址，不拿过期的内部 activeBaseUrl。
  h.internals.client = undefined;
  const before2 = openedExternalUrls.length;
  await openInBrowser(h);
  const opened2 = openedExternalUrls.slice(before2);
  check(
    "外部目标无客户端时用 externalUrl，不用过期的内部 activeBaseUrl",
    opened2.length === 1 && opened2[0].startsWith(EXTERNAL_HTTP) && !/[?&]token=/.test(opened2[0]),
    JSON.stringify(opened2),
  );
  check("仍不读取内部令牌", h.freshTokenCalls.length === 0);
}

{
  resetWarnings();
  const h = makeHarness();
  h.server.activeBaseUrl = INTERNAL_HTTPS;
  h.internals.target = { kind: "internal", mayStart: false };
  h.setFreshToken((expectedBaseUrl) => (expectedBaseUrl === INTERNAL_HTTPS ? "internal-token" : undefined));
  const before = openedExternalUrls.length;
  await openInBrowser(h);
  const opened = openedExternalUrls.slice(before);
  check(
    "内部目标 HTTPS：在浏览器打开仍携带与地址匹配的会合令牌",
    opened.length === 1 &&
      opened[0] === `${INTERNAL_HTTPS}?token=internal-token` &&
      h.freshTokenCalls.includes(INTERNAL_HTTPS) &&
      warningCalls.length === 0,
    JSON.stringify(opened),
  );
}

{
  resetWarnings();
  const h = makeHarness();
  h.server.activeBaseUrl = INTERNAL_HTTP;
  h.internals.target = { kind: "internal", mayStart: false };
  h.setFreshToken((expectedBaseUrl) => (expectedBaseUrl === INTERNAL_HTTP ? "fresh-internal-token" : undefined));
  const gate = holdNextWarning();
  const before = openedExternalUrls.length;
  const pending = openInBrowser(h);
  await waitFor(() => warningCalls.length === 1, "openInBrowser 明文确认");
  check("内部明文带令牌在浏览器打开：先弹模态确认，确认前不打开浏览器", openedExternalUrls.length === before);
  checkWarningShape("浏览器打开明文确认", gate.call(), "http://internal.example");
  gate.resolve(gate.call().items[0]);
  await pending;
  await flush();
  check("取消确认后不打开浏览器、不向外发送令牌", openedExternalUrls.length === before, JSON.stringify(openedExternalUrls.slice(before)));

  allowWarningByDefault();
  const beforeAllow = openedExternalUrls.length;
  await openInBrowser(h);
  await flush();
  const openedAfterAllow = openedExternalUrls.slice(beforeAllow);
  check(
    "允许后打开带令牌的内部地址",
    warningCalls.length === 2 &&
      openedAfterAllow.length === 1 &&
      openedAfterAllow[0] === `${INTERNAL_HTTP}?token=fresh-internal-token`,
    JSON.stringify(openedAfterAllow),
  );

  const beforeIndependent = openedExternalUrls.length;
  await openInBrowser(h);
  await flush();
  const openedIndependent = openedExternalUrls.slice(beforeIndependent);
  check(
    "独立打开的一次性允许不写入连接许可：再次打开仍要重新确认",
    warningCalls.length === 3 &&
      openedIndependent.length === 1 &&
      openedIndependent[0] === `${INTERNAL_HTTP}?token=fresh-internal-token`,
    `warnings=${warningCalls.length} opened=${JSON.stringify(openedIndependent)}`,
  );

  h.setFreshToken(() => undefined);
  const beforeBare = openedExternalUrls.length;
  await openInBrowser(h);
  await flush();
  const openedBare = openedExternalUrls.slice(beforeBare);
  check(
    "没有令牌可带时只打开裸地址，不再弹确认",
    warningCalls.length === 3 && openedBare.length === 1 && openedBare[0] === INTERNAL_HTTP,
    `warnings=${warningCalls.length} opened=${JSON.stringify(openedBare)}`,
  );
}

{
  resetWarnings();
  allowWarningByDefault();
  const h = makeHarness();
  const round = h.controller.connectInternal();
  await flush();
  h.resolveEnsure(0, INTERNAL_HTTP_INFO);
  await round;
  await flush();
  check(
    "前置：内部明文连接经确认建立（同 target+origin 的连接许可已生效）",
    warningCalls.length === 1 && h.internals.connection === "connected",
    `warnings=${warningCalls.length} ${h.internals.connection}`,
  );
  h.setFreshToken((expectedBaseUrl) => (expectedBaseUrl === INTERNAL_HTTP ? "active-internal-token" : undefined));
  const before = openedExternalUrls.length;
  await openInBrowser(h);
  await flush();
  const opened = openedExternalUrls.slice(before);
  check(
    "活跃连接同 target+origin 已授权：浏览器打开带令牌直接复用连接许可、不重复弹窗",
    warningCalls.length === 1 &&
      opened.length === 1 &&
      opened[0] === `${INTERNAL_HTTP}?token=active-internal-token`,
    `warnings=${warningCalls.length} opened=${JSON.stringify(opened)}`,
  );
}

// ---------- 10. 管理器：重复同端点状态帧不得覆盖已采用的旧安全参数、清掉待生效项 ----------
{
  const { SupervisorManager } = await import("../src/dsh/supervisorManager");
  const manager = new SupervisorManager({
    url: "",
    command: "dsh web --old",
    group: "tls-pending-applied",
    internalCaFile: "/certs/old-internal-ca.pem",
    externalCaFile: "/certs/old-external-ca.pem",
    trustSystemCertificates: true,
    log: () => undefined,
    launcher: (async () => ({ ok: true as const })) as never,
  });
  const internals = manager as unknown as {
    state: unknown;
    onStatePush(next: unknown, clients?: number): void;
  };
  const state = {
    version: 1,
    supervisorPid: 9001,
    startedAt: 100,
    serverPid: 9002,
    baseUrl: "http://127.0.0.1:43999/",
    token: "token",
    command: "dsh web --old",
    idleSec: 10,
    socket: "dead",
    starting: false,
  };
  internals.onStatePush(state, 1);
  const first = manager.appliedServiceSettings;
  manager.updateServiceSettings({
    ...manager.serviceSettings,
    internalCaFile: "/certs/new-internal-ca.pem",
    externalCaFile: "/certs/new-external-ca.pem",
    trustSystemCertificates: false,
  });
  const pendingBefore = [...manager.pendingServiceSettings].sort();
  internals.onStatePush({ ...state }, 2);
  internals.onStatePush({ ...state }, 2);
  check(
    "管理器重复同端点同后台世代状态帧：已采用的安全参数不变、CA/系统信任待生效不被清",
    first?.internalCaFile === "/certs/old-internal-ca.pem" &&
      first?.trustSystemCertificates === true &&
      JSON.stringify(pendingBefore) === JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates"]) &&
      manager.appliedServiceSettings?.internalCaFile === "/certs/old-internal-ca.pem" &&
      manager.appliedServiceSettings?.externalCaFile === "/certs/old-external-ca.pem" &&
      manager.appliedServiceSettings?.trustSystemCertificates === true &&
      JSON.stringify([...manager.pendingServiceSettings].sort()) === JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates"]),
    `applied=${JSON.stringify(manager.appliedServiceSettings)} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
  );
  const createdAt = {
    internalCaFile: "/certs/new-internal-ca.pem",
    externalCaFile: "/certs/new-external-ca.pem",
    trustSystemCertificates: false,
  };
  const wrongTarget = manager.applyClientSecurity("external", "http://127.0.0.1:43999/", createdAt);
  const wrongEndpoint = manager.applyClientSecurity("internal", "http://127.0.0.1:44000/", createdAt);
  check(
    "管理器只接受同目标同端点的新客户端快照：异目标/异端点不更新，待生效项不变",
    !wrongTarget &&
      !wrongEndpoint &&
      manager.appliedServiceSettings?.internalCaFile === "/certs/old-internal-ca.pem" &&
      JSON.stringify([...manager.pendingServiceSettings].sort()) ===
        JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates"]),
    `wrongTarget=${wrongTarget} wrongEndpoint=${wrongEndpoint} applied=${JSON.stringify(manager.appliedServiceSettings)} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
  );
  const accepted = manager.applyClientSecurity("internal", "http://127.0.0.1:43999", createdAt);
  check(
    "同址新客户端建立后写回创建时安全快照：applied 更新为新 CA/信任、只清内部 CA 与系统信任（外部 CA 仍待生效）、分组保留",
    accepted &&
      manager.appliedServiceSettings?.internalCaFile === "/certs/new-internal-ca.pem" &&
      manager.appliedServiceSettings?.externalCaFile === "/certs/new-external-ca.pem" &&
      manager.appliedServiceSettings?.trustSystemCertificates === false &&
      manager.appliedServiceSettings?.group === "tls-pending-applied" &&
      JSON.stringify(manager.pendingServiceSettings) === JSON.stringify(["externalCaFile"]),
    `accepted=${accepted} applied=${JSON.stringify(manager.appliedServiceSettings)} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
  );
  manager.dispose();
}

if (failures > 0) {
  console.error(`\n✗ 明文 HTTP 凭据确认与 CA 分工：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log("\n✓ 明文 HTTP 凭据确认与 CA 分工全部通过");
}
