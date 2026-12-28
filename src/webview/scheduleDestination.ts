import type { ScheduleProjectView, ScheduleTargetView, SessionSummaryView } from "../shared/chat";
import { scheduleProjectChoices } from "../shared/scheduleProjects";
import type { ScheduleEditorDraft } from "../shared/schedule";
import { workspaceInScope } from "../shared/workspacePath";

/** 只补调度选择器，不改写原本的会话列表 / 历史。旧版 cwd 候选也不得越过显式根。 */
export function schedulePickerSessions(
  sessions: readonly SessionSummaryView[],
  current: SessionSummaryView | undefined,
  title: string,
  untitled: string,
  roots: readonly { path: string }[] = [],
  sessionIds?: readonly string[],
): readonly SessionSummaryView[] {
  // 归属由宿主判定；旧 cwd 只用于生成目录选项，不能用于恢复被排除的会话。
  const allowed = sessionIds === undefined && !roots.length ? undefined : new Set(sessionIds);
  const candidates = allowed ? sessions.filter((row) => allowed.has(row.id)) : sessions;
  const cwdInScope = (row: SessionSummaryView): SessionSummaryView =>
    row.cwd !== undefined && !workspaceInScope({ path: row.cwd }, roots) ? { ...row, cwd: undefined } : row;
  const knownTitle = (value: string) => value.trim() && value !== current?.id ? value : "";
  const realTitle = knownTitle(title);
  let found = false;
  const choices = candidates.map((row) => {
    if (row.id !== current?.id) return cwdInScope(row);
    found = true;
    // 实际标题栏是当前会话的实时来源；只有它还没标题时才沿用列表中的已知标题。
    const displayTitle = realTitle || knownTitle(row.title) || untitled;
    return cwdInScope(row.title === displayTitle ? row : { ...row, title: displayTitle });
  });
  if (!current || found || (allowed && !allowed.has(current.id))) return choices;
  return [cwdInScope({ ...current, title: realTitle || knownTitle(current.title) || untitled }), ...choices];
}

/** 保留丢失的草稿值以供修正；绝不让浏览器的下拉框假装已经选中另一个落点。 */
export function scheduleDraftTargetUnavailable(
  draft: ScheduleEditorDraft,
  sessions: readonly SessionSummaryView[],
  projects: readonly ScheduleProjectView[] | undefined,
  workspaceTargets?: boolean,
  original?: ScheduleTargetView,
): boolean {
  if (draft.target === "session") return draft.sessionId !== "" && !sessions.some((row) => row.id === draft.sessionId);
  if (draft.workspaceId !== "") {
    return workspaceTargets !== true || !projects?.some((project) => project.workspaceId === draft.workspaceId);
  }
  // 已可见任务的未分组目录不必出现在注册表或会话里。只允许沿用原目录，不放宽新选值。
  if (original && original.kind !== "session" && !original.workspaceId && original.cwd === draft.cwd) return false;
  return draft.cwd !== "" && !scheduleProjectChoices(projects, sessions.map((row) => row.cwd)).items
    .some((choice) => choice.value === draft.cwd);
}
