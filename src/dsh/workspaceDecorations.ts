/**
 * VS Code 资源管理器里工作区根目录的装饰：只加“根工作区 / 子工作区”角标，不改动
 * VS Code 的工作区根结构或资源管理器节点顺序。
 *
 * 父子归属只由当前连接的 DSH 工作区目录列表决定：第一项（主目录）对应「根工作区」，
 * 其余目录对应「子工作区」。VS Code 根目录不在任何 DSH 工作区目录列表里时不加角标；
 * 目录在磁盘上是否嵌套不参与判断。路径按目录身份匹配，不解析符号链接。
 */
import * as vscode from "vscode";
import { directoryPathKey } from "../shared/workspacePath";

export type WorkspaceRootRole = "root" | "child";

export interface WorkspaceFolderLike {
  readonly uri: Pick<vscode.Uri, "scheme" | "authority" | "fsPath" | "path">;
}

/** DSH 工作区镜像中参与根目录归属判断的只读部分。 */
export interface WorkspaceMembership {
  readonly path: string;
  readonly folders?: readonly string[];
}

/** 宿主提供当前连接 DSH 工作区快照与变化通知的端口。 */
export interface WorkspaceMembershipSource {
  snapshot(): readonly WorkspaceMembership[] | undefined;
  subscribe(listener: () => void): vscode.Disposable;
}

function folderPath(uri: WorkspaceFolderLike["uri"]): string {
  return uri.scheme === "file" ? uri.fsPath : uri.path;
}

function workspaceRoles(
  workspaces: readonly WorkspaceMembership[] | undefined,
): Map<string, WorkspaceRootRole> {
  const roots = new Set<string>();
  const children = new Set<string>();
  for (const workspace of workspaces ?? []) {
    const listed = workspace.folders && workspace.folders.length > 0
      ? workspace.folders
      : [workspace.path];
    listed.forEach((path, index) => {
      if (!path) return;
      const key = directoryPathKey(path);
      (index === 0 ? roots : children).add(key);
    });
  }
  const roles = new Map<string, WorkspaceRootRole>();
  for (const key of roots) roles.set(key, "root");
  for (const key of children) roles.set(key, "child");
  return roles;
}

/**
 * DSH 工作区目录归属的稳定指纹：只含目录身份键与根 / 子角色，不含名称、会话成员
 * 或环境时间戳。控制器据此判断工作区变化是否真的改动了目录归属。
 */
export function workspaceMembershipFingerprint(
  workspaces: readonly WorkspaceMembership[] | undefined,
): string {
  return [...workspaceRoles(workspaces).entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, role]) => `${role}\0${key}`)
    .join("\0\0");
}

/**
 * 按 DSH 工作区目录归属给当前窗口的每个 VS Code 根目录归类：
 * - 工作区目录列表第一项（主目录）→ `root`，其余目录 → `child`；
 * - 同一目录既是某个工作区的主目录、又是另一个工作区的附加目录时，`child` 优先
 *   （它被另一个工作区包含，按子工作区显示）；
 * - 环境目录列表尚未到齐的工作区只用主目录 `path` 判定 `root`，不猜附加目录；
 * - 不包含在任何 DSH 工作区目录列表里的根返回 `undefined`。
 */
export function classifyWorkspaceRoots(
  folders: readonly WorkspaceFolderLike[],
  workspaces: readonly WorkspaceMembership[] | undefined,
): Array<WorkspaceRootRole | undefined> {
  const roles = workspaceRoles(workspaces);
  return folders.map((folder) => roles.get(directoryPathKey(folderPath(folder.uri))));
}

function uriKey(uri: Pick<vscode.Uri, "scheme" | "authority" | "fsPath" | "path">): string {
  return `${uri.scheme.toLowerCase()}\0${uri.authority.toLowerCase()}\0${directoryPathKey(folderPath(uri))}`;
}

interface DecorationEntry {
  readonly uri: vscode.Uri;
  readonly decoration: vscode.FileDecoration;
}

function sameDecoration(left: vscode.FileDecoration, right: vscode.FileDecoration): boolean {
  return left.badge === right.badge && left.tooltip === right.tooltip && left.color === right.color;
}

export class WorkspaceFolderDecorations
  implements vscode.FileDecorationProvider, vscode.Disposable
{
  private readonly changed = new vscode.EventEmitter<undefined | vscode.Uri | vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.changed.event;
  private readonly listeners: vscode.Disposable[] = [];
  private decorations = new Map<string, DecorationEntry>();

  constructor(private readonly source?: WorkspaceMembershipSource) {
    this.listeners.push(vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()));
    const unsubscribe = source?.subscribe(() => this.refresh());
    if (unsubscribe) this.listeners.push(unsubscribe);
    this.rebuild();
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    return this.decorations.get(uriKey(uri))?.decoration;
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
    this.changed.dispose();
  }

  private refresh(): void {
    const changedUris = this.rebuild();
    if (changedUris.length > 0) this.changed.fire(changedUris);
  }

  /** 重建装饰表，只返回角标新增、撤下或内容变化的根目录 URI。 */
  private rebuild(): vscode.Uri[] {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const roles = classifyWorkspaceRoots(folders, this.source?.snapshot());
    const next = new Map<string, DecorationEntry>();
    folders.forEach((folder, index) => {
      const role = roles[index];
      if (role === "root") {
        next.set(
          uriKey(folder.uri),
          {
            uri: folder.uri,
            // VS Code 的 FileDecoration 角标最多两个字符；完整角色放在悬停提示。
            decoration: new vscode.FileDecoration(vscode.l10n.t("R"), vscode.l10n.t("Root workspace")),
          },
        );
      } else if (role === "child") {
        next.set(
          uriKey(folder.uri),
          {
            uri: folder.uri,
            decoration: new vscode.FileDecoration(vscode.l10n.t("C"), vscode.l10n.t("Child workspace")),
          },
        );
      }
    });
    const changed: vscode.Uri[] = [];
    for (const [key, entry] of this.decorations) {
      const replacement = next.get(key);
      if (!replacement || !sameDecoration(entry.decoration, replacement.decoration)) {
        changed.push(entry.uri);
      }
    }
    for (const [key, entry] of next) {
      if (!this.decorations.has(key)) changed.push(entry.uri);
    }
    this.decorations = next;
    return changed;
  }
}
