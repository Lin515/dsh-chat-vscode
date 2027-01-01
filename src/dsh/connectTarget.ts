/**
 * 「这次连内部 DSH、外部 DSH 还是桌面端内置服务」的**选路**（纯函数，可离线断言）。
 *
 * 外部优先：`dshChat.url` 的默认值与显式配置同一口径。外部已配置且可达，或探测命中明确
 * TLS 校验失败（同样选中外部终止，不回落、不降级明文、不跳过校验）时选外部；之后依次为
 * 已配置且 supervisor 存活、TCP 可达的内部，可连接的桌面端，仅 supervisor 存活的内部，
 * 启动内部，启动桌面，都没有则 `undefined`（绝不拿空命令去 spawn）。前四档只接入
 * （`start: false`）。内部那一轴以 `internalConfigured` 为准：命令留空就不选、不探测、
 * 不拿它兜底。
 *
 * 外部可达、内部服务 TCP 可达与桌面端可连接都来自真实探测（见 `SupervisorManager.probeExternal` /
 * `probeRunning` 与 `probeDesktop`），配了地址或路径不等于服务活着；字段语义见 `TargetFacts`。
 * **选路只发生一次**（激活期自动路径，或用户点按钮），目标是**粘性**的：自动重试不会因
 * 另一个目标后来可用就换（换目标意味着换服务器、会话列表并丢掉正在跑的轮次，用户 2026-09-18 定）。
 */
import type { Ownership } from "./supervisorManager";
import type { DshTlsErrorReason } from "./transport";

export type DshTarget = "internal" | "external" | "desktop";

/** 仅用于本机文件操作。外部连接只认当前 URL 的回环主机，不查 DNS，也不探测同名路径。 */
export function isLocalDsh(target: DshTarget | undefined, baseUrl?: string): boolean {
  if (target === "internal" || target === "desktop") return true;
  if (target !== "external" || !baseUrl) return false;
  try {
    const { protocol, hostname } = new URL(baseUrl);
    if (protocol !== "http:" && protocol !== "https:") return false;
    // URL 已规范化 IPv4、IPv6 及 IPv4 映射地址。完整匹配，避免接受 127.0.0.1.example.org。
    return hostname === "localhost" || hostname === "localhost." || hostname === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/u.test(hostname) || /^\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\]$/u.test(hostname);
  } catch {
    return false;
  }
}

/**
 * 按目标分开的自定义 CA 证书文件（`dshChat.internalCaFile` / `dshChat.externalCaFile`）。
 *
 * 桌面端内置服务不读取自定义 CA，所以这里没有它的字段；空白视为未配置。
 */
export interface TargetCaFiles {
  readonly internalCaFile?: string;
  readonly externalCaFile?: string;
}

/**
 * 归属 → 连接目标：`self` / `peer` 都是内部 DSH（同一套后台），其余同名。
 *
 * 归属描述「咱们与这套服务是什么关系」，目标才决定选路、认证与用哪份自定义 CA；
 * 两种口径的换算只在这里做。
 */
export function targetForOwnership(ownership: Ownership): DshTarget {
  switch (ownership) {
    case "self":
    case "peer":
      return "internal";
    case "external":
      return "external";
    case "desktop":
      return "desktop";
  }
}

/**
 * 目标对应的额外 CA 证书文件：内部用 `internalCaFile`，外部用 `externalCaFile`，
 * 桌面端不读自定义 CA。探测与客户端创建共用这一条映射，避免各自抄一份分支。
 */
export function caFileForTarget(target: DshTarget, files: TargetCaFiles): string | undefined {
  switch (target) {
    case "internal":
      return nonEmpty(files.internalCaFile);
    case "external":
      return nonEmpty(files.externalCaFile);
    case "desktop":
      return undefined;
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export interface TargetFacts {
  /** 内部后台（守护进程）进程活着（`RunningSnapshot.supervisorAlive`），不保证服务 TCP 可达。 */
  internalRunning: boolean;
  /**
   * 内部已配置、supervisor 存活且服务端口 TCP 可达
   * （`internalConfigured && internalRunning && serverAlive`，见 `SupervisorManager.probeRunning`）。
   */
  internalReady: boolean;
  /**
   * 内部那一轴存不存在：配了启动命令（`dshChat.command` 非空）才算存在。
   *
   * **留空 = 没有内部 DSH**（用户 2026-10-19 口径）：不启动、不连接、不选路、界面不给
   * 那两颗按钮——与桌面端那一轴（`desktopExecutable` 留空即整条关闭）同一副样子。
   * 不同的内部 DSH 是按各自的命令行辨认的，没配命令的窗口没有属于它的那一套。
   *
   * 因此它同时管住三件事：**未配时 `internalRunning` 一律按假处理**（探测层已短路，
   * 见 `SupervisorManager.probeRunning`）、选路不许选内部、选路也不能在"没有别的可选"
   * 时兜底去启动内部。
   */
  internalConfigured: boolean;
  /** 配了外部地址，且未确认其为本组守护进程管理的内部服务。 */
  externalConfigured: boolean;
  /** 那个外部地址此刻有应答（只在 `externalConfigured` 为真时有意义）。 */
  externalReachable: boolean;
  /**
   * 外部地址的探测遇到了**明确的证书校验失败**（不是普通网络不通）时，给出原因。
   *
   * 与 `externalReachable` 放一起而不是把异常抛给选路：`chooseTarget` 仍是纯函数，而
   * "证书不对"同样证明那个地址上有服务在——它必须被选中并把错误摆到界面上，
   * 不能因为探测没拿到普通响应就落回内部、桌面端或拉起内部后台（普通网络不通才回落）。
   * 明确 TLS 失败是终止态，安全策略由传输层保持；原因随选路结果带回，供激活路径直接展示错误。
   */
  externalTlsReason?: DshTlsErrorReason;
  /** 配了桌面端可执行文件（`dshChat.desktopExecutable` 非空）。 */
  desktopConfigured: boolean;
  /**
   * 桌面端**进程**在跑（认人成功）。
   *
   * 只给界面用（按钮文案的二分：未在跑 → 「启动 DSH 桌面端」，在跑 → 「连接 DSH 桌面端」）。
   * 选路**不看它**——"进程在"不等于"能连上"（见 `desktopAttachable`）。
   */
  desktopRunning: boolean;
  /**
   * 桌面端服务**此刻可连接**（发现 + 鉴权都通过）。
   *
   * 这才是选路的判据：它蕴含"进程在跑"，还额外证明了本机签名密钥能签出服务端认的票
   * （前提是同源——两边解析到同一个 DSH 主目录，否则密钥不同、票会被拒）。
   */
  desktopAttachable: boolean;
}

export interface TargetPlan {
  target: DshTarget;
  /** 本次是否允许"目标不存在就拉起一套"（只有启动内部 / 启动桌面两支为真）。 */
  start: boolean;
}

/**
 * 自动路径的选路（`dshChat.autoConnect` 开着时，激活期调一次）。
 *
 * 按文件头的外部优先规则选路；前四档只接入（`start: false`），只有启动内部 / 启动桌面
 * 两支允许拉起一套。内部未配置时不兜底启动内部。
 */
export function chooseTarget(facts: TargetFacts): TargetPlan | undefined {
  // 默认 URL 与显式 URL 同等；TLS 明确错误也选外部终止，不落回其它目标。
  if (facts.externalConfigured && (facts.externalReachable || facts.externalTlsReason !== undefined)) {
    return { target: "external", start: false };
  }
  if (facts.internalConfigured && facts.internalReady) return { target: "internal", start: false };
  if (facts.desktopConfigured && facts.desktopAttachable) return { target: "desktop", start: false };
  // 服务端口未就绪但 supervisor 仍存活：接入而不重启。
  if (facts.internalConfigured && facts.internalRunning) return { target: "internal", start: false };
  if (facts.internalConfigured) return { target: "internal", start: true };
  if (facts.desktopConfigured) return { target: "desktop", start: true };
  return undefined;
}

/** 外部轴的界面状态（连接条上那句"外部 DSH：…"）。 */
export type ExternalState = "unconfigured" | "reachable" | "unreachable";

export function externalStateOf(facts: TargetFacts): ExternalState {
  if (!facts.externalConfigured) return "unconfigured";
  return facts.externalReachable ? "reachable" : "unreachable";
}

/** 日志里那半句人类可读的探测结论（诊断用，不面向界面）。 */
export function describeFacts(facts: TargetFacts): string {
  // 四态：未配置 / 已就绪 / 仅守护进程存活 / 未运行；`internalReady` 与 supervisor 存活不能混写。
  const internal = !facts.internalConfigured
    ? "内部=未配置"
    : facts.internalReady
      ? "内部=已就绪"
      : facts.internalRunning
        ? "内部=仅守护进程存活"
        : "内部=未运行";
  const external =
    externalStateOf(facts) === "unconfigured"
      ? "外部=未配置"
      : externalStateOf(facts) === "reachable"
        ? "外部=可达"
        : facts.externalTlsReason !== undefined
          ? "外部=证书校验失败"
          : "外部=不可达";
  const parts = [internal, external];
  // 桌面端那一轴只在**配了**的时候写出来：没配的用户不该在日志里多读半句
  if (facts.desktopConfigured) {
    const desktop = facts.desktopAttachable ? "可连接" : facts.desktopRunning ? "在跑但不可连接" : "未运行";
    parts.push(`桌面端=${desktop}`);
  }
  return parts.join("，");
}
