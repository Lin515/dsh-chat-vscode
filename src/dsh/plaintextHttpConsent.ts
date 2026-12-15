/**
 * 明文 HTTP 下发送 DSH 凭据的确认。
 *
 * 用户为内部或外部目标配置了自定义 CA，说明该目标预期走 HTTPS；但地址若实际是明文
 * HTTP，CA 不参与校验，而启动令牌 / 会话 cookie / 手输令牌会直接以明文过线。这里
 * 只负责「风险判据 + 生命周期内的确认缓存 + 过期应答作废」，弹窗本身由控制器的
 * seam 注入（VS Code 原生模态警告，见 ChatController.confirmPlaintextHttp）。
 *
 * 不保存任何永久许可：缓存只在内存里，且只覆盖同一个连接生命周期内、同目标同 origin
 * 的自动重试。手输令牌显式确认且校验成功后，控制器用 `grantExplicit` 把本次许可交给
 * 同一生命周期的同一外部端点，随后立即发起的连接不再重复询问。显式断开 / 停止 / 换目标 /
 * 换协议或端点由控制器调用 `invalidate()` 或 `observeEndpoint()` 清空。无凭据探活不经过
 * 这里（见 SupervisorManager.probeUrl）。
 *
 * 这个模块不 import vscode，也不做网络与落盘，便于离线断言。
 */
import type { DshTarget } from "./connectTarget";

/** 只有内部与外部目标会携带 DSH 凭据；桌面端使用本机自铸票，不套用自定义 CA。 */
export type PlaintextCredentialTarget = Exclude<DshTarget, "desktop">;

/** 需要用户确认的明文 HTTP 风险；`origin` 已去掉路径、查询、片段与用户信息。 */
export interface PlaintextHttpRisk {
  readonly target: PlaintextCredentialTarget;
  readonly origin: string;
}

/** 两个 CA 配置（由管理者 trim 后给出；这里只判断是否非空）。 */
export interface PlaintextCaFiles {
  readonly internalCaFile?: string;
  readonly externalCaFile?: string;
}

/**
 * 目标当前是否有「配置了 CA，却在明文 HTTP 上发送凭据」的风险。
 *
 * 只看对应目标的 CA 与 URL 协议；桌面端、HTTPS、未配 CA、地址无法解析都不产生风险。
 * `origin` 取自 URL 解析结果，避免把带路径 / 查询参数 / 用户信息的原地址显示出去。
 */
export function plaintextHttpRisk(
  target: DshTarget,
  baseUrl: string | undefined,
  ca: PlaintextCaFiles,
): PlaintextHttpRisk | undefined {
  if (target !== "internal" && target !== "external") return undefined;
  const configured = target === "internal" ? ca.internalCaFile : ca.externalCaFile;
  if (!configured || configured.trim().length === 0) return undefined;
  if (!baseUrl) return undefined;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:") return undefined;
  return { target, origin: url.origin };
}

export type PlaintextHttpConfirm = (risk: PlaintextHttpRisk) => Promise<boolean>;

/**
 * 同一连接生命周期内的明文 HTTP 凭据确认账本。
 *
 * - `authorize`：连接与自动重试使用，同 target+origin 已允许就不重复问；允许后记入
 *   当前连接生命周期；
 * - `isAuthorized`：只读当前连接已有的许可，不询问、不写入；
 * - `confirmExplicit`：手输令牌 / 浏览器带令牌这类独立入口使用，每次都要问，且**不写入**
 *   连接许可（避免失败的手输或未建连的独立确认污染之后的自动连接）；
 * - `grantExplicit`：独立确认与随后的凭据校验都成功后，把这次许可记入指定生命周期与端点，
 *   只供同一外部端点的后续连接复用；
 * - `observeEndpoint`：观察到目标 / 协议 / 端点（含路径）变化就作废旧许可；
 * - `invalidate`：显式断开、停止、换目标、重启、窗口释放等生命周期边界调用。
 *
 * 过期应答由 epoch 拦截：弹窗期间发生过 `invalidate` 时，哪怕用户后来点了允许也
 * 返回 false，并且不写入许可。取消不缓存（下一次显式动作仍会问），也不代表永久拒绝。
 */
export class PlaintextHttpConsent {
  private epoch = 0;
  private readonly approved = new Set<string>();
  private readonly pending = new Map<string, { epoch: number; promise: Promise<boolean> }>();
  private observedEndpoint: string | undefined;

  constructor(private readonly confirm: PlaintextHttpConfirm) {}

  /**
   * 当前生命周期代号。显式动作等待用户输入 / 弹窗前后比对它，能识别期间是否发生过
   * 断开、停止、换目标或换端点；不要用于持久化。
   */
  get revision(): number {
    return this.epoch;
  }

  /** 同 target+origin 在当前连接生命周期取得许可；未允许过则询问一次并缓存允许。 */
  async authorize(risk: PlaintextHttpRisk): Promise<boolean> {
    const key = this.key(risk);
    if (this.approved.has(key)) return true;
    return this.ask(risk, key, true);
  }

  /** 当前连接是否已有该 target+origin 的许可（只读，不弹窗）。 */
  isAuthorized(risk: PlaintextHttpRisk): boolean {
    return this.approved.has(this.key(risk));
  }

  /** 独立凭据入口：每次都询问，允许也只放行这一次，不写入连接许可。 */
  async confirmExplicit(risk: PlaintextHttpRisk): Promise<boolean> {
    return this.ask(risk, this.key(risk), false);
  }

  /**
   * 独立确认与随后的凭据校验都成功后的交接：把本次许可记入发起确认时的生命周期与端点。
   * 生命周期已变就不写入；已观察到不同端点时由 observeEndpoint 作废旧许可，并放弃交接。
   */
  grantExplicit(risk: PlaintextHttpRisk, baseUrl: string, lifecycle: number): void {
    if (lifecycle !== this.epoch) return;
    const seen = this.observedEndpoint;
    this.observeEndpoint(risk.target, baseUrl);
    if (seen !== undefined && seen !== this.observedEndpoint) return;
    this.approved.add(this.key(risk));
  }

  /**
   * 记录当前端点；目标、协议、origin 或路径任一变化都作废之前的许可与挂起应答。
   * 同一端点的自动重试不会触发作废，因此不会重复问。
   */
  observeEndpoint(target: DshTarget, baseUrl: string | undefined): void {
    if (!baseUrl) return;
    const next = endpointIdentity(target, baseUrl);
    if (this.observedEndpoint !== undefined && this.observedEndpoint !== next) this.invalidate();
    this.observedEndpoint = next;
  }

  /** 生命周期边界：清空许可、挂起答案与端点记录，并让所有旧弹窗应答失效。 */
  invalidate(): void {
    this.epoch += 1;
    this.approved.clear();
    this.pending.clear();
    this.observedEndpoint = undefined;
  }

  private key(risk: PlaintextHttpRisk): string {
    return `${risk.target}\u0000${risk.origin}`;
  }

  private async ask(risk: PlaintextHttpRisk, key: string, record: boolean): Promise<boolean> {
    // 连接许可与独立确认不共用挂起项：前者允许后会写缓存，后者绝不能顺带写入。
    const pendingKey = `${record ? "connection" : "explicit"}\u0000${key}`;
    const existing = this.pending.get(pendingKey);
    if (existing && existing.epoch === this.epoch) return existing.promise;
    const epoch = this.epoch;
    const promise = (async () => {
      let allow = false;
      try {
        allow = await this.confirm(risk);
      } catch {
        allow = false;
      }
      // 弹窗期间发生过显式断开 / 换目标 / 换端点：迟到的允许不算数，也不写入缓存。
      if (!allow || this.epoch !== epoch) return false;
      if (record) this.approved.add(key);
      return true;
    })();
    const entry = { epoch, promise };
    this.pending.set(pendingKey, entry);
    try {
      return await promise;
    } finally {
      if (this.pending.get(pendingKey) === entry) this.pending.delete(pendingKey);
    }
  }
}

/** 用于比较的端点标识：协议 + host/port + 去尾斜杠的路径；不含查询、片段与用户信息。 */
function endpointIdentity(target: DshTarget, baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    return `${target}\u0000${url.protocol}//${url.host}${url.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return `${target}\u0000${baseUrl.trim().replace(/\/+$/u, "")}`;
  }
}
