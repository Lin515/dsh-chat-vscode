import { useId } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { consumeEscape } from "../escapeOwner";
import {
  IconAlert,
  IconChevronLeft,
  IconClose,
  IconExternal,
  IconFolder,
  IconMore,
  IconPlus,
  IconTrash,
} from "../icons";
import { useTexts } from "../texts";
import {
  isVscodeRootFolder,
  isWorkspaceFolderUnavailable,
  normalizeWorkspacePath,
} from "../workspaceEditor";
import { CopyButton } from "./CopyButton";
import type { WorkspacePanelPort } from "./useWorkspacePanel";

/** 工作区管理抽屉的编辑视图：名称、目录列表 / 菜单、根目录导入、保存栏与放弃确认。 */
export function WorkspaceEditorView({ port }: { port: WorkspacePanelPort }) {
  const texts = useTexts();
  const nameId = useId();
  const { state, refs, actions } = port;
  const { base, draft, saving, busy, local, mode, foldersReady } = state;

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      if (event.nativeEvent.isComposing) return;
      consumeEscape(event);
      actions.setOpenMenuKey(null);
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const items = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        ".ws-menu-item:not(:disabled)",
      ),
    ];
    if (items.length === 0) return;
    const active = document.activeElement as HTMLButtonElement | null;
    const at = active ? items.indexOf(active) : -1;
    let next = 0;
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
    else if (event.key === "ArrowUp") next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
  };

  return (
    <>
      <div className="drawer-head ws-head">
        {mode === "single" ? null : (
          <button
            type="button"
            className="icon-btn"
            title={texts.workspaceBack}
            aria-label={texts.workspaceBack}
            disabled={saving}
            onClick={actions.requestBack}
          >
            <IconChevronLeft size={14} />
          </button>
        )}
        <span className="ws-head-title">
          {base ? texts.workspaceEditTitle : texts.workspaceCreateTitle}
        </span>
        <span className="ws-spacer" />
        <button
          type="button"
          className="icon-btn"
          title={texts.close}
          aria-label={texts.close}
          disabled={saving}
          onClick={actions.requestClose}
        >
          <IconClose size={14} />
        </button>
      </div>
      <div className="drawer-body ws-body ws-edit-body">
        <div className="ws-field">
          <label className="ws-field-label" htmlFor={nameId}>
            {texts.workspaceName}
          </label>
          <input
            id={nameId}
            ref={refs.nameRef}
            className={`ws-input${state.titleValid ? "" : " is-invalid"}`}
            type="text"
            value={draft.title}
            placeholder={texts.workspaceNamePlaceholder}
            disabled={saving}
            aria-invalid={state.titleValid ? undefined : true}
            onChange={(event) =>
              actions.changeDraft((previous) => ({ ...previous, title: event.target.value }))
            }
          />
          {!state.titleValid ? (
            <div className="ws-field-error">{texts.workspaceNameRequired}</div>
          ) : null}
        </div>
        <div className="ws-section">
          <div className="ws-section-head">
            <span className="ws-section-title">{texts.workspaceFolders}</span>
            {draft.folders.length > 1 ? (
              <span className="ws-section-meta">
                {texts.workspaceAdditionalCount(draft.folders.length - 1)}
              </span>
            ) : null}
          </div>
          {draft.folders.length === 0 ? (
            <p className="ws-empty-folders">{texts.workspaceNoFolders}</p>
          ) : (
            <ul className="ws-folders" aria-label={texts.workspaceFoldersListLabel}>
              {draft.folders.map((path, index) => {
                const main = index === 0;
                const pathKey = normalizeWorkspacePath(path);
                const isUnavailable = isWorkspaceFolderUnavailable(state.unavailableNow, path);
                const addsVscodeRoot = state.vscodeRoots.some(
                  (root) => normalizeWorkspacePath(root) === pathKey,
                );
                const isVscodeRoot = isVscodeRootFolder(path, state.vscodeRootPaths);
                const menuOpen = state.openMenuKey === pathKey;
                return (
                  <li
                    key={pathKey}
                    className={`ws-folder${main ? " is-main" : ""}${isUnavailable ? " is-unavailable" : ""}`}
                  >
                    <div className="ws-folder-row">
                      <div className="ws-folder-main">
                        <div className="ws-folder-tags">
                          {main ? (
                            <span className="ws-tag is-main">{texts.workspaceMainFolder}</span>
                          ) : null}
                          {addsVscodeRoot ? (
                            <span className="ws-tag is-vscode">{texts.workspaceVscodePending}</span>
                          ) : null}
                          {isUnavailable ? (
                            <span
                              className="ws-tag is-warning"
                              title={texts.workspaceFolderUnavailableHint}
                            >
                              <IconAlert size={11} />
                              {texts.workspaceUnavailable}
                            </span>
                          ) : null}
                        </div>
                        <span className="ws-folder-path" title={path}>
                          {path}
                        </span>
                      </div>
                      {!isVscodeRoot && !addsVscodeRoot ? (
                        <button
                          type="button"
                          className="icon-btn ws-folder-vscode-btn"
                          title={
                            !local
                              ? texts.workspaceLocalDisabled
                              : isUnavailable
                                ? texts.workspaceFolderUnavailableHint
                                : texts.workspaceAddVscodeRoot(path)
                          }
                          aria-label={texts.workspaceAddVscodeRoot(path)}
                          disabled={
                            !local ||
                            busy ||
                            saving ||
                            !foldersReady ||
                            isUnavailable ||
                            state.vscodeRootUpdating
                          }
                          onClick={() => actions.addFolderToVscode(path)}
                        >
                          <IconPlus size={12} />
                        </button>
                      ) : null}
                      <CopyButton text={path} title={texts.workspaceCopyPath} />
                      <button
                        ref={(node) => {
                          const map = refs.menuTriggers.current;
                          if (node) map.set(pathKey, node);
                          else map.delete(pathKey);
                        }}
                        type="button"
                        className={`icon-btn ws-folder-menu-btn${menuOpen ? " is-active" : ""}`}
                        data-ws-menu-trigger=""
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-label={texts.workspaceFolderActions(path)}
                        title={texts.workspaceFolderActions(path)}
                        disabled={saving}
                        onClick={() =>
                          actions.setOpenMenuKey((current) =>
                            current === pathKey ? null : pathKey,
                          )
                        }
                      >
                        <IconMore size={14} />
                      </button>
                    </div>
                    {menuOpen ? (
                      <div
                        ref={refs.menuPanelRef}
                        className="ws-folder-menu"
                        role="menu"
                        aria-label={texts.workspaceFolderActions(path)}
                        onKeyDown={onMenuKeyDown}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          className="ws-menu-item"
                          disabled={main || isUnavailable || !foldersReady || saving}
                          onClick={() => actions.setMain(path)}
                        >
                          <IconFolder size={12} />
                          <span>{texts.workspaceSetMain}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="ws-menu-item"
                          disabled={!local || busy || saving}
                          title={!local ? texts.workspaceLocalDisabled : undefined}
                          onClick={() => actions.revealPath(path)}
                        >
                          <IconExternal size={12} />
                          <span>{texts.workspaceReveal}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="ws-menu-item is-danger"
                          disabled={draft.folders.length <= 1 || !foldersReady || saving}
                          onClick={() => actions.removeFolderAt(path)}
                        >
                          <IconTrash size={12} />
                          <span>{texts.remove}</span>
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {!foldersReady ? (
            <p className="ws-note" role="status">
              {texts.workspaceFoldersPending}
            </p>
          ) : null}
          {busy && !saving ? (
            <p className="ws-note" role="status">
              {state.pendingKind === "check"
                ? texts.workspaceChecking
                : texts.workspaceWorking}
            </p>
          ) : null}
          <button
            ref={refs.addRef}
            type="button"
            className="ws-add-folder"
            title={!local ? texts.workspaceLocalDisabled : undefined}
            disabled={!local || busy || saving || !foldersReady}
            onClick={actions.pickFolder}
          >
            <IconPlus size={12} />
            <span>{texts.workspaceAddFolder}</span>
          </button>
          {!local ? <p className="ws-note">{texts.workspaceRemoteNote}</p> : null}
          {local && foldersReady && state.remainingRoots.length > 0 ? (
            <div className="ws-roots">
              <div className="ws-roots-head">
                <span className="ws-roots-title">{texts.workspaceRootsToAdd}</span>
                <button
                  type="button"
                  className="ws-link-btn"
                  disabled={saving}
                  onClick={actions.addAllRoots}
                >
                  {texts.workspaceAddAll}
                </button>
              </div>
              <ul className="ws-root-list">
                {state.remainingRoots.map((root) => (
                  <li key={normalizeWorkspacePath(root.path)} className="ws-root-row">
                    <div className="ws-root-info">
                      <span className="ws-root-name">{root.name || root.path}</span>
                      <span className="ws-root-path" title={root.path}>
                        {root.path}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      title={texts.workspaceAddRoot(root.path)}
                      aria-label={texts.workspaceAddRoot(root.path)}
                      disabled={saving}
                      onClick={() => actions.addFoldersFromPaths([root.path])}
                    >
                      <IconPlus size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <p className="ws-effect-note">{texts.workspaceEffectNote}</p>
      </div>
      <div className="ws-edit-footer">
        {state.problemText ? (
          <div className="ws-problem" role="alert">
            <span className="ws-problem-text">{state.problemText}</span>
            {state.canReload ? (
              <button type="button" className="ws-link-btn" onClick={actions.requestReload}>
                {texts.workspaceReload}
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="ws-edit-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={saving}
            onClick={actions.requestCancel}
          >
            {texts.cancel}
          </button>
          <button
            type="button"
            className="btn btn-primary ws-save-btn"
            disabled={!state.canSave}
            onClick={actions.save}
          >
            {saving ? texts.workspaceSaving : texts.workspaceSave}
          </button>
        </div>
      </div>
      {state.discardIntent !== null ? (
        <div className="ws-confirm-layer">
          <div
            className="ws-confirm-card"
            role="alertdialog"
            aria-modal="true"
            aria-label={texts.workspaceDiscardTitle}
          >
            <div className="ws-confirm-title">{texts.workspaceDiscardTitle}</div>
            <p className="ws-confirm-body">{texts.workspaceDiscardBody}</p>
            <div className="ws-confirm-actions">
              <button
                ref={refs.stayRef}
                type="button"
                className="btn btn-primary"
                onClick={actions.stayEditing}
              >
                {texts.workspaceDiscardStay}
              </button>
              <button
                type="button"
                className="btn btn-ghost ws-danger-btn"
                onClick={actions.confirmDiscard}
              >
                {texts.workspaceDiscardConfirm}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
