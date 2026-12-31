import type { ToolCallView } from "./chat";

/** 聊天工具行只依赖子调用的 name；分组表和前缀判定由官方副本维护。 */
export { sharedSubCallActivity, type SubCallActivity } from "../vendor/ui-tool/sub-call-activity";

export function isToolActive(tool: ToolCallView): boolean {
  return tool.status === "running" || tool.status === "pending";
}

function startTime(tool: ToolCallView): number {
  return typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt) ? tool.startedAt : -Infinity;
}

/** 先序清单并非启动顺序。有效时间优先，同一时刻或都没有时间时取后出现的调用。 */
export function latestRunningTool(current: ToolCallView | undefined, candidate: ToolCallView): ToolCallView | undefined {
  if (!isToolActive(candidate)) return current;
  return !current || startTime(candidate) >= startTime(current) ? candidate : current;
}
