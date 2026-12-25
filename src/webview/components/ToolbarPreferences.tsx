import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { FileOpenPreference, FileOpenPreferenceAction } from "../../shared/fileOpen";
import type {
  ToolbarOptionId,
  ToolbarPreference,
  ToolbarPreferenceAction,
} from "../../shared/toolbarPreference";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { IconChevronDown, IconClose } from "../icons";
import { useTexts } from "../texts";
import { FilePreferences } from "./FilePreferences";

interface ToolbarPreferencesProps {
  preference: ToolbarPreference;
  onChange: (action: ToolbarPreferenceAction) => void;
  filePreference: FileOpenPreference;
  onFileChange: (action: FileOpenPreferenceAction) => void;
  onClose: () => void;
}

type RowAction = "up" | "down" | "hide" | "enable";
type PreferencesTab = "toolbar" | "file";
interface RowFocus {
  id: ToolbarOptionId;
  action: RowAction;
}

/** 特殊配置页签偏好的落盘键。 */
const PREFERENCES_TAB_STORAGE_KEY = "dsh.specialPreferences.tab";

/** 读上次选中的页签：没存过、无法识别或存储不可用时都回到工具栏页签。 */
function readPreferencesTab(): PreferencesTab {
  try {
    return window.localStorage.getItem(PREFERENCES_TAB_STORAGE_KEY) === "file" ? "file" : "toolbar";
  } catch {
    return "toolbar";
  }
}

/** 写上次选中的页签（写失败就算了，偏好不是功能）。 */
function writePreferencesTab(tab: PreferencesTab): void {
  try {
    window.localStorage.setItem(PREFERENCES_TAB_STORAGE_KEY, tab);
  } catch {
    // 存储不可用时只在本次打开期间保留当前页签。
  }
}

/** 只呈现宿主的权威顺序；上/下移动的是保留优先级，不是工具栏上的位置。 */
export function ToolbarPreferences({
  preference,
  onChange,
  filePreference,
  onFileChange,
  onClose,
}: ToolbarPreferencesProps) {
  const texts = useTexts();
  const titleId = useId();
  const toolbarTabId = useId();
  const fileTabId = useId();
  const toolbarPanelId = useId();
  const filePanelId = useId();
  const introId = useId();
  const enabledId = useId();
  const hiddenId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const toolbarTabRef = useRef<HTMLButtonElement>(null);
  const fileTabRef = useRef<HTMLButtonElement>(null);
  const rowFocus = useRef<RowFocus | null>(null);
  const [tab, setTab] = useState<PreferencesTab>(readPreferencesTab);

  useEscapeLayer(ESC_LAYER.modal, true, onClose);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // showModal 自带背景隔离和 Tab 作用域；close 将焦点交还给打开前的控件。
    dialog.showModal();
    closeRef.current?.focus();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const previous = rowFocus.current;
    if (!dialog || !previous || tab !== "toolbar") return;
    const focused = dialog.ownerDocument.activeElement;
    if (focused && focused !== dialog && dialog.contains(focused) && !focused.matches(":disabled")) return;

    // 宿主回帧后 React 可能移动或重建这一行；进另一组则改聚焦反向操作。
    // 同组移动到首/尾时原方向禁用，保留同一行并聚焦可用的另一个操作。
    const fallback: Record<RowAction, RowAction> = { up: "down", down: "up", hide: "enable", enable: "hide" };
    const row = dialog.querySelector(`[data-toolbar-option="${previous.id}"]`);
    const button = (action: RowAction) => row?.querySelector<HTMLButtonElement>(`[data-action="${action}"]:enabled`);
    (button(previous.action) ?? button(fallback[previous.action]) ?? button("hide") ?? button("enable") ?? closeRef.current)?.focus();
  }, [preference, tab]);

  function selectTab(next: PreferencesTab, focus: boolean): void {
    setTab(next);
    if (next !== tab) writePreferencesTab(next);
    if (focus) (next === "toolbar" ? toolbarTabRef : fileTabRef).current?.focus();
  }

  function tabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    let next: PreferencesTab | undefined;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      next = tab === "toolbar" ? "file" : "toolbar";
    } else if (event.key === "Home") {
      next = "toolbar";
    } else if (event.key === "End") {
      next = "file";
    }
    if (next === undefined) return;
    event.preventDefault();
    selectTab(next, true);
  }

  const labels: Record<ToolbarOptionId, string> = {
    "effort:full": texts.toolbarPreferencesEffort,
    "attach:full": texts.toolbarPreferencesAttach,
    "tps:full": texts.toolbarPreferencesSpeed,
    "permission:label": texts.toolbarPreferencesPermission,
    "preset:full": texts.toolbarPreferencesPreset,
    "context:text": texts.toolbarPreferencesContext,
    "model:provider": texts.toolbarPreferencesProvider,
    "cache:full": texts.ctxDetailCached,
    "tokens:full": texts.toolbarTokensLabel,
  };

  function actionButton(id: ToolbarOptionId, action: RowAction, label: string, content: ReactNode, disabled = false) {
    const move = action === "up" || action === "down";
    return (
      <button
        type="button"
        className={move ? "toolbar-preferences-button is-icon" : "toolbar-preferences-button"}
        data-action={action}
        disabled={disabled}
        aria-label={label}
        title={label}
        onFocus={() => { rowFocus.current = { id, action }; }}
        onClick={() => {
          rowFocus.current = { id, action };
          onChange(move ? { type: "move", id, direction: action } : { type: action, id });
        }}
      >
        {content}
      </button>
    );
  }

  return (
    <dialog
      ref={dialogRef}
      className="toolbar-preferences"
      aria-labelledby={titleId}
      aria-describedby={tab === "toolbar" ? introId : undefined}
      onFocusCapture={() => { rowFocus.current = null; }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <header className="toolbar-preferences-header">
        <h2 id={titleId}>{texts.specialPreferencesTitle}</h2>
        <button
          ref={closeRef}
          type="button"
          className="toolbar-preferences-button is-icon"
          onClick={onClose}
          aria-label={texts.close}
          title={texts.close}
        >
          <IconClose />
        </button>
      </header>
      <div className="special-preferences-tabs" role="tablist" aria-labelledby={titleId}>
        <button
          ref={toolbarTabRef}
          id={toolbarTabId}
          type="button"
          role="tab"
          className="special-preferences-tab"
          aria-selected={tab === "toolbar"}
          aria-controls={toolbarPanelId}
          tabIndex={tab === "toolbar" ? 0 : -1}
          onClick={() => selectTab("toolbar", false)}
          onKeyDown={tabKeyDown}
        >
          {texts.toolbarPreferencesTitle}
        </button>
        <button
          ref={fileTabRef}
          id={fileTabId}
          type="button"
          role="tab"
          className="special-preferences-tab"
          aria-selected={tab === "file"}
          aria-controls={filePanelId}
          tabIndex={tab === "file" ? 0 : -1}
          onClick={() => selectTab("file", false)}
          onKeyDown={tabKeyDown}
        >
          {texts.filePreferencesTitle}
        </button>
      </div>
      <div
        id={toolbarPanelId}
        className="special-preferences-panel"
        role="tabpanel"
        aria-labelledby={toolbarTabId}
        hidden={tab !== "toolbar"}
      >
        <div className="toolbar-preferences-body">
          <p id={introId}>{texts.toolbarPreferencesIntro}</p>
          <section aria-labelledby={enabledId}>
            <h3 id={enabledId}>{texts.toolbarPreferencesEnabled}</h3>
            {preference.enabled.length > 0 ? (
              <ol className="toolbar-preferences-list">
                {preference.enabled.map((id, index) => (
                  <li key={id} data-toolbar-option={id}>
                    <div className="toolbar-preferences-row">
                      <span>{labels[id]}</span>
                      <div className="toolbar-preferences-actions">
                        {actionButton(
                          id, "up", texts.toolbarPreferencesMoveUp(labels[id]),
                          <IconChevronDown className="toolbar-preferences-up" />, index === 0,
                        )}
                        {actionButton(
                          id, "down", texts.toolbarPreferencesMoveDown(labels[id]),
                          <IconChevronDown />, index === preference.enabled.length - 1,
                        )}
                        {actionButton(id, "hide", texts.toolbarPreferencesHideItem(labels[id]), texts.toolbarPreferencesHide)}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            ) : <p>{texts.toolbarPreferencesNoneEnabled}</p>}
          </section>
          <section aria-labelledby={hiddenId}>
            <h3 id={hiddenId}>{texts.toolbarPreferencesHidden}</h3>
            {preference.hidden.length > 0 ? (
              <ul className="toolbar-preferences-list">
                {preference.hidden.map((id) => (
                  <li key={id} data-toolbar-option={id}>
                    <div className="toolbar-preferences-row">
                      <span>{labels[id]}</span>
                      {actionButton(id, "enable", texts.toolbarPreferencesEnableItem(labels[id]), texts.toolbarPreferencesEnable)}
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p>{texts.toolbarPreferencesNoneHidden}</p>}
          </section>
        </div>
        <footer className="toolbar-preferences-footer">
          <button
            type="button"
            className="toolbar-preferences-button"
            data-reset="toolbar"
            onClick={() => onChange({ type: "reset" })}
          >
            {texts.toolbarPreferencesReset}
          </button>
        </footer>
      </div>
      <div
        id={filePanelId}
        className="special-preferences-panel"
        role="tabpanel"
        aria-labelledby={fileTabId}
        hidden={tab !== "file"}
      >
        <div className="toolbar-preferences-body">
          <FilePreferences preference={filePreference} onChange={onFileChange} />
        </div>
        <footer className="toolbar-preferences-footer">
          <button
            type="button"
            className="toolbar-preferences-button"
            data-reset="file"
            onClick={() => onFileChange({ type: "reset" })}
          >
            {texts.filePreferencesReset}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
