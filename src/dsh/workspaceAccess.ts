import * as vscode from "vscode";
import type { WorkspaceRequest, WorkspaceResult } from "../shared/workspaceManagement";
import { upperDriveLetter } from "../shared/workspacePath";
import type { DshClient } from "./client";
import { LocalAccessGate, LocalFsBudget } from "./localAccess";
import type { WorkspaceManager } from "./workspaceManager";

/** 工作区管理不借用聊天的换根动作。选择器只授予本页向本次连接提交该路径的资格。 */
export class WorkspaceAccess {
  private readonly chosen = new Set<string>();
  private readonly gate = new LocalAccessGate();

  private localCandidate(path: string): boolean {
    return this.chosen.has(path) || (vscode.workspace.workspaceFolders ?? []).some(({ uri }) =>
      uri.scheme === "file" && upperDriveLetter(uri.fsPath) === path);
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
        if (uri.scheme !== "file" || !await this.gate.allows(uri.fsPath, new LocalFsBudget())) return denied;
        if (!current()) return stale;
        const path = upperDriveLetter(uri.fsPath);
        this.chosen.add(path);
        return { ...reply, path };
      }
      case "reveal": {
        const { path } = operation;
        if (!local || typeof path !== "string" || !path || path.includes("\0")) return denied;
        const listed = () => this.localCandidate(path) || manager.items?.some(item => item.folders?.includes(path));
        // 禁止按服务端提供的 UNC 路径主动连接共享；本地根或用户亲自选择的目录除外。
        if (/^[/\\]{2}/u.test(path) && !this.localCandidate(path)) return denied;
        if (!listed() || !await this.gate.allows(path, new LocalFsBudget())) return denied;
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
