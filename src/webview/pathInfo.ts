/**
 * 文件链接悬停目标的异步信息（文件夹 / 普通文件 / 不存在 / 不可用，以及目录是否在
 * VS Code 工作区内）。
 *
 * 悬停标题在渲染时同步产出，展示文件夹还是文件的提示必须先知道目标类型。这里把
 * 「界面问过的路径」按批交给宿主只读 stat，结果按当前执行世界范围缓存并通知订阅者
 * 重新渲染。范围由「执行世界连接 + 会话 + 有效执行目录 + 执行主机 + 工作区根」决定：
 * 相对路径跟随当前执行目录，换目录、换主机或换工作区后旧结果不能留在缓存里。
 *
 * 不引入第二套组件状态：调用点在渲染时读缓存（未命中就排队），`useFileOpenPorts()`
 * 订阅版本号后重新取端口，悬停标题随之更新。
 */
import { isFileLinkInfo, type FileLinkInfo } from "../shared/fileLinkInfo";
import { post, subscribe } from "./bridge";

let connectionId: string | null = null;
let sessionId = "";
let creationDirectory: string | undefined;
let workingDirectory: string | undefined;
let workingDirectoryHost: { readonly id: string; readonly cwd: string } | undefined;
let directory: string | undefined;
let hostId: string | undefined;
let workspaceKey = "";
let scopeEpoch = 0;
let version = 0;

const cache = new Map<string, FileLinkInfo>();
const queued = new Set<string>();
const inflight = new Set<string>();
const pending = new Map<number, {
  readonly scopeKey: string;
  readonly connectionId: string | null;
  readonly sessionId: string;
  readonly paths: readonly string[];
}>();
const listeners = new Set<() => void>();
let nextRequestId = 1;
let flushScheduled = false;

function scopeKeyOf(connection: string | null, session: string, epoch: number): string {
  return JSON.stringify([connection, session, directory, hostId, workspaceKey, epoch]);
}

function currentScopeKey(): string {
  return scopeKeyOf(connectionId, sessionId, scopeEpoch);
}

function scopeReady(): boolean {
  return connectionId !== null && sessionId !== "";
}

function readHost(value: unknown): { readonly id: string; readonly cwd: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { id, cwd } = value as { id?: unknown; cwd?: unknown };
  return typeof id === "string" && id.length > 0 && typeof cwd === "string" ? { id, cwd } : undefined;
}

function workspaceKeyOf(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const roots = (value as { roots?: unknown }).roots;
  if (!Array.isArray(roots)) return "";
  return roots.map((root) =>
    root && typeof root === "object" && !Array.isArray(root) &&
      typeof (root as { path?: unknown }).path === "string"
      ? (root as { path: string }).path
      : ""
  ).join("\u0000");
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function applyScope(
  nextConnectionId: string | null,
  nextSessionId: string,
  nextWorkspaceKey: string,
): void {
  const nextDirectory = workingDirectoryHost
    ? (workingDirectoryHost.cwd || undefined)
    : (workingDirectory ?? creationDirectory);
  const nextHostId = workingDirectoryHost?.id;
  if (
    nextConnectionId === connectionId &&
    nextSessionId === sessionId &&
    nextDirectory === directory &&
    nextHostId === hostId &&
    nextWorkspaceKey === workspaceKey
  ) return;
  connectionId = nextConnectionId;
  sessionId = nextSessionId;
  directory = nextDirectory;
  hostId = nextHostId;
  workspaceKey = nextWorkspaceKey;
  scopeEpoch += 1;
  cache.clear();
  queued.clear();
  inflight.clear();
  pending.clear();
  notify();
}

subscribe((message) => {
  if (message.type === "images/scope") {
    const next = message.connectionId;
    if (next !== null && typeof next !== "string") return;
    applyScope(next, sessionId, workspaceKey);
    return;
  }
  if (message.type === "state") {
    const snapshot = message.state;
    if (typeof snapshot !== "object" || snapshot === null) return;
    creationDirectory = typeof snapshot.session?.cwd === "string" ? snapshot.session.cwd : undefined;
    workingDirectory = typeof snapshot.workingDirectory === "string" ? snapshot.workingDirectory : undefined;
    workingDirectoryHost = readHost(snapshot.workingDirectoryHost);
    applyScope(connectionId, snapshot.session?.id ?? "", workspaceKeyOf(snapshot.workspace));
    return;
  }
  if (message.type === "patch") {
    const patch = message.patch;
    if (typeof patch !== "object" || patch === null) return;
    const hasSession = Object.prototype.hasOwnProperty.call(patch, "session");
    const hasDirectory = Object.prototype.hasOwnProperty.call(patch, "workingDirectory");
    const hasHost = Object.prototype.hasOwnProperty.call(patch, "workingDirectoryHost");
    const hasWorkspace = Object.prototype.hasOwnProperty.call(patch, "workspace");
    if (!hasSession && !hasDirectory && !hasHost && !hasWorkspace) return;
    if (hasSession) {
      if (patch.session?.id !== sessionId) {
        workingDirectory = undefined;
        workingDirectoryHost = undefined;
      }
      creationDirectory = typeof patch.session?.cwd === "string" ? patch.session.cwd : undefined;
    }
    if (hasDirectory) workingDirectory = typeof patch.workingDirectory === "string" ? patch.workingDirectory : undefined;
    if (hasHost) workingDirectoryHost = readHost(patch.workingDirectoryHost);
    applyScope(
      connectionId,
      hasSession ? patch.session?.id ?? "" : sessionId,
      hasWorkspace ? workspaceKeyOf(patch.workspace) : workspaceKey,
    );
    return;
  }
  if (message.type !== "fileLinks/resolved") return;
  if (!Number.isSafeInteger(message.requestId)) return;
  const entry = pending.get(message.requestId);
  if (!entry) return;
  pending.delete(message.requestId);
  for (const path of entry.paths) inflight.delete(path);
  if (entry.scopeKey !== currentScopeKey()) return;
  if (entry.connectionId !== message.connectionId || entry.sessionId !== message.sessionId) return;
  const items = message.items;
  const valid = typeof items === "object" && items !== null && !Array.isArray(items)
    ? items as Record<string, unknown>
    : {};
  for (const path of entry.paths) {
    const info = Object.prototype.hasOwnProperty.call(valid, path) ? valid[path] : undefined;
    cache.set(path, isFileLinkInfo(info) ? info : { kind: "unavailable" });
  }
  notify();
});

function flushQueued(): void {
  flushScheduled = false;
  if (!queued.size) return;
  if (!scopeReady()) {
    queued.clear();
    return;
  }
  const paths = [...queued].filter((path) => !cache.has(path) && !inflight.has(path));
  queued.clear();
  if (!paths.length) return;
  const request: {
    scopeKey: string;
    connectionId: string | null;
    sessionId: string;
    paths: readonly string[];
  } = {
    scopeKey: currentScopeKey(),
    connectionId,
    sessionId,
    paths,
  };
  const requestId = nextRequestId++;
  pending.set(requestId, request);
  for (const path of paths) inflight.add(path);
  post({
    type: "resolveFileLinks",
    requestId,
    connectionId: request.connectionId,
    sessionId: request.sessionId,
    paths,
  });
}

function requestFileLinkInfo(path: string): void {
  if (!path || !scopeReady()) return;
  if (cache.has(path) || queued.has(path) || inflight.has(path)) return;
  queued.add(path);
  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flushQueued);
  }
}

/** 读缓存；未命中时排队向宿主询问。渲染期只做查表与去重入队，真正发帧在微任务里。 */
export function lookupFileLinkInfo(path: string): FileLinkInfo | undefined {
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  requestFileLinkInfo(path);
  return undefined;
}

export function fileLinkInfoVersion(): number {
  return version;
}

export function subscribeFileLinkInfo(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
