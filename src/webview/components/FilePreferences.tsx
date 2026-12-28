import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  isFileOpenChoiceAllowed,
  NO_FILE_EXTENSION,
  normalizeFileExtension,
  type FileOpenPreference,
  type FileOpenPreferenceAction,
} from "../../shared/fileOpen";
import { IconTrash } from "../icons";
import { useTexts } from "../texts";
import { fileOpenOptionDescriptions } from "./fileOpenOptionDescriptions";

interface FilePreferencesProps {
  preference: FileOpenPreference;
  onChange: (action: FileOpenPreferenceAction) => void;
}

/**
 * 特殊配置的「文件打开方式」页签。
 *
 * 顶部是普通单击直接打开文件的入口是否默认打开本机原件的开关（标签单行省略、悬停给全文，
 * 说明段可折行），下面按宿主下发的启用类型逐项选择打开方式。只镜像宿主下发的权威偏好：
 * 启用的扩展名、已记住的方式、当前环境可用的方式与开关状态。所有改开关 / 增删 / 改方式 /
 * 重置都只经 `onChange` 发出动作，不在本地先改；未记住即「每次询问」，已记住但当前不可用
 * 的方式保留显示并由宿主按询问处理。
 *
 * 无后缀行置顶（其键为空串），其余按扩展名字母升序展示；筛选结果同样按此
 * 顺序。添加与筛选共用同一个输入框：输入按扩展名子串实时筛选（可带前导点、不区分大小写），
 * 规范化后与已有类型完全匹配时禁用添加且回车不重发；部分匹配或无匹配仍可添加不同的
 * 合法类型。提交后清空输入，宿主回帧把新行滚入可见区并交接焦点；回帧前用户已继续输入
 * 则取消这次过时的焦点交接，不改动新内容。
 */
export function FilePreferences({ preference, onChange }: FilePreferencesProps) {
  const texts = useTexts();
  const addTitleId = useId();
  const listTitleId = useId();
  const hintId = useId();
  const openingDescriptionId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingAdd = useRef<string | null>(null);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const filterTerm = draft.trim().toLowerCase().replace(/^\.+/, "");
  const sortedExtensions = preference.extensions.filter((extension) => extension !== NO_FILE_EXTENSION).sort();
  if (preference.extensions.includes(NO_FILE_EXTENSION)) sortedExtensions.unshift(NO_FILE_EXTENSION);
  const visibleExtensions =
    filterTerm === ""
      ? sortedExtensions
      : sortedExtensions.filter((extension) => extension.includes(filterTerm));
  const normalizedDraft = normalizeFileExtension(draft);
  const duplicate =
    normalizedDraft !== undefined && preference.extensions.includes(normalizedDraft);

  const descriptions = fileOpenOptionDescriptions(texts);
  const showDuplicate = duplicate && draft.length > 0;
  const hasHint = invalid || showDuplicate;
  const extensionLabel = (extension: string): string => extension === NO_FILE_EXTENSION ? texts.fileExtensionless : extension;

  // 宿主回帧把新类型加入清单后，把它滚进可见区（列表很长时用户仍看得到刚加的行）。
  // 用户在回帧前已继续输入时，pendingAdd 已在 onChange 里清掉：不抢焦点、不改新筛选词。
  useLayoutEffect(() => {
    const extension = pendingAdd.current;
    if (extension === null || !preference.extensions.includes(extension)) return;
    pendingAdd.current = null;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-file-extension="${extension}"]`);
    if (!row) return;
    // 焦点还在添加表单时跟到新行，避免键盘操作留在已滚出视口的输入框。
    if (inputRef.current?.form?.contains(document.activeElement)) {
      row.querySelector("select")?.focus({ preventScroll: true });
    }
    row.scrollIntoView?.({ block: "nearest" });
  }, [preference]);

  function submitAdd(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (normalizedDraft === undefined) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    if (duplicate) {
      // 完全匹配时按钮已禁用；这里同时兜住回车 / 程序化提交，绝不重发 add。
      inputRef.current?.focus();
      return;
    }
    pendingAdd.current = normalizedDraft;
    setInvalid(false);
    setDraft("");
    onChange({ type: "add", extension: normalizedDraft });
  }

  function changeChoice(extension: string, value: string): void {
    if (value === "ask") {
      if (preference.choices[extension] !== undefined) {
        onChange({ type: "set", extension, choice: "ask" });
      }
      return;
    }
    const choice = preference.available.find((candidate) => candidate === value && isFileOpenChoiceAllowed(extension, candidate));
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
          <span title={texts.filePreferencesOpenRealLabel}>{texts.filePreferencesOpenRealLabel}</span>
        </label>
        <p id={openingDescriptionId} className="file-preferences-opening-description">
          {texts.filePreferencesOpenRealDescription}
        </p>
      </section>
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
            aria-invalid={invalid ? true : undefined}
            aria-describedby={hasHint ? hintId : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setDraft(event.target.value);
              if (invalid) setInvalid(false);
              // 用户已继续输入（筛选或改写），取消过时的焦点交接。
              pendingAdd.current = null;
            }}
          />
          <button type="submit" className="toolbar-preferences-button" disabled={duplicate}>
            {texts.filePreferencesAdd}
          </button>
        </form>
        {invalid && (
          <p id={hintId} className="file-preferences-error" role="alert">
            {texts.filePreferencesInvalid}
          </p>
        )}
        {!invalid && showDuplicate && normalizedDraft !== undefined && (
          <p id={hintId} className="file-preferences-empty" role="status">
            {texts.filePreferencesDuplicate(extensionLabel(normalizedDraft))}
          </p>
        )}
      </section>
      <section aria-labelledby={listTitleId}>
        <h3 id={listTitleId}>{texts.filePreferencesListTitle}</h3>
        {preference.extensions.length === 0 ? (
          <p className="file-preferences-empty">{texts.filePreferencesNone}</p>
        ) : visibleExtensions.length === 0 ? (
          <p className="file-preferences-empty">{texts.filePreferencesFilterNoMatch}</p>
        ) : (
          <ul ref={listRef} className="file-preferences-list">
            {visibleExtensions.map((extension) => {
              const label = extensionLabel(extension);
              const saved = preference.choices[extension];
              const remembered = saved !== undefined && isFileOpenChoiceAllowed(extension, saved) ? saved : undefined;
              const available = preference.available.filter((choice) => isFileOpenChoiceAllowed(extension, choice));
              const supported = remembered !== undefined && available.includes(remembered);
              const status = remembered === undefined ? "ask" : supported ? "saved" : "unavailable";
              const value = remembered ?? "ask";
              return (
                <li key={extension} data-file-extension={extension} data-file-status={status}>
                  <div className="file-preference-row">
                    <span className="file-preference-extension" title={label}>{label}</span>
                    <div className="file-preference-actions">
                      <select
                        className="file-preference-select"
                        value={value}
                        aria-label={texts.filePreferencesChoiceFor(label)}
                        title={remembered === undefined ? texts.filePreferencesAsk : descriptions[remembered].short}
                        onChange={(event) => changeChoice(extension, event.target.value)}
                      >
                        <option value="ask">{texts.filePreferencesAsk}</option>
                        {available.map((choice) => (
                          <option key={choice} value={choice}>{descriptions[choice].short}</option>
                        ))}
                        {remembered !== undefined && !supported ? (
                          <option value={remembered} disabled>
                            {texts.filePreferencesUnavailableOption(descriptions[remembered].short)}
                          </option>
                        ) : null}
                      </select>
                      <button
                        type="button"
                        className="toolbar-preferences-button is-icon"
                        aria-label={texts.filePreferencesRemove(label)}
                        title={texts.filePreferencesRemove(label)}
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
