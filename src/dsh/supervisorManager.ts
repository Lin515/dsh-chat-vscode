/**
 * 后台管理器：连接指定的粘性目标；选路由控制器负责。
 *
 * 不直接杀进程，restart / stop 只请求独立 supervisor 执行。
 * 外部目标不得保留内部 socket / 状态；停止连接须交还占用并挡心跳接回。
 * 「停止内部 DSH」与「重启内部 DSH」只使用本窗口已经握着的内部活控制连接；没有连接时
 * 如实拒绝，不临时接入、不切换目标、不打断外部等待。控制连接的建立 / 丢失 / 释放 /
 * 停止由 onDidChangeControlConnection 通知（status 的语义不变）。
 * autoConnect 只作 ensure() 省略 start 时的默认值；显式 internal/start:true 可启动，
 * 外部永不启动。心跳只接入已在跑的那一套，任何情况下都不自己拉起一套（自动连接只在
 * 扩展启动时做一次，见 ChatController.autoConnect）。
 * supervisor 活着时只接入，不重复 spawn；等就绪无总时限，用户可取消。
 *
 * **桌面端目标**（`TargetFacts.desktopAttachable` 那一支，见 docs/design-desktop.md）与
 * 内部、外部并列：它既没有 supervisor 可谈，也没有启动令牌可用——凭据是扩展用本机签名
 * 密钥现场签出的浏览器会话票（`desktopAttach.ts`），所以 ensure() 在那一支只做
 * "发现 + 签票 + 验票"（必要时先把桌面端拉起来并等它就绪）。桌面端的进程生死归它自己。
 *
 * stop(options?: { release?: boolean; cancelWait?: boolean; askSupervisor?: boolean }): Promise<boolean>
 * 不给 options 等同 cancelWait + askSupervisor；仅收连接须显式 stop({})。
 * snapshot() 是管理器只读出口，客户端轮次与异步两轴探测仍由控制器维护。
 * 完整规则见 docs/design-supervisor.md。
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { connect as connectTcp } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  IDLE_SEC_DEFAULT,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  type SupervisorState,
  clampIdleSec,
  generationOf,
  logFileIn,
  readState,
  supervisorDirectory,
  writeIdleOverride,
} from "./supervisorProtocol";
import {
  SupervisorConnection,
  ensureSupervisor,
  waitForReadyState,
  type SupervisorLauncher,
} from "./supervisorClient";
import { createDefaultSupervisorLauncher } from "./supervisorRunner";
import { StateLog } from "./stateLog";
import { isProcessAlive } from "./processRegistry";
import { fetchCommandLines, fetchListenPorts } from "./processTable";
import { listenerOf, matchesListenerAddress, type ListenRow } from "./listenerAddress";
import {
  DesktopCredentialError,
  DesktopStartCancelledError,
  DesktopStartError,
  attachDesktopHost,
  desktopLaunchEnv,
  productionDesktopDeps,
  startDesktopAndWait,
  waitForDesktopReady,
  type DesktopAttachResult,
  type DesktopDeps,
  type DesktopLaunch,
  type DesktopWaitOptions,
} from "./desktopAttach";
import { resolveDesktopExecutable } from "./desktopTarget";
import { caFileForTarget, type DshTarget } from "./connectTarget";
import { DshTransport } from "./transport";

/** 后台连接信息（沿用旧形状，controller 与界面不必跟着改）。 */
export interface ServerInfo {
  /** 形如 http://127.0.0.1:3080（不含尾部斜杠）。 */
  baseUrl: string;
  /** 用于换取签名 cookie 的启动令牌（外部服务器与桌面端都没有）。 */
  token?: string;
  /**
   * **桌面端目标专用**：本窗口自铸的浏览器会话票（`name=value`，可直接放进 `Cookie` 头）。
   *
   * 桌面端没有可用的启动令牌（它按进程生成、只经 IPC 交给 Electron 主进程），所以凭据是
   * 用本机签名密钥现场签出来的（见 `browserSession.ts`）。它按**凭据**对待：不进日志、
   * 不进界面、不进错误详情。
   */
  cookie?: string;
  /** 是否由本窗口拉起（保留字段，供诊断与文案判断）。 */
  owned: boolean;
  /**
   * 归属：`self` = 本窗口拉起的 supervisor 那套；`peer` = 别的窗口拉起的同一套；
   * `external` = 用户用 `dshChat.url` 指定的外部服务器；`desktop` = DSH 桌面端内置的那套服务。
   *
   * 注意：**它与"谁负责杀"已经无关**（现在是 supervisor 负责），只用于界面文案与诊断。
   */
  ownership: Ownership;
}

export type Ownership = "self" | "peer" | "external" | "desktop";
export type ServerState = "stopped" | "starting" | "ready" | "failed";

/**
 * 后台**现在到底在不在跑**（只读探测，绝不启动任何东西）。
 *
 * 单独一个类型是因为"要不要自动重连"完全由它决定（用户 2026-09-14 口径）：
 * 守护进程还在 → 自动接上并重试到成功；不在 → 界面给按钮（内部在不在的那一轴）。
 */
export interface RunningSnapshot {
  /** 会合目录里有会合文件（诊断用：没有 = 从没起过，或被 supervisor 收尾删掉了）。 */
  hasState: boolean;
  /** 守护进程进程还在。 */
  supervisorAlive: boolean;
  /** dsh 真的在监听会合文件里的地址。 */
  serverAlive: boolean;
  /** 守护进程正在拉起 dsh（还没就绪）。 */
  starting: boolean;
  /** 外部配置实际指向本组守护进程管理的监听者，不能再算独立的外部目标。 */
  externalIsInternal?: boolean;
  baseUrl?: string;
  supervisorPid?: number;
  serverPid?: number;
  /** 这份结论对应的内部世代（pid@startedAt）；没有会合状态时为空。 */
  generation?: string;
  /** 捕获这份结论时的外部配置地址；调用方据此丢弃地址已变的迟到结果。 */
  externalUrl?: string;
  /** 捕获这份结论时的服务设置版本；`updateServiceSettings` 实际变化时递增。 */
  settingsVersion?: number;
}

/**
 * 后台没有在跑，而本次调用**不允许**启动一套。
 *
 * 调用方据此把界面切到**按钮态**（按两轴探测结论给启动/连接按钮），而不是当成连接失败
 * （那是两件不同的事：失败要重试，没有可连的目标要用户点头）。
 */
export class ServerNotRunningError extends Error {
  constructor() {
    // 刻意**不带 `@`**：这条 message 只是给日志看的（界面按钮态的文案由控制器按
    // 内部/外部两轴的探测结论拼，见 `connectTarget`），带 `@` 会被 i18n 断言
    // 当成"宿主发射的标记"，而那已经不是界面文案了。
    super("server not running");
    this.name = "ServerNotRunningError";
  }
}

/**
 * 用户点了「停止连接」/「停止服务器」：**在途的等待立刻让位**。
 *
 * 这不是失败（对方没坏），也不是"后台没在跑"（对方可能正在起）：它是一条
 * **用户指令**的产物，所以调用方只把界面切回按钮态，
 * 不报错误详情、也不重试。
 */
export class WaitCancelledError extends Error {
  constructor() {
    super("wait cancelled by user");
    this.name = "WaitCancelledError";
  }
}

/** `ensure()` 的许可参数（见文件头「启动决策」）。省略 `start` 时取 `options.autoConnect`。 */
export interface EnsureOptions {
  /** true = 允许在后台不存在时拉起一套；false = 只接上已经在跑的。 */
  start?: boolean;
  /** 这一轮连哪个目标。省略时沿用上一次的目标（默认内部）。 */
  target?: DshTarget;
}

/**
 * `stopped` 是哪一档（见 `ServerStatus.cause`）。
 *
 * 只有 `stop` / `idle` 是守护进程**亲口告的别**：它把 dsh 一起带走了，这一套就此终结。
 * `replaced` 是它还在、只是顶掉了本窗口这条 socket；`gone` 是一般失联（会合状态此刻读不到、
 * socket 断了、或换目标时主动断开）——后台完全可能马上就回来。
 *
 * 控制器据此决定"收掉连接回按钮态"还是"按原目标接着接"，**不看一次探测结论**：
 * 退场途中探测仍可能读到将消失的会合状态（见 `docs/design-supervisor.md`「自动连接只做一次」）。
 */
export type SupervisorStopCause = "stop" | "idle" | "replaced" | "gone";

export interface ServerStatus {
  state: ServerState;
  info?: ServerInfo;
  detail?: string;
  /** 仅 `state: "stopped"` 时有意义（见 `SupervisorStopCause`）。 */
  cause?: SupervisorStopCause;
}

/**
 * `stop()` 的三个选项——**收敛后的唯一停止入口**（见文件头「停止入口收敛」）。
 *
 * 三个 flag 默认都是 `false`，并且**可以叠加**（`stop({ release: true, askSupervisor: true })`
 * = 先交还占用，再请守护进程连 dsh 一起收场）。
 */
export interface StopOptions {
  /** 交还本窗口的占用（「停止连接」那一档）：置 `detachedByUser` 闸，然后收掉连接。 */
  release?: boolean;
  /**
   * 中止**所有**在途等待（「别等了」那一档）。
   *
   * **单独给出时它不收连接**：那一档就是旧 `cancelWaiting()` 的全部语义，而它的调用点
   * （控制器 `prepareRound`：换目标 / 重连共享后台）必须留着那条 socket——收掉就等于把占用
   * 交还，而那一轮马上要重新接上**同一个**后台（`launched` 会从 self 掉成 peer，诊断里那句
   * "是不是本窗口拉起的"随之说谎）。
   */
  cancelWait?: boolean;
  /**
   * 请守护进程连 dsh 一起收场并退出（「停止内部 DSH」那一档）。
   *
   * 它**天然要求** `cancelWait` 与"收掉本窗口连接"：请求都发出去了，再等一个不会来的就绪
   * 没有意义；而那条连接留着就等于"我在用"（守护进程据此不肯退场）。只允许走本窗口
   * **已有的内部活控制连接**：没有活连接时拒绝（返回 false），绝不临时接入、不置停止记账、
   * 不取消其他等待，也不碰当前目标或外部连接。
   */
  askSupervisor?: boolean;
}

/**
 * **本窗口与「这一套后台」现在是什么关系**的只读快照（`snapshot()`）。
 *
 * 全是普通值、没有方法：调用方（控制器）只渲染它，不必再去镜像 `status` / `target` /
 * 两道闸这些字段——镜像的代价是两处状态各说各话（2026-09-19 的第二轮收敛）。
 *
 * 每个字段都是**已有读法的同一份值**，不是第二份实现：见各自的注释与 `snapshot()` 的实现。
 * `status` 与 `status.info` 是**浅拷贝**：拿到快照的人改它不会改坏管理器手里的那一份。
 */
export interface ConnectSnapshot {
  /** 粘性目标；`undefined` = 还没定过（`autoConnect` 关掉且用户还没点过按钮）。= 旧 `target` 字段。 */
  target?: DshTarget;
  /** 后台状态（沿用现有 `ServerStatus` 形状）= `getStatus()`。 */
  status: ServerStatus;
  /** 本窗口**手里握着**与守护进程的长连接吗。= `connection?.connected === true`。 */
  connected: boolean;
  /** 本窗口此刻允不允许**自动**拉起一套。= `canStart()`（`dshChat.autoConnect`）。 */
  startAllowed: boolean;
  /** 「停止内部 DSH」的记账：后台是用户停的（现在只进日志与快照，不再是自动路径的闸）。 */
  stoppedByUser: boolean;
  /** 「停止连接」那道闸：**不再占用**内部后台，心跳不许自动接回（= 旧 `detachedByUser`）。 */
  detachedByUser: boolean;
  /** 一次「请守护进程收场」正在飞（连点已被合并）。 */
  stopping: boolean;
  /**
   * **本窗口自己记着这一套吗**（内存里的 `state` 非空）。
   *
   * 它与 `state` 是两件事，必须分开给：`state` 用的是 `peekState()` 的口径，**含磁盘回退**
   * ——"我交还了占用"不等于"磁盘上没有这一套"（别的窗口还在用、或它刚被交还、还在空闲窗口里
   * 活着，会合文件都还在）。`state` 有值而它是 `false`，就是"磁盘上还有一套后台，但本窗口
   * 已经不记它了"（刚 `stop({})` / `stop({release:true})` 之后的常态）。
   */
  remembered: boolean;
  /** 本窗口正在用的那一套的会合状态。= `peekState()`（目标是外部、或已交还占用时为空）。 */
  state?: SupervisorState;
  /** 当前生效的地址。= `activeBaseUrl`（也就是 `status.info?.baseUrl`）。 */
  activeBaseUrl?: string;
  /** 用户配置的外部地址。= `externalUrl`。 */
  externalUrl?: string;
  /** 这一套上还有几个窗口在用（守护进程报的活连接数）。= `sharedSummary()?.hostCount`。 */
  hostCount?: number;
  /** 本窗口与这一套的关系（self / peer / external）。= `sharedSummary()?.ownership`。 */
  ownership?: Ownership;
  /** 这一套的世代（pid@启动时刻）。= `generation`。 */
  generation?: string;
  /** 本窗口要走了（心跳已停）。= 旧 `disposed` 字段。 */
  disposed: boolean;
  /** 会合目录（诊断展示用）。 */
  rendezvousDirectory: string;
  /** 与本窗口共用的 supervisor 日志（诊断展示用）。 */
  logPath: string;
  /** 当前配置的只读快照（不是连接实际使用的值）。 */
  serviceSettings: ServiceSettings;
  /** 当前已就绪 / 已连接目标建立时的实际配置；没有时为空。 */
  appliedSettings?: AppliedServiceSettings;
  /** 相对当前配置尚未被当前连接采用的设置项（idle/autoConnect 不在其中）。 */
  pendingSettings: PendingServiceSetting[];
}

export interface ManagerOptions {
  /** 用户配置的外部地址（`dshChat.url`）；非空即外部模式。 */
  url: string;
  /**
   * 内部目标额外信任的 CA 证书文件（`dshChat.internalCaFile`）。
   *
   * 只用于内部目标（含 peer 接入同一套后台）的 HTTPS / WSS 校验；空白 = 不追加目标专用 CA。
   * 它不参与分组（分组只按内部启动命令辨认后台，证书路径不是后台身份）。
   */
  internalCaFile?: string;
  /** 外部目标额外信任的 CA 证书文件（`dshChat.externalCaFile`）；空白 = 不追加目标专用 CA。 */
  externalCaFile?: string;
  /**
   * 校验 HTTPS / WSS 服务器证书时是否同时信任扩展宿主的系统证书库
   * （`dshChat.trustSystemCertificates`，默认 true）。
   */
  trustSystemCertificates?: boolean;
  /** 启动命令（`dshChat.command`，原样执行、不追加参数）。 */
  command: string;
  /**
   * DSH 桌面端的可执行文件（`dshChat.desktopExecutable`）。**空白 = 整条桌面端支路关闭**。
   *
   * 两个用途：**收窄认人**（只认从这条路径启动的进程，避免误认同一台机器上的另一份安装）
   * 与**启动**（用户点「启动 DSH 桌面端」时拉起它）。见 `docs/design-desktop.md`。
   */
  desktopExecutable?: string;
  /**
   * 桌面端发现与接入的 seam（离线测试注入假实现）。
   *
   * 省缺项由 `productionDesktopDeps` 补：进程表 / 端口查询、读凭据文件、两次 HTTP 探测。
   */
  desktop?: Partial<DesktopDeps>;
  /** 空闲阈值（秒）：写进会合文件，supervisor 热读。 */
  idleSec?: number;
  /**
   * `dshChat.autoConnect`：**自动**路径是否允许"后台不存在时自己拉起一套"（默认 true）。
   *
   * 只作 `ensure()` 省略 `start` 时的默认值。自动连接本身**只在扩展启动时做一次**
   * （见 `ChatController.autoConnect`）：心跳不会因为它是 true 就去拉一套，关掉它也不会
   * 收回已经建好的连接。用户显式动作走 `ensure({ start: true })`，一律覆盖它。
   */
  autoConnect?: boolean;
  workspace?: string;
  /** 配置分组（由有效配置算出的指纹）。**省缺时按命令算**（与扩展的 `leaseGroupKey` 同构）。 */
  group?: string;
  /** 拉起 supervisor 的真实实现。省缺时自动找 `dist/supervisor.js`（探针走这条）。 */
  launcher?: SupervisorLauncher;
  /** supervisor 身份查询；拿不到命令行时保守复用，不因查询失败或管道瞬断另起后台。 */
  supervisorCommandLines?: typeof fetchCommandLines;
  /** 只在外部地址与本组公告重合时核实监听归属。 */
  supervisorListenPorts?: typeof fetchListenPorts;
  /** 扩展安装目录（给启动器找脚本用）。 */
  extensionPath?: string;
  /** VS Code 的 `vscode.env.appRoot`（扩展宿主里传；探针不传）。 */
  appRoot?: string;
  log: (line: string) => void;
}

/**
 * 连接配置的一份完整快照（`updateServiceSettings` 的入参与 `serviceSettings` 的读法）。
 *
 * 这些都是"下一次使用"的配置：更新它们不会切断旧连接、不会触发连接或进程操作。
 * `idleSec` 例外，它是对运行中 supervisor 的期望阈值（旁路文件热读）。
 */
export interface ServiceSettings {
  /** 内部启动命令（原样执行）；留空 = 整条内部轴关闭。 */
  command: string;
  /** 外部地址（`dshChat.url`）；留空 = 外部轴关闭。 */
  url: string;
  /** 桌面端可执行文件；留空 = 桌面端轴关闭。 */
  desktopExecutable: string;
  /** 内部目标额外 CA 文件。 */
  internalCaFile: string;
  /** 外部目标额外 CA 文件。 */
  externalCaFile: string;
  /** HTTPS/WSS 是否并入系统证书库。 */
  trustSystemCertificates: boolean;
  /** 空闲阈值（秒）；热更新送达运行中 supervisor，下次启动也用它。 */
  idleSec: number;
  /** 内部后台分组键（由 host 按有效配置算出的 leaseGroupKey）。 */
  group: string;
}

/** 建立连接或对原端点探活时采用的 TLS 参数。 */
export interface ClientSecuritySettings {
  internalCaFile?: string;
  externalCaFile?: string;
  trustSystemCertificates: boolean;
}

/** 当前已就绪 / 已连接的那一条连接的配置快照（待生效提示另用 `adopted` 基线）。 */
export interface AppliedServiceSettings extends ClientSecuritySettings {
  target: "internal" | "external" | "desktop";
  baseUrl?: string;
  /** 内部目标实际使用的分组（配置改 command 后仍是旧组，直到下次启动）。 */
  group?: string;
  /** 桌面端实际使用的可执行文件。 */
  executable?: string;
}

/** 已改动但尚未被对应目标实际采用的配置项（idleSec 热读、autoConnect 即时，不在此列）。 */
export type PendingServiceSetting =
  | "command"
  | "url"
  | "desktopExecutable"
  | "internalCaFile"
  | "externalCaFile"
  | "trustSystemCertificates";

/** `probeRunning()` 的参数（旧的布尔参数仍兼容）。 */
export interface ProbeRunningOptions {
  /** 是否核实外部地址与本组内部监听者重合（默认 true）。 */
  checkExternal?: boolean;
  /** 同址归属结论的读取口径：默认 `force`（每次重算）；`cached` 供正常心跳使用。 */
  ownership?: "cached" | "force";
}

/**
 * 分组指纹：由**有效配置**算出来（与 `extension.ts` 的 `leaseGroupKey` 同构）。
 *
 * 2026-09-18 起**只按 `command`**：`url` 是外部地址，不再参与内部后台的身份。
 * 若还把 url 算进去，配了 url 的窗口会去另一个会合目录找内部后台 → 判成"内部不存在"
 * → 自己再起一套（同一台机器上就有了两个内部 dsh）；用户改一次 url 也会与既有后台失联。
 *
 * 单独放这里是为了让探针也能用同一套算法——它们只给命令而不给分组，
 * 而"分组算错"的后果是两个窗口互相看不见对方的后台（各起一个）。
 */
export function groupForConfig(command: string): string {
  return createHash("sha256").update(`internal:${command}`).digest("hex").slice(0, 12);
}

/** 构造时的初始配置（保留旧的 ManagerOptions 形状，字段缺失取安全默认值）。 */
function initialServiceSettings(options: ManagerOptions): ServiceSettings {
  const command = typeof options.command === "string" ? options.command : "";
  return {
    command,
    url: typeof options.url === "string" ? options.url : "",
    desktopExecutable: typeof options.desktopExecutable === "string" ? options.desktopExecutable : "",
    internalCaFile: typeof options.internalCaFile === "string" ? options.internalCaFile : "",
    externalCaFile: typeof options.externalCaFile === "string" ? options.externalCaFile : "",
    trustSystemCertificates: options.trustSystemCertificates ?? true,
    idleSec: clampIdleSec(options.idleSec ?? IDLE_SEC_DEFAULT),
    group: typeof options.group === "string" && options.group ? options.group : groupForConfig(command),
  };
}

/** 逐字段校验外部传入的设置（缺失或类型不符的字段沿用当前值，不抛异常）。 */
function nextServiceSettings(input: ServiceSettings, previous: ServiceSettings): ServiceSettings {
  const text = (value: unknown, fallback: string): string => (typeof value === "string" ? value : fallback);
  const command = text(input?.command, previous.command);
  const group = typeof input?.group === "string" && input.group.length > 0 ? input.group : previous.group;
  return {
    command,
    url: text(input?.url, previous.url),
    desktopExecutable: text(input?.desktopExecutable, previous.desktopExecutable),
    internalCaFile: text(input?.internalCaFile, previous.internalCaFile),
    externalCaFile: text(input?.externalCaFile, previous.externalCaFile),
    trustSystemCertificates:
      typeof input?.trustSystemCertificates === "boolean"
        ? input.trustSystemCertificates
        : previous.trustSystemCertificates,
    idleSec: input?.idleSec === undefined ? previous.idleSec : clampIdleSec(input.idleSec),
    group,
  };
}

function sameServiceSettings(a: ServiceSettings, b: ServiceSettings): boolean {
  return (
    a.command === b.command &&
    a.url === b.url &&
    a.desktopExecutable === b.desktopExecutable &&
    a.internalCaFile === b.internalCaFile &&
    a.externalCaFile === b.externalCaFile &&
    a.trustSystemCertificates === b.trustSystemCertificates &&
    clampIdleSec(a.idleSec) === clampIdleSec(b.idleSec) &&
    a.group === b.group
  );
}

/** 外部地址的规范形式：http(s) 去掉 userinfo / query / hash，其余只去尾斜杠。 */
export function normalizeExternalUrl(value: string): string | undefined {
  const url = value.trim();
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      return parsed.href.replace(/\/+$/u, "");
    }
  } catch {
    // 非 URL 文本：保持旧口径，由探测决定它是不是可用地址。
  }
  return url.replace(/\/+$/u, "");
}

/** 各项最近一次实际采用的值；未使用过的项以激活时的配置为准。 */
interface AdoptedServiceSettings extends ClientSecuritySettings {
  group: string;
  url?: string;
  desktopExecutable?: string;
}

/** 同一份会合状态（世代与影响归属/端点的字段都没变）。 */
function sameRendezvousState(a: SupervisorState, b: SupervisorState): boolean {
  return (
    generationOf(a) === generationOf(b) &&
    a.baseUrl === b.baseUrl &&
    a.serverPid === b.serverPid &&
    a.supervisorPid === b.supervisorPid &&
    a.startedAt === b.startedAt &&
    a.socket === b.socket &&
    a.token === b.token &&
    a.starting === b.starting &&
    a.stopping === b.stopping
  );
}

/** 身份不明时仍避免重复启动，但只有确认本组身份后才可用进程树认领端口。 */
interface SupervisorIdentity {
  alive: boolean;
  parents?: ReadonlyMap<number, number>;
}

export class SupervisorManager {
  private status: ServerStatus = { state: "stopped" };
  private readonly listeners = new Set<(status: ServerStatus) => void>();
  /** 控制连接（本窗口与 supervisor 的活 socket）建立 / 丢失 / 释放 / 停止时通知。 */
  private readonly controlConnectionListeners = new Set<() => void>();
  private connection: SupervisorConnection | undefined;
  /**
   * 每次主动收掉控制连接、退出或发起新一轮连接时递增。
   *
   * 异步 `open()` 返回时只有轮次未变且仍未取消才能挂回管理器；迟到连接必须自行关闭，
   * 不能覆盖已建立的连接、泄漏 socket，也不能发出连接变化通知。
   */
  private connectionEpoch = 0;
  private heartbeatHook: (() => void) | undefined;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private ensurePromise: Promise<ServerInfo> | undefined;
  /**
   * 在飞的「请守护进程收场」（`stop({ askSupervisor: true })`）：**连点合并**。
   *
   * 没有它就会重复发控制帧，而且第二次调用还会**改错回执**：第一条 `stop` 已经把连接关了、
   * 守护进程也收到了，第二条在下一轮再调用时已经看不到活连接（按新纪律直接拒绝），而同一轮
   * 连点应复用同一个结论。有它在，在途期间的调用直接复用同一个 promise，不会对一次**成功**
   * 的停止给出相反的回执。
   */
  private stopPromise: Promise<boolean> | undefined;
  /**
   * 在途的"等就绪/等新地址"（`beginWait` 登记、`endWait` 注销）。
   *
   * 等待**没有时长上限**，能结束它的只有两件事：真的就绪，或用户按钮
   * （「停止连接」/「停止服务器」→ `cancelWaiting`）。少了中断这一半，
   * "无上限"就会退化成"点了停止还在等"。
   *
   * 用**集合**而不是单个控制器：同时可能有两轮在等（`ensure()` 那一轮 +
   * 「重启服务器」等新地址那一轮），而**后开的绝不能把先开的顶掉**——
   * 顶掉过一次（顶掉的写法见 git 历史）：重启那一轮被心跳发起的 ensure 中止，
   * 于是"重启完成"的收尾与提示全被跳过。用户叫停时两轮一起中断才是对的。
   */
  private readonly waits = new Set<AbortController>();
  /** 内部启动轮次仍登记在 waits 中；交还占用或切换目标时只取消这一轮，不误伤外部等待。 */
  private internalWait: AbortController | undefined;
  /**
   * 本轮 `bringUp` 有没有拿到"可以拉起一套"的许可（见文件头的启动决策）。
   *
   * 它是**本轮**的暂态而不是配置快照：并发调用会合并到同一次 `bringUp`，
   * 许可按最宽的那个算（用户点「启动内部 DSH」时，正好在跑的心跳自检不该把它降级掉）。
   */
  private startAllowed = false;
  private disposed = false;
  /**
   * 用户按过「停止服务器」：记下"后台是用户主动停的"，直到 `bringUp` 清掉它。
   *
   * 自动连接只做一次（见 `ChatController.autoConnect`）之后，它**不再是任何自动路径的闸**：
   * 心跳根本不拉后台，谁都没得拦。留它是给界面与诊断读的（快照字段、日志里那一句
   * 「用户已停止服务器」），并继续由 `stop()` / `bringUp` 记账。
   *
   * 与 `disposed` 分开：`disposed` 是"本窗口退出了"（心跳也停），这个是"后台是用户
   * 主动停的"——心跳要继续跑，别的窗口把后台重新起起来时这边要能自动接上。
   */
  private stoppedByUser = false;
  /**
   * 用户要求停止的那一代（`generationOf`：pid@启动时刻）。
   *
   * 同一代**不再**由心跳自动接回：停止请求可能丢、可能正在杀 dsh，这时接回去只会让守护
   * 进程继续保持 `clients.size > 0`，空闲退场永远等不到。换了一代（别的窗口重新拉起）才
   * 允许接上——那正是 `stoppedByUser` 想保留的"别的窗口起来时自动接上"。
   *
   * `bringUp`（用户显式动作）清掉它；`stop()` 每次按当时的会合状态重新记。
   */
  private stoppedGeneration: string | undefined;
  /**
   * 用户点了「停止连接」：本窗口**主动放弃**内部后台的使用权，心跳**不许**再把它接回来
   * （2026-09-19 用户口径：不连就不占用）。
   *
   * 与 `stoppedByUser` 刻意分开，两者管的是不同的动作：
   * - `stoppedByUser`（「停止内部 DSH」）记的是"后台是用户停的"（现在只进日志与快照，
   *   见它的注释），而别的窗口把后台重新起起来时本窗口仍要自动接上——那正是心跳存在的用途；
   * - 这个不许的是"**接入**已经在跑的那一套"：用户明确说了不连，就不能过 5 秒又被接回去
   *   （`heartbeatTick` 的接入分支排在它后面，只靠 `stoppedByUser` 挡不住）。
   *
   * 任何显式动作（发消息 / 三个连接按钮 / 重启 / 激活期选路）都经 `bringUp` 清掉它。
   */
  private detachedByUser = false;
  private state: SupervisorState | undefined;
  /**
   * **当前这条活连接自己接入的那一代**（`generationOf`：pid@启动时刻）。
   *
   * 与 `this.state` 分开是刻意的：`this.state` 会被就绪轮询的 `onTick`（读磁盘）或
   * 状态推送改写，而 `this.connection` 仍指向当初接入的那一条 socket。用户停止时必须
   * 把 `stoppedGeneration` 记成**实际发送对象**的那一代，不能拿被磁盘覆写过的缓存记账
   * ——否则会误挡真正的新一代，或漏挡请求实际发给的旧一代。
   *
   * 只在连接建立/状态推送时更新，连接收掉时清空。
   */
  private connectionGeneration: string | undefined;
  /** 仅缓存一代、最多 5 秒；合并并发查询，避免就绪轮询每 300ms 起一次 PowerShell。 */
  private supervisorIdentity:
    | { generation: string; directory: string; until: number; result: Promise<SupervisorIdentity> }
    | undefined;
  /**
   * 当前这一轮要连的目标（**粘性**，见文件头）。
   *
   * 本文件不做选路：`ensure({ target })` 把它记下来，供心跳（"要不要重连内部"）
   * 与 `restart()`（只对内部有意义）判断。`"external"` 时本文件完全不碰 supervisor，
   * **`undefined`（还没定过）同样不碰**——`autoConnect` 关掉且用户还没点过按钮时就是这一档。
   */
  private target: DshTarget | undefined;
  private launched = false;
  /** supervisor 报的**活连接数**（它才是"还有几个人在用"的唯一裁决者）。 */
  private clientCount = 1;
  private readonly hostId = `win-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  /** 最新配置（updateServiceSettings 整体替换；旧连接按 active/connection 目录继续服务）。 */
  private settings: ServiceSettings;
  /** 设置实际变化的版本号，用于让探测期间的迟到结果作废。 */
  private settingsVersion = 0;
  private autoConnectValue: boolean;
  /** 本窗口正在使用 / 记得的内部后台所在目录与分组；配置改 group 后仍指向旧后台。 */
  private activeDirectory: string | undefined;
  private activeGroup: string | undefined;
  /** 当前活控制连接所属目录与分组（随连接清理）。 */
  private connectionDirectory: string | undefined;
  private connectionGroup: string | undefined;
  /** 当前已就绪 / 已连接目标的配置快照（不是待生效提示的基准；基线见 `adopted`）。 */
  private applied: AppliedServiceSettings | undefined;
  /**
   * 待生效提示的独立基准：各项配置最近一次真正被对应目标采用的值。
   *
   * 激活期以当前配置为初始基线；不随断开、切换目标或重启旧组清除，只有对应目标实际
   * 采用（新组启动或接入、连接真正建立并接管客户端）时才按当时快照更新。
   */
  private readonly adopted: AdoptedServiceSettings;
  /** 同址归属复核的短期缓存（正常心跳使用；显式动作 force 绕过）。 */
  private ownershipCache:
    | { key: string; until: number; value?: boolean; promise: Promise<boolean> }
    | undefined;
  private readonly launcher: SupervisorLauncher;
  /** 测试注入的桌面端依赖（重建 desktopExecutable 时保留这些函数，exe 由配置决定）。 */
  private readonly injectedDesktop: Partial<DesktopDeps> | undefined;
  /** 桌面端那套（进程表 / 凭据 / HTTP）的依赖：生产实现与测试 seam 合并后的那一份。 */
  private desktop: DesktopDeps;
  /**
   * 桌面端「认人 + 鉴权」的**缓存结论**（`DESKTOP_PROBE_TTL_MS`）。
   *
   * 为什么需要缓存：认人要查一次进程表（Windows 上是起 PowerShell 的一次 CIM 查询，秒级），
   * 而心跳 5 秒一拍、按钮文案与选路判据都读它。没有缓存就是每拍一次进程查询——为了一个
   * "桌面端在不在跑"的结论，代价明显不成比例。TTL 之内直接复用；用户显式动作（点按钮 /
   * 激活期选路 / 启动轮询）**强制重探**，所以"刚启动的桌面端"不会被旧结论挡住。
   *
   * 长期复用的票不在这份结论里，而在 `this.desktop.cookieCache`（`attachDesktopHost` 读写）；
   * `dropDesktopProbe` 会把两者一起作废，并摘掉在途探测引用，让旧结果写不回来。
   */
  private desktopProbe: { at: number; result: DesktopAttachResult } | undefined;
  /** 同一时刻共享的在途探测：并发冷探测（强制与普通）只跑一趟，不重复签票。 */
  private desktopProbeInFlight: Promise<DesktopAttachResult> | undefined;
  /** 心跳 / 重试路径的日志去重：同一状态只写一次，恢复或换代后再写。 */
  private readonly stateLog: StateLog;

  constructor(private readonly options: ManagerOptions) {
    const initial = initialServiceSettings(options);
    this.stateLog = new StateLog((line) => this.options.log(line));
    this.settings = initial;
    this.autoConnectValue = options.autoConnect ?? true;
    this.injectedDesktop = options.desktop;
    this.launcher =
      options.launcher ??
      createDefaultSupervisorLauncher({ extensionPath: options.extensionPath, appRoot: options.appRoot, log: options.log });
    this.desktop = this.buildDesktop(initial.desktopExecutable);
    this.adopted = {
      group: this.configuredGroup,
      url: this.externalUrl,
      desktopExecutable: this.desktopExecutable,
      internalCaFile: this.internalCaFile,
      externalCaFile: this.externalCaFile,
      trustSystemCertificates: this.trustSystemCertificates,
    };
    // 心跳**常驻**（旧实现只在连上 socket 之后才开）：它现在同时承担"后台还在吗"的
    // 巡检——关掉自动启动时，正是这一次巡检发现"守护进程起来了"并接上，而**永远**不会
    // 自己拉起一套（见 `heartbeatTick`）。控制器的心跳自检（`onHeartbeat`）也挂在同一个节拍上。
    this.startHeartbeat();
  }

  /** 用给定可执行文件重建桌面端依赖；注入的测试函数保留，exe 始终取配置值。 */
  private buildDesktop(executable: string): DesktopDeps {
    const trimmed = executable.trim();
    const deps: DesktopDeps = {
      ...productionDesktopDeps(trimmed, this.options.log),
      ...this.injectedDesktop,
      executable: trimmed,
    };
    // 桌面端发现每 10 秒被心跳重探一次：按有限事件键只记每类事件的上一条文案，
    // 由探测结果变化、恢复、新一轮与票作废清空或清掉相应键。
    deps.logState = new StateLog((line) => deps.log(line));
    return deps;
  }

  /** 配置分组键（当前配置）。 */
  private get configuredGroup(): string {
    return this.settings.group;
  }

  /** 配置分组对应的会合目录（下一次启动 / 探测用）。 */
  private get configuredDirectory(): string {
    return supervisorDirectory(this.configuredGroup);
  }

  /** 当前正在用 / 展示的内部目录：有旧组活连接时继续指向旧组，否则指向新配置。 */
  private get currentDirectory(): string {
    return this.activeDirectory ?? this.configuredDirectory;
  }

  /** 探测内部后台时选哪个目录：旧组仍有会合状态就探测旧组，否则探测新配置组。 */
  private probeDirectory(): string {
    if (this.activeDirectory && readState(this.activeDirectory)) return this.activeDirectory;
    return this.configuredDirectory;
  }

  /** 只写旁路阈值文件；不碰 supervisor.json，目录不存在时也不创建（启动会带新初值）。 */
  private syncIdleOverride(directory: string): void {
    if (!existsSync(directory)) return;
    writeIdleOverride(directory, this.settings.idleSec);
  }

  // ---------- 对外只读信息 ----------

  getStatus(): ServerStatus {
    return this.status;
  }

  /**
   * **一份只读快照**：本窗口与这一套后台现在是什么关系，一次给全（全是普通值，无方法）。
   *
   * 它是**已有读法的汇总**，不是第二份状态：`status` / `startAllowed` / `state` /
   * `activeBaseUrl` / `hostCount` / `ownership` / `generation` 分别就是 `getStatus()` /
   * `canStart()` / `peekState()` / `activeBaseUrl` / `sharedSummary()` / `generation` 的值
   * ——那些老读法**都保留**（控制器、扩展诊断与探针还在用），只是控制器将来可以只读这一份，
   * 不必再自己镜像"连接在不在、目标是什么、用户叫停过没有"。
   *
   * `status` 与 `status.info` 是浅拷贝：快照的持有者改它，不会改坏管理器手里的那一份
   * （`setStatus` 本来也是整体替换，这条只是把"只读"落实到值上）。
   */
  snapshot(): ConnectSnapshot {
    const shared = this.sharedSummary();
    return {
      target: this.target,
      // 浅拷贝（`info` 在不在都照原样带）：形状与 `getStatus()` **逐键一致**，
      // 这样"快照 == 老读法"可以用 deepStrictEqual 直接钉住。
      status: this.status.info ? { ...this.status, info: { ...this.status.info } } : { ...this.status },
      connected: this.connection?.connected === true,
      startAllowed: this.canStart(),
      stoppedByUser: this.stoppedByUser,
      detachedByUser: this.detachedByUser,
      stopping: this.stopPromise !== undefined,
      remembered: this.state !== undefined,
      state: this.peekState(),
      activeBaseUrl: this.activeBaseUrl,
      externalUrl: this.externalUrl,
      hostCount: shared?.hostCount,
      ownership: shared?.ownership,
      generation: this.generation,
      disposed: this.disposed,
      rendezvousDirectory: this.currentDirectory,
      logPath: this.currentLogPath(),
      serviceSettings: this.serviceSettings,
      appliedSettings: this.appliedServiceSettings,
      pendingSettings: this.pendingServiceSettings,
    };
  }

  /** 当前配置的只读快照（修改返回对象不会影响管理器）。 */
  get serviceSettings(): ServiceSettings {
    return { ...this.settings };
  }

  /** 当前已就绪 / 已连接目标建立时的配置快照；没有时为空。 */
  get appliedServiceSettings(): AppliedServiceSettings | undefined {
    return this.applied ? { ...this.applied } : undefined;
  }

  /** 当前配置相对已采用基线尚未生效的项（详见 `PendingServiceSetting`）。 */
  get pendingServiceSettings(): PendingServiceSetting[] {
    const adopted = this.adopted;
    const pending: PendingServiceSetting[] = [];
    if (adopted.group !== this.configuredGroup) pending.push("command");
    if (adopted.url !== this.externalUrl) pending.push("url");
    if (adopted.desktopExecutable !== this.desktopExecutable) pending.push("desktopExecutable");
    if (adopted.internalCaFile !== this.internalCaFile) {
      pending.push("internalCaFile");
    }
    if (adopted.externalCaFile !== this.externalCaFile) {
      pending.push("externalCaFile");
    }
    if (adopted.trustSystemCertificates !== this.trustSystemCertificates) {
      pending.push("trustSystemCertificates");
    }
    return pending;
  }

  /**
   * 新客户端接管后，仅在目标、端点仍匹配时写回创建时的快照，不能读取此刻的新配置。
   * 内部与外部各自采用对应的 CA 和共同的系统信任设置，桌面端只采用可执行文件。
   */
  applyClientSecurity(
    target: DshTarget,
    baseUrl: string,
    security: ClientSecuritySettings,
  ): boolean {
    const applied = this.applied;
    if (!applied || applied.target !== target || applied.baseUrl === undefined) return false;
    if (applied.baseUrl.replace(/\/+$/u, "") !== baseUrl.replace(/\/+$/u, "")) return false;
    this.applied = {
      ...applied,
      internalCaFile: security.internalCaFile,
      externalCaFile: security.externalCaFile,
      trustSystemCertificates: security.trustSystemCertificates,
    };
    if (target === "internal") {
      this.adopted.internalCaFile = security.internalCaFile;
      this.adopted.trustSystemCertificates = security.trustSystemCertificates;
      if (applied.group !== undefined) this.adopted.group = applied.group;
    } else if (target === "external") {
      this.adopted.url = normalizeExternalUrl(baseUrl);
      this.adopted.externalCaFile = security.externalCaFile;
      this.adopted.trustSystemCertificates = security.trustSystemCertificates;
    } else if (applied.executable !== undefined) {
      this.adopted.desktopExecutable = applied.executable || undefined;
    }
    return true;
  }

  /**
   * 热更新连接配置：同步、幂等，只改"下一次使用"的取值。
   *
   * - 不触发连接 / 探测 / spawn / reload，不切断或切换任何已有连接；旧 group 的活控制
   *   连接、停止 / 重启 / 令牌读取仍指向它当初接入的目录（见 active/connection 目录）。
   * - getter 立即返回新配置；新配置在下次内部启动、下次外部连接、下次桌面端启动 / 连接、
   *   下次 TLS 连接时生效。
   * - `idleSec` 变化时写独立的阈值旁路文件，由运行中 supervisor 主循环热读，绝不覆写会合
   *   状态；下次 spawn 同时传入新初值。
   */
  updateServiceSettings(settings: ServiceSettings): void {
    const previous = this.settings;
    const next = nextServiceSettings(settings, previous);
    if (sameServiceSettings(previous, next)) return;
    this.settings = next;
    this.settingsVersion += 1;
    // 地址 / 分组 / 世代相关结论的缓存随配置变化作废；在途结果由 settingsVersion 守卫丢弃。
    this.ownershipCache = undefined;
    if (previous.desktopExecutable.trim() !== next.desktopExecutable.trim()) {
      this.desktop = this.buildDesktop(next.desktopExecutable);
      this.desktopProbe = undefined;
      this.desktopProbeInFlight = undefined;
    }
    if (clampIdleSec(previous.idleSec) !== clampIdleSec(next.idleSec)) {
      // 机器级阈值应送达当前正在用的旧组，也预写给新组（目录存在时才写）。
      const directories = new Set<string>();
      directories.add(this.configuredDirectory);
      if (this.activeDirectory) directories.add(this.activeDirectory);
      if (this.connectionDirectory) directories.add(this.connectionDirectory);
      for (const directory of directories) this.syncIdleOverride(directory);
    }
  }

  onDidChangeStatus(listener: (status: ServerStatus) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /**
   * 订阅**本窗口内部活控制连接**的变化：建立、丢失、释放、停止（以及退出）时同步通知。
   *
   * 它与 `onDidChangeStatus` 是两件事：status 仍只表达后台状态；停止 / 重启入口是否可用
   * 取决于手里有没有那条内部活控制连接（`snapshot().connected`），不能靠 status 猜。
   * 监听者自己抛错不影响管理器；迟到后没有挂回管理器的异步连接不会触发通知。
   */
  onDidChangeControlConnection(listener: () => void): { dispose(): void } {
    this.controlConnectionListeners.add(listener);
    return {
      dispose: () => {
        this.controlConnectionListeners.delete(listener);
      },
    };
  }

  private notifyControlConnection(): void {
    for (const listener of [...this.controlConnectionListeners]) {
      try {
        listener();
      } catch {
        // 监听者自己出错不该影响管理器
      }
    }
  }

  /**
   * 按连接身份卸下当前控制连接，并清掉它代表的世代。
   *
   * 旧连接迟到的 onGoodbye / onClosed 或停止收尾拿的是旧对象：先关它自己的 socket，
   * 但只有它仍是 `this.connection` 时才允许清空，绝不能误清已经换上的新连接。这里不
   * 发通知：调用方按既有顺序先落状态 / 闸等，再只通知一次；epoch 仍由各入口按原语义推进。
   */
  private clearControlConnection(connection: SupervisorConnection | undefined): boolean {
    if (!connection) return false;
    connection.close();
    if (this.connection !== connection) return false;
    this.connection = undefined;
    this.connectionGeneration = undefined;
    this.connectionDirectory = undefined;
    this.connectionGroup = undefined;
    return true;
  }

  get externalUrl(): string | undefined {
    // 用户可能把官方启动链接（`/?token=…`）整条填进来。只对可解析的 http(s) 地址剥离
    // 用户信息、query 与 hash：外部认证绝不能拿 URL 里的凭据/令牌，日志与诊断也不该带出去。
    // 端口与路径前缀原样保留；不是合法 http(s) 的输入沿用旧的去尾斜杠处理。
    return normalizeExternalUrl(this.settings.url);
  }

  /** 内部目标的额外 CA 证书文件（`dshChat.internalCaFile`）；空白 = 不追加目标专用 CA。 */
  get internalCaFile(): string | undefined {
    const value = this.settings.internalCaFile.trim();
    return value ? value : undefined;
  }

  /** 外部目标的额外 CA 证书文件（`dshChat.externalCaFile`）；空白 = 不追加目标专用 CA。 */
  get externalCaFile(): string | undefined {
    const value = this.settings.externalCaFile.trim();
    return value ? value : undefined;
  }

  /** 是否把系统证书库并入 HTTPS / WSS 信任列表（`dshChat.trustSystemCertificates`，默认开启）。 */
  get trustSystemCertificates(): boolean {
    return this.settings.trustSystemCertificates;
  }

  /** 桌面端可执行文件（`dshChat.desktopExecutable`）；空白 = 整条桌面端支路关闭。 */
  get desktopExecutable(): string | undefined {
    const value = this.desktop.executable.trim();
    return value ? value : undefined;
  }

  /** 配了桌面端可执行文件吗（界面按钮与选路都用它当第一道判据）。 */
  get desktopConfigured(): boolean {
    return this.desktopExecutable !== undefined;
  }

  /**
   * 内部启动命令配了吗（`dshChat.command` 非空）。
   *
   * **留空 = 没有内部那一轴**（用户 2026-10-19 口径）：不启动、不连接、不选路、界面不给
   * 那两颗按钮。与桌面端那一轴同一副样子（`desktopExecutable` 留空时整条支路关闭、
   * 一次系统查询都不做，见 `docs/design-desktop.md`）。不同的内部 DSH 是按各自的命令行
   * 辨认的，本窗口没有配命令就没有属于它的那一套。
   *
   * 读的是**用户配置的原值**，这里**不回落到清单默认值**：从没写过这条设置的用户由
   * `package.json` 的 `default` 覆盖（行为不变），而显式清空是在说"我不要它"——
   * 回落会把这句意图悄悄吃掉（用户报的"我都没配启动命令，它怎么自己起来了"正是这条）。
   *
   * 它是本文件与控制器、选路共用的第一道判据（`probeRunning()` / `ensure()` 各自握着一段）。
   */
  get commandConfigured(): boolean {
    return this.settings.command.trim().length > 0;
  }

  /** 当前生效的地址（连接用）。 */
  get activeBaseUrl(): string | undefined {
    return this.status.info?.baseUrl;
  }

  /** supervisor 与本窗口共用的日志文件（诊断命令展示用）。 */
  get logPath(): string {
    return logFileIn(this.currentDirectory);
  }

  private currentLogPath(): string {
    return logFileIn(this.currentDirectory);
  }

  /** 会合目录（诊断命令展示用）。 */
  get rendezvousDirectory(): string {
    return this.currentDirectory;
  }

  /** 当前这一套的世代（pid@启动时刻）；没有时返回 undefined。 */
  get generation(): string | undefined {
    return this.state ? generationOf(this.state) : undefined;
  }

  logTail(lines = 12): string {
    try {
      const text = readFileSync(this.logPath, "utf8");
      return redactSecrets(
        text
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-lines)
          .join("\n"),
      );
    } catch {
      return "";
    }
  }

  /**
   * dsh 起不来时最可能的原因是崩溃遗留的 writer 锁（沿用旧实现的经验）。
   *
   * 刻意返回**普通文本**而不是 `@标记`：它是附在错误详情里的诊断提示
   * （和日志尾巴同一类内容，`@serverLogTail` 那种），不该再走一遍界面词典；
   * 而且带 `@` 会被 i18n 断言判成"未登记的标记"（实测当场抓到了）。
   */
  staleLockHint(): string | undefined {
    const tail = this.logTail(20);
    if (/writer lock|timed out waiting/i.test(tail)) {
      return "hint: dsh 可能在等一把遗留的 writer 锁（.credentials.yaml），用「DSH: 重启内部 DSH」重试一次通常就好了";
    }
    return undefined;
  }

  /**
   * 共享情况（诊断 + 「接入共享后台」的提示文案用）。
   *
   * `hostCount` 是 supervisor 报的**活连接数**（它才是唯一裁决者）；
   * `ownership` 只表示"这套是不是本窗口拉起的"，与"谁负责杀"无关。
   */
  sharedSummary(): { ownership: Ownership; serverPid?: number; hostCount: number } | undefined {
    if (this.target === "external") return this.externalUrl ? { ownership: "external", hostCount: 1 } : undefined;
    // 桌面端内置的那套服务由桌面端应用持有：既不是"本窗口拉起的"，也没有"别的窗口共用"可言
    if (this.target === "desktop") {
      return this.desktopConfigured ? { ownership: "desktop", hostCount: 1 } : undefined;
    }
    const state = this.state;
    if (!state) return undefined;
    return {
      ownership: this.launched ? "self" : "peer",
      serverPid: state.serverPid,
      hostCount: Math.max(1, this.clientCount),
    };
  }

  onHeartbeat(hook: () => void): void {
    this.heartbeatHook = hook;
  }

  // ---------- 只读探测（绝不启动任何东西） ----------

  /** 自动路径允许拉起一套吗（`dshChat.autoConnect`，缺省 true）。 */
  canStart(): boolean {
    return this.autoConnectValue;
  }

  /**
   * 配置监听（`dshChat.autoConnect` 改动）用：只更新许可，不必重载窗口。
   *
   * 更新的是 `ensure()` 省略 `start` 时的默认值。**不触发任何连接**（用户 2026-10-18
   * 口径：自动连接只做一次）：改开不会现在就自动连一次，改关也不会收回已建好的连接。
   */
  setAutoConnect(value: boolean): void {
    this.autoConnectValue = value;
  }

  /**
   * 后台现在在不在跑。
   *
   * **异步**（不像旧的 5 秒心跳里那个 `tcpReachableSync`）：Windows 上那个同步探测
   * 要 spawn 一个 PowerShell，几秒一次地把扩展宿主冻住百来毫秒，不值得。
   */
  async probeRunning(checkExternalOrOptions: boolean | ProbeRunningOptions = true): Promise<RunningSnapshot> {
    const options: ProbeRunningOptions =
      typeof checkExternalOrOptions === "boolean" ? { checkExternal: checkExternalOrOptions } : checkExternalOrOptions ?? {};
    const checkExternal = options.checkExternal ?? true;
    const force = (options.ownership ?? "force") === "force";
    // 配置 / 地址 / 世代可能在探测的 await 期间变化：捕获值一并返回，且变化后重试，
    // 绝不把旧键的归属结论当作现行结论（调用方也应按 generation/externalUrl/settingsVersion 丢弃迟到结果）。
    for (let attempt = 0; attempt < 3; attempt++) {
      const version = this.settingsVersion;
      const directory = this.probeDirectory();
      const externalUrl = this.externalUrl;
      const empty = (hasState: boolean): RunningSnapshot => ({
        hasState, supervisorAlive: false, serverAlive: false, starting: false,
        generation: undefined, externalUrl, settingsVersion: version,
      });
      // **没配命令 = 没有内部那一轴**：会合文件一个字都不读（对齐桌面端"没配就一次系统查询
      // 都不做"）。少了这一句，别的窗口跑着的后台会让界面显示"内部 DSH：运行中"，还给出
      // 「连接内部 DSH」——那两颗按钮点下去就是拿空命令去 spawn（用户 2026-10-19 口径）。
      if (!this.commandConfigured) return empty(false);
      const state = readState(directory);
      if (!state) return empty(false);
      const supervisorAlive = !state.stopping && (await this.supervisorAlive(state, directory, force));
      const serverAlive = supervisorAlive && Boolean(state.baseUrl) && (await this.tcpReachable(state.baseUrl!));
      const endpoint =
        checkExternal && serverAlive && !state.starting ? listenerOf(state.baseUrl, "effective") : undefined;
      const external = endpoint && listenerOf(externalUrl, "effective");
      let externalIsInternal = false;
      if (endpoint !== undefined && external !== undefined && matchesListenerAddress(external, endpoint)) {
        externalIsInternal = await this.ownershipFor(directory, externalUrl, state, endpoint, force);
      }
      // 上面的归属/身份/可达探测全是异步：返回后必须确认**原会合世代与状态未被替换**。
      // 旧世代的结果不能给新世代背书（旧代非托管不等于新代非托管，更不能据此拒连或放行）。
      const latest = readState(directory);
      const stateChanged = !latest || !sameRendezvousState(state, latest);
      const changed =
        this.settingsVersion !== version || this.probeDirectory() !== directory || this.externalUrl !== externalUrl ||
        stateChanged;
      if (changed && attempt < 2) continue;
      // 连续变动：本次结论不属于任何一个稳定世代。**失败关闭**：抛出交给控制器按探测失败
      // 处理（不更新事实、不据此发外部凭据或拒连），绝不返回"非内部/空"让上层误判为可连外部。
      if (changed) {
        throw new Error("probeRunning: rendezvous state changed while probing; refusing to report ownership");
      }
      return {
        hasState: true,
        supervisorAlive,
        serverAlive,
        externalIsInternal,
        starting: state.starting,
        baseUrl: state.baseUrl,
        supervisorPid: state.supervisorPid,
        serverPid: state.serverPid,
        generation: generationOf(state),
        externalUrl,
        settingsVersion: version,
      };
    }
    throw new Error("probeRunning: rendezvous state kept changing; unable to report current state");
  }

  /**
   * 同址归属复核：正常心跳可读短期缓存（键含目录 / 外部地址 / 世代 / 地址 / 进程号与存活），
   * 显式动作（打开、刷新、地址变化、内部启停换代、连接外部、设置令牌前）用 force 重算。
   * 缓存只在键一致时命中，世代或配置变化立即失效；旧键的迟到结果不会写入新键缓存。
   */
  private ownershipFor(
    directory: string,
    externalUrl: string | undefined,
    state: SupervisorState,
    endpoint: ListenRow,
    force: boolean,
  ): Promise<boolean> {
    const key = [
      directory,
      externalUrl ?? "",
      generationOf(state),
      state.baseUrl ?? "",
      state.token ?? "",
      String(state.serverPid ?? ""),
      String(state.supervisorPid),
      String(state.startedAt),
      state.starting ? "starting" : "",
      state.stopping ? "stopping" : "",
      isProcessAlive(state.serverPid ?? 0) ? "1" : "0",
    ].join("\u0000");
    const cached = this.ownershipCache;
    if (cached && cached.key === key && (cached.value === undefined || (!force && cached.until > Date.now()))) {
      return cached.promise;
    }
    const entry: { key: string; until: number; value?: boolean; promise: Promise<boolean> } = {
      key,
      until: Number.POSITIVE_INFINITY,
      promise: Promise.resolve(false),
    };
    // 进程身份已由本次 probeRunning 的 supervisorAlive（force 时强制刷新）取得；
    // 这里复用刚刚取得的同一代身份，不再为一次复核重复起第二次进程查询。
    entry.promise = this.managesListener(state, endpoint, directory, false)
      .then((value) => {
        if (this.ownershipCache === entry) {
          entry.value = value;
          entry.until = Date.now() + OWNERSHIP_CACHE_TTL_MS;
        }
        return value;
      })
      .catch((error) => {
        if (this.ownershipCache === entry) this.ownershipCache = undefined;
        throw error;
      });
    this.ownershipCache = entry;
    return entry.promise;
  }

  /**
   * 外部地址**此刻有没有人应答**（选路与连接条上"外部 DSH：可达/不可达"的唯一判据）。
   *
   * 与内部那套不同：外部服务器不归本扩展管，既没有进程可查、也没有会合文件可读，
   * 所以判据只能是"这个地址上有没有 HTTP 服务"（401/403 也算有——见 `reachable`）。
   * 没配地址时恒为 false，不产生任何网络请求。
   */
  async probeExternal(): Promise<boolean> {
    const url = this.externalUrl;
    if (!url) return false;
    // 证书异常原样抛出：控制器据它决定"明确 TLS 错误，展示并停下"，
    // 而不是把它当普通不可达继续去接桌面端 / 启动内部。
    return this.probeUrl(url, "external");
  }

  /**
   * 桌面端那一套此刻的状态：**认人 + 鉴权**（`attachDesktopHost`）。
   *
   * 探测结论（见 `docs/design-desktop.md`「失败与回落」）：
   * - `attached` = 可连接（选路那一支的判据，票一起带回来）；
   * - `not-running` = 没找到进程 / 端口不是 DSH / 验票途中真正连不上（**不等于失败**：桌面端可能正在启动）；
   * - `not-ready` = 已发现端点但服务还没就绪（**不是没在跑**，接入等待只轮询、不重新拉起）；
   * - `no-credential` / `rejected` = 凭据不可用（等待就绪时留到上限，持续如此才报具体原因）。
   *
   * `force` 为假时复用 `DESKTOP_PROBE_TTL_MS` 之内的完成结论（见 `desktopProbe` 字段）；
   * `force` 为真时不命中这份完成结论，但已有在途探测时仍与它合并，并发冷探测只发现、
   * 验票一次。没配可执行文件时**一次系统查询都不做**，直接给 `not-running`。
   */
  async probeDesktop(force = false): Promise<DesktopAttachResult & { cached?: true }> {
    if (!this.desktopConfigured) return { kind: "not-running" };
    const cached = this.desktopProbe;
    if (!force && cached && this.desktop.now() - cached.at < DESKTOP_PROBE_TTL_MS) {
      return { ...cached.result, cached: true };
    }
    if (this.desktopProbeInFlight) return this.desktopProbeInFlight;
    const version = this.settingsVersion;
    const executable = this.desktop.executable;
    const previousKind = this.desktopProbe?.result.kind;
    const promise = attachDesktopHost(this.desktop)
      .then((result) => {
        // 只有仍是当前这趟在途探测才回填：被 dropDesktopProbe 摘掉或已被新探测取代的旧结果不回填。
        // 探测期间配置（可执行文件 / 证书 / 分组）变化同样作废：旧结论不能写进新配置的缓存。
        if (this.desktopProbeInFlight === promise && this.settingsVersion === version && this.desktop.executable === executable) {
          this.desktopProbe = { at: this.desktop.now(), result };
          // 结论类别变化时清掉上一段的已报诊断，让新一段状态仍能如实落日志。
          if (previousKind !== undefined && result.kind !== previousKind) this.desktop.logState?.reset();
        }
        return result;
      })
      .finally(() => {
        if (this.desktopProbeInFlight === promise) this.desktopProbeInFlight = undefined;
      });
    this.desktopProbeInFlight = promise;
    return promise;
  }

  /**
   * 丢掉桌面端的 10 秒结论与长期票，并作废这一代在途探测。
   *
   * 真实请求认证被拒（`openDesktopClient` 的 `listSessions`）、发现阶段被拒 / 缺凭据
   * （`ensureDesktop`）以及"发现到接入之间端口变了"（更新替换宿主）都要它。
   * 只清 10 秒结论不够：长期票缓存会被下一次探测原样复用。这里同时摘掉在途探测引用、
   * 清空旧票缓存并换上一个全新的缓存对象；在途旧探测只持有旧对象，既回填不了结论，
   * 也覆盖或清不掉新票缓存。
   */
  dropDesktopProbe(): void {
    this.desktopProbe = undefined;
    this.desktopProbeInFlight = undefined;
    // 票缓存一并作废：上一张票的拒绝 / 复诊记录不能再压住新票的同类诊断。
    this.desktop.logState?.reset();
    this.stateLog.clear("desktop-attached");
    const previous = this.desktop.cookieCache;
    if (previous) {
      previous.current = undefined;
      this.desktop.cookieCache = {};
    }
  }

  /**
   * 桌面端目标就绪：发现 + 鉴权（必要时先把它拉起来），返回可直接建客户端的服务信息。
   *
   * **生命周期归桌面端自己**（扩展不关停它，也不接管它的窗口），所以这里与内部那套最大的
   * 区别是"没有 supervisor 那一层"：只发现、只签票、只连。
   */
  private async ensureDesktop(mayStart: boolean): Promise<ServerInfo> {
    if (this.disposed) throw new WaitCancelledError();
    const executable = this.desktop.executable.trim();
    this.applied = undefined;
    if (!this.desktopConfigured) {
      // 防御路径：界面在没配时不给那两枚按钮，正常到不了这里
      this.options.log("[desktop] 没有配置 dshChat.desktopExecutable，桌面端支路关闭");
      this.setStatus({ state: "stopped", detail: "desktop not configured", cause: "gone" });
      throw new ServerNotRunningError();
    }
    // 初始发现也在本轮等待里：不能等探测返回、准备 spawn 时才登记，否则此前的取消会丢失。
    const wait = this.beginWait();
    const stopped = () => wait.signal.aborted || this.disposed || this.target !== "desktop";
    try {
      // 心跳允许复用缓存；用户显式动作强制重探，避免刚启动的桌面端被旧结论挡住。
      const probe = await this.probeDesktop(mayStart);
      if (stopped()) throw new WaitCancelledError();
      // 仅初次探测确认为未运行才可启动。已发现的端点即使还未就绪，也只重探、不重复启动。
      const options: DesktopWaitOptions = {
        deps: this.desktop,
        probe: () => this.probeDesktop(true),
        timeoutMs: DESKTOP_READY_TIMEOUT_MS,
        pollMs: DESKTOP_POLL_MS,
        stopped,
        sleep: (ms) => delay(ms, undefined, { signal: wait.signal }).catch(() => undefined),
      };
      const outcome = probe.kind === "not-running" && mayStart
        ? await this.startDesktopService(options)
        : await waitForDesktopReady(options, { initial: probe });
      if (stopped()) throw new WaitCancelledError();
      if (outcome.kind === "attached") {
        this.stateLog.report("desktop-attached", `[desktop] 已接上桌面端内置服务：${outcome.baseUrl}`);
        const info: ServerInfo = {
          baseUrl: outcome.baseUrl,
          cookie: outcome.cookie,
          owned: false,
          ownership: "desktop",
        };
        this.applied = this.appliedSnapshot("desktop", outcome.baseUrl, { executable });
        this.setStatus({ state: "ready", info });
        return info;
      }
      if (outcome.kind === "no-credential" || outcome.kind === "rejected") {
        // 凭据不可用：不重试（重试解决不了）。清缓存，下次重新读文件、重新签
        this.dropDesktopProbe();
        throw new DesktopCredentialError(outcome.kind === "rejected" ? "rejected" : "missing");
      }
      // 「此刻没有可连的桌面端」不是失败：控制器按 ServerNotRunningError 接着试（与内部同口径）
      this.setStatus({ state: "stopped", detail: "desktop service not running", cause: "gone" });
      throw new ServerNotRunningError();
    } catch (error) {
      if (error instanceof DesktopStartCancelledError) throw new WaitCancelledError();
      throw error;
    } finally {
      this.endWait(wait);
    }
  }

  /**
   * 拉起桌面端并等它的服务就绪（用户点了「启动 DSH 桌面端」，或激活期选到那一支）。
   *
   * 等待可被「停止连接」中断（`beginWait` 的中断器），超时归**启动类**失败
   * （`@desktopNotReady`：不自动重试，避免 spawn 风暴，与内部那套的启动类口径一致）；
   * 拉起的进程先退出了（且没有别的宿主进程在跑）同样归**启动类**，但立刻给结论
   * （`@desktopExited`）。
   */
  private async startDesktopService(options: DesktopWaitOptions): Promise<DesktopAttachResult> {
    if (!this.desktopExecutable) return { kind: "not-running" };
    this.options.log("[desktop] 拉起 DSH 桌面端并等它的服务就绪");
    try {
      return await startDesktopAndWait({
        ...options,
        launch: (target) => this.launchDesktop(target),
      });
    } catch (error) {
      // 仅启动失败时附上脱敏后的桌面端输出，用户取消不属于启动失败。
      if (!(error instanceof DesktopStartCancelledError)) this.logDesktopTail();
      throw error;
    }
  }

  /**
   * 拉起桌面端可执行文件（detached + unref：它不随 VS Code 退出，也不被扩展收养）。
   *
   * 只在 `spawn` **真的失败**时抛（`ENOENT` 这类是异步事件，所以要等一个事件回合）：
   * 单纯"起来了但服务还没就绪"由等就绪那一轮判（见 `startDesktopService`）。
   * 已经有一个桌面端在跑时，重复拉起只会聚焦已有窗口（它自己做了单实例），也无害。
   *
   * 三件事都不能少（理由见 `desktopLaunchEnv` 与 `runtimeResolve.ts` 的 `spawnDetached`）：
   * - **环境洗过**：继承来的 `ELECTRON_RUN_AS_NODE` 会让它变成没有窗口的 Node；
   * - **输出留证据**：`stdio: "ignore"` 等于把"起不来的原因"扔掉，日志里一个字都没有；
   * - **把退出码交出去**：`spawn` 事件只证明进程创建成功，等就绪那一轮才知道服务该不该在。
   */
  private async launchDesktop(executable: string): Promise<DesktopLaunch> {
    // macOS 的配置可能是 `.app` 应用包或只写应用名；真正交给 spawn 的必须是包内可执行文件
    // （或原本的可执行文件路径）。解析失败（应用包不存在等）时原样返回，由 spawn 如实报错。
    const target = resolveDesktopExecutable(executable);
    const logFd = this.openDesktopLog();
    let child;
    try {
      child = spawn(target, [], {
        detached: true,
        env: desktopLaunchEnv(),
        // 输出**进文件而不是管道**（与 `runtimeResolve.ts` 的 `spawnDetached` 同一口径）：
        // 管道会拖住调用方，而且扩展退出后读端一关，桌面端再往 stdout 写就是 EPIPE
        // ——一个不随 VS Code 退出的应用不该有这种死法
        stdio: ["ignore", logFd ?? "ignore", logFd ?? "ignore"],
      });
    } catch (error) {
      throw new DesktopStartError((error as NodeJS.ErrnoException).code ?? "SPAWN_FAILED");
    } finally {
      // 子进程已经拿到自己那份 dup：父进程这一份必须关掉，否则扩展宿主自己一直占着它
      if (logFd !== undefined) {
        try {
          closeSync(logFd);
        } catch {
          // 忽略：关不掉也不影响这次启动
        }
      }
    }
    let exited: { code: number | null } | undefined;
    child.once("exit", (code) => {
      exited = { code };
    });
    const failure = await new Promise<NodeJS.ErrnoException | undefined>((resolve) => {
      child.once("spawn", () => resolve(undefined));
      child.once("error", (error) => resolve(error as NodeJS.ErrnoException));
    });
    child.unref();
    if (failure) throw new DesktopStartError(failure.code ?? failure.message);
    return { exited: () => exited };
  }

  /**
   * 「打开 DSH 桌面端」：把这个桌面端拉起来（**不**等它的服务、也不改连接）。
   *
   * 用户点的是"打开应用"：已在跑时它自己的单实例会聚焦已有窗口，没在跑就开一个。
   * 连接与发现仍由 `ensure()` 那条链路负责（这里连 `desktopProbe` 的缓存都不动——
   * 窗口起来后服务还要几秒，那不是这次动作的事）。起不来时抛 `DesktopStartError`。
   */
  async openDesktopApp(): Promise<void> {
    const executable = this.desktopExecutable;
    if (!executable) {
      // 防御路径：界面上这颗按钮只在连上桌面端时出现，而那时可执行文件必然配了
      this.options.log("[desktop] 没有配置 dshChat.desktopExecutable，打不开桌面端");
      return;
    }
    this.options.log("[desktop] 打开 DSH 桌面端（已在跑则聚焦已有窗口）");
    try {
      await this.launchDesktop(executable);
    } catch (error) {
      this.logDesktopTail();
      throw error;
    }
  }

  /**
   * 桌面端可执行文件的 stdout / stderr 落到哪个文件。
   *
   * 放在会合目录里、与会合协议那份 `supervisor.log` **并列但分开**：后者是内部后台的
   * 诊断线索（`logTail` 甚至按关键字读它的尾巴给遗留锁提示），混进桌面端的输出只会
   * 让两边互相干扰。
   */
  private desktopLogPath(): string {
    return join(this.configuredDirectory, "desktop.log");
  }

  /**
   * 打开桌面端输出日志（拿不到就是 `undefined`）。
   *
   * 拿不到**不该拦住启动**：少一条诊断线索，比"打不开桌面端"轻得多。
   */
  private openDesktopLog(): number | undefined {
    try {
      // 目录与文件的权限都按"可能要写凭据进去"给：桌面端的 stdout 里可能带它自己那份
      // 带令牌的地址（`printUrl`），日志文件不该比会合文件更宽松
      mkdirSync(this.configuredDirectory, { recursive: true, mode: PRIVATE_DIR_MODE });
      return openSync(this.desktopLogPath(), "a", PRIVATE_FILE_MODE);
    } catch {
      return undefined;
    }
  }

  /**
   * 把桌面端最近的输出打进开发日志（**只在失败时**调用）。
   *
   * 与 `logTail` 同一口径：只取尾部、经 `redactSecrets`、读不到就当没有。
   */
  private logDesktopTail(lines = DESKTOP_LOG_TAIL_LINES): void {
    let text: string;
    try {
      text = readFileSync(this.desktopLogPath(), "utf8");
    } catch {
      return;
    }
    const tail = redactSecrets(text.split(/\r?\n/).filter(Boolean).slice(-lines).join("\n"));
    if (tail) this.options.log(`[desktop] 桌面端最近输出：\n${tail}`);
  }

  /**
   * 会合文件里**现读**一份启动令牌，且只在本窗口要访问的地址与会合状态同 origin 时返回。
   *
   * 用途：本窗口刚用过的那份令牌被服务端拒了（守护进程在我们换 cookie 的空档里重起了
   * dsh、换了新令牌），重读一次再用；以及「在浏览器中打开」。传入期望地址是必需的：
   * 切到外部目标或内部地址已经换代时，绝不能把本机内部令牌带到别的 origin（尤其是
   * 用户配置的外部地址）。地址不匹配、缺失或无法解析都按"没有令牌"处理。
   */
  freshToken(expectedBaseUrl: string): string | undefined {
    const directories = [this.connectionDirectory, this.activeDirectory, this.configuredDirectory];
    for (const directory of directories) {
      if (!directory) continue;
      const state = readState(directory);
      if (state?.token && state.baseUrl && sameOrigin(state.baseUrl, expectedBaseUrl)) return state.token;
    }
    return undefined;
  }

  /**
   * 探测一个 DSH 地址上有没有 HTTP(S) 服务（外部可达性与已连接心跳的唯一入口）。
   *
   * 401/403 也算有服务；网络不通返回 false；证书异常按 `DshTlsError` 抛出，由调用方
   * 决定展示还是按不可用处理。每次探测独立构造传输并立即释放（证书路径可能被用户替换，
   * 不跨探测缓存 TLS 上下文）。内部的纯 TCP 就绪/存活判据（`usable` / `probeRunning`）
   * 刻意不走这里：那是"进程/端口还在吗"的判据，不能掺入证书验证；内部 HTTPS 的证书在
   * 就绪后由 `DshClient` 的请求校验并报错。
   *
   * CA 按目标显式分开（`caFileForTarget`）：内部用 `internalCaFile`（peer 接入同一套后台
   * 也属于内部），外部用 `externalCaFile`，桌面端不读任何自定义 CA；系统证书库按
   * `trustSystemCertificates` 对所有目标统一启用或关闭。无凭据探活本身不需要用户确认。
   *
   * `security` 省略时用当前配置；只有心跳体检"建立时间早于新安全配置"的旧连接时才传入
   * 建立连接时实际采用的那份参数（新地址 / 外部预检始终走当前配置）。
   */
  async probeUrl(
    baseUrl: string,
    target: DshTarget,
    security?: ClientSecuritySettings,
  ): Promise<boolean> {
    const caFile = caFileForTarget(target, security ?? this);
    const transport = security
      ? new DshTransport(baseUrl, caFile, {
          trustSystemCertificates: security.trustSystemCertificates,
        })
      : new DshTransport(baseUrl, caFile, {
          trustSystemCertificates: this.trustSystemCertificates,
        });
    try {
      return await transport.probe();
    } finally {
      transport.dispose();
    }
  }

  /** 异步探一个地址上有没有人监听（几毫秒级；失败即 false）。 */
  private tcpReachable(baseUrl: string, timeoutMs = 1_200): Promise<boolean> {
    let host: string;
    let port: number;
    try {
      const url = new URL(baseUrl);
      // URL.hostname 对 IPv6 字面量带方括号（如 `[::1]`），net.connect 只接受裸地址；
      // 不去掉会让内部 HTTPS 的 IPv6 公告永远判成"端口不可达"。
      host = url.hostname.replace(/^\[|\]$/gu, "");
      port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    } catch {
      return Promise.resolve(false);
    }
    if (!host || !Number.isInteger(port) || port <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      let settled = false;
      const socket = connectTcp({ host, port });
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      socket.once("connect", () => finish(true));
      socket.once("error", () => finish(false));
    });
  }

  // ---------- 状态 ----------

  private setStatus(next: ServerStatus): void {
    this.status = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
        // 监听者自己出错不该影响管理器
      }
    }
  }

  // ---------- 主流程 ----------

  /**
   * 确保连上**这一轮的目标**。
   *
   * 两个分支由 `target` 决定（不是由"配没配 url"决定——那正是 2026-09-18 作废的旧口径）：
   * 外部目标**先彻底断开内部那一套**（见 `detachInternal`）再探测那个地址；内部目标
   * "守护进程还在就接入，不在才（有许可时）拉起"。全程幂等（`ensurePromise` 合并并发
   * 调用，许可按最宽的那个算）。
   *
   * `options.start` 决定"后台不存在时允不允许拉一套"；省略时取 `dshChat.autoConnect`。
   * 不允许时会抛 `ServerNotRunningError`（界面据此切到按钮态，而不是当成连接失败去重试）。
   */
  async ensure(options: EnsureOptions = {}): Promise<ServerInfo> {
    this.target = options.target ?? this.target ?? "internal";
    if (this.target !== "internal") this.internalWait?.abort();
    if (this.target === "desktop") {
      // 与切外部同口径：先交还内部占用，再发现桌面端；不等探测完成或心跳兜底。
      this.detachInternal("目标切到桌面端");
      return this.ensureDesktop(options.start === true);
    }
    const external = this.externalUrl;
    if (this.target === "external") {
      // 防御路径：界面上「连接外部 DSH」在没配地址时是置灰的，正常到不了这里。
      // 真到了就按"没有可连的目标"处理（调用方切按钮态），而不是随便找个别的东西连。
      if (!external) {
        this.options.log("[supervisor] 目标选了外部，但没有配置 dshChat.url");
        this.setStatus({ state: "stopped", detail: "external target without url" });
        throw new ServerNotRunningError();
      }
      // **彻底切换**（2026-09-19 修，见 `detachInternal`）：目标一变成外部，本窗口与
      // 内部守护进程之间就不能再有任何联系。要在**这里**断，而不是等外部连上之后——
      // 用户按下「连接外部 DSH」的那一刻，当前连接就已经不是内部那套了。
      this.detachInternal("目标切到外部");
      this.applied = undefined;
      this.setStatus({ state: "starting", detail: `connecting ${external}` });
      // 外部地址**同样等到底**（没有"到点就报连不上"这一档）：连上，或用户点「停止连接」。
      // 口径与内部模式一致——状态只由真实事件与用户按钮改变（用户 2026-09-14 口径）。
      const wait = this.beginWait();
      try {
        if (!(await this.waitForHttp(external, wait.signal))) throw new WaitCancelledError();
      } finally {
        this.endWait(wait);
      }
      const info: ServerInfo = { baseUrl: external, owned: false, ownership: "external" };
      this.applied = this.appliedSnapshot("external", external);
      this.setStatus({ state: "ready", info });
      return info;
    }
    // **本窗口没有内部那一轴**（`dshChat.command` 留空）：不接入、更不拉起一套。
    // 界面在没配时不给那两颗按钮、命令面板那两条入口也拦在控制器里，正常到不了这里；
    // 真到了就按"没有可连的目标"处理（调用方切按钮态），**绝不允许拿空命令去 spawn**
    // ——空命令启动出来的进程谁也认不出是谁的（用户 2026-10-19 口径）。
    if (!this.commandConfigured) {
      this.options.log("[supervisor] 没有配置 dshChat.command（内部那一轴已关闭），不接入也不拉起内部后台");
      this.setStatus({ state: "stopped", detail: "internal not configured", cause: "gone" });
      throw new ServerNotRunningError();
    }
    // 已经就绪**且长连接还在**才算数：只看状态会在"地址还在、连接没了"时误判成已完成
    // （实测：restart 之后状态是 ready、连接却没重建，于是再也收不到状态推送）。
    // 还要确认这份就绪信息**就是内部那一套**：目标从外部或桌面端切回内部时，旧状态里那份
    // 别的归属的 info 不能当数（external 没有 socket 长连接可言、desktop 连的是另一个进程）。
    if (
      this.status.state === "ready" &&
      this.status.info &&
      this.status.info.ownership !== "external" &&
      this.status.info.ownership !== "desktop" &&
      this.connection?.connected
    ) {
      // 这一趟没有重建连接：同一端点上已记录的"已采用配置"必须原样保留，重复 ensure
      // 不得把待生效的 CA / 系统信任认作已经生效。
      const applied =
        this.applied?.target === "internal" && this.applied.baseUrl === this.status.info.baseUrl
          ? this.applied
          : undefined;
      if (!applied) {
        this.applied = this.appliedSnapshot("internal", this.status.info.baseUrl, {
          group: this.activeGroup ?? this.configuredGroup,
        });
      }
      return this.status.info;
    }
    if (options.start ?? this.canStart()) this.startAllowed = true;
    if (!this.ensurePromise) {
      const tracked = this.bringUp().finally(() => {
        // 重启可能已经摘掉这一轮并启动了新的恢复轮；旧轮迟到只清自己那一份引用与许可。
        if (this.ensurePromise !== tracked) return;
        this.ensurePromise = undefined;
        this.startAllowed = false;
      });
      this.ensurePromise = tracked;
    }
    return this.ensurePromise;
  }

  /**
   * 已获准执行的重启取代旧的 bringUp：摘下引用并中止它自己的内部等待，避免恢复轮
   * 复用已经取消的旧 promise。旧轮 finalizer 靠 promise 身份比较，不会清掉新的轮次。
   */
  private retirePendingEnsure(): void {
    if (!this.ensurePromise) return;
    this.ensurePromise = undefined;
    this.startAllowed = false;
    this.internalWait?.abort();
  }

  /**
   * **目标切走（内部 → 外部）：把本窗口与内部守护进程之间的一切收掉。**
   *
   * 2026-09-19 修（用户实测）：从前换目标只换"**决策**"，不换"手里握着的东西"——
   * 那条常驻 socket 照旧开着，于是"切到外部了却还在跟内部守护进程打交道"：
   *
   * 1. **守护进程仍把本窗口算作"还有人在用"**：它的空闲判据就是"socket 上还有没有活连接"，
   *    于是它（因为还有连接而）自动拉起来的那个 dsh **永远不退场**——用户报的
   *    "切到外部之后，守护进程自动重启的内部 DSH 一直存在"就是这条；
   * 2. 它继续往这条连接推 `state`，`onStatePush` 把 `status` 改回内部那一套，
   *    而诊断命令读的正是这几项——用户看到的是"连着外部、诊断里写着内部地址与内部进程"。
   *
   * 断开**不碰任何进程**：内部后台退不退场是守护进程自己的裁决（没人连着 → 空闲阈值后
   * 连 dsh 一起收场），这正是"换到外部之后内部该消失"的正确路径；别的窗口还连着时它
   * 当然继续服务——那时它本来就该在。
   *
   * `status.info` 一并作废：它是"内部那一套就绪"的记忆，留着会让诊断与 `serverUrl`
   * 继续报内部地址（与上面第 2 条是同一个症状的两条来路）。
   *
   * **本方法是"收连接"这件事的唯一落点**（`stop()` 与旧入口 `detachInternal` 都调它，见文件头
   * 「停止入口收敛」）。`detail` 开放成参数只为一件事：旧 `stopAndExit()` 那一档报的是
   * `stopped by user`，别的档报 `internal detached`——两者的**可见性**相同（都不带 `@`、
   * 都不进连接条：`ChatController.onServerStatus` 只在 `failed` 与 `@` 开头的 `starting` 里读它），
   * 保留它们只是为了不给"排查时读日志/诊断"添堵。
   */
  private detachConnection(reason: string, detail = "internal detached"): void {
    this.stateLog.clear("socket-connect");
    const connection = this.connection;
    const held = connection !== undefined || this.state !== undefined;
    const cleared = this.clearControlConnection(connection);
    this.connectionEpoch += 1;
    this.state = undefined;
    this.launched = false;
    this.clientCount = 1;
    this.activeDirectory = undefined;
    this.activeGroup = undefined;
    if (this.applied?.target === "internal") this.applied = undefined;
    // 只作废**内部那一套**的就绪信息（`self` / `peer`）：这里是"收掉内部连接"的落点，
    // 而 `status.info` 可能放着**别的轴**那一份——外部（`external`）与桌面端（`desktop`）
    // 的地址都不是"内部那一套的记忆"，作废它们等于把另外两条轴的结论一起抹掉。
    //
    // 桌面端那一份尤其要紧：目标不是内部时这道兜底**每 5 秒**跑一次，而界面那颗「打开」
    // 按钮的判据（`ChatController.desktopConnected`）读的正是 `status.info.ownership`，
    // 必须原样留着。清状态本身不发帧，界面要等下一次整份快照（切会话就是最常发生的
    // 那一次）才读得到它——一次误清就足以让那颗按钮退回"在浏览器中打开"。
    if (this.status.info && (this.status.info.ownership === "self" || this.status.info.ownership === "peer")) {
      // 我们主动断开（换目标 / 交还占用）：这不是"后台没了"，别让控制器当终结收尾
      this.setStatus({ state: "stopped", detail, cause: "gone" });
    }
    if (held) {
      this.options.log(
        `[supervisor] ${reason}：已断开与守护进程的连接（内部后台交回守护进程按"有没有人用"自己裁决）`,
      );
    }
    if (cleared) this.notifyControlConnection();
  }

  /**
   * 旧接口名（**薄壳**）：与 `stop()` 三个 flag 全 `false` 那一档是同一件事，只是 `reason`
   * 由调用点给（新入口的签名按定稿只有三个 flag，放不进这个诊断用的字符串）。
   */
  private detachInternal(reason: string): void {
    this.detachConnection(reason);
  }

  /**
   * 用户点了「停止连接」：本窗口**不再占用**内部后台。
   *
   * 收掉与守护进程的连接，并让心跳**不许**再把它接回来（`detachedByUser`）。两条都必要：
   * 只断不挡的话，5 秒后的心跳会发现"会合文件里那套还活着"并立刻重新接上——用户看到的
   * 是"点了停止，过一会儿又连上了"；只挡不断的话，守护进程仍把本窗口算作"还有人在用"，
   * 内部 dsh 就永远不按空闲退场（用户 2026-09-19 口径：不连就不占用）。
   *
   * **不碰任何进程**：内部后台退不退场是守护进程自己的裁决（没有别的窗口连着 → 空闲阈值后
   * 连 dsh 一起收场）；别的窗口还在用，它就继续服务——那正是正确结果。
   *
   * 用户随后的显式动作（发消息 / 点连接按钮 / 重启 / 激活期选路）经 `bringUp` 清掉这个
   * 标记，重新接上；「连接内部 DSH」本身也允许拉起一套（2026-09-19 起两个内部按钮同一套
   * 逻辑），所以守护进程已经空闲退场时点它，同样会把这一套重新起起来。
   *
   * **薄壳**：本体就是 `stop({ release: true })`——"置闸 + 收连接"这两件事由那一个入口按
   * flag 组合做（见文件头「停止入口收敛」）。
   */
  releaseInternal(): void {
    void this.stop({ release: true });
  }

  // ---------- 等待的中断（用户按钮） ----------

  /** 登记一轮等待，返回它的中断器（可以同时有多轮，见 `waits` 字段注释）。 */
  private beginWait(): AbortController {
    const controller = new AbortController();
    this.waits.add(controller);
    return controller;
  }

  private endWait(controller: AbortController): void {
    this.waits.delete(controller);
  }

  /**
   * 让**所有在途的等待**立刻让位（底层小函数：`cancelWaiting`、`stop()`、`dispose()` 共用）。
   *
   * **不碰任何进程**（本文件那条纪律）：守护进程与 dsh 的生死照旧归 supervisor。
   * 界面侧把这件事当"用户叫停"，不当失败（见 `WaitCancelledError`）。
   */
  private abortWaits(): void {
    const live = [...this.waits];
    this.waits.clear();
    for (const controller of live) controller.abort();
  }

  /**
   * 用户点了「停止连接」/「停止服务器」：让**所有在途的等待**立刻让位。
   *
   * **薄壳**：本体是 `stop({ cancelWait: true })`——那一档只中止等待、**不收连接**
   * （理由见 `StopOptions.cancelWait` 的注释）。
   */
  cancelWaiting(): void {
    void this.stop({ cancelWait: true });
  }

  private async bringUp(): Promise<ServerInfo> {
    // **不重置 `disposed`**（2026-09-17 修）：从前这里写的是 `this.disposed = false`，
    // 于是"窗口已经 dispose、但有一轮心跳正卡在 await 里"时，那一轮会把管理器**复活**
    // ——重开 supervisor 长连接、重挂 5 秒心跳，还会让后台因为"还有人在用"而不按空闲退场。
    // dispose 是单向的：复活只能由新建一个管理器来做。
    if (this.disposed) throw new WaitCancelledError();
    this.stoppedByUser = false;
    this.stoppedGeneration = undefined;
    // 走到这里 = 有人**显式**要这套后台了（点连接按钮 / 发消息 / 重启 / 激活期选路）：
    // 「停止连接」那道闸随之撤销（见 `detachedByUser`）
    this.detachedByUser = false;
    // 下一次内部启动用哪一组：旧组仍有活后台时继续用它（配置改 command 不打断、不切换）；
    // 旧组已消失 / 正在退场而配置已换组时，改用新配置组。
    const configuredDirectory = this.configuredDirectory;
    let directory = configuredDirectory;
    let group = this.configuredGroup;
    if (this.activeDirectory && this.activeDirectory !== configuredDirectory) {
      const activeDirectory = this.activeDirectory;
      const activeState = readState(activeDirectory);
      // 旧组必须仍有**活着且未退场**的守护进程才继续接入；只有残留会合文件不算。
      // 身份查询是异步的，返回后取消 / 释放 / 换代就按当前配置处理，绝不把迟到结果当活后台。
      const activeAlive =
        activeState !== undefined && !activeState.stopping && (await this.supervisorAlive(activeState, activeDirectory));
      if (this.disposed || this.detachedByUser || this.target !== "internal") throw new WaitCancelledError();
      if (activeState && activeAlive) {
        directory = activeDirectory;
        group = this.activeGroup ?? group;
      } else {
        this.activeDirectory = undefined;
        this.activeGroup = undefined;
      }
    }
    this.activeDirectory = directory;
    this.activeGroup = group;
    this.applied = undefined;
    // 新配置的目录可能已有上一代残留的 idle 旁路；先按当前值覆盖，免得旧文件盖过本次初值。
    this.syncIdleOverride(directory);
    this.setStatus({ state: "starting" });
    const wait = this.beginWait();
    this.internalWait = wait;
    try {
      return await this.bringUpWith(wait.signal, directory, group);
    } finally {
      if (this.internalWait === wait) this.internalWait = undefined;
      this.endWait(wait);
    }
  }

  /**
   * `bringUp` 的本体：等待一律走 `signal`（用户按钮可中断），
   * **没有任何时长判据**（超时不再改写状态）。
   */
  private async bringUpWith(signal: AbortSignal, directory: string, group: string): Promise<ServerInfo> {
    // ① 守护进程还活着 → **只接入，绝不另起一套**（见文件头的启动决策）
    let existing = readState(directory);
    // 会合文件亲口说"正在退场"：它仍活着、socket 也开着，但 dsh 马上要被带走。等它清完
    // 再判断，**绝不能**把它当成"内部在跑"接上去（那正是"停止内部 DSH 之后新窗口又连回
    // 内部"的另一半）。等不到就如实落按钮态，由下一次心跳 / 用户动作重试。
    if (existing?.stopping) {
      await this.waitForStopping(existing, signal, directory);
      if (signal.aborted) throw new WaitCancelledError();
      existing = readState(directory);
      const stillStopping = existing?.stopping && (await this.supervisorAlive(existing, directory));
      if (signal.aborted) throw new WaitCancelledError();
      if (stillStopping) {
        this.options.log("[supervisor] 上一套仍在退场，本次不接入、也不另起一套");
        this.setStatus({ state: "stopped", detail: "previous supervisor stopping", cause: "gone" });
        throw new ServerNotRunningError();
      }
    }
    const existingAlive = existing ? await this.supervisorAlive(existing, directory) : false;
    if (signal.aborted) throw new WaitCancelledError();
    if (existing && existingAlive) {
      this.launched = false;
      this.state = existing;
      // 先连上它的 socket 再谈别的：连接本身就是"我在用"，守护进程据此会把
      // 崩掉的 dsh 重新拉起（它只在有活连接时才重起 dsh）
      if (!this.connection?.connected) await this.connect(existing, signal, directory, group);
      if (signal.aborted) throw new WaitCancelledError();
      const ready = existing.baseUrl && existing.token && (await this.usable(existing, directory));
      if (signal.aborted) throw new WaitCancelledError();
      if (ready) {
        this.syncIdleOverride(directory);
        return this.publishReady(existing, signal, directory, group);
      }
      // 它正在拉起（或刚被我们唤醒）→ 等它写出一份可用状态。
      // **等多久不由时钟决定**：一直等到就绪，或用户点「停止连接」（用户 2026-09-14 口径）。
      const state = await waitForReadyState({
        group,
        signal,
        usable: (candidate) => this.usable(candidate, directory),
        onTick: (tick) => {
          if (tick) {
            this.state = tick;
            this.setStatus({ state: "starting", detail: tick.starting ? "starting server" : undefined });
          }
        },
      });
      if (signal.aborted) throw new WaitCancelledError();
      if (!state) throw this.startFailure(state);
      this.syncIdleOverride(directory);
      return this.publishReady(state, signal, directory, group);
    }

    // ①' 会合文件在、但守护进程已死：崩溃残留（留给下一次决策，顺带记一条日志）
    if (existing) {
      this.options.log(`[supervisor] 会合文件指向的 supervisor（pid=${existing.supervisorPid}）已不在，重新起一套`);
    }

    // 旧组在等待 / 身份核对期间退出时，bringUp 选中的目录可能已不是当前配置组。
    // **绝不能在旧目录下用当前配置的新 command 启动**（那会让目录分组与启动参数不一致，
    // 还会把新命令冒充成旧组的重启结果）；改按当前配置组重走一次决策。
    if (directory !== this.configuredDirectory || group !== this.configuredGroup) {
      const configuredDirectory = this.configuredDirectory;
      const configuredGroup = this.configuredGroup;
      this.activeDirectory = configuredDirectory;
      this.activeGroup = configuredGroup;
      this.options.log("[supervisor] 旧组已无活后台，本次按当前配置组启动");
      return await this.bringUpWith(signal, configuredDirectory, configuredGroup);
    }

    // ② 守护进程不在：**只有拿到许可**才拉一套
    if (!this.startAllowed) {
      this.options.log("[supervisor] 后台没有在跑，且本次调用不允许启动（dshChat.autoConnect 关掉时只显示按钮）");
      // `gone`：这一次调用（自动路径只许接上）没接成，不代表后台终结——别让控制器收掉重连意图
      this.setStatus({ state: "stopped", detail: "server not running", cause: "gone" });
      throw new ServerNotRunningError();
    }

    // 启动前用当前配置覆盖目录里可能残留的上一代 idle 旁路：否则 supervisor 主循环
    // 优先读旧文件，会盖过本次 spawn 传入的新初值（热读只认当前期望值）。
    this.syncIdleOverride(directory);
    const ensured = await ensureSupervisor({
      group,
      command: this.settings.command,
      idleSec: clampIdleSec(this.settings.idleSec),
      launcher: this.launcher,
      log: this.options.log,
      exists: (state) => this.existsForStartup(state, directory),
      signal,
    });
    if (signal.aborted) throw new WaitCancelledError();
    if (ensured.error) {
      // 走 `@serverSpawnFailed` 标记而不是直接写文案：这条详情既进连接条（界面词典
      // 按 `dshChat.language` 翻），也会经 `resolveForVsCode` 进 VS Code 原生通知
      // （按 VS Code 自己的语言翻）——直接拼中文的话英文用户看到的是中文。
      const detail = `@serverSpawnFailed:${ensured.error}`;
      this.setStatus({ state: "failed", detail });
      throw new Error(detail);
    }
    this.syncIdleOverride(directory);
    this.launched = ensured.launched;
    // 已经就绪的话直接用；否则等（supervisor 正在起 dsh）。
    // **退场中的状态不算就绪**：`existsForStartup` 会把它当作"存在"返回（避免另起一套），
    // 但这里必须把它交给就绪等待重新判断，而不是直接 `publishReady`。
    let state = ensured.state && ensured.state.baseUrl && ensured.state.stopping !== true ? ensured.state : undefined;
    if (!state) {
      state = await waitForReadyState({
        group,
        signal,
        usable: (candidate) => this.usable(candidate, directory),
        onTick: (tick) => {
          if (tick) {
            this.state = tick;
            this.setStatus({ state: "starting", detail: tick.starting ? "starting server" : undefined });
          }
        },
      });
    }
    if (signal.aborted) throw new WaitCancelledError();
    if (!state) throw this.startFailure(state);
    return this.publishReady(state, signal, directory, group);
  }

  /**
   * 一份状态可用时收尾：记下来、报就绪、建立/恢复长连接。
   *
   * 缺地址或令牌时按"还没就绪"抛错——错误详情里会写清**到底缺哪一样**
   * （否则只剩一条没头没脑的失败，排查时完全看不出方向）。多窗口接入靠的就是
   * 会合文件里那份令牌：`token` 是 supervisor 写进去的、跨窗口共用的唯一凭据。
   */
  private async publishReady(
    state: SupervisorState,
    signal: AbortSignal,
    directory: string,
    group: string,
  ): Promise<ServerInfo> {
    if (signal.aborted) throw new WaitCancelledError();
    // 防御：等待与推送都已排除退场状态；万一调用点仍递来一份退场状态，宁可如实报不可用，
    // 也不能把"正在被杀的后台"发布成就绪（同一条纪律见 `usable` 的 stopping 判据）。
    if (state.stopping === true) {
      this.options.log("[supervisor] 会合状态显示正在退场，本次不发布就绪");
      this.setStatus({ state: "stopped", detail: "previous supervisor stopping", cause: "gone" });
      throw new ServerNotRunningError();
    }
    if (!state.baseUrl || !state.token) throw this.startFailure(state);
    const info: ServerInfo = {
      baseUrl: state.baseUrl,
      token: state.token,
      owned: this.launched,
      ownership: this.launched ? "self" : "peer",
    };
    // **始终建立/恢复长连接**（哪怕这一套早就在跑）：`ensure()` 会在"地址还在、但连接没了"
    // 时被再次调用（restart、连接断开、命令手动连），此时跳过 connect() 就会留下
    // "状态 ready、其实没连着"的假象（实测：restart 之后本窗口再也收不到状态推送）。
    if (!this.connection?.connected) await this.connect(state, signal, directory, group);
    if (signal.aborted) throw new WaitCancelledError();
    this.activeDirectory = directory;
    this.activeGroup = group;
    this.state = state;
    this.adopted.group = group;
    this.applied = this.appliedSnapshot("internal", state.baseUrl, { group });
    this.setStatus({ state: "ready", info });
    return info;
  }

  /** 由当前配置与连接实际采用的取值组成"已采用配置"快照。 */
  private appliedSnapshot(
    target: AppliedServiceSettings["target"],
    baseUrl: string,
    extra: { group?: string; executable?: string } = {},
  ): AppliedServiceSettings {
    return {
      target,
      baseUrl,
      group: extra.group,
      executable: extra.executable,
      internalCaFile: this.internalCaFile,
      externalCaFile: this.externalCaFile,
      trustSystemCertificates: this.trustSystemCertificates,
    };
  }

  /** 启动/等待失败时的错误（详情含"缺哪一样"、遗留锁提示与日志尾部）。 */
  private startFailure(state: SupervisorState | undefined): Error {
    const tail = this.logTail();
    const detail = [
      "@serverNotReady",
      `detail: state=${state ? `url=${state.baseUrl ?? "无"} token=${state.token ? "有" : "无"} starting=${state.starting}` : "（会合文件不存在）"}`,
      this.staleLockHint(),
      tail && `@serverLogTail:${tail}`,
    ]
      .filter(Boolean)
      .join("\n");
    this.setStatus({ state: "failed", detail });
    return new Error(detail);
  }

  /**
   * PID 存活不等于 supervisor 仍在：陈旧会合文件可能指向已经复用给其他程序的 PID。
   * 已连接的同代管道是肯定证据；否则异步核对启动脚本与会合目录。
   * 同代查询合并并短暂缓存，避免就绪轮询反复启动进程查询；查不到身份时保守复用。
   */
  private async supervisorAlive(
    state: SupervisorState,
    directory: string = this.currentDirectory,
    force = false,
  ): Promise<boolean> {
    if (!isProcessAlive(state.supervisorPid)) return false;
    const generation = generationOf(state);
    if (!force && this.connection?.connected && this.connectionGeneration === generation) return true;
    return (await this.inspectSupervisor(state, directory, force)).alive;
  }

  private async inspectSupervisor(
    state: SupervisorState,
    directory: string = this.currentDirectory,
    force = false,
  ): Promise<SupervisorIdentity> {
    const generation = generationOf(state);
    const cached = this.supervisorIdentity;
    if (cached?.generation === generation && cached.directory === directory) {
      // 在途查询总是合并；完成后的 5 秒结论普通调用复用，force 绕过以取得当前进程树证据。
      if (cached.until === Number.POSITIVE_INFINITY || (!force && cached.until > Date.now())) {
        return cached.result;
      }
    }
    const result = (async () => {
      try {
        const parents = new Map<number, number>();
        const commands = await (this.options.supervisorCommandLines ?? fetchCommandLines)(parents);
        const command = commands?.get(state.supervisorPid);
        // 无权限、查询失败或进程恰好退出：没有肯定的身份不符证据，不能另起第二套。
        if (!command) return { alive: isProcessAlive(state.supervisorPid) };
        // 启动器固定传 script、directory、command-b64；同时认脚本与会合目录，避免 PID
        // 被浏览器、普通 Node 或另一组 supervisor 复用。查询结果从不进入日志（可能含凭据）。
        const normalize = (text: string) => {
          const value = text.replace(/["']/gu, "").replace(/\\/gu, "/");
          return process.platform === "win32" ? value.toLowerCase() : value;
        };
        const text = normalize(command);
        const verified = /(?:^|[\s/])supervisor\.js\s/u.test(text) &&
        text.includes(`--directory ${normalize(directory)} --command-b64 `);
        return { alive: verified, parents: verified ? parents : undefined };
      } catch {
        return { alive: isProcessAlive(state.supervisorPid) };
      }
    })();
    const entry = { generation, directory, until: Number.POSITIVE_INFINITY, result };
    this.supervisorIdentity = entry;
    void result.then(() => { entry.until = Date.now() + 5_000; });
    return result;
  }

  /** serverPid 是启动 shell，实际监听者可能是其后代。TCP 可达或 PID 存活本身均不足以认领。 */
  private async managesListener(
    state: SupervisorState,
    endpoint: ListenRow,
    directory: string = this.currentDirectory,
    force = false,
  ): Promise<boolean> {
    const { serverPid, supervisorPid } = state;
    if (!serverPid) return false;
    const { parents } = await this.inspectSupervisor(state, directory, force);
    if (parents?.get(serverPid) !== supervisorPid) return false;
    const children = new Map<number, number[]>();
    for (const [pid, parent] of parents) {
      const siblings = children.get(parent) ?? [];
      siblings.push(pid);
      children.set(parent, siblings);
    }
    const tree = new Set([serverPid]);
    for (const pid of tree) {
      for (const child of children.get(pid) ?? []) tree.add(child);
    }
    const rows = await (this.options.supervisorListenPorts ?? fetchListenPorts)([...tree]);
    if (!rows?.some((row) => matchesListenerAddress(row, endpoint))) return false;
    // 查询期间可能已经重启、换代或进入退场。旧进程树不能给新会合记录背书。
    const current = readState(directory);
    return !!current && !current.starting && !current.stopping && generationOf(current) === generationOf(state) &&
      current.serverPid === serverPid && current.baseUrl === state.baseUrl && isProcessAlive(supervisorPid) && isProcessAlive(serverPid) &&
      isProcessAlive(current.serverPid ?? 0);
  }

  /**
   * 会合状态可就绪的条件：未退场、supervisor 身份仍有效、地址可达（或仍在启动）。
   * 轮询判据不向外抛异常；缺少就绪证据时继续等待，而不是伪装成启动失败。
   */
  private async usable(state: SupervisorState, directory: string = this.currentDirectory): Promise<boolean> {
    try {
      if (state.stopping === true) return false;
      if (!(await this.supervisorAlive(state, directory))) return false;
      if (!state.baseUrl) return state.starting; // 正在启动：算"可用"，交给等待逻辑
      return await this.tcpReachable(state.baseUrl);
    } catch {
      return false;
    }
  }

  /**
   * `ensureSupervisor` 的**启动存在性**判据：这一套还在不在，要不要因此放弃 spawn。
   *
   * 与 `usable` 分开：退场中的守护进程仍然存在，必须等它收尾或换代，**绝不能**因为它
   * 已经不可就绪就另起第二套（那会在旧进程还没杀完时抢端口/抢会合文件）。非退场状态
   * 沿用原来的复用口径，避免把"进程活着但 DSH 暂不可达"的行为一起改掉。
   */
  private async existsForStartup(state: SupervisorState, directory: string = this.currentDirectory): Promise<boolean> {
    if (state.stopping === true) {
      try {
        return await this.supervisorAlive(state, directory);
      } catch {
        return false;
      }
    }
    return this.usable(state, directory);
  }

  /**
   * 等一份"正在退场"的会合状态清干净（或被别的世代顶替）。
   *
   * `shutdown` 先落 `stopping` 再杀 dsh 的进程树，实测这一段约 2 秒，最坏受 taskkill/netstat
   * 的 15 秒超时约束。这里给 30 秒上限只是**本次调用的**判断上限，不是"后台的死期"：
   * 等不到就退还按钮态，让用户 / 下一次心跳再来，绝不会因为等不及就去起第二套。
   */
  private async waitForStopping(state: SupervisorState, signal: AbortSignal, directory: string = this.currentDirectory): Promise<void> {
    const generation = generationOf(state);
    this.options.log("[supervisor] 会合文件显示上一套正在退场，等它清完再判断");
    const deadline = Date.now() + 30_000;
    while (!signal.aborted && Date.now() < deadline) {
      const next = readState(directory);
      if (!next || generationOf(next) !== generation) return;
      if (!(await this.supervisorAlive(state, directory))) return;
      await delay(200, undefined, { signal }).catch(() => undefined);
    }
    if (!signal.aborted) this.options.log("[supervisor] 上一套退场超过 30 秒仍未清干净，本次不再等");
  }

  /**
   * 连上 supervisor 的 socket 并保持长连接。
   *
   * 连接本身就是"我在用"——断开即表示本窗口不再使用；**不杀任何东西**。
   * 断开后按 `HEARTBEAT_MS` 的节拍尝试重连（后台可能被重启成新地址）。
   */
  private async connect(
    state: SupervisorState,
    signal?: AbortSignal,
    directory: string = this.activeDirectory ?? this.configuredDirectory,
    group: string = this.activeGroup ?? this.configuredGroup,
  ): Promise<void> {
    if (signal?.aborted || this.disposed || this.target !== "internal" || this.detachedByUser) return;
    // 新一轮连接开始：更早发起但更晚返回的 open 完成时不得覆盖它，也不得泄漏 socket。
    const epoch = ++this.connectionEpoch;
    const previous = this.connection;
    if (this.clearControlConnection(previous)) this.notifyControlConnection();
    const connection = new SupervisorConnection(
      state.socket,
      {
        /**
         * **回调只代表"这一条连接"，且只在目标是内部时才算数**（2026-09-19）：
         * 换目标时那条连接已经不该存在（见 `detachInternal`），但收尾帧可能正好在
         * 断开过程中到达——它若照旧写状态，界面就会从"连着外部"被推回
         * "内部后台退场/换地址"，看起来又像在跟内部守护进程打交道。
         */
        onState: (next, clients) => {
          if (this.target !== "internal" || this.connection !== connection) return;
          this.onStatePush(next, clients);
        },
        onGoodbye: (reason) => {
          this.options.log(`[supervisor] supervisor 告别（${reason}）`);
          if (!this.clearControlConnection(connection)) return;
          if (this.target !== "internal") {
            this.notifyControlConnection();
            return;
          }
          if (reason === "stop" || reason === "idle") {
            this.activeDirectory = undefined;
            this.activeGroup = undefined;
            if (this.applied?.target === "internal") this.applied = undefined;
          }
          // `reason` 本身就是那一档：stop / idle 是终结，replaced 只是被顶掉
          this.setStatus({ state: "stopped", detail: `supervisor ${reason}`, cause: reason });
          this.notifyControlConnection();
        },
        onClosed: (reason) => {
          this.options.log(`[supervisor] 与 supervisor 的连接断开：${reason}`);
          if (!this.clearControlConnection(connection)) return;
          this.notifyControlConnection();
        },
        onError: (kind, message) => {
          // 守护进程内部异常：它自己的日志用户在
          // `~/.dsh/dsh-chat-vscode/supervisors/<分组>/supervisor.log`——不翻那个文件就看不见。
          // 这里转发进输出通道「DSH Chat」，用户点连接条的「查看日志」就能看到。
          this.options.log(`[supervisor] 守护进程内部错误（${kind}）：${message}`);
        },
        log: this.options.log,
      },
      { hostId: this.hostId, workspace: this.options.workspace },
    );
    const ok = await connection.open();
    if (!ok) {
      this.stateLog.report(
        "socket-connect",
        "[supervisor] 连不上 supervisor 的 socket，将在心跳里重试",
      );
      return;
    }
    this.stateLog.clear("socket-connect");
    // 异步连接返回时，这一轮可能已取消、退出、交还占用或切换目标。迟到连接必须自行关闭，
    // 不能再挂回管理器，否则后台会误以为本窗口仍在使用它；也不能泄漏或发连接变化通知。
    if (
      epoch !== this.connectionEpoch ||
      signal?.aborted ||
      this.disposed ||
      this.target !== "internal" ||
      this.detachedByUser ||
      this.connection?.connected
    ) {
      connection.close();
      return;
    }
    this.connection = connection;
    // 这条连接接入的是哪一代：停止记账必须把停止请求绑到**这个发送对象**，
    // 不能被随后读磁盘的 `this.state` 覆写（见字段注释）。
    this.connectionGeneration = generationOf(state);
    this.connectionDirectory = directory;
    this.connectionGroup = group;
    // 已经接入这一组：新命令对应的组实际被使用，待生效的命令基准跟着这组走。
    this.adopted.group = group;
    this.syncIdleOverride(directory);
    this.startHeartbeat();
    this.notifyControlConnection();
  }

  private onStatePush(next: SupervisorState | null, clients?: number): void {
    if (!next) return;
    const previous = this.state;
    this.state = next;
    if (this.connectionDirectory) {
      this.activeDirectory = this.connectionDirectory;
      this.activeGroup = this.connectionGroup ?? this.activeGroup;
    }
    // 同一这条活连接收到的推送就是它的世代；连接身份由 `onState` 回调先核对过。
    this.connectionGeneration = generationOf(next);
    if (typeof clients === "number" && clients > 0) {
      if (clients !== this.clientCount) {
        this.options.log(`[supervisor] 在用的窗口数：${this.clientCount} → ${clients}`);
      }
      this.clientCount = clients;
    }
    // 退场中的状态可能仍带地址/令牌、端口也还能连，但它不是可用后台：不发布 ready。
    // 真正的终结由随后的 goodbye(stop/idle) 报；这里不另造生命周期判断。
    if (next.stopping === true) {
      this.options.log("[supervisor] 收到退场中的状态推送，不发布就绪");
      return;
    }
    const changed = !previous || previous.baseUrl !== next.baseUrl || previous.serverPid !== next.serverPid;
    if (next.baseUrl && next.token) {
      const info: ServerInfo = {
        baseUrl: next.baseUrl,
        token: next.token,
        owned: this.launched,
        ownership: this.launched ? "self" : "peer",
      };
      // 同一端点、同一后台世代重复推送状态帧只是保活/附带信息变化，不是重新建立连接：
      // 保留已采用配置快照。只有首次发布、端点或后台进程确实换了才按当前配置重记。
      const applied =
        !changed && this.applied?.target === "internal" && this.applied.baseUrl === next.baseUrl
          ? this.applied
          : undefined;
      if (!applied) {
        this.applied = this.appliedSnapshot("internal", next.baseUrl, {
          group: this.activeGroup ?? this.configuredGroup,
        });
      }
      if (changed) {
        this.options.log(`[supervisor] 后台就绪：${next.baseUrl}`);
        this.setStatus({ state: "ready", info });
      } else if (this.status.state !== "ready") {
        this.setStatus({ state: "ready", info });
      }
    } else if (next.starting) {
      this.setStatus({ state: "starting", detail: "starting server" });
    }
  }

  /**
   * 心跳：只做"连接还在吗"与"接上已经在跑的那一套"。
   *
   * **不做**旧实现那套"判还有没有别的窗口、决定要不要杀"——那件事已经由 supervisor
   * 按连接数自己裁决了。也**不做**"后台不在了就自己拉一套"（任何开关下都不做）：
   * 自动连接只在扩展启动时做一次，之后要连、要起都等用户动作（见 `ChatController.autoConnect`）。
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.heartbeatTick();
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private async heartbeatTick(): Promise<void> {
    if (this.disposed) return;
    // 让控制器做它那侧的体检（连接存活 / 跟随换了地址的后台 / 该不该继续重连）
    try {
      this.heartbeatHook?.();
      this.stateLog.clear("heartbeat-hook");
    } catch (error) {
      this.stateLog.report(
        "heartbeat-hook",
        `[supervisor] 心跳自检失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    // 目标不是内部（外部 / 桌面端，或还没定过）→ **一个手指头都不碰 supervisor**：
    // "要不要重试外部"是控制器那侧按粘性目标决定的（本文件只有内部那套的运维知识）。
    // 而且手里**一条内部连接都不该留**（见 `detachInternal`）——这条是兜底：换目标的
    // 入口已经会断开，但"还没连上那一轮"、`dshChat.autoConnect` 关掉这类路径也可能留下
    // 一条陈旧的连接，而它只要在，守护进程就会一直把 dsh 拎着不放。
    //
    // **这一道必须排在 `connection.connected` 之前**（踩过）：留着一条"连着"的内部
    // socket 而目标已经是外部，恰恰就是本次要修的那个状态——排在后面等于兜底永远不生效。
    if (this.target !== "internal") {
      this.detachInternal("当前目标不是内部");
      return;
    }
    // 用户点过「停止连接」：**连"接上已经在跑的那一套"都不做**（见 `detachedByUser`）。
    // 这一道同样必须排在下面那句 `connection.connected` 之前——它管的是"要不要重新连"，
    // 排在后面就等于用户叫停完 5 秒又被接回去。
    if (this.detachedByUser) return;
    if (this.connection?.connected) return;
    // 连接没了：先看会合文件里那一套还在不在；在就接上（连接本身就是"我在用"）
    const directory = this.activeDirectory ?? this.configuredDirectory;
    const group = this.activeGroup ?? this.configuredGroup;
    const state = readState(directory);
    // 正在退场：socket 可能还开着，但它的 dsh 正在被杀。接上去只会把"还有人在用"
    // 重新写回去，甚至让空闲退场等不到 `clients.size === 0` 的完整窗口。
    if (state?.stopping) return;
    const alive = state ? await this.supervisorAlive(state, directory) : false;
    // 身份查询期间可能已经切换目标、交还占用或换代，迟到结果不能恢复旧连接或覆盖状态。
    if (this.disposed || this.target !== "internal" || this.detachedByUser || this.connection?.connected) return;
    const latest = readState(directory);
    if (latest?.stopping || (latest ? generationOf(latest) : undefined) !== (state ? generationOf(state) : undefined)) return;
    if (state && alive) {
      // 用户刚要求停的就是这一代：请求可能丢、也可能还在收尾，**不许**把它接回来。
      // 这一道让空闲退场成为真正的兜底；换了一代（别的窗口重新拉起）才继续往下接。
      if (this.stoppedByUser && this.stoppedGeneration !== undefined && generationOf(state) === this.stoppedGeneration) {
        return;
      }
      this.activeDirectory = directory;
      this.activeGroup = group;
      this.state = state;
      await this.connect(state, undefined, directory, group);
      return;
    }
    // 旧组已没有活后台：忘掉它，之后探测 / 显式启动按最新配置组判断；不在这里自动改接新组。
    if (this.activeDirectory === directory) {
      this.activeDirectory = undefined;
      this.activeGroup = undefined;
    }
    // 守护进程不在了（会合文件读不到、或进程已经退了）：**永远不自己拉一套**。
    //
    // 这里曾经按 `canStart()` 去 `ensure({ start: true })`——那正是"别的窗口停掉内部 DSH
    // 之后，这个窗口 5 秒后又拉起一套"的来路。自动连接只在扩展启动时做一次（见
    // `ChatController.autoConnect`），之后要连、要起都等用户动作。
    //
    // 状态落成 `stopped` 且 `cause: "gone"`：这是**一般失联**，不等于"这一套终结了"
    // （守护进程可能只是正在换代）。控制器据此仍按原目标接着重连，绝不重新选路。
    //
    // 正在 bring-up（`ensurePromise` 在飞）时一个字都不改状态：那一趟自己会写。
    if (this.ensurePromise) return;
    if (this.status.state !== "stopped") {
      this.options.log(
        this.stoppedByUser
          ? "[supervisor] 用户已停止服务器：不自动拉起（界面给按钮）"
          : "[supervisor] 守护进程不在了；不自动拉起（界面给按钮）",
      );
      // `gone`：此刻读不到会合状态而已，守护进程可能只是正在换代/重启——不当作终结信号
      if (this.applied?.target === "internal") this.applied = undefined;
      this.setStatus({ state: "stopped", detail: "server not running", cause: "gone" });
    }
  }

  // ---------- 用户命令 ----------

  /**
   * 「重启服务器」：把请求交给 supervisor（它杀掉 dsh 再拉起一个），并等新地址。
   *
   * 与旧实现的关键差别：旧的是扩展自己 `taskkill` + 自己起进程；现在是**请求**，
   * 由唯一持有者执行。代价是其余窗口会短暂断连（它们的心跳会发现新地址并重连）。
   *
   * 只允许走本窗口**已有的内部活控制连接**：没有这条连接就直接拒绝，不临时接入、不在
   * 这里 ensure 拉起一套、不改粘性目标，也不碰外部连接与在途等待。控制器先用
   * `snapshot().connected` 判可否提供入口；旧调用 `restart({ target: "internal" })` 仍兼容，
   * 但无连接时同样拒绝。
   */
  async restart(options: { target?: DshTarget } = {}): Promise<ServerInfo> {
    // 显式传入的目标只能用来核对，不得借重启切换当前目标。
    if (this.target !== "internal" || (options.target !== undefined && options.target !== this.target)) {
      this.options.log("[supervisor] 当前目标不是内部 DSH，「重启」不适用（外部服务器不归本扩展管）");
      throw new Error("restart is only available for the internal DSH");
    }
    const connection = this.connection?.connected === true ? this.connection : undefined;
    if (!connection) {
      this.options.log("[supervisor] 重启请求：本窗口没有内部活控制连接，拒绝（不临时接入、不改目标）");
      throw new Error("restart requires a live internal supervisor connection");
    }
    // 保存重启前的进程号、非空启动令牌与地址，避免把尚未刷新的旧就绪误认成新代。
    // 令牌只用于本地比较，不进入日志或错误详情。
    // 重启只作用于这条活连接当初接入的那一组；配置改 command 后不转向新组、不碰新组。
    const directory = this.connectionDirectory ?? this.activeDirectory ?? this.configuredDirectory;
    const group = this.connectionGroup ?? this.activeGroup ?? this.configuredGroup;
    const before = readState(directory) ?? this.state;
    const previousPid = before?.serverPid;
    const previousToken = before?.token;
    const previousBaseUrl = before?.baseUrl;
    this.options.log("[supervisor] 重启请求：交给 supervisor 执行");
    if (!connection.control("restart")) throw new WaitCancelledError();
    this.retirePendingEnsure();
    this.setStatus({ state: "starting", detail: "restarting server" });
    // **刻意不断开这条连接**（踩过）：断开会立刻变成"0 个窗口在用"——`--idle-sec` 一过
    // supervisor 就自己退场，而重起 dsh 要 5~8 秒，于是它会在半路把自己收走
    // （实测：会合文件被删、新地址只出现在日志里）。连接本身也是"我还在用"的凭据。
    //
    // 等新地址**同样没有时长上限**（用户 2026-09-14 口径）：等到就绪，或用户点
    // 「停止连接」——时钟不替用户判定"重起失败了"。
    const wait = this.beginWait();
    const signal = wait.signal;
    try {
      // 必须先看到 supervisor 把"连接信息清空（正在重起）"写出来，才认后面那个新地址。
      // 否则会在它还没开始重起时读到**旧的**那一份（时间上完全可能：控制消息才刚发出去），
      // 于是"重启完成"返回的其实是旧后台（实测偶发，表现为令牌没变、地址照旧）。
      let sawReset = false;
      // 等待期间用户叫停、释放占用、切换目标或窗口退出，都不能在异步探测返回后由
      // `ensure({start:true})` 把内部后台重新拉起来。
      const cancelled = () =>
        signal.aborted || this.disposed || this.target !== "internal" || this.detachedByUser;
      while (!cancelled()) {
        await delay(500, undefined, { signal }).catch(() => undefined);
        if (cancelled()) break;
        const state = readState(directory);
        if (!state?.baseUrl) {
          sawReset = true;
          continue;
        }
        if (state.starting) continue;
        // Windows 会复用 PID，dsh 也可能换令牌/端口而不经过"清空"那一帧。除了亲眼看过的
        // 清空与进程号变化，前后都非空的启动令牌变化、地址变化同样是明确换代证据。
        // 旧就绪即使仍可应答，也不能仅因它可用就提前返回。
        const replaced =
          sawReset ||
          state.serverPid !== previousPid ||
          (Boolean(previousToken) && Boolean(state.token) && state.token !== previousToken) ||
          (Boolean(previousBaseUrl) && state.baseUrl !== previousBaseUrl);
        if (!replaced) continue;
        const serving = await this.usable(state, directory);
        // `usable` 内部有异步进程查询 / TCP 探测：返回后再核对一次取消与目标，过了这一道
        // 才允许恢复连接。
        if (cancelled()) break;
        if (serving) {
          this.options.log(`[supervisor] 重启完成：${state.baseUrl}（server=${state.serverPid ?? "?"}）`);
          // 等待期间旧连接的状态推送可能又把 cached ready 写回旧端点；先清掉这份就绪，
          // 让下面的恢复真正按新代状态收尾，而不是命中 `ensure()` 的旧 ready 快路径。
          this.state = state;
          this.activeDirectory = directory;
          this.activeGroup = group;
          this.applied = undefined;
          this.setStatus({ state: "starting", detail: "restarting server" });
          return this.ensure({ start: true, target: "internal" });
        }
      }
      this.options.log(
        signal.aborted || this.detachedByUser
          ? "[supervisor] 等新地址被用户中止（「停止连接」）"
          : "[supervisor] 等新地址期间目标已切换或窗口已释放，不再恢复内部连接",
      );
      throw new WaitCancelledError();
    } finally {
      this.endWait(wait);
    }
  }

  // ---------- 停止入口（**唯一一处**） ----------

  /**
   * **收掉 / 停止的唯一入口**（见文件头「停止入口收敛」）。
   *
   * 三个 flag 的语义与"少了它会怎样"都在 `StopOptions` 的注释里；这里只说三件实现上的事：
   *
   * 1. **不给 `options` 时按旧 `stopAndExit()` 走**（`cancelWait + askSupervisor`）。那个名字
   *    今天还有调用点（`scripts/smoke.ts`、若干探针的 `server.stop()`），而它的语义是"请守护进程
   *    连 dsh 一起收场"——新签名把 `options` 设成可选，若把"不给参数"也按三个默认 `false` 解释，
   *    等于把这些调用点请守护进程收场的那一步**静默删掉**。要"只收连接"请显式写 `stop({})`；
   * 2. **「请守护进程收场」只走本窗口已有的内部活控制连接**：没有活连接时如实返回 `false`，
   *    不临时接入、不置 `stoppedByUser` / `stoppedGeneration`、不中止在途等待，也不碰当前
   *    目标、外部连接与状态（旧的分离态临时接入路径已删除）。有活连接时，`stoppedGeneration`
   *    绑定**这条连接自己的世代**（`this.state` 可能已被轮询覆写）；`release` 的闸与
   *    `cancelWait` 的等待中止照旧先落且幂等。`stopPromise` 在飞时同轮连点复用同一结论，
   *    不会重复发帧，也不会用第二次读到的另一代覆盖在途请求的记账。
   * 3. **返回值的语义与旧 `stopAndExit()` 是同一句**："停止请求有没有真的发出去"。不收连接、
   *    没请守护进程收场或没有活控制连接的档没有请求可发，如实给 `false`。
   *
   * **`stop({})`（三个 flag 全 false）在快照上的口径**（这是新 API 的语义，写下来免得靠猜）：
   * 它就是旧 `detachInternal()` 那一档——**收连接，但不置任何闸**（"置闸与杀进程都不做"是那个
   * 方法原本的定义）。于是 `snapshot()` 上是这样一套组合：
   * `connected === false`（手里确实没连接了）、`remembered === false` 且 `generation === undefined`
   * （本窗口不再记着这一套）、但 **`state` 可能仍有值**——`state` 沿用 `peekState()` 的口径，含
   * **磁盘回退**："我交还了占用"不等于"磁盘上没有这一套"（别的窗口还在用、或它刚被交还、还在
   * 空闲窗口里活着，会合文件都还在）。要"我既不占用、也不许心跳接回来"那一档，用
   * `stop({ release: true })`（它置 `detachedByUser`，`peekState()` 才会连同磁盘一起报空）。
   *
   * **不碰任何进程**：`release` / 默认档只关自己的连接；`askSupervisor` 是**请求**，由守护进程
   * 动手（这条纪律见文件头）。
   */
  async stop(options?: StopOptions): Promise<boolean> {
    const resolved: StopOptions = options ?? { cancelWait: true, askSupervisor: true };
    const release = resolved.release === true;
    const askSupervisor = resolved.askSupervisor === true;

    // ① 「停止连接」那道闸：置位并只中止内部启动等待，保持原有语义（不发控制帧、不碰进程）。
    if (release) {
      this.detachedByUser = true;
      this.internalWait?.abort();
    }

    // ② 「请守护进程收场」：唯一会发控制帧的一支，且**只走本窗口已有的内部活控制连接**。
    if (askSupervisor) {
      // 已经被合并：同轮连点复用同一结论；不要改写在途请求的 `stoppedGeneration`。
      // 注意这里必须排在"有没有活连接"之前：第一条 stop 已同步把连接关掉了。
      if (this.stopPromise) return this.stopPromise;
      const connection = this.connection?.connected === true ? this.connection : undefined;
      if (this.target !== "internal" || !connection) {
        // 没有活控制连接：如实拒绝。不临时接入、不切换目标、不取消任何等待、不改状态与闸。
        this.options.log("[supervisor] 「停止内部 DSH」：本窗口没有内部活控制连接，不发送停止请求");
        return false;
      }
      // 取消在途等待，并只按**实际发送对象**的世代记账。
      this.abortWaits();
      this.stoppedByUser = true;
      this.stoppedGeneration = this.connectionGeneration;
      this.stopPromise = this.askSupervisorToStop(connection).finally(() => {
        this.stopPromise = undefined;
      });
      return this.stopPromise;
    }

    // ③ **只**中止等待那一档（旧 `cancelWaiting()` 的全部语义）：**不收连接**——理由见
    //    `StopOptions.cancelWait`（那一档的调用点是控制器 `prepareRound`，它必须留着 socket）。
    if (resolved.cancelWait === true) {
      this.abortWaits();
      return false;
    }

    // ④ 收连接那一档（旧 `detachInternal()` / `releaseInternal()`）：**不碰任何进程**。
    this.detachConnection(release ? "用户点了「停止连接」" : "收掉与守护进程的连接");
    return false;
  }

  /**
   * 「请守护进程收场」的执行体（`stop({ askSupervisor: true })`，也就是旧 `stopAndExit()` 的本体）。
   *
   * 本窗口只发请求 + 关连接；**不自己 taskkill**（那条纪律的落点）。
   *
   * **只接受本窗口当前这条活控制连接**（`stop()` 已同步选定并同步记账）。没有活连接时
   * 不发任何帧、不临时接入（旧的分离态临时停服务路径已删除），如实返回 `false`。
   * **心跳继续跑**：别的窗口把后台重新起起来时，本窗口仍能按原规则自动接上。
   */
  private async askSupervisorToStop(connection: SupervisorConnection): Promise<boolean> {
    this.options.log("[supervisor] 停止请求：交给 supervisor 执行");
    const sent = connection.control("stop");
    const dropped = this.clearControlConnection(connection);
    if (dropped) {
      this.connectionEpoch += 1;
      // 后台已经被要求收场了：手里那份"内部就绪"的记忆一并作废（否则 `peekState()` 与诊断
      // 还会把它当成现行的后台列出来，而它马上就不在了）
      this.state = undefined;
      this.launched = false;
      this.activeDirectory = undefined;
      this.activeGroup = undefined;
      if (this.applied?.target === "internal") this.applied = undefined;
    }
    // `stop`：本窗口请守护进程连 dsh 一起收场——对控制器而言与它的告别同档（已知终结）
    this.setStatus({ state: "stopped", detail: "stopped by user", cause: "stop" });
    if (dropped) this.notifyControlConnection();
    return sent;
  }

  /**
   * 「停止内部 DSH」：请 supervisor 连 dsh 一起收场并退出。
   *
   * **薄壳**：本体就是 `stop({ cancelWait: true, askSupervisor: true })`（= 旧 `stopAndExit()`）；
   * 行为语义与返回值都在 `stop()` / `askSupervisorToStop()` 里；没有内部活控制连接时
   * 如实返回 `false`，不临时接入。
   */
  async stopAndExit(): Promise<boolean> {
    return this.stop({ cancelWait: true, askSupervisor: true });
  }

  /**
   * 旧接口名（扩展里 `dispose()` 语义）：**只关自己的连接**，不杀任何进程。
   *
   * 与 `stop()` 分开是刻意的：`dispose` 是"**窗口走了**"（心跳停、之后一轮都不许复活），
   * 而 `stop` 是"停止与这一套后台的关系"（心跳继续跑，别的窗口把后台重新起起来时本窗口
   * 还要能自动接上）。底层那件小事（中止在途等待）与 `stop` 共用 `abortWaits()`。
   */
  dispose(): void {
    this.disposed = true;
    const connection = this.connection;
    this.connectionEpoch += 1;
    // 在途的等待没有时长上限：本窗口要走了就别再留着它空转（只停等待，不碰后台）
    this.abortWaits();
    this.stopHeartbeat();
    if (this.clearControlConnection(connection)) this.notifyControlConnection();
  }

  /**
   * 供断言/探针：**本窗口正在用的那一套**的会合状态。
   *
   * 两种情况返回 undefined，**都不读磁盘**：
   * - 目标不是内部：磁盘上那份（如果还在）是别人的后台，不是本窗口连着的那个；
   * - 用户点过「停止连接」：占用已经交还了，它随时会退场——这时再报它的 pid 就是在说
   *   "我在用它"（用户 2026-09-19 口径：不连就不占用）。
   *
   * 从前这里无条件 `this.state ?? readState(...)`，于是连着外部、或刚点过停止时，诊断里
   * 照样列出内部守护进程与它的 dsh（用户报的"诊断显示用的是内部 DSH"就是它）。
   */
  peekState(): SupervisorState | undefined {
    if (this.target !== "internal") return undefined;
    if (this.detachedByUser) return undefined;
    return this.state ?? readState(this.activeDirectory ?? this.configuredDirectory);
  }

  /**
   * 等这个外部地址上真的有人应答：**没有时长上限**，一轮轮探测到连通，或用户叫停。
   *
   * 单次探测自己仍然有 2 秒上限（`reachable` 的 fetch 超时）——那是"这一次探测等多久"，
   * 不是"等多久就放弃"。第一次探不通时把原因同时写进日志与状态详情
   * （`@serverUnreachable`，界面据此在连接条上说明"地址连不上、还在重试"）：
   * 地址填错时用户不必点开日志才知道。
   */
  private async waitForHttp(baseUrl: string, signal: AbortSignal): Promise<boolean> {
    let announced = false;
    while (!signal.aborted) {
      // `probeUrl` 对证书异常直接抛出（不再重试到用户点停止）：明确 TLS 错误要立刻展示。
      if (await this.probeUrl(baseUrl, "external")) return true;
      if (!announced) {
        announced = true;
        this.options.log(`[supervisor] ${baseUrl} 暂时连不上（外部服务器），继续重试到连上或用户点「停止连接」`);
        this.setStatus({ state: "starting", detail: `@serverUnreachable:${baseUrl}` });
      }
      await delay(300, undefined, { signal }).catch(() => undefined);
    }
    return false;
  }
}

/** 心跳节拍：与旧实现一致（5s）。 */
const HEARTBEAT_MS = 5_000;

/** 同址归属复核对正常心跳的缓存时长：心跳 5 秒一拍，不每拍查进程树；显式动作 force 绕过。 */
const OWNERSHIP_CACHE_TTL_MS = 30_000;

/**
 * 桌面端「认人 + 鉴权」结论的缓存时长。
 *
 * 比心跳节拍（5s）长一点：认人要查一次进程表（Windows 上是秒级的 CIM 查询），
 * 而按钮文案与激活期选路读的都是"桌面端在不在"这个布尔量。10 秒的陈旧度对
 * "未在跑/已在跑"的措辞没有影响，用户显式动作还会强制重探。
 */
const DESKTOP_PROBE_TTL_MS = 10_000;

/** 拉起桌面端后等它的服务就绪的上限（Electron 冷启动几秒，更新替换宿主时更久）。 */
const DESKTOP_READY_TIMEOUT_MS = 30_000;

/** 等就绪时的轮询间隔：每一轮都是一次完整的发现 + 鉴权。 */
const DESKTOP_POLL_MS = 1_000;

/** 拉起失败时回读桌面端输出的行数（与会合日志的 `logTail` 同一口径）。 */
const DESKTOP_LOG_TAIL_LINES = 20;

/**
 * 把日志尾巴里的**启动令牌**抹掉再给人看。
 *
 * `supervisor.log` 里同时有 supervisor 自己的行和 dsh 的 stdout/stderr，而 dsh 启动时
 * 会把 `dsh web: http://127.0.0.1:<port>/?token=<启动令牌>` 打在那一行上（supervisor
 * 正是靠解析它拿到端口与令牌的）。日志尾巴会进连接条的错误详情、诊断弹窗与输出通道，
 * 令牌因此会**顺手**跟着露出去——它是换会话 cookie 的凭据，不该出现在界面上。
 */
export function redactSecrets(text: string): string {
  return text.replace(/([?&]token=)[^\s&"']+/gi, "$1<已隐去>");
}

/** 两个 http(s) 地址是否同 origin；无法解析一律不相等。 */
function sameOrigin(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    if (left.protocol !== "http:" && left.protocol !== "https:") return false;
    return left.origin === right.origin;
  } catch {
    return false;
  }
}
