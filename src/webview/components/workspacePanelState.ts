import type { ManagedWorkspace } from "../../shared/workspaceManagement";
import { sameWorkspacePath, type WorkspaceProblem } from "../workspaceEditor";

/**
 * 工作区管理抽屉的纯状态判据（不碰 DOM、不发 IPC）。
 *
 * 阻断态（并发修改 / 已删除 / 保存回执 stale）只由用户显式重新加载、取消或重新落点解除；
 * 目录校验、选择目录或定位失败不得把它覆盖成可保存的普通错误。
 */
export function isBlockingWorkspaceProblem(
  problem: WorkspaceProblem | null | undefined,
): boolean {
  return problem === "conflict" || problem === "removed" || problem === "stale";
}

/**
 * 环境未到齐（基线没有 `folders`）时，环境增量到达能否直接补全基线。
 *
 * 仅当原基线确实缺目录、工作区身份与主目录不变、服务端标题也未变时才成立；原基线若
 * 已有 `environmentId`，到达的环境必须是同一个 ID（换 ID 不算补全）。主目录按规范化
 * 路径比较，允许同一目录的不同分隔符 / 大小写拼写。调用方随后把完整目录写入草稿的
 * 目录列表，但保留用户已输入的名称。真实并发（服务端标题变了）与移除不满足这里，
 * 继续走原有冲突 / 移除路径。
 */
export function canCompleteWorkspaceFolders(
  base: ManagedWorkspace,
  incoming: ManagedWorkspace,
): boolean {
  return (
    base.workspaceId === incoming.workspaceId &&
    base.folders === undefined &&
    incoming.folders !== undefined &&
    incoming.environmentId !== undefined &&
    (base.environmentId === undefined || incoming.environmentId === base.environmentId) &&
    incoming.title === base.title &&
    sameWorkspacePath(base.path, incoming.path)
  );
}
