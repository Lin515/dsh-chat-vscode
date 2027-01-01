import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatState, MessageView, PendingMessageView } from "../shared/chat";
import { executionDirectory, TURN_DIVIDERS } from "../shared/chat";
import { RELOAD_WINDOW_COMMAND } from "../shared/ipc";
import { persistIdentity, post, postUserAction, subscribe, watchHostConnection } from "./bridge";
import { installModifierHeld } from "./modifierHeld";
import { useAutoScroll } from "./autoScroll";
import { useReadingPort } from "./readingPlacement";
import { Composer, RunningLine } from "./components/Composer";
import { EmptyMeta } from "./components/EmptyMeta";
import { HistoryPanel } from "./components/History";
import { ImagePreviewLayer } from "./components/Images";
import { ContextMenuLayer } from "./components/ContextMenu";
import { SelectionBarLayer } from "./components/SelectionBar";
import { MoreActions } from "./components/MoreActions";
import { ConversationMarkRow } from "./components/Rows";
import { CopyFlashLayer } from "./components/CopyButton";
import { FindBar } from "./components/FindBar";
import { Message } from "./components/Message";
import { JobsPanel } from "./components/Panels";
import { NotificationBar, NotificationsPanel } from "./components/Notifications";
import { TrajectoryView } from "./components/Trajectory";
import { TodoPanel } from "./components/TodoPanel";
import { ToolbarPreferences } from "./components/ToolbarPreferences";
import { FileOpenPromptLayer } from "./components/FileOpenDialog";
import { WorkspacePanel } from "./components/WorkspacePanel";
import { Spinner } from "./components/primitives";
import { AppState, useAppState, type Action, type PanelKind } from "./state";
import { FileOpenPolicyContext } from "./fileOpenPolicyContext";
import { TODO_PANEL_DEFAULT, todosOpenIn, toggleTodos, type TodoPanelState } from "./todoPanel";
import { changesSummaryKey, turnsWithChangesCard } from "../shared/changesSummary";
import { resolveInteractions } from "./pendingInteraction";
import {
  messageRowKey,
  pendingAsMessage,
  pendingPlacement,
  pendingVisible,
} from "./pendingMessage";
import { upcomingModelSwitch } from "./modelSwitch";
import { attachDroppedFiles, attachPastedFiles, clipboardFiles, dragHasFiles } from "./attachIntake";
import { createPastedImageSequence, visibleImageNames } from "./pastedImageNames";
import { setImageCopyFailureScope } from "./imageCopyFailure";
import { dp, dpLength, uiScaleOf, UiScaleContext } from "./uiScale";
import { TurnRail } from "./components/TurnRail";
import { useTurnRailItems, useTurnRailNav } from "./turnRailNav";
import { deferredCollapseMessageIds } from "./turnProcess";
import {
  IconAttach,
  IconChat,
  IconChevronDown,
  IconChevronRight,
  IconGlobeOutline,
  IconHistory,
  IconJobs,
  IconKey,
  IconPlus,
  IconRefresh,
  IconTrajectory,
} from "./icons";
import { connectViewOf, type ConnectButton, type ConnectButtonId } from "./connectView";
import {
  attachEscapeFallback,
  ESC_LAYER,
  isConversationForeground,
  useEscapeLayer,
} from "./escapeOwner";
import { usePageContextMenu } from "./contextMenu";
import { jobsEntrySignal, subagentsBusy } from "./activity";
import { schedulePickerSessions } from "./scheduleDestination";
import { subagentRowFace } from "./subagentRow";
import { subagentDetailNow, subagentTimingFace } from "./subagentTiming";
import { subagentCurrentNode, subagentDescendants } from "./subagentTree";
import { sessionTitleTooltip } from "./sessionDir";
import { SessionMark, sessionMarkKind } from "./sessionMark";
import { LocaleContext, TextsContext, dictionaryFor, normalizeLocale, resolveText, textsLocale, useTexts } from "./texts";
import { MediaContext } from "./mediaContext";
import { leaveReading } from "./readAloud";
import { CommandLinksContext, type CommandMenuRequest } from "./commandLinks";
import type { SubagentTreeView, SubagentView } from "../shared/chat";
import { pickHeaderOptions, toolbarAvailableWidth, type HeaderOption } from "./toolbarFit";

function useHeaderFit() {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<ReadonlySet<HeaderOption>>(() => new Set());
  const fit = useCallback(() => {
    const header = ref.current;
    if (!header) return;
    const px = (value: string) => Number.parseFloat(value) || 0;
    const style = getComputedStyle(header);
    const available = toolbarAvailableWidth({
      isConnected: header.isConnected,
      hasBox: header.getClientRects().length > 0,
      clientWidth: header.clientWidth,
      padLeft: px(style.paddingLeft),
      padRight: px(style.paddingRight),
    });
    if (available === undefined) return;

    // 弹性空位只占一个槽；尺寸取自不可收缩的常驻按钮和不参与排版的测量副本。
    const required = [0];
    const optional = new Map<string, number>();
    for (const item of header.querySelectorAll<HTMLElement>("[data-header-fit], :scope > .more-actions")) {
      const itemStyle = getComputedStyle(item);
      const width = item.getBoundingClientRect().width + px(itemStyle.marginLeft) + px(itemStyle.marginRight);
      const id = item.dataset.headerFit;
      if (id === undefined || id === "required") required.push(width);
      else optional.set(id, width);
    }
    const next = pickHeaderOptions(required, optional, available, px(style.columnGap));
    setShown((previous) => previous.size === next.size && [...next].every((id) => previous.has(id)) ? previous : next);
  }, []);

  // 提交后重测文案/字号；观察固定的顶栏节点以处理侧栏拖动及宿主恢复显示。
  useLayoutEffect(fit);
  useEffect(() => {
    const header = ref.current;
    if (!header) return;
    const observer = new ResizeObserver(fit);
    observer.observe(header);
    return () => observer.disconnect();
  }, [fit]);
  return { ref, shown };
}

/**
 * 顶部只有一排图标按钮——Continue 的聊天页没有传统工具栏，
 * 这里保留最少的入口：新建、历史、后台任务、更多操作。
 * 「在编辑器中打开」与「在浏览器 / 桌面端打开」收在最右侧的更多操作菜单里（见
 * `MoreActions`）；前者只在侧栏与辅助栏会话中显示，编辑区标签组里的会话不显示。
 *
 * 子代理**没有**单独的按钮：切换入口在标题上（用户 2026-10-20 口径）——有子代理时
 * 标题可点，展开「顶层会话 + 多层子代理树」，计数提示随宽度收起；没有子代理时
 * 标题保持纯文本。见 `SessionTitle`。
 *
 * 远端执行主机只留轻量标识（占用 `workspace` 可选槽位，最先让位）；本地目录与主机
 * 详情进入会话标题悬停，不再有标题目录按钮或详情弹层。
 *
 * 这里曾经还有一颗**设置**按钮（自绘的 DSH 服务端设置面板）。它被删掉了：
 * Web 端的设置页是各功能插件自绘的页面组合（`settings.section` 槽），没有任何
 * 数据契约可以自绘复刻，而通用 schema 表单只能展示裸字段名。现在 Web 专属设置
 * 走「打开」（连桌面端时改开桌面端窗口），扩展真正读取的设置（模型、`busyEnter`…）另有入口。
 */
function Header({
  state,
  dispatch,
}: {
  state: AppState;
  dispatch: (action: Action) => void;
}) {
  const texts = useTexts();
  const { ref, shown } = useHeaderFit();

  const toggle = (panel: PanelKind, request?: () => void) => {
    const next = state.panel === panel ? "none" : panel;
    if (next !== "none") request?.();
    dispatch({ type: "ui/setPanel", panel: next });
  };

  // 「现在有东西在跑吗」（用户 2026-09-19 口径）：判据是纯函数，见 `activity.ts`。
  // 子代理目录上有在跑的，计数触发器会亮出状态点（同一判据）；后台任务那枚还看
  // **待执行的自动化任务**（用户 2026-10-15 口径——同一个抽屉里还有东西排着），
  // 那一档亮而不呼吸。
  const agentsBusy = subagentsBusy(state.subagentEntries, state.jobs);
  const jobsSignal = jobsEntrySignal(state.jobs, state.schedules);
  const markKind = sessionMarkKind(state);
  const markLabel = markKind === "subagent" ? texts.sessionKindSubagent : texts.sessionKindMain;
  const tree = state.subagentTree ?? fallbackSubagentTree(state);
  const descendants = subagentDescendants(state.session?.id, tree?.nodes ?? []);
  const count = descendants.length;
  const countLabel = count > 0 ? texts.subagentCount(count) : undefined;
  const countBody = countLabel ? (
    <>
      {agentsBusy || descendants.some((node) => node.activity === "running") ? <span className="dot dot-running" /> : null}
      <span className="header-subagent-count-text">{countLabel}</span>
    </>
  ) : null;
  const inTrajectory = state.panel === "trajectory";
  const hostId = state.workingDirectoryHost?.id;
  const hostBody = hostId ? (
    <>
      <IconGlobeOutline size={12} />
      <span className="header-host-name">{hostId}</span>
    </>
  ) : null;

  return (
    <div className="header" ref={ref}>
      <span
        className="header-brand"
        data-header-fit="required"
        data-session-kind={markKind}
        role="img"
        aria-label={markLabel}
        title={`DeepSeek Harness · ${markLabel}`}
      >
        <SessionMark kind={markKind} />
      </span>
      <SessionTitle state={state} tree={tree} />
      {countBody ? (
        <span className="header-fit-measure" aria-hidden="true">
          <span className="header-subagent-count" data-header-fit="subagent-count">{countBody}</span>
        </span>
      ) : null}
      {countBody && shown.has("subagent-count") ? (
        <span className="header-subagent-count" title={countLabel}>{countBody}</span>
      ) : null}
      {/* 远端执行主机只留轻量标识，不承担目录入口；目录详情在会话标题悬停里。 */}
      {hostId ? (
        <span className="header-fit-measure" aria-hidden="true">
          <span className="header-host" data-header-fit="workspace">{hostBody}</span>
        </span>
      ) : null}
      {hostId && shown.has("workspace") ? (
        <span className="header-host" title={texts.sessionHost(hostId)}>{hostBody}</span>
      ) : null}
      <span className="header-spacer" />
      <button data-header-fit="required" className="icon-btn" title={texts.newChat} onClick={() => postUserAction({ type: "newSession" })}>
        <IconPlus size={15} />
      </button>
      <button
        data-header-fit="required"
        className={`icon-btn${state.panel === "history" ? " is-active" : ""}`}
        title={texts.history}
        onClick={() => toggle("history", () => postUserAction({ type: "listSessions" }))}
      >
        <IconHistory size={15} />
      </button>
      <button
        data-header-fit="required"
        className={`icon-btn${state.panel === "jobs" ? " is-active" : ""}${
          jobsSignal === "busy" ? " is-busy" : jobsSignal === "pending" ? " is-pending" : ""
        }`}
        title={texts.jobs}
        onClick={() => toggle("jobs", () => postUserAction({ type: "listJobs" }))}
      >
        <IconJobs size={15} />
      </button>
      {!inTrajectory ? (
        <span className="header-fit-measure" aria-hidden="true">
          <span className="icon-btn" data-header-fit="trajectory" />
        </span>
      ) : null}
      {/* 轨迹是整页视图：「返回会话」是退路，进入后不再参与折叠，也不加选中态。 */}
      {inTrajectory || shown.has("trajectory") ? (
        <button
          data-header-fit={inTrajectory ? "required" : undefined}
          className="icon-btn"
          title={inTrajectory ? texts.backToChat : texts.trajectory}
          onClick={() => toggle("trajectory", () => postUserAction({ type: "listTrajectory" }))}
        >
          {inTrajectory ? <IconChat size={15} /> : <IconTrajectory size={15} />}
        </button>
      ) : null}
      {/* 最右侧常驻「更多操作」：扩展设置 / 特殊配置 / 消息通知 / 查看日志 /
          诊断信息 / 在编辑器中打开（仅侧栏与辅助栏）/ 按 `state.desktopConnected`
          二选一的「在浏览器打开 / 打开桌面端」。它不挂 `data-mini="hide"`，窄栏里
          也留着（见 `MoreActions`）。 */}
      <MoreActions
        desktopConnected={state.desktopConnected === true}
        inEditorTab={state.inEditorTab === true}
        panel={state.panel}
        workspaceManageable={state.workspace?.management !== undefined}
        dispatch={dispatch}
      />
    </div>
  );
}

/**
 * 树里的一行（官方 `CatalogRows` 的行结构：状态点列 + 标题/副文两行 + 右侧箭头）。
 * 点行进入该子代理；当前所在的那一行标题加粗、不可再点（与官方 `aria-current` 同义）。
 *
 * 状态点与副文字都来自 `subagentRowFace`（状态表与三条纪律在那个模块的文件头）：
 * **点恒画**——一次性子代理从前整行没有点，用户分不出「生成中」与「已完成」。
 * 行尾的时长来自 `subagentTimingFace`：运行中按当前时刻走，已停止只到投影的
 * `through` / `settledMs`（见 `webview/subagentTiming.ts`），不参与状态与排序。
 *
 * **悬停提示冻结详情时钟**（行尾不冻）：原生 `title` 没有「原地改写」的通道，每次
 * 赋值都会让浏览器重新弹出提示；运行中的行每秒前进，提示就会每秒闪一次。指针进入
 * 时记下行尾当时显示的那个时刻交给详情，指针离开即释放；下一次悬停取最新值。
 * 计时本身照旧读宿主投影，只是详情不再读每秒前进的时钟（见 `webview/subagentTiming.ts`
 * 的 `SubagentTimingOptions`）。
 * 运行中 → 停止那一刻详情会更新一次（换成投影的 `through` 口径），之后不再变化。
 * 悬停期间这一行开始新一轮时，上一轮的冻结不再代表「本轮」：详情改写一次到那一刻，
 * 然后在新一轮里继续冻结（见 `subagentDetailNow` 与下面的 effect）。不退回每秒
 * 实时读数，否则提示又会每秒重弹。
 *
 * `depth` 只用于缩进：第 1 层（顶层会话直接调用的子代理）与顶层会话行同级，
 * 第 2 层起逐级缩进。
 *
 * 导出给离线 DOM 回归（`scripts/subagentHover.test.ts`）驱动，不在别处使用。
 */
export function SubagentCatalogRow({
  entry,
  current,
  depth,
  now,
  onOpen,
}: {
  entry: SubagentView;
  current: boolean;
  depth: number;
  /** 计时时钟：只在菜单展开且确有运行行时每秒前进（见 `SessionTitle`）。 */
  now: number;
  onOpen: (id: string) => void;
}) {
  const texts = useTexts();
  const face = subagentRowFace(entry);
  const running = entry.activity === "running";
  // 悬停冻结的详情时钟：`undefined` = 不在悬停，详情跟行尾一样读 `now`。
  // 取 `now`（行尾这一帧正在显示的时刻）而不是 `Date.now()`：提示与行尾读同一个
  // 时刻，指针刚进入时不会先跳一下。时钟只在菜单展开且有运行行时前进，见 `SessionTitle`。
  const [frozenAt, setFrozenAt] = useState<number | undefined>(undefined);
  const detailNow = subagentDetailNow(entry.timing, running, now, frozenAt);
  // 悬停期间这一行开始了新一轮：把冻结推进到当前这一帧（详情因此改写**一次**，
  // 之后照旧稳定）。放在 effect 里而不是渲染中改状态：这一帧已经用 `now` 画对了。
  useEffect(() => {
    if (frozenAt === undefined || detailNow === undefined || detailNow === frozenAt) return;
    setFrozenAt(detailNow);
  }, [detailNow, frozenAt]);
  const timing = subagentTimingFace(
    entry.timing,
    running,
    now,
    texts,
    textsLocale(texts),
    { detailNow },
  );
  return (
    <button
      className={`subagent-row${current ? " is-current" : ""}`}
      title={timing ? `${entry.label}\n${timing.detail}` : entry.label}
      data-depth={depth}
      // 当前行不可再点（已经在这里了）：点别行才切换
      disabled={current || undefined}
      // 缩进写在行内：层级是数据（`SubagentTreeView.nodes[].depth`），不靠固定几档
      style={depth > 1 ? { paddingLeft: dpLength(6 + (depth - 1) * 14) } : undefined}
      onClick={() => onOpen(entry.id)}
      // 指针进出只切换「详情读哪个时钟」，不动行尾计时、也不改投影数据。
      // 键盘聚焦不冻结：原生提示不在聚焦时出现，冻结只会让之后第一次鼠标悬停
      // 读到聚焦那一刻的旧值。
      onPointerEnter={() => setFrozenAt(now)}
      onPointerLeave={() => setFrozenAt(undefined)}
    >
      {/* 状态点**独享一格**（格内居中）：色调由显示状态决定，只有运行中才有呼吸动画 */}
      <span className="subagent-row-state">
        <span className={`dot ${face.tone}`} />
      </span>
      <span className="subagent-row-content">
        <span className="subagent-row-label">{entry.label}</span>
        <span className="subagent-row-sub">{texts[face.key]}</span>
      </span>
      {timing ? <span className="subagent-row-metrics">{timing.compact}</span> : null}
      <span className="subagent-row-arrow" aria-hidden>
        <IconChevronRight size={12} />
      </span>
    </button>
  );
}

/** 顶层会话那一行：与第 1 层子代理同级对齐，靠分组标题与「子代理会话」区分。 */
function SessionCatalogRow({
  title,
  running,
  onOpen,
}: {
  title: string;
  running: boolean;
  onOpen: () => void;
}) {
  const texts = useTexts();
  return (
    <button
      className="subagent-row subagent-root-row"
      title={title}
      onClick={onOpen}
    >
      <span className="subagent-row-state">
        {/* 顶层会话不是子代理，没有「一次性 / 可继续」这种模式点：不在跑时留空，
            只有确证在跑才画运行圆点（与子代理行的状态口径一致）。 */}
        {running ? <span className="dot dot-running" /> : null}
      </span>
      <span className="subagent-row-content">
        <span className="subagent-row-label">{title || texts.untitled}</span>
      </span>
      <span className="subagent-row-arrow" aria-hidden>
        <IconChevronRight size={12} />
      </span>
    </button>
  );
}

/**
 * 宿主还没把 `subagentTree` 送到的极短窗口里，用手里已有的目录拼一棵**浅树**：
 * 普通会话的根是自己，子代理页的根是直接父会话。等正式树一到就换成它（正式树
 * 才有跨域血缘与多层嵌套）。没有子代理时返回 `undefined`，标题保持纯文本。
 */
function fallbackSubagentTree(state: AppState): SubagentTreeView | undefined {
  const sessionId = state.session?.id;
  if (!sessionId) return undefined;
  if (state.subagent) {
    const parentId = state.subagent.parentSessionId;
    return {
      root: { id: parentId, title: state.subagent.parentTitle, running: false },
      nodes: state.subagent.parentEntries.map((entry) => ({
        ...entry,
        parentSessionId: parentId,
        depth: 1,
      })),
    };
  }
  if (!state.subagentEntries.length) return undefined;
  return {
    root: { id: sessionId, title: state.session?.title ?? "", running: state.running },
    nodes: state.subagentEntries.map((entry) => ({
      ...entry,
      parentSessionId: sessionId,
      depth: 1,
    })),
  };
}

function sessionTitleOf(state: AppState, currentNode: SubagentView | undefined, untitled: string): string {
  return currentNode?.label || state.session?.title || untitled;
}

/**
 * 标题是会话切换入口（用户 2026-10-20 口径），不依赖旁边的计数是否显示。
 *
 * - **有子代理时标题可点**（子代理页本来就在树里，也可点）：点击展开固定宽度的
 *   清单，再点标题关闭；点外部 / Esc 收起。开合只认点击，不搞悬停。
 * - 清单分两组：**顶层会话**（只在正在看子代理时出现，作为回顶层的入口）与
 *   **子代理会话**（整棵多层树）。由顶层会话直接调用的子代理是第 1 层，与顶层
 *   会话行同级对齐；更深层逐级缩进。当前是顶层会话时不再重复列它自己；
 *   当前所在行加粗且不可再点。
 *
 * 展开那一刻补一次 `listSubagents`：服务端会话列表是跨域血缘与最新状态的权威
 * 来路（见宿主 `refreshSubagents`），打开菜单这一下就是「把最新的要一遍」。
 * **先后不靠这一次**：用户消息时间由 `api-session/activity` 实时记下
 * （宿主 `applySessionActivity`），菜单一打开就是排好的，不会再停约一秒才跳位。
 */
function SessionTitle({ state, tree }: { state: AppState; tree: SubagentTreeView | undefined }) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const sessionId = state.session?.id;
  const currentNode = subagentCurrentNode(sessionId, tree?.nodes ?? []);
  // 标题与清单里的当前行同源：优先用树里的 label（目录解析后的显示名），
  // 拿不到才退回会话标题
  const title = sessionTitleOf(state, currentNode, texts.untitled);
  const switchable = !!tree && (tree.nodes.length > 0 || !!state.subagent);
  // 标题悬停同时承载会话目录信息：可点标题保留切换提示，纯文本标题保留会话名。
  const tooltip = sessionTitleTooltip(title, state, texts, switchable);
  // 计时时钟：只为一件事存在——菜单展开且确有运行行时每秒前进一次。关闭菜单、
  // 没有运行行或拿不到树就释放；已停止的行不读它（读投影的 through / settledMs）。
  const [now, setNow] = useState(() => Date.now());
  const timingRunning = !!tree && tree.nodes.some((node) => node.activity === "running" && node.timing?.active);
  useEffect(() => {
    if (!open || !timingRunning) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open, timingRunning]);

  // 换了会话：展开着的那份内容属于上一次的上下文，收起来重开
  useEffect(() => {
    setOpen(false);
  }, [sessionId]);

  // 树的入口消失（子代理被删 / 切回空态）：不许留着一个没有内容的浮层
  useEffect(() => {
    if (!switchable) setOpen(false);
  }, [switchable]);

  // 展开时点外部收起；ESC 走归属链，本层活跃期间登记、消费一次就关掉自己
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  useEscapeLayer(ESC_LAYER.floating, open, () => setOpen(false));

  const openSubagent = (id: string): void => {
    setOpen(false);
    post({ type: "openSubagent", id });
  };
  const openRoot = (rootId: string): void => {
    setOpen(false);
    post({ type: "openSession", sessionId: rootId });
  };

  return (
    <span ref={rootRef} className="header-title-group">
      <span className="header-fit-measure" aria-hidden="true">
        {switchable ? (
          <button type="button" className="header-title is-switcher header-title-budget" data-header-fit="required">
            <span className="header-title-text">{title}</span>
            <IconChevronDown size={11} />
          </button>
        ) : <span className="header-title header-title-budget" data-header-fit="required">{title}</span>}
      </span>
      {switchable ? (
        <button
          type="button"
          className={`header-title is-switcher${open ? " is-open" : ""}`}
          aria-haspopup="true"
          aria-expanded={open}
          title={tooltip}
          onClick={() => {
            // 展开那一刻要最新的整棵树：会话列表补父子关系与自身身份，
            // 目录那条路补齐 label / activity
            post({ type: "listSubagents" });
            setOpen((value) => !value);
          }}
        >
          <span className="header-title-text">{title}</span>
          <IconChevronDown size={11} className={open ? "is-open" : undefined} />
        </button>
      ) : (
        // 侧栏容器名已经是「DSH Chat」，这里只放会话名，不再重复产品名
        <span className="header-title" title={tooltip}>{title}</span>
      )}
      {open && tree ? (
        <div className="subagent-menu" role="menu">
          <div className="subagent-menu-body">
            {/* 用户 2026-10-20 口径：本会话已经是顶层会话时不显示「上层会话」
                （标题就是它，清单里再列一遍是冗余）；正在看子代理时才列顶层会话，
                作为回顶层的入口，并与第 1 层子代理同级对齐。 */}
            {tree.root.id === sessionId ? null : (
              <div className="subagent-menu-group">
                <div className="subagent-menu-head">{texts.subagentTopLevel}</div>
                <SessionCatalogRow
                  title={tree.root.title}
                  running={tree.root.running}
                  onOpen={() => openRoot(tree.root.id)}
                />
              </div>
            )}
            {tree.nodes.length ? (
              <div className="subagent-menu-group">
                <div className="subagent-menu-head">{texts.subagentSessions}</div>
                <div role="tree" aria-label={texts.subagentSessions}>
                  {tree.nodes.map((node) => (
                    <SubagentCatalogRow
                      key={node.id}
                      entry={node}
                      current={node.id === sessionId}
                      depth={node.depth}
                      now={now}
                      onOpen={openSubagent}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

/**
 * 连接条按钮各自的**指令**：纯函数只说"这一档给哪几个按钮"，点它发哪条指令是界面的事。
 */
const CONNECT_POST: Record<ConnectButtonId, () => void> = {
  stopReconnect: () => post({ type: "stopReconnect" }),
  startInternal: () => post({ type: "startInternal" }),
  connectInternal: () => post({ type: "connectInternal" }),
  connectExternal: () => post({ type: "connectExternal" }),
  startDesktop: () => post({ type: "startDesktop" }),
  connectDesktop: () => post({ type: "connectDesktop" }),
  restartInternal: () => post({ type: "restartInternal" }),
  openDesktop: () => post({ type: "openDesktop" }),
  enterToken: () => post({ type: "setToken" }),
  showLogs: () => post({ type: "showLogs" }),
};

/** 按钮上的图标（纯函数只说该用哪个，画哪一个由这里定）。 */
function ConnectIcon({ icon }: { icon: ConnectButton["icon"] }) {
  if (icon === "key") return <IconKey size={12} />;
  if (icon === "plus") return <IconPlus size={12} />;
  if (icon === "refresh") return <IconRefresh size={12} />;
  return null;
}

/** 一颗连接条按钮（含「无图标」与「提示挂外层 span」这两种形态）。 */
function ConnectButtonNode({ button }: { button: ConnectButton }) {
  const node = (
    <button
      className={`btn${button.variant === "primary" ? " btn-primary" : button.variant === "ghost" ? " btn-ghost" : ""}`}
      data-mini={button.miniHide ? "hide" : undefined}
      disabled={button.disabled === true ? true : undefined}
      onClick={CONNECT_POST[button.id]}
    >
      {button.icon ? (
        <>
          <ConnectIcon icon={button.icon} />{" "}
        </>
      ) : null}
      {button.label}
    </button>
  );
  // 「连接外部 DSH」置灰时的提示挂在**外层 span**上（`disabled` 的元素收不到鼠标事件，
  // title 不会显示）。这一层**恒在**（配了地址时只是没有 title），与从前的 DOM 逐字一致。
  if (button.id !== "connectExternal") return node;
  return (
    <span className="conn-tip" title={button.tip}>
      {node}
    </span>
  );
}

/**
 * 连接条：未就绪或已连接但服务无响应时显示在所有内容上方。
 *
 * 连接条形态、文案、按钮集合**全部由 `connectViewOf` 判定**（纯函数，见
 * `connectView.ts` 的文件头）——这里只渲染它的结论：`kind` 决定配色与转圈、`text` 直接
 * 落字、`buttons` 按序渲染。判定为什么搬出去：这套矩阵是用户口径
 * （`docs/design-supervisor.md`「连接条按钮矩阵」），从前它散在这个组件、`statusText` /
 * `connectingText` 与宿主的 `connectionPatch` 三处各写一遍，改一处忘两处；搬进纯函数后
 * 三类 × 每种标志的组合可以离线逐条断言（`scripts/connectView.test.ts`）。
 */
function ConnectionBar({ state }: { state: ChatState }) {
  const texts = useTexts();
  const view = connectViewOf(state, texts, (text) => resolveText(text, texts));
  if (view.kind === "hidden") return null;
  return (
    <div
      className={`conn-bar${view.kind === "error" ? " is-error" : ""}${view.kind === "stopped" ? " is-stopped" : ""}${view.kind === "unresponsive" ? " is-unresponsive" : ""}`}
    >
      {view.kind === "connecting" ? <Spinner size={11} /> : null}
      <span className="conn-text" title={view.text}>
        {view.text}
      </span>
      <span className="spacer" />
      {view.buttons.map((button) => (
        <ConnectButtonNode key={button.id} button={button} />
      ))}
    </div>
  );
}

/**
 * 空态：一行能力提示 + 两行新会话的元信息（落在哪个目录、用哪套 agent 组装）。
 * 不要问候语与起始卡片。
 */
function EmptyState({
  state,
  onManageWorkspace,
}: {
  state: AppState;
  onManageWorkspace?: (workspaceId?: string) => void;
}) {
  const texts = useTexts();
  return (
    <div className="empty">
      <div className="empty-hint">{texts.emptyHint}</div>
      <EmptyMeta
        workspace={state.workspace}
        sessionId={state.session?.id}
        agentPresets={state.running || state.subagent || state.agentPresetChoice === "locked" ? undefined : state.agentPresets}
        agentPreset={state.agentPreset}
        onManageWorkspace={onManageWorkspace}
      />
    </div>
  );
}

/** 「加载更早的历史」的两个入口（`session/events`，旧服务端回退 `session/page`）——**与官方同构的两档语义**
 * （判据在宿主侧，见 `dsh/historyPaging.ts`）：
 *
 * - `loadEarlier()`：**单页档**（官方 `ISession.loadOlder()`），取一页就停。会话页的
 *   「加载更早的历史」按钮与轨迹视图的同一枚按钮走这里；
 * - `loadThrough(seq)`：**到目标档**（官方 `ISession.loadThrough(seq)`），循环取到
 *   窗口覆盖该 seq 为止。右侧轮次横条上那些「未加载」的刻点走这里，取完再由
 *   `turnRailNav` 的 pendingJump 落位到那一轮。
 *
 * **没有滚动自动加载**：官方**会话页**只有那枚按钮（`ChatView` 的滚动触发属于官方
 * **轨迹表格** `TrajectoryTable`，不是会话页）。用户 2026-09-20 口径：只看按钮。
 *
 * 分工：
 * - **连取由宿主驱动**：界面只发一次 `loadMore`，由宿主按档位决定取一页还是取到目标
 *   ——「这一页有没有带来新事件」「窗口盖住目标没有」只有宿主有真凭据（见
 *   `dsh/historyPaging.ts` 的注释：界面侧拿「首条消息 id 变没变」猜，会在旧事件只是
 *   把第一条助手消息补长时提前收手）；
 * - **界面只管两件事**：把视口钉住（结算落定时补一次高度差），以及按钮的加载态
 *   （读宿主发的 `historyLoading`）。
 *
 * 视口钉住的细节：更早的内容插在**上面**，浏览器保持 scrollTop 不变，于是正文整体
 * 下滑。加载前记下 scrollHeight，落定后把差值补回 scrollTop——按高度差补，**不**按
 * 「首条消息变没变」判断（同一条消息被补长时首条 id 不变，但上面的内容确实变多了）。
 * 宿主在连取多页时只**结算一次**（只发一份 `messages/reset`），所以这里一次就把各页
 * 的高度差补回来。
 */
function useHistoryPaging(scrollRef: React.RefObject<HTMLDivElement>, state: AppState) {
  /** 本次加载开始时的内容高度（结算后更新成新高度）。 */
  const height = useRef<number | null>(null);
  // 回调里读到的必须是最新值（state 每次渲染都是新对象）
  const latest = useRef(state);
  latest.current = state;

  const start = useCallback(
    (targetSeq?: number) => {
      const current = latest.current;
      if (!current.hasMoreHistory) return;
      // 已经在取（宿主说了算）：连点不会重复发
      if (current.historyLoading) return;
      // 视口锚点只有会话页在的时候才有得记：轨迹视图里聊天区是卸载的
      // （入口仍然要能用——那就是轨迹时间线左端那个 `…`）
      const el = scrollRef.current;
      height.current = el ? el.scrollHeight : null;
      post(targetSeq === undefined ? { type: "loadMore" } : { type: "loadMore", targetSeq });
    },
    [scrollRef],
  );

  const loadEarlier = useCallback(() => start(), [start]);
  const loadThrough = useCallback((seq: number) => start(seq), [start]);

  // 结算落定：把视口钉回加载前那一行；取完（宿主说落定）就丢掉锚点
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && height.current !== null) {
      el.scrollTop += el.scrollHeight - height.current;
      height.current = el.scrollHeight;
    }
    if (!state.historyLoading) height.current = null;
  }, [state.messages, state.historyLoading, scrollRef]);

  return { loadEarlier, loadThrough, loading: state.historyLoading === true };
}

/**
 * 全页拖放接取：拖文件进会话页 = 添加附件。
 *
 * 之前只有输入框接 drop，拖到消息区（页面的大头）没有任何 drop 目标，浏览器走
 * 默认行为——导航到被拖的文件，在 VS Code 里表现为「文件被打开」而不是附件。
 * 现在整页都是目标：**dragover 的 preventDefault 就是「本页接受文件投放」的声明**，
 * 缺了它松手必被 VS Code 捕获；drop 统一走 `attachDroppedFiles`（字节上传，
 * 见 `attachIntake.ts`）。
 *
 * 只拦**文件**拖拽（`dragHasFiles`）：文本拖拽不 preventDefault，textarea 的
 * 原生插入照常工作。overlay 显隐用 enter/leave 计数（元素间移动会成对触发这对
 * 事件，计数不闪）；drop 后清零。监听挂在 window 上且只注册一次。
 */
function usePageFileDrop() {
  const [dragActive, setDragActive] = useState(false);
  useEffect(() => {
    let depth = 0;
    const onDragEnter = (event: DragEvent) => {
      if (!dragHasFiles(event)) return;
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!dragHasFiles(event)) return;
      event.preventDefault();
    };
    const onDragLeave = (event: DragEvent) => {
      if (!dragHasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!dragHasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      attachDroppedFiles([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);
  return dragActive;
}

/**
 * 全页粘贴接取：`Ctrl+V` 贴进来的是图片 / 文件 = 添加附件。
 *
 * 与拖放同一套判据、同一个落点（只有字节，见 `attachIntake.ts` 的文件头）：
 * `clipboardFiles` 认出文件才 `preventDefault`，**纯文本一律放行**给 textarea 的
 * 原生插入。
 *
 * 为什么挂 window 而不是输入框：粘贴事件从焦点元素冒泡到 window，一处接住就够
 * ——挂两处会双发 `attachBytes`（同一张图两条附件），而且焦点不在输入框时
 * （比如刚点开一条消息）粘贴也该能加附件。VS Code 桌面版对 `Ctrl+V` 的处理
 * （`preventDefault` + 由宿主补发 `execCommand("paste")`）见模块文件头：**paste
 * 事件照样会到 webview**，所以这条路不需要自己抢按键。
 *
 * 命名（`pastedImageNames.ts`）：剪贴板位图的名字一律是 `image.png`，这里在发给
 * 宿主之前按**会话内编号**改成 `图1.png` / `image1.png`，让用户能直接说「看图3」。
 */
function usePagePaste(state: AppState) {
  // 监听只挂一次（window 级），最新的会话状态从 ref 取：把 state 写进依赖数组
  // 会让每次帧到达都重挂一次监听
  const latest = useRef(state);
  latest.current = state;
  // 按会话记住已分配最大编号，A → B → A 与连续快粘都不能重用已删芯片的号。
  // 编号器只保留最近 256 个已编号会话；清理与恢复边界见 pastedImageNames。
  const assigned = useRef(createPastedImageSequence());
  // 每次会话切换都同步（不等下一次粘贴）：空态首次绑定迁移，重新进空态归零。
  useLayoutEffect(() => {
    assigned.current.selectSession(state.session?.id);
  }, [state.session?.id]);
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = clipboardFiles(event.clipboardData);
      if (!files.length) return;
      // 认出了文件才劫持：否则文本粘贴会被吃掉（textarea 拿不到原生插入）
      event.preventDefault();
      const current = latest.current;
      const named = assigned.current.rename({
        sessionId: current.session?.id,
        names: visibleImageNames(current),
        files,
        locale: normalizeLocale(current.locale),
      });
      attachPastedFiles(named.files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
}

/** 不监听 focus：挂载、草稿恢复或补全同样会调用 focus()，不是切换对话窗口。 */
function reportViewActivity(event: { isTrusted: boolean }): void {
  if (event.isTrusted) post({ type: "view/activity" });
}

export function App() {
  const { state, dispatch } = useAppState();
  const [hostUnresponsive, setHostUnresponsive] = useState(false);
  useEffect(() => watchHostConnection(setHostUnresponsive), []);
  // 修饰键按住时给「可打开文件」的节点加下划线：只切根元素上的一个类，不重渲染消息树。
  useEffect(() => installModifierHeld(), []);
  const [commandRequest, setCommandRequest] = useState<CommandMenuRequest>();
  const commandRequestId = useRef(0);
  const commandLinks = useMemo(() => ({
    commands: state.commands,
    request: commandRequest,
    openMenu: (query: string, range?: { start: number; end: number }) =>
      setCommandRequest({ id: ++commandRequestId.current, query, range }),
    acknowledge: (id: number) => setCommandRequest((current) => current?.id === id ? undefined : current),
  }), [state.commands, commandRequest]);
  /**
   * 技能名 → 服务端给的 `SKILL.md` 路径（`skills/list` 的 `path`，随命令目录下发）。
   *
   * 只服务工具行的「Ctrl/Cmd 单击打开本机原件 SKILL.md」：没有路径的技能不在这张表里，
   * 对应的技能节点也就不给动作——不按名字拼本机路径（见 `docs/dsh-server-api.md`
   * 的 `skills/list` 一节）。
   */
  const skillPaths = useMemo(() => {
    const paths = new Map<string, string>();
    for (const command of state.commands) {
      if (command.skill && command.skillPath) paths.set(command.name, command.skillPath);
    }
    return paths;
  }, [state.commands]);
  // 会话页是否在场：轨迹视图下它整块卸载，两个滚动 hook 都要能重挂
  const chatActive = state.panel !== "trajectory";
  // 当前会话 id：进 useAutoScroll（切会话时恢复贴底、回最新）与轨迹刷新（下方）
  const sessionId = state.session?.id;
  useEffect(() => { setCommandRequest(undefined); }, [sessionId]);
  /**
   * 把当前会话 id 写进 VS Code 的 webview state。
   *
   * 宿主恢复编辑区面板时读它来认回自己的会话（**身份**，不是顺序）：只按 VS Code
   * 恢复面板的顺序对位，两个标签的会话会交叉（用户 2026-09-21 报的）。
   * 每次会话变化都写——空态也写（`sessionId: null`），于是「这个标签当时是新建的空窗口」
   * 与「它上次开的是会话 X」在宿主那边分得开。
   */
  useEffect(() => {
    persistIdentity(sessionId, state.subagent
      ? { parentSessionId: state.subagent.parentSessionId, mode: state.subagent.mode }
      : undefined);
  }, [sessionId, state.subagent?.parentSessionId, state.subagent?.mode]);
  /**
   * 哪些**轮次**真的会显示改动文件卡片（判据与卡片自己的渲染条件一致）。
   *
   * 按轮而不是按消息：一轮被插话切成多段时（`a:N` / `a:N:2`…），卡片挂在最后一段、
   * `produced` 往往挂在前一段，按消息判定就会让「卡片」与「本轮改动」在同一轮尾部
   * 并排（用户 2026-09-21 报告的混乱，见 `shared/changesSummary.ts`）。
   */
  const changesCardTurns = useMemo(
    () =>
      turnsWithChangesCard(state.messages, (seq) =>
        sessionId ? state.changesSummaries?.[changesSummaryKey(sessionId, seq)] : undefined,
      ),
    [state.messages, state.changesSummaries, sessionId],
  );
  // 正文里本地图片的解析缓存按「执行世界连接 + 会话 + 有效执行目录」隔离：相对路径
  // 使用当前执行目录，缺失时回退创建目录。这个范围由 `localImages`
  // 自己在消费 `images/scope` / `state` / `patch` 帧时同步（子组件的 layout effect
  // 先于父 effect，不能等到这里才登记），见 webview/localImages.ts。
  // 全页拖放：拖文件进会话页的任何位置都算添加附件（dragActive 时亮出浮层）
  const dragActive = usePageFileDrop();
  // 全页粘贴：Ctrl+V 贴图片 / 文件同样算添加附件（没有浮层可亮，纯文本仍走原生）
  usePagePaste(state);
  // 自动滚动（贴底 / 放跟随 / 回底胶囊）：整套规则在 `autoScroll.ts` 里，
  // 这里只把它的结果接给组件——端口一个（`chatScroll`），滚动手势与贴底判定不在这里。
  const chatScroll = useAutoScroll(chatActive, sessionId);
  const scrollRef = chatScroll.port.scrollEl;
  // 阅读定位（点刻点跳轮 / 查找跳命中）：一次动作的完整顺序（先放跟随、再写视口，
  // 取历史前后各放一次）在 `readingPlacement.ts` 的端口里。横条与查找条共用**同一份**
  // 端口，所以「一次只可能有一个阅读动作」由它一个地方保证。
  const reading = useReadingPort(chatScroll.port);
  // 「加载更早」按钮（单页档）与轮次横条的跨轮跳转（到目标档）两个入口；
  // 没有滚动自动加载（与官方会话页一致）
  const { loadEarlier, loadThrough, loading: loadingEarlier } = useHistoryPaging(scrollRef, state);
  // 右侧轮次横条（官方 TurnNavigator 的移植）：刻度 = turnOutline 投影 ∪ 已加载
  // 窗口的锚点/预览；激活轮与跳转的滚动语义见 turnRailNav.ts。
  // `hasMoreHistory` 传下去：窗口第一轮的用户消息常被条数切点切在窗口外，该刻点要按
  // 「可加载」呈现（点击取回用户消息），而不是退化成助手消息（见 `mergeTurnRailItems`）。
  const railItems = useTurnRailItems(state.messages, state.turnOutline, state.hasMoreHistory === true);
  const { activeTurn, busyTurn, navigate } = useTurnRailNav({
    port: reading,
    items: railItems,
    active: chatActive,
    sessionId,
    hasMoreHistory: state.hasMoreHistory === true,
    historyLoading: state.historyLoading === true,
    loadThrough,
  });
  // 迷你模式：.app 宽度 < 220 个设计像素时收成图标条（滞回 ≥232 恢复），由 Composer 测宽后
  // 同步到这里。阈值按设计像素算——量到的宽度是容器给的物理像素，而「装不下」这件事随界面
  // 倍率变，所以倍率进 effect 依赖：字号一改就重判一次。
  const appRef = useRef<HTMLDivElement>(null);
  const [mini, setMini] = useState(false);
  // JS 侧的界面倍率（阈值、拖动范围、按序号算的位置）：与 CSS 同一个数，见 uiScale.ts
  const uiScale = uiScaleOf(state.fontSizePx);
  useEffect(() => {
    const el = appRef.current;
    if (!el) return;
    const check = () =>
      setMini((prev) =>
        prev ? el.clientWidth < dp(232, uiScale) : el.clientWidth < dp(220, uiScale),
      );
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [uiScale]);
  // 文案跟随 VS Code 显示语言（或 `dshChat.language` 的固定选择）；
  // 词典随语言切换而重建，界面即时更新
  const texts = dictionaryFor(normalizeLocale(state.locale));
  // 会话正文与图片的右键菜单：换成自绘的「复制 / 引用」「复制 / 保存」
  // （判据在 `contextMenu.ts`；输入框这类可编辑元素仍走系统菜单，否则粘贴就没了）
  usePageContextMenu(dispatch, texts);
  /**
   * 「复制图片失败」的归属登记（见 `imageCopyFailure.ts`）。
   *
   * 模块级只记「此刻是哪条会话」，真正的失败会带上**发起那一刻**捕获的归属，
   * 回帧前再与这里核对一次——切走之后才失败的复制不画进新会话。
   */
  useEffect(() => {
    setImageCopyFailureScope(sessionId);
  }, [sessionId]);
  // 字号：只写一个 CSS 变量，整套文本与尺寸尺度从它派生（tokens.css）。
  // 0（auto）时清掉覆盖，`--font-size` 回落 VS Code 注入的 `--vscode-font-size`。
  //
  // 写在**根元素**上而不是 `.app`：图片浮层与右键菜单刻意挂在 `.app` 之外（全屏定位层），
  // 它们也要拿到派生尺度；派生声明与覆盖点必须在同一级（自定义属性的 var() 在声明处求值）。
  //
  // **必须是 insertion effect**（在变更阶段、所有 layout effect 之前触发），不能是
  // layout effect：有一批子组件在 layout effect 里**量尺寸**（输入框的自适应高度、
  // 工具栏档位、气泡是否超行…），而 React 的 layout effect 是**子先父后**——写成 layout
  // effect 的话，子组件量到的还是上一档字号，量完设成写死的 px，父组件随后改字号也不会
  // 让它重算（用户 2026-10-03 报的「刚调完字体输入框偏矮、敲一个字才正常」就是它）。
  // insertion effect 同时早于绘制，配置了字号也不会闪一帧基准字号。
  useInsertionEffect(() => {
    const root = document.documentElement;
    if (state.fontSizePx) root.style.setProperty("--font-size", `${String(state.fontSizePx)}px`);
    else root.style.removeProperty("--font-size");
  }, [state.fontSizePx]);
  // 语言也写在根元素上：有几条**按语言分档**的几何尺寸要挑（轨迹账本的事件列宽，见
  // `styles/app.css` 的 `.trajectory-col-event:lang(zh)`），而语言是用户设置、不是宿主
  // 写死在 HTML 里的那一个。用 `:lang()` 而不是给元素挂一个 `is-zh` 类：语言本来就该声明
  // 在根元素上（读屏要用），声明只此一处，省掉「类与属性两处同步」的维护面。
  //
  // 值用归一化后的 `zh` / `en`（`normalizeLocale` 的口径与词典同源）：`:lang(zh)` 是按
  // 子标签前缀匹配的，`zh` 覆盖 `zh-cn` / `zh-tw` 等全部中文，不需要把原串照抄进去。
  // 跟字体那条同放一个 insertion effect：它在绘制前跑，切语言不会先闪一帧旧几何。
  useInsertionEffect(() => {
    document.documentElement.lang = normalizeLocale(state.locale);
  }, [state.locale]);
  // 界面样式同样标在根元素上：图片浮层与右键菜单挂在 `.app` 之外，也要跟着换。
  // 默认外观不写标记，`styles/claudeCode.css` 的规则因此整份不生效。
  // 编辑器标签页另记一笔：那里的底色跟随编辑器，侧栏里仍跟随侧栏。
  useInsertionEffect(() => {
    const root = document.documentElement;
    if (state.interfaceStyle === "claude-code") root.dataset.look = "claude-code";
    else delete root.dataset.look;
    // 每轮末尾细线的颜色：默认值不写标记，由 `claudeCode.css` 的变量给出
    if (state.turnDivider && state.turnDivider !== TURN_DIVIDERS[0]) root.dataset.turnDivider = state.turnDivider;
    else delete root.dataset.turnDivider;
    root.toggleAttribute("data-editor-tab", state.inEditorTab === true);
  }, [state.interfaceStyle, state.turnDivider, state.inEditorTab]);
  const closePanel = () => dispatch({ type: "ui/setPanel", panel: "none" });
  // 归档证据（自动化任务的运行 / 编辑提示要用）：只认宿主归档列表，不从「不在活跃
  // 列表里」推断——目标会话可能只是属于别的目录。
  const archivedSessionIds = useMemo(
    () => state.archivedSessions.map((session) => session.id),
    [state.archivedSessions],
  );

  /**
   * 「在轨迹里查看这次调用」的待办目标（官方 `viewRequest.focus` 的等价物）。
   *
   * 会话侧那颗按钮给的是工具调用的 `callId`；轨迹侧把它解成**账本里那一行**
   * （`cell.callId`，官方 `TrajectoryTable` 的 `record.cell.callId === inspectCallId`
   * 同一判据），选中并滚进视野。解不出来就**一直挂着**（官方同款：找不到目标时
   * 请求保持 pending、不 ack）——历史还在往后取的时候，「先点了、那一页随后才到」
   * 正是它要活下来的场景。
   *
   * 清空时机：**轨迹侧命中并消费之后由它 ack**（`onFocusApplied`，官方
   * `onInspectApplied` 同款）；离开轨迹视图、或切了会话也清。切会话必须清——
   * `callId` 只在同一个会话里唯一，留着会在新会话里撞上一个无关的行。
   */
  const [focusCallId, setFocusCallId] = useState<string | undefined>(undefined);
  const focusSessionRef = useRef<string | undefined>(sessionId);
  useEffect(() => {
    if (focusSessionRef.current === sessionId) return;
    focusSessionRef.current = sessionId;
    setFocusCallId(undefined);
  }, [sessionId]);
  useEffect(() => {
    if (state.panel === "trajectory") return;
    setFocusCallId((current) => (current === undefined ? current : undefined));
  }, [state.panel]);

  /**
   * 「任务清单」面板的开合：**界面自己的视图偏好**，默认展开（用户 2026-10-10 口径）。
   *
   * 为什么由 App 持有而不是放进 `TodoPanel` 自己：轨迹视图会把整块会话页卸载
   * （`state.panel` 那个分支），组件级 state 会在「去轨迹看一眼再回来」时丢掉，
   * 用户刚折起来的清单又弹回展开。放在这里则活得过卸载与重挂。
   *
   * 为什么不进聊天数据：`state.todos` 是服务端投影，界面只读不写；开合跟内容无关。
   * 单槽位按会话记账的读法见 `todoPanel.ts`（切会话回默认展开，且不随会话数增长）。
   */
  const [todosState, setTodosState] = useState<TodoPanelState>(TODO_PANEL_DEFAULT);
  const todosOpen = todosOpenIn(todosState, sessionId);

  // 下面的监听只在挂载时注册一次，两个判据都用 ref 读，避免闭包里是首帧的旧值
  const runningRef = useRef(state.running);
  useEffect(() => {
    runningRef.current = state.running;
  }, [state.running]);
  // 「无人认领的 ESC = 停止生成」只在**会话页**占据前景时成立（见 isConversationForeground）：
  // 轨迹整页或历史 / 任务抽屉顶掉会话页之后，中止机制就该不存在，而不是被谁抢先消费
  const conversationForeground = isConversationForeground(state.panel) && !state.toolbarPreferencesOpen;
  const conversationForegroundRef = useRef(conversationForeground);
  useLayoutEffect(() => {
    conversationForegroundRef.current = conversationForeground;
  }, [conversationForeground]);

  // 轨迹视图开着时的刷新节奏：**运行中每 3 秒取一次**，停下后再取一次收尾。
  //
  // 官方的轨迹是跟着事件流增量长的（流式中的助手行、刚结算的工具行都会实时出现）；
  // 本扩展的账本是宿主按需折好整份下发的，所以用「视图开着 + 运行中」这个条件轮询——
  // 视图关着时一个请求都不发（整份模型几百行，不值得白推）。
  //
  // 会话 id 也进依赖：切会话 / 新建时宿主推的是**整份快照**，而轨迹模型不在快照里
  // （只有 `listTrajectory` 现折），不跟着重取就会一直显示上一个会话的账本。
  useEffect(() => {
    if (state.panel !== "trajectory") return;
    if (!state.running) {
      post({ type: "listTrajectory" });
      return;
    }
    const timer = setInterval(() => post({ type: "listTrajectory" }), 3000);
    return () => clearInterval(timer);
  }, [state.panel, state.running, sessionId]);

  // 轨迹里的「加载更早」与会话页**共用同一条链路**（都发 `loadMore`；不带目标 = 单页档，
  // 取一页 50 条）。但宿主只回填会话侧，不会顺手重推账本，所以取完
  // （`historyLoading` 从 true 落回 false）由界面自己再要一份账本——
  // 这就是「点轨迹的『加载更早』→ 会话去取历史 → 取完轨迹自己刷新」。
  const historyWasLoading = useRef(state.historyLoading === true);
  useEffect(() => {
    const loading = state.historyLoading === true;
    const settled = historyWasLoading.current && !loading;
    historyWasLoading.current = loading;
    if (settled && state.panel === "trajectory") post({ type: "listTrajectory" });
  }, [state.historyLoading, state.panel]);

  // 跟随实际显示状态释放归属，覆盖 ESC、保存、切换抽屉和管理能力丢失；隐藏视图不算关闭。
  useEffect(() => {
    if (state.panel === "workspaces") return () => post({ type: "panel/closed", panel: "workspaces" });
  }, [state.panel]);
  useEffect(() => {
    if (state.toolbarPreferencesOpen) return () => post({ type: "panel/closed", panel: "toolbar-preferences" });
  }, [state.toolbarPreferencesOpen]);

  useEffect(() => {
    const unsubscribe = subscribe((message) => {
      if (message.type !== "media/voiceLevels") dispatch(message);
    });
    post({ type: "ready" });
    // ESC 归属链的**唯一**挂点：元素层（输入框 / 绘图区）已经消费的到不了这里；活跃
    // 浮层按层级消费（顶层模态 > 菜单 > 原图 > 其余）；都没有、会话页还在前景且生成中才停止生成
    // （见 escapeOwner.ts）
    const detachEscape = attachEscapeFallback({
      isConversationForeground: () => conversationForegroundRef.current,
      isRunning: () => runningRef.current,
      stop: () => post({ type: "stop" }),
    });
    return () => {
      unsubscribe();
      detachEscape();
    };
    // 只在挂载时订阅一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 待处理的交互：输入区渲染**被选中的那一条**，消息流里跳过**同一条**——选举与抑制
  // 由 `resolveInteractions` **一次**算出（`pending` 给 Composer、`takenOver` 给 Message），
  // 才不会出现「两边都画」或「两边都不画」（见 pendingInteraction.ts 文件头）
  const { pending, takenOver } = resolveInteractions(state.messages);
  /**
   * 乐观回显（按下发送那一刻宿主就画出来了，见 `pendingMessage.ts` 与
   * `shared/chat.ts` 的 `PendingMessageView`）。
   *
   * 它**不参与**上面那场交互选举（回显里没有审批/问卷），所以单独取一份。
   * 账本里只有「已经发出去」的那一类；已被 durable 行承认的那些让位给真实行
   * （`pendingVisible` 按 rpcId 去重）。
   */
  const visibleEchoes = useMemo(
    () => pendingVisible(state.messages, state.pendingMessages),
    [state.messages, state.pendingMessages],
  );
  /** 切换模型分界线上的名字：与输入框里模型胶囊同一写法，目录里没有就写标识。 */
  const modelName = useCallback(
    (provider: string, model: string) => {
      const group = state.models.find((entry) => entry.id === provider);
      const name = group?.models.find((entry) => entry.id === model)?.name ?? model;
      return `${group?.name ?? provider}/${name}`;
    },
    [state.models],
  );
  /**
   * 消息流的**行序列**：真实消息 + 乐观回显，一处拼装、下面只 map 一次。
   *
   * 回显行的渲染与真实行完全共用（同一个 `Message`），只有 `sendState` 让失败那行
   * 变红并给出重发 / 撤回。插装位置由 `pendingPlacement` **一处**给出：还在等承认的那些
   * 插在「真实行将来落在哪」，失败那些插回提交那一刻的锚点行之后（见它的注释）。
   */
  const messageRows = useMemo(() => {
    const rows: { key: string; message: MessageView; canBranch: boolean }[] = [];
    const pushMessage = (message: MessageView, canBranch: boolean): void => {
      rows.push({ key: messageRowKey(message), message, canBranch });
    };
    const byIndex = new Map(
      pendingPlacement(state.messages, visibleEchoes).map((entry) => [entry.index, entry.echoes]),
    );
    const echoesBefore = (index: number): PendingMessageView[] => byIndex.get(index) ?? [];
    state.messages.forEach((message, index) => {
      for (const echo of echoesBefore(index)) pushMessage(pendingAsMessage(echo), false);
      // 只有非最后一条（= 不是正在跑的那一轮）才能作为分支锚点
      pushMessage(message, !state.running || index < state.messages.length - 1);
    });
    // `index === messages.length` 的那些落在这里（追加末尾）
    for (const echo of echoesBefore(state.messages.length)) pushMessage(pendingAsMessage(echo), false);
    return rows;
  }, [state.messages, state.running, visibleEchoes]);

  // Claude Code 样式：选了新模型立刻画切换分界（落点见 `modelSwitch.ts`）
  const { shownRows, switchedModel } = useMemo(() => {
    const upcoming = state.interfaceStyle === "claude-code"
      ? upcomingModelSwitch(state, messageRows.map((row) => row.message))
      : undefined;
    if (!upcoming?.messageId) return { shownRows: messageRows, switchedModel: upcoming?.mark };
    return {
      shownRows: messageRows.map((row) =>
        row.message.id === upcoming.messageId ? { ...row, message: { ...row.message, modelSwitch: upcoming.mark } } : row),
      switchedModel: undefined,
    };
  }, [messageRows, state.interfaceStyle, state.modelChoice, state.modelInUse, state.model]);

  // 「下次输入时收起」：最新交互段保持运行中的呈现，直到普通输入进入待发送状态
  // 或开启下一轮。等待承认的普通输入回显出现就取消例外；失败回显、插话与排队输入不算。
  const deferredCollapseIds = useMemo(
    () => deferredCollapseMessageIds(
      state.messages,
      state.collapseTiming,
      visibleEchoes.some((echo) => echo.status === "sending"),
    ),
    [state.messages, state.collapseTiming, visibleEchoes],
  );

  /**
   * 会话侧那颗「查看」的落点（官方 `inspectCall(callId)` → `openView('trajectory', focus)`）：
   * 记下目标、切到轨迹视图、并立刻要一份账本。
   *
   * 为什么自己发 `listTrajectory`：切面板那一帧 `state.panel` 还是旧值，下面那个按面板
   * 轮询的 effect 要等下一次渲染才生效，只靠它会让第一次跳转停在一个**可能还没有账本**
   * 的轨迹页上（用户点了「查看」却看到空页）。
   */
  const inspectCall = (callId: string): void => {
    setFocusCallId(callId);
    dispatch({ type: "ui/setPanel", panel: "trajectory" });
    post({ type: "listTrajectory" });
  };

  const media = useMemo(() => ({ features: state.mediaFeatures, sessionId: state.session?.id }), [state.mediaFeatures, state.session?.id]);
  useEffect(() => () => leaveReading(media.sessionId), [media.sessionId, media.features?.readAloudEpoch]);

  return (
    <FileOpenPolicyContext.Provider value={state.fileOpenPreference}>
    <TextsContext.Provider value={texts}>
      <MediaContext.Provider value={media}>
      <CommandLinksContext.Provider value={commandLinks}>
      {/* 语言本身也下一层：服务端给的本地化文案（审批的 displayReason）要在渲染时按它挑 */}
      <LocaleContext.Provider value={state.locale}>
      {/* 界面倍率也下一层：要按设计像素算尺寸的组件（阈值、拖动范围、刻点位置）从它取 */}
      <UiScaleContext.Provider value={uiScale}>
      <div
        ref={appRef}
        className={`app${mini ? " is-mini" : ""}${state.panel === "trajectory" ? " is-trajectory" : ""}`}
        onPointerDownCapture={reportViewActivity}
        onKeyDownCapture={reportViewActivity}
        onClickCapture={(event) => {
          // 键盘 / 辅助技术也可能产生没有 pointerdown 的点击。
          if (event.detail === 0) reportViewActivity(event);
        }}
      >
        <Header state={state} dispatch={dispatch} />
        <ConnectionBar state={state} />
        {hostUnresponsive && (
          <div className="view-host-warning">
            <span role="status">{texts.viewHostUnresponsive}</span>{" "}
            {/* 原生命令 URI 不经过已经失联的 postMessage。 */}
            <a href={`command:${RELOAD_WINDOW_COMMAND}`}>{texts.viewReloadWindow}</a>
          </div>
        )}
        {/* 顶部常驻通知条（宿主权威镜像）：只画最近一条未确认，没有就整块不渲染。
            它**不自动消失**、不自动展开抽屉；展开走那颗写明的入口。 */}
        <NotificationBar
          notifications={state.notifications}
          sessionId={sessionId}
          onOpenHistory={() => dispatch({ type: "ui/openPanel", panel: "notifications" })}
        />

        {/* 轨迹是**整页**视图（和官方 Web UI 一样），不是盖在会话上的抽屉：
            它顶掉的是会话页本身（消息列表 + 待办），并且**输入区也一起让位**——
            轨迹打开时就该占用整个会话窗口（用户 2026-09-16 口径：待答问卷不该一直
            占着底部，切回来时它照常还在）。
            输入区由 `.app.is-trajectory` 用「移出布局 + 隐藏」的方式让位，**不卸载**：
            半填的选择虽能经内存草稿表在重挂载时恢复（见 `questionDraft.ts`），但焦点、
            光标与正在输入的编辑状态会丢——看一眼轨迹回来不该打断正在填的答案。
            注意两个滚动监听挂在 `chat-scroll` 上，它被卸载后必须能在回来时重挂，
            所以下面两个 hook 都吃一个 `active`（见 `useAutoScroll`）。 */}
        {state.panel === "trajectory" ? (
          hostUnresponsive && !state.trajectory ? null : <TrajectoryView
            model={state.trajectory}
            sessionId={sessionId}
            locale={state.locale}
            onLoadEarlier={() => loadEarlier()}
            loadingEarlier={loadingEarlier}
            {...(focusCallId === undefined ? {} : { focusCallId })}
            // 落点被轨迹侧消费（命中并选中）之后**由它 ack**：这里清掉请求，
            // 于是下一次点同一次调用又是一件新事（官方 `onInspectApplied` 同款）。
            // 不 ack 的话轨迹侧每次账本换身份都会重放，把用户的选中拉回旧目标。
            onFocusApplied={() => setFocusCallId(undefined)}
          />
        ) : (
          <div className="chat-area">
            {/* 会话查找条（Ctrl+F）：自绘——webview 拿不到原生查找部件（见
                FindBar.tsx 文件头）。挂在滚动区之前、随会话页一起卸载：轨迹视图
                打开时查找自动收掉并摘掉全局注册表里的高亮。 */}
            <FindBar port={reading} />
            <div className="chat-pane">
              <div className="chat-scroll" ref={chatScroll.port.scrollEl}>
              {/* 右侧轮次横条：sticky 零高度槽位浮在正文右缘，不占布局、不撑长
                  scrollHeight（官方 TurnNavigator 的挂法一致）。轨迹视图下整块
                  会话页卸载，它自然不在。 */}
              <TurnRail items={railItems} activeTurn={activeTurn} busyTurn={busyTurn} onNavigate={navigate} />
              <div className="chat-list" ref={chatScroll.port.contentEl}>
                {/* 空态页让位的判据里带上乐观回显：第一条消息发出去那一刻，会话页就该
                    换成消息流（官方 blank → engaging 也是在这一刻翻的，见 `beginSubmission`）。
                    发送失败**不**收回那一行（它留在原地、红框、可重发/撤回），所以空态页
                    只在用户主动取消目录选择、正文回输入框之后才回来。 */}
                {state.messages.length === 0 && visibleEchoes.length === 0 ? (
                  <EmptyState
                    state={state}
                    onManageWorkspace={(workspaceId) =>
                      postUserAction({ type: "panel/open", panel: "workspaces", workspaceId })
                    }
                  />
                ) : (
                  <>
                    {/* 「加载更早的历史」：跟随窗口只带 60 条，更早的内容从没进过客户端。
                        按钮只在服务端说「还有更早的」时出现——空按钮比没有按钮更烦人。
                        这是**单页档**（官方 `loadOlder`）：点一次取一页，没有滚动自动加载
                        （跨轮跳转走轮次横条那条「到目标档」）；取的过程中它自己变成
                        「正在加载更早的历史…」的不可点状态，这样「点了没反应」与
                        「还在取」一眼可分。**生成中也照常可点**——官方的同一枚按钮同样
                        只在取的那一下禁用（`ChatView` 的 `disabled={loadingOlder}`）。 */}
                    {state.hasMoreHistory ? (
                      <button
                        className="history-more"
                        disabled={loadingEarlier}
                        title={loadingEarlier ? texts.historyLoading : texts.historyMore}
                        onClick={() => loadEarlier()}
                      >
                        {loadingEarlier ? texts.historyLoading : texts.historyMore}
                      </button>
                    ) : null}
                    {shownRows.map((row) => (
                      <Message
                        // 有 rpcId 的用户消息（= 它换来的那行）与回显行**同一个 key**：
                        // 交接时 React 复用同一个 DOM 节点，不卸载重建（见 `messageRowKey`）
                        key={row.key}
                        message={row.message}
                        diffLayout={state.diffLayout}
                        interfaceStyle={state.interfaceStyle}
                        modelName={modelName}
                        fileKinds={state.fileKinds}
                        questionBatch={state.questionBatch}
                        transcriptView={state.transcriptView}
                        collapseTiming={state.collapseTiming}
                        foldedReplies={state.foldedReplies}
                        deferCollapse={deferredCollapseIds.has(row.message.id)}
                        // 正文引用消费最新执行目录；历史补丁目标与改动卡片用该轮可信改动清单的记录根（旧 Host 用创建目录）。
                        cwd={state.session?.cwd}
                        workingDirectory={executionDirectory(state)}
                        // 技能节点的 SKILL.md 路径只认服务端 `skills/list` 提供的那份
                        skillPaths={skillPaths}
                        // 改动文件卡片：坐标在消息上，清单在 state 的缓存里（键带会话 id，
                        // 见 shared/changesSummary.ts）。没绑会话（空态）时不传，卡片不渲染。
                        sessionId={state.session?.id}
                        changesSummary={
                          row.message.changes && state.session
                            ? state.changesSummaries?.[
                                changesSummaryKey(state.session.id, row.message.changes.seq)
                              ]
                            : undefined
                        }
                        // 让位按**轮**判定（卡片可能在同轮的另一段上）
                        changesCardShown={
                          row.message.changes
                            ? changesCardTurns.has(row.message.changes.turn)
                            : false
                        }
                        // 只有非最后一条（= 不是正在跑的那一轮）才能作为分支锚点
                        canBranch={row.canBranch}
                        takenOver={takenOver}
                        // 「在轨迹里查看这次调用」（官方 `inspectCall`）：一路透到工具行
                        onInspectCall={inspectCall}
                      />
                    ))}
                    {switchedModel ? <ConversationMarkRow mark={switchedModel} modelName={modelName} /> : null}
                    {/* Claude Code 样式：运行状态接在正文后面、跟着一起滚 */}
                    {state.interfaceStyle === "claude-code" && state.running && !pending ? (
                      <RunningLine state={state} inline />
                    ) : null}
                  </>
                )}
              </div>
            </div>

            {/* 「回到最新」胶囊：脱贴（用户上滑）后内容继续增长时的兜底入口。
                点击回底并重新贴上（恢复跟随）；贴底时永不出现。锚在只包滚动区的
                .chat-pane 上——待办面板在 .chat-area 里更靠下，不能让胶囊叠上去。 */}
            {chatScroll.showJump ? (
              <button
                type="button"
                className="jump-latest"
                // Claude Code 样式只画箭头：文字收起来，悬停时由 title 说明
                title={state.interfaceStyle === "claude-code" ? texts.jumpToLatest : undefined}
                onClick={chatScroll.jumpToLatest}
              >
                <span aria-hidden="true">↓</span>
                <span className="jump-latest-label">{texts.jumpToLatest}</span>
              </button>
            ) : null}
          </div>

          {state.todos.length ? (
            <TodoPanel
              todos={state.todos}
              running={state.running}
              open={todosOpen}
              onToggle={() => setTodosState(toggleTodos(todosState, sessionId))}
            />
          ) : null}
          </div>
        )}

        {/* 待处理的审批 / 提问**接管输入区**（官方把两者注册进 `conversation.composer` 槽）：
            卡片永远在视野里，界面看起来就是「在等你回答」；已经答过的仍留在对话流里当记录
            （见 Message.tsx 里对**被选中那一条**的跳过）。 */}
        <Composer
          state={state}
          pending={pending}
          chatScroll={chatScroll.port}
          onDraft={(text) => dispatch({ type: "ui/setDraft", text })}
          onFollowLatest={chatScroll.jumpToLatest}
          onSelectionDismiss={(id) => {
            // 只收起触发操作的芯片；不能让旧点击撤掉已投递的新选区。
            dispatch({ type: "ui/selectionDismiss", id });
            post({ type: "selectionContextDismiss", id });
          }}
        />

        {state.panel === "history" ? (
          <HistoryPanel
            sessions={state.sessions}
            archivedSessions={state.archivedSessions}
            history={state.history}
            currentId={state.session?.id}
            connected={state.connection === "ready"}
            onClose={closePanel}
          />
        ) : null}

        {state.panel === "jobs" ? (
          <JobsPanel
            jobs={state.jobs}
            outputs={state.jobOutputs}
            killResult={state.jobKill}
            schedules={state.schedules}
            schedulesStatus={state.schedulesStatus}
            schedulesCapability={state.schedulesCapability}
            archivedSessionIds={archivedSessionIds}
            newSessionIntervalSeconds={state.newSessionIntervalSeconds}
            scheduleLimits={state.scheduleLimits}
            scheduleHistory={state.scheduleHistory}
            scheduleResult={state.scheduleResult}
            sessionId={state.session?.id}
            sessions={schedulePickerSessions(
              state.sessions,
              state.session,
              sessionTitleOf(state, subagentCurrentNode(sessionId, (state.subagentTree ?? fallbackSubagentTree(state))?.nodes ?? []), ""),
              texts.untitled,
              state.workspace?.roots,
              state.scheduleSessionIds,
            )}
            dispatch={dispatch}
            onClose={closePanel}
          />
        ) : null}

        {/* 通知抽屉：ESC 只收起它（`useEscapeLayer` 的抽屉层），既不确认也不停生成。
            它顶掉会话页之后，「无人认领的 ESC = 停止生成」这条兜底自然不成立
            （`isConversationForeground` 只认 none）。 */}
        {state.panel === "notifications" ? (
          <NotificationsPanel
            notifications={state.notifications}
            sessionId={sessionId}
            onClose={closePanel}
          />
        ) : null}

        {/* 工作区管理抽屉：入口只有「更多操作」、新会话目录菜单与已有会话目录详情，
            不另加顶栏按钮。`generation` 变化使抽屉重建；`initialId` 也进 key，跨窗口
            从「管理当前工作区」进入另一对象时直接重挂到对应编辑。能力丢失时 reducer
            关闭抽屉，恢复后入口重新可用。 */}
        {state.panel === "workspaces" && state.workspace?.management ? (
          <WorkspacePanel
            key={`${state.workspace.management.generation}:${state.workspaceManageId ?? ""}`}
            workspace={state.workspace}
            initialId={state.workspaceManageId}
            result={state.workspaceResult}
            onClose={closePanel}
          />
        ) : null}

        {/* 全页拖放浮层：文件拖进会话页时整页亮起「松手即添加」。aria-hidden 的
            纯视觉层，pointer-events: none（不能自己变成 drop 目标，事件要落到
            页面上、冒泡到 window 统一处理，见 usePageFileDrop）。 */}
        {dragActive ? (
          <div className="page-drop-overlay" aria-hidden>
            <div className="page-drop-pill">
              <IconAttach size={12} />
              {texts.dropHint}
            </div>
          </div>
        ) : null}
      </div>
      {/* 原图浮层：**所有**来源的图片共用（缩略图、markdown 注入的外链图与本地图）。
          挂在 `.app` 之外：浮层是 position: fixed 的全屏层，不该受 app 容器的
          布局/裁剪影响。 */}
      <ImagePreviewLayer />
      {/* 右键菜单浮层：同样是全屏定位层，且要盖在原图浮层之上（在原图上点右键时
          它就是弹在原图上） */}
      <ContextMenuLayer />
      {/* Claude Code 样式：选中正文就在上方弹出「引用 / 复制」，右键也用它 */}
      {state.interfaceStyle === "claude-code" ? (
        <SelectionBarLayer dispatch={dispatch} texts={texts} uiScale={uiScale} />
      ) : null}
      {/* 复制提示层：右键菜单的「复制」与会话选区 Ctrl+C 没有按钮可换文案，由它在
          触发点附近闪一条「已复制到剪贴板」（见 copyFeedback.ts）。挂在菜单之后：
          菜单先收，提示后出现，z-index 也压过菜单。 */}
      <CopyFlashLayer />
      {state.toolbarPreferencesOpen ? (
        <ToolbarPreferences
          preference={state.toolbarPreference}
          onChange={(action) => postUserAction({ type: "toolbar/change", action })}
          filePreference={state.fileOpenPreference}
          onFileChange={(action) => postUserAction({ type: "fileOpen/change", action })}
          onClose={() => dispatch({ type: "ui/closeToolbarPreferences" })}
        />
      ) : null}
      <FileOpenPromptLayer />
      </UiScaleContext.Provider>
      </LocaleContext.Provider>
      </CommandLinksContext.Provider>
      </MediaContext.Provider>
    </TextsContext.Provider>
    </FileOpenPolicyContext.Provider>
  );
}
