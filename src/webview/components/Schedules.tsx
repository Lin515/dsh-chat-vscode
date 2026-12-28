import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ChatState, ScheduleItemView, ScheduleProjectView, SessionSummaryView } from "../../shared/chat";
import {
  deviceZone,
  formatScheduleStamp,
  orderSchedules,
  recordTimeZone,
  relativeText,
  scheduleChangeFromDraft,
  scheduleCreateDraft,
  scheduleCreateRequestOf,
  scheduleForSession,
  scheduleFrequency,
  scheduleIsActive,
  scheduleNextRunAt,
  schedulePatchOf,
  scheduleStatusOf,
  scheduleTargetDiffers,
  scheduleTargetError,
  scheduleTargetSessionId,
  scheduleTimingIssue,
  type ScheduleEditorDraft,
  type ScheduleTexts,
} from "../../shared/schedule";
import { post } from "../bridge";
import { autoResetMs, killSettled, pressKill, type KillPhase } from "../jobsKill";
import { IconChevronDown, IconPause, IconPlay, IconPlus, IconTrash } from "../icons";
import { useLocale, useTexts, type Texts } from "../texts";
import type { ScheduleHistoryState, AppState } from "../state";
import { scheduleNextOpId, scheduleResultSettles, type SchedulePendingOp } from "../scheduleOps";
import { scheduleRowControls } from "../scheduleControls";
import {
  scheduleEditorReducer,
  scheduleEditorState,
  scheduleEditorStateConflict,
  scheduleEditorStateDirty,
} from "../scheduleEditorState";
import { ScheduleEditor } from "./ScheduleEditor";
import { scheduleProjectChoices, scheduleWorkspaceChoices } from "../../shared/scheduleProjects";
import { useScheduleProjects } from "../scheduleProjects";
import { scheduleDraftTargetUnavailable } from "../scheduleDestination";

/**
 * 后台任务抽屉里的**自动化任务**分区（DSH `schedule`）。
 *
 * 宿主保留零形参 `schedule/catalog` 的全局目录，只下发当前根范围内可见的任务。
 * 「全部任务」展示这份可见目录；「本会话」再按 `involvedSessionIds` / 投递落点派生。
 *
 * 三种视图状态各自独立，不许合并成一句「没有任务」：
 * - 清单：`loading` / `ready`（可能是空表）/ `unsupported`（服务端没这组端点）/ `error`；
 * - 详情：名称 / 指令 / 目标 / 运行时间（可编辑）与执行记录（按需分页读取）分开；
 * - 变更结算：每次请求都等一条来自宿主的 `schedules/result` 帧，且只认**自己这一次**
 *   操作标识（见 `scheduleOps.ts`）。
 *
 * 服务端代际决定入口：旧代（`legacy`）只保留查看、改时间与删除；创建 / 立即运行 /
 * 暂停恢复 / 目标编辑都是新代才有的能力，旧代一律不暴露。
 */

/** 面板要向界面状态机发的动作（收窄，别的发不出去）。 */
export type ScheduleAction = {
  type: "ui/scheduleHistoryRequest";
  id: string;
  reset?: boolean;
  opId?: number;
};

/** 执行记录的读取状态（`AppState.scheduleHistory` 的一条）。 */
type HistoryEntry = ScheduleHistoryState;

/** 视图范围：本会话（派生过滤）或全部可见任务。 */
type ScheduleScopeView = "session" | "all";
/** 状态筛选。 */
type ScheduleStatusFilter = "all" | "active" | "paused" | "ended";

/**
 * 执行记录此刻该不该自动读第一页（纯函数，离线可断言）。
 *
 * 收起时一概不读。一次展开里**成功 / `code` / 失败 / 宿主不可用都是终点**：只有刚
 * 展开（`expandIntent`）时，上一次的 `code` 才放行一次重读——它曾经每收到一帧就再发
 * 一次，成为无上限的往返。`code` 与失败都保留界面上的手动重试（与官方
 * `DeliveryHistory` 的 `delivery.*` 失败态 + 按钮一致）。
 */
export function scheduleHistoryShouldLoad(
  open: boolean,
  entry: ScheduleHistoryState | undefined,
  expandIntent: boolean,
): boolean {
  if (!open) return false;
  if (entry === undefined) return true;
  if (entry.loading) return false;
  if (entry.code !== undefined) return expandIntent;
  if (entry.error !== undefined || entry.hostUnavailable === true) return false;
  if (entry.loaded === true) return false;
  // reducer 不会产出「既没 loading、也没落定」的中间态；真遇到就再读一次，别永远停在读取中。
  return true;
}

export function SchedulesSection({
  sessionId,
  sessions,
  schedules,
  status,
  capability,
  archivedSessionIds,
  newSessionIntervalSeconds,
  limits,
  history,
  result,
  dispatch,
}: {
  /** 当前窗口绑定的会话：它变了就重读一次目录，并把本地展开 / 表单收起来。 */
  sessionId?: string;
  /**
   * 会话列表：投递目标的候选，以及创建目录的**旧端点回退来源**。
   *
   * 创建目录的权威候选是注册的 Workspace（`useScheduleProjects` 那条专用通道）；
   * 这里只补注册表里没有、但会话真实用过的 `cwd`。
   */
  sessions: readonly SessionSummaryView[];
  /** 宿主下发的可见目录（不只限于本会话）。 */
  schedules: ScheduleItemView[];
  status: ChatState["schedulesStatus"];
  capability: ChatState["schedulesCapability"];
  /** 宿主归档列表里的会话 id：目标会话已归档时「立即运行」不可用（肯定证据）。 */
  archivedSessionIds?: readonly string[];
  newSessionIntervalSeconds?: number;
  limits?: AppState["scheduleLimits"];
  history?: Record<string, HistoryEntry>;
  result?: AppState["scheduleResult"];
  dispatch: (action: ScheduleAction) => void;
}) {
  const texts = useTexts();
  const { projects, workspaceTargets } = useScheduleProjects();
  const [scopeView, setScopeView] = useState<ScheduleScopeView>("session");
  const [statusFilter, setStatusFilter] = useState<ScheduleStatusFilter>("all");
  // 展开的那一行（同一时刻只看一条详情，与后台任务的输出区同口径）
  const [expanded, setExpanded] = useState<string>();
  const [creating, setCreating] = useState(false);
  // 与官方 ScheduleCatalogAction 的展开态时钟同口径：每秒重采样真实时刻，
  // 倒计时不等目录回帧，也不逐秒相减（后台节流后不会累计漂移）。空目录 / 卸载时停表。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (schedules.length === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [schedules.length]);

  // 打开面板 / 换会话：读一次目录。宿主只在**读过**的会话上重建（见 controller），
  // 所以这一下不会变成每次切会话的固定开销之外的东西。
  useEffect(() => {
    post({ type: "listSchedules" });
  }, [sessionId]);

  // 换会话：本地展开的行与未提交的新建表单都属于上一个会话的上下文，收起来。
  useEffect(() => {
    setExpanded(undefined);
    setCreating(false);
  }, [sessionId]);

  // 展开的那一行离开了目录（被删掉、或别的客户端删了）→ 收起
  useEffect(() => {
    if (expanded !== undefined && !schedules.some((item) => item.id === expanded)) setExpanded(undefined);
  }, [schedules, expanded]);

  // 投递间隔到点要**准时**让「立即运行」变得可用，额外在 floor 结束那一刻叫醒一次。
  const floorWake = schedules.reduce((earliest, item) => {
    const at = item.deliveryFloorEndsAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(item.deliveryFloorEndsAt);
    return at > now && at < earliest ? at : earliest;
  }, Number.POSITIVE_INFINITY);
  useEffect(() => {
    if (!Number.isFinite(floorWake)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, floorWake - Date.now()));
    return () => clearTimeout(timer);
  }, [floorWake]);

  const scoped = useMemo(
    () => (scopeView === "all" ? schedules : scheduleForSession(schedules, sessionId)),
    [scopeView, schedules, sessionId],
  );
  const filtered = useMemo(
    () =>
      scoped.filter((item) => {
        if (statusFilter === "all") return true;
        const status = scheduleStatusOf(item);
        if (statusFilter === "paused") return status === "paused";
        if (statusFilter === "ended") return status === "ended";
        return status === "active";
      }),
    [scoped, statusFilter],
  );
  const sorted = useMemo(() => orderSchedules(filtered, now), [filtered, now]);
  // 旧代（或整组端点缺席）不暴露创建入口；`unknown` 允许试一次——真 404 会被宿主
  // 记成旧代，随后入口消失。
  const canCreate = capability !== "legacy" && status !== "unsupported";
  // 归档证据只认宿主的归档列表：目标会话不在活跃列表里不等于归档（可能只是别的目录）。
  const archived = useMemo(() => new Set(archivedSessionIds ?? []), [archivedSessionIds]);

  return (
    <div className="panel-section schedule-section">
      <div className="panel-section-title">{texts.scheduleSection}</div>
      <div className="schedule-toolbar">
        <div className="schedule-tabs" role="group" aria-label={texts.scheduleSection}>
          <button
            type="button"
            className={`schedule-tab${scopeView === "session" ? " is-on" : ""}`}
            aria-pressed={scopeView === "session"}
            onClick={() => setScopeView("session")}
          >
            {texts.scheduleViewSession}
          </button>
          <button
            type="button"
            className={`schedule-tab${scopeView === "all" ? " is-on" : ""}`}
            aria-pressed={scopeView === "all"}
            onClick={() => setScopeView("all")}
          >
            {texts.scheduleViewAll}
          </button>
        </div>
        {canCreate && !creating ? (
          <button type="button" className="schedule-btn is-primary" onClick={() => setCreating(true)}>
            <IconPlus size={11} />
            {texts.scheduleNew}
          </button>
        ) : null}
      </div>

      {capability === "legacy" ? <div className="job-notice">{texts.scheduleCapabilityLegacy}</div> : null}
      {capability === "unknown" ? <div className="job-notice">{texts.scheduleCapabilityUnknown}</div> : null}

      <div className="schedule-filters" role="group" aria-label={texts.scheduleSection}>
        {(["all", "active", "paused", "ended"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`schedule-chip${statusFilter === value ? " is-on" : ""}`}
            aria-pressed={statusFilter === value}
            onClick={() => setStatusFilter(value)}
          >
            {value === "all"
              ? texts.scheduleFilterAll
              : value === "active"
                ? texts.scheduleFilterActive
                : value === "paused"
                  ? texts.scheduleFilterPaused
                  : texts.scheduleFilterEnded}
          </button>
        ))}
      </div>

      {creating ? (
        <ScheduleCreateCard
          key={`create:${sessionId ?? ""}`}
          sessionId={sessionId}
          sessions={sessions}
          projects={projects}
          workspaceTargets={workspaceTargets}
          newSessionIntervalSeconds={newSessionIntervalSeconds}
          limits={limits}
          result={result}
          onClose={() => setCreating(false)}
        />
      ) : null}

      {sorted.length > 0 ? (
        sorted.map((item) => {
          // 官方 `targetArchived = task.target.kind !== 'new' && linkedState === 'archived'`：
          // `new` 目标每次新建会话，没有会被归档的固定落点。
          const targetSessionId = scheduleTargetSessionId(item);
          const targetArchived =
            item.target?.kind !== "new" &&
            targetSessionId !== undefined &&
            archived.has(targetSessionId);
          return (
            <ScheduleRow
              key={`${sessionId ?? ""}:${item.id}`}
              item={item}
              now={now}
              open={expanded === item.id}
              modern={capability === "modern"}
              capabilityKnown={capability === "modern" || capability === "legacy"}
              catalogStatus={status}
              targetArchived={targetArchived}
              newSessionIntervalSeconds={newSessionIntervalSeconds}
              limits={limits}
              sessionId={sessionId}
              sessions={sessions}
              projects={projects}
              workspaceTargets={workspaceTargets}
              history={history?.[item.id]}
              result={result}
              dispatch={dispatch}
              onToggle={() => setExpanded(expanded === item.id ? undefined : item.id)}
            />
          );
        })
      ) : (
        <ScheduleListNotice
          status={status}
          scopeView={scopeView}
          filtered={scoped.length > 0 && sorted.length === 0}
          hasAny={schedules.length > 0}
          texts={texts}
        />
      )}
    </div>
  );
}

/**
 * 清单为空时的那一段说明。
 *
 * `undefined`（还没问过）与 `loading` 都按「正在读取」显示：两者都还没到能给结论的
 * 时候，显示空态就是替一次还没落定的读取下结论。
 */
function ScheduleListNotice({
  status,
  scopeView,
  filtered,
  hasAny,
  texts,
}: {
  status: ChatState["schedulesStatus"];
  scopeView: ScheduleScopeView;
  /** 这一档里有任务，但当前筛选把它们全滤掉了。 */
  filtered: boolean;
  /** 全局目录本身不为空（用来区分「本会话没有」与「一条都没有」）。 */
  hasAny: boolean;
  texts: Texts;
}) {
  if (status === "unsupported") return <div className="job-notice">{texts.scheduleUnsupported}</div>;
  if (status === "error") return <div className="job-notice is-error">{texts.scheduleLoadFailed}</div>;
  if (status === undefined || status === "loading") {
    return <div className="popover-empty">{texts.scheduleLoading}</div>;
  }
  if (filtered) return <div className="popover-empty">{texts.scheduleEmptyFilter}</div>;
  if (scopeView === "session" && hasAny) {
    return (
      <div className="popover-empty">
        {texts.scheduleEmpty}
        <div className="job-notice">{texts.scheduleEmptyHint}</div>
      </div>
    );
  }
  return (
    <div className="popover-empty">
      {texts.scheduleEmptyAll}
      <div className="job-notice">{texts.scheduleEmptyAllHint}</div>
    </div>
  );
}

/** 新建任务卡：字段与编辑共用一套，提交走 `schedule/create`。 */
function ScheduleCreateCard({
  sessionId,
  sessions,
  projects,
  workspaceTargets,
  newSessionIntervalSeconds,
  limits,
  result,
  onClose,
}: {
  sessionId?: string;
  sessions: readonly SessionSummaryView[];
  /** 注册 Workspace 的创建目录候选；`undefined` = 还没有权威注册表（退回会话 cwd）。 */
  projects?: readonly ScheduleProjectView[];
  /** 当前连接是否已确认调度目标支持 `workspaceId`。 */
  workspaceTargets?: boolean;
  newSessionIntervalSeconds?: number;
  limits?: AppState["scheduleLimits"];
  result?: AppState["scheduleResult"];
  onClose: () => void;
}) {
  const texts = useTexts();
  const projectDefaultCwd = scheduleProjectChoices(projects, [], texts.scheduleDefaultWorkspace).defaultCwd;
  const workspaceDefaultId = scheduleWorkspaceChoices(projects, texts.scheduleDefaultWorkspace).defaultWorkspaceId;
  const targetChosen = useRef(false);
  const [draft, setDraft] = useState<ScheduleEditorDraft>(() => ({
    ...scheduleCreateDraft({ target: "new_once", sessionId: sessionId ?? "" }),
    workspaceId: workspaceTargets === true ? workspaceDefaultId : "",
    cwd: workspaceTargets === true ? "" : projectDefaultCwd,
  }));
  // 注册表 / 连接代际可能晚于表单到达；只在用户还没动过目标时补默认值。用户明确选的
  // 「未分组」（workspaceId 为空）也算已选择，迟到的注册表不能把它换回默认工作区。
  useEffect(() => {
    if (targetChosen.current) return;
    setDraft((current) => {
      // 已显示过的具体落点不能随目录变化自动换成另一个；等用户明确重新选择。
      if (current.target === "session" || current.workspaceId !== "" || current.cwd !== "") return current;
      if (workspaceTargets === true) {
        return workspaceDefaultId ? { ...current, workspaceId: workspaceDefaultId } : current;
      }
      return projectDefaultCwd ? { ...current, cwd: projectDefaultCwd } : current;
    });
  }, [workspaceTargets, workspaceDefaultId, projectDefaultCwd]);
  const [pending, setPending] = useState<SchedulePendingOp>();
  const [failure, setFailure] = useState<string>();
  const [created, setCreated] = useState(false);

  // 目标为「每次新建会话」时读一次间隔说明（零形参只读；旧代没有这个端点）。
  useEffect(() => {
    if (draft.target !== "new") return;
    if (limits?.newSessionIntervalSeconds !== undefined || limits?.unsupported === true) return;
    post({ type: "scheduleLimits" });
  }, [draft.target, limits?.newSessionIntervalSeconds, limits?.unsupported]);

  useEffect(() => {
    if (result === undefined || !scheduleResultSettles(pending, result)) return;
    setPending(undefined);
    if (result.op === "create" && result.ok) {
      setCreated(true);
      onClose();
      return;
    }
    setFailure(changeErrorText(result.code, texts));
  }, [result]);

  const timingIssue = scheduleTimingIssue(draft.timing);
  const missingTarget = scheduleTargetError(draft) !== undefined;
  const unavailableTarget = scheduleDraftTargetUnavailable(draft, sessions, projects, workspaceTargets);
  const submit = () => {
    if (unavailableTarget) return;
    const built = scheduleCreateRequestOf(draft);
    if ("error" in built) {
      setFailure(draftErrorText(built.error, texts));
      return;
    }
    const opId = scheduleNextOpId();
    setPending({ op: "create", opId });
    setFailure(undefined);
    post({ type: "createSchedule", request: built.request, opId });
  };

  const saving = pending !== undefined;
  const interval = newSessionIntervalSeconds ?? limits?.newSessionIntervalSeconds;
  const workspaceLocked = workspaceTargets !== true && draft.workspaceId !== "";

  return (
    <div className="schedule-card is-create">
      <div className="schedule-card-title">{texts.scheduleCreateTitle}</div>
      {created ? <div className="job-notice">{texts.scheduleCreated}</div> : null}
      <ScheduleEditor
        idPrefix="schedule-create"
        draft={draft}
        onChange={(next) => {
          if (
            next.target !== draft.target ||
            next.sessionId !== draft.sessionId ||
            next.workspaceId !== draft.workspaceId ||
            next.cwd !== draft.cwd
          ) {
            targetChosen.current = true;
          }
          setDraft(next);
          setFailure(undefined);
        }}
        disabled={saving}
        basicDisabled={false}
        allowRrule
        projects={projects}
        workspaceTargets={workspaceTargets}
        sessions={sessions}
        currentSessionId={sessionId}
        storedTargetSessionId={undefined}
        texts={texts}
      />
      {draft.target === "new" ? (
        <NewSessionIntervalNotice interval={interval} limits={limits} texts={texts} />
      ) : null}
      {unavailableTarget && !workspaceLocked ? (
        <div className="job-notice is-error">{draft.workspaceId ? texts.scheduleTargetWorkspaceMissing : texts.scheduleErrInvalidTarget}</div>
      ) : null}
      {failure ? <div className="job-notice is-error">{failure}</div> : null}
      <div className="schedule-actions">
        {/* 新建表单本来就是空的：这里不放「有未保存的修改」——那句话对一张空表单是噪音 */}
        <span className="schedule-unsaved" />
        <span className="spacer" />
        <button type="button" className="schedule-btn" disabled={saving} onClick={onClose}>
          {texts.scheduleCancel}
        </button>
        <button
          type="button"
          className="schedule-btn is-primary"
          disabled={
            saving ||
            created ||
            workspaceLocked ||
            timingIssue !== undefined ||
            missingTarget ||
            unavailableTarget ||
            !draft.title.trim() ||
            !draft.prompt.trim()
          }
          onClick={submit}
        >
          {texts.scheduleCreate}
        </button>
      </div>
    </div>
  );
}

/**
 * 一行任务：摘要、运行 / 暂停恢复 / 删除动作、编辑表单与执行记录。
 *
 * 本地草稿活在**行组件**里（不是面板）：行离开名册时草稿跟着消失。草稿与编辑
 * 基线的推进规则在 `webview/scheduleEditorState.ts` 的状态机里（纯函数，离线可断言）：
 * 「有没有改」「提交什么」都相对基线；没有本地修改时跟着权威目录走；保存成功后
 * 两者一起换成权威值。后台刷新只改别的字段时，不会凭空制造一次未保存修改。
 */
export function ScheduleRow({
  item,
  now,
  open,
  modern,
  capabilityKnown,
  catalogStatus,
  targetArchived,
  newSessionIntervalSeconds,
  limits,
  sessionId,
  sessions,
  projects,
  workspaceTargets,
  history,
  result,
  dispatch,
  onToggle,
}: {
  item: ScheduleItemView;
  now: number;
  open: boolean;
  /** 服务端支持新代管理端点（创建 / 运行 / 暂停 / 目标编辑）。 */
  modern: boolean;
  /** 代际已经判明（不是 `unknown`）。 */
  capabilityKnown: boolean;
  /** 目录读取状态：读取中 / 失败时变更按钮没有可靠基准。 */
  catalogStatus: ChatState["schedulesStatus"];
  /** 目标会话已归档（肯定证据；`new` 目标不参与）。 */
  targetArchived: boolean;
  /** 宿主读到的「每次新建会话」最小投递间隔（秒）。 */
  newSessionIntervalSeconds?: number;
  /** 按需读取投递限制的状态（旧代没有该端点）。 */
  limits?: AppState["scheduleLimits"];
  sessionId?: string;
  sessions: readonly SessionSummaryView[];
  /** 注册 Workspace 的创建目录候选；`undefined` = 还没有权威注册表（退回会话 cwd）。 */
  projects?: readonly ScheduleProjectView[];
  /** 当前连接是否已确认调度目标支持 `workspaceId`。 */
  workspaceTargets?: boolean;
  history?: HistoryEntry;
  result?: AppState["scheduleResult"];
  dispatch: (action: ScheduleAction) => void;
  onToggle: () => void;
}) {
  const texts = useTexts();
  const locale = useLocale();
  const [editor, dispatchEditor] = useReducer(scheduleEditorReducer, item, scheduleEditorState);
  const { draft, base } = editor;
  const [pending, setPending] = useState<SchedulePendingOp>();
  const [failure, setFailure] = useState<string>();
  const [runConfirm, setRunConfirm] = useState(false);
  const [deletePhase, setDeletePhase] = useState<KillPhase>();
  const [deleteError, setDeleteError] = useState<string>();
  // 结算帧按引用相等识别；它带来的 `item` 由下面这个 ref 取**最新一次渲染**的值
  // （结算帧在权威目录刷新之后才到，见 controller 的变更路由）。
  const itemRef = useRef(item);
  itemRef.current = item;

  // 服务端刷新（保存成功读回、别的窗口改了、到点投递推进了目标）后，状态机决定：
  // 没有本地修改 → 草稿与基线一起跟上；有未保存修改 → 两者都保留。
  useEffect(() => {
    dispatchEditor({ type: "catalog", item });
  }, [item]);

  // 目标切到「每次新建会话」时才读一次间隔说明（零形参只读；旧代没有这个端点，
  // 明确缺席时宿主回 `unsupported`，界面不显示这一行）。`new_once` 不受这条间隔
  // 约束，因此也不显示。
  useEffect(() => {
    if (!open || draft.target !== "new") return;
    if (limits?.newSessionIntervalSeconds !== undefined || limits?.unsupported === true) return;
    post({ type: "scheduleLimits" });
  }, [open, draft.target, limits?.newSessionIntervalSeconds, limits?.unsupported]);

  // 「展开一次 = 一次读取意图」：收起后再展开仍要重读第一页，但同一段展开里一旦落定
  // （成功 / `code` / 失败）就不再自动重发。`wasOpen` 只在 effect 里翻转，避免渲染期写 ref。
  const expandIntent = useRef(false);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) expandIntent.current = true;
    wasOpen.current = open;
  }, [open]);

  // 展开详情时按需读一次执行记录。`code` 是终点（不再自动重发）；重新展开、或用户点
  // 界面上的重试，才再读一次第一页。
  useEffect(() => {
    const force = expandIntent.current;
    expandIntent.current = false;
    if (!scheduleHistoryShouldLoad(open, history, force)) return;
    const opId = scheduleNextOpId();
    dispatch({ type: "ui/scheduleHistoryRequest", id: item.id, reset: true, opId });
    post({ type: "scheduleHistory", id: item.id, opId });
  }, [open, history, item.id]);

  /** 又投递过一次 → 重读最新一页（记录按需读；不跟着刷新就会少掉刚发生的那次）。 */
  const deliveredAt = item.lastDelivery?.deliveredAt;
  const seenDelivery = useRef<string | undefined>(deliveredAt);
  useEffect(() => {
    if (seenDelivery.current === deliveredAt) return;
    seenDelivery.current = deliveredAt;
    if (!open || history === undefined) return;
    const opId = scheduleNextOpId();
    dispatch({ type: "ui/scheduleHistoryRequest", id: item.id, reset: true, opId });
    post({ type: "scheduleHistory", id: item.id, opId });
  }, [deliveredAt, open, item.id]);

  // 结算：只认**自己这次**操作（opId 由宿主回显），迟到帧不许结算新界面
  useEffect(() => {
    if (result === undefined || !scheduleResultSettles(pending, result)) return;
    setPending(undefined);
    if (result.op === "delete") {
      setDeletePhase(killSettled({ key: item.id, state: "pending" }, item.id, result.ok));
      setDeleteError(result.ok ? undefined : deleteErrorText(result.code, texts));
      return;
    }
    if (result.ok) {
      setFailure(undefined);
      setRunConfirm(false);
      // 保存成功：宿主已经重读过权威目录再发这一帧，草稿与基线一起换成那条新值。
      // 只清失败提示不推进基线，会让下一次目录刷新把刚保存的这版误判成冲突。
      if (result.op === "update") dispatchEditor({ type: "saved", item: itemRef.current });
      return;
    }
    setFailure(
      result.op === "run" ? runErrorText(result.code, texts) : changeErrorText(result.code, texts),
    );
  }, [result]);

  // armed / failed 到点自动复位；pending 要等结算帧收场（与停止按钮同一台状态机）
  useEffect(() => {
    const ms = deletePhase ? autoResetMs(deletePhase.state) : undefined;
    if (ms === undefined) return;
    const timer = setTimeout(() => setDeletePhase(undefined), ms);
    return () => clearTimeout(timer);
  }, [deletePhase]);

  const active = scheduleIsActive(item);
  const ended = scheduleStatusOf(item) === "ended";
  const statusText =
    item.status === "active"
      ? texts.scheduleActive
      : item.status === "paused"
        ? texts.schedulePaused
        : item.status === "inactive" || item.status === "ended"
          ? texts.scheduleInactive
          : item.status === "unknown"
            ? texts.scheduleUnknownStatus
            : item.status;
  const zone = deviceZone();
  const frequency = scheduleFrequency(item, texts, { system: zone, locale });
  const nextRunAt = scheduleNextRunAt(item);
  const relative = relativeText(nextRunAt, now, texts);
  // 与官方 `formatScheduleAbsolute` 一致：下一运行时刻按**读者设备时区**读（读者拿它
  // 和自己的钟对时）；规则自己的时区只用于执行记录（见 `recordTimeZone`）。
  const stamp = formatScheduleStamp(nextRunAt, locale);
  const canEditDetails = modern && item.api === "edit";
  const dirty = scheduleEditorStateDirty(editor);
  const stale = canEditDetails && scheduleEditorStateConflict(editor, item);
  const floorAt = item.deliveryFloorEndsAt === undefined ? undefined : Date.parse(item.deliveryFloorEndsAt);
  const floorActive = floorAt !== undefined && floorAt > now;
  const floorNotice = floorActive
    ? texts.scheduleDeliveryFloor(formatScheduleStamp(new Date(floorAt).toISOString(), locale))
    : undefined;
  const executionActive = item.executionActive === true;
  const timingIssue = scheduleTimingIssue(draft.timing, canEditDetails ? base : undefined);
  const missingTarget = scheduleTargetError(draft) !== undefined;
  const unavailableTarget = canEditDetails && scheduleTargetDiffers(draft, base) &&
    scheduleDraftTargetUnavailable(draft, sessions, projects, workspaceTargets, base.target);
  const controls = scheduleRowControls({
    catalogStatus,
    capabilityKnown,
    editable: canEditDetails,
    pending: pending !== undefined,
    deleting: deletePhase?.state === "pending",
    dirty,
    invalid: timingIssue !== undefined || missingTarget || unavailableTarget || !draft.title.trim() || !draft.prompt.trim(),
    executionActive,
    floorActive,
    targetArchived,
    ended,
  });

  const pressDelete = () => {
    if (!controls.canDelete) return;
    const next = pressKill(deletePhase, item.id);
    setDeletePhase(next);
    setDeleteError(undefined);
    if (next.state !== "pending") return;
    const opId = scheduleNextOpId();
    setPending({ op: "delete", opId, id: item.id });
    post({
      type: "deleteSchedule",
      id: item.id,
      ...(item.api === "edit" ? { expectedUpdatedAt: base.updatedAt ?? null } : {}),
      opId,
    });
  };

  const save = () => {
    if (!controls.canSave) return;
    if (item.api === "edit") {
      // 只提交**相对编辑基线**改过的字段：用最新目录当比较对象，会把别人刚改的
      // 字段当成自己的修改再提交回去（一次静默覆盖）。
      const built = schedulePatchOf(draft, base);
      if ("error" in built) {
        setFailure(draftErrorText(built.error, texts));
        return;
      }
      const opId = scheduleNextOpId();
      setPending({ op: "update", opId, id: item.id });
      setFailure(undefined);
      post({
        type: "editSchedule",
        id: item.id,
        patch: built.patch,
        expectedUpdatedAt: base.updatedAt ?? null,
        opId,
      });
      return;
    }
    // 旧代：只有运行时间编辑这一条路（`schedule/update` 的比较并交换）
    const built = scheduleChangeFromDraft(draft.timing);
    if ("error" in built) {
      setFailure(draftErrorText(built.error, texts));
      return;
    }
    const opId = scheduleNextOpId();
    setPending({ op: "update", opId, id: item.id });
    setFailure(undefined);
    post({ type: "updateSchedule", id: item.id, change: built.change, opId });
  };

  const setActive = (next: boolean) => {
    if (item.api !== "edit" || !controls.canPause) return;
    const opId = scheduleNextOpId();
    setPending({ op: "active", opId, id: item.id });
    setFailure(undefined);
    post({
      type: "setScheduleActive",
      id: item.id,
      active: next,
      expectedUpdatedAt: base.updatedAt ?? null,
      opId,
    });
  };

  const run = () => {
    if (controls.runHeld) return;
    const opId = scheduleNextOpId();
    setPending({ op: "run", opId, id: item.id });
    setFailure(undefined);
    setRunConfirm(false);
    post({ type: "runSchedule", id: item.id, opId });
  };

  return (
    <div className={`job-row schedule-row${open ? " is-open" : ""}`} data-status={scheduleStatusOf(item)}>
      <div className="job-head">
        <button
          type="button"
          className="job-row-toggle"
          aria-expanded={open}
          aria-label={open ? texts.scheduleCollapseAria(item.title) : texts.scheduleExpandAria(item.title)}
          onClick={onToggle}
        >
          {/* 状态点：启用中用「有活动含义」的绿点，其余用中性灰点（不猜色调） */}
          <span className={`dot ${active ? "dot-ok" : "dot-muted"}`} />
          <span className="job-label" title={item.title}>
            {item.title}
          </span>
          <span className="schedule-status">{statusText}</span>
          <IconChevronDown size={12} className={`job-chevron${open ? " is-open" : ""}`} />
        </button>
      </div>
      <div className="schedule-meta">
        {frequency ? <span className="schedule-frequency">{frequency}</span> : null}
        <span>
          {active || item.status === "paused" ? `${texts.scheduleNextRun} ` : `${texts.scheduleLastTarget} `}
          {stamp}
          {relative ? <span className="schedule-relative"> · {relative}</span> : null}
        </span>
      </div>
      <div className="schedule-row-actions" aria-busy={controls.busy}>
        {modern ? (
          <button
            type="button"
            className="schedule-btn is-run"
            disabled={controls.runHeld}
            title={
              controls.runHeld
                ? runHeldReason({ dirty, executionActive, floorNotice, targetArchived, authoritative: controls.authoritative }, texts)
                : undefined
            }
            aria-label={texts.scheduleRunAria(item.title)}
            onClick={() => setRunConfirm(true)}
          >
            <IconPlay size={12} />
            {texts.scheduleRunNow}
          </button>
        ) : null}
        {controls.pauseVisible ? (
          <button
            type="button"
            className="schedule-btn"
            disabled={!controls.canPause}
            title={active ? texts.schedulePauseAria(item.title) : texts.scheduleResumeAria(item.title)}
            aria-label={active ? texts.schedulePauseAria(item.title) : texts.scheduleResumeAria(item.title)}
            onClick={() => setActive(!active)}
          >
            {active ? <IconPause size={12} /> : <IconPlay size={12} />}
            {active ? texts.schedulePause : texts.scheduleResume}
          </button>
        ) : null}
        <button
          type="button"
          className={`schedule-btn is-danger${deletePhase?.state === "armed" ? " is-armed" : ""}${
            deletePhase?.state === "failed" ? " is-failed" : ""
          }`}
          data-kill-state={deletePhase?.state ?? "idle"}
          disabled={!controls.canDelete}
          title={
            deletePhase?.state === "armed"
              ? texts.scheduleDeleteConfirm
              : deletePhase?.state === "failed"
                ? texts.scheduleDeleteFailed
                : texts.scheduleDeleteTitle(item.title)
          }
          aria-label={deletePhase?.state === "armed" ? texts.scheduleDeleteConfirmAction : texts.scheduleDeleteTitle(item.title)}
          onClick={pressDelete}
        >
          <IconTrash size={12} />
          {deletePhase?.state === "armed"
            ? texts.scheduleDeleteConfirmAction
            : deletePhase?.state === "failed"
              ? texts.scheduleDeleteFailed
              : texts.scheduleDelete}
        </button>
      </div>
      {modern && runConfirm ? (
        <div className="schedule-confirm" role="group" aria-label={texts.scheduleRunConfirmTitle}>
          <div className="schedule-card-title">{texts.scheduleRunConfirmTitle}</div>
          <div className="job-notice">{texts.scheduleRunConfirmNote}</div>
          <div className="schedule-confirm-actions">
            <button type="button" className="schedule-btn" disabled={controls.busy} onClick={() => setRunConfirm(false)}>
              {texts.scheduleCancel}
            </button>
            <button type="button" className="schedule-btn is-primary" disabled={controls.runHeld} onClick={run}>
              {texts.scheduleRunConfirmAction}
            </button>
          </div>
        </div>
      ) : null}
      {deletePhase?.state === "failed" && deleteError ? (
        <div className="job-notice is-error">{deleteError}</div>
      ) : null}
      {failure ? <div className="job-notice is-error" role="alert">{failure}</div> : null}
      {open ? (
        <div className="job-panel">
          {executionActive ? <div className="job-notice">{texts.scheduleExecutionActive}</div> : null}
          {floorNotice ? <div className="job-notice">{floorNotice}</div> : null}
          {stale ? (
            <div className="job-notice is-error">
              {texts.scheduleConflictNotice}
              <button
                type="button"
                className="schedule-link"
                onClick={() => {
                  dispatchEditor({ type: "reapply", item });
                  setFailure(undefined);
                }}
              >
                {texts.scheduleReapply}
              </button>
            </div>
          ) : null}
          {targetArchived ? <div className="job-notice">{texts.scheduleErrTargetArchived}</div> : null}
          <ScheduleEditor
            idPrefix={`schedule-edit-${item.id}`}
            draft={draft}
            onChange={(next) => {
              dispatchEditor({ type: "edit", draft: next });
              setFailure(undefined);
            }}
            disabled={controls.fieldsDisabled || item.editable === false}
            basicDisabled={controls.basicDisabled}
            allowRrule={item.api === "edit"}
            projects={projects}
            workspaceTargets={workspaceTargets}
            sessions={sessions}
            currentSessionId={sessionId}
            storedTargetSessionId={scheduleTargetSessionId(item)}
            timingBase={canEditDetails ? base : undefined}
            texts={texts}
          />
          {unavailableTarget ? (
            <div className="job-notice is-error">{draft.workspaceId ? texts.scheduleTargetWorkspaceMissing : texts.scheduleErrInvalidTarget}</div>
          ) : null}
          {/* 只有「每次新建会话」受投递间隔约束：`new_once` 首次投递之后复用同一
              会话，不受它限制；加载中不先下结论。 */}
          {draft.target === "new" ? (
            <NewSessionIntervalNotice
              interval={newSessionIntervalSeconds ?? limits?.newSessionIntervalSeconds}
              limits={limits}
              texts={texts}
            />
          ) : null}
          {!capabilityKnown ? <div className="job-notice">{texts.scheduleCapabilityUnknown}</div> : null}
          {item.editable === false ? <div className="job-notice">{texts.scheduleRuleUnreadable}</div> : null}
          {!canEditDetails && item.api !== "edit" && capabilityKnown ? (
            <div className="job-notice">{texts.scheduleCapabilityLegacy}</div>
          ) : null}
          {dirty && !stale ? (
            <div className="schedule-actions">
              <span className="schedule-unsaved">{texts.scheduleUnsaved}</span>
              <span className="spacer" />
              <button
                type="button"
                className="schedule-btn"
                disabled={controls.busy}
                onClick={() => {
                  dispatchEditor({ type: "discard", item });
                  setFailure(undefined);
                }}
              >
                {texts.scheduleCancel}
              </button>
              <button
                type="button"
                className="schedule-btn is-primary"
                disabled={!controls.canSave}
                onClick={save}
              >
                {texts.scheduleSave}
              </button>
            </div>
          ) : null}
          <ScheduleRecords item={item} entry={history} dispatch={dispatch} />
        </div>
      ) : null}
    </div>
  );
}

/** 「立即运行」此刻不可用的原因（按钮的悬停说明；空串表示可用）。 */
function runHeldReason(
  state: {
    dirty: boolean;
    executionActive: boolean;
    floorNotice?: string;
    targetArchived: boolean;
    authoritative: boolean;
  },
  texts: Texts,
): string | undefined {
  if (state.dirty) return texts.scheduleUnsaved;
  if (state.executionActive) return texts.scheduleExecutionActive;
  if (state.targetArchived) return texts.scheduleErrTargetArchived;
  if (state.floorNotice !== undefined) return state.floorNotice;
  if (!state.authoritative) return texts.scheduleCapabilityUnknown;
  return undefined;
}

/** 秒数 → 「1 分钟」「2 小时」这类可读间隔（复用规则编辑的单位词）。 */
function formatInterval(seconds: number, texts: Texts): string {
  const scheduleTexts = texts as unknown as ScheduleTexts;
  if (seconds % 3_600 === 0) {
    const value = seconds / 3_600;
    return `${value} ${scheduleTexts.scheduleUnitHour(value)}`;
  }
  if (seconds % 60 === 0) {
    const value = seconds / 60;
    return `${value} ${scheduleTexts.scheduleUnitMin(value)}`;
  }
  return `${seconds} ${scheduleTexts.scheduleUnitSec(seconds)}`;
}

/**
 * 投递间隔说明（目标为「每次新建会话」时）。
 *
 * 三种状态分开：读到了 → 说具体间隔；这次没读到 → 说读取失败（创建不受影响）；
 * 旧代没有这个端点 → 什么也别说（不是失败）。还在读的时候也不显示——此时下结论
 * 等于替一次没落定的读取编一个答案。
 */
function NewSessionIntervalNotice({
  interval,
  limits,
  texts,
}: {
  interval: number | undefined;
  limits?: AppState["scheduleLimits"];
  texts: Texts;
}) {
  if (limits?.unsupported === true) return null;
  if (interval !== undefined) {
    return <div className="job-notice">{texts.scheduleNewSessionInterval(formatInterval(interval, texts))}</div>;
  }
  if (limits?.error !== undefined) {
    return <div className="job-notice">{texts.scheduleNewSessionIntervalUnknown}</div>;
  }
  return null;
}
function ScheduleRecords({
  item,
  entry,
  dispatch,
}: {
  item: ScheduleItemView;
  entry?: HistoryEntry;
  dispatch: (action: ScheduleAction) => void;
}) {
  const texts = useTexts();
  const locale = useLocale();
  // 与官方 `DeliveryHistory` 的 `recordTimeZone(task)` 一致：投递记录按规则自己的时区读
  // （rrule 的时区来自 DTSTART 的 TZID；一次性 / 固定间隔没有规则时区，按设备时区读）。
  const zone = recordTimeZone(item);
  const loadOlder = () => {
    const opId = scheduleNextOpId();
    dispatch({ type: "ui/scheduleHistoryRequest", id: item.id, opId });
    post({ type: "scheduleHistory", id: item.id, ...(entry?.nextBefore ? { before: entry.nextBefore } : {}), opId });
  };
  const reload = () => {
    const opId = scheduleNextOpId();
    dispatch({ type: "ui/scheduleHistoryRequest", id: item.id, reset: true, opId });
    post({ type: "scheduleHistory", id: item.id, opId });
  };

  return (
    <div className="schedule-records">
      <div className="schedule-card-title">{texts.scheduleRecords}</div>
      {entry === undefined || (!entry.loaded && entry.loading) ? (
        <div className="job-notice">{texts.scheduleRecordsLoading}</div>
      ) : null}
      {entry?.hostUnavailable ? <div className="job-notice">{texts.scheduleRecordsOffline}</div> : null}
      {entry?.code !== undefined ? (
        <div className={`job-notice${entry.code === "delivery_cursor_not_found" ? " is-error" : ""}`}>
          {entry.code === "schedule_not_found" ? texts.scheduleRecordsMissing : texts.scheduleRecordsCursorLost}
          {/* `code` 不再自动重发（那是无上限往返）；手动重试与重新展开仍可再读第一页。 */}
          <button type="button" className="schedule-link" onClick={reload}>
            {texts.scheduleRecordsRetry}
          </button>
        </div>
      ) : null}
      {entry?.error !== undefined ? (
        <div className="job-notice is-error">
          {texts.scheduleRecordsFailed(entry.error)}
          <button type="button" className="schedule-link" onClick={reload}>
            {texts.scheduleRecordsRetry}
          </button>
        </div>
      ) : null}
      {entry?.loaded && entry.records.length === 0 && entry.code === undefined ? (
        <div className="job-notice">{texts.scheduleRecordsEmpty}</div>
      ) : null}
      {entry?.records.length ? (
        <div className="schedule-record-list">
          {entry.records.map((record, index) => (
            <div className="schedule-record" key={`${record.scheduledAt}-${index}`}>
              <span className="schedule-record-time">{formatScheduleStamp(record.scheduledAt, locale, zone)}</span>
              <span
                className="schedule-record-prompt"
                title={texts.scheduleRecordTitle(
                  formatScheduleStamp(record.scheduledAt, locale, zone),
                  formatScheduleStamp(record.deliveredAt, locale, zone),
                )}
              >
                {record.prompt === undefined || record.prompt === "" ? texts.scheduleRecordNoPrompt : record.prompt}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {entry?.loaded && entry.nextBefore ? (
        <button type="button" className="schedule-link" disabled={entry.loading} onClick={loadOlder}>
          {texts.scheduleRecordsMore}
        </button>
      ) : null}
      {/* 「更早的可能没有」与「确实被裁掉过」分开：只有后者才配说明保留口径 */}
      {entry?.pruned && entry.retention ? (
        <div className="job-notice">{texts.scheduleRecordsPruned(entry.retention.days, entry.retention.records)}</div>
      ) : entry?.unavailable ? (
        <div className="job-notice">{texts.scheduleRecordsUnavailable}</div>
      ) : null}
    </div>
  );
}

/** 本地草稿校验失败（提交前的判定，与 `schedule/update` / `schedule/edit` 的错误码同名）。 */
function draftErrorText(
  error: "invalid_rule" | "frequency_too_high" | "invalid_time_zone" | "invalid_prompt" | "invalid_target",
  texts: Texts,
): string {
  if (error === "frequency_too_high") return texts.scheduleErrInterval;
  if (error === "invalid_time_zone") return texts.scheduleErrZone;
  if (error === "invalid_prompt") return texts.scheduleErrInvalidPrompt;
  if (error === "invalid_target") return texts.scheduleErrInvalidTarget;
  return texts.scheduleErrInvalid;
}

/** 服务端拒绝变更时的稳定错误码 → 文案（`undefined` = 请求根本没发出去）。 */
function changeErrorText(code: string | undefined, texts: Texts): string {
  switch (code) {
    case "schedule_conflict":
      return texts.scheduleErrConflict;
    case "schedule_ended":
      return texts.scheduleErrEnded;
    case "schedule_not_found":
      return texts.scheduleErrNotFound;
    case "subagent_session":
      return texts.scheduleErrSubagent;
    case "invalid_time_zone":
      return texts.scheduleErrZone;
    case "not_future":
      return texts.scheduleErrNotFuture;
    case "frequency_too_high":
      return texts.scheduleErrInterval;
    case "invalid_prompt":
    case "invalid_title":
      return texts.scheduleErrInvalidPrompt;
    case "invalid_target":
      return texts.scheduleErrInvalidTarget;
    case "target_archived":
    case "schedule/target-archived":
      return texts.scheduleErrTargetArchived;
    case "unsupported":
      return texts.scheduleErrUnsupported;
    case "stale":
      return texts.scheduleErrStale;
    case "internal_error":
      return texts.scheduleErrInternal;
    case "invalid_rule":
    case "invalid_selector":
      return texts.scheduleErrInvalid;
    case undefined:
      return texts.scheduleErrOffline;
    default:
      return texts.scheduleErrInvalid;
  }
}

/** 立即运行的拒绝文案（「还有一次执行在进行」是**正常的等待**，不是故障）。 */
function runErrorText(code: string | undefined, texts: Texts): string {
  if (code === "schedule_execution_pending") return texts.scheduleRunPending;
  if (code === "schedule_not_found") return texts.scheduleErrNotFound;
  return changeErrorText(code, texts);
}

/** 删除失败：任务本来就不在，与别的失败分开说（前者重试也没有意义）。 */
function deleteErrorText(code: string | undefined, texts: Texts): string {
  if (code === "invalid_target") return texts.scheduleErrInvalidTarget;
  if (code === "schedule_not_found") return texts.scheduleErrNotFound;
  if (code === "schedule_conflict") return texts.scheduleErrConflict;
  if (code === undefined) return texts.scheduleErrOffline;
  return texts.scheduleDeleteFailed;
}
