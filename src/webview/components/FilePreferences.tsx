import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  normalizeFileExtension,
  type FileOpenChoice,
  type FileOpenPreference,
  type FileOpenPreferenceAction,
} from "../../shared/fileOpen";
import { modifierLabel } from "../modifierLabel";
import { useTexts } from "../texts";

interface FilePreferencesProps {
  preference: FileOpenPreference;
  onChange: (action: FileOpenPreferenceAction) => void;
}

type AddError = { kind: "invalid" } | { kind: "duplicate"; extension: string };

/**
 * 特殊配置的「文件类型打开方式」页签。
 *
 * 只镜像宿主下发的权威偏好：启用的扩展名、已记住的方式与当前环境可用的方式。
 * 所有增删 / 改方式 / 重置都只经 `onChange` 发出动作，不在本地先改列表或记忆；
 * 未记住即「每次询问」，已记住但当前不可用的方式保留显示并由宿主按询问处理。
 */
export function FilePreferences({ preference, onChange }: FilePreferencesProps) {
  const texts = useTexts();
  const modifier = modifierLabel();
  const addTitleId = useId();
  const listTitleId = useId();
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingAdd = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<AddError | null>(null);

  const choiceLabels: Record<FileOpenChoice, string> = {
    vscode: texts.fileOpenChoiceVsCode,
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
    pendingAdd.current = null;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-file-extension="${extension}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [preference]);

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
      <p>{texts.filePreferencesIntro}</p>
      <section aria-labelledby={addTitleId}>
        <h3 id={addTitleId}>{texts.filePreferencesAddLabel}</h3>
        <form className="file-preferences-add" onSubmit={submitAdd} noValidate>
          <input
            ref={inputRef}
            id={inputId}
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
        <h3 id={listTitleId}>{texts.filePreferencesListTitle}</h3>
        {preference.extensions.length === 0 ? (
          <p className="file-preferences-empty">{texts.filePreferencesNone}</p>
        ) : (
          <ul ref={listRef} className="file-preferences-list">
            {preference.extensions.map((extension) => {
              const remembered = preference.choices[extension];
              const supported = remembered !== undefined && preference.available.includes(remembered);
              const status = remembered === undefined ? "ask" : supported ? "saved" : "unavailable";
              const value = remembered ?? "ask";
              return (
                <li key={extension} data-file-extension={extension} data-file-status={status}>
                  <div className="toolbar-preferences-row file-preference-row">
                    <span className="file-preference-extension" title={extension}>{extension}</span>
                    <div className="toolbar-preferences-actions file-preference-actions">
                      <select
                        className="file-preference-select"
                        value={value}
                        aria-label={texts.filePreferencesChoiceFor(extension)}
                        title={texts.filePreferencesChoiceFor(extension)}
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
                        className="toolbar-preferences-button"
                        aria-label={texts.filePreferencesRemove(extension)}
                        title={texts.filePreferencesRemove(extension)}
                        onClick={(event) => {
                          onChange({ type: "remove", extension });
                          // 键盘激活后这一行会随宿主回帧消失，把焦点交回添加框而不是丢掉。
                          if (event.detail === 0) inputRef.current?.focus();
                        }}
                      >
                        {texts.remove}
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
      <p className="file-preferences-note">{texts.filePreferencesExternalHint(modifier)}</p>
    </>
  );
}
