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

/**
 * 原生模态警告：所选目录位于 DSH 安装目录内，更新 DSH 会替换整个安装目录。
 *
 * 只有用户明确点选「仍要添加」才返回 true；取消 / 关闭窗口返回 false。调用方必须先确认
 * Host 的 `workspace/installation-directory` 拒绝且路径属于本次请求，并在询问后重新核对
 * 连接、客户端与目录授权仍然有效，再决定是否带接受标志重试。
 */
export async function confirmAddInsideInstallationDirectory(path: string): Promise<boolean> {
  const addLabel = vscode.l10n.t("Add Anyway");
  const picked = await vscode.window.showWarningMessage(
    vscode.l10n.t("Add “{0}” inside the DSH installation directory?", path),
    {
      modal: true,
      detail: vscode.l10n.t(
        "Updating DSH replaces the whole installation directory, so files saved in this folder may be lost.",
      ),
    },
    addLabel,
  );
  return picked === addLabel;
}

/** 工作区管理不借用聊天的换根动作。选择器只授予本页向本次连接提交该路径的资格。 */
export class WorkspaceAccess {
  private readonly chosen = new Set<string>();
  /** 本页明确同意“保存后同时加入 VS Code”的目录（选择器询问或目录行快捷添加），按目录身份键记录。 */
  private readonly vscodeRootConsents = new Set<string>();

  /** 本机权限丢失后，恢复权限也必须重新确认；不影响 DSH 目录草稿。 */
  revokeVscodeRoots(): void {
    this.vscodeRootConsents.clear();
  }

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
    return this.isChosen(path) || this.isVscodeRoot(path);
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
      if (this.vscodeRootConsents.delete(this.pathKey(path))) taken.push(path);
    }
    return taken;
  }

  /**
   * `local` 由控制器按当前窗口与页面计算（受信任窗口、客户端存在且未另选执行主机），
   * 不按连接 URL 区分；它只决定本机目录操作资格，目录是否可用由本机路径检查与 DSH 裁决。
   */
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
    if (!local) this.revokeVscodeRoots();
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
            this.vscodeRootConsents.add(this.pathKey(path));
          }
        }
        return { ...reply, path, ...(vscodeRoot ? { vscodeRoot: true } : {}) };
      }
      case "setVscodeRootPending": {
        const { path, workspaceId, pending } = operation;
        if (
          typeof path !== "string" || !path || path.includes("\0") ||
          (workspaceId !== undefined &&
            (typeof workspaceId !== "string" || !workspaceId || workspaceId.length > 256)) ||
          typeof pending !== "boolean"
        ) {
          return { ...reply, error: "invalid" };
        }
        const key = this.pathKey(path);
        // 撤回不需要目录仍可用，也不撤销将其保留在 DSH 草稿中的资格。
        if (pending && !local) return denied;
        if (!pending || this.isVscodeRoot(path)) {
          this.vscodeRootConsents.delete(key);
          return reply;
        }
        const row = workspaceId === undefined
          ? undefined
          : items.find(item => item.workspaceId === workspaceId);
        // 草稿指向的工作区已经不存在：不能确认任何写入，包括只记下同意。
        if (workspaceId !== undefined && row === undefined) return stale;
        const listed = row?.folders?.some(folder => this.pathKey(folder) === key);
        if (!listed && !this.isChosen(path)) return denied;
        this.vscodeRootConsents.add(key);
        return { ...reply, vscodeRoot: true };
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
        // 非本机环境（VS Code 远程窗口或会话另选执行主机）仍可保留已有 DSH 目录，
        // 但不能借此消费本机追加授权或加入新的本机目录。
        if (operation.kind === "save" && operation.vscodeRoots !== undefined) {
          const roots = operation.vscodeRoots;
          if (!Array.isArray(roots) || roots.some(path => typeof path !== "string" || !folders.includes(path))) {
            return { ...reply, error: "invalid" };
          }
          if (roots.length && (!local || roots.some(path => !this.vscodeRootConsents.has(this.pathKey(path))))) {
            return denied;
          }
        }
        const base = operation.kind === "save" ? operation.base : undefined;
        const row = base && items.find(item => item.workspaceId === base.workspaceId);
        if (base && (!row?.folders || row.environmentId !== base.environmentId)) return stale;
        const existing = new Set(operation.kind === "check" ? items.flatMap(item => item.folders ?? []) : row?.folders);
        if (!folders.every(path => existing.has(path) || (local && this.localCandidate(path)))) {
          // 外部已移除的目录不再有权写入：提示用户重新读取，而不是覆盖新的列表。
          return base ? stale : denied;
        }
        return manager.run(client, request, current, {
          confirmInstallationDirectory: (path) => confirmAddInsideInstallationDirectory(path),
        });
      }
      default: return { ...reply, error: "invalid" };
    }
  }
}
