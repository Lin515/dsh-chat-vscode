/** 工作步骤展示四档的真实 Message + DOM 点击；离线、不连接 DSH。 */
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { MessageView, Segment } from "../src/shared/chat";
import type { CollapseTiming, FoldedReplies, TranscriptViewMode } from "../src/shared/transcriptView";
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
  const show = (
    mode: TranscriptViewMode,
    message: MessageView = base(),
    extra: { collapseTiming?: CollapseTiming; foldedReplies?: FoldedReplies; deferCollapse?: boolean } = {},
  ): void => {
    reset(<Message message={message} transcriptView={mode} {...extra} />);
  };

  try {
    // ---------- 标准：整轮收起 → 组头收起 → 行正文；已结算思考带首行预览 ----------
    show("standard");
    let control = one(".turn-process");
    check(control?.textContent === "已完成，用时3秒", "整轮控件显示已完成 + 用时（中文「用时」后不留空格）");
    check(
      dictionaryFor("zh").turnProcessTook("34分45秒") === "已完成，用时34分45秒",
      "中文整轮用时文案不加空格（本扩展口径，勿对齐 Web）",
    );
    check(
      dictionaryFor("en").turnProcessTook("34m45s") === "Completed in 34m45s",
      "英文整轮用时文案保留词间空格",
    );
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

    // ---------- 「收起后显示的回复」：仅最终回答时阶段回复随过程折叠 ----------
    const stagedSegments: Segment[] = [
      { step: 0, kind: "thinking", id: "r-stage", text: "先看\n第二行" },
      { step: 0, kind: "text", id: "progress", text: "阶段回复" },
      {
        step: 0,
        kind: "tool",
        id: "tool:read-stage",
        tool: { id: "read-stage", name: "read", title: "", detail: "a.ts", status: "ok" },
      },
      { step: 1, kind: "text", id: "final", text: "最终答案" },
    ];
    const stagedMessage = base({ segments: stagedSegments });
    show("standard", stagedMessage, { foldedReplies: "final" });
    control = one(".turn-process");
    check(control?.getAttribute("aria-expanded") === "false", "仅最终回答：整轮默认收起");
    check(host.textContent?.includes("最终答案") === true, "仅最终回答：最终答案保留");
    check(host.textContent?.includes("阶段回复") === false, "仅最终回答：阶段回复随过程隐藏");
    click(control, "整轮控件");
    check(host.textContent?.includes("阶段回复") === true, "仅最终回答：展开整轮后阶段回复可见");
    check(one(".process-group-head") !== null, "阶段回复仍截断过程组");
    show("standard", stagedMessage, { foldedReplies: "all" });
    check(
      host.textContent?.includes("阶段回复") === true && host.textContent?.includes("最终答案") === true,
      "全部回复：阶段回复与最终答案都保留",
    );
    const noFinalSegments: Segment[] = [
      { step: 0, kind: "text", id: "progress-only", text: "只有阶段回复" },
      {
        step: 1,
        kind: "tool",
        id: "tool:read-last",
        tool: { id: "read-last", name: "read", title: "", detail: "b.ts", status: "ok" },
      },
    ];
    show("standard", base({ segments: noFinalSegments }), { foldedReplies: "final" });
    check(host.textContent?.includes("只有阶段回复") === false, "最后一步带工具调用 → 没有最终回答，阶段回复隐藏");
    show("standard", base({ segments: [{ step: 1, kind: "text", id: "only-final", text: "唯一回复" }] }), {
      foldedReplies: "final",
    });
    check(one(".turn-process")?.hasAttribute("disabled") === true, "只有最终回答的轮次不提供折叠");
    show("standard", base({ segments: [{ step: 1, kind: "text", id: "only-reply", text: "唯一回复" }] }), {
      foldedReplies: "all",
    });
    check(one(".turn-process")?.hasAttribute("disabled") === true, "全部回复：只有回复的轮次不提供折叠");

    // ---------- 「下次输入时收起」：最新交互段保持运行中呈现，下一次输入恢复 ----------
    const deferredSegments: Segment[] = [
      { step: 0, kind: "thinking", id: "r-def", text: "第一行思考\n第二行思考" },
      {
        step: 0,
        kind: "tool",
        id: "tool:read-def",
        tool: { id: "read-def", name: "read", title: "", detail: "a.ts", status: "ok" },
      },
      { step: 1, kind: "text", id: "final-def", text: "最终答案" },
    ];
    const deferredMessage = base({ segments: deferredSegments });
    show("detailed", deferredMessage, { collapseTiming: "next-input", deferCollapse: true });
    control = one(".turn-process");
    check(control?.getAttribute("aria-expanded") === "true", "详细 + 下次输入时收起：最新完成轮次保持展开");
    check(control?.hasAttribute("disabled") === false, "延后折叠的整轮控件仍可手动收起");
    check(one(".process-group-head") === null, "详细 + 下次输入时收起：最新完成轮次保持平铺");
    check(rowHeads().length === 2, "延后折叠时直接显示思考与工具行");
    click(control, "整轮控件");
    check(control?.getAttribute("aria-expanded") === "false", "手动收起优先于延后折叠例外");
    check(rowHeads().length === 0, "手动收起隐藏过程行");
    render(
      <Message
        message={deferredMessage}
        transcriptView="detailed"
        collapseTiming="next-input"
        deferCollapse={false}
      />,
    );
    check(one(".turn-process")?.getAttribute("aria-expanded") === "false", "例外结束后保留用户的手动收起选择");

    reset(
      <Message
        message={deferredMessage}
        transcriptView="detailed"
        collapseTiming="next-input"
        deferCollapse
      />,
    );
    check(one(".turn-process")?.getAttribute("aria-expanded") === "true", "新的延后折叠默认展开");
    render(
      <Message
        message={deferredMessage}
        transcriptView="detailed"
        collapseTiming="next-input"
        deferCollapse={false}
      />,
    );
    control = one(".turn-process");
    check(control?.getAttribute("aria-expanded") === "false", "下一次输入到达后自动收起");
    click(control, "整轮控件");
    check(one(".process-group-head") !== null, "详细：下一次输入后恢复历史分组");

    show("standard", deferredMessage, { collapseTiming: "next-input", deferCollapse: true });
    check(one(".turn-process")?.getAttribute("aria-expanded") === "true", "标准 + 下次输入时收起：整轮保持展开");
    check(one(".process-group-head") !== null, "标准 + 下次输入时收起：仍保留过程组头");
    show("detailed", deferredMessage, { collapseTiming: "completion" });
    check(one(".turn-process")?.getAttribute("aria-expanded") === "false", "完成时收起：默认立即收起");

    // ---------- 详细档同 key 跨态：运行中手动点开的节点，完成后分组仍可见 ----------
    // 用同一个 key 连续渲染，不卸载 Message：节点展开态必须由消息持有并跨态保留。
    const sameKey = (
      mode: TranscriptViewMode,
      message: MessageView,
      extra: { collapseTiming?: CollapseTiming; foldedReplies?: FoldedReplies; deferCollapse?: boolean } = {},
    ): void => {
      render(<Message key="same-message-across-states" message={message} transcriptView={mode} {...extra} />);
    };
    const startSameKey = (
      mode: TranscriptViewMode,
      message: MessageView,
      extra: { collapseTiming?: CollapseTiming; foldedReplies?: FoldedReplies; deferCollapse?: boolean } = {},
    ): void => {
      render(null);
      sameKey(mode, message, extra);
    };
    const transitionRunning = base({
      segments: [
        { step: 0, kind: "thinking", id: "r-transition", text: "第一行思考\n第二行思考", streaming: true },
        {
          step: 0,
          kind: "tool",
          id: "tool:read-transition",
          tool: {
            id: "read-transition",
            name: "read",
            title: "",
            detail: "src/a.ts",
            status: "running",
            input: '{"file_path":"src/a.ts"}',
            startedAt: 1000,
          },
        },
        { step: 1, kind: "text", id: "final-transition", text: "最终答案" },
      ],
      streaming: true,
      endedAt: undefined,
      turnStats: undefined,
    });
    const transitionDone = base({
      segments: [
        { step: 0, kind: "thinking", id: "r-transition", text: "第一行思考\n第二行思考" },
        {
          step: 0,
          kind: "tool",
          id: "tool:read-transition",
          tool: { id: "read-transition", name: "read", title: "", detail: "src/a.ts", status: "ok", output: "文件内容" },
        },
        { step: 1, kind: "text", id: "final-transition", text: "最终答案" },
      ],
    });
    startSameKey("detailed", transitionRunning);
    check(one(".process-group-head") === null, "同 key 起点：详细档运行中平铺，没有过程组头");
    let transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    check(transitionRow?.getAttribute("aria-expanded") === "false", "同 key 起点：非锚点工具行初始收起");
    click(transitionRow, "非锚点工具行");
    check(transitionRow?.getAttribute("aria-expanded") === "true", "同 key 起点：用户手动打开非锚点工具行");
    check(
      (transitionRow?.closest(".row")?.querySelector(".row-body") ?? null) !== null,
      "同 key 起点：手动打开后出现展开正文",
    );
    sameKey("detailed", transitionDone);
    check(one(".turn-process")?.getAttribute("aria-expanded") === "true", "完成后有用户开着的节点 → 整轮不自动折");
    let transitionGroup = one(".process-group-head");
    check(
      transitionGroup?.getAttribute("aria-expanded") === "true",
      "完成后组内有用户开着的非锚点成员 → 该组默认打开（组首锚点并未被点开）",
    );
    transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    check(transitionRow?.getAttribute("aria-expanded") === "true", "跨态后同一节点的展开状态保留");
    check(host.textContent?.includes("文件内容") === true, "跨态后用户点开的节点正文仍可见");
    control = one(".turn-process");
    click(control, "整轮控件（显式关闭）");
    check(control?.getAttribute("aria-expanded") === "false", "用户显式关闭整轮优先于组内开着的节点");
    check(one(".process-group-head") === null && rowHeads().length === 0, "整轮收起后过程组与成员都不渲染");
    click(control, "整轮控件（重新打开）");
    transitionGroup = one(".process-group-head");
    check(
      transitionGroup?.getAttribute("aria-expanded") === "true",
      "整轮重新展开后组仍按用户开着的成员默认打开",
    );
    transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    check(transitionRow?.getAttribute("aria-expanded") === "true", "整轮收起再展开后节点状态不丢");
    click(transitionGroup, "过程组头（显式关闭）");
    check(transitionGroup?.getAttribute("aria-expanded") === "false", "用户显式关闭组优先于组内开着的成员");
    check(rowHeads().length === 0, "显式关闭组后成员不渲染");
    click(control, "整轮控件（组显式关闭后收起）");
    click(control, "整轮控件（组显式关闭后展开）");
    transitionGroup = one(".process-group-head");
    check(transitionGroup?.getAttribute("aria-expanded") === "false", "整轮开合不覆盖用户显式关闭组的选择");
    click(transitionGroup, "过程组头（重新打开）");
    check(transitionGroup?.getAttribute("aria-expanded") === "true", "再次点开组恢复");
    transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    check(transitionRow?.getAttribute("aria-expanded") === "true", "组收起再打开后成员展开状态不丢");
    check(host.textContent?.includes("文件内容") === true, "组重新打开后用户点开的正文仍可见");

    // ---------- 没有手动打开过的组默认仍关闭 ----------
    startSameKey("detailed", transitionRunning);
    sameKey("detailed", transitionDone);
    control = one(".turn-process");
    check(control?.getAttribute("aria-expanded") === "false", "无手动打开：完成后整轮默认收起");
    check(one(".process-group-head") === null, "无手动打开：整轮收起时过程组不渲染");
    click(control, "整轮控件（无手动打开）");
    transitionGroup = one(".process-group-head");
    check(transitionGroup?.getAttribute("aria-expanded") === "false", "无手动打开：展开整轮后过程组仍默认关闭");
    check(rowHeads().length === 0, "无手动打开：组内节点不渲染");

    // ---------- next-input 例外解除后分组：手动开着的节点仍可见 ----------
    startSameKey("detailed", transitionRunning, { collapseTiming: "next-input", deferCollapse: true });
    transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    click(transitionRow, "延后折叠例外中手动打开非锚点工具行");
    check(transitionRow?.getAttribute("aria-expanded") === "true", "延后折叠例外中：节点已手动打开");
    sameKey("detailed", transitionDone, { collapseTiming: "next-input", deferCollapse: true });
    check(one(".process-group-head") === null, "延后折叠例外中：详细档仍平铺");
    check(one(".turn-process")?.getAttribute("aria-expanded") === "true", "延后折叠例外中：整轮保持展开");
    sameKey("detailed", transitionDone, { collapseTiming: "next-input", deferCollapse: false });
    transitionGroup = one(".process-group-head");
    check(transitionGroup !== null, "延后折叠例外解除后：详细档恢复过程分组");
    check(
      transitionGroup?.getAttribute("aria-expanded") === "true",
      "延后折叠例外解除后：组内有用户开着的成员 → 该组默认打开",
    );
    transitionRow = rowHeads().find((row) => row.textContent?.includes("src/a.ts"));
    check(transitionRow?.getAttribute("aria-expanded") === "true", "延后折叠例外解除后：成员展开状态保留");
    check(host.textContent?.includes("文件内容") === true, "延后折叠例外解除后：用户点开的正文仍可见");

    return { checks };
  } finally {
    root.unmount();
    host.remove();
  }
}
