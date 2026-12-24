/** 使用生产 ToolRow 及实际开合端口；几何尺寸由窄侧栏预览另验。 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { ToolRoutingCases } from "./toolRouting.test";
import type { ToolCallView } from "../src/shared/chat";
import { ToolRow } from "../src/webview/components/Rows";
import { dictionaryFor, LocaleContext, TextsContext, type Locale } from "../src/webview/texts";

export function run(wire: string): void {
  const samples: ToolRoutingCases = JSON.parse(wire);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sent: unknown[] = [];
  Object.assign(window, { acquireVsCodeApi: () => ({ postMessage: (message: unknown) => sent.push(message) }) });
  function inspect(tool: ToolCallView, locale: Locale, specialized: boolean, expected: string): string {
    const check = (ok: unknown, why: string) => {
      if (!ok) throw new Error(`${tool.name} (${locale}/${tool.status}): ${why}：${host.textContent}`);
    };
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
    if (tool === samples.patch) {
      const targets = head()!.querySelectorAll<HTMLElement>("[data-row-file-target]");
      check(targets.length === 2 && !head()!.querySelector("button, [role=link]"), "补丁行只有两个打开目标，无嵌套控件");
      for (const [target, key, path] of [[0, "ctrlKey", "src/a.ts"], [1, "metaKey", "src/c.ts"], [1, "altKey", "src/c.ts"]] as const) {
        flushSync(() => targets[target].dispatchEvent(new MouseEvent("click", { bubbles: true, [key]: true })));
        const message = sent.pop() as { type: string; path: string; real?: boolean; diff?: boolean } | undefined;
        check(message?.type === "openFile" && message.path === path && message.diff === false && message.real === (key === "altKey" ? true : undefined), "修饰键必须准确打开指定目标");
        check(head()?.getAttribute("aria-expanded") === "false" && !sent.length, "修饰键不开合且只发送一次");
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
    const body = host.querySelector(".row-body")?.textContent ?? "";
    check(body.trim() && body.includes(expected), `展开体应包含 ${expected}`);
    check(Boolean(host.querySelector(".io-card")) === !specialized, "专用正文与通用输入输出必须互斥");
    if (tool === samples.patch) check(!host.querySelector(".io-card"), "成功且无 diff 的补丁行省略通用 IN/OUT");
    if (tool.output?.includes("<b>raw</b>")) check(!host.querySelector(".row-body b"), "结果中的标签必须当作文本");
    flushSync(() => head()?.click());
    check(head()?.getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "再次单击应收起正文");
    return body;
  }
  function copyCheck(
    tool: ToolCallView,
    locale: Locale,
    expected: { input?: string; output?: string; source?: string; generic?: boolean },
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
    check(!host.querySelector(".tool-special-copy-actions"), "折叠态不应渲染复制动作");
    flushSync(() => host.querySelector<HTMLButtonElement>("button.row-head")?.click());
    if (expected.generic) {
      const actions = host.querySelector<HTMLElement>(".tool-special-copy-actions");
      if (expected.input === undefined) {
        check(!actions, "没有额外输入时不叠专用动作区");
      } else {
        check(actions !== null, "回退通用 IN/OUT 时仍应保留输入复制");
        const inputButtons = [...(actions?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        check(inputButtons.length === 1 && inputButtons[0]!.title === texts.toolCopyInput, "专用动作区只补输入复制");
        clickAndExpect(inputButtons[0]!, expected.input, "回退时输入复制");
      }
      const buttons = [...host.querySelectorAll<HTMLButtonElement>(".io-card .io-section button")].filter(
        (button) => button.title === texts.toolCopyInput || button.title === texts.toolCopyOutput,
      );
      check(buttons.length === (expected.output === undefined ? 0 : 1), "通用 IN/OUT 不重复输出复制");
      clickAndExpect(buttons[0]!, expected.output!, "通用输出复制");
    } else {
      const actions = host.querySelector<HTMLElement>(".tool-special-copy-actions");
      check(actions !== null, "缺少紧凑共用复制动作区");
      const buttons = [...(actions?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const wantCount = (expected.input === undefined ? 0 : 1) + (expected.output === undefined ? 0 : 1);
      check(buttons.length === wantCount, `复制按钮数量 ${buttons.length}，应为 ${wantCount}`);
      for (const [title, text, label] of [
        [texts.toolCopyInput, expected.input, "复制输入"],
        [texts.toolCopyOutput, expected.output, "复制输出"],
      ] as const) {
        const matches = buttons.filter((button) => button.title === title && button.getAttribute("aria-label") === title);
        if (text === undefined) {
          check(matches.length === 0, `${label} 无内容时不应有按钮`);
        } else {
          check(matches.length === 1, `${label} 按钮必须恰好一枚，避免重复`);
          clickAndExpect(matches[0]!, text, label);
        }
      }
    }
    if (expected.source !== undefined) {
      const sourceButtons = [...host.querySelectorAll<HTMLButtonElement>(".extra-code-scroll button")].filter(
        (button) => button.title === texts.copy,
      );
      check(sourceButtons.length === 1, "源码块保留自己的复制按钮");
      clickAndExpect(sourceButtons[0]!, expected.source, "源码单独复制");
    }
    flushSync(() => host.querySelector<HTMLButtonElement>("button.row-head")?.click());
    check(!host.querySelector(".row-body"), "复制操作不改变再次单击收起");
    return copied;
  }
  function collapsedNoParse(tool: ToolCallView): void {
    const original = JSON.parse;
    let hits = 0;
    (JSON as { parse: typeof JSON.parse }).parse = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
      if (text === tool.input) hits++;
      return original.call(JSON, text, reviver);
    }) as typeof JSON.parse;
    try {
      flushSync(() => {
        root.render(<LocaleContext.Provider value="zh"><TextsContext.Provider value={dictionaryFor("zh")}>
          <ToolRow key={`${tool.id}:collapsed`} tool={tool} node={{ open: false, openedWhileActive: false, setOpen: () => {} }} />
        </TextsContext.Provider></LocaleContext.Provider>);
      });
    } finally {
      (JSON as { parse: typeof JSON.parse }).parse = original;
    }
    if (hits !== 0) throw new Error(`${tool.name}: 折叠态为复制额外解析了参数 JSON`);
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
    check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-running") !== null, "运行中点击行头必须能展开状态体");
    current = settled;
    flushSync(render);
    check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-inspect") !== null, "运行中展开后结算仍保持展开并可访问查看按钮");
    check(!host.querySelector(".io-card") && !host.textContent?.includes("Success. Updated"), "成功且无 diff 仍省略通用 IN/OUT 与成功回执");
    click();
    check(head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "结算后点击行头必须能收起");
    click();
    check(head().getAttribute("aria-expanded") === "true", "收起后再次点击必须能展开");
    const inspectButton = host.querySelector<HTMLButtonElement>("button.row-inspect");
    check(inspectButton !== null, "展开后存在查看轨迹按钮");
    flushSync(() => inspectButton!.click());
    check(inspected.length === 1 && inspected[0] === "call-single-patch", "查看按钮回调收到本次调用 id");

    // 没有正文、没有查看动作：不新增可展开的空壳。
    withCallback = false;
    open = false;
    flushSync(render);
    check(
      head().getAttribute("aria-expanded") === "false" && head().classList.contains("is-static") && !host.querySelector(".row-body"),
      "无正文且无动作时必须不可展开、无空壳",
    );
    click();
    check(open === false && head().getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "无正文且无动作时点击行头不得展开空壳");
    // 无回调时运行中手动展开，结算后没有正文也没有动作，不应新增空壳。
    current = running;
    flushSync(render);
    check(open === false, "无回调时重新进入运行态仍从收起开始");
    click();
    check(head().getAttribute("aria-expanded") === "true" && host.querySelector(".row-running") !== null, "无回调时运行中仍可手动展开状态体");
    current = settled;
    flushSync(render);
    check(
      !host.querySelector(".row-body") && !host.querySelector(".row-inspect") && head().classList.contains("is-static"),
      "无回调时结算后没有正文与动作，不新增空壳",
    );
  }
  try {
    const empty = new Set<string>();
    for (const locale of ["zh", "en"] as const) {
      inspect(samples.jobs, locale, true, "npm run typecheck");
      const job = inspect(samples.output, locale, true, "hello");
      if (!job.includes(dictionaryFor(locale).toolCodeBlock)) throw new Error("无语言的任务输出使用本地化代码块标题");
      inspect(samples.receipt, locale, true, "核对回放");
      inspect(samples.patch, locale, true, "src/c.ts");
      empty.add(inspect(samples.empty, locale, true, ""));
      for (const tool of [samples.failed, samples.malformed, samples.split, samples.spill, samples.noTimeline, ...samples.generic]) {
        inspect(tool, locale, false, tool.output!);
      }
      inspect(samples.office, locale, true, "Converted");
      const cuaBody = inspect(samples.cua, locale, true, "clicked");
      if (!cuaBody.includes("clicked\n\nsecond")) throw new Error("cua 结果块必须用换行直接连接相邻块");
      const cuaRunBody = inspect(samples.cuaRun, locale, true, "Captured");
      if (!cuaRunBody.includes("Captured\ndone") || cuaRunBody.includes("Captured\n\ndone")) {
        throw new Error("cua_run_code 结果块前一块已换行时不得重复补换行");
      }
      inspect(samples.timeline, locale, true, "Ship release");
      inspect(samples.todo, locale, true, "Build");
      inspect(samples.present, locale, true, "Delivered a.md");
      inspect(samples.presentFailed, locale, true, "EmptyPresent: E_EMPTY");
      inspect(samples.readImage, locale, true, "/repo/shot.png");
      inspect(samples.readImageExtra, locale, true, "note one");
      inspect(samples.readImageBytes, locale, true, "/repo/shot.png");
      inspect(samples.readImageNamed, locale, true, "/repo/shot.png");
      inspect(samples.readImageDataUrl, locale, true, "/repo/shot.png");
      inspect(samples.readImageFallback, locale, false, "plain note");
      copyCheck(samples.output, locale, {
        input: JSON.stringify({ job_id: "j1" }, null, 2),
        output: "hello\n[status: completed, exit code: 0]",
      });
      copyCheck(samples.office, locale, {
        input: JSON.stringify({ input: "/w/a.docx", format: "pdf" }, null, 2),
        output: "Converted\npage 1",
      });
      copyCheck(samples.cua, locale, {
        input: JSON.stringify({ method: "click", params: { target: "Save" } }, null, 2),
        output: "clicked\n\nsecond",
      });
      copyCheck(samples.cuaRun, locale, {
        input: JSON.stringify({ description: "Capture the window", code: "const app = await cua.getApp();" }, null, 2),
        output: "Captured\n\ndone",
        source: "const app = await cua.getApp();",
      });
      copyCheck(samples.timeline, locale, { input: "{}", output: "Updated progress" });
      copyCheck(samples.todo, locale, {
        input: JSON.stringify({ todos: [
          { content: "Build", status: "completed" },
          { content: "Review", status: "pending" },
        ] }, null, 2),
        output: "Updated todo list: 1 done.",
      });
      copyCheck(samples.present, locale, {
        input: JSON.stringify({ files: [{ path: "out/a.md" }] }, null, 2),
        output: "Delivered a.md",
      });
      copyCheck(samples.presentFailed, locale, {
        input: JSON.stringify({ files: [] }, null, 2),
        output: "EmptyPresent: E_EMPTY",
      });
      copyCheck(samples.readImage, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
        output: "image/png image, 1496x260 px, 24588 bytes",
      });
      const imageCopied = copyCheck(samples.readImageExtra, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
        output: "note one",
      });
      if (imageCopied.some((text) => /iVBORw0KGgo=|data:image|base64|QUJD/.test(text))) {
        throw new Error("read_image 实际复制帧不得包含图片字节");
      }
      copyCheck(samples.readImageBytes, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
      });
      copyCheck(samples.readImageNamed, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
        output: "screenshot2026",
      });
      copyCheck(samples.readImageDataUrl, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
      });
      copyCheck(samples.readImageFallback, locale, {
        input: JSON.stringify({ file_path: "/repo/shot.png" }, null, 2),
        output: "plain note",
        generic: true,
      });
    }
    if (empty.size !== 2) throw new Error("终端空态必须随界面语言切换");
    collapsedNoParse(samples.cua);
    collapsedNoParse(samples.office);
    singlePatchToggle();
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
