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
      // 用 https 访问明文 HTTP 端口：部分 OpenSSL 构建报这个码，而不是 WRONG_VERSION_NUMBER。
      "ERR_SSL_PACKET_LENGTH_TOO_LONG", "ERR_SSL_UNSUPPORTED_PROTOCOL", "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
    ]],
  ] as const).flatMap(([reason, codes]) => codes.map((code) => [code, reason] as const)),
);

const MAX_TLS_CAUSES = 8;

/**
 * OpenSSL 明确发出的 TLS alert 才是握手/证书失败；不按 message 或宽泛前缀猜测。
 * Node 24 的 OpenSSL 3.5 把部分 alert 改名为 `ERR_SSL_SSL/TLS_ALERT_*`、`ERR_SSL_TLSV13_ALERT_*`，
 * 旧版本与旧 OpenSSL 则使用 `ERR_SSL_SSLV3_ALERT_*`、`ERR_SSL_TLSV1_ALERT_*`，两种都保留。
 */
const TLS_ALERT_CODE = /^ERR_SSL_(?:SSL\/TLS|SSLV3|TLSV1|TLSV13)_ALERT_([A-Z0-9_]+)$/;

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
      const alert = TLS_ALERT_CODE.exec(code);
      if (alert) {
        if (alert[1] === "CERTIFICATE_EXPIRED") return new DshTlsError("expired");
        if (alert[1] === "UNKNOWN_CA") return new DshTlsError("untrusted");
        return new DshTlsError("invalid");
      }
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

export type CaCertificateKind = "default" | "system" | "bundled" | "extra";
export type CaCertificatesReader = (kind: CaCertificateKind) => readonly string[];

/**
 * 读运行时 CA：新版 Node 按类型取列表，非字符串条目会被过滤；没有 getCACertificates
 * 的旧宿主退回内置根。任何读取失败都只忽略对应来源，绝不让坏数据进入信任列表。
 */
function readTlsCaCertificates(kind: CaCertificateKind): readonly string[] {
  const get = (tls as typeof tls & { getCACertificates?: (type?: string) => string[] }).getCACertificates;
  if (typeof get !== "function") return kind === "bundled" || kind === "default" ? tls.rootCertificates : [];
  try {
    const list = get.call(tls, kind);
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return kind === "bundled" || kind === "default" ? tls.rootCertificates : [];
  }
}

/**
 * 受信 CA 只追加、不替换：运行时内置根 + 可选系统证书库 + 额外 CA 文件与环境注入。
 * 关闭系统证书库时不取可能已被运行时并入系统根的 default，只保留内置根与额外 CA。
 */
export function trustedCaCertificates(
  extra: readonly string[],
  trustSystemCertificates = true,
  read: CaCertificatesReader = readTlsCaCertificates,
): string[] {
  const all: string[] = trustSystemCertificates ? [...read("default")] : [];
  all.push(...read("bundled"), ...read("extra"));
  if (trustSystemCertificates) all.push(...read("system"));
  all.push(...extra);
  return [...new Set(all)];
}

/** 把 TLS 错误归一为 DshTlsError；网络与其他错误原样抛出。 */
function rethrowNonTls(error: unknown): never {
  const tlsError = asTlsError(error);
  if (tlsError) throw tlsError;
  throw error;
}

const MAX_HTTPS_REDIRECTS = 20;
const HTTPS_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REQUEST_BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-location",
  "content-type",
  "content-length",
];

function hasUrlCredentials(url: URL): boolean {
  return url.username !== "" || url.password !== "";
}

/** 每一跳都必须仍是同一个 HTTPS origin 且不含 userinfo；拒绝时只给安全文案。 */
function assertSameOriginHttps(url: URL, origin: string, kind: "request" | "redirect"): void {
  if (hasUrlCredentials(url)) {
    throw new Error(`refusing a ${kind} with URL credentials`);
  }
  if (url.protocol !== "https:" || url.origin !== origin) {
    throw new Error(`refusing a ${kind} outside the DSH backend origin`);
  }
}

/** 释放中间重定向响应，避免未被消费的响应体占住连接；释放失败不掩盖原结论。 */
async function releaseResponse(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // 连接已被对端关闭或流已不可取消时无需再处理。
  }
}

function isReplayableBody(body: RequestInit["body"]): boolean {
  if (body === undefined || body === null || typeof body === "string") return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  return false;
}

/** 301/302/303 把 POST（或 303 的非 GET/HEAD）改为 GET 时，同时剥掉请求体头。 */
function stripRequestBodyHeaders(headers: RequestInit["headers"]): RequestInit["headers"] {
  if (!headers) return headers;
  const next = new Headers(headers);
  for (const name of REQUEST_BODY_HEADERS) next.delete(name);
  return next;
}

interface HttpsTrustConfig {
  readonly origin: string;
  readonly host: string;
  readonly caFile?: string;
}

export interface DshWebSocketTlsOptions {
  ca?: string[];
}

export interface DshTransportOptions {
  /** 是否把扩展宿主的系统证书库并入 HTTPS/WSS 的默认信任（缺省开启）。 */
  trustSystemCertificates?: boolean;
  /** 离线测试 seam：按类型返回 CA；生产不传，使用 node:tls 的默认读取。 */
  caCertificates?: CaCertificatesReader;
}

/**
 * DSH 后端专用传输：HTTPS 使用按 origin 的局部 Pool，信任列表由运行时默认根、
 * 可选的系统证书库与对应目标配置的额外 CA 合并而成；WSS 共用同一列表。
 * 配置了 CA 的明文 HTTP 只把请求限制在 baseUrl 的同一 origin，不读取 CA 文件。
 * 不修改全局 dispatcher，不关闭证书或主机名校验。HTTPS 默认逐跳校验并跟随同源 HTTPS
 * 重定向（manual/error 原样保留）；明文 HTTP 保持各自原有策略。
 */
export class DshTransport {
  readonly baseUrl: string;
  private readonly https: HttpsTrustConfig | undefined = undefined;
  private readonly httpOrigin: string | undefined = undefined;
  private readonly trustSystemCertificates: boolean;
  private readonly caCertificates: CaCertificatesReader | undefined;
  private trustPromise: Promise<string[]> | undefined;
  private httpPromise: Promise<{ pool: UndiciPool; fetch: UndiciFetch }> | undefined;
  private disposed = false;

  constructor(baseUrl: string, caFile?: string, options: DshTransportOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.trustSystemCertificates = options.trustSystemCertificates ?? true;
    this.caCertificates = options.caCertificates;
    const file = typeof caFile === "string" ? caFile.trim() : "";
    try {
      const url = new URL(this.baseUrl);
      if (url.protocol === "https:") {
        this.https = { origin: url.origin, host: url.host, ...(file ? { caFile: file } : {}) };
      } else if (url.protocol === "http:" && file) {
        this.httpOrigin = url.origin;
      }
    } catch {
      // 无效 baseUrl 不在构造期抛错，保持扩展激活路径的原有行为。
    }
  }

  /** HTTPS 后端（无论是否配置额外 CA）都需要把显式信任列表传给 WSS；HTTP 不需要。 */
  get usesHttpsTrust(): boolean {
    return this.https !== undefined;
  }

  /** 默认 CA（含可选系统库）+ 目标额外 CA 的完整信任列表；并发调用共享一次读取。 */
  private loadTrust(): Promise<string[]> {
    if (!this.trustPromise) {
      const config = this.https!;
      const extra =
        config.caFile === undefined ? Promise.resolve([] as string[]) : readCaCertificates(config.caFile);
      this.trustPromise = extra.then((file) =>
        trustedCaCertificates(file, this.trustSystemCertificates, this.caCertificates),
      );
    }
    return this.trustPromise;
  }

  /**
   * 仅在 HTTPS fetch 真正需要时加载 undici：避免扩展激活/普通 HTTP 路径在导入 transport.ts
   * 时触发它的全局 dispatcher 初始化。WSS 只用 CA 列表，不加载它。
   */
  private prepareHttp(): Promise<{ pool: UndiciPool; fetch: UndiciFetch }> {
    if (!this.httpPromise) {
      const config = this.https!;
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
   * HTTPS 默认跟随重定向：只走同源 HTTPS，逐跳校验目标（禁止跨源、降级与 userinfo），
   * 有界循环，释放中间响应，透传取消信号，按 301/302/303/307/308 语义改写方法与请求体。
   * 调用方显式传入的 manual/error 不进入循环，原样交给底层 fetch。
   */
  private async followHttpsRedirects(
    initialUrl: URL,
    init: RequestInit | undefined,
    send: (url: URL, init: RequestInit) => Promise<Response>,
  ): Promise<Response> {
    assertSameOriginHttps(initialUrl, initialUrl.origin, "request");
    if (init?.redirect === "manual" || init?.redirect === "error") {
      return send(initialUrl, init);
    }
    const origin = initialUrl.origin;
    const signal = init?.signal;
    signal?.throwIfAborted();
    let url = initialUrl;
    let requestInit: RequestInit = { ...init, redirect: "manual" };
    let replayableBody = isReplayableBody(requestInit.body);
    for (let redirects = 0; ; redirects++) {
      signal?.throwIfAborted();
      const response = await send(url, requestInit);
      if (!HTTPS_REDIRECT_STATUSES.has(response.status)) return response;
      const location = response.headers.get("location");
      if (location === null) return response;
      // 先释放中间响应再解析目标；非法 Location 只抛安全文案，不回显原始值。
      await releaseResponse(response);
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new Error("refusing an invalid redirect target");
      }
      assertSameOriginHttps(next, origin, "redirect");
      if (redirects >= MAX_HTTPS_REDIRECTS) {
        throw new Error("too many HTTPS redirects");
      }
      const method = (requestInit.method ?? "GET").toUpperCase();
      const becomesGet =
        (response.status === 303 && method !== "GET" && method !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && method === "POST");
      if (becomesGet) {
        requestInit = {
          ...requestInit,
          method: "GET",
          body: undefined,
          headers: stripRequestBodyHeaders(requestInit.headers),
        };
        replayableBody = true;
      } else if (requestInit.body !== undefined && requestInit.body !== null && !replayableBody) {
        throw new Error("cannot replay a streaming request body across an HTTPS redirect");
      }
      url = next;
    }
  }

  /**
   * 与全局 `fetch` 同形。明文 HTTP：未配置 CA 时原样走全局 fetch；配置了 CA 时只允许
   * baseUrl 的同一 origin，且不读取 CA 文件。HTTPS 始终用含系统证书库（可关）与额外
   * 文件 CA 的局部 Pool，并在传输层归类证书错误；默认重定向逐跳校验并只跟随同源 HTTPS，
   * 显式 `manual` / `error` 保留。明文 HTTP 的既定重定向策略不变。
   */
  fetch(input: string | URL, init?: RequestInit): Promise<Response> {
    let url: URL;
    try {
      url = new URL(input);
    } catch (error) {
      if (this.https || this.httpOrigin) return Promise.reject(error);
      return fetch(input, init);
    }
    if (this.httpOrigin) {
      if (url.origin !== this.httpOrigin) {
        return Promise.reject(new Error("refusing a request outside the DSH backend origin"));
      }
      return fetch(input, this.redirectSafe(init));
    }
    const config = this.https;
    if (!config) return fetch(input, init);
    if (this.disposed) return Promise.reject(new Error("DSH transport has been disposed"));
    if (url.protocol !== "https:" || url.origin !== config.origin) {
      return Promise.reject(new Error("refusing a request outside the DSH backend origin"));
    }
    const send = async (target: URL, requestInit: RequestInit): Promise<Response> => {
      const { pool, fetch: undiciFetch } = await this.prepareHttp();
      if (this.disposed) throw new Error("DSH transport has been disposed");
      const response = await undiciFetch(target.href, {
        ...(requestInit as UndiciRequestInit),
        dispatcher: pool,
      });
      return response as unknown as Response;
    };
    return this.followHttpsRedirects(url, init, send).catch(rethrowNonTls);
  }

  /**
   * 仅异步准备 WSS 的 TLS 选项；WebSocket 由 DshClient 同步构造并立即挂上错误监听，
   * 避免异步返回裸 socket 时错过 error 事件。CA 与 HTTP 池共享同一次读取。
   */
  async webSocketTlsOptions(url: URL): Promise<DshWebSocketTlsOptions> {
    const config = this.https;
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
