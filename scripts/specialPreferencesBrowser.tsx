/**
 * 特殊配置双页签与文件类型编辑的界面回归：在独立 jsdom realm 中驱动生产组件。
 *
 * 只断言界面行为与回调动作；偏好由「宿主回帧」显式更新 props 来模拟，组件自身不得
 * 先改列表或记忆。
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  DEFAULT_FILE_OPEN_PREFERENCE,
  type FileOpenPreference,
  type FileOpenPreferenceAction,
} from "../src/shared/fileOpen";
import {
  applyToolbarPreferenceAction,
  type ToolbarPreference,
  type ToolbarPreferenceAction,
} from "../src/shared/toolbarPreference";
import { ToolbarPreferences } from "../src/webview/components/ToolbarPreferences";
import { dispatchEscape } from "../src/webview/escapeOwner";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  const frames = (globalThis as typeof globalThis & { __specialPreferenceFrames: unknown[] })
    .__specialPreferenceFrames;
  const scrolled = (globalThis as typeof globalThis & { __specialPreferenceScrolled: string[] })
    .__specialPreferenceScrolled;

  let toolbar: ToolbarPreference = {
    enabled: ["effort:full", "attach:full"],
    hidden: ["tps:full"],
  };
  let file: FileOpenPreference = {
    extensions: [".pdf", ".md", ".pptx"],
    choices: { ".pdf": "vscode", ".pptx": "externalOther" },
    available: ["vscode", "vscodeReal", "externalDefault"],
    openRealFileOnClick: false,
  };
  let dictionary = zh;
  let toolbarActions: ToolbarPreferenceAction[] = [];
  let fileActions: FileOpenPreferenceAction[] = [];
  let closes = 0;

  const render = (): void => {
    flushSync(() => root.render(
      <TextsContext.Provider value={dictionary}>
        <ToolbarPreferences
          preference={toolbar}
          onChange={(action) => { toolbarActions.push(action); }}
          filePreference={file}
          onFileChange={(action) => { fileActions.push(action); }}
          onClose={() => { closes += 1; }}
        />
      </TextsContext.Provider>,
    ));
  };
  const open = (nextToolbar: ToolbarPreference, nextFile: FileOpenPreference, nextDictionary = zh): void => {
    flushSync(() => root.render(null));
    toolbar = nextToolbar;
    file = nextFile;
    dictionary = nextDictionary;
    toolbarActions = [];
    fileActions = [];
    closes = 0;
    render();
  };

  const all = <T extends Element>(selector: string): T[] =>
    [...host.querySelectorAll<T>(selector)];
  const one = <T extends HTMLElement = HTMLElement>(selector: string): T => {
    const element = host.querySelector<T>(selector);
    if (element === null) throw new Error(`找不到 ${selector}：${host.innerHTML}`);
    return element;
  };
  const tabs = (): HTMLButtonElement[] => all<HTMLButtonElement>('[role="tab"]');
  const visiblePanel = (): HTMLElement => {
    const panels = all<HTMLElement>('[role="tabpanel"]').filter((panel) => !panel.hidden);
    check(panels.length === 1, `应恰有一个可见页签面板，实际 ${panels.length}`);
    return panels[0]!;
  };
  const fileRows = (): HTMLElement[] =>
    [...visiblePanel().querySelectorAll<HTMLElement>("[data-file-extension]")];
  const fileRow = (extension: string): HTMLElement => {
    const row = visiblePanel().querySelector<HTMLElement>(`[data-file-extension="${extension}"]`);
    if (row === null) throw new Error(`找不到文件类型行 ${extension}：${visiblePanel().innerHTML}`);
    return row;
  };
  const selectOf = (extension: string): HTMLSelectElement =>
    fileRow(extension).querySelector<HTMLSelectElement>("select.file-preference-select")!;
  const rowStatus = (extension: string): string | null =>
    fileRow(extension).getAttribute("data-file-status");
  const warningOf = (extension: string): HTMLElement | null =>
    fileRow(extension).querySelector<HTMLElement>(".file-preference-warning");
  const click = (element: HTMLElement): void => {
    flushSync(() => { element.click(); });
  };
  const setInput = (input: HTMLInputElement, value: string): void => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const setSelect = (select: HTMLSelectElement, value: string): void => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!;
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const json = (value: unknown): string => JSON.stringify(value) ?? "undefined";
  const lastToolbar = (): unknown => toolbarActions[toolbarActions.length - 1];
  const lastFile = (): unknown => fileActions[fileActions.length - 1];

  try {
    // ---------- 初始：特殊配置标题、两个页签、工具栏页签 ----------
    open(toolbar, file);
    check(one<HTMLDialogElement>("dialog.toolbar-preferences").open, "打开时调用 showModal");
    check(one<HTMLElement>("h2").textContent === zh.specialPreferencesTitle, "面板共用标题");
    check(zh.specialPreferencesTitle === "特殊配置" && en.specialPreferencesTitle === "Special Settings", "特殊配置标题中英");
    let tabButtons = tabs();
    check(tabButtons.length === 2, "恰有两个页签");
    check(tabButtons[0]!.textContent === zh.toolbarPreferencesTitle, "首 tab 是工具栏保留优先级");
    check(tabButtons[1]!.textContent === zh.filePreferencesTitle, "次 tab 是文件类型打开方式");
    check(tabButtons[0]!.getAttribute("aria-selected") === "true" && tabButtons[1]!.getAttribute("aria-selected") === "false", "默认选中工具栏页签");
    check(tabButtons[0]!.tabIndex === 0 && tabButtons[1]!.tabIndex === -1, "页签 roving tabindex");
    let panels = all<HTMLElement>('[role="tabpanel"]');
    check(panels.length === 2 && !panels[0]!.hidden && panels[1]!.hidden, "默认只显示工具栏面板");
    check(
      tabButtons[0]!.getAttribute("aria-controls") === panels[0]!.id &&
        tabButtons[1]!.getAttribute("aria-controls") === panels[1]!.id,
      "页签关联各自面板",
    );
    check(
      panels[0]!.getAttribute("aria-labelledby") === tabButtons[0]!.id &&
        panels[1]!.getAttribute("aria-labelledby") === tabButtons[1]!.id,
      "面板以页签为无障碍名",
    );
    check(
      all("[data-toolbar-option]").map((row) => row.getAttribute("data-toolbar-option")).join(",") ===
        "effort:full,attach:full,tps:full",
      "工具栏页镜像宿主的启用与隐藏顺序",
    );

    click(one('[data-toolbar-option="attach:full"] [data-action="up"]'));
    check(json(lastToolbar()) === json({ type: "move", id: "attach:full", direction: "up" }), "上移发 move");
    click(one('[data-toolbar-option="effort:full"] [data-action="hide"]'));
    check(json(lastToolbar()) === json({ type: "hide", id: "effort:full" }), "隐藏发 hide");
    click(one('[data-toolbar-option="tps:full"] [data-action="enable"]'));
    check(json(lastToolbar()) === json({ type: "enable", id: "tps:full" }), "启用发 enable");
    check(fileActions.length === 0, "工具栏动作不触碰文件偏好");
    click(one('[data-reset="toolbar"]'));
    check(json(lastToolbar()) === json({ type: "reset" }) && fileActions.length === 0, "工具栏页重置只发工具栏动作");
    toolbar = applyToolbarPreferenceAction(toolbar, { type: "move", id: "attach:full", direction: "up" });
    render();
    check(
      all("[data-toolbar-option]")[0]!.getAttribute("data-toolbar-option") === "attach:full",
      "宿主回帧后工具栏顺序更新",
    );

    // ---------- 页签：点击与方向键 / Home / End ----------
    flushSync(() => { tabs()[1]!.click(); });
    tabButtons = tabs();
    check(tabButtons[1]!.getAttribute("aria-selected") === "true" && tabButtons[0]!.getAttribute("aria-selected") === "false", "点击切到文件类型页签");
    panels = all<HTMLElement>('[role="tabpanel"]');
    check(panels[0]!.hidden && !panels[1]!.hidden, "切换后只显示文件类型面板");
    check(tabButtons[1]!.tabIndex === 0 && tabButtons[0]!.tabIndex === -1, "选中页签进入 Tab 顺序");

    tabs()[1]!.focus();
    flushSync(() => { tabs()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })); });
    check(tabs()[0]!.getAttribute("aria-selected") === "true" && document.activeElement === tabs()[0], "ArrowLeft 切回工具栏页签并聚焦");
    flushSync(() => { tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true })); });
    check(tabs()[1]!.getAttribute("aria-selected") === "true" && document.activeElement === tabs()[1], "End 切到末页签并聚焦");
    flushSync(() => { tabs()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })); });
    check(tabs()[0]!.getAttribute("aria-selected") === "true" && document.activeElement === tabs()[0], "Home 切到首页签并聚焦");
    flushSync(() => { tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
    check(tabs()[1]!.getAttribute("aria-selected") === "true" && document.activeElement === tabs()[1], "ArrowRight 切到文件类型页签并聚焦");

    // ---------- 文件类型页：三种状态、可用方式与不支持记忆 ----------
    file = {
      extensions: [".pdf", ".md", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: false,
    };
    render();
    check(
      visiblePanel().querySelector("p")?.textContent === zh.filePreferencesIntro,
      "文件类型页说明",
    );
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.md,.pptx",
      "按宿主顺序渲染已启用类型",
    );
    check(rowStatus(".pdf") === "saved" && warningOf(".pdf") === null, "已记住状态由选择器回显，不再重复状态文字");
    check(rowStatus(".md") === "ask" && warningOf(".md") === null, "未记住状态为每次询问且无额外提示");
    check(selectOf(".md").value === "ask", "未记住的选择器值是每次询问");
    check(selectOf(".pdf").value === "vscode", "已记住方式回显");
    check(
      [...selectOf(".pdf").options].map((option) => option.value).join(",") ===
        "ask,vscode,vscodeReal,externalDefault",
      "选择器只列当前可用方式与每次询问",
    );
    check(
      [...selectOf(".pdf").options].find((option) => option.value === "vscode")?.textContent === zh.fileOpenChoiceVsCode &&
        [...selectOf(".pdf").options].find((option) => option.value === "vscodeReal")?.textContent ===
          zh.fileOpenChoiceVsCodeReal &&
        [...selectOf(".pdf").options].find((option) => option.value === "externalDefault")?.textContent ===
          zh.fileOpenChoiceExternalDefault,
      "方式选项使用设置页文案",
    );
    check(
      zh.fileOpenChoiceVsCode === "只读副本" &&
        zh.fileOpenChoiceVsCodeReal === "本机原件" &&
        en.fileOpenChoiceVsCode === "Read-only copy" &&
        en.fileOpenChoiceVsCodeReal === "Local original",
      "两种 VS Code 方式的下拉标签简明且中英齐全",
    );
    check(selectOf(".pdf").getAttribute("aria-label") === zh.filePreferencesChoiceFor(".pdf"), "选择器无障碍名");
    const removePdf = fileRow(".pdf").querySelector<HTMLButtonElement>("button[aria-label]")!;
    check(
      removePdf.getAttribute("aria-label") === zh.filePreferencesRemove(".pdf") &&
        removePdf.title === zh.filePreferencesRemove(".pdf") && removePdf.querySelector("svg") !== null,
      "移除图标提供完整的提示和无障碍名",
    );
    check(
      rowStatus(".pptx") === "unavailable" &&
        warningOf(".pptx")?.textContent === zh.filePreferencesStatusUnavailable,
      "不支持的记忆保留并提示将临时询问",
    );
    check(selectOf(".pptx").value === "externalOther", "不支持的记忆仍在选择器回显");
    check(
      [...selectOf(".pptx").options].map((option) => option.value).join(",") ===
        "ask,vscode,vscodeReal,externalDefault,externalOther",
      "不支持的当前记忆作为选项保留",
    );
    const unavailable = [...selectOf(".pptx").options].find((option) => option.value === "externalOther")!;
    check(
      unavailable.disabled &&
        unavailable.textContent === zh.filePreferencesUnavailableOption(zh.fileOpenChoiceExternalOther),
      "不支持的选项禁用并标注当前不可用",
    );

    // ---------- 改方式：只发动作，宿主回帧前不回显 ----------
    fileActions = [];
    flushSync(() => { setSelect(selectOf(".md"), "externalDefault"); });
    check(json(fileActions) === json([{ type: "set", extension: ".md", choice: "externalDefault" }]), "切换方式发 set");
    check(selectOf(".md").value === "ask" && rowStatus(".md") === "ask", "宿主回帧前不本地改值");
    file = { ...file, choices: { ...file.choices, ".md": "externalDefault" } };
    render();
    check(selectOf(".md").value === "externalDefault" && rowStatus(".md") === "saved", "宿主回帧后回显新方式");

    fileActions = [];
    flushSync(() => { setSelect(selectOf(".md"), "vscodeReal"); });
    check(json(fileActions) === json([{ type: "set", extension: ".md", choice: "vscodeReal" }]), "切换本机原件发 set");
    file = { ...file, choices: { ...file.choices, ".md": "vscodeReal" } };
    render();
    check(selectOf(".md").value === "vscodeReal" && rowStatus(".md") === "saved", "宿主回帧后回显本机原件");

    fileActions = [];
    flushSync(() => { setSelect(selectOf(".pdf"), "ask"); });
    check(json(fileActions) === json([{ type: "set", extension: ".pdf", choice: "ask" }]), "选择每次询问发 set ask");
    check(selectOf(".pdf").value === "vscode", "ask 也要等宿主回帧");
    // 宿主把 ask 记为「无记忆」：choices 里不再有该键。
    const withoutPdfChoice = { ...file.choices };
    delete withoutPdfChoice[".pdf"];
    file = { ...file, choices: withoutPdfChoice };
    render();
    check(selectOf(".pdf").value === "ask" && rowStatus(".pdf") === "ask", "ask 回帧后为每次询问");

    fileActions = [];
    flushSync(() => { setSelect(selectOf(".pptx"), "vscode"); });
    check(json(fileActions) === json([{ type: "set", extension: ".pptx", choice: "vscode" }]), "不支持的记忆可改为当前可用方式");
    fileActions = [];
    flushSync(() => {
      const select = selectOf(".pptx");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!;
      setter.call(select, "externalOther");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    check(fileActions.length === 0, "不在可用列表中的方式不会被提交");
    file = { ...file, choices: { ...file.choices, ".pptx": "vscode" } };
    render();
    check(selectOf(".pptx").value === "vscode" && rowStatus(".pptx") === "saved", "改为可用方式后恢复已记住状态");

    // ---------- 添加类型：无效 / 重复 / 合法（表单提交 = 浏览器 Enter 行为） ----------
    const input = one<HTMLInputElement>("input.file-preferences-input");
    input.focus();
    fileActions = [];
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    let error = one<HTMLElement>(".file-preferences-error");
    check(error.textContent === zh.filePreferencesInvalid && error.getAttribute("role") === "alert", "空输入给无效提示");
    check(
      input.getAttribute("aria-invalid") === "true" && input.getAttribute("aria-describedby") === error.id,
      "无效输入标记与错误关联",
    );
    check(document.activeElement === input && fileActions.length === 0, "无效输入不提交且焦点留在输入框");

    flushSync(() => { setInput(input, "tar.gz"); });
    check(host.querySelector(".file-preferences-error") === null, "输入变化清除旧错误");
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(
      host.querySelector(".file-preferences-error")?.textContent === zh.filePreferencesInvalid && fileActions.length === 0,
      "多后缀输入判无效",
    );

    flushSync(() => { setInput(input, " PDF "); });
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(
      host.querySelector(".file-preferences-error")?.textContent === zh.filePreferencesDuplicate(".pdf") &&
        fileActions.length === 0,
      "规范化后重复给重复提示且不提交",
    );

    flushSync(() => { setInput(input, " CSV "); });
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(json(fileActions) === json([{ type: "add", extension: ".csv" }]), "无点 / 大写 / 带空白输入规范化后提交 add");
    check(input.value === "" && host.querySelector(".file-preferences-error") === null, "提交后清空输入与错误");
    fileActions = [];
    scrolled.length = 0;
    file = { ...file, extensions: [...file.extensions, ".csv"] };
    render();
    check(rowStatus(".csv") === "ask", "新添加类型默认为每次询问");
    check(scrolled.includes(".csv"), "宿主回帧后把新增行滚入可见区");
    check(document.activeElement === selectOf(".csv"), "键盘添加后可直接选择新类型的打开方式");

    flushSync(() => { setInput(one<HTMLInputElement>("input.file-preferences-input"), "FOO"); });
    click(one<HTMLButtonElement>("form.file-preferences-add button[type=submit]"));
    check(json(lastFile()) === json({ type: "add", extension: ".foo" }), "添加按钮提交 add");
    file = { ...file, extensions: [...file.extensions, ".foo"] };
    render();
    check(scrolled.includes(".foo"), "再次添加也把新行滚入可见区");

    // ---------- 移除：宿主回帧后消失；键盘移除把焦点交回添加框 ----------
    fileActions = [];
    const removeMd = fileRow(".md").querySelector<HTMLButtonElement>("button[aria-label]")!;
    removeMd.focus();
    click(removeMd);
    check(json(fileActions) === json([{ type: "remove", extension: ".md" }]), "移除发 remove");
    check(document.activeElement === one<HTMLInputElement>("input.file-preferences-input"), "键盘移除后焦点交回添加框");
    const removeChoice = (extension: string): void => {
      const choices = { ...file.choices };
      delete choices[extension];
      file = { ...file, extensions: file.extensions.filter((item) => item !== extension), choices };
    };
    removeChoice(".md");
    render();
    check(!visiblePanel().querySelector('[data-file-extension=".md"]'), "宿主回帧后移除行消失");

    // 删空：清掉其余类型，空态与添加表单仍在。
    for (const extension of [...file.extensions]) {
      fileActions = [];
      click(fileRow(extension).querySelector<HTMLButtonElement>("button[aria-label]")!);
      check(json(lastFile()) === json({ type: "remove", extension }), `逐项移除 ${extension}`);
      removeChoice(extension);
      render();
    }
    check(file.extensions.length === 0, "已删空");
    check(
      visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesNone,
      "删空显示空态",
    );
    check(visiblePanel().querySelector("form.file-preferences-add") !== null, "删空后仍可添加");

    // 加回默认项：重新进入清单且无记忆时是每次询问。
    fileActions = [];
    const emptyInput = one<HTMLInputElement>("input.file-preferences-input");
    flushSync(() => { setInput(emptyInput, "PDF"); });
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(json(fileActions) === json([{ type: "add", extension: ".pdf" }]), "删空后加回默认项发 add");
    file = { ...file, extensions: [".pdf"] };
    render();
    check(
      rowStatus(".pdf") === "ask" && selectOf(".pdf").value === "ask",
      "加回默认项后为每次询问",
    );

    // ---------- 文件页重置：只发文件 reset；恢复宿主默认 22 项 ----------
    file = { ...file, choices: { ".pdf": "externalDefault" } };
    render();
    fileActions = [];
    toolbarActions = [];
    click(one('[data-reset="file"]'));
    check(json(fileActions) === json([{ type: "reset" }]) && toolbarActions.length === 0, "文件页重置只发文件动作");
    file = DEFAULT_FILE_OPEN_PREFERENCE;
    render();
    check(fileRows().length === 22, "恢复默认后是 22 个默认类型");
    check(
      fileRows().every((row) =>
        row.getAttribute("data-file-status") === "ask" && row.querySelector(".file-preference-warning") === null),
      "恢复默认后全部每次询问",
    );

    // ---------- 英文布局与文案 ----------
    dictionary = en;
    file = {
      extensions: [".pdf", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: false,
    };
    render();
    check(one<HTMLElement>("h2").textContent === "Special Settings", "英文面板标题 Special Settings");
    tabButtons = tabs();
    check(
      tabButtons[0]!.textContent === en.toolbarPreferencesTitle &&
        tabButtons[1]!.textContent === en.filePreferencesTitle,
      "英文页签文案",
    );
    check(rowStatus(".pdf") === "saved" && warningOf(".pdf") === null, "英文已记住状态不再重复文字");
    check(
      selectOf(".pdf").getAttribute("aria-label") === en.filePreferencesChoiceFor(".pdf") &&
        fileRow(".pdf").querySelector("button[aria-label]")!.getAttribute("aria-label") ===
          en.filePreferencesRemove(".pdf"),
      "英文无障碍名",
    );
    check(rowStatus(".pptx") === "unavailable", "英文下不支持记忆状态");

    // ---------- 关闭：按钮与 ESC 只调用 onClose ----------
    closes = 0;
    click(one<HTMLButtonElement>("dialog.toolbar-preferences > header button"));
    check(closes === 1, "关闭按钮调用 onClose");
    flushSync(() => { dispatchEscape(new KeyboardEvent("keydown", { key: "Escape" })); });
    check(closes === 2, "ESC 走模态层关闭");
    check(frames.length === 0 || frames.every((frame) => typeof frame === "object"), "测试未发出无关帧");
  } finally {
    flushSync(() => root.render(null));
    host.remove();
  }
  return { checks };
}
