/** 工作步骤展示四档的真实 Message + DOM 点击；离线、不连接 DSH。 */
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { MessageView, Segment } from "../src/shared/chat";
import type { TranscriptViewMode } from "../src/shared/transcriptView";
import { Message } from "../src/webview/components/Message";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

export function run(): { checks: number } {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(`检查 ${checks} 失败：${message}`);
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (node: ReactNode): void => {
    flushSync(() => root.render(
      <TextsContext.Provider value={dictionaryFor("zh")}>{node}</TextsContext.Provider>,
    ));
  };
  const reset = (node: ReactNode): void => {
    render(null);
    render(node);
  };
  const click = (element: Element | null | undefined, what: string): void => {
    check(element !== null && element !== undefined, `${what}存在`);
    flushSync(() => (element as HTMLElement).click());
  };
  const one = <T extends Element = HTMLElement>(selector: string): T | null =>
    host.querySelector<T>(selector);
  const all = (selector: string): HTMLElement[] =>
    [...host.querySelectorAll<HTMLElement>(selector)];
  const rowHeads = (): HTMLElement[] => all(".row-head");

  const segments: Segment[] = [
    { kind: "thinking", id: "think1", text: "第一行思考\n第二行正文" },
    {
      kind: "tool",
      id: "tool:read1",
      tool: { id: "read1", name: "read", title: "", detail: "src/a.ts", status: "ok" },
    },
    { kind: "text", id: "answer", text: "最终答案" },
  ];
  const base = (extra: Partial<MessageView> = {}): MessageView => ({
    id: "a:1",
    role: "assistant",
    ts: 1000,
    endedAt: 4000,
    turnStats: { ranForMs: 3000 },
    segments,
    ...extra,
  });
  const show = (mode: TranscriptViewMode, message: MessageView = base()): void => {
    reset(<Message message={message} transcriptView={mode} />);
  };

  try {
    // ---------- 标准：整轮收起 → 组头收起 → 行正文；已结算思考带首行预览 ----------
    show("standard");
    let control = one(".turn-process");
    check(control?.textContent === "已完成，用时 3秒", "整轮控件显示官方口径的已完成 + 用时");
    check(control?.getAttribute("aria-expanded") === "false", "标准：已完成轮次默认收起");
    check(control?.hasAttribute("disabled") === false, "标准：整轮控件可点");
    check(one(".process-group-head") === null, "整轮收起时过程组头不可见");
    check(host.textContent?.includes("最终答案") === true, "回复不随过程收起");
    click(control, "整轮控件");
    check(control?.getAttribute("aria-expanded") === "true", "点击整轮控件后展开");
    let group = one(".process-group-head");
    check(group?.textContent === "已读取文件", "已结束组头按类别摘要显示");
    check(rowHeads().length === 0, "过程组正文初始收起");
    click(group, "过程组头");
    check(group?.getAttribute("aria-expanded") === "true", "点击组头后展开组正文");
    const standardHeads = rowHeads().map((row) => row.textContent ?? "");
    check(
      standardHeads.some((text) => text.includes("思考") && text.includes("第一行思考")),
      "标准：已结算思考行显示首行预览",
    );
    check(standardHeads.some((text) => text.includes("读取")), "工具行在组正文里");
    const thinkRow = rowHeads().find((row) => row.textContent?.includes("思考"));
    click(thinkRow, "思考行");
    check(host.textContent?.includes("第二行正文") === true, "展开思考行可看完整正文");

    // ---------- 简洁：同样折叠，但隐藏已结算思考预览 ----------
    show("compact");
    click(one(".turn-process"), "整轮控件");
    click(one(".process-group-head"), "过程组头");
    const compactThink = rowHeads().find((row) => row.textContent?.includes("思考"));
    check(compactThink?.textContent === "思考", "简洁：已结算思考行不显示预览");
    click(compactThink, "思考行");
    check(host.textContent?.includes("第二行正文") === true, "简洁：手动展开后仍能看完整思考");

    // ---------- 详细：运行中平铺；完成后展开仍用过程组头 ----------
    show("detailed", base({ streaming: true, endedAt: undefined, turnStats: undefined }));
    check(one(".turn-process") === null, "运行中不显示整轮控件");
    check(one(".process-group-head") === null, "详细：运行中轮次平铺，不用组头");
    check(
      rowHeads().some((row) => row.textContent?.includes("第一行思考")),
      "详细：运行中直接显示过程行",
    );
    show("detailed");
    click(one(".turn-process"), "整轮控件");
    check(one(".process-group-head") !== null, "详细：已结束轮次展开后使用过程组头");

    // ---------- 运行中组头：标准 / 详细追加实时详情，简洁不追加 ----------
    const runningSegments: Segment[] = [
      { kind: "thinking", id: "r-live", text: "分析中", streaming: true },
      {
        kind: "tool",
        id: "tool:bash-live",
        tool: {
          id: "bash-live",
          name: "bash",
          title: "",
          status: "running",
          input: '{"command":"pnpm test"}',
          command: "pnpm test",
        },
      },
    ];
    show("standard", base({ segments: runningSegments, streaming: true, endedAt: undefined, turnStats: undefined }));
    check(
      one(".process-group-head")?.textContent === "正在运行命令 · pnpm test",
      "标准：运行中组头追加当前命令详情",
    );
    show("compact", base({ segments: runningSegments, streaming: true, endedAt: undefined, turnStats: undefined }));
    check(
      one(".process-group-head")?.textContent === "正在运行命令",
      "简洁：运行中组头不追加实时详情",
    );

    // ---------- 完全展开：不折整轮、不分组，程序调用行始终展开且不能收起 ----------
    show("verbose");
    control = one(".turn-process");
    check(control?.hasAttribute("disabled") === true, "完全展开：整轮抬头不可折叠");
    check(control?.getAttribute("aria-expanded") === null, "完全展开：抬头没有展开状态");
    check(one(".process-group-head") === null, "完全展开：不分组");
    check(rowHeads().length === 2, "完全展开：直接显示全部过程行");
    check(host.textContent?.includes("最终答案") === true, "完全展开：回复照常显示");

    const programSegments: Segment[] = [
      {
        kind: "tool",
        id: "tool:code1",
        tool: {
          id: "code1",
          name: "run_code",
          title: "",
          status: "ok",
          input: '{"code":"console.log(1)","description":"示例程序"}',
          output: "1",
          card: { kind: "code", code: "console.log(1)" },
        },
      },
      { kind: "text", id: "done", text: "完成" },
    ];
    show("verbose", base({ segments: programSegments }));
    let codeRow = rowHeads().find((row) => row.textContent?.includes("示例程序"));
    check(codeRow?.getAttribute("aria-expanded") === "true", "完全展开：程序调用行始终展开");
    click(codeRow, "程序调用行");
    check(codeRow?.getAttribute("aria-expanded") === "true", "完全展开：程序调用行不能收起");

    show("standard", base({ segments: programSegments }));
    click(one(".turn-process"), "整轮控件");
    click(one(".process-group-head"), "过程组头");
    codeRow = rowHeads().find((row) => row.textContent?.includes("示例程序"));
    check(codeRow?.getAttribute("aria-expanded") === "false", "标准：程序调用行初始收起");
    click(codeRow, "程序调用行");
    check(codeRow?.getAttribute("aria-expanded") === "true", "标准：程序调用行可手动展开");
    click(codeRow, "程序调用行");
    check(codeRow?.getAttribute("aria-expanded") === "false", "标准：程序调用行可手动收起");

    return { checks };
  } finally {
    root.unmount();
    host.remove();
  }
}
