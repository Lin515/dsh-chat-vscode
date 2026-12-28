import type { ScheduleProjectView, SessionSummaryView } from "../shared/chat";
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
): readonly SessionSummaryView[] {
  const cwdInScope = (row: SessionSummaryView): SessionSummaryView =>
    row.cwd !== undefined && !workspaceInScope({ path: row.cwd }, roots) ? { ...row, cwd: undefined } : row;
  const knownTitle = (value: string) => value.trim() && value !== current?.id ? value : "";
  const realTitle = knownTitle(title);
  let found = false;
  const choices = sessions.map((row) => {
    if (row.id !== current?.id) return cwdInScope(row);
    found = true;
    // 实际标题栏是当前会话的实时来源；只有它还没标题时才沿用列表中的已知标题。
    const displayTitle = realTitle || knownTitle(row.title) || untitled;
    return cwdInScope(row.title === displayTitle ? row : { ...row, title: displayTitle });
  });
  return current && !found ? [cwdInScope({ ...current, title: realTitle || knownTitle(current.title) || untitled }), ...choices] : choices;
}

/** 保留丢失的草稿值以供修正；绝不让浏览器的下拉框假装已经选中另一个落点。 */
export function scheduleDraftTargetUnavailable(
  draft: ScheduleEditorDraft,
  sessions: readonly SessionSummaryView[],
  projects: readonly ScheduleProjectView[] | undefined,
  workspaceTargets?: boolean,
): boolean {
  if (draft.target === "session") return draft.sessionId !== "" && !sessions.some((row) => row.id === draft.sessionId);
  if (draft.workspaceId !== "") {
    return workspaceTargets !== true || !projects?.some((project) => project.workspaceId === draft.workspaceId);
  }
  return draft.cwd !== "" && !scheduleProjectChoices(projects, sessions.map((row) => row.cwd)).items
    .some((choice) => choice.value === draft.cwd);
}
