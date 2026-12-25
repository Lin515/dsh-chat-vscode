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
        "开启后，在 VSCode 中单击文件链接等能直接打开文件的入口，将默认打开为本机原件，若本机原件不存在则自动退化为打开只读副本。该配置项对以下特殊文件类型没有作用。",
      "顶部开关中文说明逐字",
    );
    check(
      en.filePreferencesOpenRealDescription.length > 0 &&
        en.filePreferencesOpenRealDescription !== zh.filePreferencesOpenRealDescription,
      "顶部开关英文说明",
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
    render();
    check(
      visiblePanel().querySelector(".file-preferences-intro")?.textContent === zh.filePreferencesIntro,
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
    file = { ...file, choices: { ".pdf": "externalDefault" }, openRealFileOnClick: true };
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
        visiblePanel().querySelector(".file-preferences-opening-description")?.textContent ===
          en.filePreferencesOpenRealDescription &&
        openingToggle().checked === true,
      "英文顶部开关标签、说明与回显",
    );

    // ---------- 列表筛选：标题同行、占位与无障碍名、即时包含匹配 ----------
    open(toolbar, {
      extensions: [".pdf", ".md", ".pptx"],
      choices: { ".pdf": "vscode", ".pptx": "externalOther" },
      available: ["vscode", "vscodeReal", "externalDefault"],
      openRealFileOnClick: false,
    }, zh);
    click(tabs()[1]!);
    const filterField = (): HTMLInputElement => one<HTMLInputElement>("input.file-preferences-filter");
    const filterHeader = one<HTMLElement>(".file-preferences-list-header");
    const filterTitle = filterHeader.querySelector<HTMLElement>("h3")!;
    const filterInput = filterField();
    check(filterTitle.textContent === zh.filePreferencesListTitle, "列表标题位于筛选行");
    check(filterTitle.parentElement === filterHeader && filterInput.parentElement === filterHeader, "筛选框与列表标题同一行容器");
    check(filterHeader.children.length === 2 && filterHeader.querySelector("button") === null, "筛选行只有标题与输入框，无额外按钮");
    check(filterInput.type === "text" && filterInput.getAttribute("placeholder") === "筛选文件类型", "空筛选中文占位精确为筛选文件类型");
    check(filterInput.getAttribute("aria-label") === zh.filePreferencesFilter && zh.filePreferencesFilter === "筛选文件类型", "中文筛选框复用占位文案作为可访问名称");
    check(filterInput.value === "" && fileRows().length === 3, "未输入时显示全部已配置类型");

    fileActions = [];
    flushSync(() => { setInput(filterInput, "PDF"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf", "筛选不分大小写且无点可匹配");
    check(fileActions.length === 0 && filterInput.value === "PDF", "筛选只改视图，不发偏好动作");
    flushSync(() => { setInput(filterInput, ".P"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.pptx", "带点包含匹配且保持宿主顺序");
    flushSync(() => { setInput(filterInput, "d"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.md", "包含匹配筛出多个类型");
    flushSync(() => { setInput(filterInput, "zzz"); });
    check(fileRows().length === 0, "无匹配时不渲染任何行");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch, "无匹配给中文简短提示");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent !== zh.filePreferencesNone, "有已配置类型时无匹配不误报尚未添加");
    flushSync(() => { setInput(filterInput, ""); });
    check(fileRows().length === 3, "清空筛选恢复全部类型");

    // 筛选与记忆互不干扰：改方式只发 set，宿主回帧保留筛选。
    flushSync(() => { setInput(filterField(), "pdf"); });
    fileActions = [];
    flushSync(() => { setSelect(selectOf(".pdf"), "externalDefault"); });
    check(json(fileActions) === json([{ type: "set", extension: ".pdf", choice: "externalDefault" }]), "筛选下仍可改打开方式");
    file = { ...file, choices: { ...file.choices, ".pdf": "externalDefault" } };
    render();
    check(filterField().value === "pdf" && fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf", "记忆回帧保留筛选与可见行");
    check(selectOf(".pdf").value === "externalDefault", "筛选下记忆回显");

    // 筛选无匹配（列表未渲染，listRef 为空）时添加新类型：仍提交 add，回帧后清掉筛选并展示 / 聚焦新增行。
    flushSync(() => { setInput(filterField(), "zzz"); });
    check(fileRows().length === 0 && visiblePanel().querySelector("ul.file-preferences-list") === null, "无匹配时列表未渲染");
    fileActions = [];
    scrolled.length = 0;
    const addUnderFilter = one<HTMLInputElement>("input.file-preferences-input");
    addUnderFilter.focus();
    flushSync(() => { setInput(addUnderFilter, "CSV"); });
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(json(fileActions) === json([{ type: "add", extension: ".csv" }]), "筛选无匹配时仍提交添加");
    fileActions = [];
    file = { ...file, extensions: [...file.extensions, ".csv"] };
    render();
    check(filterField().value === "" && fileRows().length === 4, "添加成功清掉无匹配筛选并显示新增行");
    check(rowStatus(".csv") === "ask", "新增行可见且为每次询问");
    check(scrolled.includes(".csv"), "无匹配筛选下新增行滚入可见区");
    check(document.activeElement === selectOf(".csv"), "无匹配筛选下添加仍把焦点交给新行");

    // 匹配当前筛选的新类型：保留筛选，同样展示 / 聚焦新增行。
    flushSync(() => { setInput(filterField(), "p"); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.pptx", "筛选 p 只留含 p 的类型");
    fileActions = [];
    scrolled.length = 0;
    const addMatchingFilter = one<HTMLInputElement>("input.file-preferences-input");
    addMatchingFilter.focus();
    flushSync(() => { setInput(addMatchingFilter, "PNG"); });
    flushSync(() => { one<HTMLFormElement>("form.file-preferences-add").requestSubmit(); });
    check(json(fileActions) === json([{ type: "add", extension: ".png" }]), "匹配筛选时仍提交添加");
    file = { ...file, extensions: [...file.extensions, ".png"] };
    render();
    check(filterField().value === "p" && fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".pdf,.pptx,.png", "匹配筛选时保留筛选并显示新增行");
    check(scrolled.includes(".png") && document.activeElement === selectOf(".png"), "匹配筛选时新增行滚入可见区并获得焦点");

    // 筛选下键盘删除：发 remove，焦点交回添加框，筛选保持；删后无匹配给筛选提示。
    flushSync(() => { setInput(filterField(), "pdf"); });
    fileActions = [];
    const removeFiltered = fileRow(".pdf").querySelector<HTMLButtonElement>("button[aria-label]")!;
    removeFiltered.focus();
    click(removeFiltered);
    check(json(fileActions) === json([{ type: "remove", extension: ".pdf" }]), "筛选下仍可移除类型");
    check(document.activeElement === one<HTMLInputElement>("input.file-preferences-input"), "筛选下键盘移除后焦点仍交回添加框");
    const choicesAfterFilteredRemove = { ...file.choices };
    delete choicesAfterFilteredRemove[".pdf"];
    file = {
      ...file,
      extensions: file.extensions.filter((extension) => extension !== ".pdf"),
      choices: choicesAfterFilteredRemove,
    };
    render();
    check(filterField().value === "pdf" && fileRows().length === 0, "删除回帧后筛选保留且不再显示已删行");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesFilterNoMatch, "删除后无匹配仍给筛选提示");
    flushSync(() => { setInput(filterField(), ""); });
    check(fileRows().map((row) => row.getAttribute("data-file-extension")).join(",") === ".md,.pptx,.csv,.png", "清空筛选显示删除后的全部类型");

    // 未添加任何类型时仍保留筛选框，但空态优先于无匹配提示。
    open(toolbar, { extensions: [], choices: {}, available: ["vscode", "vscodeReal"], openRealFileOnClick: false }, zh);
    click(tabs()[1]!);
    check(one<HTMLInputElement>("input.file-preferences-filter") !== null, "无已配置类型时筛选框仍在标题右方");
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesNone, "未添加任何类型时显示空态");
    flushSync(() => { setInput(one<HTMLInputElement>("input.file-preferences-filter"), "pdf"); });
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === zh.filePreferencesNone, "空清单输入筛选仍显示尚未添加");

    // 英文筛选占位、可访问名与无匹配提示。
    open(toolbar, { extensions: [".pdf", ".pptx"], choices: {}, available: ["vscode", "vscodeReal"], openRealFileOnClick: true }, en);
    click(tabs()[1]!);
    const enFilter = one<HTMLInputElement>("input.file-preferences-filter");
    check(enFilter.getAttribute("placeholder") === "Filter file types" && en.filePreferencesFilter === "Filter file types", "英文筛选占位");
    check(enFilter.getAttribute("aria-label") === en.filePreferencesFilter && en.filePreferencesFilter === "Filter file types", "英文筛选可访问名");
    flushSync(() => { setInput(enFilter, "zzz"); });
    check(visiblePanel().querySelector(".file-preferences-empty")?.textContent === "No matching file types." && en.filePreferencesFilterNoMatch === "No matching file types.", "英文无匹配提示");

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
  } finally {
    flushSync(() => root.render(null));
    host.remove();
  }
  return { checks };
}
