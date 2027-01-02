/** 使用生产 ToolRow 及实际开合端口；几何尺寸由窄侧栏预览另验。 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { ToolRoutingCases } from "./toolRouting.test";
import type { ToolCallView } from "../src/shared/chat";
import { diffClipboardText } from "../src/shared/diff";
import { ToolRow } from "../src/webview/components/Rows";
import { dictionaryFor, LocaleContext, TextsContext, type Locale } from "../src/webview/texts";

export function run(wire: string): void {
  const samples: ToolRoutingCases = JSON.parse(wire);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sent: unknown[] = [];
  Object.assign(window, { acquireVsCodeApi: () => ({ postMessage: (message: unknown) => sent.push(message) }) });
  /**
   * 所有工具节点共用的结构契约：一个统一外框、每个分区抬头在滚动区之外、
   * 复制按钮只属于有可见正文的分区。渲染后的 DOM 直接查，不靠源码正则。
   */
  function auditFrame(label: string): HTMLElement {
    const fail = (why: string): never => {
      throw new Error(`${label} 布局：${why}`);
    };
    const detail = host.querySelector<HTMLElement>(".row-body.tool-detail");
    if (detail === null) return fail("缺少唯一 .row-body.tool-detail 外框");
    const row = detail.closest<HTMLElement>(".row");
    if (row === null) return fail("tool-detail 不在工具行内");
    if (row.querySelectorAll(".row-body").length !== 1) {
      fail("展开体只允许一个 .row-body，不能再出现第二层框");
    }
    if (detail.querySelector(".row-body") !== null) fail("统一外框内不能再嵌套 .row-body");
    if (
      host.querySelector(
        ".io-card, .tool-special, .tool-special-copy-actions, .extra-io-card, .extra-code-nested, " +
          ".extra-code-scroll, .row-running, .node-copy-actions",
      ) !== null
    ) {
      fail("不得残留旧的 io-card / tool-special / 专用复制动作 / 独立 row-running 结构");
    }
    const sections = [...detail.querySelectorAll<HTMLElement>(".tool-section")];
    if (sections.length === 0) fail("统一外框内没有任何 .tool-section");
    for (const section of sections) {
      const direct = [...section.children];
      const heads = direct.filter((child) => child.classList.contains("tool-section-head"));
      const bodies = direct.filter((child) => child.classList.contains("tool-section-body"));
      if (bodies.length !== 1) {
        fail(`section ${section.className} 必须有且仅有一个直接 .tool-section-body`);
      }
      const body = bodies[0] as HTMLElement;
      if (heads.length > 1) fail(`section ${section.className} 最多一个 .tool-section-head`);
      if (heads.length === 1) {
        if (section.firstElementChild !== heads[0]) {
          fail(`section ${section.className} 的抬头必须排在正文之前`);
        }
        if (body.contains(heads[0]!)) fail(`section ${section.className} 的抬头不能在滚动区内`);
      }
      if (body.querySelector(".tool-section-head, .io-label, .tool-card-banner, .diff-lang-bar") !== null) {
        fail(`section ${section.className} 的滚动区内出现标题`);
      }
    }
    for (const button of detail.querySelectorAll<HTMLButtonElement>("button.icon-btn")) {
      const section = button.closest<HTMLElement>(".tool-section");
      if (section === null) fail("复制按钮必须属于可见的 .tool-section，不能孤立在框里");
      const body = [...section!.children].find((child) => child.classList.contains("tool-section-body")) as
        | HTMLElement
        | undefined;
      if (body === undefined || (body.textContent ?? "").trim() === "") {
        fail("复制按钮对应的 section 没有可见正文");
      }
    }
    return detail;
  }
  /**
   * 展开体的分支期望：通用回退只有 IN/OUT 两段；专用正文给出必须命中的结构标志，
   * 以及（仅）允许出现的 IN/OUT 段。`io-label` 只属于 `IoSection`（通用与专用共用）
   * 与 write 原文预览，因此它能钉住「专用正文与通用 IN/OUT 互斥」。
   */
  type LabelKey = "toolInput" | "toolOutput" | "toolWritePreview";
  type ExpectedBody =
    | { kind: "generic" }
    | { kind: "dedicated"; marker: string; labels: LabelKey[] };
  const genericBody: ExpectedBody = { kind: "generic" };
  const dedicatedBody = (marker: string, ...labels: LabelKey[]): ExpectedBody =>
    ({ kind: "dedicated", marker, labels });
  /** 通用回退里不该出现的专用正文标志（工具卡 / 详情 / 差异 / 预览 / 代码 / 文件目标）。 */
  const dedicatedMarkers =
    ".tool-card, .td-root, .extra-timeline-card, .skill-section, .present-section, .todo-detail, " +
    ".diff, .write-preview, .code-block, .patch-targets-section";

  function inspect(tool: ToolCallView, locale: Locale, expectedBody: ExpectedBody, expected: string): string {
    const check = (ok: unknown, why: string) => {
      if (!ok) throw new Error(`${tool.name} (${locale}/${tool.status}): ${why}：${host.textContent}`);
    };
    const texts = dictionaryFor(locale);
    let open = false;
    function render() {
      root.render(<LocaleContext.Provider value={locale}><TextsContext.Provider value={dictionaryFor(locale)}>
        <ToolRow key={tool.id} tool={tool} node={{ open, openedWhileActive: false,
          setOpen: (next) => { open = next; render(); },
        }} />
      </TextsContext.Provider></LocaleContext.Provider>);
    }
    flushSync(render);
    const head = () => host.querySelector<HTMLButtonElement>("button.row-head");
    check(head()?.getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "初始必须收起");
    if (tool === samples.output) check(head()?.textContent?.includes("j1 · "), "折叠摘要必须携带执行状态");
    if (tool === samples.webSearchByImage) {
      check(head()?.textContent?.includes(texts.toolWebSearch) && head()?.textContent?.includes(texts.webSearchByImage),
        "纯图无查询搜索的折叠摘要必须本地化，不显示图片 id 或只读路径");
    }
    if (tool === samples.patch) {
      const targets = head()!.querySelectorAll<HTMLElement>("[data-row-file-target]");
      check(targets.length === 2 && !head()!.querySelector("button, [role=link]"), "补丁行只有两个打开目标，无嵌套控件");
      for (const [target, key, path] of [[0, "ctrlKey", "src/a.ts"], [1, "metaKey", "src/c.ts"], [1, "altKey", "src/c.ts"]] as const) {
        flushSync(() => targets[target].dispatchEvent(new MouseEvent("click", { bubbles: true, [key]: true })));
        const message = sent.pop() as { type: string; path: string; real?: boolean; diff?: boolean } | undefined;
        check(message?.type === "openFile" && message.path === path && message.diff === false && message.real === (key === "altKey" ? true : undefined), "修饰键必须准确打开指定目标");
        check(head()?.getAttribute("aria-expanded") === "false" && !sent.length, "修饰键不开合且只发送一次");
      }
      const misses = [
        head()!.querySelector<HTMLElement>(".row-file-target-from"),
        ...head()!.querySelectorAll<HTMLElement>(".row-file-target-static"),
        head()!.querySelector<HTMLElement>(".row-file-targets"),
        head()!,
      ];
      check(misses.length === 4 && misses.every((target) => target !== null),
        "补丁行应同时呈现旧路径、删除项、分隔区和空白行头");
      for (const target of misses) {
        for (const key of ["ctrlKey", "metaKey", "altKey"] as const) {
          sent.length = 0;
          flushSync(() => target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, [key]: true })));
          check(!sent.length && head()?.getAttribute("aria-expanded") === "false",
            "多文件补丁修饰键未命中可打开目标不得打开文件或切换开合");
        }
      }
      flushSync(() => targets[0].click());
      check(host.querySelectorAll("button.tool-patch-link").length === 2 && !sent.length, "普通单击只展开，可用键盘访问目标");
      flushSync(() => head()?.click());
    }
    if (samples.generic.includes(tool)) {
      check(host.querySelector(".row-title")?.textContent === dictionaryFor(locale).toolGeneric &&
        head()?.textContent?.includes(`${tool.name} · `), "通用行的工具名应在摘要中");
    }
    flushSync(() => head()?.click());
    check(head()?.getAttribute("aria-expanded") === "true", "普通单击必须展开");
    if (tool === samples.output) check(host.querySelector(".row-detail")?.textContent === "j1", "展开后状态只在正文显示");
    const detail = auditFrame(`${tool.name} (${locale}/${tool.status})`);
    const body = detail.textContent ?? "";
    check(body.trim() && body.includes(expected), `展开体应包含 ${expected}`);
    if (tool === samples.webSearchImages) {
      const images = [...detail.querySelectorAll<HTMLImageElement>(".tool-card-tile-image")];
      check(images.length === 2 && images[0]?.getAttribute("src") === "https://images.example.com/thumb.webp" &&
        images[1]?.getAttribute("src") === "https://images.example.com/other.jpg",
        "缩略图优先 https，http 缩略图回退到 https 原图，网络图片不加载 http");
      check(images.every((image) => image.getAttribute("referrerpolicy") === "no-referrer"),
        "网络缩略图必须使用 no-referrer");
      check(detail.querySelectorAll(".tool-card-tile").length === 3 && detail.querySelectorAll(".tool-card-source").length === 1,
        "图片来源画网格，普通来源仍画编号列表");
      check(detail.querySelector(".tool-card-tile-alt")?.textContent === "Plain image",
        "没有 https 图片地址时保留替代文本回退");
      const hrefs = [...detail.querySelectorAll("a")].map((link) => link.getAttribute("href"));
      check(hrefs.includes("http://plain.example.org/photo") && !hrefs.some((href) => href?.startsWith("javascript:")),
        `来源链接允许 http(s)，危险协议不成为 href：${JSON.stringify(hrefs)}`);
    }
    if (tool === samples.output) {
      const code = detail.querySelector(".td-body.is-single-code .td-code .code-block");
      check(
        code !== null && code.querySelector(".code-block-head button.icon-btn") !== null &&
          code.querySelector(".code-block-body") !== null,
        "job_output 的代码块保留抬头复制，正文独立滚动",
      );
    }
    if (tool === samples.terminalCard) {
      const commands = detail.querySelector(".tool-card-commandlines");
      check(
        commands !== null && commands.closest(".tool-card-banner") !== null && commands.querySelector("button") === null,
        "终端长命令只在横幅内的命令行区滚动，状态与复制按钮留在滚动区外",
      );
    }
    const labels = [...detail.querySelectorAll(".io-label")].map((label) => label.textContent ?? "");
    if (expectedBody.kind === "generic") {
      check(detail.querySelector(dedicatedMarkers) === null, "通用回退不得混入专用正文");
      check(
        labels.length === 2 && labels[0] === texts.toolInput && labels[1] === texts.toolOutput,
        `通用回退应只有输入 / 输出两段，实际 ${JSON.stringify(labels)}`,
      );
    } else {
      check(
        detail.querySelector(expectedBody.marker) !== null,
        `没有走到专用正文分支，缺少 ${expectedBody.marker}`,
      );
      const want = expectedBody.labels.map((key) => texts[key]);
      check(
        JSON.stringify(labels) === JSON.stringify(want),
        `专用正文的 IN/OUT 段应为 ${JSON.stringify(want)}，实际 ${JSON.stringify(labels)}（不得混入通用 IN/OUT）`,
      );
    }
    if (tool.output?.includes("<b>raw</b>")) check(!host.querySelector(".row-body b"), "结果中的标签必须当作文本");
    flushSync(() => head()?.click());
    check(head()?.getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "再次单击应收起正文");
    return body;
  }
  /** 程序从在途到结算始终只有一个节点；清单与单项详情共用阅读框。 */
  function inspectProgram(locale: Locale): void {
    const { active, done } = samples.program;
    const texts = dictionaryFor(locale);
    let open = false;
    let openedWhileActive = false;
    let tool = active;
    let skillPaths: ReadonlyMap<string, string> | undefined;
    function render() {
      root.render(<LocaleContext.Provider value={locale}><TextsContext.Provider value={texts}>
        <ToolRow key={tool.id} tool={tool} skillPaths={skillPaths} node={{ open, openedWhileActive,
          setOpen: (next, running) => { open = next; openedWhileActive = next && !!running; render(); },
        }} />
      </TextsContext.Provider></LocaleContext.Provider>);
    }
    function check(ok: unknown, why: string) {
      if (!ok) throw new Error(`PTC (${locale}) ${why}：${host.textContent}`);
    }
    const click = (selector: string) => {
      const button = host.querySelector<HTMLButtonElement>(selector);
      if (!button || button.disabled) throw new Error(`PTC (${locale}) 找不到可用按钮 ${selector}`);
      flushSync(() => button.click());
    };
    const singleFrame = () => check(host.querySelectorAll(".row-head").length === 1 &&
      host.querySelectorAll(".row-body.tool-detail").length === 1, "子调用不能再套一个工具节点");
    flushSync(render);
    check(host.textContent?.includes("b.ts") && !host.querySelector(".row-body"), "收起时仍显示当前动作");
    // jsdom 不做布局，赋予非零滚动高度来区分分区的初始置顶与贴底。
    const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
    Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => 500 });
    try {
      click("button.row-head");
      click(".ptc-sub-row");
      const readTop = () => host.querySelector<HTMLElement>(".tool-card.is-read .tool-card-body")?.scrollTop;
      const outputTop = () => [...host.querySelectorAll<HTMLElement>(".io-body")]
        .find(body => body.textContent?.includes("missing source"))?.scrollTop;
      check(openedWhileActive && readTop() === 0, "程序运行中打开，已完成的子项仍从顶部读起");
      // 模拟强制展开时根节点没有手动打开记录，切到在途子项后仍要记住贴底。
      openedWhileActive = false;
      flushSync(render);
      click(".ptc-sub-next");
      tool = done;
      flushSync(render);
      check(outputTop() === 500, "切到在途子项，结算后新出现的输出贴底");
      click(".ptc-sub-prev");
      click(".ptc-sub-next");
      check(outputTop() === 0, "重新进入已完成的子项时重置贴底意图");
      click("button.row-head");
    } finally {
      Object.defineProperty(Element.prototype, "scrollHeight", height);
    }
    tool = done;
    flushSync(render);
    check(tool.status === "ok" && host.textContent?.includes("Inspect sources"), "子调用失败不覆盖程序描述或状态");
    check(host.querySelector(".ptc-summary")?.textContent === texts.ptcSummary("read", 2, 1), "同类动作计数和失败数");
    click("button.row-head");
    singleFrame();
    check(!host.querySelector("[role=tablist], [role=tab], .code-block, .io-section") &&
      !host.textContent?.includes("program result"), "直接显示清单，不显示栏目栏、程序源码或总输出");
    check(host.querySelectorAll(".ptc-sub-row").length === 2 &&
      host.querySelector('[data-ptc-subcall-status="error"]')?.textContent?.includes("b.ts"), "清单保留失败项");
    const list = host.querySelector<HTMLElement>(".ptc-sub-list-body")!;
    list.scrollTop = 25;
    const openFile = (selector: string, modifiers: MouseEventInit, path: string, line?: number) => {
      sent.length = 0;
      const target = host.querySelector<HTMLElement>(selector);
      if (!target) throw new Error(`PTC 缺少文件入口 ${selector}`);
      flushSync(() => target.dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers })));
      const message = sent.pop() as { type: string; path: string; line?: number; real?: boolean; diff?: boolean } | undefined;
      check(message?.type === "openFile" && message.path === path && message.line === line && message.diff === false &&
        message.real === (modifiers.altKey ? true : undefined) && !sent.length, `${selector} 应仅打开 ${path} 的指定位置`);
    };
    check(done.subCalls?.[0]?.filePath === "/exec/a.ts", "过线后保留子调用绝对路径");
    openFile(".ptc-sub-row", { ctrlKey: true }, "/exec/a.ts", 3);
    openFile(".ptc-sub-target", { metaKey: true }, "/exec/a.ts", 3);
    openFile(".ptc-sub-row", { altKey: true }, "/exec/a.ts", 3);
    check(list.isConnected && list.scrollTop === 25 && list.querySelector(".ptc-sub-target")?.getAttribute("title")?.includes("\n"),
      "修饰键不改变清单位置，文件名悬停也提示打开动作");
    click(".ptc-sub-row");
    singleFrame();
    check(auditFrame("PTC read").querySelector(".tool-card.is-read")?.textContent?.includes("marker"), "读取详情复用读取卡");
    openFile("button.ptc-sub-detail-title", {}, "/exec/a.ts", 3);
    click(".ptc-sub-next");
    check(host.textContent?.includes("missing source") && !host.querySelector(".tool-card.is-read"), "下一项仅展示出错详情");
    check(!host.querySelector("button.ptc-sub-detail-title"), "无可靠目标的详情不沿用上一项动作");
    click(".ptc-sub-prev");
    click(".ptc-sub-back");
    check(host.querySelector<HTMLElement>(".ptc-sub-list-body")?.scrollTop === 25 &&
      document.activeElement === host.querySelector(".ptc-sub-row"), "返回后恢复滚动位置和焦点");
    click(".ptc-sub-row");
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    flushSync(() => { host.querySelector(".ptc-sub-back")!.dispatchEvent(escape); });
    check(escape.defaultPrevented && host.querySelector(".ptc-sub-list"), "详情导航消费 Esc 并返回清单");
    const failed = host.querySelector<HTMLElement>('[data-ptc-subcall-status="error"]')!;
    check(!failed.title, "相对参数不能产生嵌套文件提示");
    flushSync(() => failed.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })));
    check(!sent.length && host.textContent?.includes("missing source"), "无目标时只进入详情");
    click(".ptc-sub-back");
    tool = samples.program.files;
    flushSync(render);
    const skill = '[data-ptc-subcall-id="skill"]';
    check(!host.querySelector(`${skill}.is-file-openable`), "技能目录未到时不推测路径");
    skillPaths = new Map([["build", "/skills/build/SKILL.md"]]);
    flushSync(render);
    openFile(skill, { ctrlKey: true }, "/skills/build/SKILL.md");
    for (const key of ["ctrlKey", "metaKey", "altKey"] as const) {
      openFile('[data-row-file-target="/exec/c.ts"]', { [key]: true }, "/exec/c.ts");
    }
    check(host.querySelectorAll(".ptc-sub-row [data-row-file-target]").length === 1, "补丁的相对路径、旧路径与删除项不可打开");
    const patchRow = '[data-ptc-subcall-id="apply_patch"]';
    const patchStatics = [...host.querySelectorAll<HTMLElement>(`${patchRow} .row-file-target-static`)];
    const patchMisses = [
      host.querySelector<HTMLElement>(`${patchRow} .row-file-target-from`),
      ...patchStatics,
      host.querySelector<HTMLElement>(`${patchRow} .row-file-targets`),
      host.querySelector<HTMLElement>(patchRow),
    ];
    check(patchStatics.length === 2 && patchMisses.every((target) => target !== null),
      "单个可打开目标的多行补丁应呈现相对路径、旧路径、删除项、分隔区与行本身");
    for (const target of patchMisses) {
      for (const key of ["ctrlKey", "metaKey", "altKey"] as const) {
        sent.length = 0;
        flushSync(() => target!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, [key]: true })));
        check(!sent.length && host.querySelector(".ptc-sub-list") !== null && host.querySelector(".ptc-sub-back") === null,
          "多行补丁修饰键未命中可打开目标不得打开文件或切换详情");
      }
    }
    const allUnopenableSelector = '[data-ptc-subcall-id="patch-unopenable"]';
    const unopenableRow = host.querySelector<HTMLElement>(allUnopenableSelector);
    check(unopenableRow !== null && host.querySelector(`${allUnopenableSelector} [data-row-file-target]`) === null &&
      !unopenableRow.classList.contains("is-file-openable"), "全部不可打开的多文件补丁没有文件入口也不声称可打开");
    for (const key of ["ctrlKey", "metaKey", "altKey"] as const) {
      sent.length = 0;
      flushSync(() => unopenableRow!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, [key]: true })));
      check(!sent.length && host.querySelector(".ptc-sub-list") !== null && host.querySelector(".ptc-sub-back") === null,
        "全部不可打开的多文件补丁修饰键不得打开文件或切换详情");
    }
    click(patchRow);
    check(host.querySelector(".ptc-sub-back") !== null, "普通点击多行补丁子调用仍进入详情");
    click(".ptc-sub-back");
    click(allUnopenableSelector);
    check(host.querySelector(".ptc-sub-back") !== null, "普通点击全部不可开补丁子调用仍进入详情");
    click(".ptc-sub-back");
    click("button.row-head");
    check(!host.querySelector(".row-body"), "原有行头仍可收起程序");

    // 同一份投影分别单步展开和嵌入程序，比较可见正文及复制内容。
    check(samples.question.question?.state === "answered", "问卷样本应投影出已回答记录");
    for (const sample of [samples.readCard, samples.terminalCard, samples.writeDiff, samples.readImage,
      samples.editError, samples.skill, samples.question]) {
      const content = (nested: boolean) => {
        tool = nested ? { ...done, subCalls: [sample] } : sample;
        open = true;
        flushSync(render);
        if (nested) {
          click(".ptc-sub-row");
          singleFrame();
        } else if (sample.question) click("button.row-head");
        const body = host.querySelector<HTMLElement>(sample.question && !nested
          ? ".question.is-record" : ".row-body.tool-detail")!;
        const parts = body.querySelectorAll(sample.question ? ".question-item" : ".tool-section");
        check(parts.length > 0, `${sample.name} 应显示实际正文`);
        if (sample.question) check(body.querySelector(".question-option.is-selected")?.textContent?.includes("要"), "显示已选答案");
        sent.length = 0;
        for (const part of parts) {
          for (const button of part.querySelectorAll<HTMLButtonElement>("button.icon-btn")) {
            if ([texts.copy, texts.toolCopyInput, texts.toolCopyOutput].includes(button.title)) {
              flushSync(() => button.click());
            }
          }
        }
        return JSON.stringify({ text: [...parts].map(part => part.textContent), copied: sent.splice(0) });
      };
      check(content(false) === content(true), `${sample.name} 单步与子调用正文、复制载荷不同`);
    }
  }
  function copyCheck(
    tool: ToolCallView,
    locale: Locale,
    expected: { input?: string; output?: string; copies?: string[] },
  ): string[] {
    const texts = dictionaryFor(locale);
    const copied: string[] = [];
    let open = false;
    function render() {
      root.render(<LocaleContext.Provider value={locale}><TextsContext.Provider value={texts}>
        <ToolRow key={`${tool.id}:copy`} tool={tool} node={{ open, openedWhileActive: false,
          setOpen: (next) => { open = next; render(); },
        }} />
      </TextsContext.Provider></LocaleContext.Provider>);
    }
    const check = (ok: unknown, why: string) => {
      if (!ok) throw new Error(`${tool.name} (${locale}/${tool.status}) 复制：${why}：${host.textContent}`);
    };
    const clickAndExpect = (button: HTMLButtonElement, text: string, why: string) => {
      sent.length = 0;
      flushSync(() => button.click());
      const messages = sent.splice(0);
      check(
        messages.length === 1 &&
          (messages[0] as { type?: string; text?: string }).type === "copy" &&
          (messages[0] as { text?: string }).text === text,
        `${why} 应复制 ${JSON.stringify(text)}，实际 ${JSON.stringify(messages)}`,
      );
      copied.push((messages[0] as { text?: string }).text ?? "");
    };
    flushSync(render);
    check(!host.querySelector(".tool-special-copy-actions, .node-copy-actions"), "折叠态不应渲染复制动作");
    flushSync(() => host.querySelector<HTMLButtonElement>("button.row-head")?.click());
    const detail = auditFrame(`${tool.name} (${locale}/${tool.status}) 复制`);
    const buttons = [...detail.querySelectorAll<HTMLButtonElement>("button.icon-btn")];
    for (const button of buttons) {
      check(
        button.title !== "" && button.getAttribute("aria-label") === button.title,
        `复制按钮的 title 与 aria-label 必须一致：${JSON.stringify(button.title)} / ${JSON.stringify(button.getAttribute("aria-label"))}`,
      );
    }
    const expectTitle = (title: string, text: string | undefined, label: string) => {
      const matches = buttons.filter((button) => button.title === title && button.getAttribute("aria-label") === title);
      if (text === undefined) {
        check(matches.length === 0, `${label} 不可见时不得出现按钮，实际 ${matches.length} 枚`);
        return;
      }
      check(matches.length === 1, `${label} 可见时必须有且仅有一枚按钮，实际 ${matches.length} 枚`);
      clickAndExpect(matches[0]!, text, label);
    };
    // 输入 / 输出复制只挂在各自可见的 io-section 抬头；隐藏段不出现按钮。
    expectTitle(texts.toolCopyInput, expected.input, "复制输入");
    expectTitle(texts.toolCopyOutput, expected.output, "复制输出");
    // 局部复制（预览 / diff / 源码 / 工具卡 / 详情代码块 / present / skill）用通用「复制」标题。
    const local = buttons.filter((button) => button.title === texts.copy && button.getAttribute("aria-label") === texts.copy);
    const wantLocal = expected.copies ?? [];
    check(local.length === wantLocal.length, `局部复制按钮数量 ${local.length}，应为 ${wantLocal.length}`);
    for (let index = 0; index < wantLocal.length; index += 1) {
      clickAndExpect(local[index]!, wantLocal[index]!, `局部复制 #${index + 1}`);
    }
    const known = new Set([texts.toolCopyInput, texts.toolCopyOutput, texts.copy]);
    check(
      buttons.every((button) => known.has(button.title)),
      `出现未预期的复制按钮：${buttons.map((button) => button.title).join(", ")}`,
    );
    for (const button of buttons) {
      const section = button.closest<HTMLElement>(".tool-section")!;
      const head = [...section.children].find((child) => child.classList.contains("tool-section-head"));
      const inHead = head !== undefined && head.contains(button);
      check(inHead || button.closest(".tool-section-body") !== null, "复制按钮必须在可见段的抬头或正文内");
    }
    flushSync(() => host.querySelector<HTMLButtonElement>("button.row-head")?.click());
    check(!host.querySelector(".row-body"), "复制操作不改变再次单击收起");
    return copied;
  }
  function noUnusedInputParse(tool: ToolCallView, open: boolean): void {
    const original = JSON.parse;
    let hits = 0;
    (JSON as { parse: typeof JSON.parse }).parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      if (text === tool.input) hits++;
      return original.call(JSON, text, reviver);
    }) as typeof JSON.parse;
    try {
      flushSync(() => {
        root.render(<LocaleContext.Provider value="zh"><TextsContext.Provider value={dictionaryFor("zh")}>
          <ToolRow key={`${tool.id}:parse`} tool={tool} node={{ open, openedWhileActive: false, setOpen: () => {} }} />
        </TextsContext.Provider></LocaleContext.Provider>);
      });
    } finally {
      (JSON as { parse: typeof JSON.parse }).parse = original;
    }
    if (hits !== 0) throw new Error(`${tool.name}: ${open ? "展开" : "折叠"}态为不显示的输入额外解析了参数 JSON`);
  }
  function singlePatchToggle(): void {
    const input = JSON.stringify({
      input: ["*** Begin Patch", "*** Add File: src/only.ts", "+one", "*** End Patch"].join("\n"),
    });
    const running: ToolCallView = {
      id: "call-single-patch",
      name: "apply_patch",
      title: "",
      detail: "src/only.ts",
      command: "src/only.ts",
      status: "running",
      input,
      output: "",
    };
    const settled: ToolCallView = {
      ...running,
      status: "ok",
      output: "Success. Updated the following files:",
    };
    const texts = dictionaryFor("zh");
    const inspected: string[] = [];
    let current = running;
    let open = false;
    let withCallback = true;
    function render() {
      root.render(<LocaleContext.Provider value="zh"><TextsContext.Provider value={texts}>
        <ToolRow key={current.id} tool={current} node={{ open, openedWhileActive: false,
          setOpen: (next) => { open = next; render(); },
        }} {...(withCallback ? { onInspectCall: (callId: string) => { inspected.push(callId); } } : {})} />
      </TextsContext.Provider></LocaleContext.Provider>);
    }
    const check = (ok: unknown, why: string) => {
      if (!ok) throw new Error(`单文件补丁开合（${current.status}/${withCallback ? "有回调" : "无回调"}）：${why}：${host.innerHTML}`);
    };
    const head = () => host.querySelector<HTMLButtonElement>("button.row-head")!;
    const click = () => { flushSync(() => head().click()); };
    flushSync(render);
    check(head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "初始必须收起");
    click();
    check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-running-section") !== null, "运行中点击行头必须能展开状态体");
    current = settled;
    flushSync(render);
    check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-inspect") !== null, "运行中展开后结算仍保持展开并可访问查看按钮");
    check(
      host.querySelectorAll(".io-section").length === 2 &&
        (host.textContent ?? "").includes("Success. Updated") &&
        (host.textContent ?? "").includes("Begin Patch"),
      "成功且无 diff 保留通用 IN/OUT 与成功回执",
    );
    click();
    check(head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "结算后点击行头必须能收起");
    click();
    check(head().getAttribute("aria-expanded") === "true", "收起后再次点击必须能展开");
    const inspectButton = host.querySelector<HTMLButtonElement>("button.row-inspect");
    check(inspectButton !== null, "展开后存在查看轨迹按钮");
    flushSync(() => inspectButton!.click());
    check(inspected.length === 1 && inspected[0] === "call-single-patch", "查看按钮回调收到本次调用 id");

    // 没有落点回调：输入输出仍是可展示正文，结算后照常可展开。
    withCallback = false;
    open = false;
    flushSync(render);
    check(
      head().getAttribute("aria-expanded") === "false" && !head().classList.contains("is-static"),
      "无回调时输入输出仍让行保持可开合",
    );
    click();
    check(
      head().getAttribute("aria-expanded") === "true" && host.querySelectorAll(".io-section").length === 2,
      "无回调时展开显示输入输出",
    );
    // 无回调时运行中手动展开，结算后保留输入输出而不是空壳。
    current = running;
    flushSync(render);
    check(open === true && host.querySelector(".row-running-section") !== null, "无回调时运行中仍可手动展开状态体");
    current = settled;
    flushSync(render);
    check(
      host.querySelectorAll(".io-section").length === 2 && !host.querySelector(".row-inspect"),
      "无回调时结算后仍显示输入输出且不出现轨迹按钮",
    );
  }
  /**
   * 只有轨迹入口的行：专用体没有可展示内容（office 缺 output），或通用工具既无输入也无输出。
   * 只要有落点回调就必须可开合；展开后只有页脚里的查看按钮，没有空 section，也没有多余横线。
   */
  function inspectOnlyToggle(): void {
    const texts = dictionaryFor("zh");
    const onlyOffice: ToolCallView = {
      id: "call-inspect-only-office",
      name: "document_convert",
      title: "",
      detail: "report.docx",
      status: "ok",
      input: JSON.stringify({ input: "/w/report.docx", format: "pdf" }),
      output: "",
      extra: { kind: "office", action: "render", state: "ok", summary: "report.docx" },
    };
    const onlyGeneric: ToolCallView = {
      id: "call-inspect-only-generic",
      name: "plugin_manager",
      title: "",
      detail: "",
      status: "ok",
      input: "",
      output: "",
    };
    for (const tool of [onlyOffice, onlyGeneric]) {
      const inspected: string[] = [];
      let open = false;
      let withCallback = true;
      function render() {
        root.render(<LocaleContext.Provider value="zh"><TextsContext.Provider value={texts}>
          <ToolRow key={tool.id} tool={tool} node={{ open, openedWhileActive: false,
            setOpen: (next) => { open = next; render(); },
          }} {...(withCallback ? { onInspectCall: (callId: string) => { inspected.push(callId); } } : {})} />
        </TextsContext.Provider></LocaleContext.Provider>);
      }
      const check = (ok: unknown, why: string) => {
        if (!ok) throw new Error(`${tool.name} 仅轨迹入口：${why}：${host.innerHTML}`);
      };
      const head = () => host.querySelector<HTMLButtonElement>("button.row-head")!;
      const click = () => { flushSync(() => head().click()); };
      flushSync(render);
      check(head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "初始必须收起");
      check(!head().classList.contains("is-static"), "只有轨迹入口时行头仍必须可开合");
      click();
      check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-body.tool-detail") !== null, "展开后显示唯一统一外框");
      const footer = host.querySelector(".row-body.tool-detail > .tool-detail-footer");
      check(
        footer !== null && footer.querySelector("button.btn.btn-ghost.row-inspect") !== null,
        "展开体只有页脚里的轨迹入口按钮",
      );
      check(host.querySelector(".tool-section") === null, "没有可展示分区时不得渲染空 section");
      check(host.querySelector(".row-body.tool-detail")?.firstElementChild === footer, "页脚是首个直接子项，不出现多余分隔横线");
      flushSync(() => footer!.querySelector<HTMLButtonElement>("button.row-inspect")!.click());
      check(inspected.length === 1 && inspected[0] === tool.id, "查看按钮回调收到本次调用 id");
      click();
      check(head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "再次单击必须能收起");
      // 没有落点回调：既无正文也无动作，不应留下可展开的空壳。
      withCallback = false;
      flushSync(render);
      check(
        head().classList.contains("is-static") && head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"),
        "无回调且无正文时不可展开、无空壳",
      );
      click();
      check(open === false && !host.querySelector(".row-body"), "无回调时点击行头不得展开空壳");
    }
  }
  try {
    const empty = new Set<string>();
    for (const locale of ["zh", "en"] as const) {
      inspect(samples.jobs, locale, dedicatedBody(".td-root"), "npm run typecheck");
      const job = inspect(
        samples.output, locale,
        dedicatedBody(".td-root .td-body.is-single-code > .td-list > .td-item > .td-code > .code-block"), "hello",
      );
      if (!job.includes(dictionaryFor(locale).toolCodeBlock)) throw new Error("无语言的任务输出使用本地化代码块标题");
      inspect(samples.receipt, locale, dedicatedBody(".td-root"), "核对回放");
      inspect(
        samples.patch, locale,
        dedicatedBody(".patch-targets-section", "toolInput", "toolOutput"), "src/c.ts",
      );
      empty.add(inspect(samples.empty, locale, dedicatedBody(".td-root"), ""));
      for (const tool of [samples.failed, samples.malformed, samples.split, samples.spill, samples.noTimeline, ...samples.generic]) {
        inspect(tool, locale, genericBody, tool.output!);
      }
      inspect(samples.office, locale, dedicatedBody(".io-section", "toolOutput"), "Converted");
      const cuaBody = inspect(samples.cua, locale, dedicatedBody(".io-section", "toolInput", "toolOutput"), "clicked");
      if (!cuaBody.includes("clicked\n\nsecond")) throw new Error("cua 结果块必须用换行直接连接相邻块");
      const cuaRunBody = inspect(
        samples.cuaRun, locale, dedicatedBody(".tool-section.code-block", "toolOutput"), "Captured",
      );
      if (!cuaRunBody.includes("Captured\ndone") || cuaRunBody.includes("Captured\n\ndone")) {
        throw new Error("cua_run_code 结果块前一块已换行时不得重复补换行");
      }
      inspect(samples.timeline, locale, dedicatedBody(".extra-timeline-card"), "Ship release");
      inspect(samples.todo, locale, dedicatedBody(".todo-detail"), "Build");
      inspect(samples.present, locale, dedicatedBody(".present-section"), "Delivered a.md");
      inspect(samples.presentFailed, locale, dedicatedBody(".present-section"), "EmptyPresent: E_EMPTY");
      inspect(samples.readImage, locale, dedicatedBody(".tool-card.is-image"), "/repo/shot.png");
      inspect(samples.readImageExtra, locale, dedicatedBody(".tool-card.is-image"), "note one");
      inspect(samples.readImageBytes, locale, dedicatedBody(".tool-card.is-image"), "/repo/shot.png");
      inspect(samples.readImageNamed, locale, dedicatedBody(".tool-card.is-image"), "/repo/shot.png");
      inspect(samples.readImageDataUrl, locale, dedicatedBody(".tool-card.is-image"), "/repo/shot.png");
      inspect(samples.readImageFallback, locale, dedicatedBody(".io-section", "toolOutput"), "plain note");
      inspect(samples.writeRunning, locale, dedicatedBody(".write-preview", "toolWritePreview"), "first line");
      inspect(
        samples.writePreviewDone, locale,
        dedicatedBody(".write-preview", "toolWritePreview", "toolOutput"), "first line",
      );
      inspect(samples.writeDiff, locale, dedicatedBody(".tool-section.diff"), "first line");
      inspect(samples.readCard, locale, dedicatedBody(".tool-card.is-read"), "const a = 1;");
      inspect(samples.searchCard, locale, dedicatedBody(".tool-card.is-search"), "const a = 1;");
      inspect(
        samples.terminalCard, locale,
        dedicatedBody(".tool-card.is-terminal .tool-card-banner .tool-card-commandlines"), "ok",
      );
      inspect(samples.webSearch, locale, dedicatedBody(".tool-card.is-web-search"), "答案是 X");
      inspect(samples.webSearchImages, locale, dedicatedBody(".tool-card.is-web-search"), "Bridge at sunset");
      inspect(samples.webSearchByImage, locale, dedicatedBody(".tool-card.is-web-search"),
        dictionaryFor(locale).webNoResults);
      inspect(samples.webFetch, locale, dedicatedBody(".tool-card.is-web-fetch"), "https://example.com/a");
      inspect(samples.runCode, locale, dedicatedBody(".tool-section.code-block", "toolOutput"), "return 1 + 1;");
      inspectProgram(locale);
      inspect(samples.editError, locale, genericBody, "boom");
      inspect(samples.editErrorWithDiff, locale, dedicatedBody(".tool-section.diff", "toolOutput"), "partially applied");
      inspect(samples.skill, locale, dedicatedBody(".skill-section"), "# Build");
      // job_output 的正文是详情里的输出代码块：只保留它自己的局部复制（不带状态尾注），
      // 不再出现调用参数（屏幕上看不到）或重复的输出复制。
      copyCheck(samples.output, locale, { copies: ["hello"] });
      copyCheck(samples.writeRunning, locale, { copies: ["first line\nsecond line"] });
      copyCheck(samples.writePreviewDone, locale, {
        output: "Wrote a.ts",
        copies: ["first line\nsecond line\n"],
      });
      copyCheck(samples.writeDiff, locale, {
        copies: [diffClipboardText(samples.writeDiff.diff ?? [])],
      });
      copyCheck(samples.readCard, locale, { copies: ["const a = 1;\nreturn a;"] });
      copyCheck(samples.searchCard, locale, { copies: ["src/a.ts\n1: const a = 1;"] });
      copyCheck(samples.terminalCard, locale, { copies: ["ok"] });
      copyCheck(samples.webSearch, locale, { copies: ["答案是 X\n\n1. Example https://example.com/a"] });
      copyCheck(samples.webFetch, locale, {});
      copyCheck(samples.runCode, locale, { output: "2", copies: ["return 1 + 1;"] });
      copyCheck(samples.patch, locale, {
        input: JSON.stringify(JSON.parse(samples.patch.input!), null, 2),
        output: "Success. Updated the following files:",
      });
      copyCheck(samples.editError, locale, {
        input: JSON.stringify({ file_path: "a.ts", old_string: "old", new_string: "new" }, null, 2),
        output: "boom",
      });
      copyCheck(samples.editErrorWithDiff, locale, {
        output: "boom",
        copies: [diffClipboardText(samples.editErrorWithDiff.diff ?? [])],
      });
      copyCheck(samples.skill, locale, { copies: ["# Build\nbody"] });
      copyCheck(samples.office, locale, { output: "Converted\npage 1" });
      copyCheck(samples.cua, locale, {
        input: JSON.stringify({ method: "click", params: { target: "Save" } }, null, 2),
        output: "clicked\n\nsecond",
      });
      copyCheck(samples.cuaRun, locale, {
        output: "Captured\ndone",
        copies: ["const app = await cua.getApp();"],
      });
      copyCheck(samples.timeline, locale, {});
      copyCheck(samples.todo, locale, {});
      copyCheck(samples.present, locale, { output: "Delivered a.md" });
      copyCheck(samples.presentFailed, locale, { output: "EmptyPresent: E_EMPTY" });
      copyCheck(samples.readImage, locale, {});
      const imageCopied = copyCheck(samples.readImageExtra, locale, {
        copies: ["note one"],
      });
      if (imageCopied.some((text) => /iVBORw0KGgo=|data:image|base64|QUJD/.test(text))) {
        throw new Error("read_image 实际复制帧不得包含图片字节");
      }
      copyCheck(samples.readImageBytes, locale, {});
      copyCheck(samples.readImageNamed, locale, {});
      copyCheck(samples.readImageDataUrl, locale, {});
      copyCheck(samples.readImageFallback, locale, {
        output: "plain note",
      });
    }
    if (empty.size !== 2) throw new Error("终端空态必须随界面语言切换");
    noUnusedInputParse(samples.cua, false);
    noUnusedInputParse(samples.office, false);
    noUnusedInputParse(samples.office, true);
    noUnusedInputParse(samples.jobs, true);
    noUnusedInputParse(samples.readCard, false);
    noUnusedInputParse(samples.readCard, true);
    noUnusedInputParse(samples.terminalCard, true);
    singlePatchToggle();
    inspectOnlyToggle();
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
