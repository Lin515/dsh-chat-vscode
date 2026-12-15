import { X509Certificate } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import * as tls from "node:tls";
import type { Pool as UndiciPool, RequestInit as UndiciRequestInit } from "undici";

type UndiciFetch = typeof import("undici").fetch;

/** 自定义 CA 传输的安全错误分类；不携带底层错误、路径、证书或令牌。 */
export type DshTlsErrorReason = "caFile" | "untrusted" | "hostname" | "expired" | "invalid";

const TLS_ERROR_MESSAGES: Record<DshTlsErrorReason, string> = {
  caFile: "自定义 CA 证书文件无效或无法读取",
  untrusted: "服务器证书不受信任",
  hostname: "服务器证书与主机名不匹配",
  expired: "服务器证书已过期或尚未生效",
  invalid: "TLS 握手或证书校验失败",
};

export class DshTlsError extends Error {
  constructor(readonly reason: DshTlsErrorReason) {
    super(TLS_ERROR_MESSAGES[reason]);
    this.name = "DshTlsError";
  }
}

/** 只按明确的 TLS/OpenSSL 错误码分类，绝不根据业务错误的 message 猜测。 */
const TLS_ERROR_CODES = new Map<string, DshTlsErrorReason>(
  ([
    ["untrusted", [
      "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_UNTRUSTED",
      "CERT_REJECTED", "UNABLE_TO_GET_CRL", "UNABLE_TO_GET_CRL_ISSUER", "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA",
      "ERR_OSSL_X509_V_ERR_UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_OSSL_X509_V_ERR_SELF_SIGNED_CERT_IN_CHAIN",
      "ERR_OSSL_X509_V_ERR_DEPTH_ZERO_SELF_SIGNED_CERT",
      "ERR_OSSL_X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_OSSL_X509_V_ERR_CERT_UNTRUSTED",
    ]],
    ["expired", [
      "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "ERR_TLS_CERT_HAS_EXPIRED", "ERR_TLS_CERT_NOT_YET_VALID",
      "ERR_OSSL_X509_V_ERR_CERT_HAS_EXPIRED", "ERR_OSSL_X509_V_ERR_CERT_NOT_YET_VALID",
    ]],
    ["hostname", [
      "ERR_TLS_CERT_ALTNAME_INVALID", "HOSTNAME_MISMATCH", "ERR_HOSTNAME_MISMATCH",
      "ERR_OSSL_X509_V_ERR_HOSTNAME_MISMATCH",
    ]],
    ["invalid", [
      "CERT_SIGNATURE_FAILURE", "UNABLE_TO_DECRYPT_CERT_SIGNATURE", "ERR_TLS_CERT_ALTNAME_FORMAT",
      "CERT_REVOKED", "INVALID_CA", "INVALID_PURPOSE", "PATH_LENGTH_EXCEEDED", "CERT_CHAIN_TOO_LONG",
      "EE_KEY_TOO_SMALL", "ERR_OSSL_X509_V_ERR_CERT_SIGNATURE_FAILURE", "ERR_OSSL_X509_V_ERR_CERT_REVOKED",
      "ERR_OSSL_X509_V_ERR_INVALID_CA", "ERR_OSSL_X509_V_ERR_INVALID_PURPOSE",
      "ERR_OSSL_X509_V_ERR_PATH_LENGTH_EXCEEDED", "ERR_OSSL_X509_V_ERR_CERT_CHAIN_TOO_LONG",
      "ERR_OSSL_X509_V_ERR_EE_KEY_TOO_SMALL",
      "CA_MD_TOO_WEAK", "CA_KEY_TOO_SMALL", "ERR_SSL_WRONG_VERSION_NUMBER",
      "ERR_SSL_UNSUPPORTED_PROTOCOL", "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
    ]],
  ] as const).flatMap(([reason, codes]) => codes.map((code) => [code, reason] as const)),
);

const MAX_TLS_CAUSES = 8;

/**
 * 归一 Node/undici/ws 的证书错误：只沿有界的 `cause` 与 AggregateError `errors`
 * 查看明确的 TLS 错误码。网络错误、普通 Error 与业务 DshApiError/DshAuthError
 * （即使 message 含 "certificate"）都返回 undefined。
 */
export function asTlsError(error: unknown): DshTlsError | undefined {
  const queue: unknown[] = [error];
  const seen = new Set<object>();
  let budget = MAX_TLS_CAUSES;
  while (queue.length > 0 && budget > 0) {
    const current = queue.pop();
    if (current === null || typeof current !== "object") continue;
    if (current instanceof DshTlsError) return current;
    if (seen.has(current)) continue;
    seen.add(current);
    budget--;
    const record = current as Record<string, unknown>;
    let code: unknown;
    let cause: unknown;
    let errors: unknown;
    try {
      code = record.code;
      cause = record.cause;
      errors = record.errors;
    } catch {
      continue;
    }
    if (typeof code === "string") {
      const mapped = TLS_ERROR_CODES.get(code);
      if (mapped) return new DshTlsError(mapped);
      if (code.startsWith("ERR_OSSL_X509_V_ERR_")) return new DshTlsError("invalid");
    }
    if (Array.isArray(errors)) {
      for (let i = errors.length - 1; i >= 0 && queue.length < budget; i--) queue.push(errors[i]);
    }
    if (cause !== undefined && queue.length < budget) queue.push(cause);
  }
  return undefined;
}

const MAX_CA_FILE_BYTES = 1024 * 1024;
const CERTIFICATE_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

function parseCaCertificates(text: string): string[] {
  const blocks = text.match(CERTIFICATE_BLOCK);
  if (!blocks || blocks.length === 0) throw new DshTlsError("caFile");
  if (text.replace(CERTIFICATE_BLOCK, "").trim().length > 0) throw new DshTlsError("caFile");
  for (const block of blocks) {
    try {
      if (!new X509Certificate(block).ca) throw new DshTlsError("caFile");
    } catch {
      throw new DshTlsError("caFile");
    }
  }
  return blocks;
}

/** 绝对路径的普通文件、有界异步读取、仅证书 PEM；所有失败只抛 caFile。 */
async function readCaCertificates(file: string): Promise<string[]> {
  if (!isAbsolute(file) || file.includes("\0")) throw new DshTlsError("caFile");
  let handle: FileHandle | undefined;
  try {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);
    handle = await fs.open(file, flags);
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size <= 0 || opened.size > MAX_CA_FILE_BYTES) {
      throw new DshTlsError("caFile");
    }
    // 按实际大小分配（小 CA 文件不会每次占用 1 MB），并多留 1 字节检测读取期间的增长。
    const buffer = Buffer.allocUnsafe(opened.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total <= 0 || total > MAX_CA_FILE_BYTES || total === buffer.length) {
      throw new DshTlsError("caFile");
    }
    return parseCaCertificates(buffer.subarray(0, total).toString("utf8"));
  } catch (error) {
    if (error instanceof DshTlsError) throw error;
    throw new DshTlsError("caFile");
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/** 默认受信 CA 只追加、不替换；新版 Node 的 default 含系统/额外 CA，旧版回退内置根。 */
function defaultCaCertificates(): string[] {
  try {
    const get = (tls as typeof tls & { getCACertificates?: (type?: string) => string[] }).getCACertificates;
    if (typeof get === "function") {
      const list = get.call(tls, "default");
      if (Array.isArray(list) && list.length > 0) return list;
    }
  } catch {
    // 老宿主没有该 API：使用内置根证书。
  }
  return [...tls.rootCertificates];
}

function trustedCaCertificates(extra: readonly string[]): string[] {
  return [...new Set([...defaultCaCertificates(), ...extra])];
}

/** 把 TLS 错误归一为 DshTlsError；网络与其他错误原样抛出。 */
function rethrowNonTls(error: unknown): never {
  const tlsError = asTlsError(error);
  if (tlsError) throw tlsError;
  throw error;
}

interface CustomTlsConfig {
  readonly origin: string;
  readonly host: string;
  readonly caFile: string;
}

export interface DshWebSocketTlsOptions {
  ca?: string[];
}

/**
 * DSH 后端专用传输：只在 HTTPS 时把一个带自定义 CA 的局部 Pool 用于该 origin。
 * 配置了 CA 的明文 HTTP 只把请求限制在 baseUrl 的同一 origin，不读取 CA 文件。
 * 不修改全局 dispatcher，不关闭证书或主机名校验；默认拒绝重定向（保留 manual/error）。
 */
export class DshTransport {
  readonly baseUrl: string;
  private readonly customTls: CustomTlsConfig | undefined = undefined;
  private readonly httpOrigin: string | undefined = undefined;
  private trustPromise: Promise<string[]> | undefined;
  private httpPromise: Promise<{ pool: UndiciPool; fetch: UndiciFetch }> | undefined;
  private disposed = false;

  constructor(baseUrl: string, caFile?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    const file = typeof caFile === "string" ? caFile.trim() : "";
    if (!file) return;
    try {
      const url = new URL(this.baseUrl);
      if (url.protocol === "https:") {
        this.customTls = { origin: url.origin, host: url.host, caFile: file };
      } else if (url.protocol === "http:") {
        this.httpOrigin = url.origin;
      }
    } catch {
      // 无效 baseUrl 不在构造期抛错，保持扩展激活路径的原有行为。
    }
  }

  /** 自定义 CA 只配置在 HTTPS 后端上；HTTP 与未配置保持原路径。 */
  get hasCustomCa(): boolean {
    return this.customTls !== undefined;
  }

  /** 默认 CA + 自定义 CA 的完整信任列表；并发调用共享一次异步读取。 */
  private loadTrust(): Promise<string[]> {
    if (!this.trustPromise) {
      const config = this.customTls!;
      this.trustPromise = readCaCertificates(config.caFile).then((extra) => trustedCaCertificates(extra));
    }
    return this.trustPromise;
  }

  /**
   * 仅在自定义 CA 的 HTTPS fetch 真正需要时加载 undici：避免扩展激活/普通 HTTP
   * 路径在导入 transport.ts 时触发它的全局 dispatcher 初始化。WSS 只用 CA，不加载它。
   */
  private prepareHttp(): Promise<{ pool: UndiciPool; fetch: UndiciFetch }> {
    if (!this.httpPromise) {
      const config = this.customTls!;
      this.httpPromise = this.loadTrust().then(async (ca) => {
        const { Pool, fetch } = await import("undici");
        const pool = new Pool(config.origin, { connect: { ca } });
        return { pool, fetch };
      });
    }
    return this.httpPromise;
  }

  private destroyPool(pool: UndiciPool): void {
    try {
      void Promise.resolve(pool.destroy()).catch(() => undefined);
    } catch {
      // 已销毁的 pool 无需重复处理。
    }
  }

  private redirectSafe(init?: RequestInit): RequestInit {
    if (init?.redirect === "manual" || init?.redirect === "error") return init;
    return { ...init, redirect: "error" };
  }

  /**
   * 与全局 `fetch` 同形。未配置 CA 的明文 HTTP 原样走全局 fetch；配置了 CA 的明文 HTTP
   * 只允许 baseUrl 的同一 origin，且不读取 CA 文件。HTTPS 即使未配置 CA 也在传输层
   * 归类证书错误，默认 `redirect: "error"` 防止服务端把 POST / 上传数据带到其他源或
   * 降级，现有调用显式传入的 `manual` / `error` 保留。HTTPS 证书错误统一抛 `DshTlsError`。
   */
  fetch(input: string | URL, init?: RequestInit): Promise<Response> {
    const config = this.customTls;
    if (!config) {
      let url: URL;
      try {
        url = input instanceof URL ? input : new URL(input);
      } catch (error) {
        if (this.httpOrigin) return Promise.reject(error);
        return fetch(input, init);
      }
      if (this.httpOrigin) {
        if (url.origin !== this.httpOrigin) {
          return Promise.reject(new Error("refusing a request outside the DSH backend origin"));
        }
        return fetch(input, this.redirectSafe(init));
      }
      if (url.protocol !== "https:") return fetch(input, init);
      return fetch(input, this.redirectSafe(init)).catch(rethrowNonTls);
    }
    const requestInit = this.redirectSafe(init);
    if (this.disposed) return Promise.reject(new Error("DSH transport has been disposed"));
    let url: URL;
    try {
      url = input instanceof URL ? input : new URL(input);
    } catch (error) {
      return Promise.reject(error);
    }
    if (url.protocol !== "https:" || url.origin !== config.origin) {
      return Promise.reject(new Error("refusing a request outside the DSH backend origin"));
    }
    return this.prepareHttp()
      .then(({ pool, fetch }) => {
        if (this.disposed) throw new Error("DSH transport has been disposed");
        return fetch(url.href, {
          ...(requestInit as UndiciRequestInit),
          dispatcher: pool,
        });
      })
      .then(
        (response) => response as unknown as Response,
        rethrowNonTls,
      );
  }

  /**
   * 仅异步准备 WSS 的 TLS 选项；WebSocket 由 DshClient 同步构造并立即挂上错误监听，
   * 避免异步返回裸 socket 时错过 error 事件。CA 与 HTTP 池共享同一次读取。
   */
  async webSocketTlsOptions(url: URL): Promise<DshWebSocketTlsOptions> {
    const config = this.customTls;
    if (!config) return {};
    if (this.disposed) throw new Error("DSH transport has been disposed");
    if (url.protocol !== "wss:" || url.host !== config.host) {
      throw new Error("refusing a WebSocket outside the DSH backend origin");
    }
    const ca = await this.loadTrust();
    if (this.disposed) throw new Error("DSH transport has been disposed");
    return { ca };
  }

  /**
   * 管理端探活：任意 HTTP 响应（含 401/403）都算可达；网络失败/超时返回 false；
   * CA 文件或证书异常抛 `DshTlsError`。
   */
  async probe(): Promise<boolean> {
    try {
      const response = await this.fetch(this.baseUrl, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(2_000),
      });
      try {
        await response.body?.cancel();
      } catch {
        // 探活只关心有没有响应。
      }
      return true;
    } catch (error) {
      const tlsError = asTlsError(error);
      if (tlsError) throw tlsError;
      return false;
    }
  }

  /** 释放局部 dispatcher 与 CA 读取缓存；可重复调用。WebSocket 关闭由 DshClient 负责。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const httpPromise = this.httpPromise;
    this.httpPromise = undefined;
    this.trustPromise = undefined;
    if (httpPromise) {
      void httpPromise.then(
        ({ pool }) => this.destroyPool(pool),
        () => undefined,
      );
    }
  }
}
