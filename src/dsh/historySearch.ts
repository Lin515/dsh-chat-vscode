/**
 * 宿主侧的历史全文搜索（每个窗口至多一条 `session/searchStream`）。
 *
 * 分工：
 * - 界面只发「查什么 / 看哪种归档 / 加载更多 / 取消」，并铸单调的 `searchId`；
 * - 宿主负责开流、严格解码（`shared/sessionSearch`）、累积**全部**服务端命中（含当前范围外的，
 *   供 `seen` 续页去重）、按窗口**此刻**的 `history` 权威范围与归档过滤后才回帧；
 * - 范围 / 列表变化只重滤已到的命中并视情况继续；换词 / 归档切换 / 关闭 / 断线 / 换线 / 关窗
 *   取消当前流并让旧世代回调全部作废（`disposed` + `pageToken` 双判据）。
 *
 * 续页照官方 `WorkspaceBrowser`：首窗 `{query,archived}`；续页带 `expanded:true`、
 * `seen:[此前全部命中 id]`、`continuation:true`。当前范围里仍没有任何命中时，
 * 若服务端还有更多且连续空页未达上限就自动续页；到上限仍保留 `hasMore` 与手动续页入口，
 * 所以「第一窗全在范围外」既不会误报无结果，也不会无限翻页。
 */
import type { HostToWebview } from "../shared/ipc";
import { isRecord } from "../shared/jsonValue";
import {
  SESSION_SEARCH_NO_PROGRESS_LIMIT,
  decodeSessionSearchFrame,
  isSessionSearchArchived,
  normalizeSessionSearchQuery,
  sessionSearchEndpointGone,
  type SessionSearchArchived,
  type SessionSearchHit,
  type SessionSearchProgressState,
  type SessionSearchResultFrame,
  type SessionSearchServerFrame,
  type SessionSearchStatus,
} from "../shared/sessionSearch";
import type { DshClient } from "./client";

export interface HistorySearchPorts {
  /** 窗口此刻的权威可见会话 id（来自 `history` 投影并按归档筛选）。 */
  scopeIds(viewId: string, archived: SessionSearchArchived): ReadonlySet<string>;
  emit(viewId: string, frame: HostToWebview): void;
  log(line: string): void;
  /** 当前连接；未连接 / 已释放时为 undefined。 */
  client(): Pick<DshClient, "openStream"> | undefined;
}

interface ActiveSearch {
  readonly viewId: string;
  readonly searchId: number;
  readonly query: string;
  readonly archived: SessionSearchArchived;
  handle?: { cancel(): void };
  /** 每开一页 +1；回调只认自己那一页的号。 */
  pageToken: number;
  pageInFlight: boolean;
  /** 本页已经收到 `done` 或已失败；同 token 的迟到 `end` / 帧不再处理。 */
  pageSettled: boolean;
  loadingMore: boolean;
  disposed: boolean;
  /** 服务端已经返回过的全部命中 id（含范围外的），续页 `seen` 取它。 */
  seen: Set<string>;
  /** 服务端返回过的全部命中，按到达顺序去重；过滤在发帧时现算。 */
  hits: SessionSearchHit[];
  status: SessionSearchStatus;
  hasMore: boolean;
  complete: boolean;
  progress?: SessionSearchProgressState;
  /** 连续在当前范围内没有可见命中的整页数。 */
  noProgress: number;
  /** 最近一次过滤用的权威 id 集（用于识别范围变化并重置无进展计数）。 */
  scope?: ReadonlySet<string>;
  warned: boolean;
}

function sameIds(left: ReadonlySet<string> | undefined, right: ReadonlySet<string>): boolean {
  if (!left || left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

export class HistorySearchManager {
  private readonly active = new Map<string, ActiveSearch>();
  /**
   * 当前连接的端点代际：只有明确的「没有这条流」才置位，之后该连接的新查询直接降级为
   * 标题筛选而不开流；换客户端（`clientChanged`）清掉，网络错误从不置位。
   */
  private endpointGone = false;

  constructor(private readonly ports: HistorySearchPorts) {}

  /** 界面开始一次新搜索（同一窗口的新号会取消上一条，无论上一条在不在途）。 */
  start(viewId: string, request: { searchId?: unknown; query?: unknown; archived?: unknown }): void {
    const { searchId, query: rawQuery, archived } = request;
    const query = normalizeSessionSearchQuery(rawQuery);
    if (
      typeof searchId !== "number" ||
      !Number.isSafeInteger(searchId) ||
      searchId < 1 ||
      query === undefined ||
      !isSessionSearchArchived(archived)
    ) {
      this.ports.log(`[search] 窗口=${viewId} 的搜索请求形状不合法（查询需 trim 后非空、无 NUL、不超过 500 个 UTF-16 码元），整条拒绝`);
      return;
    }
    this.cancel(viewId);
    if (this.endpointGone) {
      this.ports.emit(viewId, this.frame(searchId, query, archived, "unavailable", [], false, true, undefined, false));
      return;
    }
    const search: ActiveSearch = {
      viewId,
      searchId,
      query,
      archived,
      pageToken: 0,
      pageInFlight: false,
      pageSettled: false,
      loadingMore: false,
      disposed: false,
      seen: new Set(),
      hits: [],
      status: "loading",
      hasMore: false,
      complete: true,
      noProgress: 0,
      warned: false,
    };
    this.active.set(viewId, search);
    this.fetch(search, false);
  }

  /** 手动续下一页（只在服务端说还有更多、当前没有页在途时生效）。 */
  more(viewId: string, searchId: unknown): void {
    if (typeof searchId !== "number") return;
    const search = this.active.get(viewId);
    if (!search || search.searchId !== searchId || search.status !== "ready" || !search.hasMore || search.pageInFlight) {
      return;
    }
    // 用户主动要下一页：给自动续页重新一个新预算。
    search.noProgress = 0;
    this.fetch(search, true);
  }

  /** 取消（带 searchId 时只取消那一条，旧取消不能杀掉新搜索）。 */
  cancel(viewId: string, searchId?: unknown): void {
    const search = this.active.get(viewId);
    if (!search) return;
    if (searchId !== undefined && search.searchId !== searchId) return;
    this.dispose(search);
  }

  /** 视图释放：该窗口的搜索一律作废。 */
  release(viewId: string): void {
    this.cancel(viewId);
  }

  /** 断线 / 停止：只取消在途搜索，保留端点代际（同一连接重连后旧服务端仍然没有该端点）。 */
  cancelAll(): void {
    for (const search of [...this.active.values()]) this.dispose(search);
  }

  /** 换客户端：取消全部并忘掉端点代际。 */
  clientChanged(): void {
    this.cancelAll();
    this.endpointGone = false;
  }

  /** 窗口的 `history` 权威范围 / 列表变了：重滤已到命中，必要时继续翻页。 */
  refresh(viewId: string): void {
    const search = this.active.get(viewId);
    if (!search || search.disposed) return;
    const scope = this.ports.scopeIds(viewId, search.archived);
    if (sameIds(search.scope, scope)) return;
    // 即使本页尚未结束，也要立即重滤已有命中；下一帧可能很久才到。
    search.noProgress = 0;
    const visible = this.filtered(search, scope);
    if (search.status === "ready" && search.hasMore && !visible.items.length) this.fetch(search, true);
    else this.emit(search, visible);
  }

  refreshAll(): void {
    for (const viewId of [...this.active.keys()]) this.refresh(viewId);
  }

  private dispose(search: ActiveSearch): void {
    if (search.disposed) return;
    search.disposed = true;
    search.handle?.cancel();
    search.handle = undefined;
    if (this.active.get(search.viewId) === search) this.active.delete(search.viewId);
  }

  private currentPage(search: ActiveSearch, token: number): boolean {
    return (
      !search.disposed &&
      this.active.get(search.viewId) === search &&
      search.pageToken === token &&
      !search.pageSettled
    );
  }

  private fetch(search: ActiveSearch, continuation: boolean): void {
    if (search.disposed) return;
    const client = this.ports.client();
    if (!client || typeof client.openStream !== "function") {
      this.fail(search, { code: "search/no-client", message: "当前没有可用的连接" });
      return;
    }
    const token = ++search.pageToken;
    search.pageInFlight = true;
    search.pageSettled = false;
    search.status = "loading";
    search.loadingMore = continuation;
    this.emit(search);

    const request: Record<string, unknown> = { query: search.query, archived: search.archived };
    if (continuation) {
      request.expanded = true;
      request.seen = [...search.seen];
      request.continuation = true;
    }
    let handle: { cancel(): void };
    try {
      handle = client.openStream("session/searchStream", { request }, {
        onItem: (value) => this.onItem(search, token, value),
        onEnd: () => this.onEnd(search, token),
        onError: (error) => this.onError(search, token, error),
      });
    } catch (error) {
      this.onError(search, token, error);
      return;
    }
    // 假客户端可能同步回调完了一切：这时流已经收场，取消刚拿到的句柄即可。
    if (this.currentPage(search, token) && search.pageInFlight) search.handle = handle;
    else handle.cancel();
  }

  private onItem(search: ActiveSearch, token: number, value: unknown): void {
    if (!this.currentPage(search, token)) return;
    const frame: SessionSearchServerFrame | undefined = decodeSessionSearchFrame(value);
    if (!frame) {
      if (!search.warned) {
        search.warned = true;
        this.ports.log(`[search] 窗口=${search.viewId} 收到无法解码的搜索帧，已丢弃（后续同类不再逐条记录）`);
      }
      return;
    }
    if (frame.type === "matches") {
      let added = false;
      for (const item of frame.items) {
        if (search.seen.has(item.sessionId)) continue;
        search.seen.add(item.sessionId);
        search.hits.push(item);
        added = true;
      }
      if (added) this.emit(search);
      return;
    }
    this.settle(search, token, frame);
  }

  private settle(
    search: ActiveSearch,
    token: number,
    frame: Extract<SessionSearchServerFrame, { type: "done" }>,
  ): void {
    if (!this.currentPage(search, token)) return;
    search.pageSettled = true;
    search.pageInFlight = false;
    search.loadingMore = false;
    search.handle = undefined;
    if (!frame.available) {
      search.status = "unavailable";
      search.hasMore = false;
      search.complete = true;
      search.progress = undefined;
      this.emit(search);
      return;
    }
    search.hasMore = frame.hasMore;
    search.complete = frame.complete;
    search.progress = frame.progress;
    const visible = this.filtered(search);
    search.noProgress = visible.items.length ? 0 : search.noProgress + 1;
    // 当前范围里还一条都没看到、服务端又说还有更多：自动续页，但连续空页有上限。
    if (frame.hasMore && !visible.items.length && search.noProgress < SESSION_SEARCH_NO_PROGRESS_LIMIT) {
      this.fetch(search, true);
      return;
    }
    search.status = "ready";
    this.emit(search, visible);
  }

  private onEnd(search: ActiveSearch, token: number): void {
    if (!this.currentPage(search, token)) return;
    this.onError(search, token, { code: "stream/ended", message: "搜索流未给出 done 就结束" });
  }

  private onError(search: ActiveSearch, token: number, error: unknown): void {
    if (!this.currentPage(search, token)) return;
    this.fail(search, error);
  }

  private fail(search: ActiveSearch, error: unknown): void {
    if (search.disposed) return;
    search.pageSettled = true;
    search.pageInFlight = false;
    search.loadingMore = false;
    search.handle = undefined;
    if (sessionSearchEndpointGone(error)) {
      // 旧版服务端根本没有这条流：这一条连接上不再白试，降级为仅标题筛选。
      this.endpointGone = true;
      search.status = "unavailable";
      search.hasMore = false;
      search.complete = true;
      search.progress = undefined;
      this.ports.log(`[search] 窗口=${search.viewId} 的部署没有 session/searchStream，降级为标题筛选`);
    } else {
      // 网络 / 业务错误只是这一次没拿到：不记住不可用，重试或下一次换词照常再问。
      search.status = "error";
      search.hasMore = false;
      // 错误正文可能回显用户的查询或会话片段，不进入诊断日志。
      const code = isRecord(error) && typeof error.code === "string" && /^[\w-]+\/[\w-]+$/.test(error.code)
        ? error.code : "unknown";
      this.ports.log(`[search] 窗口=${search.viewId} 的全文搜索失败：${code}`);
    }
    this.emit(search);
  }

  private filtered(search: ActiveSearch, scope = this.ports.scopeIds(search.viewId, search.archived)) {
    const items =
      search.status === "unavailable" ? [] : search.hits.filter((hit) => scope.has(hit.sessionId));
    return { items, scope };
  }

  private emit(search: ActiveSearch, { items, scope } = this.filtered(search)): void {
    if (search.disposed) return;
    search.scope = scope;
    this.ports.emit(
      search.viewId,
      this.frame(
        search.searchId,
        search.query,
        search.archived,
        search.status,
        items,
        search.hasMore,
        search.complete,
        search.progress,
        search.loadingMore,
      ),
    );
  }

  private frame(
    searchId: number,
    query: string,
    archived: SessionSearchArchived,
    status: SessionSearchStatus,
    items: SessionSearchHit[],
    hasMore: boolean,
    complete: boolean,
    progress: SessionSearchProgressState | undefined,
    loadingMore: boolean,
  ): SessionSearchResultFrame {
    return {
      type: "search/result",
      searchId,
      query,
      archived,
      status,
      items,
      hasMore,
      complete,
      ...(progress === undefined ? {} : { progress }),
      loadingMore,
    };
  }
}
