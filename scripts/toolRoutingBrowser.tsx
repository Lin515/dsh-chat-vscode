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
    if (tool.output?.includes("<b>raw</b>")) check(!host.querySelector(".row-body b"), "结果中的标签必须当作文本");
    flushSync(() => head()?.click());
    check(head()?.getAttribute("aria-expanded") === "false" && !host.querySelector(".row-body"), "再次单击应收起正文");
    return body;
  }
  try {
    const empty = new Set<string>();
    for (const locale of ["zh", "en"] as const) {
      inspect(samples.jobs, locale, true, "npm run typecheck");
      const job = inspect(samples.output, locale, true, "hello");
      if (!job.includes(dictionaryFor(locale).toolCodeBlock)) throw new Error("无语言的任务输出使用本地化代码块标题");
      inspect(samples.receipt, locale, true, "核对回放");
      empty.add(inspect(samples.empty, locale, true, ""));
      for (const tool of [samples.failed, samples.malformed, samples.split, samples.spill, samples.noTimeline, ...samples.generic]) {
        inspect(tool, locale, false, tool.output!);
      }
    }
    if (empty.size !== 2) throw new Error("终端空态必须随界面语言切换");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
