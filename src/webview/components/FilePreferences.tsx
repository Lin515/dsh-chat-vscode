import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  normalizeFileExtension,
  type FileOpenChoice,
  type FileOpenPreference,
  type FileOpenPreferenceAction,
} from "../../shared/fileOpen";
import { IconTrash } from "../icons";
import { useTexts } from "../texts";

interface FilePreferencesProps {
  preference: FileOpenPreference;
  onChange: (action: FileOpenPreferenceAction) => void;
}

type AddError = { kind: "invalid" } | { kind: "duplicate"; extension: string };

/**
 * 特殊配置的「文件打开方式」页签。
 *
 * 顶部是普通单击直接打开文件的入口是否默认打开本机原件的开关，下面按宿主下发的启用类型
 * 逐项选择打开方式。只镜像宿主下发的权威偏好：启用的扩展名、已记住的方式、当前环境可用
 * 的方式与开关状态。所有改开关 / 增删 / 改方式 / 重置都只经 `onChange` 发出动作，不在
 * 本地先改；未记住即「每次询问」，已记住但当前不可用的方式保留显示并由宿主按询问处理。
 */
export function FilePreferences({ preference, onChange }: FilePreferencesProps) {
  const texts = useTexts();
  const addTitleId = useId();
  const listTitleId = useId();
  const errorId = useId();
  const openingDescriptionId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingAdd = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<AddError | null>(null);
  const [query, setQuery] = useState("");
  const filterTerm = query.trim().toLowerCase().replace(/^\.+/, "");
  const visibleExtensions =
    filterTerm === ""
      ? preference.extensions
      : preference.extensions.filter((extension) => extension.includes(filterTerm));

  const choiceLabels: Record<FileOpenChoice, string> = {
    vscode: texts.fileOpenChoiceVsCode,
    vscodeReal: texts.fileOpenChoiceVsCodeReal,
    externalDefault: texts.fileOpenChoiceExternalDefault,
    externalOther: texts.fileOpenChoiceExternalOther,
  };
  const errorText =
    error === null
      ? undefined
      : error.kind === "invalid"
        ? texts.filePreferencesInvalid
        : texts.filePreferencesDuplicate(error.extension);

  // 宿主回帧把新类型加入清单后，把它滚进可见区（列表很长时用户仍看得到刚加的行）。
  useLayoutEffect(() => {
    const extension = pendingAdd.current;
    if (extension === null || !preference.extensions.includes(extension)) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-file-extension="${extension}"]`);
    // 当前筛选隐藏了刚加的行：清空筛选，下一次渲染再交接焦点。
    if (!row) {
      if (query !== "") setQuery("");
      return;
    }
    pendingAdd.current = null;
    // 焦点还在添加表单时跟到新行，避免键盘操作留在已滚出视口的输入框。
    if (inputRef.current?.form?.contains(document.activeElement)) {
      row.querySelector("select")?.focus({ preventScroll: true });
    }
    row.scrollIntoView?.({ block: "nearest" });
  }, [preference, query]);

  function submitAdd(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const extension = normalizeFileExtension(draft);
    if (extension === undefined) {
      setError({ kind: "invalid" });
      inputRef.current?.focus();
      return;
    }
    if (preference.extensions.includes(extension)) {
      setError({ kind: "duplicate", extension });
      inputRef.current?.focus();
      return;
    }
    pendingAdd.current = extension;
    setError(null);
    setDraft("");
    onChange({ type: "add", extension });
  }

  function changeChoice(extension: string, value: string): void {
    if (value === "ask") {
      if (preference.choices[extension] !== undefined) {
        onChange({ type: "set", extension, choice: "ask" });
      }
      return;
    }
    const choice = preference.available.find((candidate) => candidate === value);
    if (choice !== undefined) onChange({ type: "set", extension, choice });
  }

  return (
    <>
      <section className="file-preferences-opening">
        <label className="file-preferences-opening-label">
          <input
            type="checkbox"
            data-file-opening-toggle=""
            checked={preference.openRealFileOnClick}
            aria-describedby={openingDescriptionId}
            onChange={(event) => {
              onChange({ type: "setOpenRealFileOnClick", value: event.target.checked });
            }}
          />
          <span>{texts.filePreferencesOpenRealLabel}</span>
        </label>
        <p id={openingDescriptionId} className="file-preferences-opening-description">
          {texts.filePreferencesOpenRealDescription}
        </p>
      </section>
      <p className="file-preferences-intro">{texts.filePreferencesIntro}</p>
      <section aria-labelledby={addTitleId}>
        <h3 id={addTitleId}>{texts.filePreferencesAddLabel}</h3>
        <form className="file-preferences-add" onSubmit={submitAdd} noValidate>
          <input
            ref={inputRef}
            type="text"
            className="file-preferences-input"
            value={draft}
            placeholder={texts.filePreferencesAddPlaceholder}
            aria-label={texts.filePreferencesAddLabel}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? undefined : errorId}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error !== null) setError(null);
            }}
          />
          <button type="submit" className="toolbar-preferences-button">
            {texts.filePreferencesAdd}
          </button>
        </form>
        {errorText !== undefined && (
          <p id={errorId} className="file-preferences-error" role="alert">
            {errorText}
          </p>
        )}
      </section>
      <section aria-labelledby={listTitleId}>
        <div className="file-preferences-list-header">
          <h3 id={listTitleId}>{texts.filePreferencesListTitle}</h3>
          <input
            type="text"
            className="file-preferences-filter"
            value={query}
            placeholder={texts.filePreferencesFilter}
            aria-label={texts.filePreferencesFilter}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); }}
          />
        </div>
        {preference.extensions.length === 0 ? (
          <p className="file-preferences-empty">{texts.filePreferencesNone}</p>
        ) : visibleExtensions.length === 0 ? (
          <p className="file-preferences-empty file-preferences-filter-empty">
            {texts.filePreferencesFilterNoMatch}
          </p>
        ) : (
          <ul ref={listRef} className="file-preferences-list">
            {visibleExtensions.map((extension) => {
              const remembered = preference.choices[extension];
              const supported = remembered !== undefined && preference.available.includes(remembered);
              const status = remembered === undefined ? "ask" : supported ? "saved" : "unavailable";
              const value = remembered ?? "ask";
              return (
                <li key={extension} data-file-extension={extension} data-file-status={status}>
                  <div className="file-preference-row">
                    <span className="file-preference-extension" title={extension}>{extension}</span>
                    <div className="file-preference-actions">
                      <select
                        className="file-preference-select"
                        value={value}
                        aria-label={texts.filePreferencesChoiceFor(extension)}
                        title={remembered === undefined ? texts.filePreferencesAsk : choiceLabels[remembered]}
                        onChange={(event) => changeChoice(extension, event.target.value)}
                      >
                        <option value="ask">{texts.filePreferencesAsk}</option>
                        {preference.available.map((choice) => (
                          <option key={choice} value={choice}>{choiceLabels[choice]}</option>
                        ))}
                        {remembered !== undefined && !supported ? (
                          <option value={remembered} disabled>
                            {texts.filePreferencesUnavailableOption(choiceLabels[remembered])}
                          </option>
                        ) : null}
                      </select>
                      <button
                        type="button"
                        className="toolbar-preferences-button is-icon"
                        aria-label={texts.filePreferencesRemove(extension)}
                        title={texts.filePreferencesRemove(extension)}
                        onClick={(event) => {
                          onChange({ type: "remove", extension });
                          // 键盘激活后这一行会随宿主回帧消失，把焦点交回添加框而不是丢掉。
                          if (event.detail === 0) inputRef.current?.focus();
                        }}
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </div>
                  {status === "unavailable" && (
                    <p className="file-preference-warning">{texts.filePreferencesStatusUnavailable}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
