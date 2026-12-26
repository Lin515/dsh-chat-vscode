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
 */

import {
  DshApiError,
  DshAuthError,
  endpointRemoved,
  type DshClient,
  type WorkspaceDirectoryResource,
} from "./client";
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

/** 请求形状校验；`pick` / `reveal` 由主代理拦截，这里不接受。 */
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
    let base: ManagedWorkspace | undefined;
    if (operation.base !== undefined) {
      base = readManagedBase(operation.base);
      if (base === undefined) return undefined;
    }
    return {
      type: "workspace/manage",
      requestId,
      generation,
      operation: { kind: "save", ...(base === undefined ? {} : { base }), title: operation.title, folders },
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
  private readonly savingEnvironments = new Set<string>();

  /** 断线 / 换连接 / 新开流：清空当前连接的全部可见状态与移除账本，`items` 回到 `undefined`。 */
  reset(): void {
    this.rows = [];
    this.environments = new Map();
    this.ready = false;
    this.removedWorkspaceIds.clear();
    this.removedEnvironmentIds.clear();
  }

  /** 当前连接的多目录镜像；旧版、未收到完整基线或已重置时为 `undefined`。 */
  get items(): ManagedWorkspace[] | undefined {
    return this.ready ? this.rows.map((row) => this.viewOf(row)) : undefined;
  }

  /**
   * 消费一条 `workspace/follow` 帧。只接受本模块关心的类型；其余（`archived` /
   * `pinned` / 未知帧 / 坏形状）一律忽略，不改镜像。
   */
  accept(frame: unknown): void {
    if (!isRecord(frame)) return;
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
  async run(client: DshClient, request: WorkspaceRequest, current: () => boolean): Promise<WorkspaceResult> {
    const requestId = requestIdOf(request);
    const parsed = readRequest(request);
    if (parsed === undefined) return failed(requestId, "invalid");
    if (!current()) return failed(parsed.requestId, "stale");
    if (!this.ready) return failed(parsed.requestId, "unavailable");
    if (parsed.operation.kind === "check") {
      return await this.check(client, parsed.requestId, parsed.operation, current);
    }
    return await this.save(client, parsed.requestId, parsed.operation, current);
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
  ): Promise<WorkspaceResult> {
    const title = operation.title.trim();
    if (operation.base !== undefined) {
      return await this.saveExisting(client, requestId, operation.base, title, operation.folders, current);
    }
    return await this.saveNew(client, requestId, title, operation.folders, current);
  }

  /** 已有工作区：先对照草稿基线，再只写变化（先改名，后更新环境）。 */
  private async saveExisting(
    client: DshClient,
    requestId: string,
    base: ManagedWorkspace,
    title: string,
    folders: readonly string[],
    current: () => boolean,
  ): Promise<WorkspaceResult> {
    const installed = this.currentView(base.workspaceId);
    // 基线对不上当前镜像（别人改过 / 删了 / 自己草稿过期）：不写。
    if (installed === undefined || !sameDraft(base, installed)) return failed(requestId, "stale");
    // 环境信息没到齐时不能拿主目录冒充完整目录列表写回。
    const environmentId = installed.environmentId;
    if (environmentId === undefined || installed.folders === undefined) return failed(requestId, "unavailable");
    if (this.savingEnvironments.has(environmentId)) return failed(requestId, "stale");
    this.savingEnvironments.add(environmentId);
    try {
      let saved = installed;
      let wrote = false;
      if (title !== saved.title) {
        const outcome = await this.renameSaved(client, requestId, saved, title, current, false);
        if ("result" in outcome) return outcome.result;
        // 环境在改名期间被换掉（或环境增量已移除）：草稿基线已经过期，不能继续写。
        if (outcome.view.environmentId !== environmentId) return failed(requestId, "stale");
        saved = outcome.view;
        wrote = true;
      }
      if (!sameStrings(folders, saved.folders)) {
        const outcome = await this.updateSaved(client, requestId, saved, environmentId, folders, current, wrote);
        if ("result" in outcome) return outcome.result;
        saved = outcome.view;
      }
      return { type: "workspace/result", requestId, saved };
    } finally {
      this.savingEnvironments.delete(environmentId);
    }
  }

  /** 新工作区：只用第一目录 `create`；`created:false` 是 exists，绝不覆盖已有记录。 */
  private async saveNew(
    client: DshClient,
    requestId: string,
    title: string,
    folders: readonly string[],
    current: () => boolean,
  ): Promise<WorkspaceResult> {
    let value: unknown;
    try {
      // 已有封装是窄类型；这里把回包收作 unknown 再逐字段校验。
      value = await client.createWorkspace(folders[0]);
    } catch (error) {
      return failed(requestId, failureOf(error));
    }
    if (!current()) return failed(requestId, "stale");
    const created = readCreateValue(value);
    if (created === undefined) return failed(requestId, "failed");
    const workspace = created.workspace;
    this.upsertWorkspace(workspace);
    if (!created.created) return failed(requestId, "exists");

    const environmentId = workspace.defaultEnvironmentId;
    if (this.savingEnvironments.has(environmentId)) return failed(requestId, "stale");
    this.savingEnvironments.add(environmentId);
    try {
      // `workspace/create` 建的环境只有一个主目录资源（`environments.create` 的契约）。
      // 流里的 `environment` 增量可能还没到；先用 create 回包补出这一项，让保存后的
      // 草稿基线与镜像对得上。已有环境（含更新的增量）不覆盖。
      if (!this.environments.has(environmentId) && !this.removedEnvironmentIds.has(environmentId)) {
        this.upsertEnvironment({ environmentId, folders: [workspace.path], updatedAt: workspace.updatedAt });
      }
      let saved = this.currentView(workspace.workspaceId);
      if (saved === undefined || saved.environmentId !== environmentId || saved.folders === undefined) {
        return failed(requestId, "stale");
      }
      if (title !== saved.title) {
        const outcome = await this.renameSaved(client, requestId, saved, title, current, true);
        if ("result" in outcome) return outcome.result;
        if (outcome.view.environmentId !== environmentId) return failed(requestId, "stale");
        saved = outcome.view;
      }
      if (!sameStrings(folders, saved.folders)) {
        const outcome = await this.updateSaved(client, requestId, saved, environmentId, folders, current, true);
        if ("result" in outcome) return outcome.result;
        saved = outcome.view;
      }
      return { type: "workspace/result", requestId, saved };
    } finally {
      this.savingEnvironments.delete(environmentId);
    }
  }

  /**
   * 改名一步。`partial` 表示此前已有成功的写（新建 / 创建后改名），失败时把镜像里
   * 最新的行作为 `saved` 交回，便于带新基线重试。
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
      return { result: partial ? this.partialAfterWrite(requestId, view.workspaceId) : failed(requestId, failureOf(error)) };
    }
    if (!current()) return { result: failed(requestId, "stale") };
    const renamed = readWorkspaceValue(value);
    if (renamed === undefined || renamed.workspaceId !== view.workspaceId) {
      return { result: partial ? this.partialAfterWrite(requestId, view.workspaceId) : failed(requestId, "failed") };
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
  ): Promise<StepOutcome> {
    let value: unknown;
    try {
      value = await client.workspaceUpdateEnvironment(environmentId, toResources(folders));
    } catch (error) {
      if (!current()) return { result: failed(requestId, "stale") };
      const latest = this.currentView(view.workspaceId);
      if (latest === undefined) return { result: failed(requestId, "stale") };
      return { result: partial ? failed(requestId, "partial", latest) : failed(requestId, failureOf(error)) };
    }
    if (!current()) return { result: failed(requestId, "stale") };
    const environment = readEnvironmentValue(value);
    if (environment === undefined || environment.environmentId !== environmentId) {
      if (!partial) return { result: failed(requestId, "failed") };
      const latest = this.currentView(view.workspaceId);
      return { result: latest === undefined ? failed(requestId, "stale") : failed(requestId, "partial", latest) };
    }
    this.upsertEnvironment(environment);
    const next = this.currentView(view.workspaceId);
    return next === undefined ? { result: failed(requestId, "stale") } : { view: next };
  }

  /**
   * 新建 / 改名已成功之后的失败：把镜像里最新的那一行交回界面校正草稿。
   * 行已经不在（被并发移除）时只能报 `stale`，不能用回执复活它。
   */
  private partialAfterWrite(requestId: string, workspaceId: string): WorkspaceResult {
    const saved = this.currentView(workspaceId);
    return saved === undefined ? failed(requestId, "stale") : failed(requestId, "partial", saved);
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
    this.rows = index === -1
      ? [workspace, ...this.rows]
      : this.rows.map((row, position) => (position === index ? workspace : row));
  }

  /** 环境 upsert：可以早于工作区 upsert；更旧或已移除的环境不生效。 */
  private upsertEnvironment(environment: EnvironmentRow): void {
    if (this.removedEnvironmentIds.has(environment.environmentId)) return;
    const installed = this.environments.get(environment.environmentId);
    if (installed !== undefined && Date.parse(environment.updatedAt) < Date.parse(installed.updatedAt)) return;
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
