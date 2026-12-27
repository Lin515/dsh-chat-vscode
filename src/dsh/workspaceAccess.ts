import * as vscode from "vscode";
import type { WorkspaceRequest, WorkspaceResult } from "../shared/workspaceManagement";
import {
  basenameWorkspacePath,
  directoryPathKey,
  upperDriveLetter,
} from "../shared/workspacePath";
import type { DshClient } from "./client";
import { isLocalDirectory } from "./localAccess";
import type { WorkspaceManager } from "./workspaceManager";

/** 工作区管理不借用聊天的换根动作。选择器只授予本页向本次连接提交该路径的资格。 */
export class WorkspaceAccess {
  private readonly chosen = new Set<string>();
  /** 本页明确同意“保存后同时加入 VS Code”的目录（选择器询问或目录行快捷添加），按目录身份键记录。 */
  private readonly vscodeRoots = new Set<string>();

  private pathKey(path: string): string {
    return directoryPathKey(upperDriveLetter(path));
  }

  private isChosen(path: string): boolean {
    const key = this.pathKey(path);
    for (const chosen of this.chosen) {
      if (this.pathKey(chosen) === key) return true;
    }
    return false;
  }

  private localCandidate(path: string): boolean {
    const key = this.pathKey(path);
    return this.isChosen(path) || (vscode.workspace.workspaceFolders ?? []).some(({ uri }) =>
      uri.scheme === "file" && this.pathKey(uri.fsPath) === key);
  }

  private isVscodeRoot(path: string): boolean {
    const key = this.pathKey(path);
    return (vscode.workspace.workspaceFolders ?? []).some(({ uri }) =>
      uri.scheme === "file" && this.pathKey(uri.fsPath) === key);
  }

  /**
   * 取走本次保存可写入 VS Code 的已确认目录。只认本页明确同意过的路径（原生询问
   * 或目录行快捷添加），界面回传的列表不能单独授权；每个确认只消费一次。
   */
  takeVscodeRoots(paths: readonly string[] | undefined): string[] {
    if (!paths) return [];
    const taken: string[] = [];
    for (const path of paths) {
      if (this.vscodeRoots.delete(this.pathKey(path))) taken.push(path);
    }
    return taken;
  }

  async run(
    request: WorkspaceRequest,
    manager: WorkspaceManager,
    client: DshClient,
    local: boolean,
    current: () => boolean,
  ): Promise<WorkspaceResult> {
    const { requestId, operation } = request;
    const reply: WorkspaceResult = { type: "workspace/result", requestId };
    const denied: WorkspaceResult = { ...reply, error: "denied" };
    const stale: WorkspaceResult = { ...reply, error: "stale" };
    if (!current()) return stale;
    const items = manager.items;
    if (!items || !operation) return denied;
    switch (operation.kind) {
      case "pick": {
        if (!local) return denied;
        const [uri] = (await vscode.window.showOpenDialog({
          canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
        })) ?? [];
        if (!current()) return stale;
        if (!uri) return reply;
        if (uri.scheme !== "file" || !await isLocalDirectory(uri.fsPath)) return denied;
        if (!current()) return stale;
        const path = upperDriveLetter(uri.fsPath);
        this.chosen.add(path);
        let vscodeRoot = false;
        // 添加到 DSH 工作区与追加为 VS Code 根目录是两件独立的写入。这里只询问并
        // 记下同意，等 DSH 保存成功后再追加根目录：单根转多根可能重启扩展宿主，
        // 不能在返回选择结果前改 VS Code 工作区，否则未保存的草稿会随界面重载丢失。
        if (!this.isVscodeRoot(path)) {
          const addLabel = vscode.l10n.t("Add to VS Code Workspace");
          const picked = await vscode.window.showInformationMessage(
            vscode.l10n.t(
              "Also add “{0}” to the VS Code workspace?",
              basenameWorkspacePath(path) || path,
            ),
            {
              modal: true,
              detail: vscode.l10n.t(
                "The folder is appended as a workspace root after you save this DSH workspace.",
              ),
            },
            addLabel,
          );
          if (!current()) return stale;
          if (picked === addLabel) {
            vscodeRoot = true;
            this.vscodeRoots.add(this.pathKey(path));
          }
        }
        return { ...reply, path, ...(vscodeRoot ? { vscodeRoot: true } : {}) };
      }
      case "addVscodeRoot": {
        if (!local) return denied;
        const { path, workspaceId, defer } = operation;
        if (
          typeof path !== "string" || !path || path.includes("\0") ||
          (workspaceId !== undefined &&
            (typeof workspaceId !== "string" || !workspaceId || workspaceId.length > 256)) ||
          (defer !== undefined && typeof defer !== "boolean")
        ) {
          return { ...reply, error: "invalid" };
        }
        if (this.isVscodeRoot(path)) return reply;
        const row = workspaceId === undefined
          ? undefined
          : items.find(item => item.workspaceId === workspaceId);
        // 草稿指向的工作区已经不存在：不能确认任何写入，包括只记下同意。
        if (workspaceId !== undefined && row === undefined) return stale;
        const key = this.pathKey(path);
        const listed = row !== undefined && (
          this.pathKey(row.path) === key ||
          (row.folders ?? []).some(folder => this.pathKey(folder) === key)
        );
        if (defer === true) {
          // 延迟追加只来自本页目录行：目录必须已是该 DSH 工作区的目录，或由本页
          // 系统选择器选出但仍未保存。保存成功后的取走仍只消费这里的同意。
          if (!listed && !this.isChosen(path)) return denied;
          this.vscodeRoots.add(key);
          return { ...reply, vscodeRoot: true };
        }
        if (!listed) return workspaceId !== undefined ? stale : denied;
        return { ...reply, path, vscodeRoot: true };
      }
      case "reveal": {
        const { path } = operation;
        if (!local || typeof path !== "string" || !path || path.includes("\0")) return denied;
        const listed = () => this.localCandidate(path) || manager.items?.some(item => item.folders?.includes(path));
        // 禁止按服务端提供的 UNC 路径主动连接共享；本地根或用户亲自选择的目录除外。
        if (/^[/\\]{2}/u.test(path) && !this.localCandidate(path)) return denied;
        if (!listed() || !await isLocalDirectory(path)) return denied;
        if (!current() || !listed()) return stale;
        await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(path));
        return reply;
      }
      case "check":
      case "save": {
        // 传回来的 base 不是授权来源。已有目录可原样保留、调序或移除，新增路径只认本页选择和现有根。
        const { folders } = operation;
        if (!Array.isArray(folders) || !folders.length || folders.some(path => typeof path !== "string" || !path)) {
          return { ...reply, error: "invalid" };
        }
        const base = operation.kind === "save" ? operation.base : undefined;
        const row = base && items.find(item => item.workspaceId === base.workspaceId);
        if (base && (!row?.folders || row.environmentId !== base.environmentId)) return stale;
        const existing = new Set(operation.kind === "check" ? items.flatMap(item => item.folders ?? []) : row?.folders);
        if (!folders.every(path => existing.has(path) || (local && this.localCandidate(path)))) {
          // 外部已移除的目录不再有权写入：提示用户重新读取，而不是覆盖新的列表。
          return base ? stale : denied;
        }
        return manager.run(client, request, current);
      }
      default: return { ...reply, error: "invalid" };
    }
  }
}
