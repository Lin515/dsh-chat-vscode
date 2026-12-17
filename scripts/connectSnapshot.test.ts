/**
 * 离线断言：`SupervisorManager.snapshot()` —— **一份只读快照**（2026-09-19 第二轮收敛）。
 *
 * 为什么要有它：管理器里"本窗口与这一套后台现在是什么关系"这件事此前散在七八个读法里
 * （`getStatus()` / `canStart()` / `peekState()` / `activeBaseUrl` / `sharedSummary()` /
 * `generation`，外加三个私有字段），控制器只能**自己镜像**一份（`target` / `connection` /
 * `internalRunning` / `autoReconnect` …）——两处状态必然各说各话。快照把这些**同源值**一次给全。
 *
 * 这一组钉下面几件事，都是"形状/一致性"层面的（真行为由 `supervisorPolicy.test.ts` 用
 * 真 socket 覆盖）：
 *
 * 1. **够用**：控制器要的字段都在（目标、状态、连接在不在、两道闸、许可、活连接数、会合状态），
 *    且每个字段**等于**它对应的老读法（不是第二份实现）；
 * 2. **只读**：全是普通值、没有方法，且 `status` / `status.info` 是拷贝——改快照改不坏管理器；
 * 3. **闸与在飞状态如实**：`release` 之后 `detachedByUser` 为真、`stopping` 在飞时为真。
 * 4. **控制连接变化通知**：`onDidChangeControlConnection` 在建立 / 丢失 / 释放 / 退出时通知
 *    （回调里读快照即可判断 `connected`）；迟到未挂回的异步连接不通知、不泄漏。
 *    同一组还核对替换 / 告别 / 停止各只通知一次、通知时状态顺序不变，旧连接迟到回调不误清
 *    新连接与世代。
 *
 * 运行：npm test（**新增文件必须登记到 esbuild.scripts.mjs 的 entries**，否则静默不跑）
 */
import assert from "node:assert";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "../src/dsh/supervisorWire";

// 必须排在最前面：把会合根目录指到本次断言专用的临时目录（模块求值期读一次）
const TEST_ROOT = mkdtempSync(join(tmpdir(), "dsh-chat-snapshot-"));
process.env.DSH_CHAT_SUPERVISOR_DIR = TEST_ROOT;
const { SupervisorManager, WaitCancelledError } = await import("../src/dsh/supervisorManager");
const { SupervisorConnection } = await import("../src/dsh/supervisorClient");
const { STATE_VERSION, socketPathIn, supervisorDirectory, writeState } = await import("../src/dsh/supervisorProtocol");
const { encodeMessage } = await import("../src/dsh/supervisorWire");

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** 起一个真的本地监听（"服务在不在"用事实判据），返回地址与收尾函数。 */
async function listen(): Promise<{ baseUrl: string; close: () => Promise<void> }> {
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
        (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        server.close(() => resolve());
        setTimeout(resolve, 1_000).unref?.();
      }),
  };
}

/** 起一个**真的守护进程 socket 服务端**（"手里还握着连接吗"只能这样测，见 supervisorPolicy）。 */
async function listenDaemon(path: string): Promise<{
  close: () => Promise<void>;
  clients: () => number;
  opened: () => number;
  /** 模拟守护进程侧断线：摧毁它这一端的所有客户端 socket。 */
  dropClients: () => void;
  send: (message: ServerMessage) => void;
}> {
  let live = 0;
  let opened = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    live += 1;
    opened += 1;
    sockets.add(socket);
    socket.on("data", () => undefined);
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
    dropClients: () => {
      for (const socket of sockets) socket.destroy();
    },
    send: (message) => {
      for (const socket of sockets) {
        if (!socket.destroyed && socket.writable) socket.write(encodeMessage(message));
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        setTimeout(resolve, 1_000).unref?.();
      }),
  };
}

const DEAD_SOCKET = process.platform === "win32" ? "\\\\.\\pipe\\dsh-chat-snapshot-none" : join(TEST_ROOT, "none.sock");

function publishState(
  group: string,
  options: { baseUrl?: string; token?: string; socket?: string } = {},
): void {
  const directory = supervisorDirectory(group);
  writeState(directory, {
    version: STATE_VERSION,
    // 守护进程"就在本进程里"：`isProcessAlive` 的真实事实判据
    supervisorPid: process.pid,
    startedAt: Date.now(),
    serverPid: 4242,
    baseUrl: options.baseUrl,
    token: options.token,
    command: "dsh web --port 0 --no-open",
    idleSec: 10,
    socket: options.socket ?? DEAD_SOCKET,
    starting: false,
  });
}

/** 等一个真实事件到达（连接建立/断开是异步的）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const background = await listen();
const daemons: Array<{ close: () => Promise<void> }> = [];
const managers: SupervisorManager[] = [];

/** 会合目录必须隔离：跑进用户真实目录是本仓库踩过的坑。 */
check(
  "会合目录在临时目录里（不碰用户的真实 ~/.dsh）",
  supervisorDirectory("snapshot-isolated").startsWith(TEST_ROOT) && statSync(TEST_ROOT).isDirectory(),
  supervisorDirectory("snapshot-isolated"),
);

try {
  // ---------- 1. 还没连过：快照仍是完整的一份（不许有"空"字段混淆"没有"与"不知道"） ----------
  {
    let launches = 0;
    const launcher = { async launch() { launches++; return { ok: true as const }; } };
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group: "snapshot-idle",
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: launcher as never,
      log: () => undefined,
    });
    managers.push(manager);
    const snap = manager.snapshot();
    check("还没定过目标时 target 是 undefined（不是编一个 internal 出来）", snap.target === undefined, String(snap.target));
    check("状态是 stopped（按钮态）", snap.status.state === "stopped", snap.status.state);
    check("没有握着任何连接", snap.connected === false);
    check("startAllowed = canStart()（autoConnect=false）", snap.startAllowed === false && snap.startAllowed === manager.canStart());
    check("两道闸初始都是 false", snap.stoppedByUser === false && snap.detachedByUser === false);
    check("没有在飞的停止请求", snap.stopping === false);
    check("会合状态为空（peekState）", snap.state === undefined && snap.state === manager.peekState());
    check("还没接过任何一套：remembered 为 false（本窗口什么都没记）", snap.remembered === false);
    check("没有生效地址、没配外部地址", snap.activeBaseUrl === undefined && snap.externalUrl === undefined);
    check("没连上时不报活连接数与归属", snap.hostCount === undefined && snap.ownership === undefined);
    check("窗口没走（disposed=false）", snap.disposed === false);
    check(
      "诊断要用的两个路径就在快照里（会合目录 / 日志）",
      snap.rendezvousDirectory === manager.rendezvousDirectory && snap.logPath === manager.logPath,
      `${snap.rendezvousDirectory} / ${snap.logPath}`,
    );
    check(
      "快照是普通值、没有方法（控制器只渲染它）",
      Object.values(snap).every((value) => typeof value !== "function"),
    );
    check(
      "status 与 getStatus() 逐键一致（不是第二份实现）",
      JSON.stringify(snap.status) === JSON.stringify(manager.getStatus()),
      JSON.stringify(snap.status),
    );
    manager.dispose();
  }

  // ---------- 2. 接上内部之后：每个字段都等于它对应的老读法 ----------
  {
    const group = "snapshot-internal";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    publishState(group, { baseUrl: background.baseUrl, token: "snap-token", socket });
    const daemon = await listenDaemon(socket);
    daemons.push(daemon);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    const info = await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);

    const snap = manager.snapshot();
    const shared = manager.sharedSummary();
    check("target = 这一轮的目标（internal）", snap.target === "internal", String(snap.target));
    check("status.state = ready", snap.status.state === "ready", snap.status.state);
    check("status.info.baseUrl = 会合文件里的地址", snap.status.info?.baseUrl === background.baseUrl, snap.status.info?.baseUrl ?? "（无）");
    check("activeBaseUrl = status.info.baseUrl（同一个值）", snap.activeBaseUrl === manager.activeBaseUrl && snap.activeBaseUrl === info.baseUrl);
    check("connected = 手里真的握着那条 socket（对面看到 1 条）", snap.connected === true && daemon.clients() === 1, `clients=${daemon.clients()}`);
    check("state = peekState()（本窗口正在用的那一套）", snap.state === manager.peekState(), String(snap.state?.baseUrl));
    check("remembered = 本窗口真的记着这一套（不是只从磁盘读出来的）", snap.remembered === true);
    check("generation = 那个 getter", snap.generation === manager.generation, String(snap.generation));
    check(
      "hostCount / ownership = sharedSummary()",
      snap.hostCount === shared?.hostCount && snap.ownership === shared?.ownership,
      `${snap.hostCount} / ${snap.ownership} vs ${shared?.hostCount} / ${shared?.ownership}`,
    );
    check("startAllowed = canStart()（autoConnect=false 时也如实为 false）", snap.startAllowed === manager.canStart());
    check("stoppedByUser / detachedByUser 如实为 false", !snap.stoppedByUser && !snap.detachedByUser);
    check(
      "快照里记着「是哪一套」：会合状态里有守护进程与 dsh 的 pid",
      typeof snap.state?.supervisorPid === "number" && typeof snap.state?.serverPid === "number",
      `supervisor=${snap.state?.supervisorPid} dsh=${snap.state?.serverPid}`,
    );

    // **只读**：改快照改不坏管理器（浅拷贝那两处）
    const before = manager.getStatus();
    const mutable = snap.status as unknown as { state: string; info?: { baseUrl: string } };
    mutable.state = "failed";
    if (mutable.info) mutable.info.baseUrl = "http://mutated.invalid";
    check(
      "改快照的 status / info 不影响管理器（浅拷贝）",
      manager.getStatus().state === before.state && manager.activeBaseUrl === background.baseUrl,
      `${manager.getStatus().state} / ${manager.activeBaseUrl ?? "（无）"}`,
    );

    // 闸与在飞状态：`release` 那一档置闸；`stopping` 在飞时为真、事后复位
    const stopInFlight = manager.stop({ askSupervisor: true });
    check("「请守护进程收场」在飞时快照的 stopping 为真", manager.snapshot().stopping === true);
    await stopInFlight;
    check("停止结束之后 stopping 复位", manager.snapshot().stopping === false);
    check(
      "stop({askSupervisor:true}) 同时置起 stoppedByUser（记下「后台是用户停的」）",
      manager.snapshot().stoppedByUser === true,
    );

    // 回到连接态，再走「停止连接」那一档（release）
    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    await manager.stop({ release: true });
    await waitFor(() => daemon.clients() === 0);
    const released = manager.snapshot();
    check(
      "release 之后：快照如实给出「闸已置位 + 没有连接 + 没有内部状态」",
      released.detachedByUser === true &&
        released.connected === false &&
        released.remembered === false &&
        released.state === undefined,
      `detached=${released.detachedByUser} connected=${released.connected} remembered=${released.remembered} state=${String(released.state)}`,
    );
    check("release 之后 stoppedByUser 保持 false（两道闸管的是两件事）", released.stoppedByUser === false);

    // 显式动作清掉闸（快照要立刻反映）
    await manager.ensure({ start: false, target: "internal" });
    await waitFor(() => daemon.clients() === 1);
    check("显式动作之后 detachedByUser 被清掉（心跳可以再接回）", manager.snapshot().detachedByUser === false);

    // 许可即时生效（配置监听那条路）
    manager.setAutoConnect(true);
    check("setAutoConnect(true) 之后 startAllowed 立刻为 true", manager.snapshot().startAllowed === true);

    manager.dispose();
    check("dispose 之后 disposed 为真（快照是最新的事实，不是缓存）", manager.snapshot().disposed === true);
    await daemon.close();
  }

  // ---------- 2b. onDidChangeControlConnection：建立 / 丢失 / 释放 / 退出都及时通知（不改 status 语义） ----------
  {
    const group = "snapshot-control-events";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    publishState(group, { baseUrl: background.baseUrl, token: "events-token", socket });
    const daemon = await listenDaemon(socket);
    daemons.push(daemon);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    /** 每次回调里读到的 `snapshot().connected`（监听者就是在回调里判断入口是否可用）。 */
    const events: boolean[] = [];
    const subscription = manager.onDidChangeControlConnection(() => {
      events.push(manager.snapshot().connected);
    });
    try {
      check("订阅控制连接变化不伪造连接、也不立即触发事件", events.length === 0 && manager.snapshot().connected === false);
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      check(
        "内部活控制连接建立时及时通知，回调里快照 connected 已为 true",
        events.length === 1 && events[0] === true,
        `events=[${events.join(",")}]`,
      );

      manager.releaseInternal();
      await waitFor(() => daemon.clients() === 0);
      check(
        "「停止连接」释放占用时通知，回调里 connected=false",
        events.length === 2 && events[1] === false,
        `events=[${events.join(",")}]`,
      );

      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      check(
        "释放后重新接上再次通知 true",
        events.length === 3 && events[2] === true,
        `events=[${events.join(",")}]`,
      );

      daemon.dropClients();
      await waitFor(() => manager.snapshot().connected === false && events.length >= 4);
      check(
        "守护进程侧断开（连接丢失）时通知，回调里 connected=false",
        events.length === 4 && events[3] === false,
        `events=[${events.join(",")}]`,
      );

      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      check(
        "断线后再接上再次通知 true",
        events.length === 5 && events[4] === true,
        `events=[${events.join(",")}]`,
      );

      manager.dispose();
      check(
        "dispose 关闭控制连接时通知 false（disposed 同时已为 true）",
        events.length === 6 && events[5] === false && manager.snapshot().disposed === true,
        `events=[${events.join(",")}] disposed=${manager.snapshot().disposed}`,
      );
      subscription.dispose();
      check("订阅 dispose 后可安全重复释放（幂等）", subscription.dispose() === undefined);
    } finally {
      subscription.dispose();
      manager.dispose();
      await daemon.close();
    }
  }

  // ---------- 2c. 迟到的异步 open：释放 / 退出后不得挂回、不得泄漏 socket、不得通知 ----------
  for (const action of ["release", "dispose"] as const) {
    const group = `snapshot-control-late-${action}`;
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    publishState(group, { baseUrl: background.baseUrl, token: "late-token", socket });
    const daemon = await listenDaemon(socket);
    daemons.push(daemon);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    const events: boolean[] = [];
    const subscription = manager.onDidChangeControlConnection(() => {
      events.push(manager.snapshot().connected);
    });

    // 把 open() 卡在"socket 已连上之前"：ensure 已发起连接，但异步结果还没返回。
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => { releaseOpen = resolve; });
    let openCalls = 0;
    const originalOpen = SupervisorConnection.prototype.open;
    SupervisorConnection.prototype.open = async function (this: SupervisorConnection): Promise<boolean> {
      openCalls += 1;
      await openGate;
      return originalOpen.call(this);
    };
    try {
      const pending = manager.ensure({ start: false, target: "internal" }).then(
        () => "resolved" as const,
        (error: unknown) => error,
      );
      await waitFor(() => openCalls === 1);
      check(
        `前置（${action}）：内部 ensure 已卡在异步 open 返回前`,
        openCalls === 1 && daemon.opened() === 0,
        `openCalls=${openCalls} opened=${daemon.opened()}`,
      );

      if (action === "release") await manager.stop({ release: true });
      else manager.dispose();
      releaseOpen();
      const outcome = await pending;
      await new Promise((resolve) => setTimeout(resolve, 300));
      check(
        `迟到的 open 在 ${action} 后以取消收场（没有发布 ready/建立占用）`,
        outcome instanceof WaitCancelledError,
        String(outcome),
      );
      check(
        `迟到的 open 在 ${action} 后连上即被关闭：未挂回管理器、未泄漏 socket`,
        daemon.opened() === 1 && daemon.clients() === 0 && manager.snapshot().connected === false,
        `opened=${daemon.opened()} clients=${daemon.clients()} connected=${manager.snapshot().connected}`,
      );
      check(
        `迟到的 open 在 ${action} 后不触发控制连接变化通知`,
        events.length === 0,
        `events=[${events.join(",")}]`,
      );
    } finally {
      releaseOpen();
      SupervisorConnection.prototype.open = originalOpen;
      subscription.dispose();
      manager.dispose();
      await daemon.close();
    }
  }

  // ---------- 2d. 按连接身份清理：替换 / 告别 / 停止 / 释放 / 退出各通知一次，旧回调不误清新连接 ----------
  {
    const group = "snapshot-control-identity";
    const directory = supervisorDirectory(group);
    const socket = socketPathIn(directory, group);
    publishState(group, { baseUrl: background.baseUrl, token: "identity-token", socket });
    const daemon = await listenDaemon(socket);
    daemons.push(daemon);
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    const events: Array<{ connected: boolean; state: string; cause?: string }> = [];
    const subscription = manager.onDidChangeControlConnection(() => {
      const status = manager.getStatus();
      events.push({ connected: manager.snapshot().connected, state: status.state, cause: status.cause });
    });
    type ConnectionInternals = {
      connection?: SupervisorConnection & {
        handlers: {
          onClosed: (reason: string) => void;
          onGoodbye: (reason: "stop" | "idle" | "replaced") => void;
        };
      };
      connectionGeneration?: string;
    };
    const internals = manager as unknown as ConnectionInternals;
    try {
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1);
      check(
        "前置：已建立第一条内部连接并只通知一次（建立通知先于发布 ready，保持原顺序）",
        events.length === 1 && events[0].connected === true && events[0].state === "starting",
        JSON.stringify(events),
      );
      const oldConnection = internals.connection;
      const oldGeneration = internals.connectionGeneration;
      assert.ok(oldConnection && oldGeneration, "前置需要一条活的受管连接");
      const oldHandlers = oldConnection.handlers;

      // 让旧对象仍在管理器手里但已不可用，再走 ensure 真实的"连接替换"分支。
      oldConnection.close();
      await waitFor(() => manager.snapshot().connected === false);
      check(
        "前置：旧连接已关闭但管理器仍持有旧对象，尚未通知",
        internals.connection === oldConnection && events.length === 1,
        `events=${events.length}`,
      );
      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1 && manager.snapshot().connected);
      const newConnection = internals.connection;
      check(
        "替换连接：旧连接卸下与建立新连接各通知一次，顺序为先 false 后 true",
        newConnection !== undefined &&
          newConnection !== oldConnection &&
          events.length === 3 &&
          events[1].connected === false &&
          events[2].connected === true,
        JSON.stringify(events),
      );
      check(
        "替换后新连接保留了同一世代",
        internals.connectionGeneration === oldGeneration,
        `${String(internals.connectionGeneration)} / ${oldGeneration}`,
      );

      // 旧连接的迟到回调即使仍被外部持有，也不能清掉已经换上的新连接或再发通知。
      oldHandlers.onClosed("旧连接迟到断开");
      oldHandlers.onGoodbye("stop");
      check(
        "旧连接迟到回调不误清新连接 / 世代 / 状态，也不重复通知",
        internals.connection === newConnection &&
          internals.connectionGeneration === oldGeneration &&
          manager.snapshot().connected === true &&
          manager.getStatus().state === "ready" &&
          events.length === 3,
        `connected=${manager.snapshot().connected} state=${manager.getStatus().state} events=${events.length}`,
      );

      daemon.send({ t: "goodbye", reason: "replaced" });
      await waitFor(() => !manager.snapshot().connected && manager.getStatus().state === "stopped");
      check(
        "告别：清掉连接与世代、状态先落 stopped/replaced，再只通知一次",
        internals.connection === undefined &&
          internals.connectionGeneration === undefined &&
          events.length === 4 &&
          events[3].connected === false &&
          events[3].state === "stopped" &&
          events[3].cause === "replaced",
        JSON.stringify(events),
      );

      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1 && manager.snapshot().connected);
      check(
        "告别后重新建立连接：只通知一次 true（建立通知先于发布 ready）",
        events.length === 5 &&
          events[4].connected === true &&
          events[4].state === "starting" &&
          manager.getStatus().state === "ready",
        JSON.stringify(events),
      );

      const stopSent = await manager.stop({ askSupervisor: true });
      await waitFor(() => daemon.clients() === 0);
      check(
        "停止：只通知一次 false，通知时状态已落 stopped/stop",
        stopSent === true &&
          manager.snapshot().connected === false &&
          events.length === 6 &&
          events[5].connected === false &&
          events[5].state === "stopped" &&
          events[5].cause === "stop",
        `sent=${stopSent} events=${JSON.stringify(events)}`,
      );

      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1 && manager.snapshot().connected);
      await manager.stop({ release: true });
      await waitFor(() => daemon.clients() === 0);
      check(
        "释放：只通知一次 false，通知时状态已落 stopped/gone",
        events.length === 8 &&
          events[7].connected === false &&
          events[7].state === "stopped" &&
          events[7].cause === "gone",
        JSON.stringify(events),
      );
      await manager.stop({ release: true });
      check("重复释放没有当前连接可清，不再通知", events.length === 8, `events=${events.length}`);

      await manager.ensure({ start: false, target: "internal" });
      await waitFor(() => daemon.clients() === 1 && manager.snapshot().connected);
      manager.dispose();
      manager.dispose();
      check(
        "退出：只关闭一次、只通知一次 false，之后 disposed 为真且无当前连接",
        events.length === 10 &&
          events[9].connected === false &&
          manager.snapshot().disposed === true &&
          internals.connection === undefined &&
          internals.connectionGeneration === undefined,
        `events=${JSON.stringify(events)} disposed=${manager.snapshot().disposed}`,
      );
    } finally {
      subscription.dispose();
      manager.dispose();
      await daemon.close();
    }
  }

  // ---------- 3. 外部目标：快照要能回答"我连的是哪一个" ----------
  {
    const group = "snapshot-external";
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group,
      url: `${background.baseUrl}/`,
      command: "dsh web --port 0 --no-open",
      autoConnect: true,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    const info = await manager.ensure({ start: false, target: "external" });
    const snap = manager.snapshot();
    check("外部目标：target = external", snap.target === "external", String(snap.target));
    check("外部地址去过尾斜杠（与 externalUrl 同一份值）", snap.externalUrl === manager.externalUrl && snap.externalUrl === background.baseUrl, snap.externalUrl ?? "（无）");
    check("外部目标下没有内部会合状态（peekState 为空）", snap.state === undefined && manager.peekState() === undefined);
    check("status.info.ownership = external（诊断据此说「不是本扩展拉起的」）", snap.status.info?.ownership === "external", String(snap.status.info?.ownership));
    check("activeBaseUrl = 外部地址", snap.activeBaseUrl === info.baseUrl, snap.activeBaseUrl ?? "（无）");
    manager.dispose();
  }
  // ---------- 3b. 外部地址误填启动链接：只剥 HTTP(S) 的用户信息 / query / hash ----------
  {
    const host = new URL(background.baseUrl).host;
    const raw = `http://user:pass@${host}/prefix/?token=secret-token#fragment`;
    const expected = `http://${host}/prefix`;
    const logs: string[] = [];
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group: "snapshot-external-sanitized",
      url: raw,
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: (line) => logs.push(line),
    });
    managers.push(manager);
    check("外部地址剥离用户信息 / query / hash，保留端口与路径前缀", manager.externalUrl === expected, manager.externalUrl ?? "（无）");
    const info = await manager.ensure({ start: false, target: "external" });
    const snap = manager.snapshot();
    check(
      "外部连接、快照与诊断地址都使用剥离后的地址，不把 URL 凭据当外部认证",
      info.baseUrl === expected &&
        snap.externalUrl === expected &&
        snap.activeBaseUrl === expected &&
        snap.status.info?.baseUrl === expected,
      `${info.baseUrl} / ${String(snap.externalUrl)} / ${String(snap.activeBaseUrl)}`,
    );
    check(
      "探测与日志不包含 token / query / 用户信息",
      logs.every((line) => !line.includes("secret-token") && !line.includes("user:pass") && !line.includes("token=") && !line.includes("#fragment")),
      logs.join(" | "),
    );
    manager.dispose();
  }
  // ---------- 4. 桌面端目标：内部那套的兜底清理不许作废桌面端的就绪信息 ----------
  //
  // 桌面端那一轴就绪之后，目标不是内部，于是**每 5 秒**的心跳都会走「收掉陈旧内部连接」
  // 那道兜底（`detachConnection`）。它只该作废内部那一份（`self` / `peer`）：`status.info`
  // 里也可能是外部或桌面端的地址，抹掉等于把另外两条轴的结论一起清掉——而界面那颗「打开」
  // 按钮的判据（`ChatController.desktopConnected`）读的正是 `status.info.ownership`。
  {
    const EXE = "C:\\Apps\\DSH Desktop\\dsh-desktop.exe";
    const manager = new SupervisorManager({
      supervisorCommandLines: async () => undefined,
      group: "snapshot-desktop",
      url: "",
      command: "dsh web --port 0 --no-open",
      autoConnect: false,
      desktopExecutable: EXE,
      // 桌面端的发现与鉴权全给假实现：这条断言不碰真实进程表 / 凭据 / HTTP
      desktop: {
        commandLines: async () =>
          new Map([[7, `"${EXE}" --expose-internals C:\\Apps\\DSH Desktop\\resources\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js`]]),
        listenPorts: async () => [{ address: "127.0.0.1", port: 5674 }],
        credentialText: () =>
          ["records:", "  client-connection/browser-session:", "    payload:", "      version: 1", `      secret: ${"s".repeat(43)}`, ""].join("\n"),
        confirmDsh: async () => ({ status: 401, body: "unauthorized" }),
        verifyCookie: async () => "ok" as const,
      },
      launcher: { async launch() { return { ok: true as const }; } } as never,
      log: () => undefined,
    });
    managers.push(manager);
    const info = await manager.ensure({ start: false, target: "desktop" });
    check(
      "桌面端目标：status.info.ownership = desktop（界面那颗按钮的判据）",
      manager.snapshot().status.info?.ownership === "desktop",
      String(manager.snapshot().status.info?.ownership),
    );

    // 心跳那一拍：目标不是内部 → 走「收掉陈旧内部连接」那道兜底
    await (manager as unknown as { heartbeatTick(): Promise<void> }).heartbeatTick();
    const snap = manager.snapshot();
    check(
      "兜底清理之后桌面端的就绪信息仍在（它就是界面那颗按钮的判据）",
      snap.status.state === "ready" && snap.status.info?.ownership === "desktop" && snap.activeBaseUrl === info.baseUrl,
      `${snap.status.state} / ${String(snap.status.info?.ownership)} / ${String(snap.activeBaseUrl)}`,
    );
    manager.dispose();
  }
} finally {
  for (const manager of managers) manager.dispose();
  for (const daemon of daemons) await daemon.close().catch(() => undefined);
  await background.close().catch(() => undefined);
  rmSync(TEST_ROOT, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n✗ 管理器只读快照（snapshot）：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ 管理器只读快照（snapshot：字段够控制器用、每个都等于老读法、只读不改坏管理器、闸与在飞状态如实）全通过",
  );
  assert.ok(true);
}
