/**
 * 多目录工作区管理（DSH 0.4.0-alpha.1 的 `workspace/follow` 环境投影）。
 *
 * 1. 把 `workspace/follow` 的权威状态折成 `ManagedWorkspace[]`（只保留展示与比较
 *    需要的字段，`sessionIds` 只折成数量，不离开宿主）。
 * 2. 执行 `check` / `save`：校验请求、对照草稿基线、只写变化，并把 DSH 的权威回包
 *    反映回镜像。
 *
 * 镜像语义对齐官方 `ClientWorkspaceModel`：
 * - 工作区 / 环境按 `updatedAt` 只拒绝严格更旧的值（相等接受，后到者生效）；
 *   完整基线 / `replace` 是整份权威值，不做 `updatedAt` 比较。
 * - 移除过的 id 在当前连接内不复活；`reset()` 是换连接，清空移除账本与可见状态
 *   （旧代回调由调用方的 generation / `current()` 拦截）。
 * - `environment` 增量可以早于工作区 `upsert` 到达，所以环境单独存放；主目录取环境
 *   资源列表的第一项，而不是工作区行里可能过期的 `path`。
 * - `order` 只重排已有行；未提到的行留在末尾，未知 id 不建行。
 *
 * `run()` 在每次 `await` 之后重问 `current()`，失效即返回 `stale` 并停手；同一环境
 * 的保存是排他的；目标环境 id 只取镜像里的值，界面传来的 `base.environmentId`
 * 只参与基线比较。
 *
 * 写入已经成功后若发现另一端并发修改，保留对方的权威状态：当前连接 / 权限仍有效
 * 且目标仍在镜像中、环境身份与完整目录列表齐全时，返回 `stale` + 镜像里最新的
 * `saved` 行（不是本次回执），界面据此校正草稿并阻断重试；连接失效、访问范围缩小、
 * 目标已移除或只剩不完整行时仍仅返回 `stale`。后续一步失败且镜像已被并发修改时也
 * 按并发冲突处理，不报 `partial`（带最新基线重试会覆盖并发修改）。
 */

import {
  DshApiError,
  DshAuthError,
  endpointRemoved,
  type DshClient,
  type WorkspaceDirectoryResource,
} from "./client";
import { directoryPathKey } from "../shared/workspacePath";
import type {
  ManagedWorkspace,
  WorkspaceFailure,
  WorkspaceOperation,
  WorkspaceRequest,
  WorkspaceResult,
} from "../shared/workspaceManagement";

type CheckOperation = Extract<WorkspaceOperation, { kind: "check" }>;
type SaveOperation = Extract<WorkspaceOperation, { kind: "save" }>;

/** 镜像里的一行工作区（不含 `sessionIds`，只记数量）。 */
interface WorkspaceRow {
  readonly workspaceId: string;
  readonly title: string;
  /** 工作区投影里的主目录；仅在该行环境尚未到齐时兜底展示。 */
  readonly path: string;
  readonly defaultEnvironmentId: string;
  readonly sessionCount: number;
  readonly updatedAt: string;
}

/** 镜像里的一个已保存环境。 */
interface EnvironmentRow {
  readonly environmentId: string;
  readonly folders: readonly string[];
  readonly updatedAt: string;
}

/** 一次改名 / 改环境的结果：成功给出新视图，失败直接给出回执。 */
type StepOutcome = { readonly view: ManagedWorkspace } | { readonly result: WorkspaceResult };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** ISO-8601 时刻；`Date.parse` 不接受的字符串会让 `updatedAt` 比较失去意义，直接判坏。 */
function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));
}

/** 校验一份目录资源列表；环境至少有一个资源，且目前只接受 `dir`。 */
function readResourcePaths(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const paths: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || entry.kind !== "dir" || !isNonEmptyString(entry.path)) return undefined;
    paths.push(entry.path);
  }
  return paths;
}

/** 校验 `WorkspaceView`（只读本模块用到的字段，`sessionIds` 只折成数量）。 */
function readWorkspaceRow(value: unknown): WorkspaceRow | undefined {
  if (!isRecord(value)) return undefined;
  const { workspaceId, title, path, defaultEnvironmentId, sessionIds, updatedAt } = value;
  if (
    !isNonEmptyString(workspaceId) ||
    typeof title !== "string" ||
    !isNonEmptyString(path) ||
    !isNonEmptyString(defaultEnvironmentId) ||
    !isTimestamp(updatedAt)
  ) {
    return undefined;
  }
  if (!Array.isArray(sessionIds) || !sessionIds.every((id) => typeof id === "string")) return undefined;
  return { workspaceId, title, path, defaultEnvironmentId, sessionCount: sessionIds.length, updatedAt };
}

/** 校验 `EnvironmentView`。 */
function readEnvironmentRow(value: unknown): EnvironmentRow | undefined {
  if (!isRecord(value)) return undefined;
  const { environmentId, resources, updatedAt } = value;
  if (!isNonEmptyString(environmentId) || !isTimestamp(updatedAt)) return undefined;
  const folders = readResourcePaths(resources);
  return folders === undefined ? undefined : { environmentId, folders, updatedAt };
}

/** `WorkspaceValue`（`workspace/rename` 的回包）。 */
function readWorkspaceValue(value: unknown): WorkspaceRow | undefined {
  return isRecord(value) ? readWorkspaceRow(value.workspace) : undefined;
}

/** `EnvironmentValue`（`workspace/updateEnvironment` 的回包）。 */
function readEnvironmentValue(value: unknown): EnvironmentRow | undefined {
  return isRecord(value) ? readEnvironmentRow(value.environment) : undefined;
}

/** `WorkspaceCreateValue`（`workspace/create` 的回包）。 */
function readCreateValue(value: unknown): { workspace: WorkspaceRow; created: boolean } | undefined {
  if (!isRecord(value) || typeof value.created !== "boolean") return undefined;
  const workspace = readWorkspaceRow(value.workspace);
  return workspace === undefined ? undefined : { workspace, created: value.created };
}

/** `EnvironmentResourcesCheckValue`（`workspace/checkResources` 的回包）。 */
function readCheckValue(value: unknown): string[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.unavailable)) return undefined;
  const unavailable: string[] = [];
  for (const entry of value.unavailable) {
    if (!isRecord(entry) || entry.kind !== "dir" || !isNonEmptyString(entry.path)) return undefined;
    unavailable.push(entry.path);
  }
  return unavailable;
}

/** `workspace/checkResources` 回包里位于安装目录内的目录路径；旧 Host / 没配置安装目录时缺失。 */
function readInsideInstallationDirectory(value: unknown): string[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.insideInstallationDirectory)) return undefined;
  const paths: string[] = [];
  for (const entry of value.insideInstallationDirectory) {
    if (!isRecord(entry) || entry.kind !== "dir" || !isNonEmptyString(entry.path)) return undefined;
    paths.push(entry.path);
  }
  return paths;
}

function sameDirectory(left: string, right: string): boolean {
  return directoryPathKey(left) === directoryPathKey(right);
}

/**
 * `workspace/installation-directory` 明确拒绝所带的目录路径；其它错误或残缺 details 返回 undefined。
 *
 * 仅凭这个明确的错误码与字符串路径才进入安装目录确认流程；调用方还必须核对路径确实属于
 * 本次请求新增的目录，不能用服务端给出的任意路径去报警或授权别的目录。
 */
export function installationDirectoryErrorPath(error: unknown): string | undefined {
  if (!(error instanceof DshApiError) || error.code !== "workspace/installation-directory") return undefined;
  if (!isRecord(error.details)) return undefined;
  return isNonEmptyString(error.details.path) ? error.details.path : undefined;
}

/** `WorkspaceManager.run` 的宿主确认钩子。 */
export interface WorkspaceRunOptions {
  /**
   * 仅在 Host 明确以 `workspace/installation-directory` 拒绝且路径已核对属于本次新增时调用；
   * 只有真正返回 true（用户明确点选接受）才重试原请求一次。未提供则从不自动接受。
   */
  readonly confirmInstallationDirectory?: (path: string) => Promise<boolean>;
}

/** 用户取消、关闭对话框或宿主无法显示确认时均不授权。 */
async function confirmed(path: string, confirm: NonNullable<WorkspaceRunOptions["confirmInstallationDirectory"]>): Promise<boolean> {
  try {
    return await confirm(path) === true;
  } catch {
    return false;
  }
}

/** 工作区管理与会话注册共用同一道确认。后台注册不传 confirm，拒绝后不得自动接受。 */
export async function createWorkspaceWithConfirmation(
  client: DshClient,
  path: string,
  current: () => boolean,
  confirm?: WorkspaceRunOptions["confirmInstallationDirectory"],
) {
  try {
    return await client.createWorkspace(path);
  } catch (error) {
    const rejected = installationDirectoryErrorPath(error);
    if (!confirm || rejected === undefined || !sameDirectory(path, rejected) || !current()) throw error;
    if (!await confirmed(path, confirm) || !current()) throw error;
    return client.createWorkspace(path, { acceptInstallationDirectory: true });
  }
}

/** 目录列表：非空字符串；保存时还要求至少一项。路径按原样交给 DSH，不在这里做平台推断。 */
function readFolders(value: unknown, allowEmpty: boolean): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!allowEmpty && value.length === 0) return undefined;
  const folders: string[] = [];
  for (const folder of value) {
    if (!isNonEmptyString(folder) || folder.includes("\0")) return undefined;
    folders.push(folder);
  }
  return folders;
}

/** 界面草稿基线：字段形状必须可信；`sessionCount` 允许与镜像不同（比较时忽略）。 */
function readManagedBase(value: unknown): ManagedWorkspace | undefined {
  if (!isRecord(value)) return undefined;
  const { workspaceId, title, path, sessionCount, environmentId, folders } = value;
  if (
    !isNonEmptyString(workspaceId) ||
    typeof title !== "string" ||
    !isNonEmptyString(path) ||
    typeof sessionCount !== "number" ||
    !Number.isSafeInteger(sessionCount) ||
    sessionCount < 0
  ) {
    return undefined;
  }
  if (environmentId !== undefined && !isNonEmptyString(environmentId)) return undefined;
  let parsedFolders: string[] | undefined;
  if (folders !== undefined) {
    parsedFolders = readFolders(folders, false);
    if (parsedFolders === undefined) return undefined;
  }
  return {
    workspaceId,
    title,
    path,
    sessionCount,
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(parsedFolders === undefined ? {} : { folders: parsedFolders }),
  };
}

/** 请求形状校验；`pick` / `reveal` 由宿主目录选择器处理。 */
function readRequest(value: unknown): (WorkspaceRequest & { operation: CheckOperation | SaveOperation }) | undefined {
  if (!isRecord(value) || value.type !== "workspace/manage") return undefined;
  const { requestId, generation, operation } = value;
  if (!isNonEmptyString(requestId)) return undefined;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0) return undefined;
  if (!isRecord(operation)) return undefined;

  if (operation.kind === "check") {
    const folders = readFolders(operation.folders, true);
    if (folders === undefined) return undefined;
    return { type: "workspace/manage", requestId, generation, operation: { kind: "check", folders } };
  }

  if (operation.kind === "save") {
    if (typeof operation.title !== "string" || operation.title.trim() === "") return undefined;
    const folders = readFolders(operation.folders, false);
    // 完全相同路径的重复列表必然被 DSH 拒绝；在发出任何写请求前就判无效，
    // 免得新建工作区后才发现列表非法而留下半成品。物理路径重复仍由 DSH 裁决。
    if (folders === undefined || new Set(folders).size !== folders.length) return undefined;
    let vscodeRoots: string[] | undefined;
    if (operation.vscodeRoots !== undefined) {
      vscodeRoots = readFolders(operation.vscodeRoots, true);
      // 只有本次保存目录列表里的已选目录才有资格同时追加为 VS Code 根目录；
      // 显式形状错误整条拒绝，避免把未确认路径或坏数据带给宿主侧的动作。
      if (vscodeRoots === undefined || vscodeRoots.some((path) => !folders.includes(path))) return undefined;
      if (new Set(vscodeRoots).size !== vscodeRoots.length) return undefined;
    }
    let base: ManagedWorkspace | undefined;
    if (operation.base !== undefined) {
      base = readManagedBase(operation.base);
      if (base === undefined) return undefined;
    }
    return {
      type: "workspace/manage",
      requestId,
      generation,
      operation: {
        kind: "save",
        ...(base === undefined ? {} : { base }),
        title: operation.title,
        folders,
        ...(vscodeRoots === undefined ? {} : { vscodeRoots }),
      },
    };
  }

  return undefined;
}

/** 请求形状非法时仍尽量把 `requestId` 带回去（不是字符串就用空串）。 */
function requestIdOf(value: unknown): string {
  return isRecord(value) && typeof value.requestId === "string" ? value.requestId : "";
}

function readOrderIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids: string[] = [];
  for (const id of value) {
    if (!isNonEmptyString(id)) return undefined;
    ids.push(id);
  }
  return ids;
}

function toResources(folders: readonly string[]): WorkspaceDirectoryResource[] {
  return folders.map((path) => ({ kind: "dir" as const, path }));
}

/** 草稿基线与镜像行是否同一份（`sessionCount` 会随会话增减变化，不参与比较）。 */
function sameDraft(base: ManagedWorkspace, installed: ManagedWorkspace): boolean {
  return (
    base.workspaceId === installed.workspaceId &&
    base.title === installed.title &&
    base.path === installed.path &&
    base.environmentId === installed.environmentId &&
    sameStrings(base.folders, installed.folders)
  );
}

function sameStrings(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isDeniedCode(code: string): boolean {
  return code === "remote-access/denied" || /(?:^|\/)(?:denied|unauthorized|forbidden)$/i.test(code);
}

/**
 * DSH 失败 → 稳定枚举。
 *
 * - 输入形状 / 业务校验被拒 → `invalid`；
 * - 权限拒绝（含 cookie 失效）→ `denied`；
 * - 端点不在（旧服务端）→ `unavailable`；
 * - 目标在操作期间被删（工作区 / 环境不存在）→ `stale`；
 * - 其余（网络、5xx、未知错误码）→ `failed`。
 */
function failureOf(error: unknown): WorkspaceFailure {
  if (error instanceof DshAuthError) return "denied";
  if (error instanceof DshApiError) {
    if (isDeniedCode(error.code)) return "denied";
    if (error.code === "workspace/installation-directory") return "installationDirectory";
    if (
      error.code === "workspace/invalid-path" ||
      error.code === "workspace/environment-resources-invalid" ||
      error.code === "gateway/bad-request" ||
      error.code === "gateway/arguments-invalid" ||
      error.code === "gateway/input-invalid"
    ) {
      return "invalid";
    }
    if (error.code === "workspace/environment-not-found" || error.code === "workspace/not-found") return "stale";
    if (endpointRemoved(error)) return "unavailable";
    return "failed";
  }
  if (endpointRemoved(error)) return "unavailable";
  return "failed";
}

function failed(requestId: string, error: WorkspaceFailure, saved?: ManagedWorkspace): WorkspaceResult {
  return { type: "workspace/result", requestId, error, ...(saved === undefined ? {} : { saved }) };
}

export class WorkspaceManager {
  private rows: WorkspaceRow[] = [];
  private environments = new Map<string, EnvironmentRow>();
  /** 当前连接是否已收到过一份新版完整基线（`reset()` 后回到 false）。 */
  private ready = false;
  /** 当前连接内移除过的 id 不因迟到帧、重放或回执复活；换连接时由 `reset()` 清空。 */
  private readonly removedWorkspaceIds = new Set<string>();
  private readonly removedEnvironmentIds = new Set<string>();
  /** 正在保存的环境 id：同一环境的第二个并发保存直接判 `stale`，不写第二次。 */
  private savingEnvironments = new Set<string>();
  private snapshot?: ManagedWorkspace[];

  /** 断线 / 换连接 / 新开流：清空当前连接的全部可见状态与移除账本，`items` 回到 `undefined`。 */
  reset(): void {
    this.rows = [];
    this.environments = new Map();
    this.ready = false;
    this.snapshot = undefined;
    this.savingEnvironments = new Set();
    this.removedWorkspaceIds.clear();
    this.removedEnvironmentIds.clear();
  }

  /** 当前连接的多目录镜像；旧版、未收到完整基线或已重置时为 `undefined`。 */
  get items(): ManagedWorkspace[] | undefined {
    if (!this.ready) return undefined;
    return this.snapshot ??= this.rows.map((row) => this.viewOf(row));
  }

  /** 当前连接内这个工作区 id 是否已被移除：迟到帧与回执不能让它复活（只读）。 */
  isWorkspaceRemoved(workspaceId: string): boolean {
    return this.removedWorkspaceIds.has(workspaceId);
  }

  /**
   * 消费一条 `workspace/follow` 帧。只接受本模块关心的类型；其余（`archived` /
   * `pinned` / 未知帧 / 坏形状）一律忽略，不改镜像。
   */
  accept(frame: unknown): void {
    if (!isRecord(frame)) return;
    this.snapshot = undefined;
    switch (frame.type) {
      case "baseline":
        this.replaceFromBaseline(frame.value, true);
        return;
      case "replace":
        if (isCompleteBaseline(frame.value)) this.replaceFromBaseline(frame.value, false);
        return;
      case "environment": {
        if (!this.ready) return;
        const environment = readEnvironmentRow(frame.environment);
        if (environment !== undefined) this.upsertEnvironment(environment);
        return;
      }
      case "environmentRemoved": {
        const environmentId = frame.environmentId;
        if (!isNonEmptyString(environmentId)) return;
        this.removedEnvironmentIds.add(environmentId);
        this.environments.delete(environmentId);
        return;
      }
      case "upsert": {
        if (!this.ready) return;
        const workspace = readWorkspaceRow(frame.workspace);
        if (workspace !== undefined) this.upsertWorkspace(workspace);
        return;
      }
      case "remove": {
        const workspaceId = frame.workspaceId;
        if (!isNonEmptyString(workspaceId)) return;
        this.removedWorkspaceIds.add(workspaceId);
        this.rows = this.rows.filter((row) => row.workspaceId !== workspaceId);
        return;
      }
      case "order": {
        if (!this.ready) return;
        const workspaceIds = readOrderIds(frame.workspaceIds);
        if (workspaceIds !== undefined) this.applyOrder(workspaceIds);
        return;
      }
      default:
        return;
    }
  }

  /**
   * 执行 `check` / `save`。`current()` 是请求仍属于当前连接 / 窗口的判据，每次
   * `await` 之后都会重问；失效即停手并返回 `stale`。
   */
  async run(
    client: DshClient,
    request: WorkspaceRequest,
    connected: () => boolean,
    options: WorkspaceRunOptions = {},
  ): Promise<WorkspaceResult> {
    // replace 也可能表示访问范围缩小，之前发出的请求不能用回包把不可见项写回来。
    const baseline = this.environments;
    const current = () => connected() && this.environments === baseline;
    const requestId = requestIdOf(request);
    const parsed = readRequest(request);
    if (parsed === undefined) return failed(requestId, "invalid");
    if (!current()) return failed(parsed.requestId, "stale");
    if (!this.ready) return failed(parsed.requestId, "unavailable");
    const result = parsed.operation.kind === "check"
      ? await this.check(client, parsed.requestId, parsed.operation, current)
      : await this.save(client, parsed.requestId, parsed.operation, current, options);
    // 内层返回到 run 恢复之间仍可能有帧 / 权限变化落地：失效后不能再交回 saved 或成功。
    if (!current()) return failed(parsed.requestId, "stale");
    return this.revalidateSaved(parsed.requestId, result);
  }

  private async check(
    client: DshClient,
    requestId: string,
    operation: CheckOperation,
    current: () => boolean,
  ): Promise<WorkspaceResult> {
    let value: unknown;
    try {
      value = await client.workspaceCheckResources(toResources(operation.folders));
    } catch (error) {
      return failed(requestId, failureOf(error));
    }
    if (!current()) return failed(requestId, "stale");
    const unavailable = readCheckValue(value);
    if (unavailable === undefined) return failed(requestId, "failed");
    return { type: "workspace/result", requestId, unavailable };
  }

  private async save(
    client: DshClient,
    requestId: string,
    operation: SaveOperation,
    current: () => boolean,
    options: WorkspaceRunOptions,
  ): Promise<WorkspaceResult> {
    const title = operation.title.trim();
    if (operation.base !== undefined) {
      return await this.saveExisting(client, requestId, operation.base, title, operation.folders, current, options);
    }
    return await this.saveNew(client, requestId, title, operation.folders, current, options);
  }

  /** 已有工作区：先对照草稿基线，再只写变化（先改名，后更新环境）。 */
  private async saveExisting(
    client: DshClient,
    requestId: string,
    base: ManagedWorkspace,
    title: string,
    folders: readonly string[],
    current: () => boolean,
    options: WorkspaceRunOptions = {},
    created = false,
  ): Promise<WorkspaceResult> {
    const installed = this.currentView(base.workspaceId);
    // 基线对不上当前镜像（别人改过 / 删了 / 自己草稿过期）：不写。
    if (installed === undefined || !sameDraft(base, installed)) return failed(requestId, "stale");
    // 环境信息没到齐时不能拿主目录冒充完整目录列表写回。
    const environmentId = installed.environmentId;
    if (environmentId === undefined || installed.folders === undefined) return failed(requestId, "unavailable");
    const saving = this.savingEnvironments;
    // 同一环境的另一笔保存还在途。新建已经写入时同样要把镜像里的最新行交回，
    // 否则界面拿不到创建成功后的权威基线；没写过就只报 stale。
    if (saving.has(environmentId)) {
      return created ? this.staleAfterWrite(requestId, installed) : failed(requestId, "stale");
    }
    saving.add(environmentId);
    try {
      let saved = installed;
      let wrote = created;
      if (title !== saved.title) {
        const outcome = await this.renameSaved(client, requestId, saved, title, current, wrote);
        if ("result" in outcome) return outcome.result;
        // 标题和环境是两次写入。改名期间另一端可能已改同一环境，不能用原草稿覆盖。
        // renameSaved 返回到这里之间仍可能有帧落地：重新从镜像取当下的行再复核。
        if (!current()) return failed(requestId, "stale");
        // 改名已经成功：并发变更时把镜像里最新且完整的行交回（不是本次回执），供界面
        // 校正草稿并阻断重试；环境已移除 / 未到齐时没有可信完整行，只报 stale。
        const settled = this.settleWrite(requestId, { ...saved, title }, this.currentView(saved.workspaceId));
        if ("result" in settled) return settled.result;
        saved = settled.view;
        wrote = true;
      }
      if (!sameStrings(folders, saved.folders)) {
        const outcome = await this.updateSaved(client, requestId, saved, environmentId, folders, current, wrote, options);
        if ("result" in outcome) return outcome.result;
        saved = outcome.view;
      }
      return { type: "workspace/result", requestId, saved };
    } finally {
      saving.delete(environmentId);
    }
  }

  /** 新工作区：只用第一目录 `create`；`created:false` 是 exists，绝不覆盖已有记录。 */
  private async saveNew(
    client: DshClient,
    requestId: string,
    title: string,
    folders: readonly string[],
    current: () => boolean,
    options: WorkspaceRunOptions,
  ): Promise<WorkspaceResult> {
    let value: unknown;
    try {
      // 已有封装是窄类型；这里把回包收作 unknown 再逐字段校验。
      value = await createWorkspaceWithConfirmation(client, folders[0], current, options.confirmInstallationDirectory);
    } catch (error) {
      return current() ? failed(requestId, failureOf(error)) : failed(requestId, "stale");
    }
    if (!current()) return failed(requestId, "stale");
    const created = readCreateValue(value);
    if (created === undefined) return failed(requestId, "failed");
    const workspace = created.workspace;
    this.upsertWorkspace(workspace);
    if (!created.created) return failed(requestId, "exists");

    const environmentId = workspace.defaultEnvironmentId;
    // 创建只产生一个主目录，流增量可能还未到。已有环境（含更新的增量）不能覆盖。
    if (!this.environments.has(environmentId) && !this.removedEnvironmentIds.has(environmentId)) {
      this.upsertEnvironment({ environmentId, folders: [workspace.path], updatedAt: workspace.updatedAt });
    }
    // 创建已经成功。回执被较新的行盖过或环境已有并发更新时不能再用创建回执覆盖，
    // 把镜像里最新且完整的行交回作为可信基线；不完整 / 已移除时只报 stale。
    const expected: ManagedWorkspace = {
      workspaceId: workspace.workspaceId,
      title: workspace.title,
      path: workspace.path,
      sessionCount: workspace.sessionCount,
      environmentId,
      folders: [workspace.path],
    };
    const settled = this.settleWrite(requestId, expected, this.currentView(workspace.workspaceId));
    if ("result" in settled) return settled.result;
    return this.saveExisting(
      client,
      requestId,
      settled.view,
      title,
      [workspace.path, ...folders.slice(1)],
      current,
      options,
      true,
    );
  }

  /**
   * 改名一步。`partial` 表示此前已有成功的写（新建 / 创建后改名）。失败时若镜像仍是
   * 改名前的基线，把最新行作为 `partial` 的 `saved` 交回便于重试；若期间已被并发修改，
   * 改报 `stale` + 最新完整行（带最新基线重试会覆盖对方的修改）。
   */
  private async renameSaved(
    client: DshClient,
    requestId: string,
    view: ManagedWorkspace,
    title: string,
    current: () => boolean,
    partial: boolean,
  ): Promise<StepOutcome> {
    let value: unknown;
    try {
      value = await client.workspaceRename(view.workspaceId, title);
    } catch (error) {
      if (!current()) return { result: failed(requestId, "stale") };
      if (!partial) return { result: failed(requestId, failureOf(error)) };
      return { result: this.failedAfterWrite(requestId, view, this.currentView(view.workspaceId)) };
    }
    if (!current()) return { result: failed(requestId, "stale") };
    const renamed = readWorkspaceValue(value);
    if (renamed === undefined || renamed.workspaceId !== view.workspaceId) {
      if (!partial) return { result: failed(requestId, "failed") };
      return { result: this.failedAfterWrite(requestId, view, this.currentView(view.workspaceId)) };
    }
    // 走与流增量同一条 upsert：移除过的行、或比已安装投影更旧的回执不生效。
    this.upsertWorkspace(renamed);
    const next = this.currentView(view.workspaceId);
    return next === undefined ? { result: failed(requestId, "stale") } : { view: next };
  }

  /** 更新环境一步；`partial` 的含义同 {@link renameSaved}。 */
  private async updateSaved(
    client: DshClient,
    requestId: string,
    view: ManagedWorkspace,
    environmentId: string,
    folders: readonly string[],
    current: () => boolean,
    partial: boolean,
    options: WorkspaceRunOptions,
  ): Promise<StepOutcome> {
    let value: unknown;
    try {
      value = await client.workspaceUpdateEnvironment(environmentId, toResources(folders));
    } catch (error) {
      const failure = (cause: unknown): StepOutcome => {
        if (!current()) return { result: failed(requestId, "stale") };
        const latest = this.currentView(view.workspaceId);
        if (partial) return { result: this.failedAfterWrite(requestId, view, latest) };
        const reason = failureOf(cause);
        // 未写入时保留原 RPC 错误；只有风险重试依赖核对过的草稿基线。
        const stale = !latest || (reason === "installationDirectory" && !sameDraft(view, latest));
        return { result: failed(requestId, stale ? "stale" : reason) };
      };
      // 增量推送不会更换连接或镜像容器。每次等待后都要核对草稿，不能覆盖另一窗口的修改。
      const unchanged = () => {
        const latest = this.currentView(view.workspaceId);
        return current() && latest !== undefined && sameDraft(view, latest);
      };
      const rejected = installationDirectoryErrorPath(error);
      const confirm = options.confirmInstallationDirectory;
      if (!confirm || rejected === undefined || !unchanged()) return failure(error);
      const added = folders.filter(folder => !view.folders?.some(held => sameDirectory(held, folder)));
      const matched = added.find(folder => sameDirectory(folder, rejected));
      if (matched === undefined) return failure(error);

      // 接受标志覆盖整次更新；多目录只接受 Host 确认唯一风险项就是被拒目录的请求。
      if (added.length > 1) {
        let check: unknown;
        try {
          check = await client.workspaceCheckResources(toResources(added));
        } catch {
          return failure(error);
        }
        const inside = readInsideInstallationDirectory(check);
        if (!unchanged() || inside?.length !== 1 || !sameDirectory(inside[0], matched)) return failure(error);
      }
      if (!await confirmed(matched, confirm) || !unchanged()) return failure(error);
      try {
        value = await client.workspaceUpdateEnvironment(environmentId, toResources(folders), {
          acceptInstallationDirectory: true,
        });
      } catch (retryError) {
        return failure(retryError);
      }
    }
    if (!current()) return { result: failed(requestId, "stale") };
    const environment = readEnvironmentValue(value);
    if (environment === undefined || environment.environmentId !== environmentId) {
      if (!partial) return { result: failed(requestId, "failed") };
      return { result: this.failedAfterWrite(requestId, view, this.currentView(view.workspaceId)) };
    }
    this.upsertEnvironment(environment);
    const next = this.currentView(view.workspaceId);
    // 更新已经成功，但镜像里已是另一端更新的状态（回执较旧被忽略 / 默认环境被换掉 /
    // 另一端改名）：按期望状态核对，不一致就返回并发冲突回执。
    const expected: ManagedWorkspace = {
      ...view,
      path: environment.folders[0],
      environmentId,
      folders: [...environment.folders],
    };
    return this.settleWrite(requestId, expected, next);
  }

  /**
   * 写入成功后的期望状态核对：当下镜像与 `expected` 一致才继续 / 成功；不一致说明另一端
   * 已并发修改，返回 `stale` + 最新完整行（不完整 / 已移除时仅 `stale`）。
   */
  private settleWrite(
    requestId: string,
    expected: ManagedWorkspace,
    latest: ManagedWorkspace | undefined,
  ): StepOutcome {
    if (latest === undefined) return { result: failed(requestId, "stale") };
    return sameDraft(expected, latest)
      ? { view: latest }
      : { result: this.staleAfterWrite(requestId, latest) };
  }

  /**
   * 已写入成功后的并发冲突回执：`saved` 只接受环境身份与完整目录列表都在的镜像行，
   * 供界面校正草稿并阻断重试；没有完整行（环境已移除 / 未到齐）或目标已移除时只报 `stale`。
   */
  private staleAfterWrite(requestId: string, view: ManagedWorkspace | undefined): WorkspaceResult {
    return view === undefined || view.environmentId === undefined || view.folders === undefined
      ? failed(requestId, "stale")
      : failed(requestId, "stale", view);
  }

  /**
   * 后续一步失败（RPC 抛错 / 回执形状不对）且本次请求已有成功写入：`before` 是失败前
   * 的镜像基线。镜像仍与它一致才报 `partial` + 最新行，供按新基线重试；已被另一端并发
   * 修改时报 `stale` + 最新完整行（不能报 `partial`，否则带该基线重试会覆盖并发修改）。
   * 未成功写入的请求不走这里，保留原错误码且不捎 `saved`。
   */
  private failedAfterWrite(
    requestId: string,
    before: ManagedWorkspace,
    latest: ManagedWorkspace | undefined,
  ): WorkspaceResult {
    if (latest === undefined) return failed(requestId, "stale");
    if (!sameDraft(before, latest)) return this.staleAfterWrite(requestId, latest);
    return failed(requestId, "partial", latest);
  }

  /**
   * `run` 恢复后把带回 `saved` 的结果再与当下镜像对一次：内层返回之后仍可能有帧落地。
   * 目标行已移除 / 不完整（失效）→ 仅 `stale`；内容已变 → 并发冲突（`stale` + 最新完整行）；
   * 仍是同一份内容才保留原结果。
   */
  private revalidateSaved(requestId: string, result: WorkspaceResult): WorkspaceResult {
    if (result.saved === undefined) return result;
    const latest = this.currentView(result.saved.workspaceId);
    if (latest === undefined || latest.environmentId === undefined || latest.folders === undefined) {
      return failed(requestId, "stale");
    }
    return sameDraft(result.saved, latest) ? result : this.staleAfterWrite(requestId, latest);
  }

  private currentView(workspaceId: string): ManagedWorkspace | undefined {
    if (this.removedWorkspaceIds.has(workspaceId)) return undefined;
    const row = this.rows.find((candidate) => candidate.workspaceId === workspaceId);
    return row === undefined ? undefined : this.viewOf(row);
  }

  private viewOf(row: WorkspaceRow): ManagedWorkspace {
    const environment = this.environments.get(row.defaultEnvironmentId);
    if (environment === undefined) {
      // 环境未到齐（或已移除）：可以显示工作区自己的主目录，但不给 environmentId /
      // folders，避免把不完整列表当成可写基线。
      return { workspaceId: row.workspaceId, title: row.title, path: row.path, sessionCount: row.sessionCount };
    }
    return {
      workspaceId: row.workspaceId,
      title: row.title,
      path: environment.folders[0],
      sessionCount: row.sessionCount,
      environmentId: environment.environmentId,
      folders: [...environment.folders],
    };
  }

  /** 完整 baseline / replace：整份权威值，不做 `updatedAt` 比较；移除账本仍然生效。 */
  private replaceFromBaseline(value: unknown, opening: boolean): void {
    if (!isCompleteBaseline(value)) {
      // 新开一代的 baseline 形状不对（含旧版没有 environments 的形状）：旧状态不可再用。
      // `replace` 是同一代里的增量；坏形状只忽略，不抹掉已安装状态。
      if (opening) {
        this.rows = [];
        this.environments = new Map();
        this.ready = false;
      }
      return;
    }
    const environments = new Map<string, EnvironmentRow>();
    for (const raw of value.environments) {
      const environment = readEnvironmentRow(raw);
      if (environment === undefined || this.removedEnvironmentIds.has(environment.environmentId)) continue;
      environments.set(environment.environmentId, environment);
    }
    const installed = new Map<string, WorkspaceRow>();
    for (const raw of value.items) {
      const workspace = readWorkspaceRow(raw);
      if (workspace === undefined || this.removedWorkspaceIds.has(workspace.workspaceId)) continue;
      installed.set(workspace.workspaceId, workspace);
    }
    this.environments = environments;
    this.rows = [...installed.values()];
    this.ready = true;
  }

  /** 工作区 upsert：新行置顶，已有行原位替换；更旧或已移除的投影不生效。 */
  private upsertWorkspace(workspace: WorkspaceRow): void {
    if (this.removedWorkspaceIds.has(workspace.workspaceId)) return;
    const index = this.rows.findIndex((row) => row.workspaceId === workspace.workspaceId);
    const installed = this.rows[index];
    // 官方口径：只拒绝严格更旧的；相等表示同一时刻，后到者生效。
    if (installed !== undefined && Date.parse(workspace.updatedAt) < Date.parse(installed.updatedAt)) return;
    this.snapshot = undefined;
    this.rows = index === -1
      ? [workspace, ...this.rows]
      : this.rows.map((row, position) => (position === index ? workspace : row));
  }

  /** 环境 upsert：可以早于工作区 upsert；更旧或已移除的环境不生效。 */
  private upsertEnvironment(environment: EnvironmentRow): void {
    if (this.removedEnvironmentIds.has(environment.environmentId)) return;
    const installed = this.environments.get(environment.environmentId);
    if (installed !== undefined && Date.parse(environment.updatedAt) < Date.parse(installed.updatedAt)) return;
    this.snapshot = undefined;
    this.environments.set(environment.environmentId, environment);
  }

  /** `order` 只重排已有行：帧里没有的 id 不建行，没提到的行留在末尾（保持相对顺序）。 */
  private applyOrder(workspaceIds: readonly string[]): void {
    const rank = new Map<string, number>();
    workspaceIds.forEach((workspaceId, index) => {
      rank.set(workspaceId, index);
    });
    this.rows = this.rows
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const leftRank = rank.get(left.row.workspaceId) ?? Number.MAX_SAFE_INTEGER;
        const rightRank = rank.get(right.row.workspaceId) ?? Number.MAX_SAFE_INTEGER;
        return leftRank === rightRank ? left.index - right.index : leftRank - rightRank;
      })
      .map((entry) => entry.row);
  }
}

function isCompleteBaseline(value: unknown): value is { items: unknown[]; environments: unknown[] } {
  return isRecord(value) && Array.isArray(value.items) && Array.isArray(value.environments);
}
