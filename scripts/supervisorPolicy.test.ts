/**
 * 离线断言：**启动/重连的决策**（`SupervisorManager` 的 `autoConnect` 许可与"复用优先"）。
 *
 * 为什么单独一条（2026-09-14，2026-09-18 随 `autoStart`→`autoConnect` 改名调整口径）：
 *
 * - **没许可就不许拉起**：`dshChat.autoConnect` 关掉、内部后台又不在时，`ensure()` 只能抛
 *   `ServerNotRunningError`（界面据此回到按钮态），**一次 spawn 都不能发生**；
 * - **空命令 = 没有内部那一轴**（用户 2026-10-19 口径，第 4b 组）：不读会合文件、不接上、
 *   更不拉起——`probeRunning()` 全假，`ensure({target:"internal"})` 抛同样的错且零 spawn；
 * - **有许可才拉起**：用户显式动作（`ensure({start:true})`）必须能起一套，不管配置；
 * - **守护进程还活着就只接入、不另起**（重复 spawn 出来的 supervisor 会因管道被占用
 *   自杀，而父进程的 spawn 开销已经付掉了）；
 * - **目标由调用方显式给定**（选路在控制器那侧，见 `connectTarget.ts`）：管理器只执行
 *   这一轮传入的目标，不再按是否配了 `url` 自行推断；
 * - **令牌/地址来自会合文件**：这是"多窗口复用同一个后台"的唯一凭据（认证链部分由
 *   `build/auth-chain-probe.mjs` 用真实 dsh 覆盖，这里覆盖"值有没有传出来"）；
 * - **等就绪没有时长上限、且用户能中断**（用户 2026-09-14 口径）：后台在起的时候
 *   `ensure()` 一直等（状态不会被时钟改写成"失败"），只有 `cancelWaiting()`
 *   （= 界面「停止连接」）能让它结束，结束方式是 `WaitCancelledError`。
 *   这一条是"删掉 `startTimeoutSec`"之后**唯一**保证等待不会变成"点了停止还在等"的防线；
 *   外部目标走**同一条口径**：没人应答就一直探，不再"5 秒到点报错"。
 * - **换目标是彻底的**（2026-09-19，第 7 组）：切到外部时，本窗口与内部守护进程之间的
 *   连接必须**真的断开**（判据是"对面看到几条活连接"，所以这里起一个真的 socket 服务端来数
 *   ——那条连接只要在，守护进程就会一直把 dsh 拎着不放，诊断里也还是内部那一套）。
 * - **停止与重启只用已有的内部活控制连接**（第 9/9b/10/11/12 组）：没有活连接时拒绝，
 *   不临时接入、不切换目标、不打断外部等待、不写停止记账；有活连接时 `stoppedGeneration`
 *   必须记 stop 实际发给的那一代，并发连点也不许用第二次读到的代覆盖在飞请求的记账。
 * - **同 PID 重启换代与恢复**（第 9d/9e/9f 组）：旧端点仍可答也不能提前返回；非空令牌 /
 *   地址变化可作换代证据；新端点不可达时继续等，取消有界收场；重启取消后的恢复不复用
 *   旧的 `ensurePromise`。
 * - **退场状态既不可就绪、也不得当作"不存在"**（第 13/14 组）：等待途中同代转 `stopping`
 *   不能发布 ready（仍可叫停）；`ensureSupervisor` 的决策窗口出现退场状态时，宁可等它，
 *   也不另起第二套。
 *
 * 全程不 spawn 任何真实进程：启动器是假的，会合文件由断言自己写，端口用本地
 * `net.createServer` 真监听（"服务在不在"必须用事实判据，不能用假函数）。
 *
 * 运行：npm test（记得登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// 纯协议模块（只 `import type` 会合协议，运行时不读环境变量），可以静态引入
import { decodeClientMessage, encodeMessage, type ServerMessage } from "../src/dsh/supervisorWire";
import { COOKIE_REUSE_MARGIN_MS, DesktopStartError, type DesktopDeps } from "../src/dsh/desktopAttach";
// 必须排在最前面：把会合根目录指到本次断言专用的临时目录（模块求值期读一次）
const TEST_ROOT = mkdtempSync(join(tmpdir(), "dsh-chat-policy-"));
process.env.DSH_CHAT_SUPERVISOR_DIR = TEST_ROOT;
const { ServerNotRunningError, SupervisorManager, WaitCancelledError } = await import("../src/dsh/supervisorManager");
const { STATE_VERSION, socketPathIn, supervisorDirectory, readState, writeState, readIdleOverride, writeIdleOverride, acquireStartLock, releaseStartLock, stateFileIn } = await import("../src/dsh/supervisorProtocol");
const { ensureSupervisor, SupervisorConnection } = await import("../src/dsh/supervisorClient");

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

/** 一定不存在的 socket（连接立刻失败，不会等超时）。 */
const DEAD_SOCKET = process.platform === "win32" ? "\\\\.\\pipe\\dsh-chat-policy-none" : join(TEST_ROOT, "none.sock");

/** 起一个真的本地监听（"服务在不在"用事实判据），返回地址与收尾函数。 */
async function listen(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  // 这是一个 **net** 服务端（"端口上有没有人在听"就是判据，`tcpReachable` 只连不发数据），
  // 但同一批地址也被 `fetch` 用作"外部 DSH 的地址"——所以收到请求要回一个最小 HTTP 响应：
  // `fetch` 拿到响应头才 settle，而"连上了但永远不回"会挂到超时、并在收尾时留下半开的
  // 连接（实测：`await close()` 永不 settle，脚本以"unsettled top-level await"退出）。
  // 真实的外部 dsh 是会应答的（401/403 也算"有东西"），这里照它来。
  const server: Server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", () => {
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        // 顺手掐掉在途连接：`close()` 的回调要等所有连接结束才来，别让断言结尾挂在它上面
        (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close(() => resolve());
        setTimeout(resolve, 1_000).unref?.();
      }),
  };
}

/** 写一份"守护进程就在本进程里、dsh 在这个地址上"的会合文件。 */
function publishState(
  group: string,
  options: {
    baseUrl?: string;
    token?: string;
    supervisorPid?: number;
    starting?: boolean;
    socket?: string;
    /** dsh 子进程 pid（第 9 组要"换了新进程"这个事实）。 */
    serverPid?: number;
    /** true = 正在退场（supervisor 还活着，但 dsh 马上会被带走）。 */
    stopping?: boolean;
    /**
     * 显式启动时刻：世代 = `pid@startedAt`。世代相关的断言用它固定 G1/G2，
     * 不依赖两次 `Date.now()` 恰好不同（同毫秒会让两个世代撞在一起）。
     */
    startedAt?: number;
  } = {},
): void {
  const directory = supervisorDirectory(group);
  writeState(directory, {
    version: STATE_VERSION,
    supervisorPid: options.supervisorPid ?? process.pid,
    startedAt: options.startedAt ?? Date.now(),
    serverPid: options.serverPid ?? 4242,
    baseUrl: options.baseUrl,
    token: options.token,
    command: "dsh web --port 0 --no-open",
    idleSec: 10,
    socket: options.socket ?? DEAD_SOCKET,
    starting: options.starting ?? false,
    stopping: options.stopping,
  });
}

/**
 * 给一组独立的守护进程 socket 准备地址（世代测试要让 G1/G2 落在不同的监听上）。
 *
 * POSIX 的 AF_UNIX 节点必须在已存在的目录里，所以这里先建目录；Windows 用命名管道，
 * 目录只是顺带建出来。socket 名由**各自的目录**派生，与生产同一条算法。
 */
function socketFor(name: string): string {
  const directory = supervisorDirectory(name);
  mkdirSync(directory, { recursive: true });
  return socketPathIn(directory, name);
}

/**
 * 起一个**真的守护进程 socket 服务端**，数它当前有几条活连接、并记下收到的 control 请求。
 *
 * 「切到外部 / 停止连接之后本窗口还连着守护进程吗」只能这样测：管理器认的是 `state.socket`，
 * 而"还连着"的后果正是"守护进程把它算作还有人用"——所以判据必须是**对面看到的连接数**，
 * 不是源码里有没有某一句。control 请求同理：第 9 组要的是"重启这个请求到底有没有发出去"。
 *
 * **必须挂一个 `data` 监听**（实测，不是风格问题）：socket 处在 paused 态时，Node 不跑
 * 读循环，对面 `destroy()` 之后这里**永远收不到 `close`**（本机实测：paused 版 2 秒后
 * closed=false，flowing 版立刻 true）。真实的守护进程正是挂了 `data`（`main.ts` 里解析
 * control 请求），所以这里要跟它一样——否则测的就不是它。
 */
async function listenDaemon(
  path: string,
  onControl?: (action: string) => void,
): Promise<{
  close: () => Promise<void>;
  clients: () => number;
  opened: () => number;
  controls: () => string[];
  sendState: (message: ServerMessage) => void;
  dropClients: () => void;
}> {
  let live = 0;
  /** 累计**开过**几条连接（不只是"现在几条"）：第 10 组要靠它区分"用手里那条"与"没有连接时不新开"。 */
  let opened = 0;
  const controls: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    live += 1;
    opened += 1;
    sockets.add(socket);
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        // 用**真的**协议解码器：这里要判"重启请求到底有没有发出去"，
        // 自己拿 JSON.parse 猜一遍就等于把被测协议又实现了一次
        const message = decodeClientMessage(line.trim());
        if (message?.t !== "control") continue;
        controls.push(message.action);
        onControl?.(message.action);
      }
    });
    socket.on("close", () => {
      live -= 1;
      sockets.delete(socket);
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  return {
    clients: () => live,
    opened: () => opened,
    controls: () => [...controls],
    sendState: (message) => {
      for (const socket of sockets) {
        if (!socket.destroyed && socket.writable) socket.write(encodeMessage(message));
      }
    },
    dropClients: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // 兜底：还有连接没断时 `close()` 的回调不会来（它等所有连接结束）。
        // 断言结尾不该被一条没断干净的连接挂住整个测试进程。
        setTimeout(resolve, 1_000).unref?.();
      }),
  };
}

type Settled<T> =
  | { status: "pending" }
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason: unknown };

/**
 * 有界等待一个 promise：先挂上拒绝处理（超时后它再失败也不会变成未处理拒绝），
 * 到点仍未结束就返回 pending，让失败断言能继续走清理，而不是把整套测试挂住。
 */
async function settleWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<Settled<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Settled<T>>((resolve) => {
    timer = setTimeout(() => resolve({ status: "pending" }), timeoutMs);
    timer.unref?.();
  });
  const settled = promise.then<Settled<T>>(
    (value) => ({ status: "fulfilled", value }),
    (reason) => ({ status: "rejected", reason }),
  );
  const result = await Promise.race([settled, timeout]);
  if (timer) clearTimeout(timer);
  return result;
}

/** 等一个真实事件到达（连接断开是异步的，不能立刻断言）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** 假启动器：只记次数（真正"起一套"由 publishState 模拟）。 */
function fakeLauncher(onLaunch?: () => void) {
  const state = { calls: 0 };
  return {
    calls: () => state.calls,
    launcher: {
      async launch() {
        state.calls++;
        onLaunch?.();
        return { ok: true as const };
      },
    },
  };
}

function makeManager(
  group: string,
  autoConnect: boolean,
  launcher: { launch: (input: never) => Promise<{ ok: true }> },
  /** 启动命令：留空即"没有内部那一轴"（用户 2026-10-19 口径），默认与清单里那条一致。 */
  command = "dsh web --port 0 --no-open",
): SupervisorManager {
  return new SupervisorManager({
    supervisorCommandLines: async () => undefined,
    group,
    url: "",
    command,
    autoConnect,
    launcher: launcher as never,
    log: () => undefined,
  });
}

/** 桌面端只走合成进程表与凭据，不查询本机服务。 */
const DESKTOP_EXE = join(TEST_ROOT, "desktop");
const DESKTOP_COMMANDS = new Map([[7, `${DESKTOP_EXE} /runtime/dsh-desktop-host/lib/index.js`]]);
function desktopDeps(patch: Partial<DesktopDeps> = {}): DesktopDeps {
  return {
    executable: DESKTOP_EXE,
    commandLines: async () => DESKTOP_COMMANDS,
    listenPorts: async () => [{ address: "127.0.0.1", port: 5674 }],
    credentialText: () => `records:\n  client-connection/browser-session:\n    kind: grant\n    payload:\n      version: 1\n      secret: ${"s".repeat(43)}\n`,
    confirmDsh: async () => ({ status: 401, body: "dsh" }),
    verifyCookie: async () => "ok",
    now: () => 1_700_000_000_000,
    log: () => undefined,
    ...patch,
  };
}

/** 桌面端探测小夹具：共享模拟时钟、票头统计与可卡住/拒绝的发现或验票。 */
function probeLab(
  group: string,
  options: { port?: () => number; running?: () => boolean; gate?: { stage: "discover" | "verify"; nth: number; reject?: boolean } } = {},
) {
  const clock = { at: 1_700_000_000_000 };
  const headers: string[] = [];
  const calls = { discover: 0, verify: 0 };
  const entered = deferred(), release = deferred();
  const manager = new SupervisorManager({
    supervisorCommandLines: async () => undefined, group, url: "", command: "",
    desktopExecutable: DESKTOP_EXE, autoConnect: false, log: () => undefined,
    desktop: desktopDeps({
      now: () => clock.at,
      listenPorts: async () => [{ address: "127.0.0.1", port: options.port?.() ?? 5674 }],
      commandLines: async () => {
        calls.discover += 1;
        if (options.gate?.stage === "discover" && calls.discover === options.gate.nth) {
          entered.resolve(); await release.promise;
        }
        return options.running && !options.running() ? new Map() : DESKTOP_COMMANDS;
      },
      verifyCookie: async (_baseUrl, cookie) => {
        calls.verify += 1; headers.push(cookie);
        if (options.gate?.stage === "verify" && calls.verify === options.gate.nth) {
          entered.resolve(); await release.promise;
          if (options.gate.reject) return "rejected";
        }
        return "ok";
      },
    }),
  });
  managers.push(manager);
  return { manager, clock, headers, calls, entered, release };
}

const background = await listen();
const managers: SupervisorManager[] = [];

/** 已运行但暂未就绪的桌面端夹具：共享 manager 配置与“绝不允许 launch”的桩。 */
function notReadyDesktopLab(
  group: string,
  verifyCookie: DesktopDeps["verifyCookie"],
  now: () => number = () => 1_700_000_000_000,
) {
  const state = { launches: 0 };
  const manager = new SupervisorManager({
    supervisorCommandLines: async () => undefined, group, url: "", command: "",
    desktopExecutable: DESKTOP_EXE, autoConnect: false, log: () => undefined,
    desktop: desktopDeps({ now, verifyCookie }),
  });
  managers.push(manager);
  (manager as unknown as { launchDesktop(): Promise<never> }).launchDesktop = async () => {
    state.launches += 1;
    throw new DesktopStartError("UNEXPECTED_LAUNCH");
  };
  return { manager, launched: () => state.launches };
}

try {
  // 窗口在写会合文件之前退出，后开的窗口不能永远等一个已经消失的启动者。
  {
    const group = "policy-orphaned-start";
    const directory = supervisorDirectory(group);
    const exited = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
    assert.ok(exited.pid > 0 && exited.status === 0);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "supervisor.lock"), `${exited.pid} ${Date.now()}`);
    const launcher = fakeLauncher(() => publishState(group, { baseUrl: background.baseUrl, token: "fresh" }));
    const manager = makeManager(group, false, launcher.launcher);
    managers.push(manager);
    const cancel = setTimeout(() => manager.cancelWaiting(), 2_000);
    const ready = await manager.ensure({ target: "internal", start: true }).then(() => true, () => false);
    clearTimeout(cancel);
    check("启动者已退出且无会合文件 → 显式启动接管残留锁并就绪", ready && launcher.calls() === 1, `calls=${launcher.calls()}`);
    manager.dispose();
  }

  // 同一世代的竞争回收者相遇时双方让位；调用方下一次等待继续回收，不会永久卡住。
  {
    const group = "policy-contended-reap";
    const directory = supervisorDirectory(group);
    const exited = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
    assert.ok(exited.pid > 0 && exited.status === 0);
    mkdirSync(directory, { recursive: true });
    const lockPath = join(directory, "supervisor.lock");
    const stamp = Date.now();
    writeFileSync(lockPath, `${exited.pid} ${stamp}`);
    const blocker = `${lockPath}.reap-${exited.pid}-${stamp}.${process.pid}.0123456789abcdef`;
    writeFileSync(blocker, "live peer marker");
    const launcher = fakeLauncher(() => publishState(group, { baseUrl: background.baseUrl, token: "retry" }));
    const manager = makeManager(group, false, launcher.launcher);
    managers.push(manager);
    const cancel = setTimeout(() => manager.cancelWaiting(), 3_000);
    const clearBlocker = setTimeout(() => rmSync(blocker, { force: true }), 120);
    const ready = await manager.ensure({ target: "internal", start: true }).then(() => true, () => false);
    clearTimeout(clearBlocker);
    clearTimeout(cancel);
    check("回收声明竞争让位后，下一次等待重试完成回收与启动", ready && launcher.calls() === 1, `calls=${launcher.calls()}`);
    manager.dispose();
  }

  // 另一个窗口仍持锁时，取消等待不能释放它的锁；它发布后只能复用。
  {
    const group = "policy-live-start-lock";
    const directory = supervisorDirectory(group);
    assert.ok(acquireStartLock(directory));
    const launcher = fakeLauncher();
    const options = { group, command: "dsh web", launcher: launcher.launcher, log: () => undefined, exists: async () => true };
    const cancel = new AbortController();
    const waiting = ensureSupervisor({ ...options, signal: cancel.signal });
    cancel.abort();
    check("等待活锁可取消且不抢锁", !(await waiting).launched && !acquireStartLock(directory));
    const peer = ensureSupervisor(options);
    publishState(group, { baseUrl: background.baseUrl, token: "peer" });
    const result = await peer;
    check("持锁者发布后只接入，竞争窗口不启动", result.state?.token === "peer" && launcher.calls() === 0);
    releaseStartLock(directory);
  }

  // PID 仍在但已经属于其他程序：旧状态不得挡住显式启动，也不能因旧端口可达而报运行中。
  {
    const group = "policy-reused-pid";
    publishState(group, { baseUrl: background.baseUrl, token: "stale-token", startedAt: 1 });
    let command = "msedge.exe --utility-sub-type=video_capture.mojom.VideoCaptureService";
    const launcher = fakeLauncher(() => {
      command = `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo`;
      publishState(group, { baseUrl: background.baseUrl, token: "fresh-token", startedAt: 2 });
    });
    const manager = new SupervisorManager({
      group, url: "", command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: launcher.launcher,
      supervisorCommandLines: async () => new Map([[process.pid, command]]),
      log: () => undefined,
    });
    managers.push(manager);
    const running = await manager.probeRunning();
    check("复用给其他程序的 PID 不算活 supervisor，旧端口可达也不算运行中", !running.supervisorAlive && !running.serverAlive);
    const info = await manager.ensure({ start: true });
    check("PID 被复用后允许启动一次新后台，不复用旧凭据", launcher.calls() === 1 && info.token === "fresh-token" && info.ownership === "self");
    manager.dispose();
  }

  // 身份判断的边界：缺证据不能重复启动；确认 PID 复用也不能越过 start:false。
  for (const kind of ["valid", "other-directory", "other-script", "unavailable", "missing", "throws"] as const) {
    const group = `policy-identity-${kind}`;
    publishState(group, { baseUrl: background.baseUrl, token: "shared-token" });
    let queries = 0;
    const launcher = fakeLauncher();
    const manager = new SupervisorManager({
      group, url: "", command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: launcher.launcher,
      supervisorCommandLines: async () => {
        queries++;
        if (kind === "throws") throw new Error("process query unavailable");
        if (kind === "unavailable") return undefined;
        if (kind === "missing") return new Map();
        const directory = kind === "other-directory" ? `${supervisorDirectory(group)}-other` : supervisorDirectory(group);
        const script = kind === "other-script" ? "worker.js" : "supervisor.js";
        return new Map([[process.pid, `"node" "some path/${script}" --directory "${directory}" --command-b64 ZHNo`]]);
      },
      log: () => undefined,
    });
    managers.push(manager);
    const rejected = kind === "other-directory" || kind === "other-script";
    const [a, b] = await Promise.all([manager.probeRunning(), manager.probeRunning()]);
    check(`身份查询 ${kind}：同代并发查询合并且运行判据一致`, queries === 1 && a.supervisorAlive === !rejected && b.supervisorAlive === !rejected);
    let error: unknown;
    let info: Awaited<ReturnType<SupervisorManager["ensure"]>> | undefined;
    try { info = await manager.ensure({ start: false }); } catch (caught) { error = caught; }
    check(`身份查询 ${kind}：不重复启动、不绕过启动许可`, launcher.calls() === 0 && (rejected ? error instanceof ServerNotRunningError : info?.ownership === "peer"));
    manager.dispose();
  }
  for (const phase of ["starting", "stopping"] as const) {
    const group = `policy-reused-${phase}`;
    publishState(group, { [phase]: true, startedAt: 1 });
    const launcher = fakeLauncher(() => publishState(group, { baseUrl: background.baseUrl, token: "fresh-token", startedAt: 2 }));
    // 旧代 PID 属于其他程序；新代才由启动器发布有效身份。
    const retry = new SupervisorManager({
      group, url: "", command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: launcher.launcher,
      supervisorCommandLines: async () => new Map([[process.pid, launcher.calls() ? `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo` : "msedge.exe"]]),
      log: () => undefined,
    });
    managers.push(retry);
    const info = await retry.ensure({ start: true });
    check(`PID 复用时陈旧 ${phase} 标记不阻止显式启动`, launcher.calls() === 1 && info.token === "fresh-token");
    retry.dispose();
  }

  for (const action of ["cancel", "dispose", "release", "external"] as const) {
    for (const valid of [false, true]) {
      const group = `policy-identity-cancel-${action}-${valid}`;
      const socket = socketFor(group);
      const daemon = await listenDaemon(socket);
      publishState(group, { baseUrl: background.baseUrl, token: "shared-token", socket });
      let release!: () => void;
      let queried = false;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const launcher = fakeLauncher(() => publishState(group, { baseUrl: background.baseUrl, token: "fresh-token", socket, startedAt: 2 }));
      const manager = new SupervisorManager({
        group, url: background.baseUrl, command: "dsh web --port 0 --no-open", autoConnect: false,
        launcher: launcher.launcher,
        supervisorCommandLines: async () => {
          queried = true;
          await gate;
          return new Map([[process.pid, valid || launcher.calls() > 0 ? `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo` : "msedge.exe"]]);
        },
        log: () => undefined,
      });
      managers.push(manager);
      const pending = manager.ensure({ start: true }).then(() => undefined, (error: unknown) => error);
      await waitFor(() => queried);
      if (action === "cancel") manager.cancelWaiting();
      else if (action === "dispose") manager.dispose();
      else if (action === "release") manager.releaseInternal();
      else await manager.ensure({ target: "external", start: false });
      release();
      const error = await pending;
      check(`身份查询迟到不越过 ${action}（valid=${valid}）`, error instanceof WaitCancelledError && launcher.calls() === 0 && !manager.snapshot().connected && daemon.opened() === 0 && (action === "external" ? manager.getStatus().info?.ownership === "external" : manager.getStatus().state !== "ready"));
      manager.dispose();
      await daemon.close();
    }
  }

  // 只收连接不等于取消在途等待；stop({}) 保留原有轮次继续接入的语义。
  {
    const group = "policy-identity-detach-only";
    const socket = socketFor(group);
    const daemon = await listenDaemon(socket);
    publishState(group, { baseUrl: background.baseUrl, token: "shared-token", socket });
    let release!: () => void;
    let queried = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const launcher = fakeLauncher();
    const manager = new SupervisorManager({
      group, url: "", command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: launcher.launcher,
      supervisorCommandLines: async () => {
        queried = true;
        await gate;
        return undefined;
      },
      log: () => undefined,
    });
    managers.push(manager);
    const pending = manager.ensure({ start: true });
    await waitFor(() => queried);
    await manager.stop({});
    release();
    const info = await pending;
    check("只收连接不取消身份查询中的启动轮次", info.ownership === "peer" && launcher.calls() === 0 && manager.snapshot().connected && manager.getStatus().state === "ready");
    manager.dispose();
    await daemon.close();
  }

  // 每次换代强制重新查询身份，分别暂停在启动决策的首次读取、抢锁重读与 settle 复查。
  for (const checkpoint of [2, 3, 4]) {
    for (const action of ["cancel", "dispose", "release", "external"] as const) {
      const group = `policy-identity-start-${checkpoint}-${action}`;
      publishState(group, { startedAt: 1 });
      let release!: () => void;
      let queries = 0;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const launcher = fakeLauncher(() => publishState(group, { baseUrl: background.baseUrl, token: "fresh-token", startedAt: 100 }));
      const manager = new SupervisorManager({
        group, url: background.baseUrl, command: "dsh web --port 0 --no-open", autoConnect: false,
        launcher: launcher.launcher,
        supervisorCommandLines: async () => {
          if (launcher.calls() > 0) return new Map([[process.pid, `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo`]]);
          queries++;
          if (queries === checkpoint) await gate;
          else publishState(group, { stopping: true, startedAt: queries + 1 });
          return new Map([[process.pid, "msedge.exe"]]);
        },
        log: () => undefined,
      });
      managers.push(manager);
      const pending = manager.ensure({ start: true }).then(() => undefined, (error: unknown) => error);
      await waitFor(() => queries === checkpoint);
      check(`启动检查点 ${checkpoint} 已进入身份查询`, queries === checkpoint);
      if (action === "cancel") manager.cancelWaiting();
      else if (action === "dispose") manager.dispose();
      else if (action === "release") manager.releaseInternal();
      else await manager.ensure({ target: "external", start: false });
      const status = manager.getStatus();
      release();
      const error = await pending;
      check(`启动检查点 ${checkpoint} 不越过 ${action} 启动或改写状态`, error instanceof WaitCancelledError && launcher.calls() === 0 && !manager.snapshot().connected && manager.getStatus() === status);
      manager.dispose();
    }
  }

  // 无会合文件时也可能在 300ms 决策等待中被取消；取消返回后启动锁必须已释放。
  {
    const group = "policy-cancel-start-settle";
    const controller = new AbortController();
    const launcher = fakeLauncher();
    const pending = ensureSupervisor({
      group, command: "dsh web --port 0 --no-open", launcher: launcher.launcher,
      log: () => undefined, exists: async () => false, signal: controller.signal,
    });
    controller.abort();
    const result = await pending;
    check("决策等待取消后不启动后台", !result.launched && launcher.calls() === 0);
    const directory = supervisorDirectory(group);
    const acquired = acquireStartLock(directory);
    check("取消启动决策仍释放启动锁", acquired);
    if (acquired) releaseStartLock(directory);
  }

  // socket 已建立但 open() 尚未返回：迟到连接也不能越过取消、释放或目标切换。
  for (const action of ["cancel", "dispose", "release", "external"] as const) {
    const group = `policy-late-socket-${action}`;
    const socket = socketFor(group);
    const daemon = await listenDaemon(socket);
    publishState(group, { baseUrl: background.baseUrl, token: "shared-token", socket });
    const manager = new SupervisorManager({
      group, url: background.baseUrl, command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: fakeLauncher().launcher, supervisorCommandLines: async () => undefined,
      log: () => undefined,
    });
    managers.push(manager);
    let release!: () => void;
    let connected = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const open = SupervisorConnection.prototype.open;
    SupervisorConnection.prototype.open = async function () {
      const ok = await open.call(this);
      connected = ok;
      await gate;
      return ok;
    };
    try {
      const pending = manager.ensure({ start: true }).then(() => undefined, (error: unknown) => error);
      await waitFor(() => connected);
      check(`迟到 socket ${action} 已成功连接并暂停收尾`, connected);
      if (action === "cancel") manager.cancelWaiting();
      else if (action === "dispose") manager.dispose();
      else if (action === "release") manager.releaseInternal();
      else await manager.ensure({ target: "external", start: false });
      const status = manager.getStatus();
      release();
      const error = await pending;
      await waitFor(() => daemon.clients() === 0);
      check(`迟到 socket 不越过 ${action} 保留连接或改写状态`, error instanceof WaitCancelledError && !manager.snapshot().connected && daemon.clients() === 0 && manager.getStatus() === status);
    } finally {
      SupervisorConnection.prototype.open = open;
      release();
      manager.dispose();
      await daemon.close();
    }
  }

  for (const action of ["release", "external"] as const) {
    const group = `policy-identity-heartbeat-${action}`;
    const socket = socketFor(group);
    publishState(group, { baseUrl: background.baseUrl, token: "shared-token", socket });
    const daemon = await listenDaemon(socket);
    let release!: () => void;
    let queried = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const manager = new SupervisorManager({
      group, url: background.baseUrl, command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: fakeLauncher().launcher,
      supervisorCommandLines: async () => { queried = true; await gate; return undefined; },
      log: () => undefined,
    });
    managers.push(manager);
    const internals = manager as unknown as { target: string; heartbeatTick(): Promise<void> };
    internals.target = "internal";
    const pending = internals.heartbeatTick();
    await waitFor(() => queried);
    if (action === "release") await manager.stop({ release: true });
    else await manager.ensure({ target: "external", start: false });
    release();
    await pending;
    check(`心跳身份查询迟到不越过 ${action}`, !manager.snapshot().connected && daemon.clients() === 0 && (action !== "external" || manager.getStatus().info?.ownership === "external"));
    manager.dispose();
    await daemon.close();
  }

  // ---------- 1. 没有许可 + 后台不在 → 抛「没在跑」，且一次 spawn 都不许发生 ----------
  {
    const launcher = fakeLauncher();
    const manager = makeManager("policy-no-start", false, launcher.launcher);
    managers.push(manager);
    let error: unknown;
    try {
      await manager.ensure();
    } catch (caught) {
      error = caught;
    }
    check("autoConnect=false 时 ensure() 抛 ServerNotRunningError", error instanceof ServerNotRunningError, String(error));
    check("没有拉起任何一条后台（启动器调用次数 0）", launcher.calls() === 0, `calls=${launcher.calls()}`);
    check("状态是 stopped（界面据此给按钮态）", manager.getStatus().state === "stopped", manager.getStatus().state);
    check(
      "详情不再带 `@`（按钮态的文案由界面按两轴探测结论拼）",
      manager.getStatus().detail === "server not running",
      manager.getStatus().detail ?? "（无）",
    );
    // 「尝试重连」也是同一档：只接上已经在跑的，不启动
    let retryError: unknown;
    try {
      await manager.ensure({ start: false });
    } catch (caught) {
      retryError = caught;
    }
    check("ensure({start:false}) 同样不启动", retryError instanceof ServerNotRunningError && launcher.calls() === 0);
    manager.dispose();
  }

  // ---------- 2. 有许可 → 真的拉起，并把会合文件里的地址/令牌交出去 ----------
  {
    const launcher = fakeLauncher(() => publishState("policy-start", { baseUrl: background.baseUrl, token: "token-from-file" }));
    const manager = makeManager("policy-start", false, launcher.launcher);
    managers.push(manager);
    const info = await manager.ensure({ start: true });
    check("用户显式启动（start:true）覆盖 autoStart=false：启动器被调用", launcher.calls() === 1, `calls=${launcher.calls()}`);
    check("baseUrl 来自会合文件", info.baseUrl === background.baseUrl, info.baseUrl);
    check("token 来自会合文件（多窗口复用的唯一凭据）", info.token === "token-from-file", info.token ?? "（无）");
    check("本窗口是启动者（ownership=self）", info.ownership === "self", info.ownership);
    manager.dispose();
  }

  // ---------- 3. 守护进程还活着 → **只接入、绝不另起一套** ----------
  {
    publishState("policy-attach", { baseUrl: background.baseUrl, token: "shared-token" });
    const launcher = fakeLauncher();
    const manager = makeManager("policy-attach", false, launcher.launcher);
    managers.push(manager);
    const info = await manager.ensure({ start: true });
    check("守护进程活着时不重复拉起", launcher.calls() === 0, `calls=${launcher.calls()}`);
    check("接入者（ownership=peer）", info.ownership === "peer", info.ownership);
    check("接入者也拿到了会合文件里的令牌", info.token === "shared-token", info.token ?? "（无）");
    check("状态 ready", manager.getStatus().state === "ready", manager.getStatus().state);
    manager.dispose();
  }

  // 同一 HTTP 端口始终可达。只有本组守护进程 → 启动 shell → 实际监听者的证据齐全才排除外部。
  {
    const group = "policy-managed-listener";
    const socket = socketFor(group);
    const daemon = await listenDaemon(socket);
    const { baseUrl } = background;
    const port = Number(new URL(baseUrl).port);
    const state = { baseUrl, socket, supervisorPid: process.ppid, serverPid: process.pid, startedAt: 1, token: "shared-token" };
    const command = `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo`;
    const launcher = fakeLauncher();
    const listener = process.pid + 1;
    let queries = 0;
    let managed = true;
    let changeGeneration = false;
    function windowFor(url: string, identity = true) {
      const manager = new SupervisorManager({
        group, url, command: "dsh web --port 0 --no-open", launcher: launcher.launcher, log: () => undefined,
        supervisorCommandLines: async (parents) => {
          parents?.set(state.serverPid, state.supervisorPid);
          parents?.set(listener, state.serverPid);
          return identity ? new Map([[state.supervisorPid, command]]) : undefined;
        },
        supervisorListenPorts: async (pids) => {
          queries++;
          if (changeGeneration) publishState(group, { ...state, startedAt: 2 });
          return managed && Array.isArray(pids) && pids.includes(listener)
            ? [{ address: "127.0.0.1", port }]
            : [{ address: "127.0.0.2", port }];
        },
      });
      managers.push(manager);
      return manager;
    }
    const first = windowFor(`${baseUrl}/prefix`);
    const second = windowFor(baseUrl.replace("http:", "https:"));
    try {
      publishState(group, state);
      for (const candidate of [windowFor(`http://127.0.0.2:${port}`), windowFor(`http://127.0.0.1:${port === 80 ? 81 : 80}`), windowFor(baseUrl, false)]) {
        check("不同地址、不同端口或守护身份不明均保留外部", !(await candidate.probeRunning()).externalIsInternal);
      }
      check("地址不重合或守护身份不明不查监听表", queries === 0);
      managed = false;
      const unrelated = await first.probeRunning();
      check("同址 TCP 可达但本组仅监听另一地址，不冒认其它程序的服务", unrelated.serverAlive && !unrelated.externalIsInternal);
      managed = true;
      for (const window of [first, second]) {
        check("同一监听者按地址和有效端口识别，不依赖协议、路径", (await window.probeRunning()).externalIsInternal === true);
        const info = await window.ensure({ target: "internal", start: false });
        check("按内部接入时复用 peer 控制连接", info.ownership === "peer" && window.snapshot().connected);
      }
      await waitFor(() => daemon.clients() === 2);
      first.dispose();
      await waitFor(() => daemon.clients() === 1);
      check("首窗退出后仍有另一窗口占用，未启动第二套", daemon.clients() === 1 && launcher.calls() === 0);
      const queriesBefore = queries;
      changeGeneration = true;
      const refreshed = await second.probeRunning();
      // 新契约：探测 await 后发现原世代已变，旧结果作废并按新世代重新核实（不是直接沿用旧的 true/false）。
      check(
        "监听查询期间会合换代：旧结果作废，按新世代重新核实后再认领外部",
        refreshed.generation === `${state.supervisorPid}@2` && refreshed.externalIsInternal === true &&
          queries >= queriesBefore + 2,
        `generation=${String(refreshed.generation)} owned=${String(refreshed.externalIsInternal)} queries=${queries - queriesBefore}`,
      );
    } finally {
      first.dispose();
      second.dispose();
      await daemon.close();
    }
  }

  // ---------- 4. probeRunning()：只读判断"后台在不在跑" ----------
  {
    const launcher = fakeLauncher();
    const manager = makeManager("policy-probe", true, launcher.launcher);
    managers.push(manager);
    const empty = await manager.probeRunning();
    check("没有会合文件 → 没在跑", !empty.hasState && !empty.supervisorAlive && !empty.serverAlive);

    publishState("policy-probe", { baseUrl: background.baseUrl });
    const alive = await manager.probeRunning();
    check("守护进程在本进程 + 端口在听 → supervisorAlive/serverAlive 都是真", alive.supervisorAlive && alive.serverAlive);
    check("probeRunning 不启动任何东西", launcher.calls() === 0, `calls=${launcher.calls()}`);

    // 正在退场：supervisor 与端口都还活着，但 dsh 马上会被带走——选路不许把它当"内部在跑"
    publishState("policy-probe", { baseUrl: background.baseUrl, stopping: true });
    const stopping = await manager.probeRunning();
    check(
      "会合文件说正在退场 → supervisorAlive=false（新窗口不再选内部）",
      stopping.hasState && !stopping.supervisorAlive && !stopping.serverAlive,
      JSON.stringify(stopping),
    );

    // 进程已死的守护进程：拿一个刚退出的子进程 pid（真实事实判据，不靠猜）
    const exited = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
    if (typeof exited.pid === "number" && exited.pid > 0) {
      publishState("policy-probe", { baseUrl: background.baseUrl, supervisorPid: exited.pid });
      const dead = await manager.probeRunning();
      check("守护进程已死 → supervisorAlive=false（不再把残留当在用）", !dead.supervisorAlive);
    } else {
      console.log("   （跳过：拿不到已退出进程的 pid）");
    }

    // 守护进程活着但端口已经没人听：这正是"dsh 崩了、守护进程还在"
    await background.close();
    publishState("policy-probe", { baseUrl: background.baseUrl });
    const noServer = await manager.probeRunning();
    check("端口没了 → serverAlive=false（守护进程还在）", noServer.supervisorAlive && !noServer.serverAlive);
    manager.dispose();
  }

  // ---------- 4b. 空启动命令 = 没有内部那一轴（用户 2026-10-19 口径） ----------
  //
  // 「留空」是在说"我不要内部 DSH"，不是"请用默认命令"：于是这里既不接上、也不拉起，
  // 连会合文件都不读（对齐桌面端"没配就一次系统查询都不做"）。缺了这条，一条空命令
  // 会被拿去 spawn，而启动出来的进程谁也认不出是谁的。
  {
    const launcher = fakeLauncher();
    const manager = makeManager("policy-no-command", true, launcher.launcher, "");
    managers.push(manager);
    check("空命令 → commandConfigured 为假（界面与选路的第一道判据）", manager.commandConfigured === false);
    // 故意写一份**看起来活着**的会合文件（守护进程 pid 就是本进程）：只要 probeRunning
    // 读了它，hasState / supervisorAlive 就会是真
    publishState("policy-no-command", { baseUrl: "http://127.0.0.1:9/" });
    const probe = await manager.probeRunning();
    check(
      "没配命令时 probeRunning() 不读会合文件（全假，尽管文件就写在那儿）",
      probe.hasState === false && probe.supervisorAlive === false && probe.serverAlive === false && probe.starting === false,
      JSON.stringify(probe),
    );
    let error: unknown;
    try {
      await manager.ensure({ start: true, target: "internal" });
    } catch (caught) {
      error = caught;
    }
    check("空命令时 ensure({target:'internal'}) 抛 ServerNotRunningError", error instanceof ServerNotRunningError, String(error));
    check("空命令时**一次 spawn 都没有**（绝不允许拿空命令拉起）", launcher.calls() === 0, `calls=${launcher.calls()}`);
    check(
      "空命令时状态是 stopped + 详情说明是「没配」而不是「没在跑」",
      manager.getStatus().state === "stopped" && manager.getStatus().detail === "internal not configured",
      `${manager.getStatus().state} / ${manager.getStatus().detail ?? "（无）"}`,
    );
    manager.dispose();
  }

  // ---------- 5. 等就绪：没有时长上限，只有用户能叫停（2026-09-14） ----------
  {
    // 守护进程活着、dsh 还没交出地址 —— 这正是"以前等 90 秒就报超时"的那个窗口
    publishState("policy-wait", { starting: true });
    const launcher = fakeLauncher();
    const manager = makeManager("policy-wait", false, launcher.launcher);
    managers.push(manager);
    let settled: Error | "resolved" | undefined;
    const pending = manager.ensure({ start: false }).then(
      () => {
        settled = "resolved";
      },
      (error: unknown) => {
        settled = error instanceof Error ? error : new Error(String(error));
      },
    );
    // 观察一段：这期间**不该**有任何东西因为"时间到了"而结束这一轮
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    check(
      "等待期间状态仍是 starting（没有被时长判定改写成失败）",
      manager.getStatus().state === "starting",
      manager.getStatus().state,
    );
    check("等待期间这一轮没有结束（没有超时这一档）", settled === undefined, String(settled));
    check("等待期间一次 spawn 都没发生（守护进程活着就只接入）", launcher.calls() === 0, `calls=${launcher.calls()}`);

    // 用户点「停止连接」= cancelWaiting()：等待必须立刻让位，且按"用户叫停"而不是失败结束
    const startedAt = Date.now();
    manager.cancelWaiting();
    await pending;
    check(
      "cancelWaiting() 后 ensure() 以 WaitCancelledError 结束（不是超时失败）",
      settled instanceof WaitCancelledError,
      String(settled),
    );
    check("中断是立刻的（< 2s，不用等下一轮判据）", Date.now() - startedAt < 2_000, `${Date.now() - startedAt}ms`);
    manager.dispose();
  }

  // ---------- 6. 外部服务器**同样等到底**（原来 5 秒探不通就报 @serverUnreachable） ----------
  {
    // 端口拿到手就立刻关掉：这个地址上确实没人应答（真实事实判据，不靠猜）
    const dead = await listen();
    await dead.close();
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      url: dead.baseUrl,
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    let settled: Error | "resolved" | undefined;
    // 目标必须显式给"外部"：配了 url 不再等于"这一轮就连外部"，选路是控制器的事，
    // 管理器只执行给定目标。
    const pending = manager.ensure({ target: "external" }).then(
      () => {
        settled = "resolved";
      },
      (error: unknown) => {
        settled = error instanceof Error ? error : new Error(String(error));
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    check("外部地址没人应答时不会“到点报错”（等待仍在继续）", settled === undefined, String(settled));
    check(
      "状态是 starting，且详情写明是哪个地址（@serverUnreachable:…）",
      manager.getStatus().state === "starting" && (manager.getStatus().detail ?? "").startsWith("@serverUnreachable:"),
      manager.getStatus().detail ?? "（无）",
    );
    manager.cancelWaiting();
    await pending;
    check("外部等待也能被用户叫停（WaitCancelledError）", settled instanceof WaitCancelledError, String(settled));
    manager.dispose();
  }

  // ---------- 7. 目标切到外部：**与守护进程的连接必须真的断开**（2026-09-19 修） ----------
  //
  // 用户实测的 bug：本来是内部那套，内部 dsh 崩掉（守护进程又把它拉起来）之后用户点了
  // 「连接外部 DSH」——界面连上了外部，可那条守护进程 socket 还开着，于是
  // ① 守护进程一直把 dsh 拎着不放（"内部 DSH 一直存在"）；
  // ② 它继续推状态，把管理器的 status 改回内部那一套（诊断里显示的地址、进程、
  //    共用窗口数全成了内部的）。
  // 判据必须是**对面（守护进程）看到的活连接数**——这里起一个真的 socket 服务端来数。
  {
    const group = "policy-switch";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const internalUrl = await listen();
    const externalUrl = await listen();
    // 先写会合文件（顺带把分组目录建出来——POSIX 上 AF_UNIX 节点要在已存在的目录里），
    // 再起守护进程侧的 socket 监听
    publishState(group, { baseUrl: internalUrl.baseUrl, token: "internal-token", socket });
    const daemon = await listenDaemon(socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: externalUrl.baseUrl,
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);

    const internal = await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    check("先接上内部：守护进程看到 1 条活连接", daemon.clients() === 1, `clients=${daemon.clients()}`);
    check("内部那一轮报的是内部地址", internal.baseUrl === internalUrl.baseUrl, internal.baseUrl);

    const external = await manager.ensure({ start: false, target: "external" });
    check("切到外部：返回的是外部地址", external.baseUrl === externalUrl.baseUrl, external.baseUrl);
    check(
      "切到外部：状态里的地址也换成外部那个",
      manager.getStatus().info?.baseUrl === externalUrl.baseUrl,
      manager.getStatus().info?.baseUrl ?? "（无）",
    );
    check("切到外部：本窗口不再报内部那套后台（peekState 为空）", manager.peekState() === undefined);
    await waitFor(() => daemon.clients() === 0);
    check(
      "切到外部：与守护进程的连接**真的断了**（守护进程看到 0 条，它据此才会按空闲阈值收场）",
      daemon.clients() === 0,
      `clients=${daemon.clients()}`,
    );

    // 再等一会儿：确认没有残留推送把状态改回内部那一套
    await new Promise((resolve) => setTimeout(resolve, 600));
    check(
      "切到外部之后状态仍然是外部（内部那套不再写状态）",
      manager.getStatus().state === "ready" && manager.getStatus().info?.baseUrl === externalUrl.baseUrl,
      `${manager.getStatus().state} / ${manager.getStatus().info?.baseUrl ?? "（无）"}`,
    );

    // 切回内部：连接要能重新建起来（断开不等于把这条路焊死）
    const back = await manager.ensure({ start: false, target: "internal" });
    check("再切回内部：重新接上并拿到内部地址", back.baseUrl === internalUrl.baseUrl, back.baseUrl);
    await waitFor(() => daemon.clients() === 1);
    check("再切回内部：守护进程又看到 1 条活连接", daemon.clients() === 1, `clients=${daemon.clients()}`);

    manager.dispose();
    await daemon.close();
    await internalUrl.close();
    await externalUrl.close();
  }

  // ---------- 7b. 切桌面端同样立即交还内部占用，不等发现完成、更不等心跳 ----------
  {
    const group = "policy-desktop-detach";
    const socket = socketPathIn(supervisorDirectory(group), group);
    const internalUrl = await listen();
    publishState(group, { baseUrl: internalUrl.baseUrl, token: "internal-token", socket });
    const daemon = await listenDaemon(socket);
    let releaseProbe!: () => void;
    const gate = new Promise<void>((resolve) => { releaseProbe = resolve; });
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group, url: "", command: "dsh web --port 0 --no-open", desktopExecutable: DESKTOP_EXE,
      autoConnect: false, launcher: fakeLauncher().launcher as never, log: () => undefined,
      desktop: desktopDeps({ commandLines: async () => { await gate; return DESKTOP_COMMANDS; } }),
    });
    managers.push(manager);
    try {
      await manager.ensure({ target: "internal", start: false });
      await waitFor(() => daemon.clients() === 1);
      check("切桌面端前内部确实占用一条 socket", daemon.clients() === 1);
      const attaching = manager.ensure({ target: "desktop", start: false });
      check("桌面端探测尚未完成，内部记忆已清空", !manager.snapshot().remembered && manager.peekState() === undefined);
      await waitFor(() => daemon.clients() === 0);
      check("桌面端探测尚未完成，内部 socket 已真正断开", daemon.clients() === 0, `clients=${daemon.clients()}`);
      releaseProbe();
      const info = await attaching;
      check("交还内部占用不影响桌面端接入", info.ownership === "desktop");
      await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
      check("心跳保留桌面端归属，且不接回内部", manager.getStatus().info?.ownership === "desktop" && daemon.clients() === 0);
    } finally {
      releaseProbe();
      manager.dispose();
      await daemon.close();
      await internalUrl.close();
    }
  }

  // ---------- 7c. 取消覆盖初始发现：迟到的结果既不能 spawn，也不能发布 ready ----------
  for (const action of ["stop", "dispose"] as const) {
    for (const running of [false, true]) {
      let releaseProbe!: () => void;
      const gate = new Promise<void>((resolve) => { releaseProbe = resolve; });
      let launches = 0;
      const manager = new SupervisorManager({
        supervisorCommandLines: async () => undefined,
        group: `policy-desktop-cancel-${action}-${running}`, url: "", command: "", desktopExecutable: DESKTOP_EXE,
        autoConnect: false, log: () => undefined,
        desktop: desktopDeps({ commandLines: async () => { await gate; return running ? DESKTOP_COMMANDS : new Map(); } }),
      });
      managers.push(manager);
      // 若错误地启动，只记录并立刻失败；绝不创建真实桌面端进程。
      (manager as unknown as { launchDesktop(): Promise<never> }).launchDesktop = async () => {
        launches += 1;
        throw new DesktopStartError("OFFLINE_SENTINEL");
      };
      const connecting = manager.ensure({ target: "desktop", start: true }).catch((error: unknown) => error);
      if (action === "dispose") manager.dispose();
      else {
        await manager.stop({ cancelWait: true });
        await manager.stop({ release: true });
      }
      releaseProbe();
      const result = await connecting;
      check(`${action} 后初始发现迟到（running=${running}）仍以取消收场`, result instanceof WaitCancelledError, String(result));
      check(`${action} 后零启动且不发布 ready（running=${running}）`, launches === 0 && manager.getStatus().state !== "ready", `launches=${launches}`);
      manager.dispose();
      if (action === "dispose") {
        const late = await manager.ensure({ target: "desktop", start: true }).catch((error: unknown) => error);
        check("已释放管理器不能由新请求复活桌面端连接", late instanceof WaitCancelledError && launches === 0, String(late));
      }
    }
  }

  // ---------- 7d. 桌面端并发冷探测合并：强制与普通都只发现、验票、签票一次 ----------
  for (const [id, label, flags] of [
    ["normal", "普通 + 普通", [false, false]],
    ["forced", "强制 + 强制", [true, true]],
    ["mixed", "强制 + 普通", [true, false]],
  ] as const) {
    const lab = probeLab(`policy-desktop-concurrent-${id}`, { gate: { stage: "verify", nth: 1 } });
    const first = lab.manager.probeDesktop(flags[0]);
    const second = lab.manager.probeDesktop(flags[1]);
    await lab.entered.promise;
    lab.release.resolve();
    const [a, b] = await Promise.all([first, second]);
    const same = a.kind === "attached" && b.kind === "attached" && a.cookie === b.cookie;
    check(`${label} 并发冷探测：只发现、验票一趟且同票`, lab.calls.discover === 1 && lab.calls.verify === 1 && same,
      `discover=${lab.calls.discover} verify=${lab.calls.verify}`);
    lab.manager.dispose();
  }

  // ---------- 7e. 强制重探绕过完成结论；TTL 内普通探测复用完成结论 ----------
  {
    let port = 5674;
    const lab = probeLab("policy-desktop-forced", { port: () => port });
    const first = await lab.manager.probeDesktop(false);
    const cached = await lab.manager.probeDesktop(false);
    check("只有命中 TTL 的结论标记缓存，不能当成本拍的 HTTP 回应", !first.cached && cached.cached === true);
    check("TTL 内普通探测复用完成结论，不重新验票",
      first.kind === "attached" && cached.kind === "attached" && cached.cookie === first.cookie && lab.headers.length === 1,
      `headers=${lab.headers.length}`);
    port = 6000;
    lab.clock.at += 1;
    const forced = await lab.manager.probeDesktop(true);
    check("强制重探不返回旧完成结论：TTL 内也重新发现新端点并签新票", first.kind === "attached" && forced.kind === "attached" &&
      forced.port === 6000 && forced.cookie !== first.cookie && lab.headers.length === 2, `headers=${lab.headers.length}`);
    lab.manager.dispose();
  }

  // ---------- 7f. 连续跨过 10 秒 TTL 的心跳只呈现同一张长期票 ----------
  {
    const lab = probeLab("policy-desktop-heartbeat-ttl");
    let attached = 0;
    for (let i = 0; i < 5; i++) {
      lab.clock.at += 11_000;
      if ((await lab.manager.probeDesktop(false)).kind === "attached") attached += 1;
    }
    check("连续 5 次跨过 10 秒 TTL 的心跳都验票成功", attached === 5, `attached=${attached}`);
    check("跨过 TTL 的连续心跳只呈现同一张长期票（不同票头数 = 1）", lab.headers.length === 5 && new Set(lab.headers).size === 1,
      `headers=${lab.headers.length} distinct=${new Set(lab.headers).size}`);
    const seeded = lab.headers[0];
    lab.clock.at = 1_700_000_000_000 + 11_000 + 30 * 86_400_000 - COOKIE_REUSE_MARGIN_MS + 1;
    const renewed = await lab.manager.probeDesktop(false);
    check("临近过期后下一次心跳才签新票（同端点新票交给控制器更新客户端）",
      renewed.kind === "attached" && lab.headers.length === 6 && lab.headers[5] !== seeded && renewed.cookie === lab.headers[5],
      `headers=${lab.headers.length}`);
    lab.manager.dispose();
  }

  // ---------- 7g. dropDesktopProbe 同时作废 10 秒结论与长期票缓存 ----------
  {
    const lab = probeLab("policy-desktop-drop");
    const first = await lab.manager.probeDesktop(false);
    lab.clock.at += 5_000;
    lab.manager.dropDesktopProbe(); // 真实 listSessions 认证被拒时控制器调用
    const after = await lab.manager.probeDesktop(false);
    check("drop 后 TTL 内普通探测不复用旧结论或旧票，会重新签票",
      first.kind === "attached" && after.kind === "attached" && after.cookie !== first.cookie && lab.headers.length === 2 && lab.headers[1] === after.cookie,
      `headers=${lab.headers.length}`);
    lab.clock.at += 11_000;
    const next = await lab.manager.probeDesktop(false);
    check("drop 后签出的新票被下一次跨 TTL 探测复用",
      next.kind === "attached" && after.kind === "attached" && next.cookie === after.cookie && lab.headers.length === 3 && lab.headers[2] === after.cookie,
      `headers=${lab.headers.length}`);
    lab.manager.dispose();
  }

  // ---------- 7h. 失效后在途旧探测不回填结论、不覆盖或清掉新长期票 ----------
  // 发现卡住：旧调用在第一个 await 前已捕获旧缓存对象；复用验票被拒后重签同样只落旧对象。
  const staleCases = [
    { id: "discover", label: "发现尚未完成", gate: { stage: "discover" as const, nth: 1 } },
    { id: "reject", label: "复用验票被拒", gate: { stage: "verify" as const, nth: 2, reject: true }, seed: true },
  ];
  for (const c of staleCases) {
    const lab = probeLab(`policy-desktop-stale-${c.id}`, { gate: c.gate });
    if ("seed" in c) {
      await lab.manager.probeDesktop(false);
      lab.clock.at += 60_000;
    }
    const stalePending = lab.manager.probeDesktop(false);
    await lab.entered.promise;
    lab.manager.dropDesktopProbe();
    lab.clock.at += 10_000;
    const beforeFresh = lab.headers.length;
    const fresh = await lab.manager.probeDesktop(false);
    const freshHeader = fresh.kind === "attached" ? fresh.cookie : "";
    check(`${c.label}：失效后新一代探测完成并拿到新票`,
      fresh.kind === "attached" && lab.headers.length === beforeFresh + 1 && freshHeader === lab.headers[beforeFresh]);
    lab.clock.at += 1_000;
    lab.release.resolve();
    const stale = await stalePending;
    const afterStale = lab.headers.length;
    check(`${c.label}：旧在途完成返回旧票，但不覆盖新票`,
      stale.kind === "attached" && stale.cookie !== freshHeader && lab.headers[afterStale - 1] === stale.cookie);
    const cachedAfter = await lab.manager.probeDesktop(false);
    check(`${c.label}：旧结果没有回填 10 秒结论`,
      cachedAfter.kind === "attached" && cachedAfter.cookie === freshHeader && lab.headers.length === afterStale);
    lab.clock.at += 11_000;
    const reused = await lab.manager.probeDesktop(false);
    check(`${c.label}：TTL 过后验的是新一代票`,
      reused.kind === "attached" && reused.cookie === freshHeader && lab.headers.length === afterStale + 1 && lab.headers[afterStale] === freshHeader);
    lab.manager.dispose();
  }

  // ---------- 7i. 启动轮询与普通探测共用在途去重、10 秒结论与长期票缓存 ----------
  {
    let running = false;
    let launches = 0;
    const lab = probeLab("policy-desktop-start-cache", { running: () => running });
    (lab.manager as unknown as { launchDesktop(): Promise<void> }).launchDesktop = async () => {
      launches += 1;
      running = true;
    };
    const info = await lab.manager.ensure({ target: "desktop", start: true });
    check("启动轮询连上后发布桌面端就绪信息", info.ownership === "desktop" && info.cookie !== undefined && lab.headers.length === 1 && launches === 1,
      `headers=${lab.headers.length} launches=${launches}`);
    const cached = await lab.manager.probeDesktop(false);
    check("启动轮询把 10 秒结论更新为 attached（不是旧 not-running）", cached.kind === "attached" && cached.cookie === info.cookie && lab.headers.length === 1);
    lab.clock.at += 11_000;
    const again = await lab.manager.probeDesktop(false);
    check("启动轮询签出的票被下一次心跳复用，不重复签票", again.kind === "attached" && again.cookie === info.cookie && lab.headers.length === 2 &&
      lab.headers[1] === info.cookie && new Set(lab.headers).size === 1, `headers=${lab.headers.length} distinct=${new Set(lab.headers).size}`);
    lab.manager.dispose();
  }

  // ---------- 7j. 已运行的桌面端仍在启动：早期票被拒不立刻报凭据错误，下一轮探测再定性 ----------
  {
    const clock = { at: 1_700_000_000_000 };
    let verifies = 0;
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined, group: "policy-desktop-booting", url: "", command: "",
      desktopExecutable: DESKTOP_EXE, autoConnect: false, log: () => undefined,
      desktop: desktopDeps({
        now: () => clock.at,
        // 第一次完整探测两签都被拒（认证提供者还没挂上），下一轮探测就通过。
        verifyCookie: async () => (++verifies <= 2 ? "rejected" : "ok"),
      }),
    });
    managers.push(manager);
    const info = await manager.ensure({ target: "desktop", start: false });
    check(
      "桌面端早期票被拒：等下一轮探测接上，而不是立刻报凭据错误",
      info.ownership === "desktop" && verifies === 3,
      `ownership=${info.ownership} verifies=${String(verifies)}`,
    );
    manager.dispose();
  }

  // ---------- 7k. 已运行的桌面端暂未就绪（HTTP 200 非 ok）：start:true 只轮询，不重新拉起 ----------
  {
    const clock = { at: 1_700_000_000_000 };
    let verifies = 0;
    const { manager, launched } = notReadyDesktopLab(
      "policy-desktop-not-ready",
      async () => (++verifies === 1 ? "not-ready" : "ok"),
      () => clock.at,
    );
    const info = await manager.ensure({ target: "desktop", start: true });
    check(
      "已运行但暂未就绪：start:true 在原时限内轮询到就绪，不调用 launch",
      info.ownership === "desktop" && verifies === 2 && launched() === 0,
      `verifies=${String(verifies)} launches=${String(launched())}`,
    );
    const cached = await manager.probeDesktop(false);
    check(
      "暂未就绪之后连上的结论写入 10 秒缓存",
      cached.kind === "attached" && cached.cookie === info.cookie,
      cached.kind,
    );
    manager.dispose();
  }

  // ---------- 7l. 已运行的桌面端：短暂 401 → 200 非 ok → 成功，start:true 只轮询、不二次启动 ----------
  {
    const clock = { at: 1_700_000_000_000 };
    let verifies = 0;
    const seen: string[] = [];
    const { manager, launched } = notReadyDesktopLab(
      "policy-desktop-boot-401-not-ready",
      async (_baseUrl, cookie) => {
        verifies += 1;
        seen.push(cookie);
        // 第一轮两次签票都被拒（认证提供者还没挂上）；第二轮已发现但一元方法未就绪；
        // 第三轮重验第二轮签到的那张票就绪。
        if (verifies <= 2) return "rejected";
        if (verifies === 3) return "not-ready";
        return "ok";
      },
      () => clock.at,
    );
    const info = await manager.ensure({ target: "desktop", start: true });
    check(
      "已运行：短暂 401 → 200 非 ok → 成功，start:true 只轮询不二次启动",
      info.ownership === "desktop" &&
        verifies === 4 &&
        launched() === 0 &&
        seen.length === 4 &&
        new Set(seen.slice(2)).size === 1,
      `verifies=${String(verifies)} launches=${String(launched())}`,
    );
    manager.dispose();
  }

  // ---------- 7m. 已运行但持续暂未就绪：到上限按没可连服务处理，留给心跳重探，不拉起 ----------
  {
    const clock = { at: 1_700_000_000_000 };
    let verifies = 0;
    const { manager, launched } = notReadyDesktopLab(
      "policy-desktop-not-ready-timeout",
      async () => {
        verifies += 1;
        // 每次验票都跨过 30 秒等待上限：第一轮进入轮询，下一轮判定超时。
        clock.at += 31_000;
        return "not-ready";
      },
      () => clock.at,
    );
    const result = await manager.ensure({ target: "desktop", start: true }).catch((error: unknown) => error);
    check(
      "持续暂未就绪到上限：按没可连服务收场（不是启动类失败、不拉起），留给心跳重探",
      result instanceof ServerNotRunningError && verifies === 2 && launched() === 0 && manager.getStatus().state !== "ready",
      `${String(result)} verifies=${String(verifies)} launches=${String(launched())}`,
    );
    manager.dispose();
  }

  // ---------- 7n. 暂未就绪的轮询期间停止连接：以取消收场，不拉起也不再探测 ----------
  {
    let notReadySeen!: () => void;
    const seenNotReady = new Promise<void>((resolve) => { notReadySeen = resolve; });
    let verifies = 0;
    const { manager, launched } = notReadyDesktopLab(
      "policy-desktop-not-ready-cancel",
      async () => {
        verifies += 1;
        notReadySeen();
        return "not-ready";
      },
    );
    const connecting = manager.ensure({ target: "desktop", start: true }).catch((error: unknown) => error);
    await seenNotReady;
    // 让第一轮结束并进入 1 秒轮询等待，再叫停。
    await new Promise((resolve) => setTimeout(resolve, 20));
    await manager.stop({ cancelWait: true });
    await manager.stop({ release: true });
    const result = await connecting;
    check(
      "暂未就绪的轮询期间停止连接：WaitCancelledError，不拉起也不再探测",
      result instanceof WaitCancelledError && verifies === 1 && launched() === 0,
      `${String(result)} verifies=${String(verifies)} launches=${String(launched())}`,
    );
    manager.dispose();
  }
  // ---------- 8. 用户点「停止连接」：彻底交还占用，且**心跳不许接回来**（2026-09-19） ----------
  //
  // 用户口径：不连就不占用。只"断"不"挡"是不够的——心跳 5 秒后会看到"会合文件里那套还活着"
  // 并立刻重新接上，用户看到的是"点了停止，过一会儿又连上了"。
  // 这里直接调私有的 `heartbeatTick`（编译产物里没有 private；等 5 秒太慢，而它正是唯一会
  // "自己接回来"的那条路径）。
  {
    const group = "policy-release";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const internalUrl = await listen();
    publishState(group, { baseUrl: internalUrl.baseUrl, token: "internal-token", socket });
    const daemon = await listenDaemon(socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);

    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    check("先接上内部", daemon.clients() === 1, `clients=${daemon.clients()}`);

    manager.releaseInternal();
    await waitFor(() => daemon.clients() === 0);
    check("「停止连接」：与守护进程的连接交还了（对面 0 条）", daemon.clients() === 0, `clients=${daemon.clients()}`);
    check("「停止连接」：状态回到按钮态", manager.getStatus().state === "stopped", manager.getStatus().state);
    check("「停止连接」：不再报内部那套后台（peekState 为空）", manager.peekState() === undefined);

    // 心跳跑一轮：**这是关键**——守护进程此刻还活着，接回分支就在眼前
    await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      "心跳**没有**把连接自动接回来（用户叫停要一直算数，直到他显式动作）",
      daemon.clients() === 0,
      `clients=${daemon.clients()}`,
    );

    // 显式动作（发消息 / 点连接按钮都走这条路）：必须能重新接上
    const again = await manager.ensure({ start: false, target: "internal" });
    check("显式动作能重新接上（叫停不把这条路焊死）", again.baseUrl === internalUrl.baseUrl, again.baseUrl);
    await waitFor(() => daemon.clients() === 1);
    check("显式动作之后守护进程又看到 1 条活连接", daemon.clients() === 1, `clients=${daemon.clients()}`);

    manager.dispose();
    await daemon.close();
    await internalUrl.close();
  }

  // ---------- 9. 「停止连接」之后再点「重启内部 DSH」：无活控制连接必须拒绝，不临时接入 ----------
  //
  // 停止与重启只允许走本窗口**已有的**内部活控制连接。「停止连接」交还占用之后
  // `connection` 是空的；`restart({target:"internal"})` 仍兼容这一调用形状，但必须拒绝：
  // 不临时开连接、不发 restart 控制帧、不改目标、不去等新地址。
  {
    const group = "policy-restart-detached";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const oldUrl = await listen();
    const newUrl = await listen();
    publishState(group, { baseUrl: oldUrl.baseUrl, token: "old-token", socket, serverPid: 4242 });
    const daemon = await listenDaemon(socket, (action) => {
      if (action !== "restart") return;
      // 模拟真实守护进程：重起 dsh 要几秒，这段时间会合文件里还是**旧**的那一份
      setTimeout(() => {
        publishState(group, { baseUrl: newUrl.baseUrl, token: "new-token", socket, serverPid: 9001 });
      }, 700);
    });
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);

    await manager.ensure({ start: false, target: "internal" });
    const restarted = await manager.restart({ target: "internal" });
    check(
      "持有控制连接时沿用原连接重启，等到新地址和令牌才返回",
      daemon.opened() === 1 && daemon.controls().join(",") === "restart" &&
        restarted.baseUrl === newUrl.baseUrl && restarted.token === "new-token",
      `opened=${daemon.opened()} controls=${daemon.controls().join(",")} url=${restarted.baseUrl}`,
    );
    manager.releaseInternal(); // = 界面上的「停止连接」
    await waitFor(() => daemon.clients() === 0);
    check("前置：交还占用之后对面 0 条连接", daemon.clients() === 0, `clients=${daemon.clients()}`);

    const controlsBefore = daemon.controls().length;
    const openedBefore = daemon.opened();
    let rejected: unknown;
    try {
      await manager.restart({ target: "internal" });
    } catch (error) {
      rejected = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      "「停止连接」之后再重启：无活控制连接时明确拒绝",
      rejected instanceof Error,
      String(rejected),
    );
    check(
      "「停止连接」之后再重启：不临时接入、不发 restart 控制帧",
      daemon.opened() === openedBefore && daemon.controls().length === controlsBefore,
      `opened=${daemon.opened() - openedBefore} controls=${daemon.controls().slice(controlsBefore).join(",") || "（无）"}`,
    );
    check(
      "被拒绝的重启没有重新占用连接（对面 0 条、快照 connected=false）",
      daemon.clients() === 0 && manager.snapshot().connected === false,
      `clients=${daemon.clients()} connected=${manager.snapshot().connected}`,
    );

    manager.dispose();
    await daemon.close();
    await oldUrl.close();
    await newUrl.close();
  }

  // ---------- 9b. 没有内部活连接时拒绝 stop / restart，不打断外部等待、不改目标 ----------
  {
    const group = "policy-stop-restart-refusal-external";
    const dead = await listen();
    const externalUrl = dead.baseUrl;
    await dead.close();
    const launcher = fakeLauncher();
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: externalUrl,
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: launcher.launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    let settled: unknown;
    const externalWait = manager.ensure({ start: false, target: "external" }).then(
      () => {
        settled = "resolved";
      },
      (error: unknown) => {
        settled = error;
      },
    );
    await waitFor(
      () => manager.snapshot().target === "external" && manager.snapshot().status.state === "starting",
    );

    const stopped = await manager.stop({ askSupervisor: true });
    let rejected: unknown;
    try {
      await manager.restart({ target: "internal" });
    } catch (error) {
      rejected = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const snap = manager.snapshot();
    check(
      "无内部活控制连接时 stop({askSupervisor:true}) 与 restart({target:'internal'}) 都拒绝",
      stopped === false && rejected instanceof Error,
      `stop=${stopped} restart=${String(rejected)}`,
    );
    check(
      "拒绝不切换目标、不记停止闸、不启动内部、不改外部等待状态",
      snap.target === "external" &&
        snap.status.state === "starting" &&
        snap.stoppedByUser === false &&
        snap.detachedByUser === false &&
        launcher.calls() === 0,
      `target=${String(snap.target)} status=${snap.status.state} stopped=${snap.stoppedByUser} launched=${launcher.calls()}`,
    );
    check("拒绝不打断外部在途等待", settled === undefined, String(settled));

    manager.cancelWaiting();
    await externalWait;
    check("外部等待仍只由明确的等待取消结束", settled instanceof WaitCancelledError, String(settled));
    manager.dispose();
  }

  // ---------- 9c. 重启等新地址的异步探测返回时已停止 / 已换目标：不能由恢复路径复活内部连接 ----------
  for (const action of ["release", "external"] as const) {
    const group = `policy-restart-race-${action}`;
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const oldUrl = await listen();
    const newUrl = await listen();
    const externalUrl = await listen();
    publishState(group, { baseUrl: oldUrl.baseUrl, token: "old-token", socket, serverPid: 4242, startedAt: 1_000 });
    const daemon = await listenDaemon(socket, (received) => {
      if (received !== "restart") return;
      publishState(group, {
        baseUrl: newUrl.baseUrl,
        token: "new-token",
        socket,
        serverPid: 9001,
        startedAt: 2_000,
      });
    });
    const launcher = fakeLauncher();
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: action === "external" ? externalUrl.baseUrl : "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: launcher.launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    let releaseProbe!: () => void;
    const gate = new Promise<void>((resolve) => { releaseProbe = resolve; });
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
    try {
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      const probe = manager as unknown as { usable: (state: unknown) => Promise<boolean> };
      const originalUsable = probe.usable.bind(manager);
      let gated = false;
      probe.usable = async (state: unknown) => {
        const result = await originalUsable(state as never);
        if (!gated) {
          gated = true;
          enteredResolve();
          await gate;
        }
        return result;
      };

      let restarted: unknown;
      const restarting = manager.restart().then(
        () => { restarted = "resolved"; },
        (error: unknown) => { restarted = error; },
      );
      await entered;
      if (action === "release") {
        await manager.stop({ release: true });
      } else {
        const info = await manager.ensure({ start: false, target: "external" });
        check(
          `重启异步探测期间切到外部（${action}）：外部连接正常建立`,
          info.baseUrl === externalUrl.baseUrl && manager.snapshot().target === "external",
          `${info.baseUrl} / ${String(manager.snapshot().target)}`,
        );
      }
      await waitFor(() => daemon.clients() === 0);
      const openedAtCancel = daemon.opened();
      const controlsAtCancel = daemon.controls().length;
      releaseProbe();
      await restarting;
      await new Promise((resolve) => setTimeout(resolve, 300));
      check(
        `重启异步探测返回时已${action === "release" ? "停止" : "换目标"}：以取消收场，不调用 ensure 恢复`,
        restarted instanceof WaitCancelledError,
        String(restarted),
      );
      check(
        `重启异步探测返回时已${action === "release" ? "停止" : "换目标"}：未复活内部连接、未新开 socket、未再启动`,
        daemon.opened() === openedAtCancel &&
          daemon.controls().length === controlsAtCancel &&
          daemon.clients() === 0 &&
          launcher.calls() === 0 &&
          manager.snapshot().connected === false,
        `opened=${daemon.opened() - openedAtCancel} frames=${daemon.controls().length - controlsAtCancel} clients=${daemon.clients()} launches=${launcher.calls()} connected=${manager.snapshot().connected}`,
      );
      if (action === "release") {
        check(
          "重启异步探测返回时已释放：粘性目标仍是内部、没有被恢复路径改回就绪",
          manager.snapshot().target === "internal" &&
            manager.snapshot().detachedByUser === true &&
            manager.snapshot().status.state !== "ready" &&
            manager.snapshot().activeBaseUrl === undefined,
          `target=${String(manager.snapshot().target)} status=${manager.snapshot().status.state} detached=${manager.snapshot().detachedByUser}`,
        );
      } else {
        check(
          "重启异步探测返回时已换目标：仍是外部目标与外部分就绪状态，没有被恢复路径切回内部",
          manager.snapshot().target === "external" &&
            manager.snapshot().status.state === "ready" &&
            manager.snapshot().status.info?.ownership === "external" &&
            manager.snapshot().activeBaseUrl === externalUrl.baseUrl,
          `target=${String(manager.snapshot().target)} status=${manager.snapshot().status.state} ownership=${String(manager.snapshot().status.info?.ownership)}`,
        );
      }
    } finally {
      releaseProbe();
      manager.dispose();
      await daemon.close();
      await oldUrl.close();
      await newUrl.close();
      await externalUrl.close();
    }
  }
  // ---------- 9d. Windows 同 PID 且没看见清空：前后非空令牌 / 地址变化也是换代证据 ----------
  //
  // 重启控制帧发出后旧连接可能还会推一份尚未变化的状态，把 status 写回旧 ready；
  // 假守护随后直接换令牌与端口（PID、启动时刻都复用，不发布清空或 starting）。
  // 旧端点始终可答：它既不能被当成新代提前返回，也不能在恢复时被 cached ready 交出去。
  {
    const group = "policy-restart-same-pid-new-token";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const oldUrl = await listen();
    const newUrl = await listen();
    const oldToken = "policy-restart-old-token";
    const newToken = "policy-restart-new-token";
    const startedAt = 1_000;
    const serverPid = 4242;
    publishState(group, { baseUrl: oldUrl.baseUrl, token: oldToken, socket, serverPid, startedAt });
    const logs: string[] = [];
    const daemon = await listenDaemon(socket, (action) => {
      if (action !== "restart") return;
      // 让旧状态推送在 restart 已把状态置为 starting 之后到达，制造旧 cached ready。
      setTimeout(() => {
        const oldState = readState(directory);
        if (oldState?.token === oldToken) daemon.sendState({ t: "state", state: oldState, clients: 1 });
      }, 150);
      // 不经过 baseUrl 清空 / starting：同 PID、同启动时刻，只换启动令牌和端口。
      setTimeout(() => {
        publishState(group, { baseUrl: newUrl.baseUrl, token: newToken, socket, serverPid, startedAt });
      }, 1_400);
    });
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: (line) => logs.push(line),
    });
    managers.push(manager);
    let restarted: Promise<Awaited<ReturnType<SupervisorManager["restart"]>>> | undefined;
    try {
      const initial = await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      check(
        "前置：已接上旧端点，持有真实控制连接",
        initial.baseUrl === oldUrl.baseUrl &&
          initial.token === oldToken &&
          daemon.clients() === 1 &&
          manager.snapshot().connected,
        `initial=${initial.baseUrl} clients=${daemon.clients()}`,
      );

      restarted = manager.restart({ target: "internal" });
      void restarted.catch(() => undefined);
      const early = await settleWithin(restarted, 650);
      const oldResponse = await fetch(oldUrl.baseUrl);
      const oldBody = await oldResponse.text();
      check(
        "旧端点仍可答时，同 PID / 旧令牌不能提前算重启完成",
        early.status === "pending" &&
          oldResponse.ok &&
          oldBody === "ok" &&
          daemon.controls().join(",") === "restart",
        `status=${early.status} oldOk=${oldResponse.ok} controls=${daemon.controls().join(",")}`,
      );

      const outcome = await settleWithin(restarted, 3_500);
      const completed = outcome.status === "fulfilled" ? outcome.value : undefined;
      check(
        "同 PID 直接换代（新令牌、不同端口）在有界等待内完成",
        completed?.baseUrl === newUrl.baseUrl &&
          completed?.token === newToken &&
          daemon.controls().join(",") === "restart",
        `status=${outcome.status} url=${completed?.baseUrl ?? "（无）"} controls=${daemon.controls().join(",")}`,
      );
      const snap = manager.snapshot();
      check(
        "重启结果与管理器就绪状态都是新端点，不是旧 cached ready",
        snap.status.state === "ready" &&
          snap.status.info?.baseUrl === newUrl.baseUrl &&
          snap.status.info?.token === newToken &&
          snap.activeBaseUrl === newUrl.baseUrl,
        `state=${snap.status.state} url=${snap.status.info?.baseUrl ?? "（无）"}`,
      );
      const recovered = await settleWithin(manager.ensure({ start: true, target: "internal" }), 1_000);
      check(
        "controller 随后的 ensure 也同样拿到新端点",
        recovered.status === "fulfilled" &&
          recovered.value.baseUrl === newUrl.baseUrl &&
          recovered.value.token === newToken,
        `status=${recovered.status} url=${recovered.status === "fulfilled" ? recovered.value.baseUrl : "（无）"}`,
      );
      check(
        "重启恢复沿用原控制连接（不新开 socket），新代可达性核对通过",
        daemon.opened() === 1 &&
          daemon.clients() === 1 &&
          manager.snapshot().connected &&
          oldResponse.ok,
        `opened=${daemon.opened()} clients=${daemon.clients()} connected=${manager.snapshot().connected}`,
      );
      check(
        "重启日志不包含新旧启动令牌",
        logs.every((line) => !line.includes(oldToken) && !line.includes(newToken)),
        `${logs.length} 行日志`,
      );
    } finally {
      manager.dispose();
      if (restarted) await settleWithin(restarted, 1_000);
      await daemon.close();
      await oldUrl.close();
      await newUrl.close();
    }
  }

  // ---------- 9e. 新令牌已出现但新端点不可达：旧端点可答也不退回去，取消有界收场 ----------
  {
    const group = "policy-restart-new-token-unreachable";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const oldUrl = await listen();
    const deadUrl = await listen();
    const newBaseUrl = deadUrl.baseUrl;
    await deadUrl.close();
    const oldToken = "policy-unreachable-old-token";
    const newToken = "policy-unreachable-new-token";
    const startedAt = 1_000;
    const serverPid = 4242;
    publishState(group, { baseUrl: oldUrl.baseUrl, token: oldToken, socket, serverPid, startedAt });
    const daemon = await listenDaemon(socket, (action) => {
      if (action !== "restart") return;
      setTimeout(() => {
        publishState(group, { baseUrl: newBaseUrl, token: newToken, socket, serverPid, startedAt });
      }, 200);
    });
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    let restarted: Promise<Awaited<ReturnType<SupervisorManager["restart"]>>> | undefined;
    try {
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      restarted = manager.restart({ target: "internal" });
      void restarted.catch(() => undefined);
      const waiting = await settleWithin(restarted, 1_300);
      const oldResponse = await fetch(oldUrl.baseUrl);
      const oldBody = await oldResponse.text();
      check(
        "新令牌已发布但新端点不可达：旧端点仍可答也不算就绪，继续等待",
        waiting.status === "pending" &&
          oldResponse.ok &&
          oldBody === "ok" &&
          daemon.clients() === 1 &&
          manager.snapshot().status.state !== "ready",
        `status=${waiting.status} oldOk=${oldResponse.ok} state=${manager.snapshot().status.state}`,
      );

      manager.cancelWaiting();
      const cancelled = await settleWithin(restarted, 2_500);
      check(
        "对不可达新代的重启等待可由取消有界结束",
        cancelled.status === "rejected" && cancelled.reason instanceof WaitCancelledError,
        `status=${cancelled.status} reason=${cancelled.status === "rejected" ? String(cancelled.reason) : "（无）"}`,
      );
    } finally {
      manager.dispose();
      if (restarted) await settleWithin(restarted, 1_000);
      await daemon.close();
      await oldUrl.close();
    }
  }

  // ---------- 9f. 重启开始时旧 ensurePromise 在取消后不得被新恢复错误复用 ----------
  //
  // 用一条仍连着控制 socket、但旧 bringUp 卡在可用性查询里的 ensure 构造真实冲突；
  // 重启获准后取消等待，旧 ensure 仍被自己的异步查询挂住。恢复轮必须新建 bringUp
  // 并拿到新端点，旧轮迟到只能以取消收场，不能清掉新轮的 promise / 许可或状态。
  {
    const group = "policy-restart-retire-ensure";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const oldUrl = await listen();
    const newUrl = await listen();
    const oldToken = "policy-ensure-old-token";
    const newToken = "policy-ensure-new-token";
    const startedAt = 1_000;
    const serverPid = 4242;
    publishState(group, { baseUrl: oldUrl.baseUrl, token: oldToken, socket, serverPid, startedAt });
    const daemon = await listenDaemon(socket, (action) => {
      if (action !== "restart") return;
      publishState(group, { baseUrl: newUrl.baseUrl, token: newToken, socket, serverPid, startedAt });
    });
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    let releaseUsable!: (value: boolean) => void;
    const usableGate = new Promise<boolean>((resolve) => { releaseUsable = resolve; });
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve; });
    const probe = manager as unknown as { usable: (state: unknown) => Promise<boolean> };
    const originalUsable = probe.usable.bind(manager);
    let gated = false;
    probe.usable = async (state: unknown) => {
      if (!gated) {
        gated = true;
        enteredResolve();
        return usableGate;
      }
      return originalUsable(state as never);
    };
    let oldEnsure: Promise<Awaited<ReturnType<SupervisorManager["ensure"]>>> | undefined;
    let restarting: Promise<Awaited<ReturnType<SupervisorManager["restart"]>>> | undefined;
    try {
      oldEnsure = manager.ensure({ start: false, target: "internal" });
      void oldEnsure.catch(() => undefined);
      await entered;
      await waitFor(() => daemon.clients() === 1);
      const internals = manager as unknown as { ensurePromise?: Promise<unknown> };
      const pendingEnsure = internals.ensurePromise;
      check(
        "前置：旧 ensurePromise 在飞，且真实控制 socket 已连上",
        pendingEnsure !== undefined &&
          manager.snapshot().connected &&
          daemon.clients() === 1,
        `connected=${manager.snapshot().connected} clients=${daemon.clients()}`,
      );

      restarting = manager.restart({ target: "internal" });
      void restarting.catch(() => undefined);
      await waitFor(() => readState(directory)?.token === newToken, 1_500);
      check(
        "前置：假守护收到重启并发布同 PID / 新令牌 / 新端口",
        readState(directory)?.token === newToken && daemon.controls().join(",") === "restart",
        `controls=${daemon.controls().join(",")}`,
      );
      manager.cancelWaiting();
      const cancelledRestart = await settleWithin(restarting, 1_000);
      check(
        "重启等待取消后有界以 WaitCancelledError 收场",
        cancelledRestart.status === "rejected" && cancelledRestart.reason instanceof WaitCancelledError,
        `status=${cancelledRestart.status}`,
      );

      const recovered = await settleWithin(manager.ensure({ start: true, target: "internal" }), 1_200);
      check(
        "取消后的新恢复新建 bringUp，拿到新端点而不是复用旧 ensurePromise",
        recovered.status === "fulfilled" &&
          recovered.value.baseUrl === newUrl.baseUrl &&
          recovered.value.token === newToken &&
          pendingEnsure !== undefined &&
          internals.ensurePromise !== pendingEnsure,
        `status=${recovered.status} url=${recovered.status === "fulfilled" ? recovered.value.baseUrl : "（无）"}`,
      );

      releaseUsable(false);
      const oldOutcome = await settleWithin(oldEnsure, 1_000);
      check(
        "被取代的旧 bringUp 迟到只以取消收场，不清掉新就绪",
        oldOutcome.status === "rejected" &&
          oldOutcome.reason instanceof WaitCancelledError &&
          manager.snapshot().status.state === "ready" &&
          manager.snapshot().status.info?.baseUrl === newUrl.baseUrl &&
          manager.snapshot().status.info?.token === newToken,
        `status=${oldOutcome.status} state=${manager.snapshot().status.state} url=${String(manager.snapshot().status.info?.baseUrl)}`,
      );
    } finally {
      releaseUsable(false);
      manager.dispose();
      if (restarting) await settleWithin(restarting, 1_000);
      if (oldEnsure) await settleWithin(oldEnsure, 1_000);
      await daemon.close();
      await oldUrl.close();
      await newUrl.close();
    }
  }

  // ---------- 10. 停止入口收敛：一个 `stop(options)`，旧入口全是薄壳（2026-09-19 第二轮） ----------
  //
  // 这一组钉的是**收敛后的映射与并发**，不是"某一句写在哪个函数里"：
  // 判据仍然是"对面（真 socket 服务端）看到几条活连接、收到几条 `stop` 控制帧"。
  //
  // 三个 flag 各自的必要性与"少了它会怎样"见 `StopOptions` 的注释；这里逐条走一遍：
  // 只取消等待不收连接、收连接不发帧、置闸、连点只发一条帧。
  {
    const group = "policy-stop-entry";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const url = await listen();
    // 先摆成"守护进程在跑、dsh 还没就绪"：`ensure()` 会连上 socket 然后**等就绪**
    // （没有时长上限）——这正是 `cancelWait` 那一档要打断的那一轮。
    publishState(group, { starting: true, socket });
    const daemon = await listenDaemon(socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    /** 对面收到的 `stop` 控制帧条数：**并发合并**的唯一判据。 */
    const stopFrames = () => daemon.controls().filter((action) => action === "stop").length;
    /**
     * 数"对面收到几条 `stop` 帧"。
     *
     * 必须**等事件到达**再数：控制帧是写进 socket 的，对面读到它要等自己的读循环跑起来
     * （下一个 tick）。刚 `await stop()` 就数，数到的是 0；而那条帧随后会在**下一段**里冒出来
     * ——上一条迟到，后面的差值全错（这是我写第一版时踩的坑，实测 4 条红）。
     *
     * 判据没有放松：等到它到达（最多 1s），再多等 300ms 让**重复帧**也有机会冒头，然后要求
     * 恰好 `expected` 条——"一条没发"与"发了两条"都会红。
     */
    const expectStopFrames = async (expected: number): Promise<number> => {
      await waitFor(() => stopFrames() >= expected, 1_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      return stopFrames();
    };

    // ① `cancelWaiting()` = `stop({ cancelWait: true })`：只中止等待，**不收连接**
    let waitError: unknown;
    const waiting = manager.ensure({ start: false, target: "internal" }).catch((error: unknown) => {
      waitError = error;
    });
    await waitFor(() => daemon.clients() === 1);
    check("前置：等就绪那一轮已经把 socket 连上（对面 1 条）", daemon.clients() === 1, `clients=${daemon.clients()}`);
    manager.cancelWaiting();
    await waiting;
    check(
      "cancelWaiting()：在途等待立刻以 WaitCancelledError 结束（不是超时失败）",
      waitError instanceof WaitCancelledError,
      String(waitError),
    );
    check(
      "cancelWaiting() **不收连接**（对面仍是 1 条：这一档必须留着 socket）",
      daemon.clients() === 1,
      `clients=${daemon.clients()}`,
    );
    check("cancelWaiting() 一条控制帧都不发", (await expectStopFrames(0)) === 0, `stop 帧=${stopFrames()}`);

    // ② `stop({})` = 旧 `detachInternal()` 那一档：收连接、清掉本窗口的记忆、**不碰进程、不发帧**
    const detached = await manager.stop({});
    await waitFor(() => daemon.clients() === 0);
    check(
      "stop({}) 收掉连接（对面 0 条）且**不发控制帧**（收连接不是请求）",
      daemon.clients() === 0 && (await expectStopFrames(0)) === 0,
      `clients=${daemon.clients()} stop 帧=${stopFrames()}`,
    );
    check("stop({}) 返回 false（没有请求可发——返回值的语义是「请求有没有真的发出去」）", detached === false, String(detached));
    const afterDetach = manager.snapshot();
    check(
      "stop({}) 之后快照如实：手里没有连接，且**本窗口不再记着这一套**（remembered / generation 都空）",
      afterDetach.connected === false && afterDetach.remembered === false && afterDetach.generation === undefined,
      `connected=${afterDetach.connected} remembered=${afterDetach.remembered} generation=${String(afterDetach.generation)}`,
    );
    check(
      "stop({}) **不置任何闸**（置闸与杀进程都不做，那是老 detachInternal 的定义）",
      afterDetach.detachedByUser === false && afterDetach.stoppedByUser === false,
      `detached=${afterDetach.detachedByUser} stopped=${afterDetach.stoppedByUser}`,
    );
    // 口径写清（这是新 API 的语义）：`state` 沿用 `peekState()`，**含磁盘回退**——"我交还了"
    // 不等于"磁盘上没有这一套"（别的窗口还在用、或它刚被交还还没退场，会合文件都还在）。
    // 所以判"本窗口还占不占用"要看 `connected` / `remembered`，不要看 `state`。
    check(
      "口径：stop({}) 之后 `state` 仍指向磁盘上那套还活着的后台（peekState 含磁盘回退）",
      manager.peekState()?.supervisorPid === process.pid,
      `peekState.supervisorPid=${manager.peekState()?.supervisorPid ?? "（空）"}`,
    );

    // ③ 显式动作要能把这一套**重新接上**（薄壳/入口都不许把这条路焊死）
    publishState(group, { baseUrl: url.baseUrl, token: "stop-token", socket });
    const info = await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    check(
      "显式动作重新接上（stop({}) 之后没有被焊死）",
      info.baseUrl === url.baseUrl && daemon.clients() === 1,
      `${info.baseUrl} clients=${daemon.clients()}`,
    );

    // ④ `stop({ release: true })` = 旧 `releaseInternal()`：置 `detachedByUser` 闸 + 收连接
    await manager.stop({ release: true });
    await waitFor(() => daemon.clients() === 0);
    const afterRelease = manager.snapshot();
    check(
      "stop({release:true})：交还占用（对面 0 条）+ 置起 detachedByUser 闸",
      daemon.clients() === 0 && afterRelease.detachedByUser === true,
      `clients=${daemon.clients()} detachedByUser=${afterRelease.detachedByUser}`,
    );
    check("stop({release:true})：不再报内部那套后台（peekState 为空）", manager.peekState() === undefined);
    check(
      "stop({release:true}) 之后状态是 stopped（按钮态），详情是 internal detached",
      manager.getStatus().state === "stopped" && manager.getStatus().detail === "internal detached",
      `${manager.getStatus().state} / ${manager.getStatus().detail ?? "（无）"}`,
    );
    check("stop({release:true}) 同样不发控制帧", (await expectStopFrames(0)) === 0, `stop 帧=${stopFrames()}`);

    // ⑤ `stop()`（**不给 options**）= 旧 `stopAndExit()`：请守护进程连 dsh 一起收场
    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    const beforeLegacy = stopFrames();
    const openedBeforeLegacy = daemon.opened();
    const legacyFirst = manager.stop();
    const stoppingInFlight = manager.snapshot().stopping;
    const legacySecond = manager.stop();
    const [legacyA, legacyB] = await Promise.all([legacyFirst, legacySecond]);
    const framesLegacy = await expectStopFrames(beforeLegacy + 1);
    check(
      "stop()（不给 options）请守护进程收场：对面收到恰好一条 stop 帧，返回 true",
      framesLegacy === beforeLegacy + 1 && legacyA === true && legacyB === true,
      `帧=${framesLegacy - beforeLegacy} a=${legacyA} b=${legacyB}`,
    );
    check(
      "这一帧走的是**手里那条连接**，不是新开的临时连接（对面一条新连接都没开）",
      daemon.opened() === openedBeforeLegacy,
      `opened=${daemon.opened() - openedBeforeLegacy}`,
    );
    check(
      "并发连点被合并：在飞时快照的 stopping 为真、事后复位，且只发了一条帧",
      stoppingInFlight === true && manager.snapshot().stopping === false && framesLegacy === beforeLegacy + 1,
      `在飞=${stoppingInFlight} 事后=${manager.snapshot().stopping} 帧=${framesLegacy - beforeLegacy}`,
    );
    check(
      "stop()（旧语义）也置 stoppedByUser、状态回按钮态",
      manager.snapshot().stoppedByUser === true && manager.getStatus().state === "stopped",
      `${manager.snapshot().stoppedByUser} / ${manager.getStatus().state}`,
    );

    // ⑥ 已经没有内部活控制连接：再要求「停止内部 DSH」必须拒绝，**不临时接入**。
    //    上一步的 stop() 已经把连接关了；这里只允许原样返回 false，不开新连接、不发帧。
    const beforeNoConn = stopFrames();
    const openedBeforeNoConn = daemon.opened();
    const refused = await manager.stop({ askSupervisor: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      "无活控制连接时 stop({askSupervisor:true}) 不临时接入、不发 stop 帧、返回 false",
      refused === false && stopFrames() === beforeNoConn && daemon.opened() === openedBeforeNoConn,
      `ret=${refused} 帧=${stopFrames() - beforeNoConn} opened=${daemon.opened() - openedBeforeNoConn}`,
    );

    // 同轮连点在没有活连接时同样只得到 false，且不会因为并发而开出任何临时连接/控制帧。
    const beforeDouble = stopFrames();
    const openedBeforeDouble = daemon.opened();
    const [doubleA, doubleB] = await Promise.all([
      manager.stop({ askSupervisor: true }),
      manager.stop({ askSupervisor: true }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      "无活连接时连点两次都拒绝：不开连接、不重复发帧（两个调用都拿到 false）",
      stopFrames() === beforeDouble && daemon.opened() === openedBeforeDouble && doubleA === false && doubleB === false,
      `帧=${stopFrames() - beforeDouble} opened=${daemon.opened() - openedBeforeDouble} a=${doubleA} b=${doubleB}`,
    );
    check("拒绝之后没有把连接接回来（对面 0 条）", daemon.clients() === 0, `clients=${daemon.clients()}`);

    // ⑦ `stop({ cancelWait: true })` 单独给出时**不收连接**（连接着也一样）
    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    const onlyWait = await manager.stop({ cancelWait: true });
    check(
      "stop({cancelWait:true}) 单独给出：不收连接（对面仍是 1 条）、返回 false",
      onlyWait === false && daemon.clients() === 1,
      `ret=${onlyWait} clients=${daemon.clients()}`,
    );

    // ⑧ 旧名字 `stopAndExit()` 仍然能用（薄壳走同一档）
    const beforeShell = stopFrames();
    const shell = await manager.stopAndExit();
    const framesShell = await expectStopFrames(beforeShell + 1);
    check(
      "旧名字 stopAndExit() 仍是真停止（薄壳不改变行为）",
      shell === true && framesShell === beforeShell + 1,
      `ret=${shell} 帧=${framesShell - beforeShell}`,
    );

    // 这一组自己收掉心跳：上面几处刻意制造的"连接断了但会合文件还在"正是心跳会自己接回的
    // 形状（那一档没有闸），别让它在下一次心跳里把这个断言环境改掉。
    manager.dispose();
    await daemon.close();
    await url.close();
  }

  // ---------- 10c. release + askSupervisor 同时给出：两个 flag 各司其职，不因另一个被拒绝而丢失 ----------
  {
    const group = "policy-stop-release-ask";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const url = await listen();
    publishState(group, { baseUrl: url.baseUrl, token: "combo-token", socket });
    const daemon = await listenDaemon(socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    const stopFrames = () => daemon.controls().filter((action) => action === "stop").length;
    try {
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      const openedBefore = daemon.opened();
      const framesBefore = stopFrames();
      const combo = await manager.stop({ release: true, askSupervisor: true });
      await waitFor(() => stopFrames() === framesBefore + 1);
      const afterConnectedCombo = manager.snapshot();
      check(
        "有活连接时 release+askSupervisor：仍走手里那条连接发出一条 stop（不新开连接）并返回 true",
        combo === true &&
          stopFrames() === framesBefore + 1 &&
          daemon.opened() === openedBefore,
        `ret=${combo} 帧=${stopFrames() - framesBefore} opened=${daemon.opened() - openedBefore}`,
      );
      check(
        "有活连接时 release+askSupervisor：交还占用 + 停止记账 + 停止档三者一起生效（两者都不吞）",
        afterConnectedCombo.detachedByUser === true &&
          afterConnectedCombo.stoppedByUser === true &&
          afterConnectedCombo.connected === false &&
          afterConnectedCombo.status.state === "stopped",
        `detached=${afterConnectedCombo.detachedByUser} stopped=${afterConnectedCombo.stoppedByUser} connected=${afterConnectedCombo.connected} status=${afterConnectedCombo.status.state}`,
      );

      // 再次显式接上（清掉两道闸），先只做 release，然后把组合 flag 用在**没有活连接**这一档。
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      await manager.stop({ release: true });
      await waitFor(() => daemon.clients() === 0);
      const beforeDetachedCombo = manager.snapshot();
      const framesBeforeDetached = stopFrames();
      const openedBeforeDetached = daemon.opened();
      const detachedCombo = await manager.stop({ release: true, askSupervisor: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const afterDetachedCombo = manager.snapshot();
      check(
        "无活连接时 release+askSupervisor：停止请求被拒绝（false），不临时接入也不发帧",
        detachedCombo === false &&
          stopFrames() === framesBeforeDetached &&
          daemon.opened() === openedBeforeDetached,
        `ret=${detachedCombo} 帧=${stopFrames() - framesBeforeDetached} opened=${daemon.opened() - openedBeforeDetached}`,
      );
      check(
        "无活连接时 release+askSupervisor：release 的闸仍生效，askSupervisor 不写停止记账",
        beforeDetachedCombo.stoppedByUser === false &&
          afterDetachedCombo.detachedByUser === true &&
          afterDetachedCombo.stoppedByUser === false &&
          afterDetachedCombo.connected === false,
        `before.stopped=${beforeDetachedCombo.stoppedByUser} after.detached=${afterDetachedCombo.detachedByUser} after.stopped=${afterDetachedCombo.stoppedByUser}`,
      );
    } finally {
      manager.dispose();
      await daemon.close();
      await url.close();
    }
  }

  // ---------- 10b. 用户停止后：心跳不许把**同一代**接回来 ----------
  //
  // 这一条是空闲退场的最后一道保险：停止请求未生效（丢了 / 没执行）时，心跳若把
  // 连接接回去，`clients.size` 就永远回不到 0，`idleSec` 到了也不会退场。
  {
    const group = "policy-stop-no-reattach";
    const socket = socketPathIn(supervisorDirectory(group), group);
    const internalUrl = await listen();
    publishState(group, { baseUrl: internalUrl.baseUrl, token: "token-1", socket });
    const daemon = await listenDaemon(socket);
    const manager = makeManager(group, false, fakeLauncher().launcher);
    managers.push(manager);

    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    // 假守护进程只记录 control、不真的退场：模拟"请求未生效"（丢了 / 没执行）时的兜底，
    // 这一档才需要 stoppedGeneration 挡住同代复接；正常收到 stop 会先落 stopping，不走这里。
    await manager.stop();
    await waitFor(() => daemon.clients() === 0);

    await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
    check(
      "用户停止后心跳不接回同一代（空闲退场才有机会发生）",
      daemon.clients() === 0 && manager.snapshot().connected === false,
      `clients=${daemon.clients()} connected=${manager.snapshot().connected}`,
    );

    // 别的窗口重新拉起一套（新世代）时仍要接上：挡的是"同一代"，不是"内部这一轴"
    await new Promise((resolve) => setTimeout(resolve, 5));
    publishState(group, { baseUrl: internalUrl.baseUrl, token: "token-2", socket });
    await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
    await waitFor(() => daemon.clients() === 1);
    check(
      "换了一代后心跳仍会自动接上（没有把“别的窗口拉起”一起挡掉）",
      daemon.clients() === 1 && manager.snapshot().connected,
      `clients=${daemon.clients()} connected=${manager.snapshot().connected}`,
    );

    manager.dispose();
    await daemon.close();
    await internalUrl.close();
  }

  // ---------- 11. 缓存 G1 / 磁盘 G2 且没有活控制连接：stop 拒绝，不临时接入、不写停止记账 ----------
  //
  // 旧实现会临时接入磁盘上的 G2 并把 `stoppedGeneration` 记成发送对象；新纪律下没有
  // 活控制连接就不发 stop、不开连接、不记停止世代。随后心跳仍按磁盘最新代（G2）正常
  // 接回，证明这次拒绝没有留下跨代副作用、也没有把内部这一轴焊死。
  {
    const group = "policy-stop-generation-detached";
    const g1Socket = socketFor("policy-stop-generation-detached-g1");
    const g2Socket = socketFor("policy-stop-generation-detached-g2");
    const g1Url = await listen();
    const g2Url = await listen();
    const daemon1 = await listenDaemon(g1Socket);
    const daemon2 = await listenDaemon(g2Socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    try {
      // G1：先真的接上一次，留下「缓存 G1」。
      publishState(group, { baseUrl: g1Url.baseUrl, token: "g1", socket: g1Socket, startedAt: 1_000 });
      const first = await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon1.clients() === 1);
      check("前置：已接上 G1", first.baseUrl === g1Url.baseUrl && daemon1.clients() === 1, `clients=${daemon1.clients()}`);

      // 丢掉活连接，但**保留缓存**（模拟窗口刚失联、状态缓存还是 G1）。
      (manager as unknown as { connection?: { close(): void } }).connection?.close();
      await waitFor(() => manager.snapshot().connected === false);
      check("前置：活连接已断、缓存仍记着 G1", !manager.snapshot().connected && manager.peekState()?.startedAt === 1_000);

      // 磁盘换成 G2（显式世代，不靠 Date.now 碰巧不同）。
      publishState(group, { baseUrl: g2Url.baseUrl, token: "g2", socket: g2Socket, startedAt: 2_000 });
      const stopped = await manager.stop();
      await new Promise((resolve) => setTimeout(resolve, 300));
      check(
        "(a) 缓存 G1 / 磁盘 G2 且无活控制连接：stop() 返回 false",
        stopped === false,
        `ret=${stopped}`,
      );
      check(
        "(a) 不临时接入 G2、也不误发给 G1（零新连接、零控制帧）",
        daemon2.opened() === 0 &&
          !daemon2.controls().includes("stop") &&
          !daemon1.controls().includes("stop"),
        `g2 opened=${daemon2.opened()} g2=${daemon2.controls().join(",") || "（无）"} g1=${daemon1.controls().join(",") || "（无）"}`,
      );
      check(
        "(a) 拒绝不写停止记账（stoppedByUser / stopping 都仍为 false）",
        manager.snapshot().stoppedByUser === false && manager.snapshot().stopping === false,
        `stopped=${manager.snapshot().stoppedByUser} stopping=${manager.snapshot().stopping}`,
      );

      // 假守护进程只记录、不执行停止；拒绝之后心跳按磁盘最新代正常接回。
      await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
      await waitFor(() => daemon2.clients() === 1);
      check(
        "(a) 随后心跳仍能接上磁盘新代 G2（拒绝没有挡掉真新代）",
        daemon2.clients() === 1 && manager.snapshot().connected,
        `clients=${daemon2.clients()} connected=${manager.snapshot().connected}`,
      );
    } finally {
      manager.dispose();
      await daemon1.close();
      await daemon2.close();
      await g1Url.close();
      await g2Url.close();
    }
  }

  // ---------- 12. 活连接 G1 / 缓存被轮询写成 G2：并发连点仍只对 G1 记账 ----------
  //
  // 这里刻意把 `this.state` 改成磁盘上的 G2（就绪轮询的 `onTick` 会这么干），而
  // `this.connection` 仍是 G1。第一次 stop 必须把 `stoppedGeneration` 记成 G1；紧接着的
  // 第二次调用此时已看不到活连接、只能读到 G2，但它必须被 `stopPromise` 合并，**不能**
  // 把记账改写成 G2（否则心跳会挡掉真正的新代）。
  {
    const group = "policy-stop-generation-live";
    const directory = supervisorDirectory(group);
    const g1Socket = socketFor("policy-stop-generation-live-g1");
    const g2Socket = socketFor("policy-stop-generation-live-g2");
    const g1Url = await listen();
    const g2Url = await listen();
    const daemon1 = await listenDaemon(g1Socket);
    const daemon2 = await listenDaemon(g2Socket);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: fakeLauncher().launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    try {
      publishState(group, { baseUrl: g1Url.baseUrl, token: "g1", socket: g1Socket, startedAt: 1_000 });
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon1.clients() === 1);
      check("前置：活连接确实接在 G1 上", daemon1.clients() === 1, `clients=${daemon1.clients()}`);

      // 磁盘换代成 G2；模拟就绪轮询把缓存覆写为 G2（活连接仍指 G1）。
      publishState(group, { baseUrl: g2Url.baseUrl, token: "g2", socket: g2Socket, startedAt: 2_000 });
      (manager as unknown as { state?: unknown }).state = readState(directory);
      check("前置：缓存已被覆写为 G2，但活连接仍是 G1", manager.peekState()?.startedAt === 2_000);

      // 同步连点两次：第二次执行时 connection 已被第一次清掉，只能看到磁盘 G2；
      // 它必须被合并，既不发第二条帧，也不改 `stoppedGeneration`。
      const firstStop = manager.stop();
      const inFlight = manager.snapshot().stopping;
      const secondStop = manager.stop();
      const [stopA, stopB] = await Promise.all([firstStop, secondStop]);
      await waitFor(() => daemon1.controls().includes("stop"));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const stopFramesOnG1 = daemon1.controls().filter((action) => action === "stop").length;
      check(
        "(b) 活连接 G1：stop 实际发给 G1，只发一条帧",
        stopA === true && stopB === true && inFlight === true && stopFramesOnG1 === 1,
        `a=${stopA} b=${stopB} inFlight=${inFlight} g1 帧=${stopFramesOnG1}`,
      );
      check(
        "(b) 并发第二次（只看到磁盘 G2）没有另开临时连接、没有误发 G2",
        daemon2.opened() === 0 && !daemon2.controls().includes("stop"),
        `opened=${daemon2.opened()} controls=${daemon2.controls().join(",") || "（无）"}`,
      );

      // 心跳看到磁盘 G2：如果记账被第二次改写成 G2，这里会被挡住；正确结果应接上 G2。
      await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
      await waitFor(() => daemon2.clients() === 1);
      check(
        "(b) 记账留在实际发送的 G1：心跳仍能接上真新代 G2",
        daemon2.clients() === 1 && manager.snapshot().connected,
        `clients=${daemon2.clients()} connected=${manager.snapshot().connected}`,
      );
    } finally {
      manager.dispose();
      await daemon1.close();
      await daemon2.close();
      await g1Url.close();
      await g2Url.close();
    }
  }

  // ---------- 13. 等就绪途中转 stopping：不能宣称 ready，且仍可 cancelWaiting ----------
  {
    const group = "policy-stopping-during-wait";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const url = await listen();
    publishState(group, { starting: true, socket, startedAt: 1_000 });
    const daemon = await listenDaemon(socket);
    const manager = makeManager(group, false, fakeLauncher().launcher);
    managers.push(manager);
    let settled: Error | "resolved" | undefined;
    const pending = manager.ensure({ start: false, target: "internal" }).then(
      () => {
        settled = "resolved";
      },
      (error: unknown) => {
        settled = error instanceof Error ? error : new Error(String(error));
      },
    );
    try {
      await waitFor(() => daemon.clients() === 1);
      check("前置：等就绪那一轮已接上守护进程", daemon.clients() === 1, `clients=${daemon.clients()}`);

      // 同一代（startedAt 不变）在等待途中退场：地址与 TCP 都还在，旧判据会把它当 ready。
      publishState(group, {
        baseUrl: url.baseUrl,
        token: "stopping-token",
        socket,
        startedAt: 1_000,
        stopping: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 900));
      check(
        "(c) 等待途中状态转 stopping 且地址可通：不发布 ready",
        manager.getStatus().state !== "ready",
        manager.getStatus().state,
      );
      check(
        "(c) 这一轮仍在等待（没有把退场误当成就绪收尾）",
        settled === undefined && manager.snapshot().state?.stopping === true,
        `settled=${String(settled)} stopping=${String(manager.snapshot().state?.stopping)}`,
      );

      manager.cancelWaiting();
      await pending;
      check("(c) 仍可由 cancelWaiting 叫停（WaitCancelledError）", settled instanceof WaitCancelledError, String(settled));
    } finally {
      manager.cancelWaiting();
      manager.dispose();
      await daemon.close();
      await url.close();
    }
  }

  // ---------- 14. ensureSupervisor 决策窗口出现 stopping：不 spawn 第二套 ----------
  //
  // 初始读盘为空 → 进入 `ensureSupervisor` 的 300ms settle 复查；复查前写入一份
  // 「正在退场、进程还活着」的会合状态（地址可达）。这条路径上若把"不可 ready"当成
  // "不存在"（例如把就绪判据直接交给 ensureSupervisor），就会在这里 spawn 第二套。
  {
    const group = "policy-ensure-stopping";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    const url = await listen();
    const launcher = fakeLauncher();
    const manager = makeManager(group, false, launcher.launcher);
    managers.push(manager);
    let settled: Error | "resolved" | undefined;
    const pending = manager.ensure({ start: true, target: "internal" }).then(
      () => {
        settled = "resolved";
      },
      (error: unknown) => {
        settled = error instanceof Error ? error : new Error(String(error));
      },
    );
    try {
      // 同步落盘：此时 ensureSupervisor 已经完成首次/重读检查、正处在 settle 的 300ms 等待里。
      publishState(group, {
        baseUrl: url.baseUrl,
        token: "stopping-token",
        socket,
        startedAt: 1_500,
        stopping: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 900));
      check(
        "(e) ensureSupervisor 复查窗口出现 stopping：零 spawn（不另起第二套）",
        launcher.calls() === 0,
        `calls=${launcher.calls()}`,
      );
      check("(e) 退场状态没有被直接发布成 ready", manager.getStatus().state !== "ready", manager.getStatus().state);
      check("(e) 这一轮仍在等待而不是伪造成功", settled === undefined, String(settled));

      manager.cancelWaiting();
      await pending;
      check("(e) 仍可由 cancelWaiting 收场", settled instanceof WaitCancelledError, String(settled));
    } finally {
      manager.cancelWaiting();
      manager.dispose();
      await url.close();
    }
  }
  // ---------- 15. 服务设置热更新：旧组连接保留、新组下次启动、idle 旁路、待生效 ----------
  {
    const oldGroup = "policy-hot-old";
    const newGroup = "policy-hot-new";
    const oldDir = supervisorDirectory(oldGroup);
    const newDir = supervisorDirectory(newGroup);
    const oldSocket = socketFor(oldGroup);
    const newSocket = socketFor(newGroup);
    const oldDaemon = await listenDaemon(oldSocket);
    const newDaemon = await listenDaemon(newSocket);
    const url = await listen();
    publishState(oldGroup, { baseUrl: url.baseUrl, token: "old-token", socket: oldSocket, startedAt: 100 });
    const launcher = {
      calls: 0,
      inputs: [] as Array<{ directory: string; command: string; idleSec: number }>,
      overrideAtLaunch: undefined as number | undefined,
      async launch(input: { directory: string; command: string; idleSec: number }) {
        launcher.calls++;
        launcher.inputs.push({ directory: input.directory, command: input.command, idleSec: input.idleSec });
        if (input.directory === newDir) {
          launcher.overrideAtLaunch = readIdleOverride(input.directory);
          publishState(newGroup, { baseUrl: url.baseUrl, token: "new-token", socket: newSocket, startedAt: 200 });
        }
        return { ok: true as const };
      },
    };
    const manager = new SupervisorManager({
      group: oldGroup, url: "http://127.0.0.1:9/old", command: "dsh web --old", idleSec: 20, autoConnect: false,
      launcher: launcher as never, supervisorCommandLines: async () => undefined, log: () => undefined,
    });
    managers.push(manager);
    try {
      const info = await manager.ensure({ target: "internal", start: false });
      await waitFor(() => oldDaemon.clients() === 1);
      check("前置：旧组内部连接已建立", info.token === "old-token" && manager.snapshot().connected, info.token ?? "（无）");
      manager.updateServiceSettings({
        command: "dsh web --new", url: "http://127.0.0.1:9/new", desktopExecutable: "/opt/new-desktop",
        internalCaFile: "/certs/internal-new.pem", externalCaFile: "/certs/external-new.pem",
        trustSystemCertificates: false, idleSec: 45, group: newGroup,
      });
      check(
        "配置 getter 立即反映新值且 serviceSettings 是只读快照",
        manager.externalUrl === "http://127.0.0.1:9/new" && manager.desktopConfigured &&
          manager.internalCaFile?.endsWith("internal-new.pem") === true && manager.externalCaFile?.endsWith("external-new.pem") === true &&
          manager.trustSystemCertificates === false && manager.serviceSettings.group === newGroup &&
          manager.serviceSettings.idleSec === 45 && manager.serviceSettings.command === "dsh web --new",
      );
      check(
        "热更新保留旧组活连接、状态与诊断目录",
        manager.snapshot().connected && manager.getStatus().state === "ready" && oldDaemon.clients() === 1 &&
          manager.getStatus().info?.token === "old-token" && manager.rendezvousDirectory === oldDir,
      );
      check("热更新不启动 / 不切换新组", launcher.calls === 0 && newDaemon.opened() === 0 && readState(newDir) === undefined);
      const pending = manager.pendingServiceSettings;
      check(
        "待生效项含本次修改的全部六项，不含热读的 idle 与 autoConnect",
        JSON.stringify([...pending].sort()) ===
          JSON.stringify([
            "command",
            "desktopExecutable",
            "externalCaFile",
            "internalCaFile",
            "trustSystemCertificates",
            "url",
          ]),
        JSON.stringify(pending),
      );
      check(
        "idle 旁路写入旧组且不破坏会合状态",
        readIdleOverride(oldDir) === 45 && readState(oldDir)?.token === "old-token",
        `${String(readIdleOverride(oldDir))} / ${readState(oldDir)?.token ?? "（无）"}`,
      );
      writeIdleOverride(oldDir, 5);
      check("旁路阈值收敛到合法范围且仍不改会合状态", readIdleOverride(oldDir) === 5 && readState(oldDir)?.token === "old-token");
      const restarted = manager.restart({ target: "internal" });
      await waitFor(() => oldDaemon.controls().includes("restart"));
      publishState(oldGroup, { baseUrl: url.baseUrl, token: "old-token-2", socket: oldSocket, startedAt: 101 });
      const restartInfo = await restarted;
      check(
        "重启仍只作用于旧组已持有的连接，不读 / 不碰新组",
        restartInfo.token === "old-token-2" && readState(newDir) === undefined && launcher.calls === 0 &&
          oldDaemon.controls().includes("restart") && manager.appliedServiceSettings?.group === oldGroup &&
          manager.pendingServiceSettings.includes("command") && manager.rendezvousDirectory === oldDir,
        `group=${String(manager.appliedServiceSettings?.group)} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
      );
      // 交还本窗口占用（不断言停止控制帧：那一条由其它组钉住，且与本次热更新无关）。
      await manager.stop({ release: true });
      check(
        "交还旧组连接后不再持有控制连接，待生效项不因断开清除",
        manager.snapshot().connected === false && launcher.calls === 0 && manager.pendingServiceSettings.length === 6,
      );
      // 新配置组目录里预置上一代残留的旧 idle 旁路：启动前必须被当前配置覆盖，不能盖过新初值。
      writeIdleOverride(newDir, 300);
      const next = await manager.ensure({ target: "internal", start: true });
      await waitFor(() => newDaemon.clients() === 1);
      check(
        "旧组交还后显式启动改用新配置组并只清除已实际采用的命令，其它目标配置仍待生效",
        next.token === "new-token" && next.ownership === "self" && launcher.calls === 1 && readState(newDir)?.token === "new-token" &&
          manager.rendezvousDirectory === newDir && manager.appliedServiceSettings?.group === newGroup &&
          JSON.stringify([...manager.pendingServiceSettings].sort()) ===
            JSON.stringify(["desktopExecutable", "externalCaFile", "internalCaFile", "trustSystemCertificates", "url"]) &&
          newDaemon.clients() === 1,
        `${next.token ?? "（无）"} / calls=${launcher.calls} / pending=${JSON.stringify(manager.pendingServiceSettings)}`,
      );
      const internalAdopted = manager.applyClientSecurity("internal", next.baseUrl ?? "", {
        internalCaFile: manager.internalCaFile,
        externalCaFile: manager.externalCaFile,
        trustSystemCertificates: manager.trustSystemCertificates,
      });
      check(
        "内部新组连接真正建立后只清除内部 CA 与系统信任，外部地址 / 外部 CA / 桌面可执行文件仍待生效",
        internalAdopted &&
          JSON.stringify([...manager.pendingServiceSettings].sort()) ===
            JSON.stringify(["desktopExecutable", "externalCaFile", "url"]),
        `adopted=${internalAdopted} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
      );
      const launched = launcher.inputs[0];
      check(
        "新组启动参数与新配置一致（目录/命令/阈值），且启动前旧 idle 文件已被当前阈值覆盖",
        launcher.inputs.length === 1 && launched?.directory === newDir && launched?.command === "dsh web --new" &&
          launched?.idleSec === 45 && launcher.overrideAtLaunch === 45 && readIdleOverride(newDir) === 45 &&
          readState(newDir)?.token === "new-token",
        JSON.stringify({ launched, overrideAtLaunch: launcher.overrideAtLaunch, now: readIdleOverride(newDir) }),
      );
    } finally {
      manager.dispose();
      await oldDaemon.close();
      await newDaemon.close();
      await url.close();
    }
  }

  // ---------- 15b. 热改命令后：连接中的旧组不被应用新命令；停止旧组后再显式启动才用新 command ----------
  {
    const oldGroup = "policy-hot-stop-old";
    const newGroup = "policy-hot-stop-new";
    const oldDir = supervisorDirectory(oldGroup);
    const newDir = supervisorDirectory(newGroup);
    const oldSocket = socketFor(oldGroup);
    const newSocket = socketFor(newGroup);
    const oldDaemon = await listenDaemon(oldSocket);
    const newDaemon = await listenDaemon(newSocket);
    const url = await listen();
    publishState(oldGroup, { baseUrl: url.baseUrl, token: "old-stop-token", socket: oldSocket, startedAt: 300 });
    const launches: Array<{ directory: string; command: string; idleSec: number }> = [];
    const launcher = {
      async launch(input: { directory: string; command: string; idleSec: number }) {
        launches.push({ directory: input.directory, command: input.command, idleSec: input.idleSec });
        if (input.directory === newDir) {
          publishState(newGroup, { baseUrl: url.baseUrl, token: "new-stop-token", socket: newSocket, startedAt: 301 });
        }
        return { ok: true as const };
      },
    };
    const manager = new SupervisorManager({
      group: oldGroup, url: "http://127.0.0.1:9/old", command: "dsh web --old", idleSec: 20, autoConnect: false,
      launcher: launcher as never, supervisorCommandLines: async () => undefined, log: () => undefined,
    });
    managers.push(manager);
    try {
      const info = await manager.ensure({ target: "internal", start: false });
      await waitFor(() => oldDaemon.clients() === 1);
      manager.updateServiceSettings({ ...manager.serviceSettings, command: "dsh web --new", group: newGroup, idleSec: 30 });
      const again = await manager.ensure({ target: "internal", start: false });
      check(
        "命令变更后显式连接内部仍停在旧组，不应用新命令也不另起新组",
        info.token === "old-stop-token" && again.token === "old-stop-token" && launches.length === 0 &&
          oldDaemon.clients() === 1 && newDaemon.opened() === 0 && readState(newDir) === undefined &&
          manager.pendingServiceSettings.includes("command") && manager.appliedServiceSettings?.group === oldGroup,
        `token=${String(again.token)} launches=${launches.length} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
      );
      const stopped = await manager.stop({ cancelWait: true, askSupervisor: true });
      await waitFor(() => oldDaemon.controls().includes("stop"));
      check(
        "停止请求仍发给旧组已持有的控制连接，不读 / 不碰新组",
        stopped && oldDaemon.controls().filter((action) => action === "stop").length === 1 &&
          manager.snapshot().connected === false && launches.length === 0 && newDaemon.opened() === 0 &&
          readState(newDir) === undefined,
      );
      const next = await manager.ensure({ target: "internal", start: true });
      await waitFor(() => newDaemon.clients() === 1);
      check(
        "停止旧组后显式启动按新 command 在新配置组启动，旧组不被假称应用新命令",
        next.token === "new-stop-token" && launches.length === 1 && launches[0]?.directory === newDir &&
          launches[0]?.command === "dsh web --new" && launches[0]?.idleSec === 30 &&
          readState(oldDir)?.token === "old-stop-token" && readState(newDir)?.token === "new-stop-token" &&
          manager.rendezvousDirectory === newDir && manager.pendingServiceSettings.length === 0,
        `${String(next.token)} launches=${JSON.stringify(launches)}`,
      );
    } finally {
      manager.dispose();
      await oldDaemon.close();
      await newDaemon.close();
      await url.close();
    }
  }

  // ---------- 15c. 被动断线 / 旧组退出后：唤醒记忆中的旧组不成立时按新配置组启动 ----------
  {
    const oldGroup = "policy-hot-gone-old";
    const newGroup = "policy-hot-gone-new";
    const oldDir = supervisorDirectory(oldGroup);
    const newDir = supervisorDirectory(newGroup);
    const oldSocket = socketFor(oldGroup);
    const newSocket = socketFor(newGroup);
    const oldDaemon = await listenDaemon(oldSocket);
    const newDaemon = await listenDaemon(newSocket);
    const url = await listen();
    publishState(oldGroup, { baseUrl: url.baseUrl, token: "gone-old-token", socket: oldSocket, startedAt: 400 });
    const launches: Array<{ directory: string; command: string; idleSec: number }> = [];
    const launcher = {
      async launch(input: { directory: string; command: string; idleSec: number }) {
        launches.push({ directory: input.directory, command: input.command, idleSec: input.idleSec });
        if (input.directory === newDir) {
          publishState(newGroup, { baseUrl: url.baseUrl, token: "gone-new-token", socket: newSocket, startedAt: 401 });
        }
        return { ok: true as const };
      },
    };
    const manager = new SupervisorManager({
      group: oldGroup, url: "http://127.0.0.1:9/old", command: "dsh web --old", idleSec: 20, autoConnect: false,
      launcher: launcher as never, supervisorCommandLines: async () => undefined, log: () => undefined,
    });
    managers.push(manager);
    try {
      await manager.ensure({ target: "internal", start: false });
      await waitFor(() => oldDaemon.clients() === 1);
      manager.updateServiceSettings({ ...manager.serviceSettings, command: "dsh web --new", group: newGroup });
      // 模拟旧组在未清理本窗口记忆的情况下退出：会合文件被守护进程收尾删除、连接被动断开，随后显式启动。
      rmSync(stateFileIn(oldDir), { force: true });
      oldDaemon.dropClients();
      await waitFor(() => manager.snapshot().connected === false);
      const next = await manager.ensure({ target: "internal", start: true });
      await waitFor(() => newDaemon.clients() === 1);
      check(
        "记忆中旧组已无会合状态：显式启动改在新配置组用新 command，不在旧目录启动",
        next.token === "gone-new-token" && launches.length === 1 && launches[0]?.directory === newDir &&
          launches[0]?.command === "dsh web --new" && readState(newDir)?.token === "gone-new-token" &&
          readState(oldDir) === undefined && manager.rendezvousDirectory === newDir,
        `${String(next.token)} launches=${JSON.stringify(launches)}`,
      );
    } finally {
      manager.dispose();
      await oldDaemon.close();
      await newDaemon.close();
      await url.close();
    }
  }

  // ---------- 16. 同址归属复核：缓存键、强制重探、迟到结果 ----------
  {
    const group = "policy-ownership-cache";
    const socket = socketFor(group);
    const daemon = await listenDaemon(socket);
    const url = await listen();
    const port = Number(new URL(url.baseUrl).port);
    const state = { baseUrl: url.baseUrl, socket, supervisorPid: process.ppid, serverPid: process.pid, startedAt: 5, token: "t" };
    const command = `node dist/supervisor.js --directory "${supervisorDirectory(group)}" --command-b64 ZHNo`;
    const listener = process.pid + 1;
    let identityQueries = 0;
    let listenQueries = 0;
    let gate: { entered: () => void; release: Promise<void> } | undefined;
    let rolling = 0;
    const manager = new SupervisorManager({
      group, url: url.baseUrl, command: "dsh web --port 0 --no-open", autoConnect: false,
      launcher: fakeLauncher().launcher,
      supervisorCommandLines: async (parents) => {
        identityQueries++;
        parents?.set(state.serverPid, state.supervisorPid);
        parents?.set(listener, state.serverPid);
        return new Map([[state.supervisorPid, command]]);
      },
      supervisorListenPorts: async (pids) => {
        listenQueries++;
        if (rolling > 0) {
          rolling += 1;
          publishState(group, { ...state, startedAt: 100 + rolling });
        }
        if (gate) {
          gate.entered();
          await gate.release;
        }
        return Array.isArray(pids) && pids.includes(listener)
          ? [{ address: "127.0.0.1", port }]
          : [{ address: "127.0.0.2", port }];
      },
      log: () => undefined,
    });
    managers.push(manager);
    try {
      publishState(group, state);
      const first = await manager.probeRunning({ checkExternal: true, ownership: "cached" });
      const identities = identityQueries;
      const listeners = listenQueries;
      const second = await manager.probeRunning({ checkExternal: true, ownership: "cached" });
      check(
        "cached 心跳命中归属与身份缓存，不重复查进程 / 监听表",
        first.externalIsInternal === true && second.externalIsInternal === true &&
          identityQueries === identities && listenQueries === listeners,
        `identity=${identityQueries}/${identities} listen=${listenQueries}/${listeners}`,
      );
      await manager.probeRunning({ checkExternal: true, ownership: "force" });
      check(
        "force 绕过归属缓存并刷新进程身份",
        listenQueries === listeners + 1 && identityQueries === identities + 1,
        `identity=${identityQueries} listen=${listenQueries}`,
      );
      publishState(group, { ...state, startedAt: 6 });
      const third = await manager.probeRunning({ checkExternal: true, ownership: "cached" });
      check(
        "世代变更使 cached 键失效并重算",
        third.externalIsInternal === true && third.generation === `${state.supervisorPid}@6` &&
          listenQueries === listeners + 2 && identityQueries === identities + 2,
        `identity=${identityQueries} listen=${listenQueries} generation=${String(third.generation)}`,
      );
      const beforeAddress = listenQueries;
      manager.updateServiceSettings({ ...manager.serviceSettings, url: `${url.baseUrl}/alt` });
      const fourth = await manager.probeRunning({ checkExternal: true, ownership: "cached" });
      check(
        "配置地址变化使 cached 失效并重算",
        fourth.externalIsInternal === true && listenQueries === beforeAddress + 1 && fourth.externalUrl === `${url.baseUrl}/alt`,
        `listen=${listenQueries}/${beforeAddress + 1} url=${String(fourth.externalUrl)}`,
      );
      const entered = deferred();
      const release = deferred();
      gate = { entered: () => entered.resolve(), release: release.promise };
      const late = manager.probeRunning({ checkExternal: true, ownership: "force" });
      await entered.promise;
      manager.updateServiceSettings({ ...manager.serviceSettings, url: `${url.baseUrl}/late` });
      gate = undefined;
      release.resolve();
      const lateResult = await late;
      check(
        "探测期间地址变化：不把旧键结论当现行结论，按新键重试返回",
        lateResult.externalUrl === `${url.baseUrl}/late` && lateResult.externalIsInternal === true &&
          lateResult.settingsVersion === (first.settingsVersion ?? 0) + 2,
        `url=${String(lateResult.externalUrl)} version=${String(lateResult.settingsVersion)} old=${String(first.settingsVersion)}`,
      );
      // 探测的异步查询期间会合换代：旧代结论不得作为新代的明确非托管结论返回；必须按新代重试。
      const genEntered = deferred();
      const genRelease = deferred();
      gate = { entered: () => genEntered.resolve(), release: genRelease.promise };
      // force 才会绕过刚建立的归属缓存、进入可暂停的监听查询。
      const staleProbe = manager.probeRunning({ checkExternal: true, ownership: "force" });
      await genEntered.promise;
      publishState(group, { ...state, startedAt: 7 });
      gate = undefined;
      genRelease.resolve();
      const refreshed = await staleProbe;
      check(
        "探测期间会合世代变化：旧结论作废并按新世代重试，不把旧结论算作新代明确非托管",
        refreshed.generation === `${state.supervisorPid}@7` && refreshed.externalIsInternal === true &&
          refreshed.supervisorAlive === true && refreshed.hasState === true,
        `generation=${String(refreshed.generation)} owned=${String(refreshed.externalIsInternal)}`,
      );
      // 连续三次重试期间世代仍不断变化：失败关闭（抛出），不返回"空/非内部"让上层误发外部凭据。
      rolling = 1;
      const queriesBeforeRolling = listenQueries;
      let rollingError: unknown;
      try {
        await manager.probeRunning({ checkExternal: true, ownership: "force" });
      } catch (error) {
        rollingError = error;
      } finally {
        rolling = 0;
      }
      check(
        "连续世代变化超出重试：probeRunning 失败关闭（抛出，由控制器捕获），不给出确定归属",
        rollingError instanceof Error && listenQueries >= queriesBeforeRolling + 3,
        `error=${rollingError instanceof Error ? rollingError.message : String(rollingError)} queries=${listenQueries - queriesBeforeRolling}`,
      );
    } finally {
      manager.dispose();
      await daemon.close();
      await url.close();
    }
  }
  // ---------- 15d. 待生效的激活基线、撤销、按目标采用与失败不误清 ----------
  {
    const baseline = {
      command: "dsh web --base",
      url: "http://127.0.0.1:9/base",
      desktopExecutable: join(TEST_ROOT, "desktop-base"),
      internalCaFile: "/certs/base-internal.pem",
      externalCaFile: "/certs/base-external.pem",
      trustSystemCertificates: true,
    };
    const manager = new SupervisorManager({
      ...baseline, group: "policy-pending-base", idleSec: 20, autoConnect: false,
      launcher: { async launch() { return { ok: false as const, reason: "boom" }; } } as never,
      supervisorCommandLines: async () => undefined, log: () => undefined,
    });
    managers.push(manager);
    check(
      "激活基线：刚构造时没有任何待生效项",
      manager.pendingServiceSettings.length === 0,
      JSON.stringify(manager.pendingServiceSettings),
    );
    manager.updateServiceSettings({
      ...manager.serviceSettings,
      command: "dsh web --next", group: "policy-pending-next",
      url: "http://127.0.0.1:9/next",
      desktopExecutable: join(TEST_ROOT, "desktop-next"),
      internalCaFile: "/certs/next-internal.pem",
      externalCaFile: "/certs/next-external.pem",
      trustSystemCertificates: false,
    });
    check(
      "未连接（激活期）修改六项全部置为待生效",
      JSON.stringify([...manager.pendingServiceSettings].sort()) ===
        JSON.stringify(["command", "desktopExecutable", "externalCaFile", "internalCaFile", "trustSystemCertificates", "url"]),
      JSON.stringify(manager.pendingServiceSettings),
    );
    manager.updateServiceSettings({ ...manager.serviceSettings, url: baseline.url });
    const afterUrl = [...manager.pendingServiceSettings].sort();
    manager.updateServiceSettings({ ...manager.serviceSettings, desktopExecutable: baseline.desktopExecutable });
    const afterDesktop = [...manager.pendingServiceSettings].sort();
    manager.updateServiceSettings({
      ...manager.serviceSettings,
      internalCaFile: baseline.internalCaFile,
      externalCaFile: baseline.externalCaFile,
      trustSystemCertificates: baseline.trustSystemCertificates,
    });
    const afterSecurity = [...manager.pendingServiceSettings].sort();
    manager.updateServiceSettings({
      ...manager.serviceSettings,
      command: baseline.command,
      group: "policy-pending-base",
    });
    const afterAll = [...manager.pendingServiceSettings].sort();
    check(
      "改回未使用前已采用的基线值会撤销对应待生效项，最终全部撤销",
      !afterUrl.includes("url") &&
        JSON.stringify(afterDesktop) === JSON.stringify(["command", "externalCaFile", "internalCaFile", "trustSystemCertificates"]) &&
        JSON.stringify(afterSecurity) === JSON.stringify(["command"]) &&
        afterAll.length === 0,
      JSON.stringify({ afterUrl, afterDesktop, afterSecurity, afterAll }),
    );
    manager.updateServiceSettings({
      ...manager.serviceSettings,
      command: "dsh web --next", group: "policy-pending-next",
      url: "http://127.0.0.1:9/next",
      desktopExecutable: join(TEST_ROOT, "desktop-next"),
      internalCaFile: "/certs/next-internal.pem",
      externalCaFile: "/certs/next-external.pem",
      trustSystemCertificates: false,
    });
    let failedStart: unknown;
    try {
      await manager.ensure({ target: "internal", start: true });
    } catch (error) {
      failedStart = error;
    }
    check(
      "新命令启动失败不清除命令的待生效标记",
      failedStart instanceof Error && manager.pendingServiceSettings.includes("command"),
      `failed=${failedStart instanceof Error ? failedStart.message : String(failedStart)} pending=${JSON.stringify(manager.pendingServiceSettings)}`,
    );
    manager.dispose();
  }

  // 外部目标：连接就绪不等于客户端已采用；真正接管后只清 url / 外部 CA / 系统信任，断开不恢复。
  {
    const url = await listen();
    const manager = new SupervisorManager({
      command: "", group: "policy-pending-external", url: "http://127.0.0.1:9/base",
      internalCaFile: "/certs/base-internal.pem", externalCaFile: "/certs/base-external.pem",
      trustSystemCertificates: true, autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      supervisorCommandLines: async () => undefined, log: () => undefined,
    });
    managers.push(manager);
    try {
      manager.updateServiceSettings({
        ...manager.serviceSettings,
        url: url.baseUrl,
        internalCaFile: "/certs/next-internal.pem",
        externalCaFile: "/certs/next-external.pem",
        trustSystemCertificates: false,
      });
      await manager.probeRunning({ ownership: "force" });
      check(
        "只读探测不清除待生效项",
        JSON.stringify([...manager.pendingServiceSettings].sort()) ===
          JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates", "url"]),
        JSON.stringify(manager.pendingServiceSettings),
      );
      const info = await manager.ensure({ target: "external", start: false });
      const beforeClient = [...manager.pendingServiceSettings].sort();
      const accepted = manager.applyClientSecurity("external", info.baseUrl ?? "", {
        internalCaFile: "/certs/next-internal.pem",
        externalCaFile: "/certs/next-external.pem",
        trustSystemCertificates: false,
      });
      const afterClient = [...manager.pendingServiceSettings].sort();
      await manager.stop({ release: true });
      const afterDisconnect = [...manager.pendingServiceSettings].sort();
      check(
        "外部目标就绪后仍等客户端真正接管才消项；只清 url / 外部 CA / 系统信任，断开不恢复待生效",
        JSON.stringify(beforeClient) === JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates", "url"]) &&
          accepted &&
          JSON.stringify(afterClient) === JSON.stringify(["internalCaFile"]) &&
          JSON.stringify(afterDisconnect) === JSON.stringify(["internalCaFile"]),
        `accepted=${String(accepted)} before=${JSON.stringify(beforeClient)} after=${JSON.stringify(afterClient)} disconnect=${JSON.stringify(afterDisconnect)}`,
      );
    } finally {
      manager.dispose();
      await url.close();
    }
  }

  // 桌面端：连接真正建立后只采纳可执行文件；桌面不采用 CA / 系统信任。
  {
    const manager = new SupervisorManager({
      command: "", group: "policy-pending-desktop", url: "",
      desktopExecutable: join(TEST_ROOT, "desktop-base"),
      internalCaFile: "/certs/base-internal.pem", externalCaFile: "/certs/base-external.pem",
      trustSystemCertificates: true, autoConnect: false, log: () => undefined,
      supervisorCommandLines: async () => undefined, desktop: desktopDeps(),
    });
    managers.push(manager);
    manager.updateServiceSettings({
      ...manager.serviceSettings,
      desktopExecutable: DESKTOP_EXE,
      internalCaFile: "/certs/next-internal.pem",
      externalCaFile: "/certs/next-external.pem",
      trustSystemCertificates: false,
    });
    await manager.probeDesktop(false);
    check(
      "桌面端只读发现不清除待生效项",
      JSON.stringify([...manager.pendingServiceSettings].sort()) ===
        JSON.stringify(["desktopExecutable", "externalCaFile", "internalCaFile", "trustSystemCertificates"]),
      JSON.stringify(manager.pendingServiceSettings),
    );
    const info = await manager.ensure({ target: "desktop", start: false });
    const beforeClient = [...manager.pendingServiceSettings].sort();
    const accepted = manager.applyClientSecurity("desktop", info.baseUrl ?? "", {
      internalCaFile: "/certs/next-internal.pem",
      externalCaFile: "/certs/next-external.pem",
      trustSystemCertificates: false,
    });
    const afterClient = [...manager.pendingServiceSettings].sort();
    check(
      "桌面端连接真正建立后只清除可执行文件，桌面不采用 CA 与系统信任",
      JSON.stringify(beforeClient) ===
          JSON.stringify(["desktopExecutable", "externalCaFile", "internalCaFile", "trustSystemCertificates"]) &&
        accepted &&
        JSON.stringify(afterClient) === JSON.stringify(["externalCaFile", "internalCaFile", "trustSystemCertificates"]),
      `accepted=${String(accepted)} before=${JSON.stringify(beforeClient)} after=${JSON.stringify(afterClient)}`,
    );
    manager.dispose();
  }
} finally {
  for (const manager of managers) manager.dispose();
  await background.close().catch(() => undefined);
  rmSync(TEST_ROOT, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n✗ supervisor 启动/重连决策：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ supervisor 启动/重连决策（许可 / 空命令即没有内部那一轴 / 复用与退场中不另起 / 令牌来自会合文件 / 只读探测 / 等待可中断且不把 stopping 当就绪 / 外部也等到底 / 换目标彻底断开 / 停止连接交还占用且心跳不接回 / 无活控制连接时停止与重启拒绝且不打断外部等待 / 停止入口收敛、并发只发一条控制帧且停止世代绑定实际发送对象）全通过",
  );
  assert.ok(true);
}
