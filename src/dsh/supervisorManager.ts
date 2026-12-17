/**
 * 后台管理器：连接指定的粘性目标；选路由控制器负责。
 *
 * 不直接杀进程，restart / stop 只请求独立 supervisor 执行。
 * 外部目标不得保留内部 socket / 状态；停止连接须交还占用并挡心跳接回。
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
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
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
} from "./supervisorProtocol";
import {
  SupervisorConnection,
  ensureSupervisor,
  waitForReadyState,
  type SupervisorLauncher,
} from "./supervisorClient";
import { createDefaultSupervisorLauncher } from "./supervisorRunner";
import { isProcessAlive } from "./processRegistry";
import { fetchCommandLines } from "./processTable";
import {
  DesktopCredentialError,
  DesktopStartCancelledError,
  DesktopStartError,
  attachDesktopHost,
  desktopLaunchEnv,
  productionDesktopDeps,
  startDesktopAndWait,
  type DesktopAttachResult,
  type DesktopDeps,
  type DesktopLaunch,
} from "./desktopAttach";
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
  baseUrl?: string;
  supervisorPid?: number;
  serverPid?: number;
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
   * 没有意义；而那条连接留着就等于"我在用"（守护进程据此不肯退场）。手里没有活连接时走
   * **临时接入**那条路（见 `stopDetachedInternal`），判据是"有没有活连接"而不是"目标是不是内部"。
   */
  askSupervisor?: boolean;
}

/**
 * **这一次 stop 请求实际发给谁**：`stop()` 创建发送任务时同步选定，`stoppedGeneration`
 * 与发送共用这一份。活连接优先（即使磁盘已换代）；没有活连接才用磁盘快照走临时接入。
 */
type StopSendTarget =
  | { kind: "connection"; connection: SupervisorConnection }
  | { kind: "detached"; state: SupervisorState | undefined };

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
  /** 用户配置的外部备用地址。= `externalUrl`。 */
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
}

export interface ManagerOptions {
  /** 用户配置的外部地址（`dshChat.url`）；非空即外部模式。 */
  url: string;
  /**
   * 外部地址是用户显式配置的（`dshChat.url` 用户设置里有值，不是清单默认值）。
   *
   * 传给选路：显式外部地址优先于内部 DSH，避免设置好 HTTPS 地址后仍去拉起/接入内部
   * 守护进程（固定 host/port 的 TLS webserver 会 EADDRINUSE）。省缺按 false 处理。
   */
  urlExplicit?: boolean;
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
  supervisorCommandLines?: () => Promise<Map<number, string> | undefined>;
  /** 扩展安装目录（给启动器找脚本用）。 */
  extensionPath?: string;
  /** VS Code 的 `vscode.env.appRoot`（扩展宿主里传；探针不传）。 */
  appRoot?: string;
  log: (line: string) => void;
}

/**
 * 分组指纹：由**有效配置**算出来（与 `extension.ts` 的 `leaseGroupKey` 同构）。
 *
 * 2026-09-18 起**只按 `command`**：`url` 已经退化成"外部备用地址"，不再参与内部后台的
 * 身份。若还把 url 算进去，配了 url 的窗口会去另一个会合目录找内部后台 → 判成"内部不存在"
 * → 自己再起一套（同一台机器上就有了两个内部 dsh）；用户改一次 url 也会与既有后台失联。
 *
 * 单独放这里是为了让探针也能用同一套算法——它们只给命令而不给分组，
 * 而"分组算错"的后果是两个窗口互相看不见对方的后台（各起一个）。
 */
export function groupForConfig(command: string): string {
  return createHash("sha256").update(`internal:${command}`).digest("hex").slice(0, 12);
}

/** 连接状态的推送里带的"有多少个窗口在用"。 */

export class SupervisorManager {
  private status: ServerStatus = { state: "stopped" };
  private readonly listeners = new Set<(status: ServerStatus) => void>();
  private connection: SupervisorConnection | undefined;
  private heartbeatHook: (() => void) | undefined;
  private heartbeatTimer: NodeJS.Timeout | undefined;
  private ensurePromise: Promise<ServerInfo> | undefined;
  /**
   * 在飞的「请守护进程收场」（`stop({ askSupervisor: true })`）：**连点合并**。
   *
   * 没有它就会重复发控制帧，而且第二次调用还会**改错回执**：第一条 `stop` 已经把连接关了、
   * 守护进程也收到了，第二条走的是"手里没有活连接"那一支 → 临时接入 → 对面此时可能已经开始
   * 收场 → 连不上或收不到回应 → 如实报 `false`，于是命令面板对一次**成功**的停止说
   * 「内部 DSH 没有在运行」。有它在，第二条直接复用同一个 promise 与同一个结论。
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
  private supervisorIdentity: { generation: string; until: number; result: Promise<boolean> } | undefined;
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
  private readonly directory: string;
  private readonly group: string;
  private readonly launcher: SupervisorLauncher;
  /** 桌面端那套（进程表 / 凭据 / HTTP）的依赖：生产实现与测试 seam 合并后的那一份。 */
  private readonly desktop: DesktopDeps;
  /**
   * 桌面端「认人 + 鉴权」的**缓存结论**（`DESKTOP_PROBE_TTL_MS`）。
   *
   * 为什么需要缓存：认人要查一次进程表（Windows 上是起 PowerShell 的一次 CIM 查询，秒级），
   * 而心跳 5 秒一拍、按钮文案与选路判据都读它。没有缓存就是每拍一次进程查询——为了一个
   * "桌面端在不在跑"的结论，代价明显不成比例。TTL 之内直接复用；用户显式动作（点按钮 /
   * 激活期选路）**强制重探**，所以"刚启动的桌面端"不会被旧结论挡住。
   *
   * 它同时是**票的缓存**：TTL 只有几秒，而票的有效期是天级（见 `browserSession.ts`），
   * 所以复用是安全的。
   */
  private desktopProbe: { at: number; result: DesktopAttachResult } | undefined;

  constructor(private readonly options: ManagerOptions) {
    this.group = options.group ?? groupForConfig(options.command);
    this.directory = supervisorDirectory(this.group);
    this.launcher =
      options.launcher ??
      createDefaultSupervisorLauncher({ extensionPath: options.extensionPath, appRoot: options.appRoot, log: options.log });
    this.desktop = {
      ...productionDesktopDeps(options.desktopExecutable ?? "", options.log),
      ...options.desktop,
    };
    // 心跳**常驻**（旧实现只在连上 socket 之后才开）：它现在同时承担"后台还在吗"的
    // 巡检——关掉自动启动时，正是这一次巡检发现"守护进程起来了"并接上，而**永远**不会
    // 自己拉起一套（见 `heartbeatTick`）。控制器的心跳自检（`onHeartbeat`）也挂在同一个节拍上。
    this.startHeartbeat();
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
      rendezvousDirectory: this.directory,
      logPath: this.logPath,
    };
  }

  onDidChangeStatus(listener: (status: ServerStatus) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  get externalUrl(): string | undefined {
    const url = this.options.url?.trim();
    if (!url) return undefined;
    // 用户可能把官方启动链接（`/?token=…`）整条填进来。只对可解析的 http(s) 地址剥离
    // 用户信息、query 与 hash：外部认证绝不能拿 URL 里的凭据/令牌，日志与诊断也不该带出去。
    // 端口与路径前缀原样保留；不是合法 http(s) 的输入沿用旧的去尾斜杠处理。
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        parsed.username = "";
        parsed.password = "";
        parsed.search = "";
        parsed.hash = "";
        return parsed.href.replace(/\/+$/, "");
      }
    } catch {
      // 非 URL 文本：保持旧口径（只去尾斜杠），由探测决定它是不是可用地址。
    }
    return url.replace(/\/+$/, "");
  }

  /** 外部地址是否来自用户显式配置（而非清单默认值）；空地址恒为 false。 */
  get externalExplicit(): boolean {
    return this.options.urlExplicit === true && this.externalUrl !== undefined;
  }

  /** 内部目标的额外 CA 证书文件（`dshChat.internalCaFile`）；空白 = 不追加目标专用 CA。 */
  get internalCaFile(): string | undefined {
    const value = this.options.internalCaFile?.trim();
    return value ? value : undefined;
  }

  /** 外部目标的额外 CA 证书文件（`dshChat.externalCaFile`）；空白 = 不追加目标专用 CA。 */
  get externalCaFile(): string | undefined {
    const value = this.options.externalCaFile?.trim();
    return value ? value : undefined;
  }

  /** 是否把系统证书库并入 HTTPS / WSS 信任列表（`dshChat.trustSystemCertificates`，默认开启）。 */
  get trustSystemCertificates(): boolean {
    return this.options.trustSystemCertificates ?? true;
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
    return this.options.command.trim().length > 0;
  }

  /** 当前生效的地址（连接用）。 */
  get activeBaseUrl(): string | undefined {
    return this.status.info?.baseUrl;
  }

  /** supervisor 与本窗口共用的日志文件（诊断命令展示用）。 */
  get logPath(): string {
    return logFileIn(this.directory);
  }

  /** 会合目录（诊断命令展示用）。 */
  get rendezvousDirectory(): string {
    return this.directory;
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
    return this.options.autoConnect ?? true;
  }

  /**
   * 配置监听（`dshChat.autoConnect` 改动）用：只更新许可，不必重载窗口。
   *
   * 更新的是 `ensure()` 省略 `start` 时的默认值。**不触发任何连接**（用户 2026-10-18
   * 口径：自动连接只做一次）：改开不会现在就自动连一次，改关也不会收回已建好的连接。
   */
  setAutoConnect(value: boolean): void {
    this.options.autoConnect = value;
  }

  /**
   * 后台现在在不在跑。
   *
   * **异步**（不像旧的 5 秒心跳里那个 `tcpReachableSync`）：Windows 上那个同步探测
   * 要 spawn 一个 PowerShell，几秒一次地把扩展宿主冻住百来毫秒，不值得。
   */
  async probeRunning(): Promise<RunningSnapshot> {
    // **没配命令 = 没有内部那一轴**：会合文件一个字都不读（对齐桌面端"没配就一次系统查询
    // 都不做"）。少了这一句，别的窗口跑着的后台会让界面显示"内部 DSH：运行中"，还给出
    // 「连接内部 DSH」——那两颗按钮点下去就是拿空命令去 spawn（用户 2026-10-19 口径）。
    if (!this.commandConfigured) {
      return { hasState: false, supervisorAlive: false, serverAlive: false, starting: false };
    }
    const state = readState(this.directory);
    if (!state) {
      return { hasState: false, supervisorAlive: false, serverAlive: false, starting: false };
    }
    const supervisorAlive = !state.stopping && (await this.supervisorAlive(state));
    const serverAlive = supervisorAlive && Boolean(state.baseUrl) && (await this.tcpReachable(state.baseUrl!));
    return {
      hasState: true,
      supervisorAlive,
      serverAlive,
      starting: state.starting,
      baseUrl: state.baseUrl,
      supervisorPid: state.supervisorPid,
      serverPid: state.serverPid,
    };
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
   * 三种结论各有去处（见 `docs/design-desktop.md`「失败与回落」）：
   * - `attached` = 可连接（选路那一支的判据，票一起带回来）；
   * - `not-running` = 没找到进程 / 端口不是 DSH（**不等于失败**：桌面端可能正在启动）；
   * - `no-credential` / `rejected` = 凭据不可用（要用户动作，不重试）。
   *
   * `force` 为假时复用 `DESKTOP_PROBE_TTL_MS` 之内的结论（见 `desktopProbe` 字段）。
   * 没配可执行文件时**一次系统查询都不做**，直接给 `not-running`。
   */
  async probeDesktop(force = false): Promise<DesktopAttachResult> {
    if (!this.desktopConfigured) return { kind: "not-running" };
    const cached = this.desktopProbe;
    if (!force && cached && this.desktop.now() - cached.at < DESKTOP_PROBE_TTL_MS) return cached.result;
    const result = await attachDesktopHost(this.desktop);
    this.desktopProbe = { at: this.desktop.now(), result };
    return result;
  }

  /**
   * 丢掉桌面端的缓存结论。
   *
   * 两处要它：票被服务端拒（本机密钥与对面的不是同一把——**再探一次**才可能自愈）、
   * 以及"发现到接入之间端口变了"（更新替换宿主）。缓存里存着票，所以它也顺带作废那张票。
   */
  dropDesktopProbe(): void {
    this.desktopProbe = undefined;
  }

  /**
   * 桌面端目标就绪：发现 + 鉴权（必要时先把它拉起来），返回可直接建客户端的服务信息。
   *
   * **生命周期归桌面端自己**（扩展不关停它，也不接管它的窗口），所以这里与内部那套最大的
   * 区别是"没有 supervisor 那一层"：只发现、只签票、只连。
   */
  private async ensureDesktop(mayStart: boolean): Promise<ServerInfo> {
    if (this.disposed) throw new WaitCancelledError();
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
      const outcome = probe.kind === "not-running" && mayStart
        ? await this.startDesktopService(wait.signal, stopped)
        : probe;
      if (stopped()) throw new WaitCancelledError();
      if (outcome.kind === "attached") {
        this.options.log(`[desktop] 已接上桌面端内置服务：${outcome.baseUrl}`);
        const info: ServerInfo = {
          baseUrl: outcome.baseUrl,
          cookie: outcome.cookie,
          owned: false,
          ownership: "desktop",
        };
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
  private async startDesktopService(signal: AbortSignal, stopped: () => boolean): Promise<DesktopAttachResult> {
    const executable = this.desktopExecutable;
    if (!executable) return { kind: "not-running" };
    this.options.log("[desktop] 拉起 DSH 桌面端并等它的服务就绪");
    try {
      return await startDesktopAndWait({
        deps: this.desktop,
        launch: (target) => this.launchDesktop(target),
        timeoutMs: DESKTOP_READY_TIMEOUT_MS,
        pollMs: DESKTOP_POLL_MS,
        stopped,
        // 与初始发现共用中断器，不能在准备启动时重新登记一轮等待而遗失取消。
        sleep: (ms) => delay(ms, undefined, { signal }).catch(() => undefined),
      });
    } catch (error) {
      // 等就绪期间用户点了「停止连接」：这是**用户指令**的产物，不是失败（与内部那套同口径）
      if (error instanceof DesktopStartCancelledError) throw new WaitCancelledError();
      // 真的失败：把桌面端自己的输出尾巴附进日志。它就是"起不来"的第一手证据
      // （同 supervisor 的 `logTail` 口径；票与令牌都进不了这里，`logDesktopTail` 会洗）
      this.logDesktopTail();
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
    const logFd = this.openDesktopLog();
    let child;
    try {
      child = spawn(executable, [], {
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
    return join(this.directory, "desktop.log");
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
      mkdirSync(this.directory, { recursive: true, mode: PRIVATE_DIR_MODE });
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
    const state = readState(this.directory);
    if (!state?.token || !state.baseUrl || !sameOrigin(state.baseUrl, expectedBaseUrl)) return undefined;
    return state.token;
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
   */
  async probeUrl(baseUrl: string, target: DshTarget): Promise<boolean> {
    const caFile = caFileForTarget(target, this);
    const transport = new DshTransport(baseUrl, caFile, {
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
      return this.status.info;
    }
    if (options.start ?? this.canStart()) this.startAllowed = true;
    this.ensurePromise ??= this.bringUp().finally(() => {
      this.ensurePromise = undefined;
      this.startAllowed = false;
    });
    return this.ensurePromise;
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
    const held = this.connection !== undefined || this.state !== undefined;
    this.connection?.close();
    this.connection = undefined;
    this.connectionGeneration = undefined;
    this.state = undefined;
    this.launched = false;
    this.clientCount = 1;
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
    this.setStatus({ state: "starting" });
    const wait = this.beginWait();
    this.internalWait = wait;
    try {
      return await this.bringUpWith(wait.signal);
    } finally {
      if (this.internalWait === wait) this.internalWait = undefined;
      this.endWait(wait);
    }
  }

  /**
   * `bringUp` 的本体：等待一律走 `signal`（用户按钮可中断），
   * **没有任何时长判据**（超时不再改写状态）。
   */
  private async bringUpWith(signal: AbortSignal): Promise<ServerInfo> {
    // ① 守护进程还活着 → **只接入，绝不另起一套**（见文件头的启动决策）
    let existing = readState(this.directory);
    // 会合文件亲口说"正在退场"：它仍活着、socket 也开着，但 dsh 马上要被带走。等它清完
    // 再判断，**绝不能**把它当成"内部在跑"接上去（那正是"停止内部 DSH 之后新窗口又连回
    // 内部"的另一半）。等不到就如实落按钮态，由下一次心跳 / 用户动作重试。
    if (existing?.stopping) {
      await this.waitForStopping(existing, signal);
      if (signal.aborted) throw new WaitCancelledError();
      existing = readState(this.directory);
      const stillStopping = existing?.stopping && (await this.supervisorAlive(existing));
      if (signal.aborted) throw new WaitCancelledError();
      if (stillStopping) {
        this.options.log("[supervisor] 上一套仍在退场，本次不接入、也不另起一套");
        this.setStatus({ state: "stopped", detail: "previous supervisor stopping", cause: "gone" });
        throw new ServerNotRunningError();
      }
    }
    const existingAlive = existing ? await this.supervisorAlive(existing) : false;
    if (signal.aborted) throw new WaitCancelledError();
    if (existing && existingAlive) {
      this.launched = false;
      this.state = existing;
      // 先连上它的 socket 再谈别的：连接本身就是"我在用"，守护进程据此会把
      // 崩掉的 dsh 重新拉起（它只在有活连接时才重起 dsh）
      if (!this.connection?.connected) await this.connect(existing, signal);
      if (signal.aborted) throw new WaitCancelledError();
      const ready = existing.baseUrl && existing.token && (await this.usable(existing));
      if (signal.aborted) throw new WaitCancelledError();
      if (ready) {
        return this.publishReady(existing, signal);
      }
      // 它正在拉起（或刚被我们唤醒）→ 等它写出一份可用状态。
      // **等多久不由时钟决定**：一直等到就绪，或用户点「停止连接」（用户 2026-09-14 口径）。
      const state = await waitForReadyState({
        group: this.group,
        signal,
        usable: (candidate) => this.usable(candidate),
        onTick: (tick) => {
          if (tick) {
            this.state = tick;
            this.setStatus({ state: "starting", detail: tick.starting ? "starting server" : undefined });
          }
        },
      });
      if (signal.aborted) throw new WaitCancelledError();
      if (!state) throw this.startFailure(state);
      return this.publishReady(state, signal);
    }

    // ①' 会合文件在、但守护进程已死：崩溃残留（留给下一次决策，顺带记一条日志）
    if (existing) {
      this.options.log(`[supervisor] 会合文件指向的 supervisor（pid=${existing.supervisorPid}）已不在，重新起一套`);
    }

    // ② 守护进程不在：**只有拿到许可**才拉一套
    if (!this.startAllowed) {
      this.options.log("[supervisor] 后台没有在跑，且本次调用不允许启动（dshChat.autoConnect 关掉时只显示按钮）");
      // `gone`：这一次调用（自动路径只许接上）没接成，不代表后台终结——别让控制器收掉重连意图
      this.setStatus({ state: "stopped", detail: "server not running", cause: "gone" });
      throw new ServerNotRunningError();
    }

    const ensured = await ensureSupervisor({
      group: this.group,
      command: this.options.command,
      idleSec: clampIdleSec(this.options.idleSec ?? IDLE_SEC_DEFAULT),
      launcher: this.launcher,
      log: this.options.log,
      exists: (state) => this.existsForStartup(state),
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
    this.launched = ensured.launched;
    // 已经就绪的话直接用；否则等（supervisor 正在起 dsh）。
    // **退场中的状态不算就绪**：`existsForStartup` 会把它当作"存在"返回（避免另起一套），
    // 但这里必须把它交给就绪等待重新判断，而不是直接 `publishReady`。
    let state = ensured.state && ensured.state.baseUrl && ensured.state.stopping !== true ? ensured.state : undefined;
    if (!state) {
      state = await waitForReadyState({
        group: this.group,
        signal,
        usable: (candidate) => this.usable(candidate),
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
    return this.publishReady(state, signal);
  }

  /**
   * 一份状态可用时收尾：记下来、报就绪、建立/恢复长连接。
   *
   * 缺地址或令牌时按"还没就绪"抛错——错误详情里会写清**到底缺哪一样**
   * （否则只剩一条没头没脑的失败，排查时完全看不出方向）。多窗口接入靠的就是
   * 会合文件里那份令牌：`token` 是 supervisor 写进去的、跨窗口共用的唯一凭据。
   */
  private async publishReady(state: SupervisorState, signal: AbortSignal): Promise<ServerInfo> {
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
    if (!this.connection?.connected) await this.connect(state, signal);
    if (signal.aborted) throw new WaitCancelledError();
    this.state = state;
    this.setStatus({ state: "ready", info });
    return info;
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
  private async supervisorAlive(state: SupervisorState): Promise<boolean> {
    if (!isProcessAlive(state.supervisorPid)) return false;
    const generation = generationOf(state);
    if (this.connection?.connected && this.connectionGeneration === generation) return true;
    if (this.supervisorIdentity?.generation === generation && this.supervisorIdentity.until > Date.now()) {
      return this.supervisorIdentity.result;
    }
    const result = (async () => {
      try {
        const commands = await (this.options.supervisorCommandLines ?? fetchCommandLines)();
        const command = commands?.get(state.supervisorPid);
        // 无权限、查询失败或进程恰好退出：没有肯定的身份不符证据，不能另起第二套。
        if (!command) return isProcessAlive(state.supervisorPid);
        // 启动器固定传 script、directory、command-b64；同时认脚本与会合目录，避免 PID
        // 被浏览器、普通 Node 或另一组 supervisor 复用。查询结果从不进入日志（可能含凭据）。
        const normalize = (text: string) => {
          const value = text.replace(/["']/gu, "").replace(/\\/gu, "/");
          return process.platform === "win32" ? value.toLowerCase() : value;
        };
        const text = normalize(command);
        return /(?:^|[\s/])supervisor\.js\s/u.test(text) &&
          text.includes(`--directory ${normalize(this.directory)} --command-b64 `);
      } catch {
        return isProcessAlive(state.supervisorPid);
      }
    })();
    const cached = { generation, until: Number.POSITIVE_INFINITY, result };
    this.supervisorIdentity = cached;
    void result.then(() => { cached.until = Date.now() + 5_000; });
    return result;
  }

  /**
   * 会合状态可就绪的条件：未退场、supervisor 身份仍有效、地址可达（或仍在启动）。
   * 轮询判据不向外抛异常；缺少就绪证据时继续等待，而不是伪装成启动失败。
   */
  private async usable(state: SupervisorState): Promise<boolean> {
    try {
      if (state.stopping === true) return false;
      if (!(await this.supervisorAlive(state))) return false;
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
  private async existsForStartup(state: SupervisorState): Promise<boolean> {
    if (state.stopping === true) {
      try {
        return await this.supervisorAlive(state);
      } catch {
        return false;
      }
    }
    return this.usable(state);
  }

  /**
   * 等一份"正在退场"的会合状态清干净（或被别的世代顶替）。
   *
   * `shutdown` 先落 `stopping` 再杀 dsh 的进程树，实测这一段约 2 秒，最坏受 taskkill/netstat
   * 的 15 秒超时约束。这里给 30 秒上限只是**本次调用的**判断上限，不是"后台的死期"：
   * 等不到就退还按钮态，让用户 / 下一次心跳再来，绝不会因为等不及就去起第二套。
   */
  private async waitForStopping(state: SupervisorState, signal: AbortSignal): Promise<void> {
    const generation = generationOf(state);
    this.options.log("[supervisor] 会合文件显示上一套正在退场，等它清完再判断");
    const deadline = Date.now() + 30_000;
    while (!signal.aborted && Date.now() < deadline) {
      const next = readState(this.directory);
      if (!next || generationOf(next) !== generation) return;
      if (!(await this.supervisorAlive(state))) return;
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
  private async connect(state: SupervisorState, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || this.disposed || this.target !== "internal" || this.detachedByUser) return;
    this.connection?.close();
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
          if (this.connection !== connection) return;
          this.connection = undefined;
          this.connectionGeneration = undefined;
          if (this.target !== "internal") return;
          // `reason` 本身就是那一档：stop / idle 是终结，replaced 只是被顶掉
          this.setStatus({ state: "stopped", detail: `supervisor ${reason}`, cause: reason });
        },
        onClosed: (reason) => {
          this.options.log(`[supervisor] 与 supervisor 的连接断开：${reason}`);
          if (this.connection !== connection) return;
          this.connection = undefined;
          this.connectionGeneration = undefined;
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
      this.options.log("[supervisor] 连不上 supervisor 的 socket，将在心跳里重试");
      return;
    }
    // 异步连接返回时，这一轮可能已取消、退出、交还占用或切换目标。迟到连接必须自行关闭，
    // 不能再挂回管理器，否则后台会误以为本窗口仍在使用它。
    if (signal?.aborted || this.disposed || this.target !== "internal" || this.detachedByUser) {
      connection.close();
      return;
    }
    this.connection = connection;
    // 这条连接接入的是哪一代：停止记账必须把停止请求绑到**这个发送对象**，
    // 不能被随后读磁盘的 `this.state` 覆写（见字段注释）。
    this.connectionGeneration = generationOf(state);
    this.startHeartbeat();
  }

  private onStatePush(next: SupervisorState | null, clients?: number): void {
    if (!next) return;
    const previous = this.state;
    this.state = next;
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
    } catch (error) {
      this.options.log(`[supervisor] 心跳自检失败：${error instanceof Error ? error.message : String(error)}`);
    }
    // 目标不是内部（外部备用、或还没定过）→ **一个手指头都不碰 supervisor**：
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
    const state = readState(this.directory);
    // 正在退场：socket 可能还开着，但它的 dsh 正在被杀。接上去只会把"还有人在用"
    // 重新写回去，甚至让空闲退场等不到 `clients.size === 0` 的完整窗口。
    if (state?.stopping) return;
    const alive = state ? await this.supervisorAlive(state) : false;
    // 身份查询期间可能已经切换目标、交还占用或换代，迟到结果不能恢复旧连接或覆盖状态。
    if (this.disposed || this.target !== "internal" || this.detachedByUser || this.connection?.connected) return;
    const latest = readState(this.directory);
    if (latest?.stopping || (latest ? generationOf(latest) : undefined) !== (state ? generationOf(state) : undefined)) return;
    if (state && alive) {
      // 用户刚要求停的就是这一代：请求可能丢、也可能还在收尾，**不许**把它接回来。
      // 这一道让空闲退场成为真正的兜底；换了一代（别的窗口重新拉起）才继续往下接。
      if (this.stoppedByUser && this.stoppedGeneration !== undefined && generationOf(state) === this.stoppedGeneration) {
        return;
      }
      this.state = state;
      await this.connect(state);
      return;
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
      this.setStatus({ state: "stopped", detail: "server not running", cause: "gone" });
    }
  }

  // ---------- 用户命令 ----------

  /**
   * 「重启服务器」：把请求交给 supervisor（它杀掉 dsh 再拉起一个），并等新地址。
   *
   * 与旧实现的关键差别：旧的是扩展自己 `taskkill` + 自己起进程；现在是**请求**，
   * 由唯一持有者执行。代价是其余窗口会短暂断连（它们的心跳会发现新地址并重连）。
   */
  async restart(options: { target?: DshTarget } = {}): Promise<ServerInfo> {
    // 判据是**当前目标**而不是"配没配 url"：新机制下配了 url 也可能正跑着内部那套
    // （内部优先），那时「重启」照样该重起内部 dsh。反过来，目标是外部时本扩展
    // 没有任何可重启的东西（那台服务器不归它管），如实记一条日志就好。
    //
    // `options.target` 由控制器显式传入：界面上「重启内部 DSH」在**内部那套在跑**时就给，
    // 哪怕当前连的是外部备用——点它就是"切到内部并把它重起一个"。不接这个参数的话，
    // 管理器记的上一次目标（external）会把这次重启变成静默空转。
    this.target = options.target ?? this.target;
    if (this.target !== "internal") {
      this.options.log("[supervisor] 当前目标不是内部 DSH，「重启」不适用（外部服务器不归本扩展管）");
      if (this.status.info) return this.status.info;
      throw new Error("restart is only available for the internal DSH");
    }
    // **连接不在时：先接上，再照旧把重启请求发出去**（2026-09-19 修）。
    //
    // 这条路径在"用户点过「停止连接」"之后是**常态**（那时占用已经交还，`connection` 是空的），
    // 而「重启内部 DSH」是**用户显式动作**——它必须真的把 dsh 重起一个。从前这里直接
    // `return this.ensure(...)`：只接上、**一个控制帧都没发**，而控制器与扩展照旧弹
    // "DSH 服务器已重启。"——一句谎话。
    if (!this.connection?.connected) {
      this.options.log("[supervisor] 重启请求：连接不在（可能刚被「停止连接」交还占用），先接上再交给 supervisor 执行");
      // 「重启服务器」是**用户显式动作**：允许拉起一套（关掉自动连接时也算数）
      await this.ensure({ start: true, target: "internal" });
    }
    if (!this.connection?.connected) {
      // 还是没连上（例如用户在这中间又点了「停止连接」）：如实报"没起来"，别谎称已重启
      throw this.startFailure(this.state);
    }
    // **`previous` 必须在接上之后读**（同一次修）：早读的话 `this.state` 还是空的，
    // `previous` 就是 undefined，下面那句"还没开始重起就接着等"的判据
    // （`state.serverPid === previous`）永远不成立，于是会把**旧地址**当成"重启完成"报出去
    // （症状：令牌没变、地址照旧）。
    const previous = this.state?.serverPid;
    this.options.log("[supervisor] 重启请求：交给 supervisor 执行");
    this.setStatus({ state: "starting", detail: "restarting server" });
    this.connection.control("restart");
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
      while (!signal.aborted) {
        await delay(500);
        if (signal.aborted) break;
        const state = readState(this.directory);
        if (!state?.baseUrl) {
          sawReset = true;
          continue;
        }
        if (state.starting) continue;
        if (!sawReset && state.serverPid === previous) continue; // 还没开始重起，等
        const serving = await this.usable(state);
        if (serving) {
          this.options.log(`[supervisor] 重启完成：${state.baseUrl}（server=${state.serverPid ?? "?"}）`);
          return this.ensure({ start: true, target: "internal" });
        }
      }
      this.options.log("[supervisor] 等新地址被用户中止（「停止连接」）");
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
   * 2. **闸与等待先落，且不受并发合并影响**：它们都不发控制帧、都幂等，所以无论这一轮是被合并
   *    掉的还是真正执行的那一个，`detachedByUser` / `stoppedByUser` / 中止等待都一定生效
   *    （否则"连点两次、第二次只复用 promise"会漏掉第二组 flag）。`stoppedGeneration` 是例外：
   *    它必须绑定**这一条实际要发出去的请求**，所以只在真正创建 `stopPromise` 的那一次记账，
   *    被合并的调用不拿自己读到的另一代去覆盖它。
   * 3. **返回值的语义与旧 `stopAndExit()` 是同一句**："停止请求有没有真的发出去"。不收连接、
   *    也没请守护进程收场的那些档没有请求可发，如实给 `false`。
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
    // `askSupervisor` **天然要求**取消在途等待（定稿语义）：请求都发出去了，再等一个不会来的
    // 就绪没有意义。
    const cancelWait = resolved.cancelWait === true || askSupervisor;

    // ① 两道闸 + 在途等待：幂等、不发控制帧，先落（见上面第 2 条）。
    if (askSupervisor) this.stoppedByUser = true;
    if (release) {
      this.detachedByUser = true;
      this.internalWait?.abort();
    }
    if (cancelWait) this.abortWaits();

    // ② 「请守护进程收场」：唯一会发控制帧的一支，**整段合并**（连点只发一条，理由见
    //    `stopPromise` 字段注释）。合并只覆盖这一段，所以第 ① 步不会因为被合并而漏掉。
    if (askSupervisor) {
      // 已经被合并：不要再按本轮读到的状态改写 `stoppedGeneration`——真正要发的请求
      // 属于在飞的那一趟，记账必须继续指向它的发送对象。
      if (this.stopPromise) return this.stopPromise;
      // **在这里同步选定实际发送对象**，并只按它记账：
      // - 有活连接：用这条连接自己的世代（`this.state` 可能已被轮询读盘覆写成别的代）；
      // - 没有活连接：快照一次磁盘状态，临时接入就用这一份，不再另读。
      // 没有状态时记 undefined：没有可指的世代，不凭猜测挡掉将来出现的后台。
      const connection = this.connection?.connected === true ? this.connection : undefined;
      const detached = connection ? undefined : readState(this.directory);
      this.stoppedGeneration = connection
        ? // 只用连接自己的世代：`this.state` 可能已被轮询读盘覆写成另一代，不能拿来兜底。
          this.connectionGeneration
        : detached
          ? generationOf(detached)
          : undefined;
      const target: StopSendTarget = connection
        ? { kind: "connection", connection }
        : { kind: "detached", state: detached };
      this.stopPromise = this.askSupervisorToStop(target).finally(() => {
        this.stopPromise = undefined;
      });
      return this.stopPromise;
    }

    // ③ **只**中止等待那一档（旧 `cancelWaiting()` 的全部语义）：**不收连接**——理由见
    //    `StopOptions.cancelWait`（那一档的调用点是控制器 `prepareRound`，它必须留着 socket）。
    if (cancelWait) return false;

    // ④ 收连接那一档（旧 `detachInternal()` / `releaseInternal()`）：**不碰任何进程**。
    this.detachConnection(release ? "用户点了「停止连接」" : "收掉与守护进程的连接");
    return false;
  }

  /**
   * 「请守护进程收场」的执行体（`stop({ askSupervisor: true })`，也就是旧 `stopAndExit()` 的本体）。
   *
   * 本窗口只发请求 + 关连接；**不自己 taskkill**（那条纪律的落点）。
   *
   * 手里**没有**内部连接时（目标是外部、用户点过「停止连接」把占用交还了、或本窗口压根
   * 没连过）走 `stopDetachedInternal()`：**短暂接入**一次把请求发出去——判据是"有没有
   * 活连接"而不是"目标是不是内部"：**"没连着"不等于"没有可停的东西"**（守护进程可能
   * 正被别的窗口用着，也可能刚刚被本窗口交还、还在空闲窗口里活着）。
   * 少了这一条，命令面板上写着「停止内部 DSH」却什么都不做，回执还会谎报"没有在运行"。
   *
   * `target` 是 `stop()` 创建发送任务时**同步选定的同一份对象**：连接或会合状态是哪个，
   * `stoppedGeneration` 就记哪个，这里不再重新读盘/重新挑连接。
   */
  private async askSupervisorToStop(target: StopSendTarget): Promise<boolean> {
    // **心跳继续跑**（不 stopHeartbeat）：别的窗口把后台重新起起来时，本窗口要能自动接上。
    // `stop()` 顺带置 `stoppedByUser`（只进日志与快照，见字段注释）。
    const connection = target.kind === "connection" ? target.connection : undefined;
    if (connection?.connected !== true) {
      return this.stopDetachedInternal(target.kind === "detached" ? target.state : undefined);
    }
    this.options.log("[supervisor] 停止请求：交给 supervisor 执行");
    connection.control("stop");
    connection.close();
    if (this.connection === connection) {
      this.connection = undefined;
      this.connectionGeneration = undefined;
      // 后台已经被要求收场了：手里那份"内部就绪"的记忆一并作废（否则 `peekState()` 与诊断
      // 还会把它当成现行的后台列出来，而它马上就不在了）
      this.state = undefined;
      this.launched = false;
    }
    // `stop`：本窗口请守护进程连 dsh 一起收场——对控制器而言与它的告别同档（已知终结）
    this.setStatus({ state: "stopped", detail: "stopped by user", cause: "stop" });
    return true;
  }

  /**
   * 「停止内部 DSH」：请 supervisor 连 dsh 一起收场并退出。
   *
   * **薄壳**：本体就是 `stop({ cancelWait: true, askSupervisor: true })`（= 旧 `stopAndExit()`）；
   * 行为语义、返回值与"没有活连接时走临时接入"那一支都在 `stop()` / `askSupervisorToStop()` 里。
   */
  async stopAndExit(): Promise<boolean> {
    return this.stop({ cancelWait: true, askSupervisor: true });
  }

  /**
   * 分离态下「停止内部 DSH」的落点：**短暂接入**内部守护进程，把 stop 请求发出去就立刻断开。
   *
   * 为什么要接入：内部后台的生死只有守护进程能执行，而本窗口此刻手里没有任何连接。
   * 不接入的话，这条命令只能记一条日志、什么也停不掉。
   *
   * 为什么必须断开：这条连接只是"去发一个请求"，**不是"我在用"**——留着它，守护进程又会
   * 被本窗口拎住不放（正是本次要修的那个 bug）。所以它不写进 `this.connection`、
   * `onState` 也是空实现：一条临时连接不许改任何状态。
   *
   * 它就是 `stop({ askSupervisor: true })` 在"手里没有活连接"那一支的**执行体**
   * （`askSupervisorToStop` 直接调它）；旧名字原样保留，并行进行的探针重写还在用它。
   *
   * `state` 由 `stop()` 在选定发送对象时快照传入，**这里不再重新读盘**：`stoppedGeneration`
   * 记的就是这一份。没有状态（或状态里的守护进程已死）就是没有可停的东西，回执给 `false`；
   * 临时连接打不开时请求没发出去，但仍保留刚记下的世代——用户确实要求停那一代，
   * 不让心跳把它接回来，才留得出空闲退场的兜底窗口。
   */
  private async stopDetachedInternal(state: SupervisorState | undefined): Promise<boolean> {
    if (!state || !(await this.supervisorAlive(state))) {
      this.options.log("[supervisor] 「停止内部 DSH」：内部守护进程不在，没有可停的东西");
      return false;
    }
    const connection = new SupervisorConnection(
      state.socket,
      {
        onState: () => undefined,
        onGoodbye: (reason) => this.options.log(`[supervisor] 「停止内部 DSH」：守护进程告别（${reason}）`),
        onClosed: (reason) => this.options.log(`[supervisor] 「停止内部 DSH」：临时连接断开（${reason}）`),
        log: this.options.log,
      },
      { hostId: this.hostId, workspace: this.options.workspace },
    );
    if (!(await connection.open())) {
      this.options.log("[supervisor] 「停止内部 DSH」：连不上守护进程的 socket，停止请求没能发出去");
      return false;
    }
    this.options.log("[supervisor] 「停止内部 DSH」：临时接入守护进程并发 stop（本窗口不保留这条连接）");
    connection.control("stop");
    // 控制帧交给 close() 冲刷：它只 end()，排队的 stop 会先写到对端再断开。
    connection.close();
    return true;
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
    // 在途的等待没有时长上限：本窗口要走了就别再留着它空转（只停等待，不碰后台）
    this.abortWaits();
    this.stopHeartbeat();
    this.connection?.close();
    this.connection = undefined;
    this.connectionGeneration = undefined;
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
    return this.state ?? readState(this.directory);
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
function redactSecrets(text: string): string {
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
