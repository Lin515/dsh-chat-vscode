/** DSH 工作区与目录编辑快照。路径仅用于展示和目录选择，不能充当工作区 ID。 */
export interface ManagedWorkspace {
  workspaceId: string;
  title: string;
  path: string;
  sessionCount: number;
  /** 环境未到齐时可以显示该行，但不能用主目录代替完整列表写回。 */
  environmentId?: string;
  folders?: string[];
}

export interface WorkspaceManagement {
  /** 仅在当前连接的完整新版基线之后可用，重连使旧草稿失效。 */
  generation: number;
  items: ManagedWorkspace[];
  currentId?: string;
  /** 当前页是否允许选择、导入和定位本机目录，不代表服务端已验证目录可用。 */
  local: boolean;
}

export type WorkspaceOperation =
  | { kind: "pick" }
  | { kind: "check"; folders: string[] }
  | { kind: "reveal"; path: string }
  | {
      kind: "setVscodeRootPending";
      /** 目录所属的 DSH 工作区；新建草稿中尚未保存的目录没有该 ID。 */
      workspaceId?: string;
      path: string;
      /** 只登记或撤回本页的追加意愿，不直接修改 VS Code 根目录。 */
      pending: boolean;
    }
  | {
      kind: "save";
      base?: ManagedWorkspace;
      title: string;
      folders: string[];
      /**
       * 本次保存成功后要追加为 VS Code 工作区根的已确认目录。只来自本页系统选择器
       * 询问或目录行快捷添加的明确同意；未保存、移除目录或保存失败时都不写入 VS Code。
       */
      vscodeRoots?: string[];
    };

export interface WorkspaceRequest {
  type: "workspace/manage";
  generation: number;
  requestId: string;
  operation: WorkspaceOperation;
}

export type WorkspaceFailure =
  | "stale"
  | "invalid"
  | "unavailable"
  | "denied"
  | "failed"
  | "exists"
  | "partial"
  /** 所选目录位于 Host 的 DSH 安装目录内，且用户没有确认接受。 */
  | "installationDirectory";

/** 只返回发起的聊天窗口；界面只接收在途请求的回执。取消选目录时不带 path。 */
export interface WorkspaceResult {
  type: "workspace/result";
  requestId: string;
  /**
   * `stale` 表示草稿基线、连接、权限或目标已失效。若本次已有写入成功且当前连接 / 权限
   * 与镜像目标仍可信、环境身份和完整目录列表齐全，并发冲突的 `stale` 会同时给出最新的
   * `saved`；界面应保留草稿并阻断重试，不能继续按旧草稿写入。后续步骤失败时镜像已被
   * 并发修改也按同样方式返回 `stale`，只有镜像仍是原基线才返回 `partial`。
   */
  error?: WorkspaceFailure;
  path?: string;
  unavailable?: string[];
  /** 保存成功、并发冲突（`stale`），或创建 / 重命名成功但后续保存失败（`partial`）时，用于校正草稿基线。 */
  saved?: ManagedWorkspace;
  /**
   * `pick` 回执：用户在原生询问中同意保存后把所选目录同时追加为 VS Code 根目录。
   * `setVscodeRootPending` 回执：仅在该目录仍待保存后加入时为 true。
   */
  vscodeRoot?: boolean;
}
