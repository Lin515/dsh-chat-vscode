import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { decodeBinaryRpcResponse } from "./binaryRpc";
import { DshTlsError, DshTransport, asTlsError, type DshTransportOptions } from "./transport";
import { StateLog } from "./stateLog";
import {
  METHODS,
  STREAMS,
  type ClientRequest,
  type RemoteEventOutcome,
  type RpcError,
  type ServerResponse,
  type SessionAddress,
  type SessionFollowRequest,
} from "./protocol";
import type { GoalRefView } from "../shared/chat";

/** `workspace/updateEnvironment` / `workspace/checkResources` 的目录资源（`EnvironmentResource` 目前唯一的 kind）。 */
export interface WorkspaceDirectoryResource {
  readonly kind: "dir";
  readonly path: string;
}

/** 业务错误（HTTP 200 里带回的 ok:false）。 */
export class DshApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "DshApiError";
  }
}

/** 认证错误：单独一类，便于提示用户如何解决。 */
export class DshAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DshAuthError";
  }
}

/** 登录账本暂不可用，不是凭据被拒。 */
export class DshLoginUnavailableError extends Error {
  constructor() {
    super("@authUnavailable");
  }
}

/**
 * 「这个服务端没有这个端点」的判据（**肯定证据**，不是「请求失败」）。
 *
 * 网关对不存在的路由回 HTTP 404/405，而 `request()` 在非 2xx 时抛的正是
 * `<method> 失败：HTTP <status>`（本轮之前 0.1.7-rc.1 上实测到的形态）；
 * 若某个版本改成用信封回错误，`DshApiError` 的错误码里也带 not-found / unknown。
 *
 * 能力探测只凭端点缺失的肯定证据作判断。超时、断线、5xx 都只是「这次没拿到」，
 * 下次还要再问。换代端点的判据另见 `endpointRemoved`。
 */
export function endpointAbsent(error: unknown): boolean {
  if (error instanceof DshApiError) {
    // 只认**网关**那层的「没有这个方法/路由」。业务自己的 `session/not-found`
    // （会话不存在）与端点缺失是两回事，把它算进来会让一次业务拒绝永久关掉这条通道。
    return error.code.startsWith("gateway/")
      && /not-found|unknown|unsupported|no-such/.test(error.code);
  }
  const text = error instanceof Error ? error.message : String(error);
  return /\bHTTP (404|405)\b/.test(text);
}

/**
 * 「这条端点在这个部署上不可用」的判据，比 `endpointAbsent` 多认网关的错误码。
 *
 * 未挂载端点最常走 HTTP 404（网关的 `claimsEndpoint` 认不出就不交给 Remote 分发，
 * `endpointAbsent` 已覆盖）；但同一条结论也可能以信封错误出现：没有活跃 Remote 方法
 * 导出这条端点是 `gateway/invocation-unavailable`，严格定义被撤回、服务未挂载、方法
 * 不可调用分别是 `gateway/definition-unavailable` / `gateway/service-unavailable` /
 * `gateway/method-unavailable`。它们都只说明「这条端点不在」，不涉及业务拒绝；传输
 * 失败、超时、鉴权失败仍是「这次没拿到」，不得据此判代际。
 *
 * 与 `endpointAbsent` 分开是有意的：那个函数还被「记住端点不存在」「能力探测」等
 * 路径共用以兼容老服务端，扩大它的判据会改变那些路径的结论。双读端点（0.2.3-alpha.4
 * 的 `models/catalog`、`desktopFiles/*`）只在这个更窄的用途上用它。
 */
export function endpointRemoved(error: unknown): boolean {
  if (endpointAbsent(error)) return true;
  if (!(error instanceof DshApiError)) return false;
  return (
    error.code === "gateway/invocation-unavailable" ||
    error.code === "gateway/method-unavailable" ||
    error.code === "gateway/definition-unavailable" ||
    error.code === "gateway/service-unavailable"
  );
}

export type ConnectionState = "connecting" | "connected" | "disconnected";

export interface StreamHandle {
  cancel(): void;
}

interface StreamCallbacks {
  onItem: (value: unknown) => void;
  onEnd?: () => void;
  /** 只有客户端观察到物理连接中断才标记 transport，服务端错误码不能代替它。 */
  onError?: (error: RpcError, source?: "transport") => void;
}

/**
 * DSH 服务器客户端。
 *
 * 传输由两部分组成（协议无 SSE、无轮询）：
 * - 一元调用：`POST /api/<method>`，信封 `{type:'client-request', rpcId, method, payload:{args}}`；
 * - 流：单条 WebSocket `/api/remote.mux`，用 `streamId` 多路复用若干逻辑流。
 *
 * 0.1.2 起 `/api` 需要签名 cookie：由 `GET /?token=<启动令牌>` 换取，HTTP 与 WS
 * 握手都要带上。令牌是进程级内存随机值，所以只有自己启动服务器才拿得到。
 */
export class DshClient {
  readonly baseUrl: string;
  private readonly transport: DshTransport;
  private cookie = "";
  private ws: WebSocket | undefined;
  private wsOpening = false;
  private tlsFailure: DshTlsError | undefined;
  private disposed = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private retryDelay = 1_000;
  private frameListener: (() => void) | undefined;
  private subagentPromptFormat: "current" | "legacy" = "current";
  private subagentInterruptFormat: "current" | "legacy" = "current";
  /**
   * 模型目录 / 桌面打开 / 历史分页的端点代际（前两者 0.2.3-alpha.4 起搬到新命名空间；
   * 历史分页在 0.3.0-rc.4 之后统一到 `session/events`）。
   * 首次优先新名，只有 `endpointRemoved` 的肯定证据才回退旧名，并记住可用的一侧：
   * 同一个客户端在服务端升级或回滚后都能重新协商。桌面探测与打开共用记忆，模型目录与历史分页各自独立。
   */
  private readonly endpointRoutes: Record<"models" | "desktopFiles" | "history", "current" | "legacy"> = {
    models: "current",
    desktopFiles: "current",
    history: "current",
  };

  private readonly streams = new Map<string, StreamCallbacks>();
  private readonly pendingOpens: { streamId: string; endpoint: string; args: unknown }[] = [];

  private stateListener: ((state: ConnectionState, error?: DshTlsError) => void) | undefined;
  /** 退避重连期间同一失败只记一次；连上或诊断内容变化后再记。 */
  private readonly stateLog: StateLog;

  constructor(
    baseUrl: string,
    private readonly launchToken: string | undefined,
    private readonly log: (line: string) => void,
    caFile?: string,
    transportOptions: DshTransportOptions = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.transport = new DshTransport(this.baseUrl, caFile, transportOptions);
    this.stateLog = new StateLog((line) => this.log(line));
  }

  /** 数据消息和官方网关的 Ping 均可证明当前连接有回应；Pong 仍由 ws 自动发送。 */
  onDidReceiveFrame(listener: () => void): void {
    this.frameListener = listener;
  }

  onDidChangeState(listener: (state: ConnectionState, error?: DshTlsError) => void): void {
    this.stateListener = listener;
  }

  // ---------- 认证 ----------

  /**
   * 当前会话 cookie（`name=value`，可直接放进 Cookie 头）。
   *
   * 换取成功后由宿主持久化：**它是这里唯一值得存下来的东西**——cookie 的签名
   * 密钥存在服务端凭据库里（跨重启不变，默认 30 天），而启动令牌是
   * `randomBytes(32)` 按进程生成的，每次 `dsh web` 启动都会刷新。
   */
  get sessionCookie(): string {
    return this.cookie;
  }

  /**
   * 直接使用一个已有的签名 cookie，跳过启动令牌交换。
   *
   * 外部服务器（固定地址）重启后走这条：不需要用户重新输入令牌。
   * cookie 不对时后续请求会 401 → `DshAuthError`，调用方据此回退到令牌。
   */
  useSessionCookie(cookie: string): void {
    this.cookie = cookie;
  }

  /**
   * 用启动令牌换取签名 cookie；旧版无认证时静默通过。
   *
   * 可选的外部 `signal` 与原有的 10 秒超时合成同一个取消信号：调用方可以在重启或
   * 停止时立即作废尚未完成的令牌交换。取消沿用 `signal.reason`，且不写入迟到的
   * 会话 cookie；未传入 `signal` 的调用保持原样。
   */
  async authenticate(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    // 已经带着会话 cookie（复用上次换来的）：不必再走令牌交换
    if (this.cookie) return;
    if (!this.launchToken) {
      // 未持有令牌（外部服务器）：先按无认证试一次，401 时再报错
      this.cookie = "";
      return;
    }
    const url = new URL("/", new URL(this.baseUrl));
    url.searchParams.set("token", this.launchToken);
    const deadline = AbortSignal.timeout(10_000);
    const cancel = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const res = await this.transport.fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: cancel,
    });
    // 响应与取消可能在同一轮事件循环里到达；取消已发出时，迟到的响应不得写入 cookie。
    signal?.throwIfAborted();
    if (res.status === 401 || res.status === 403) {
      throw new DshAuthError(
        "服务器拒绝了启动令牌（令牌每次启动都会刷新，请用 dsh web 最新打印的 URL）。",
      );
    }
    if (res.status === 503) throw new DshLoginUnavailableError();
    const setCookie = res.headers.get("set-cookie");
    this.cookie = setCookie ? setCookie.split(";")[0].trim() : "";
    this.log("[auth] 已取得会话 cookie");
  }

  // ---------- 一元 RPC ----------

  /**
   * 上传一个文件，拿回它的 `receiptId`（官方 `dsh-client-file-upload`）。
   *
   * 走**原始 HTTP 路由**而不是 RPC 信封：
   * `POST /api/session/uploadFileBinary?sessionId&name`，
   * `content-type: application/octet-stream`，body 是原始字节。
   * 响应**永远是 HTTP 200**，成败在 JSON 信封里
   * （`{ok:true,value:{receiptId,file}}` / `{ok:false,error:{code,message,details}}`）。
   *
   * `receiptId` 只对铸造它的会话作用域有效——拿别的会话的 receipt 去发 prompt
   * 会被宿主以 `session/attachment-invalid`（`FILE_NOT_STAGED`）拒绝。
   */
  async uploadFile(
    sessionId: string,
    bytes: Uint8Array,
    name?: string,
  ): Promise<{ receiptId: string; file: { attachmentId: string; name: string; bytes: number } }> {
    const query = new URLSearchParams({ sessionId });
    if (name) query.set("name", name);
    const headers: Record<string, string> = { "content-type": "application/octet-stream" };
    if (this.cookie) headers.cookie = this.cookie;
    const response = await this.transport.fetch(`${this.baseUrl}/api/session/uploadFileBinary?${query.toString()}`, {
      method: "POST",
      headers,
      // undici 接受 Uint8Array；TS 的 BodyInit 定义偏窄，这里收窄一次
      body: bytes as unknown as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(120_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new DshAuthError("上传文件时被拒绝：会话 cookie 已失效。");
    }
    if (response.status !== 200) {
      throw new DshApiError("upload/transport", `file upload failed with HTTP ${response.status}`, undefined);
    }
    const parsed = (await response.json().catch(() => undefined)) as
      | { ok?: unknown; value?: unknown; error?: { code?: string; message?: string } }
      | undefined;
    if (parsed?.ok !== true) {
      throw new DshApiError(
        parsed?.error?.code ?? "upload/failed",
        parsed?.error?.message ?? "file upload failed",
        undefined,
      );
    }
    const value = parsed.value as
      | { receiptId?: unknown; file?: { attachmentId?: unknown; name?: unknown; bytes?: unknown } }
      | undefined;
    const receiptId = value?.receiptId;
    const file = value?.file;
    if (
      typeof receiptId !== "string" ||
      typeof file?.attachmentId !== "string" ||
      typeof file.name !== "string" ||
      typeof file.bytes !== "number"
    ) {
      throw new DshApiError("upload/invalid", "file upload returned an invalid receipt", undefined);
    }
    return {
      receiptId,
      file: { attachmentId: file.attachmentId, name: file.name, bytes: file.bytes },
    };
  }

  /**
   * 读一条认证的 Host HTTP 路由（`GET /api/…`）。
   *
   * `404` 返回 `undefined`：这是「Host 现在不提供这份东西」（Host 重启过、Session
   * 已释放），属于**正常结果**而不是错误——调用方据此决定界面上不显示，而不是
   * 把它当失败反复重试。其余非 2xx 抛错（401/403 抛 `DshAuthError`，上层的认证链
   * 据此回退到启动令牌）。
   */
  async getJson(path: string, timeoutMs = 30_000): Promise<unknown | undefined> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.cookie) headers.cookie = this.cookie;
    const res = await this.transport.fetch(`${this.baseUrl}${path}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) return undefined;
    if (res.status === 401 || res.status === 403) {
      throw new DshAuthError(`服务器要求授权（HTTP ${res.status}）。`);
    }
    if (!res.ok) throw new DshApiError("host/get", `GET ${path} 失败：HTTP ${res.status}`, undefined);
    return (await res.json().catch(() => undefined)) as unknown;
  }

  /**
   * 读一条认证的 Host 字节路由（`GET /api/file?path=…`）。
   *
   * 与 `getJson` 的区别只在响应体：图片/普通文件的真实字节不能当 JSON 解析，也
   * 不能按扩展名在本机重新读盘。这里保留部署前缀（`baseUrl` 自带路径）与 cookie。
   *
   * **同源跳转只跟一次**：Host 的 `/api/file` 用 `v=<版本>` 标识「这一份字节」，
   * 缺版本号或版本已变时回一条指向带版本 URL 的相对 302。不跟这条跳转就等于把整条
   * 媒体路由判成失败（正文里每张本地图都会「加载失败」）；无条件跟随又会把 cookie
   * 带去别的 origin。所以第一跳由这里手看：目标必须同源、仍落在部署前缀的 `/api/`
   * 下，才发第二次请求，且第二次不再跟随。
   *
   * `404` 与 `getJson` 同一口径，返回 `undefined`；413（超过 Host 的部署限额）与
   * 其它非 2xx 抛 `DshApiError`，调用方按「不可用 / 过大」处理，不回退本机。
   */
  async getBytes(
    path: string,
    timeoutMs = 60_000,
  ): Promise<{ bytes: Uint8Array; mediaType?: string } | undefined> {
    const base = new URL(this.baseUrl);
    const first = this.byteRoute(`${this.baseUrl}${path}`, base, path);
    const headers: Record<string, string> = { accept: "*/*" };
    if (this.cookie) headers.cookie = this.cookie;
    const send = async (url: URL, redirect: "manual" | "error"): Promise<Response> => {
      try {
        return await this.transport.fetch(url, {
          method: "GET",
          headers,
          redirect,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const tlsError = asTlsError(error);
        if (tlsError) throw tlsError;
        throw new DshApiError(
          "host/bytes",
          `GET ${path} 失败：${error instanceof Error ? error.message : String(error)}`,
          undefined,
        );
      }
    };
    let res = await send(first, "manual");
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) {
        throw new DshApiError("host/bytes", `GET ${path} 失败：重定向缺少 Location`, undefined);
      }
      const next = this.byteRoute(new URL(location, first).href, base, path);
      res = await send(next, "error");
    }
    if (res.status === 404) return undefined;
    if (res.status === 401 || res.status === 403) {
      throw new DshAuthError(`服务器要求授权（HTTP ${res.status}）。`);
    }
    if (res.status === 413) {
      throw new DshApiError("host/file-too-large", `GET ${path} 失败：HTTP 413`, undefined);
    }
    if (!res.ok) throw new DshApiError("host/bytes", `GET ${path} 失败：HTTP ${res.status}`, undefined);
    const mediaType = res.headers.get("content-type")?.split(";")[0]?.trim() || undefined;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { bytes, ...(mediaType ? { mediaType } : {}) };
  }

  /**
   * 校验一条字节路由：与部署同源，且**规范化后**仍落在部署前缀的 `/api/` 下
   * （`/api/../x` 会被 URL 折到 API 之外）。跳转目标同样过这一关。
   */
  private byteRoute(raw: string, base: URL, path: string): URL {
    const url = new URL(raw);
    if (url.origin !== base.origin) {
      throw new DshApiError(
        "host/bytes",
        `refusing a byte route outside the DSH origin: ${path}`,
        undefined,
      );
    }
    const apiPrefix = `${base.pathname.replace(/\/+$/, "")}/api/`;
    if (!url.pathname.startsWith(apiPrefix)) {
      throw new DshApiError(
        "host/bytes",
        `refusing a byte route that resolves outside ${apiPrefix}: ${path}`,
        undefined,
      );
    }
    return url;
  }

  /**
   * 一元调用。
   *
   * `signal` 是**调用方**的取消信号（可选），与超时信号合成一个：
   * `@` 候选每敲一个字符就会重取一次，新的一次必须作废上一次（官方
   * `ui-input-trigger` 的 `stopFetch` 同款口径）。这不只是「丢掉回来的结果」——
   * 客户端断开时网关会把 abort 接到这次请求的 `signal` 上（`client/connection`
   * 的 http-bridge：响应 close 且没写完就 `abort()`），而会话候选扫描每一步都有
   * `throwIfAborted`，所以作废能真正省下服务端的活。
   */
  async request<T>(
    method: string,
    args: Record<string, unknown>,
    timeoutMs = 60_000,
    signal?: AbortSignal,
  ): Promise<T> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const cancel = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const attempt = async () => {
      const message: ClientRequest = {
        type: "client-request",
        rpcId: randomUUID(),
        method,
        payload: { args },
      };
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (this.cookie) headers.cookie = this.cookie;
      const res = await this.transport.fetch(`${this.baseUrl}/api/${method}`, {
        method: "POST",
        headers,
        body: JSON.stringify(message),
        signal: cancel,
      });
      // 二进制一元 RPC（`workspaceFiles/readBytes`）的响应体是 multipart，
      // `data` 等字段由附件回填（见 `binaryRpc.ts` 的信封校验）。其余方法仍是
      // JSON；不能先按 JSON 读，那会把字节响应直接读坏。
      const mediaType = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (res.ok && mediaType === "multipart/form-data") {
        const binary = await decodeBinaryRpcResponse(await res.formData());
        if (binary.rpcId !== message.rpcId) {
          throw new Error(`${method} 的二进制响应 rpcId 不匹配`);
        }
        const body: ServerResponse = { type: "server-response", rpcId: binary.rpcId, result: { ok: true, value: binary.value } };
        return { status: res.status, rpcId: message.rpcId, body };
      }
      const body = res.ok ? ((await res.json()) as ServerResponse) : undefined;
      return { status: res.status, rpcId: message.rpcId, body };
    };

    const out = await attempt();
    if (out.status === 401 || out.status === 403) {
      throw new DshAuthError(`服务器要求授权（HTTP ${out.status}）。`);
    }
    if (!out.body) throw new Error(`${method} 失败：HTTP ${out.status}`);
    if (!("result" in out.body)) throw new Error(`${method} 收到了非响应帧`);
    if (!out.body.result.ok) {
      const error = out.body.result.error;
      throw new DshApiError(error.code, error.message, error.details);
    }
    return out.body.result.value as T;
  }

  // ---------- 流 ----------

  /** 建立（或复用）底层 WebSocket；长活流断开后由调用方收到 onError 并重开。 */
  connect(): void {
    if (this.disposed || this.ws || this.wsOpening || this.tlsFailure) return;
    this.stateListener?.("connecting");
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/api/remote.mux";
    const start = (tlsOptions: { ca?: string[] }): void => {
      this.wsOpening = false;
      if (this.disposed || this.tlsFailure || this.ws) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url, {
          handshakeTimeout: 8_000,
          headers: this.cookie ? { cookie: this.cookie } : {},
          ...tlsOptions,
        });
      } catch (error) {
        this.handleOpenFailure(error);
        return;
      }
      this.ws = ws;
      this.attachSocket(ws);
    };
    if (!this.transport.usesHttpsTrust) {
      start({});
      return;
    }
    this.wsOpening = true;
    void this.transport.webSocketTlsOptions(url).then(
      (options) => start(options),
      (error) => {
        this.wsOpening = false;
        if (this.disposed) return;
        this.handleOpenFailure(error);
      },
    );
  }

  private handleOpenFailure(error: unknown): void {
    if (this.disposed || this.tlsFailure) return;
    const tlsError = asTlsError(error);
    if (tlsError) {
      this.terminateWithTls(tlsError);
      return;
    }
    this.stateLog.report(
      "ws-open",
      `[ws] 打开失败：${error instanceof Error ? error.message : String(error)}`,
    );
    this.stateListener?.("disconnected");
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.tlsFailure || this.reconnectTimer) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(delay * 2, 15_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
  }

  /**
   * WSS 证书错误：以 `disconnected` + error 发一次并终结这条连接。
   * 置 `tlsFailure` 后关闭事件不能再发状态、重连或重复清理；错误消息只用安全分类。
   */
  private terminateWithTls(error: DshTlsError, ws?: WebSocket): void {
    if (this.disposed || this.tlsFailure) return;
    this.tlsFailure = error;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (ws && this.ws === ws) this.ws = undefined;
    this.log(`[ws] ${error.message}`);
    this.stateListener?.("disconnected", error);
    this.failOpenStreams();
    this.pendingOpens.length = 0;
    if (ws) {
      try {
        ws.terminate();
      } catch {
        // 已经结束的握手不需要重复终止。
      }
    }
  }

  private failOpenStreams(): void {
    const streams = [...this.streams.values()];
    this.streams.clear();
    for (const stream of streams) {
      stream.onError?.({ code: "stream/socket-closed", message: "连接已断开" }, "transport");
    }
  }

  private attachSocket(ws: WebSocket): void {

    ws.on("open", () => {
      if (this.disposed || this.tlsFailure || this.ws !== ws) return;
      this.retryDelay = 1_000;
      this.stateLog.clear("ws-open");
      this.stateLog.clear("ws-error");
      this.stateListener?.("connected");
      const pending = this.pendingOpens.splice(0);
      for (const item of pending) this.sendOpen(item.streamId, item.endpoint, item.args);
    });

    const received = () => {
      if (this.ws === ws) this.frameListener?.();
    };
    ws.on("ping", received);
    ws.on("message", (data) => {
      received();
      let frame: { type?: string; streamId?: string; value?: unknown; error?: RpcError };
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return; // 丢弃损坏帧
      }
      const stream = frame.streamId ? this.streams.get(frame.streamId) : undefined;
      if (!stream) return;
      if (frame.type === "item") stream.onItem(frame.value);
      else if (frame.type === "end") {
        this.streams.delete(frame.streamId!);
        stream.onEnd?.();
      } else if (frame.type === "error") {
        this.streams.delete(frame.streamId!);
        const error = frame.error ?? { code: "gateway/internal", message: "stream failed" };
        this.log(`[stream] 失败 ${error.code}: ${error.message}`);
        stream.onError?.(error);
      }
    });

    ws.on("error", (error) => {
      const tlsError = asTlsError(error);
      if (tlsError) {
        this.terminateWithTls(tlsError, ws);
        return;
      }
      this.stateLog.report(
        "ws-error",
        `[ws] 错误：${error instanceof Error ? error.message : String(error)}`,
      );
    });

    ws.on("close", () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      if (this.disposed || this.tlsFailure) return;
      this.stateListener?.("disconnected");
      this.failOpenStreams();
      this.scheduleReconnect();
    });
  }

  /** 打开一条逻辑流；返回取消句柄。未连接时会自动发起连接，open 帧排队补发。 */
  openStream(endpoint: string, args: unknown, callbacks: StreamCallbacks): StreamHandle {
    const streamId = randomUUID();
    this.streams.set(streamId, callbacks);
    if (!this.sendOpen(streamId, endpoint, args)) {
      this.pendingOpens.push({ streamId, endpoint, args });
      this.connect();
    }
    return {
      cancel: () => {
        this.streams.delete(streamId);
        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: "cancel", streamId }));
        }
      },
    };
  }

  private sendOpen(streamId: string, endpoint: string, args: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(
      JSON.stringify({ type: "open", streamId, endpoint, payload: { args } }),
    );
    return true;
  }

  // ---------- 高层封装 ----------

  listSessions(): Promise<{ items: SessionSummaryWire[] }> {
    return this.request(METHODS.sessionList, { _request: {} });
  }

  /**
   * 注册（或幂等取回）一个工作区：DSH Web 的会话按**工作区**分组，而分组不是
   * 按 cwd 推出来的——它是一张持久注册表（`workspace/create`，路径经 realpath
   * 归一做唯一性）。扩展此前只按 cwd 建会话，于是服务端**从没把会话记进任何
   * 工作区**，同一批会话在 DSH Web 端全部落在「未分组」。
   */
  createWorkspace(
    path: string,
    options: { readonly acceptInstallationDirectory?: boolean } = {},
  ): Promise<{ workspace?: { workspaceId?: string }; created?: boolean }> {
    return this.request("workspace/create", {
      request: {
        path,
        ...(options.acceptInstallationDirectory === true ? { acceptInstallationDirectory: true } : {}),
      },
    });
  }

  /**
   * `workspace/rename`：修改工作区标题（服务端要求非空，存储前会 trim）。
   * 回包是 `WorkspaceValue`（`{workspace}`），由调用方逐字段校验。
   */
  workspaceRename(workspaceId: string, title: string): Promise<unknown> {
    return this.request("workspace/rename", { request: { workspaceId, title } });
  }

  /**
   * `workspace/updateEnvironment`：用完整的新目录列表替换一个已保存环境的资源，
   * 主目录排第一。回包是 `EnvironmentValue`（`{environment}`）。
   *
   * 只用于 DSH 0.4.0-alpha.1 起带 `environments` 的 `workspace/follow` 基线；
   * 旧版没有这个端点，调用方须先以 `workspace/follow` 的完整基线确认代际。
   */
  workspaceUpdateEnvironment(
    environmentId: string,
    resources: readonly WorkspaceDirectoryResource[],
    options: { readonly acceptInstallationDirectory?: boolean } = {},
  ): Promise<unknown> {
    return this.request("workspace/updateEnvironment", {
      request: {
        environmentId,
        resources,
        ...(options.acceptInstallationDirectory === true ? { acceptInstallationDirectory: true } : {}),
      },
    });
  }

  /**
   * `workspace/checkResources`：问 Host 这些目录资源此刻哪些不可用（按给出顺序）。
   * 列表不必属于任何已保存环境；回包是 `EnvironmentResourcesCheckValue`（`{unavailable}`）。
   */
  workspaceCheckResources(
    resources: readonly WorkspaceDirectoryResource[],
  ): Promise<unknown> {
    return this.request("workspace/checkResources", { request: { resources } });
  }

  /**
   * 新建会话。
   *
   * 契约（`dsh-api-session-controller` 的 `create`）**只接受两者之一**：
   * 给了 `workspaceId` 就按那个工作区的路径建会话并把会话记进工作区；
   * 只给 `cwd` 建出来的会话不属于任何工作区（Web 端显示为未分组）。
   * 同时给两个会被网关以 `gateway/bad-request` 拒绝。
   *
   * 第一个参数收字符串是给探针脚本用的（`createSession(process.cwd())`）：
   * 那些脚本要的是「按 cwd 建一条临时会话」，与工作区分组无关。
   */
  createSession(
    target: string | { workspaceId?: string; cwd?: string; agentPreset?: string },
    sessionId?: string,
  ): Promise<{ sessionId: string; agentPreset?: string }> {
    const wanted = typeof target === "string" ? { cwd: target } : target;
    // `agentPreset` 与 `workspaceId`/`cwd` **可以同时给**（契约
    // `SessionCreateRequest` 里它们是并列的可选字段）：一个决定会话落哪个目录、
    // 一个决定它用哪套组装。没给就由服务端按自己的默认预设组装。
    const preset = wanted.agentPreset ? { agentPreset: wanted.agentPreset } : {};
    const request = wanted.workspaceId
      ? { workspaceId: wanted.workspaceId, ...preset, ...(sessionId ? { sessionId } : {}) }
      : { cwd: wanted.cwd ?? "", ...preset, ...(sessionId ? { sessionId } : {}) };
    return this.request(METHODS.sessionCreate, { request });
  }

  /**
   * 部署提供的 agent 预设名单（`agentPresets/list`）。
   *
   * 返回值**刻意是 `unknown`**：形状由 `dsh/projections.ts` 的
   * `agentPresetsFromList` 逐字段收窄（那是个纯函数，离线可断言）——客户端这一层
   * 只负责把线格式原样带回来，不猜形状。
   */
  listAgentPresets(): Promise<unknown> {
    return this.request("agentPresets/list", {});
  }

  /**
   * 进程级的权限目录（`permissionPresets/catalog`）。
   *
   * 契约：`PermissionCatalog` = `{options, defaultOptions, defaultPreset}`，**零形参**
   * （`⟨C⟩` 快照里 `params: []`，与 `agentPresets/list` 同形）。官方前端只把它当
   * 「当前可选档位」的来源：`options` 里有 `auto` 就说明实验性的 Auto review 集成
   * 在世（`PermissionPresetService.names` = 配置表 + 在世时的 `auto`）。
   *
   * 返回值同样**刻意是 `unknown`**：形状由 `dsh/projections.ts` 的
   * `permissionCatalogHasAuto` 收窄，这一层只负责把线格式带回来。
   */
  permissionCatalog(): Promise<unknown> {
    return this.request("permissionPresets/catalog", {});
  }

  /** 只读活 Agent 的组装身份，不在会话日志里选定预设。 */
  async composedAgentPreset(agentId: string): Promise<string | undefined> {
    const id = await this.request<unknown>("agentPresets/composed", { agentId });
    return typeof id === "string" && id ? id : undefined;
  }

  /**
   * 给尚未锁定的会话换 agent 预设（`agentPresets/select`）。
   *
   * 参数名 `agentId` 是网关对「Agent 形参」的统一接线（会话 id 就是 agent 身份）。
   * 返回**生效的 preset id**（服务端可能按 id 归一）。
   */
  selectAgentPreset(agentId: string, agentPreset: string): Promise<string> {
    return this.request("agentPresets/select", { agentId, agentPreset });
  }

  /**
   * 提交一轮对话。
   *
   * `requestId` 由客户端铸造，是**唯一的关联身份**：Host 会把它写进 durable
   * `user/message` 的 `source.rpcId`，队列里的那一条也带（当前服务端是
   * `inbox` 投影消息的 `source.rpcId`，2026-09-09 之前是
   * `SessionQueuedItem.rpcId`，见 `queueView.ts`）。
   * 调用方因此能凭它把「服务端队列里的这一条」对回「用户当时真正输入的文本」——
   * 这里的内容块已经把文件上下文内联进正文了，队列回显不足以还原输入框。
   */
  prompt(
    sessionId: string,
    content: unknown[],
    mode: "queue" | "steer" = "queue",
    requestId: string = randomUUID(),
  ): Promise<{ accepted: true }> {
    return this.request(
      METHODS.sessionPrompt,
      {
        request: {
          requestId,
          sessionId,
          mode,
          content,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
      120_000,
    );
  }

  cancel(sessionId: string): Promise<{ accepted: true }> {
    return this.request(METHODS.sessionCancel, { request: { sessionId } });
  }

  /**
   * 唤醒空闲会话按原序消费已有 inbox（`session/resumeQueue`，0.4.0-alpha.1 起）。
   *
   * 不插入新消息，也不摘队列；已在运行或 inbox 为空时服务端幂等返回。旧服务端没有这条
   * 路由，只有调用方拿到肯定缺路由才把它记成「旧代没有」——业务拒绝与传输失败都不算。
   */
  resumeQueue(sessionId: string): Promise<{ accepted: true }> {
    return this.request(METHODS.sessionResumeQueue, { request: { sessionId } });
  }

  /**
   * 被动等待会话停稳（`session/wait`，0.2.2-alpha.2 起）。
   *
   * `reason === 'idle'` 是服务端在确认无待处理交互、且 `agent.whenIdle()` 完成后的肯定
   * 结论；`input-required` 与 `timeout` 都不是空闲。`maxMessages: 1` 只取最小输出窗口，
   * 调用方不消费 output。旧服务端缺这条路由时由调用方按「没等到」处理，不回退重发。
   */
  sessionWait(sessionId: string, timeoutMs: number): Promise<{ reason?: string }> {
    return this.request(METHODS.sessionWait, { request: { sessionId, timeoutMs, maxMessages: 1 } });
  }

  /**
   * 续发可继续子代理：rc.2 仅按目标会话授权，不再发送父地址和 mode。
   * 只有网关在执行前拒绝 request 形状时才切换代际；复用 requestId，并记住成功格式。
   */
  async promptSubagent(
    parentSessionId: string,
    childSessionId: string,
    content: unknown[],
    delivery: "queue" | "steer",
    requestId: string = randomUUID(),
  ): Promise<{ messageId: string }> {
    const request = {
      requestId,
      childSessionId,
      delivery,
      content,
      clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    const send = (format: "current" | "legacy") => this.request<{ messageId: string }>(
      "subagents/prompt",
      { request: format === "current" ? request : { ...request, parentSessionId, mode: "continuable" } },
    );
    const preferred = this.subagentPromptFormat;
    try {
      const result = await send(preferred);
      this.subagentPromptFormat = preferred;
      return result;
    } catch (error) {
      const details = error instanceof DshApiError ? error.details : undefined;
      if (!(error instanceof DshApiError) || error.code !== "gateway/input-invalid"
        || !details || typeof details !== "object"
        || !("endpoint" in details) || details.endpoint !== "subagents/prompt"
        || !("field" in details) || details.field !== "request") throw error;
      const alternate = preferred === "current" ? "legacy" : "current";
      const result = await send(alternate);
      this.subagentPromptFormat = alternate;
      return result;
    }
  }

  /** 新停止端点优先；仅明确缺路由时兼容旧父地址端点，受理后仍等待服务端状态收敛。 */
  async interruptSubagent(
    childSessionId: string,
    parentSessionId: string,
  ): Promise<{ accepted: true }> {
    const send = (format: "current" | "legacy") => format === "current"
      ? this.request<{ accepted: true }>("subagents/interruptByUser", { childSessionId })
      : this.request<{ accepted: true }>("subagents/interruptByParent", {
        childSessionId,
        parentSessionId,
        mode: "continuable",
      });
    const preferred = this.subagentInterruptFormat;
    try {
      const result = await send(preferred);
      this.subagentInterruptFormat = preferred;
      return result;
    } catch (error) {
      if (!endpointAbsent(error)) throw error;
      const alternate = preferred === "current" ? "legacy" : "current";
      const result = await send(alternate);
      this.subagentInterruptFormat = alternate;
      return result;
    }
  }

  /**
   * 读取一个会话的投影值快照（`session/projections`，参数 `{sessionId}`）。
   *
   * 调用方（`controller` 的目录 / 父目录补齐）取 `values.subagentCatalog` 与水位
   * （`asOfSeq` / `kind`）；失败（含旧服务端没有这条路由的 404）由调用方兜住，
   * 不抛出去。
   *
   * 返回值形状按官方 `SessionProjectionsValue` 收窄：
   * - `{kind: 'sequenced', asOfSeq, values}` = 该会话的精确基线（可比较水位）；
   * - `{kind: 'migration-required', values}` = 迁移前的**无序号缓存提示**，只能补缺、
   *   不能宣称权威（见 `docs/design-projections.md`）；
   * - `null` = 会话不存在。
   * 旧服务端可能不给 `kind`，此时有 `asOfSeq` 就按有序基线处理。
   */
  sessionProjections(sessionId: string): Promise<{
    kind?: "sequenced" | "migration-required";
    asOfSeq?: number;
    values?: Record<string, unknown>;
  } | null> {
    return this.request("session/projections", { request: { sessionId } });
  }

  /**
   * 人的后台任务停止请求（`job/kill`，契约
   * `@deepseek-ai/dsh-api-job-controller/types` 的 `JobKillRequest` / `JobKillValue`）。
   *
   * 受理 ≠ 已停：回包只说「请求收下了」（`requested`）或「任务恰好已经收场」
   * （`already-finished`），行状态的真正收敛仍由 `job/list` 名册帧推过来
   * （与官方 `JobListInjected.killJob` 的注释同一口径）。失败（含旧服务端
   * 没有 `job` 命名空间的 404、`job/not-found`）由调用方如实回给界面。
   */
  killJob(sessionId: string, jobId: string): Promise<{ outcome?: string }> {
    return this.request(METHODS.jobKill, { request: { sessionId, jobId } });
  }

  /**
   * 全部自动化任务（`schedule/catalog`，零形参）。
   *
   * 契约给的是**全局目录**：每条带投递目标 / 相关会话、`status` 与最近一次投递。
   * 本扩展原样收下整份目录（见 controller 的 `loadSchedules`），「本会话」只是界面上
   * 的派生筛选（`scheduleForSession`）——宿主侧不按窗口过滤，全局视图与全局操作因此
   * 不必再打第二次请求，也不会被当前会话拦住。
   *
   * 返回值刻意是 `unknown`：形状由 `dsh/scheduleView.ts` 的
   * `scheduleEntriesFromCatalog` 逐字段收窄（纯函数，离线可断言）。
   */
  scheduleCatalog(): Promise<unknown> {
    return this.request(METHODS.scheduleCatalog, {});
  }

  /**
   * 一条任务的**已保存投递记录**（`schedule/history`）。
   *
   * `limit` 是必填整数、1–100（服务端对区间外的值回 `invalid_rule`，不猜默认值）；
   * `before` 是上一页最旧一条的 messageId（**排他**游标），不给就是最新一页。
   * 一次性的「任务不存在」与「游标失效」都**正常返回**（`code` 在信封里），不是异常。
   */
  scheduleHistory(
    sessionId: string,
    id: string,
    limit: number,
    before?: string,
    modern = false,
  ): Promise<unknown> {
    return this.request(METHODS.scheduleHistory, {
      request: { ...(modern ? {} : { sessionId }), id, limit, ...(before !== undefined ? { before } : {}) },
    });
  }

  /**
   * 改一条任务的运行时间（比较并交换：新代 edit，旧代 update）。
   *
   * 新目录用 `revision.updatedAt` 比较，缺失明确发 null；旧目录才用完整规则 `expected`。
   * 新代直接返回目录条目，旧代返回 `updated`，冲突均带 `code`；统一在
   * `scheduleView.ts` 的 `scheduleUpdateOutcome` 收窄，不尝试另一个变更端点。
   */
  scheduleUpdate(
    sessionId: string,
    id: string,
    expected: Record<string, unknown>,
    change: unknown,
    revision?: { updatedAt?: string },
  ): Promise<unknown> {
    if (revision) return this.request(METHODS.scheduleEdit, {
      request: { id, action: "update", patch: { timing: change }, expectedUpdatedAt: revision.updatedAt ?? null },
    });
    return this.request(METHODS.scheduleUpdate, {
      request: { sessionId, id, expected, change },
    });
  }

  /**
   * 删掉一条自动化任务（新目录走 `schedule/edit`，旧目录保留 `schedule/delete`）。
   *
   * 删除是**硬删**：任务行与它的投递记录一起没了，不再触发、也不再出现在目录里；
   * 原会话与已排队的消息不受影响。任务本来就不在时回 `{deleted: false,
   * code: 'schedule_not_found'}`——那是正常结果，不是异常。
   */
  scheduleDelete(sessionId: string, id: string, revision?: { updatedAt?: string }): Promise<unknown> {
    if (revision) return this.request(METHODS.scheduleEdit, {
      request: { id, action: "delete", expectedUpdatedAt: revision.updatedAt ?? null },
    });
    return this.request(METHODS.scheduleDelete, { request: { sessionId, id } });
  }

  /**
   * 手动创建一条任务（`schedule/create`，参数 `{request: ScheduleCreateRequest}`）。
   *
   * 请求体就是契约原文：`{title, prompt, timing, target?}`。`target` 缺省时服务端按
   * `new_once` 处理（首次投递新建一个会话、之后复用）；**不要**替它补一个默认值——那会
   * 让「省略」与「显式 new_once」这两种写法在扩展里失去区分。
   *
   * 失败由网关抛 `schedule/input-invalid`（`details.code` 是稳定原因）或
   * `schedule/target-archived`；统一在 `scheduleView.ts` 的 `scheduleFailureCode` 收窄。
   */
  scheduleCreate(request: unknown): Promise<unknown> {
    return this.request(METHODS.scheduleCreate, { request });
  }

  /**
   * 立即投递一次（`schedule/run`，参数 `{request: {id}}`）。
   *
   * 它**不是**一次计划变更：不消耗、也不移动原来的计划时刻；`executionActive` 或
   * 投递间隔未到时服务端会以 `{code:'schedule_execution_pending'}` /
   * 输入错误拒绝，目标会话已归档时抛 `schedule/target-archived`。成功时返回任务当前
   * 目录条目（可能带新的 `executionActive` / `deliveryFloorEndsAt`）。
   */
  scheduleRun(id: string): Promise<unknown> {
    return this.request(METHODS.scheduleRun, { request: { id } });
  }

  /**
   * 读取投递限制（`schedule/deliveryLimits`，**零形参**，只读、不加载也不激活任何任务）。
   *
   * 当前唯一成员是 `newSessionIntervalSeconds`（每次新建会话的最小间隔）。本扩展不新增
   * 同名配置：服务端给的默认值就是权威值。它同时是零副作用的「有没有新代管理端点」探针。
   */
  scheduleDeliveryLimits(): Promise<unknown> {
    return this.request(METHODS.scheduleDeliveryLimits, {});
  }

  /**
   * 新代（`schedule/edit`）的一次通用编辑：`patch` 只带**要改的**字段。
   *
   * 与 `scheduleUpdate` 的区别是这里接受完整的 `SchedulePatch`（`title` / `prompt` /
   * `timing` / `target` / `active`），而不是只有运行时间。`expectedUpdatedAt` 由调用方
   * 传入**用户开始编辑时看到的**那个值（缺失时明确发 `null`），不在宿主侧现读——现读会
   * 把「保存时才发现别人改过」变成静默覆盖。
   */
  scheduleEditPatch(
    id: string,
    patch: Record<string, unknown>,
    expectedUpdatedAt: string | null,
  ): Promise<unknown> {
    return this.request(METHODS.scheduleEdit, {
      request: { id, action: "update", patch, expectedUpdatedAt },
    });
  }

  /**
   * 移除一条排队 / 插话消息（`SessionUpdateQueueRequest`，action `{kind:'remove'}`）。
   * 服务端随后会重发队列（当前服务端重发 `inbox` 投影），界面以它为准。
   */
  updateQueueRemove(sessionId: string, itemId: string): Promise<{ accepted: true }> {
    return this.request(METHODS.sessionUpdateQueue, {
      request: { sessionId, itemId, action: { kind: "remove" } },
    });
  }

  /**
   * 把一条**排队中**的消息改成插话（`action {kind:'steer'}`），语义见
   * `dsh-api-session-controller` 的 `SessionQueueAction`。
   *
   * 服务端要求 agent 正在运行，否则报 `session/steer-unavailable`——调用方按官方
   * 口径把这一类拒绝当**静默 no-op**（队列本身就是权威，拒绝意味着状态没变）。
   */
  updateQueueSteer(sessionId: string, itemId: string): Promise<{ accepted: true }> {
    return this.request(METHODS.sessionUpdateQueue, {
      request: { sessionId, itemId, action: { kind: "steer" } },
    });
  }

  rename(sessionId: string, title: string): Promise<{ title: string }> {
    return this.request(METHODS.sessionRename, { request: { sessionId, title } });
  }

  /**
   * 归档会话：从工作区分组移出（`WorkspaceArchiveValue`）。
   * 权威归档集合经 `workspace/follow` 流的 baseline / `archived` 增量下发。
   */
  archiveSession(sessionId: string): Promise<{ archivedSessionIds: string[] }> {
    return this.request("workspace/archiveSession", { request: { sessionId } });
  }

  /**
   * 一次归档一个工作区的全部未归档会话（`workspace/archiveAllSessions`，DSH 0.2.3-alpha.4 起）。
   * 回包是 `WorkspaceArchiveAllSessionsValue`（完整归档集合与本次新增归档的 id），成功与否由
   * 调用方按请求结果处理，权威归档集合仍以 `workspace/follow` 的 `archived` 帧为准。
   */
  archiveAllSessions(workspaceId: string): Promise<unknown> {
    return this.request("workspace/archiveAllSessions", { request: { workspaceId } });
  }

  /**
   * 永久删除一个会话及其子代理、侧边对话（`workspace/deleteSession`，DSH 0.4.1-alpha.2 起）。
   * 回包是 `WorkspaceDeleteSessionValue`（`{deletedSessionIds}`），请求的会话排第一，
   * 其后是本次实际删除的关联会话；形状由调用方逐字段校验。
   */
  deleteSession(sessionId: string): Promise<{ deletedSessionIds?: unknown }> {
    return this.request("workspace/deleteSession", { request: { sessionId } });
  }

  /**
   * 恢复归档会话：移回工作区分组（与归档同一个 `WorkspaceArchiveValue`，回权威归档集合）。
   * 请求体同样只有 `sessionId`。
   */
  unarchiveSession(sessionId: string): Promise<{ archivedSessionIds: string[] }> {
    return this.request("workspace/unarchiveSession", { request: { sessionId } });
  }

  /**
   * 往前取一页历史（`session/events`，旧服务端回退 `session/page`）。地址与
   * `followSession` 同一套：`subagent` 给出时用子代理地址（普通会话地址取不到
   * 子代理会话的分页）。
   */
  page(
    sessionId: string,
    throughSeq: number,
    beforeSeq: number,
    maxMessages = 50,
    subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" },
  ): Promise<{ records: unknown[]; hasMore: boolean }> {
    const address = subagent
      ? {
          kind: "subagent" as const,
          parentSessionId: subagent.parentSessionId,
          childSessionId: sessionId,
          mode: subagent.mode,
        }
      : { kind: "session" as const, sessionId };
    return this.requestRenamed("history", METHODS.sessionEvents, METHODS.sessionPage, {
      request: { address, throughSeq, beforeSeq, maxMessages },
    });
  }

  /**
   * 读取部署级模型目录。
   *
   * 新代端点是 `models/catalog`（0.2.3-alpha.4 起，设置控制器；目录与部署默认模型
   * 不再挂在会话上），旧代仍是 `session/modelCatalog`。两者参数为空对象、回包形状
   * 相同（`{default, routableProviders, groups, failures}`），差异只在端点名。
   * 首次优先新名，仅「端点不可用」的肯定证据才回退；成功后记住可用的一侧。
   */
  modelCatalog(): Promise<{ groups: ModelGroupWire[]; failures?: unknown[] }> {
    return this.requestRenamed("models", METHODS.modelsCatalog, METHODS.sessionModelCatalog, {});
  }

  /**
   * Host 是否能把它那边的文件交给原生桌面打开。
   *
   * 0.2.3-alpha.4 起是 `desktopFiles/canOpen`（`@deepseek-ai/dsh-api-workspace-files`），
   * 旧代是 `session/canOpenWorkspacePath`；两者都零形参、回 boolean，语义相同（只说明
   * 「这个 Host 有没有桌面能力」，不代表扩展宿主能在本机打开同一路径）。
   */
  canOpenHostPath(): Promise<boolean> {
    return this.requestRenamed("desktopFiles", METHODS.desktopFilesCanOpen, METHODS.sessionCanOpenWorkspacePath, {});
  }

  /**
   * 请求 Host 原生打开 / 在文件管理器中展开一个路径。
   *
   * 参数与结果新旧同形（新 `DesktopFileOpenRequest` / 旧
   * `SessionOpenWorkspacePathRequest`），只是端点名换代；路径必须由 Host 自己能复核
   * 映射，客户端的任务只是把执行世界的绝对路径原样递过去。
   */
  openHostPath(path: string, action?: "open" | "reveal"): Promise<unknown> {
    return this.requestRenamed("desktopFiles", METHODS.desktopFilesOpen, METHODS.sessionOpenWorkspacePath, {
      request: { path, ...(action === "reveal" ? { action } : {}) },
    });
  }

  /** 只用于参数、结果完全同形的改名端点。最多换名一次，两边都失败时不污染记忆。 */
  private async requestRenamed<T>(
    family: keyof DshClient["endpointRoutes"],
    current: string,
    legacy: string,
    args: Record<string, unknown>,
  ): Promise<T> {
    const methods = { current, legacy };
    let route = this.endpointRoutes[family];
    let result: T;
    try {
      result = await this.request<T>(methods[route], args);
    } catch (error) {
      if (!endpointRemoved(error)) throw error;
      route = route === "current" ? "legacy" : "current";
      result = await this.request<T>(methods[route], args);
    }
    this.endpointRoutes[family] = route;
    return result;
  }

  /**
   * 读一条会话当前的 goal 视图（**含进程内 `activation`**）。
   *
   * 契约（0.2.2-rc.1，`@deepseek-ai/dsh-goal` 的 Remote 描述符）：
   * `goals/get(agentId)`，唯一的线参数名就是 `agentId`（网关按声明的名字严格校验）；
   * 返回 `GoalView | undefined`。官方 Web 的 goal 授权源走的就是它
   * （`packages/client/ui-goal/src/client/index.ts` 的 `getGoal` → `ctx.remote.goals.get`）。
   *
   * 为什么单独一个 RPC：`GoalProjection` 里**没有** `activation`（官方注释写明它是
   * 进程内、从不持久化），只有 `GoalView` 才带。返回值形状由
   * `dsh/projections.goalActivationFromView` 校验，这里只负责取回。
   *
   * 旧服务端没有这个端点时回 404，调用方按 `endpointAbsent` 认成「这一版没有」。
   */
  getGoal(sessionId: string): Promise<unknown> {
    return this.request(METHODS.goalGet, { agentId: sessionId });
  }

  /**
   * 目标条操作：与官方 `ui-goal` 的 `GoalBar` 一致走 `goals/*` Remote，
   * 不再用 `/goal pause|resume|clear|edit` 命令，避免在对话里留下命令节点。
   *
   * 线参数：`pause` / `resume` / `clear` 是 `{agentId, ref}`；`edit` 另有
   * `{request: {objective}}`。`ref` 是 CAS 身份（`id` + `revision`），
   * 目标已被别的窗口改动时服务端会拒绝，由调用方按失败处理。
   */
  goalPause(sessionId: string, ref: GoalRefView): Promise<unknown> {
    return this.request(METHODS.goalPause, { agentId: sessionId, ref });
  }

  goalResume(sessionId: string, ref: GoalRefView): Promise<unknown> {
    return this.request(METHODS.goalResume, { agentId: sessionId, ref });
  }

  goalClear(sessionId: string, ref: GoalRefView): Promise<unknown> {
    return this.request(METHODS.goalClear, { agentId: sessionId, ref });
  }

  goalEdit(sessionId: string, ref: GoalRefView, objective: string): Promise<unknown> {
    return this.request(METHODS.goalEdit, { agentId: sessionId, ref, request: { objective } });
  }

  /**
   * 读取设置总览。
   *
   * 新会话在第一次对话前 `modelSelection` 投影是 `{lastUsed:null,next:null}`，
   * 但 agent 实际会用 `agent-default-model` 设置里的选择——从那里取，
   * 界面才不会在开场时只能说「默认模型」。
   */
  settingsDescribe(): Promise<{ namespaces?: { ns: string; value?: unknown }[] }> {
    return this.request("settings/describe", {});
  }

  /**
   * 切换模型 / 思考深度。
   *
   * 报文字段是**扁平**的（`SessionSelectModelRequest extends ModelSelection { sessionId }`），
   * 不是嵌在 `selection` 里——网关严格校验字段名，写错会得到 `gateway/arguments-invalid`。
   */
  selectModel(
    sessionId: string,
    provider: string,
    model: string,
    reasoningEffort?: string,
  ): Promise<{ selected: { provider: string; model: string; reasoningEffort?: string } }> {
    return this.request(METHODS.sessionSelectModel, {
      request: {
        sessionId,
        provider,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
      },
    });
  }

  /**
   * 打开会话事件流（含逐 token 增量，必须带 `assistantStream: true`）。
   *
   * 注意**没有** `beforeSeq` 这个参数：它属于历史分页（`session/events` / 旧名 `session/page`）的请求
   * （`SessionPageRequest`），不在 `session/follow` 的契约里。此前这里带了一个
   * 从没有人传过的 `beforeSeq` 选项——那种「多给一个字段」的写法一旦有人用上，
   * 就会撞上与 `assistantStream: false` 同一道边界校验（见 `SessionFollowRequest`）。
   * 往前翻历史走 `page()`。
   *
   * `subagent` 给出时用**子代理地址**打开（`{kind:'subagent', …}`）：地址是宿主
   * 鉴权的一部分，`mode` 必须是子代理的真实模式，硬编码 `continuable` 打开
   * one-shot 子代理会被 `subagent/unauthorized` 拒绝。
   *
   * `activate: true` 是 0.2.2-alpha.2 起的新字段：那一版把 follow 改成**默认只读**
   * （不再顺手激活会话），官方 Web 客户端显式要求激活；不传的话，打开一条准备好的
   * 会话不会再把它恢复成活的 Agent。旧服务端没有这个字段，但网关对 `request` 内的
   * 未知字段是**剥离**而不是拒绝（见 `SessionFollowRequest`），所以两代同发。
   */
  followSession(
    sessionId: string,
    callbacks: StreamCallbacks,
    subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" },
  ): StreamHandle {
    const address = subagent
      ? {
          kind: "subagent" as const,
          parentSessionId: subagent.parentSessionId,
          childSessionId: sessionId,
          mode: subagent.mode,
        }
      : { kind: "session" as const, sessionId };
    return this.openStream(
      STREAMS.sessionFollow,
      { request: sessionFollowRequest(address) },
      callbacks,
    );
  }

  followControl(callbacks: StreamCallbacks): StreamHandle {
    return this.openStream(STREAMS.sessionControl, {}, callbacks);
  }

  /**
   * 跟随某个会话看得见的后台任务名册（`job/list`，0.1.7-alpha.1 起的新通道）。
   *
   * 帧是**整表替换**的 `{type:'rows', jobs}`：打开时一帧、之后每次生命周期变化一帧。
   * 参数名与其它流一致，是 `request`（网关只认这一个字段名）。
   */
  followJobs(sessionId: string, callbacks: StreamCallbacks): StreamHandle {
    return this.openStream(STREAMS.jobList, { request: { sessionId } }, callbacks);
  }

  /**
   * 跟随**一个后台任务的保留输出**（`job/follow`）：打开一帧 `opened`（锚点偏移），
   * 之后是合并过的 `output` 批次，任务收场且环排空后一帧 `status`，随后流结束。
   *
   * `from` 是**续传游标**（上一帧的 `next`）：只在「断线重连接着看」时给。
   * 第一次观察刻意**不带**它——服务端会从环里最旧的保留字节锚起，而
   * `opened.from > 0` 正是「开头已经被淘汰」的信号（界面据此给「较早输出已丢弃」），
   * 传 `0` 会把这个信号抹掉。
   *
   * 失败照旧走 `callbacks.onError`：旧服务端根本没有 `job` 命名空间（404）、
   * 名册里已经没有这个任务（`job/not-found`）都从这里出来，调用方如实转给界面。
   */
  followJob(
    sessionId: string,
    jobId: string,
    callbacks: StreamCallbacks,
    from?: number,
  ): StreamHandle {
    return this.openStream(
      STREAMS.jobFollow,
      { request: { sessionId, jobId, ...(from !== undefined ? { from } : {}) } },
      callbacks,
    );
  }

  /**
   * 观察一个已提交工具结果的**当前值**（`toolResults/watch`，stream）。
   *
   * 端点与参数逐字对过官方 0.2.2-rc.1：`{request: {sessionId, seq}}`。它不是
   * durable 事件或投影——只读当前会话实例的内存表，结果被淘汰 / 会话实例离开注册表
   * 时推 `{available:false}`。客户端**不缓存历史值**：关闭这条流即释放。
   */
  watchToolResult(sessionId: string, seq: number, callbacks: StreamCallbacks): StreamHandle {
    return this.openStream(STREAMS.toolResultWatch, { request: { sessionId, seq } }, callbacks);
  }

  /**
   * 跟随一个执行世界文件 / 目录的变更（`workspaceFiles/changes`，stream）。
   *
   * args 由 `HostFileAccess.watch` 拼好并协商：0.4.0-alpha.2 起是
   * `{workspaceFileScopeId, location: { path }}`（要求执行世界绝对路径），旧版是平铺
   * `path`。帧由 `HostFileAccess.watch` 验形状，这里只转原样。
   */
  watchWorkspaceFile(
    args: Record<string, unknown>,
    callbacks: {
      readonly onFrame: (frame: unknown) => void;
      readonly onEnd?: () => void;
      readonly onError?: (error: unknown) => void;
    },
  ): StreamHandle {
    return this.openStream("workspaceFiles/changes", args, {
      onItem: callbacks.onFrame,
      ...(callbacks.onEnd ? { onEnd: callbacks.onEnd } : {}),
      ...(callbacks.onError ? { onError: (error) => callbacks.onError?.(error) } : {}),
    });
  }

  /**
   * 打开主机事件流。审批与提问都只从这里来，**收到 waterfall 必须回复**，
   * 否则请求会一直挂着（重连还会重投递，需按 eventId 幂等）。
   */
  openEvents(callbacks: StreamCallbacks): StreamHandle {
    return this.openStream(STREAMS.events, {}, callbacks);
  }

  answerEvent(clientId: string, eventId: string, outcome: RemoteEventOutcome): Promise<unknown> {
    return this.request(METHODS.eventsResult, { clientId, eventId, outcome });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const ws = this.ws;
    this.ws = undefined;
    if (ws) {
      try {
        ws.close();
      } catch {
        try {
          ws.terminate();
        } catch {
          // socket 已结束。
        }
      }
    }
    this.transport.dispose();
  }
}

// ---------- 线格式的会话摘要 ----------

export interface SessionSummaryWire {
  sessionId: string;
  updatedAt: number;
  running?: boolean;
  blank?: boolean;
  cwd?: string;
  parentSessionId?: string;
  origin?: string;
  agentPreset?: string;
  projections?: { kind?: "cached" | "sequenced"; asOfSeq: number; values: Record<string, unknown> };
}

/**
 * `session/follow` 的请求体（见 `DshClient.followSession`）。
 *
 * 单独抽出来是为了让它可被离线断言：`activate` 只影响服务端的后台激活，写丢在界面上
 * 没有任何报错，只会表现成「打开的会话停在只读历史、后台不恢复」。
 *
 * - `activate: true`：0.2.2-alpha.2 起 follow 默认只读，必须显式要求激活；旧服务端没有
 *   这个字段，但网关对 `request` 内的未知字段是剥离，不会拒绝。
 * - `maxMessages: 60`：够渲染一屏多的上下文，又不至于每次打开会话都把整段历史搬过来；
 *   往前翻页用 `page()`。
 * - `assistantStream: true`：逐 token 增量的唯一开关（字面量，不是布尔）。
 */
export function sessionFollowRequest(address: SessionAddress): SessionFollowRequest {
  return {
    address,
    activate: true,
    maxMessages: 60,
    assistantStream: true,
  };
}

/**
 * 对话引用候选（`sessionReferenceResolver/candidates` 的线格式）。
 *
 * 契约：`@deepseek-ai/dsh-session-reference/lib/types/types.d.ts` 的
 * `SessionReferenceMentionCandidate`——`mention` 是服务端铸好的规范 token
 * （`@[label](dsh-session:…)`），客户端原样插进正文即可，服务端在消息进入
 * 模型前把它换成被引用会话的快照。
 */
export interface SessionReferenceCandidateWire {
  sessionId: string;
  label: string;
  cwd?: string;
  /** 与发起会话同一工作目录（服务端算好的，客户端不比较路径）。 */
  sameWorkspace?: boolean;
  /** 源会话创建时间（epoch ms）。 */
  createdAt?: number;
  /** 规范 mention token。 */
  mention: string;
}

export interface ModelGroupWire {
  id: string;
  name: string;
  models: {
    id: string;
    name: string;
    description?: string;
    contextWindow?: number;
    reasoning?: { efforts: { id: string; name: string }[]; defaultEffort?: string };
  }[];
}
