import type { ManagedWorkspace } from "../../shared/workspaceManagement";
import { IconClose, IconPlus, IconSearch } from "../icons";
import { useTexts } from "../texts";
import { normalizeWorkspacePath, workspaceFolderCount } from "../workspaceEditor";
import type { WorkspacePanelPort } from "./useWorkspacePanel";

/** 工作区管理抽屉的列表视图：搜索、已注册工作区行与未注册根目录。 */
export function WorkspaceListView({ port }: { port: WorkspacePanelPort }) {
  const texts = useTexts();
  const { state, refs, actions } = port;
  const currentId = state.management?.currentId;
  const isCurrent = (item: ManagedWorkspace): boolean =>
    currentId !== undefined && currentId === item.workspaceId;

  return (
    <>
      <div className="drawer-head ws-head">
        <span className="ws-head-title">{texts.workspaceManage}</span>
        <span className="ws-spacer" />
        <button
          type="button"
          className="icon-btn"
          title={state.local ? texts.workspaceNew : texts.workspaceNewDisabled}
          aria-label={texts.workspaceNew}
          disabled={!state.local}
          onClick={actions.openListCreate}
        >
          <IconPlus size={14} />
        </button>
        <button
          type="button"
          className="icon-btn"
          title={texts.close}
          aria-label={texts.close}
          onClick={actions.requestClose}
        >
          <IconClose size={14} />
        </button>
      </div>
      <label className="drawer-search-box ws-search">
        <IconSearch size={13} />
        <input
          ref={refs.searchRef}
          className="drawer-search"
          value={state.query}
          placeholder={texts.workspaceSearchPlaceholder}
          aria-label={texts.workspaceSearchPlaceholder}
          onChange={(event) => actions.setQuery(event.target.value)}
        />
      </label>
      <div
        className="drawer-body ws-body"
        role="region"
        aria-label={texts.workspaceListLabel}
      >
        {state.listNotice === "missing" ? (
          <div className="ws-notice" role="status">
            {texts.workspaceItemMissing}
          </div>
        ) : null}
        {!state.local ? <p className="ws-note ws-list-note">{texts.workspaceRemoteNote}</p> : null}
        {state.rows.length === 0 ? (
          <div className="popover-empty">{state.emptyText}</div>
        ) : (
          <ul className="ws-list">
            {state.rows.map((row) =>
              row.kind === "workspace" ? (
                <li
                  key={`workspace:${row.workspace.workspaceId}`}
                  className={`ws-row${isCurrent(row.workspace) ? " is-current" : ""}`}
                >
                  <button
                    type="button"
                    className="ws-row-main"
                    aria-current={isCurrent(row.workspace) ? "true" : undefined}
                    onClick={() => actions.openEditor(row.workspace, "list")}
                  >
                    <span className="ws-row-title-line">
                      <span className="ws-row-title">
                        {row.workspace.title || texts.untitled}
                      </span>
                      {isCurrent(row.workspace) ? (
                        <span className="ws-tag is-current">{texts.workspaceCurrentTag}</span>
                      ) : null}
                    </span>
                    <span className="ws-row-path" title={row.workspace.path}>
                      {row.workspace.path}
                    </span>
                    {row.showId ? (
                      <span className="ws-row-path" title={row.workspace.workspaceId}>
                        {row.workspace.workspaceId}
                      </span>
                    ) : null}
                    <span className="ws-row-meta">
                      <span>{texts.workspaceFolderCount(workspaceFolderCount(row.workspace))}</span>
                      <span aria-hidden="true">{" · "}</span>
                      <span>{texts.workspaceSessionCount(row.workspace.sessionCount)}</span>
                    </span>
                  </button>
                </li>
              ) : (
                <li
                  key={`root:${normalizeWorkspacePath(row.path)}`}
                  className="ws-row ws-row-unregistered"
                >
                  <button
                    type="button"
                    className="ws-row-main"
                    onClick={() =>
                      actions.openCreate({
                        title: row.name || row.path,
                        folders: [row.path],
                      })
                    }
                  >
                    <span className="ws-row-title-line">
                      <span className="ws-row-title">{row.name || row.path}</span>
                      <span className="ws-tag">{texts.workspaceUnregistered}</span>
                    </span>
                    <span className="ws-row-path" title={row.path}>
                      {row.path}
                    </span>
                    <span className="ws-row-meta ws-root-action">
                      <IconPlus size={11} />
                      {texts.workspaceAddAsWorkspace}
                    </span>
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </>
  );
}
