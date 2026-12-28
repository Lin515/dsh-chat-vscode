/**
 * 特殊配置双页签与文件类型编辑的界面回归：在独立 jsdom realm 中驱动生产组件。
 *
 * 只断言界面行为与回调动作；偏好由「宿主回帧」显式更新 props 来模拟，组件自身不得
 * 先改列表或记忆。
 */
import { isValidElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  BINARY_FILE_OPEN_EXTENSIONS,
  DEFAULT_FILE_OPEN_PREFERENCE,
  FILE_OPEN_CHOICES,
  NO_FILE_EXTENSION,
  type FileOpenChoice,
  type FileOpenPreference,
  type FileOpenPreferenceAction,
  type FileOpenPrompt,
} from "../src/shared/fileOpen";
import {
  applyToolbarPreferenceAction,
  type ToolbarPreference,
  type ToolbarPreferenceAction,
} from "../src/shared/toolbarPreference";
import { FileOpenPromptLayer } from "../src/webview/components/FileOpenDialog";
import { fileOpenOptionDescriptions } from "../src/webview/components/fileOpenOptionDescriptions";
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
    check(tabButtons[1]!.textContent === zh.filePreferencesTitle, "次 tab 是文件打开方式");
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

    // ---------- 文件打开方式：顶部开关只发动作、由宿主回帧回显 ----------
    const openingToggle = (): HTMLInputElement =>
      visiblePanel().querySelector<HTMLInputElement>("input[data-file-opening-toggle]")!;
    check(
      visiblePanel().querySelector(".toolbar-preferences-body")?.firstElementChild?.classList.contains(
        "file-preferences-opening",
      ) === true,
      "单击打开本机原件开关位于文件页最上方",
    );
    check(
      one(".file-preferences-opening-label").textContent === zh.filePreferencesOpenRealLabel,
      "顶部开关使用文件打开方式文案",
    );
    check(
      one(".file-preferences-opening-label span").getAttribute("title") === zh.filePreferencesOpenRealLabel &&
        one(".file-preferences-opening-label span").textContent === zh.filePreferencesOpenRealLabel,
      "顶部开关标签单行省略时仍以全文作为悬停提示与无障碍文本",
    );
    check(
      zh.filePreferencesOpenRealLabel === "单击时打开本机原件" &&
        en.filePreferencesOpenRealLabel === "Open local originals on click",
      "顶部开关标签中英",
    );
    check(
      visiblePanel().querySelector(".file-preferences-opening-description")?.textContent ===
        zh.filePreferencesOpenRealDescription,
      "顶部开关说明",
    );
    check(
      zh.filePreferencesOpenRealDescription ===
        "开启后，单击文件链接默认在 VS Code 中打开本机原件。连接远端 DSH 或原件不可用时，改为打开只读副本并提示。下方列出的文件类型可单独配置，不受此开关影响。",
      "顶部开关中文说明包含远端只读回退",
    );
    check(
      en.filePreferencesOpenRealDescription ===
        "Click a file link to open the local original in VS Code. If DSH is remote or the original is unavailable, VS Code shows a notice and opens a read-only copy instead. File types listed below use their own settings.",
      "顶部开关英文说明包含远端只读回退",
    );
    check(
      zh.filePreferencesOpenRealDescription.includes("VS Code") &&
        !zh.filePreferencesOpenRealDescription.includes("VSCode") &&
        zh.filePreferencesOpenRealDescription.split("单独").length === 2 &&
        en.filePreferencesOpenRealDescription.includes("VS Code") &&
        !en.filePreferencesOpenRealDescription.includes("VSCode"),
      "顶部开关说明规范 VS Code 拼写且不重复「单独」",
    );
    check(openingToggle().checked === false, "缺省开关关闭");
    check(
      openingToggle().getAttribute("aria-describedby") ===
        visiblePanel().querySelector(".file-preferences-opening-description")?.id,
      "开关说明与控件关联",
    );
    fileActions = [];
    click(openingToggle());
    check(
      json(fileActions) === json([{ type: "setOpenRealFileOnClick", value: true }]),
      "打开开关发 setOpenRealFileOnClick true",
    );
    check(openingToggle().checked === false, "宿主回帧前不本地改开关");
    file = { ...file, openRealFileOnClick: true };
    render();
    check(openingToggle().checked === true, "宿主回帧后开关回显开启");
    fileActions = [];
    click(openingToggle());
    check(
      json(fileActions) === json([{ type: "setOpenRealFileOnClick", value: false }]),
      "关闭开关发 setOpenRealFileOnClick false",
    );
    check(openingToggle().checked === true, "关闭也要等宿主回帧");
    file = { ...file, openRealFileOnClick: false };
    render();
    check(openingToggle().checked === false, "宿主回帧后开关回显关闭");

    // ---------- 文件类型页：三种状态、可用方式与不支持记忆 ----------
    file = {
      extensions: [".pdf", ".md", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: false,
    };
    const hostFileOrder = json(file.extensions);
    render();
    check(
      visiblePanel().querySelector(".file-preferences-intro") === null &&
        !(visiblePanel().textContent ?? "").includes("选择正文链接的打开方式"),
      "不再渲染已删除的说明段落",
    );
    check(
      !("filePreferencesIntro" in zh) && !("filePreferencesFilter" in zh),
      "旧说明与独立筛选文案已从词典移除",
    );
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".md,.pdf,.pptx",
      "完整列表按扩展名字母升序渲染，而非宿主添加顺序",
    );
    check(json(file.extensions) === hostFileOrder, "排序不原地修改宿主下发的扩展名数组");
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
    const shortOf = (choice: FileOpenChoice): string => fileOpenOptionDescriptions(zh)[choice].short;
    check(
      [...selectOf(".pdf").options].filter((option) => option.value !== "ask").every((option) =>
        option.textContent === shortOf(option.value as FileOpenChoice)) &&
        [...selectOf(".pptx").options].filter((option) => option.value !== "ask").every((option) => {
          const short = shortOf(option.value as FileOpenChoice);
          return option.textContent === short ||
            option.textContent === zh.filePreferencesUnavailableOption(short);
        }),
      "特殊配置下拉只读取共享描述表的短文案",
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

    // ---------- 添加 / 筛选共用输入框：无效 / 重复 / 合法（表单提交 = 浏览器 Enter 行为） ----------
    const addForm = (): HTMLFormElement => one<HTMLFormElement>("form.file-preferences-add");
    const addButton = (): HTMLButtonElement =>
      one<HTMLButtonElement>("form.file-preferences-add button[type=submit]");
    const field = (): HTMLInputElement => one<HTMLInputElement>("input.file-preferences-input");
    const submitAdd = (): void => { flushSync(() => { addForm().requestSubmit(); }); };
    const input = field();
    input.focus();
    fileActions = [];
    flushSync(() => { setInput(input, "."); });
    submitAdd();
    let error = one<HTMLElement>(".file-preferences-error");
    check(error.textContent === zh.filePreferencesInvalid && error.getAttribute("role") === "alert", "只有前导点时给无效提示");
    check(
      input.getAttribute("aria-invalid") === "true" && input.getAttribute("aria-describedby") === error.id,
      "无效输入标记与错误关联",
    );
    check(document.activeElement === input && fileActions.length === 0, "无效输入不提交且焦点留在输入框");

    flushSync(() => { setInput(input, "tar.gz"); });
    check(host.querySelector(".file-preferences-error") === null, "输入变化清除旧错误");
    check(
      visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch,
      "非法内容同样参与筛选且无匹配给提示",
    );
    submitAdd();
    check(
      host.querySelector(".file-preferences-error")?.textContent === zh.filePreferencesInvalid && fileActions.length === 0,
      "多后缀输入判无效",
    );

    flushSync(() => { setInput(input, " PDF "); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf", "添加框输入同时实时筛选");
    check(addButton().disabled, "带空白 / 大写 / 无点但规范化后完全匹配时禁用添加");
    check(
      host.querySelector(".file-preferences-empty[role=status]")?.textContent === zh.filePreferencesDuplicate(".pdf") &&
        host.querySelector(".file-preferences-error") === null,
      "完全匹配用中性提示而非红色错误",
    );
    check(
      input.getAttribute("aria-invalid") === null &&
        input.getAttribute("aria-describedby") === host.querySelector(".file-preferences-empty[role=status]")?.id,
      "重复不是无效输入且提示与控件关联",
    );
    fileActions = [];
    submitAdd();
    check(
      fileActions.length === 0 &&
        host.querySelector(".file-preferences-empty[role=status]")?.textContent === zh.filePreferencesDuplicate(".pdf"),
      "完全匹配时回车不重发 add",
    );

    flushSync(() => { setInput(input, ".PDF"); });
    check(addButton().disabled && fileRows().length === 1, "带前导点的完全匹配同样禁用添加");
    fileActions = [];
    submitAdd();
    check(fileActions.length === 0, "带点完全匹配回车同样不重发");

    flushSync(() => { setInput(input, " CSV "); });
    check(
      fileRows().length === 0 &&
        visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch,
      "无匹配时显示筛选提示",
    );
    check(
      !addButton().disabled &&
        host.querySelector(".file-preferences-error") === null &&
        host.querySelector(".file-preferences-empty[role=status]") === null,
      "无匹配仍可添加合法新类型且无重复提示",
    );
    flushSync(() => { addForm().requestSubmit(); });
    check(json(fileActions) === json([{ type: "add", extension: ".csv" }]), "无点 / 大写 / 带空白输入规范化后提交 add");
    check(input.value === "" && host.querySelector(".file-preferences-error") === null, "提交后清空输入与错误");
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".md,.pdf,.pptx",
      "提交后先恢复显示全部已配置类型，仍按字母升序",
    );
    fileActions = [];
    scrolled.length = 0;
    file = { ...file, extensions: [...file.extensions, ".csv"] };
    render();
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".csv,.md,.pdf,.pptx",
      "新增 .csv 插入到字母升序首位，而不是追加到末尾",
    );
    check(json(file.extensions) === json([".pdf", ".md", ".pptx", ".csv"]), "新增回帧的宿主数组仍保持添加顺序");
    check(rowStatus(".csv") === "ask", "新添加类型默认为每次询问");
    check(scrolled.includes(".csv"), "宿主回帧后把新增行滚入可见区");
    check(document.activeElement === selectOf(".csv"), "键盘添加后可直接选择新类型的打开方式");

    flushSync(() => { setInput(one<HTMLInputElement>("input.file-preferences-input"), "FOO"); });
    check(!addButton().disabled, "无匹配的新类型仍可添加");
    click(one<HTMLButtonElement>("form.file-preferences-add button[type=submit]"));
    check(json(lastFile()) === json({ type: "add", extension: ".foo" }), "添加按钮提交 add");
    file = { ...file, extensions: [...file.extensions, ".foo"] };
    render();
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".csv,.foo,.md,.pdf,.pptx",
      "新增 .foo 按字母升序插入到 .csv 与 .md 之间",
    );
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

    // ---------- 文件页重置：只发文件 reset；恢复默认项及其打开方式 ----------
    file = { ...file, choices: { ".pdf": "externalDefault" }, openRealFileOnClick: true };
    render();
    fileActions = [];
    toolbarActions = [];
    click(one('[data-reset="file"]'));
    check(json(fileActions) === json([{ type: "reset" }]) && toolbarActions.length === 0, "文件页重置只发文件动作");
    file = DEFAULT_FILE_OPEN_PREFERENCE;
    render();
    check(fileRows().length === DEFAULT_FILE_OPEN_PREFERENCE.extensions.length, "恢复默认后显示完整的默认清单");
    check(
      BINARY_FILE_OPEN_EXTENSIONS.every((extension) => selectOf(extension).value === "revealFolder") &&
        selectOf(NO_FILE_EXTENSION).value === "ask" && selectOf(".pdf").value === "ask",
      "恢复默认后，二进制产物打开所在文件夹，无后缀与文档每次询问",
    );
    check(openingToggle().checked === false, "恢复默认把顶部开关复位为 false");

    // ---------- 英文布局与文案 ----------
    dictionary = en;
    file = {
      extensions: [".pdf", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: true,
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
    check(
      one(".file-preferences-opening-label").textContent === en.filePreferencesOpenRealLabel &&
        one(".file-preferences-opening-label span").getAttribute("title") === en.filePreferencesOpenRealLabel &&
        visiblePanel().querySelector(".file-preferences-opening-description")?.textContent ===
          en.filePreferencesOpenRealDescription &&
        openingToggle().checked === true,
      "英文顶部开关标签、全文提示、说明与回显",
    );

    // ---------- 添加 / 筛选共用输入框：唯一输入框、标题与即时包含匹配 ----------
    open(toolbar, {
      extensions: [".pdf", ".md", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: false,
    }, zh);
    click(tabs()[1]!);
    check(visiblePanel().querySelector("input.file-preferences-filter") === null, "不再渲染独立筛选框");
    check(visiblePanel().querySelector(".file-preferences-list-header") === null, "不再渲染列表标题行容器");
    check(visiblePanel().querySelectorAll('input[type="text"]').length === 1, "整个页签只有一个文本输入框");
    check(
      [...visiblePanel().querySelectorAll("h3")].map((heading) => heading.textContent).join("|") ===
        [zh.filePreferencesAddLabel, zh.filePreferencesListTitle].join("|"),
      "添加 / 筛选与已配置列表两个标题",
    );
    check(
      zh.filePreferencesAddLabel === "添加或筛选文件类型" && en.filePreferencesAddLabel === "Add or filter file types",
      "添加 / 筛选标题中英",
    );
    const unified = field();
    check(
      unified.getAttribute("placeholder") === zh.filePreferencesAddPlaceholder &&
        zh.filePreferencesAddPlaceholder === "如 .csv；留空添加无后缀",
      "共用输入框的添加占位说明留空的作用",
    );
    check(unified.getAttribute("aria-label") === zh.filePreferencesAddLabel, "共用输入框以新标题为无障碍名");
    check(unified.value === "" && fileRows().length === 3, "未输入时显示全部已配置类型");
    check(!addButton().disabled, "空输入不处于完全匹配禁用态");

    fileActions = [];
    flushSync(() => { setInput(unified, "PDF"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf", "输入即按扩展名子串筛选，不区分大小写且可省略前导点");
    check(fileActions.length === 0 && unified.value === "PDF", "输入只改筛选视图，不发偏好动作");
    check(addButton().disabled, "与已有类型完全匹配时禁用添加");
    check(
      visiblePanel().querySelector(".file-preferences-empty[role=status]")?.textContent === zh.filePreferencesDuplicate(".pdf") &&
        visiblePanel().querySelector(".file-preferences-error") === null,
      "完全匹配用中性提示而非红色错误",
    );
    submitAdd();
    check(fileActions.length === 0, "完全匹配时回车不重发 add");
    flushSync(() => { setInput(unified, ".P"); });
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.pptx",
      "带点包含匹配且筛选结果按字母升序",
    );
    check(json(file.extensions) === json([".pdf", ".md", ".pptx"]), "筛选同样不原地修改宿主数组");
    check(
      !addButton().disabled &&
        visiblePanel().querySelector(".file-preferences-empty[role=status]") === null,
      "部分匹配不禁用添加，也不提示重复",
    );
    flushSync(() => { setInput(unified, "d"); });
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".md,.pdf",
      "包含匹配筛出多个类型并按字母升序（.md 在 .pdf 前）",
    );
    flushSync(() => { setInput(unified, "zzz"); });
    check(fileRows().length === 0, "无匹配时不渲染任何行");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch, "无匹配给中文简短提示");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent !== zh.filePreferencesNone, "有已配置类型时无匹配不误报尚未添加");
    check(!addButton().disabled, "无匹配仍允许添加合法新类型");
    flushSync(() => { setInput(unified, ""); });
    check(fileRows().length === 3, "清空输入恢复全部类型");

    // 筛选与记忆互不干扰：改方式只发 set，宿主回帧保留筛选。
    flushSync(() => { setInput(field(), "pdf"); });
    fileActions = [];
    flushSync(() => { setSelect(selectOf(".pdf"), "externalDefault"); });
    check(json(fileActions) === json([{ type: "set", extension: ".pdf", choice: "externalDefault" }]), "筛选下仍可改打开方式");
    file = { ...file, choices: { ...file.choices, ".pdf": "externalDefault" } };
    render();
    check(field().value === "pdf" && fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf", "记忆回帧保留筛选与可见行");
    check(selectOf(".pdf").value === "externalDefault", "筛选下记忆回显");

    // 回帧前继续输入新筛选词：回帧不得清掉新内容或抢焦点，过时的焦点交接被取消。
    flushSync(() => { setInput(field(), "CSV"); });
    check(fileRows().length === 0, "CSV 尚未添加时无匹配");
    const pendingInput = field();
    pendingInput.focus();
    fileActions = [];
    scrolled.length = 0;
    submitAdd();
    check(json(fileActions) === json([{ type: "add", extension: ".csv" }]), "无匹配仍提交添加 .csv");
    check(pendingInput.value === "" && document.activeElement === pendingInput, "正常提交清空输入且焦点留在输入框");
    flushSync(() => { setInput(field(), "zzz"); });
    check(field().value === "zzz" && document.activeElement === field(), "回帧前用户已输入新筛选词并保持焦点");
    fileActions = [];
    file = { ...file, extensions: [...file.extensions, ".csv"] };
    render();
    check(field().value === "zzz", "宿主回帧不误清用户新输入的筛选词");
    check(document.activeElement === field(), "宿主回帧不抢走新输入的焦点");
    check(fileRows().length === 0 && !scrolled.includes(".csv"), "输入变化取消过时的焦点交接与滚动");
    flushSync(() => { setInput(field(), ""); });
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".csv,.md,.pdf,.pptx",
      "清空后展示新添加的 .csv 与全部类型，.csv 排在字母升序首位",
    );
    check(rowStatus(".csv") === "ask", "新添加类型默认为每次询问");

    // 部分匹配时仍可添加不同的合法类型：筛选出 .pdf / .pptx 的同时添加 .p。
    flushSync(() => { setInput(field(), "p"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.pptx", "筛选 p 只留含 p 的类型");
    check(!addButton().disabled, "部分匹配不禁用添加");
    const partialInput = field();
    partialInput.focus();
    fileActions = [];
    scrolled.length = 0;
    submitAdd();
    check(json(fileActions) === json([{ type: "add", extension: ".p" }]), "部分匹配时可添加不同的合法类型 .p");
    file = { ...file, extensions: [...file.extensions, ".p"] };
    render();
    check(
      field().value === "" &&
        fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".csv,.md,.p,.pdf,.pptx",
      "添加后清空筛选并展示全部类型，.p 按字母升序插入 .md 与 .pdf 之间",
    );
    check(scrolled.includes(".p") && document.activeElement === selectOf(".p"), "部分匹配添加后同样定位新行");

    // 筛选下键盘删除：发 remove，焦点交回添加框，输入保留；删后无匹配给筛选提示。
    flushSync(() => { setInput(field(), "pdf"); });
    fileActions = [];
    const removeFiltered = fileRow(".pdf").querySelector<HTMLButtonElement>("button[aria-label]")!;
    removeFiltered.focus();
    click(removeFiltered);
    check(json(fileActions) === json([{ type: "remove", extension: ".pdf" }]), "筛选下仍可移除类型");
    check(document.activeElement === field(), "筛选下键盘移除后焦点仍交回添加框");
    const choicesAfterFilteredRemove = { ...file.choices };
    delete choicesAfterFilteredRemove[".pdf"];
    file = {
      ...file,
      extensions: file.extensions.filter((extension) => extension !== ".pdf"),
      choices: choicesAfterFilteredRemove,
    };
    render();
    check(field().value === "pdf" && fileRows().length === 0, "删除回帧后输入保留且不再显示已删行");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch, "删除后无匹配仍给筛选提示");
    flushSync(() => { setInput(field(), ""); });
    check(
      fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".csv,.md,.p,.pptx",
      "清空输入显示删除后的全部类型并保持字母升序",
    );

    // 未添加任何类型时仍保留共用输入框，但空态优先于无匹配提示。
    open(toolbar, { extensions: [], choices: {}, available: ["vscode", "vscodeReal"], openRealFileOnClick: false }, zh);
    click(tabs()[1]!);
    check(one<HTMLInputElement>("input.file-preferences-input") !== null, "无已配置类型时共用输入框仍在");
    check(visiblePanel().querySelector("input.file-preferences-filter") === null, "空清单也没有独立筛选框");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesNone, "未添加任何类型时显示空态");
    flushSync(() => { setInput(field(), "pdf"); });
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesNone, "空清单输入筛选仍显示尚未添加");
    check(!addButton().disabled, "空清单时输入已有默认类型仍可重新添加");

    // 英文：添加 / 筛选标题、重复与无匹配提示。
    open(toolbar, { extensions: [".pdf", ".pptx"], choices: {}, available: ["vscode", "vscodeReal"], openRealFileOnClick: true }, en);
    click(tabs()[1]!);
    const enInput = field();
    check(enInput.getAttribute("aria-label") === "Add or filter file types" && en.filePreferencesAddLabel === "Add or filter file types", "英文添加 / 筛选标题");
    check(visiblePanel().querySelector("h3")?.textContent === en.filePreferencesAddLabel, "英文标题用于添加 / 筛选输入框");
    check(enInput.getAttribute("placeholder") === "e.g. .csv; leave blank for no extension", "英文添加占位说明留空的作用");
    flushSync(() => { setInput(enInput, "PDF"); });
    check(addButton().disabled && visiblePanel().querySelector(".file-preferences-empty[role=status]")?.textContent === en.filePreferencesDuplicate(".pdf"), "英文完全匹配禁用添加并提示重复");
    flushSync(() => { setInput(enInput, "zzz"); });
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === "No matching file types." && en.filePreferencesFilterNoMatch === "No matching file types.", "英文无匹配提示");
    check(!addButton().disabled, "英文无匹配仍可添加");

    // ---------- 无后缀类型：空白增删、置顶、查重及外部应用门禁 ----------
    open(toolbar, {
      extensions: [".pdf", ".exe"],
      choices: { ".exe": "revealFolder" },
      available: FILE_OPEN_CHOICES,
      openRealFileOnClick: false,
    });
    click(tabs()[1]!);
    const optionsOf = (extension: string) => [...selectOf(extension).options].map((option) => option.value);
    check(optionsOf(".exe").join(",") === "ask,vscode,vscodeReal,revealFolder", "二进制产物的设置不提供外部应用");
    check(optionsOf(".pdf").includes("externalDefault") && optionsOf(".pdf").includes("externalOther"), "其他类型仍按平台能力提供外部应用");
    check(!addButton().disabled, "无后缀类型未启用时可直接提交空框");
    field().focus();
    submitAdd();
    check(json(fileActions) === json([{ type: "add", extension: NO_FILE_EXTENSION }]), "提交空框请求添加无后缀");
    check(!visiblePanel().querySelector('[data-file-extension=""]'), "无后缀同样等待宿主回帧才显示");
    file = { ...file, extensions: [...file.extensions, NO_FILE_EXTENSION] };
    scrolled.length = 0;
    render();
    check(fileRows()[0] === fileRow(NO_FILE_EXTENSION) && scrolled.includes(NO_FILE_EXTENSION), "宿主尾部追加的无后缀行仍置顶并滚入视野");
    check(document.activeElement === selectOf(NO_FILE_EXTENSION), "新增无后缀行接收表单焦点");
    check(
      fileRow(NO_FILE_EXTENSION).querySelector(".file-preference-extension")?.textContent === "无后缀" &&
        selectOf(NO_FILE_EXTENSION).getAttribute("aria-label") === zh.filePreferencesChoiceFor(zh.fileExtensionless),
      "无后缀用中文标签显示且选择器无障碍名称不为空",
    );
    check(selectOf(NO_FILE_EXTENSION).value === "ask" && optionsOf(NO_FILE_EXTENSION).join(",") === "ask,vscode,vscodeReal,revealFolder", "无后缀默认询问，不提供外部应用");
    check(addButton().disabled, "空框与已启用的无后缀类型查重");
    flushSync(() => { setInput(field(), "   "); });
    fileActions = [];
    submitAdd();
    check(
      addButton().disabled && fileActions.length === 0 &&
        visiblePanel().querySelector(".file-preferences-empty[role=status]")?.textContent === zh.filePreferencesDuplicate(zh.fileExtensionless),
      "空格输入同样查重、回车不重发，且重复提示显示无后缀的名称",
    );
    flushSync(() => { setInput(field(), "EXE"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".exe", "筛选有后缀类型不会误匹配无后缀");
    flushSync(() => { setInput(field(), ""); });
    fileActions = [];
    click(fileRow(NO_FILE_EXTENSION).querySelector<HTMLButtonElement>("button[aria-label]")!);
    check(json(fileActions) === json([{ type: "remove", extension: NO_FILE_EXTENSION }]), "移除无后缀类型发出空键");
    removeChoice(NO_FILE_EXTENSION);
    render();
    check(!visiblePanel().querySelector('[data-file-extension=""]') && !addButton().disabled, "宿主移除无后缀后恢复可添加");
    flushSync(() => { setInput(field(), "   "); });
    fileActions = [];
    submitAdd();
    check(json(fileActions) === json([{ type: "add", extension: NO_FILE_EXTENSION }]), "空格输入可以加回已移除的无后缀类型");

    // ---------- 关闭：按钮与 ESC 只调用 onClose ----------
    closes = 0;
    click(one<HTMLButtonElement>("dialog.toolbar-preferences > header button"));
    check(closes === 1, "关闭按钮调用 onClose");
    flushSync(() => { dispatchEscape(new KeyboardEvent("keydown", { key: "Escape" })); });
    check(closes === 2, "ESC 走模态层关闭");
    check(frames.length === 0 || frames.every((frame) => typeof frame === "object"), "测试未发出无关帧");

    // ---------- 页签记忆：点击 / 键盘切换后重开恢复，首次与非法值回落工具栏 ----------
    const tabStorageKey = "dsh.specialPreferences.tab";
    const tabStorage = window.localStorage;
    const selectedTab = (): "toolbar" | "file" => {
      const buttons = tabs();
      const selected = buttons.find((button) => button.getAttribute("aria-selected") === "true");
      return selected === buttons[1] ? "file" : "toolbar";
    };
    const keydown = (target: HTMLElement, key: string): void => {
      flushSync(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
    };
    tabStorage.removeItem(tabStorageKey);
    open(toolbar, file);
    check(selectedTab() === "toolbar" && tabStorage.getItem(tabStorageKey) === null, "首次打开默认工具栏且打开本身不写偏好");
    click(tabs()[1]!);
    check(selectedTab() === "file" && tabStorage.getItem(tabStorageKey) === "file", "点击切到文件页签并记住");
    open(toolbar, file);
    check(selectedTab() === "file" && tabs()[1]!.tabIndex === 0, "关闭重开后恢复上次点击的文件页签");
    tabs()[1]!.focus();
    keydown(tabs()[1]!, "ArrowLeft");
    check(
      selectedTab() === "toolbar" && document.activeElement === tabs()[0] && tabStorage.getItem(tabStorageKey) === "toolbar",
      "键盘切回工具栏并记住",
    );
    open(toolbar, file);
    check(selectedTab() === "toolbar" && tabs()[0]!.tabIndex === 0, "关闭重开后恢复上次键盘选中的工具栏页签");
    keydown(tabs()[0]!, "End");
    check(selectedTab() === "file" && tabStorage.getItem(tabStorageKey) === "file", "键盘 End 切到文件页签并记住");
    open(toolbar, file);
    check(selectedTab() === "file", "关闭重开后保留键盘切换的页签");
    // 只记页签，不记筛选 / 添加输入内容。
    flushSync(() => { setInput(one<HTMLInputElement>("input.file-preferences-input"), "csv"); });
    check(tabStorage.length === 1 && tabStorage.key(0) === tabStorageKey, "输入内容不落盘，仅保存页签");
    open(toolbar, file);
    check(selectedTab() === "file" && one<HTMLInputElement>("input.file-preferences-input").value === "", "重开不恢复输入内容");
    tabStorage.setItem(tabStorageKey, "bogus");
    open(toolbar, file);
    check(selectedTab() === "toolbar", "无法识别的值回落工具栏");
    tabStorage.removeItem(tabStorageKey);
    const realStorage = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } },
    });
    try {
      open(toolbar, file);
      check(selectedTab() === "toolbar", "存储不可用时回落工具栏");
      click(tabs()[1]!);
      check(selectedTab() === "file", "存储写入失败时本次仍可切换页签");
    } finally {
      Object.defineProperty(window, "localStorage", realStorage);
    }

    // ---------- 打开方式描述表：特殊配置与选择对话框共用短 / 长文案与图标 ----------
    const descriptions = fileOpenOptionDescriptions(zh);
    const expectedShort: Record<FileOpenChoice, string> = {
      vscode: zh.fileOpenChoiceVsCode,
      vscodeReal: zh.fileOpenChoiceVsCodeReal,
      externalDefault: zh.fileOpenChoiceExternalDefault,
      externalOther: zh.fileOpenChoiceExternalOther,
      revealFolder: zh.fileOpenChoiceRevealFolder,
    };
    const expectedLong: Record<FileOpenChoice, string> = {
      vscode: zh.fileOpenVsCodeReadonly,
      vscodeReal: zh.fileOpenVsCodeReal,
      externalDefault: zh.fileOpenExternalDefault,
      externalOther: zh.fileOpenExternalOther,
      revealFolder: zh.fileOpenRevealFolder,
    };
    check(
      FILE_OPEN_CHOICES.every((choice) =>
        descriptions[choice].short === expectedShort[choice] &&
        descriptions[choice].long === expectedLong[choice] &&
        isValidElement(descriptions[choice].icon),
      ),
      "共享描述表覆盖所有打开方式的短 / 长文案与图标",
    );
    const dialogHost = document.createElement("div");
    document.body.append(dialogHost);
    const dialogRoot = createRoot(dialogHost);
    try {
      flushSync(() => dialogRoot.render(
        <TextsContext.Provider value={zh}>
          <FileOpenPromptLayer />
        </TextsContext.Provider>,
      ));
      const prompt: FileOpenPrompt = {
        requestId: 91,
        absolutePath: "/home/user/报告 目录/季度 报告.pdf",
        extension: ".pdf",
        choices: ["externalDefault", "vscode", "revealFolder", "externalOther", "vscodeReal"],
      };
      flushSync(() => {
        window.dispatchEvent(new MessageEvent("message", { data: { type: "ui/fileOpenPrompt", prompt } }));
      });
      const dialogOptions = [...dialogHost.querySelectorAll<HTMLButtonElement>("[data-choice]")];
      check(
        dialogOptions.map((option) => option.getAttribute("data-choice")).join(",") === prompt.choices.join(","),
        "选择对话框保留宿主下发的打开方式顺序",
      );
      check(
        dialogOptions.every((option) => {
          const choice = option.getAttribute("data-choice") as FileOpenChoice;
          return option.title === expectedLong[choice] &&
            option.querySelector(".file-open-option-label")?.textContent === expectedLong[choice] &&
            option.querySelector(".file-open-option-icon svg") !== null;
        }),
        "选择对话框使用共享描述表的长文案与图标",
      );
      check(
        dialogHost.querySelector('[data-choice="vscode"] .file-open-option-icon')?.innerHTML ===
          dialogHost.querySelector('[data-choice="vscodeReal"] .file-open-option-icon')?.innerHTML,
        "只读副本与本机原件在对话框中共用同一图标",
      );
    } finally {
      flushSync(() => dialogRoot.render(null));
      dialogHost.remove();
    }
  } finally {
    flushSync(() => root.render(null));
    host.remove();
  }
  return { checks };
}
