import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatState, HistoryDirectoryView, SessionSummaryView } from "../../shared/chat";
import { clampSessionSearchQuery, normalizeSessionSearchQuery } from "../../shared/sessionSearch";
import { post } from "../bridge";
import { dirKey } from "../composerDir";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import {
  highlightedSnippetParts,
  historySearchFailure,
  mergeHistorySearchRows,
  useHistorySearch,
  type HistorySearchRow,
} from "../historySearch";
import {
  activeHistoryScopeOption,
  historyDirectoryLabels,
  historyLists,
  historyScopeOptions,
  historyScopeValue,
  parseHistoryScopeValue,
  sameHistoryScope,
} from "../historyDirectoryView";
import {
  nextHistoryView,
  readHistoryViewPreference,
  writeHistoryViewPreference,
  type HistoryView,
} from "../historyViewPreference";
import { IconArchive, IconBookmark, IconClose, IconMultiSelect, IconPlus, IconSearch, IconTrash, IconUnarchive } from "../icons";
import {
  allSelected,
  pruneSelection,
  selectableSessionIds,
  sessionLocked,
  toggleAllSelection,
  toggleSelection,
} from "../sessionSelection";
import { CopyButton } from "./CopyButton";
import { formatClock } from "./primitives";
import { useTexts } from "../texts";

/** 删除确认（二次点击）的自动解除时长；行内垃圾桶与多选工具条共用。 */
const DELETE_ARM_MS = 3000;

/** 空选择集：清空时复用同一个对象，省掉一次无意义的重渲染。 */
const NO_SELECTION: ReadonlySet<string> = new Set<string>();

/**
 * 抽屉**不再自己屏蔽**右键菜单。
 *
 * 用户 2026-09-12 要的是「去掉历史对话里那个没用的右键菜单」，2026-09-23 这条口径升级成
 * **全局**的：整个界面只有「右键压在自己选中的文字上」时才放行原生菜单，其余地方一律拦掉
 * ——判据与拦法都在 `webview/contextMenu.ts`（挂 `document`，先于 VS Code 挂在 window 上
 * 的那个监听）。这里再留一份「抽屉里禁用右键」就成了第二条口径：它会连「选中会话标题 →
 * 右键复制」一起吃掉，而且两处判据会各自漂。
 */

/** 会话历史抽屉。Continue 在宽侧栏用常驻列表，窄侧栏用独立页；这里用抽屉兼顾两者。 */
export function HistoryPanel({
  sessions,
  archivedSessions,
  history,
  currentId,
  connected,
  deleteMode,
  onClose,
}: {
  /** 旧宿主（没有 `history` 投影）的宽列表；有投影时只作回退，不参与渲染。 */
  sessions: SessionSummaryView[];
  archivedSessions: SessionSummaryView[];
  /**
   * 本窗口的历史范围与两份已收窄列表（`ChatState.history`）。缺席 = 旧宿主，
   * 退回上面两份顶层列表，且不显示范围选择器。
   */
  history?: HistoryDirectoryView;
  currentId?: string;
  /** 当前 DSH 连接是否就绪：断线时不发起搜索，重连后按当前查询重新发起（新号）。 */
  connected: boolean;
  /** 官方永久删除与旧版本机删除共用两击确认；能力未知或不可用时隐藏入口。 */
  deleteMode?: ChatState["sessionDelete"];
  onClose: () => void;
}) {
  // 视图是浏览器级偏好：上次停在归档列表时，打开归档会话后再次打开历史仍回到这里，
  // 方便在归档会话之间连续切换。只有用户拨动归档按钮才写存储。
  const [view, setView] = useState<HistoryView>(readHistoryViewPreference);
  const [query, setQuery] = useState("");
  /**
   * 多选形态（用户 2026-10-15 口径：顶部那颗切换按钮点开才有，再点一次退出）。
   *
   * 抽屉平时是一张干净的历史列表——复选框与批量工具条只在这个形态里出现；此外这个
   * 形态下**整行就是选择目标**（点标题不再打开会话），不必先瞄准那颗小方框。
   */
  const [multiSelect, setMultiSelect] = useState(false);
  // 垃圾桶的二次确认：首次点击只「武装」该行图标（变红 + 提示），
  // 3 秒内再点才真正删除
  const [armedDelete, setArmedDelete] = useState<string | undefined>(undefined);
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 多选：勾中的会话 id（只由勾选与「对齐当前列表」两处改），以及工具条上那条
  // 二次确认（与行内垃圾桶同一条口径，见 `DELETE_ARM_MS`）
  const [selected, setSelected] = useState<ReadonlySet<string>>(NO_SELECTION);
  const [armedBatch, setArmedBatch] = useState(false);
  const batchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(armTimer.current);
      clearTimeout(batchTimer.current);
    },
    [],
  );
  const texts = useTexts();
  // COMPAT: legacy-session-delete-confirm
  const localDelete = deleteMode === "local";
  const canDelete = deleteMode === "server" || localDelete;
  const deleteTitle = localDelete ? texts.deleteSession : texts.deleteSessionServer;
  // 抽屉一挂上就是开着（App 只在面板为 history 时渲染它）：ESC 归它，关掉自己。
  // 组件卸载即注销，不会留下吞键的空壳（见 `../escapeOwner.ts` 的 `useEscapeLayer`）；
  // 遮罩带全屏层级（`ESC_LAYER.drawer` 压过并列浮层），一次 ESC 只关抽屉本身
  useEscapeLayer(ESC_LAYER.drawer, true, onClose);

  const archived = view === "archived";

  /**
   * 列表来源：有宿主的历史投影就**只**用投影的两份列表（同一范围）；旧宿主没有这个键
   * 才退回顶层 `sessions` / `archivedSessions`。两者不混用——混着用会让范围之外的会话
   * 漏进来，而范围选择器又解释不了它们为什么在。
   */
  const data = useMemo(
    () => historyLists(history, sessions, archivedSessions),
    [history, sessions, archivedSessions],
  );

  // 全文搜索：与本地标题筛选并行。归档切换同时换请求（exclude ↔ only）并换搜索号；
  // 换词 / 断线 / 卸载由 `useHistorySearch` 内部先取消旧号再换新号，迟到旧帧进不来。
  const searchArchived: "exclude" | "only" = archived ? "only" : "exclude";
  const normalizedQuery = normalizeSessionSearchQuery(query);
  const historySearch = useHistorySearch({ query, archived: searchArchived, connected });
  const searchSnapshot = historySearch.snapshot;
  const searchView =
    connected &&
    normalizedQuery !== undefined &&
    searchSnapshot.query === normalizedQuery &&
    searchSnapshot.archived === searchArchived
      ? searchSnapshot.view
      : undefined;
  const searchFailure = historySearchFailure(searchView);
  const awaitingSearch =
    normalizedQuery !== undefined &&
    connected &&
    (searchView === undefined || searchView.status === "loading");
  const sourceLength = (archived ? data.archivedSessions : data.sessions).length;
  const loadMoreVisible =
    normalizedQuery !== undefined &&
    searchView !== undefined &&
    searchView.hasMore &&
    (searchView.status === "ready" || (searchView.status === "loading" && searchView.loadingMore))
      ? searchView
      : undefined;

  /**
   * 抽屉的范围。它以**宿主投影**为准（一份状态，普通与归档共用）：范围只是一次读取，
   * 列表与选中范围必须来自同一帧，界面不自己筛一份平行的列表。用户点选只发意图，
   * 宿主折回或拒绝时选择器跟着投影回到实际范围，不会停在发不出去的值上。
   *
   * 切归档只换列表，不动这份范围；范围选择器也不在视图分支里。
   */
  const scope = history?.scope;
  const scopeOptions = useMemo(
    () =>
      history
        ? historyScopeOptions(history, {
            roots: texts.historyScopeRoots,
            // 没有目录证据时的中性占位：不冒用某个根名，也不默认落到「全部工作区根目录」。
            currentUnknown: texts.historyScope,
          })
        : [],
    [history, texts.historyScope, texts.historyScopeRoots],
  );
  const scopeValue = scope ? historyScopeValue(scope) : "";
  // 宿主可能把路径规范化成另一种拼写（盘符大小写 / 斜杠方向）：不能拿编码后的字节串
  // 直接比，否则同一目录会找不到选项，`<select>` 显示空白。`current` 没有自己的固定
  // 选项：按 `currentCwd` 归到匹配根的选项（根外目录 / 无证据各有自己的显示项）。
  const activeScopeOption =
    history && scope ? activeHistoryScopeOption(history, scopeOptions) : undefined;
  const selectValue = activeScopeOption?.value ?? scopeValue;
  const chooseScope = (value: string) => {
    const next = parseHistoryScopeValue(value);
    if (!next || !history || sameHistoryScope(next, history.scope)) return;
    post({ type: "historyScope", scope: next });
  };

  const { today, earlier } = useMemo(() => {
    const source = archived ? data.archivedSessions : data.sessions;
    const trimmed = normalizedQuery;
    const localMatches = trimmed
      ? source.filter((s) => s.title.toLowerCase().includes(trimmed.toLowerCase()))
      : source;
    // 本地标题命中即刻可见；宿主的正文命中按服务端排序接在后面并按 sessionId 去重。
    // 宿主已按权威范围与归档过滤，界面再按本帧的可见列表兜一层，旧的迟到结果也不会出现。
    const rows: HistorySearchRow[] = trimmed
      ? mergeHistorySearchRows(
          source,
          localMatches,
          searchView?.status === "unavailable" ? [] : (searchView?.items ?? []),
        )
      : source.map((session) => ({ session }));
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayList: HistorySearchRow[] = [];
    const earlierList: HistorySearchRow[] = [];
    for (const row of rows) {
      (row.session.updatedAt >= startOfToday.getTime() ? todayList : earlierList).push(row);
    }
    return { today: todayList, earlier: earlierList };
  }, [archived, data, normalizedQuery, searchView]);

  /**
   * 混合目录时每行的创建目录短名。按**两份投影的并集**算去重：普通与归档里同名的
   * 两个 `app` 也要互相区分（否则同一目录在归档里突然换了写法）。非混合目录不显示。
   */
  const dirLabels = useMemo(
    () =>
      data.projected && data.mixedDirectories
        ? historyDirectoryLabels([...data.sessions, ...data.archivedSessions])
        : undefined,
    [data],
  );

  /**
   * 当前**看得见且可选**的会话：选择集只跟这一份走。
   *
   * 搜索框改可见行、切归档视图换一份列表、归档 / 恢复 / 删除后行消失，都要让选中项
   * 跟着退——留下的那些是看不见却会被批量操作命中的幽灵选择（判据与理由见
   * `../sessionSelection.ts`）。
   */
  const selectableIds = useMemo(
    () =>
      selectableSessionIds(
        [...today, ...earlier].map((row) => row.session),
        currentId,
      ),
    [today, earlier, currentId],
  );
  useEffect(() => {
    setSelected((prev) => pruneSelection(prev, selectableIds));
  }, [selectableIds]);

  const disarmRowDelete = () => {
    clearTimeout(armTimer.current);
    setArmedDelete(undefined);
  };

  // 切换删除方式或列表范围后，即使目标仍可见，也需要重新确认。
  useEffect(() => {
    disarmRowDelete();
    clearTimeout(batchTimer.current);
    setArmedBatch(false);
  }, [deleteMode, view, scopeValue, normalizedQuery]);

  // 目标消失或被锁定后，再次出现时不能沿用上次点击。
  useEffect(() => {
    if (armedDelete !== undefined && !selectableIds.includes(armedDelete)) disarmRowDelete();
  }, [armedDelete, selectableIds]);

  /**
   * 选择集一变，工具条上的二次确认就作废：确认文案里的数量是按当时那一批算的，
   * 换了目标再点一下不该当成「还是那一批」。用户点选与上面那条「对齐当前列表」都走这里
   * （两处各写一次作废就容易漏，漏掉的那条会留下一个指错对象的确认态）。
   */
  useEffect(() => {
    clearTimeout(batchTimer.current);
    setArmedBatch(false);
  }, [selected]);
  const changeSelection = (next: ReadonlySet<string>) => setSelected(next);
  const clearSelection = () => changeSelection(NO_SELECTION);

  const armDelete = (sessionId: string) => {
    setArmedDelete(sessionId);
    clearTimeout(armTimer.current);
    armTimer.current = setTimeout(() => setArmedDelete(undefined), DELETE_ARM_MS);
    // 同一时刻只留一个「待确认」的删除目标：两只手同时武装两处，用户就分不清
    // 再点哪一下删的是哪一批
    clearTimeout(batchTimer.current);
    setArmedBatch(false);
  };

  /**
   * 本帧**看得见且可选**的选中项。批量操作只遍历这一份，不遍历 `selected` 全集：
   * 范围 / 归档视图 / 搜索切换后，选择集里可能还留着本帧画不出来的 id（prune 的
   * effect 要等下一次渲染才跑），拿全集去归档 / 删除会命中用户看不见的行。
   */
  const visibleSelected = selectableIds.filter((sessionId) => selected.has(sessionId));
  const selectedCount = visibleSelected.length;
  const allChecked = allSelected(selected, selectableIds);
  // 对齐选择集的 effect 生效前，也不能把已缩小的选择集当作原来那一批。
  const armed = canDelete && armedBatch && selectedCount > 0 && selectedCount === selected.size;

  const toggleAll = () => {
    changeSelection(toggleAllSelection(selected, selectableIds));
  };

  const archiveSelected = () => {
    for (const sessionId of visibleSelected) post({ type: "archiveSession", sessionId });
    clearSelection();
  };

  const restoreSelected = () => {
    for (const sessionId of visibleSelected) post({ type: "unarchiveSession", sessionId });
    clearSelection();
  };

  const armBatchDelete = () => {
    disarmRowDelete();
    setArmedBatch(true);
    clearTimeout(batchTimer.current);
    batchTimer.current = setTimeout(() => setArmedBatch(false), DELETE_ARM_MS);
  };

  const deleteSelected = () => {
    if (!canDelete || selectedCount === 0) return;
    if (!armed) {
      armBatchDelete();
      return;
    }
    for (const sessionId of visibleSelected) post({ type: "deleteSession", sessionId });
    clearSelection();
  };

  const switchView = () => {
    const next = nextHistoryView(view);
    setView(next);
    writeHistoryViewPreference(next);
    // 两份列表是两套会话，选中项不跟着走（下面的对齐 effect 也会兜住，这里显式清一次，
    // 免得确认态跨视图留下一条字面还对的「再次点击确认删除 N 项」）。多选形态本身留着：
    // 用户切过去多半还要接着挑
    clearSelection();
    // 归档集合可能已变化（workspace/follow 流），切视图时顺手刷新一次
    post({ type: "listSessions" });
  };

  /**
   * 进出多选形态。进出都清一次选择集与确认态：退出时收干净（下次进来是一张干净的
   * 列表），进来时也保证不带着上一次的残留。
   */
  const toggleMultiSelect = () => {
    setMultiSelect(!multiSelect);
    setSelected(NO_SELECTION);
    clearTimeout(batchTimer.current);
    setArmedBatch(false);
    disarmRowDelete();
  };

  const renderGroup = (label: string, items: HistorySearchRow[]) =>
    items.length ? (
      <>
        <div className="session-group">{label}</div>
        {items.map((row) => {
          const session = row.session;
          const hit = row.hit;
          // 已被占用（运行中）或当前正在查看的会话：**不显示归档 / 恢复 / 删除按钮**，
          // 复选框也禁用（宿主对这两种情况一律拒，见 controller 的 `deleteSession`）
          const locked = sessionLocked(session, currentId);
          const rowArmed = canDelete && !locked && armedDelete === session.id;
          // 分支（fork）会话：**和普通会话同级**（用户 2026-09-19 口径，不再缩进）——
          // 它继承源会话的标题，所以靠标题前缀「分支: 」区分，不靠缩进。
          const forked = session.parentSessionId !== undefined;
          // 会话列表还没读到标题时，可用索引带回的标题补上（官方同口径）。
          const title = session.title || hit?.title?.trim() || texts.untitled;
          // 正文摘录只以纯文本片段 + 高亮 mark 渲染，不拼 HTML；标题命中不重复展示摘录。
          const excerpt =
            hit && hit.field !== "title"
              ? highlightedSnippetParts(hit.snippet, hit.highlights, hit.field)
              : undefined;
          // 混合目录的投影才显示创建目录；单一目录列表里每行重复同一个名字是噪音。
          // `cwd` 是创建事实（执行目录切换不改它），完整路径挂在子标题的 title 上。
          const dirLabel = session.cwd ? dirLabels?.get(dirKey(session.cwd)) : undefined;
          return (
            <div
              key={session.id}
              className={`session-item${session.id === currentId ? " is-current" : ""}${
                // 多选形态下勾中的行整行淡染一层：选中的是哪几条不靠那 13 设计像素的小方框
                multiSelect && selected.has(session.id) ? " is-picked" : ""
              }${
                // 运行中，或「离开时它还在生成、回来时已经完毕」：标题显示蓝色（.is-highlight）
                session.running || session.unread ? " is-highlight" : ""
              }`}
            >
              {/* 多选形态：行首一颗复选框。整行本身就是热区（下面那个按钮的 onClick），
                  这颗是**状态指示**——「全选」之后要能一眼看出勾了哪些。包在 label 里，
                  直接点这颗小方框同样算勾选 */}
              {multiSelect ? (
                <label
                  className={`session-item-check${locked ? " is-locked" : ""}`}
                  title={locked ? texts.selectLocked : texts.selectSession(title)}
                >
                  <input
                    type="checkbox"
                    checked={selected.has(session.id)}
                    disabled={locked}
                    // 无障碍名始终报**是哪一条**（禁用的那一行也要说清自己是谁，
                    // 「不可选择」那半句已经在禁用位与 title 里了）
                    aria-label={texts.selectSession(title)}
                    onChange={() => changeSelection(toggleSelection(selected, session.id))}
                  />
                </label>
              ) : null}
              <button
                className="session-item-main"
                onClick={() => {
                  // 多选形态下点行 = 勾选 / 取消勾选（不打开会话，也不关抽屉）：
                  // 这个形态是进来做批量操作的，误触打开一条会话会把刚挑的一半选择带走
                  if (multiSelect) {
                    if (!locked) changeSelection(toggleSelection(selected, session.id));
                    return;
                  }
                  post({ type: "openSession", sessionId: session.id });
                  onClose();
                }}
              >
                {/* 分支标题加「分支:」前缀：它继承源会话的标题，不加前缀会看成
                    同一条重复项（文案在词典里，中英各一份） */}
                <span className="session-item-title">
                  {forked ? texts.forkedTitle(title) : title}
                </span>
                <span className="session-item-sub">
                  {rowArmed ? (
                    <span className="session-item-delete-hint">{texts.deleteSessionConfirm}</span>
                  ) : (
                    <>
                      {dirLabel && session.cwd ? (
                        <>
                          <span className="session-item-dir" title={session.cwd}>
                            {dirLabel}
                          </span>
                          <span className="session-item-sep" aria-hidden="true">
                            {" · "}
                          </span>
                        </>
                      ) : null}
                      {session.running ? `${texts.runningTag} · ` : ""}
                      {formatClock(session.updatedAt)}
                      {session.bookmarked ? (
                        <span
                          className="session-item-bookmark"
                          role="img"
                          title={texts.sessionBookmarked}
                          aria-label={texts.sessionBookmarked}
                        >
                          <IconBookmark size={10} filled />
                        </span>
                      ) : null}
                    </>
                  )}
                </span>
                {excerpt ? (
                  <span className="session-item-snippet">
                    {excerpt.map((part, index) =>
                      part.mark ? (
                        <mark key={index} className="session-item-mark">
                          {part.text}
                        </mark>
                      ) : (
                        part.text
                      ),
                    )}
                  </span>
                ) : null}
              </button>
              <span className="session-item-actions">
                {/* 复制会话 ID：**与 locked 无关**，当前会话与运行中的会话同样要有
                    这颗按钮（用户 2026-10-01 口径），位置固定在归档按钮左边。 */}
                <CopyButton text={session.id} title={texts.copySessionId} />
                {locked ? null : (
                  <>
                    {/* 归档视图里这颗是**恢复**：同一个位置、同一套行为，只把方向反过来
                        （用户 2026-10-15 口径：归档列表复用同一套逻辑） */}
                    <button
                      className="icon-btn"
                      title={archived ? texts.unarchive : texts.archive}
                      onClick={() => {
                        if (archived) post({ type: "unarchiveSession", sessionId: session.id });
                        else post({ type: "archiveSession", sessionId: session.id });
                      }}
                    >
                      {archived ? <IconUnarchive size={13} /> : <IconArchive size={13} />}
                    </button>
                    {canDelete ? (
                      <button
                        className={`icon-btn${rowArmed ? " is-danger" : ""}`}
                        title={rowArmed ? texts.deleteSessionConfirm : deleteTitle}
                        onClick={() => {
                          if (rowArmed) {
                            disarmRowDelete();
                            post({ type: "deleteSession", sessionId: session.id });
                          } else {
                            armDelete(session.id);
                          }
                        }}
                      >
                        <IconTrash size={13} />
                      </button>
                    ) : null}
                  </>
                )}
              </span>
            </div>
          );
        })}
      </>
    ) : null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="drawer">
        <div className="drawer-head">
          <span>{archived ? texts.archiveList : texts.history}</span>
          <span className="spacer" style={{ flex: 1 }} />
          {/* 多选形态开关（用户 2026-10-15 口径：在归档切换按钮**左边**，与它同一套
              切换制——点一下进多选，再点一下退出）。进出都会清掉选择集与确认态 */}
          <button
            className={`icon-btn${multiSelect ? " is-active" : ""}`}
            title={multiSelect ? texts.multiSelectExit : texts.multiSelect}
            aria-pressed={multiSelect}
            onClick={toggleMultiSelect}
          >
            <IconMultiSelect size={14} />
          </button>
          <button
            className={`icon-btn${archived ? " is-active" : ""}`}
            title={texts.archiveList}
            aria-pressed={archived}
            onClick={switchView}
          >
            <IconArchive size={14} />
          </button>
          <button
            className="icon-btn"
            title={texts.newChat}
            onClick={() => {
              post({ type: "newSession" });
              onClose();
            }}
          >
            <IconPlus size={14} />
          </button>
          <button className="icon-btn" title={texts.cancel} onClick={onClose}>
            <IconClose size={14} />
          </button>
        </div>
        <label className="drawer-search-box">
          <IconSearch size={13} />
          <input
            className="drawer-search"
            placeholder={texts.searchSessions}
            value={query}
            onChange={(event) => setQuery(clampSessionSearchQuery(event.target.value))}
          />
        </label>
        {/* 范围选择器**独立于归档切换**：普通列表与归档列表共用这一份范围，切归档不重置。
            它放在列表之外，所以当前范围没有结果时仍然看得见——那正是要换范围的时候。 */}
        {scopeOptions.length > 0 ? (
          <div className="drawer-scope">
            <select
              aria-label={texts.historyScope}
              className="drawer-scope-select"
              value={selectValue}
              title={activeScopeOption?.title ?? activeScopeOption?.label ?? texts.historyScope}
              onChange={(event) => chooseScope(event.target.value)}
            >
              {scopeOptions.map((option) => (
                <option key={option.value} value={option.value} title={option.title}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {searchFailure ? (
          <div className="drawer-search-notice" role="alert">
            <span>{searchFailure === "request" ? texts.searchTitleOnlyError : texts.searchIndexFailed}</span>
            <button className="btn btn-ghost drawer-search-retry" onClick={historySearch.retry}>
              {texts.searchRetry}
            </button>
          </div>
        ) : null}
        <div className="drawer-body">
          {today.length > 0 || earlier.length > 0 ? (
            <>
              {renderGroup(texts.today, today)}
              {renderGroup(texts.earlier, earlier)}
            </>
          ) : awaitingSearch || searchFailure ? null : (
            <div className="popover-empty">
              {sourceLength > 0 && normalizedQuery !== undefined
                ? loadMoreVisible ? texts.searchMoreHint : texts.searchNoMatches
                : view === "sessions"
                  ? data.projected ? texts.noScopedSessions : texts.noSessions
                  : texts.noArchivedSessions}
            </div>
          )}
          {loadMoreVisible ? (
            <button
              className="history-more drawer-search-more"
              disabled={loadMoreVisible.loadingMore}
              onClick={historySearch.more}
            >
              {loadMoreVisible.loadingMore ? texts.searchLoadingMore : texts.searchMore}
            </button>
          ) : null}
        </div>
        {/* 批量工具条：**只在多选形态里出现**（平时抽屉就是一张干净的历史列表）。
            没有选中项时两颗动作按钮禁用；归档视图里那一颗是**恢复**，删除两边一致
            （都要二次点击确认）。二次确认期间「全选」让位——那几秒里能做的就是确认或
            改选择（改选择即自动作废确认），把位置留给确认文案，否则窄侧栏下它会先被截断。 */}
        {multiSelect ? (
          <div className="drawer-batch">
            {armed ? null : (
              <button
                className="btn btn-ghost drawer-batch-all"
                title={allChecked ? texts.selectNone : texts.selectAll}
                disabled={selectableIds.length === 0}
                onClick={toggleAll}
              >
                {allChecked ? texts.selectNone : texts.selectAll}
              </button>
            )}
            {selectedCount > 0 || armed ? (
              <span
                className={`drawer-batch-count${armed ? " is-danger" : ""}`}
                aria-live="polite"
              >
                {armed
                  ? texts.deleteSelectedConfirm(selectedCount)
                  : texts.selectedCount(selectedCount)}
              </span>
            ) : null}
            <span className="spacer" style={{ flex: 1 }} />
            <button
              className="btn drawer-batch-action"
              title={archived ? texts.unarchive : texts.archive}
              disabled={selectedCount === 0}
              onClick={archived ? restoreSelected : archiveSelected}
            >
              {archived ? texts.batchUnarchive : texts.batchArchive}
            </button>
            {canDelete ? (
              <button
                className={`btn drawer-batch-action drawer-batch-delete${armed ? " is-danger" : ""}`}
                title={armed ? texts.deleteSelectedConfirm(selectedCount) : deleteTitle}
                disabled={selectedCount === 0}
                onClick={deleteSelected}
              >
                {texts.batchDelete}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
