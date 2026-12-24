/** 正文文件链接单击的真实发帧回归；在独立 jsdom realm 中驱动生产组件。 */
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { MessageView } from "../src/shared/chat";
import type { FileOpenChoice, FileOpenPrompt } from "../src/shared/fileOpen";
import { FileOpenPromptLayer } from "../src/webview/components/FileOpenDialog";
import { Message } from "../src/webview/components/Message";
import { Markdown } from "../src/webview/components/Markdown";
import { ToolCardBody } from "../src/webview/components/ToolCards";
import { dispatchEscape } from "../src/webview/escapeOwner";
import { fileLinkPort, fileOpenPolicy, type FileOpenPolicy } from "../src/webview/fileLinks";
import { FileOpenPolicyContext } from "../src/webview/fileOpenPolicyContext";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

interface Frame {
  type: string;
  [key: string]: unknown;
}

type OpenExtra = { readonly real?: true; readonly openWith?: "choose" | "default" };

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const frames = (globalThis as typeof globalThis & { __fileOpenFrames: Frame[] }).__fileOpenFrames;
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (_key, item: unknown) =>
      item !== null && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
        : item,
    );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const texts = dictionaryFor("zh");
  const render = (node: ReactNode): void => {
    flushSync(() => root.render(<TextsContext.Provider value={texts}>{node}</TextsContext.Provider>));
  };
  const show = (node: ReactNode): void => {
    render(null);
    render(node);
  };
  const withPolicy = (policy: FileOpenPolicy, node: ReactNode): ReactNode => (
    <FileOpenPolicyContext.Provider value={policy}>{node}</FileOpenPolicyContext.Provider>
  );
  const find = (selector: string): HTMLElement => {
    const element = host.querySelector<HTMLElement>(selector);
    if (element === null) throw new Error(`找不到 ${selector}：${host.innerHTML}`);
    return element;
  };
  const findText = (selector: string, text: string): HTMLElement => {
    const element = [...host.querySelectorAll<HTMLElement>(selector)]
      .find((candidate) => candidate.textContent === text);
    if (element === undefined) throw new Error(`找不到文本为 ${text} 的 ${selector}：${host.innerHTML}`);
    return element;
  };
  const open = (path: string, line: number | undefined, extra: OpenExtra = {}): Frame => ({
    type: "openFile",
    path,
    ...(line === undefined ? {} : { line }),
    link: true,
    ...extra,
  });
  const click = (
    element: Element,
    modifiers: MouseEventInit,
    expected: Frame,
    why: string,
  ): void => {
    frames.length = 0;
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...modifiers,
    });
    flushSync(() => {
      element.dispatchEvent(event);
    });
    const sent = frames.splice(0);
    const expectedText = canonical(expected);
    const actualText = canonical(sent[0]);
    check(
      sent.length === 1 && actualText === expectedText,
      `${why}：期望 ${expectedText}，实际 ${actualText}`,
    );
  };

  type Combo = {
    readonly name: string;
    readonly modifiers: MouseEventInit;
    readonly ctrl: boolean;
    readonly alt: boolean;
  };
  /** 正文矩阵：Shift 不改变结果；Ctrl/Cmd 在清单内走 default，清单外只读/Alt 真实。 */
  const combos: readonly Combo[] = [
    { name: "普通单击", modifiers: {}, ctrl: false, alt: false },
    { name: "Shift+单击", modifiers: { shiftKey: true }, ctrl: false, alt: false },
    { name: "Ctrl+单击", modifiers: { ctrlKey: true }, ctrl: true, alt: false },
    { name: "Cmd+单击", modifiers: { metaKey: true }, ctrl: true, alt: false },
    { name: "Ctrl+Shift+单击", modifiers: { ctrlKey: true, shiftKey: true }, ctrl: true, alt: false },
    { name: "Alt+单击", modifiers: { altKey: true }, ctrl: false, alt: true },
    { name: "Alt+Shift+单击", modifiers: { altKey: true, shiftKey: true }, ctrl: false, alt: true },
    { name: "Ctrl+Alt+单击", modifiers: { ctrlKey: true, altKey: true }, ctrl: true, alt: true },
    { name: "Cmd+Alt+单击", modifiers: { metaKey: true, altKey: true }, ctrl: true, alt: true },
  ];
  /**
   * 正文入口预期：清单内无 Ctrl/Cmd 一律 choose（real=设置||Alt），Ctrl/Cmd 一律
   * default（含与 Alt 同按，不再带 real）；清单外无 Ctrl/Cmd 仍发 choose（由宿主按
   * 最终 stat 裁决），Ctrl/Cmd 只读，Ctrl/Cmd+Alt 按 Alt 真实文件。
   */
  const expectedBody = (list: boolean, policy: boolean, combo: Combo): OpenExtra => {
    if (combo.ctrl) {
      if (list) return { openWith: "default" };
      return combo.alt ? { real: true } : {};
    }
    return policy || combo.alt
      ? { openWith: "choose", real: true }
      : { openWith: "choose" };
  };

  try {
    const office = "docs/weekly-report.pptx";
    const html = "out/index.html";
    const pdf = "docs/manual.pdf";
    const code = "src/a.ts";
    const body: MessageView = {
      id: "a:1",
      role: "assistant",
      ts: 1,
      segments: [{
        kind: "text",
        id: "answer",
        text: `看 [周报](${office})、[网页](${html})、[手册](${pdf})、[源码行](${code}#L12)、\`weekly-report.pptx\` 与 \`a.ts\`。`,
      }],
      produced: [
        { path: office, seq: 1 },
        { path: html, seq: 2 },
        { path: pdf, seq: 3 },
        { path: code, seq: 4 },
      ],
    };

    // 正文锚点、行内代码：清单内（Office/HTML/PDF）与清单外（ts）的完整修饰键矩阵。
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(policy, <Message message={body} />));
      const targets = [
        { label: "Office 锚点", element: find(`a[href="${office}"]`), path: office, line: undefined, list: true },
        { label: "HTML 锚点", element: find(`a[href="${html}"]`), path: html, line: undefined, list: true },
        { label: "PDF 锚点", element: find(`a[href="${pdf}"]`), path: pdf, line: undefined, list: true },
        { label: "带行号源码锚点", element: find(`a[href="${code}#L12"]`), path: code, line: 12, list: false },
        { label: "Office 行内代码", element: findText("code > button.file-mention", "weekly-report.pptx"), path: office, line: undefined, list: true },
        { label: "源码行内代码", element: findText("code > button.file-mention", "a.ts"), path: code, line: undefined, list: false },
      ];
      for (const target of targets) {
        for (const combo of combos) {
          click(
            target.element,
            combo.modifiers,
            open(target.path, target.line, expectedBody(target.list, policy.realFileOnClick, combo)),
            `${policyLabel} ${target.label} ${combo.name}`,
          );
        }
      }
    }

    // 已发出的 @文件：与正文锚点 / 行内代码同矩阵；@path:line 原样带行号。
    const sent: MessageView = {
      id: "u:1",
      role: "user",
      ts: 1,
      text: `看 @${office} 与 @${html} 与 @${code} 与 @${office}:12 的说明`,
      segments: [],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(policy, <Message message={sent} />));
      const targets = [
        { label: "已发送 @Office", element: findText("button.mention-link", `@${office}`), path: office, line: undefined, list: true },
        { label: "已发送 @HTML", element: findText("button.mention-link", `@${html}`), path: html, line: undefined, list: true },
        { label: "已发送 @源码", element: findText("button.mention-link", `@${code}`), path: code, line: undefined, list: false },
        { label: "已发送 @Office:12", element: findText("button.mention-link", `@${office}:12`), path: office, line: 12, list: true },
      ];
      for (const target of targets) {
        for (const combo of combos) {
          click(
            target.element,
            combo.modifiers,
            open(target.path, target.line, expectedBody(target.list, policy.realFileOnClick, combo)),
            `${policyLabel} ${target.label} ${combo.name}`,
          );
        }
      }
    }

    // 未传 policy 的 Markdown（工具结果 / 计划 / 轨迹同类入口）：不吃配置、不发
    // openWith；Alt 仍是原有真实文件档，Ctrl/Cmd 只读，不再有 HTML 浏览器特例。
    show(withPolicy(
      fileOpenPolicy(true),
      <Markdown
        text={`[工具](${office})、\`weekly-report.pptx\` 与 [网页](${html})。`}
        fileLinks={fileLinkPort([office])}
      />,
    ));
    for (const target of [
      { label: "辅助 Office 锚点", element: find(`a[href="${office}"]`), path: office },
      { label: "辅助 Office 行内代码", element: findText("code > button.file-mention", "weekly-report.pptx"), path: office },
      { label: "辅助 HTML 锚点", element: find(`a[href="${html}"]`), path: html },
    ]) {
      click(target.element, {}, open(target.path, undefined), `${target.label} 普通单击只读`);
      click(target.element, { ctrlKey: true }, open(target.path, undefined), `${target.label} Ctrl+单击只读`);
      click(target.element, { metaKey: true }, open(target.path, undefined), `${target.label} Cmd+单击只读`);
      click(target.element, { altKey: true }, open(target.path, undefined, { real: true }), `${target.label} Alt+单击真实文件`);
      click(target.element, { ctrlKey: true, altKey: true }, open(target.path, undefined, { real: true }), `${target.label} Ctrl+Alt+单击真实文件`);
    }

    show(withPolicy(
      fileOpenPolicy(true),
      <ToolCardBody card={{ kind: "web_search", answer: `[工具结果](${office})`, sources: [], truncated: false }} />,
    ));
    click(find(`a[href="${office}"]`), {}, open(office, undefined), "工具结果 Office 链接普通单击只读");
    click(find(`a[href="${office}"]`), { ctrlKey: true }, open(office, undefined), "工具结果 Office 链接 Ctrl+单击只读");
    click(find(`a[href="${office}"]`), { altKey: true }, open(office, undefined, { real: true }), "工具结果 Office 链接 Alt+单击真实文件");

    // 通过生产消息桥驱动对话框，而不是直接调用组件回调。
    show(<FileOpenPromptLayer />);
    const prompt: FileOpenPrompt = {
      requestId: 1, fileName: "manual.PDF", extension: ".pdf", real: false,
      choices: ["vscode", "externalDefault", "externalOther"],
    };
    const receive = (value: FileOpenPrompt | null) => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "ui/fileOpenPrompt", prompt: value } }));
    };
    const push = (value: FileOpenPrompt | null) => flushSync(() => receive(value));
    const checkbox = () => find('dialog[open] input[type="checkbox"]') as HTMLInputElement;
    const decision = (requestId: number, choice: FileOpenChoice | null, remember = false) =>
      ({ type: "fileOpenDecision", requestId, choice, remember });
    push(prompt);
    check(!checkbox().checked && host.querySelectorAll("input").length === 1, "只有默认关闭的记忆勾选框，无搜索框");
    check(find("dialog").textContent?.includes(prompt.fileName), "显示原始文件名");
    check(checkbox().labels?.[0]?.textContent?.includes(prompt.extension), "勾选框说明含规范化扩展名");
    flushSync(() => checkbox().click());
    check(checkbox().checked && !frames.length, "勾选只更新本地状态，不提前保存");
    click(find('[data-choice="externalDefault"]'), {}, decision(1, "externalDefault", true), "选择程序同时提交记忆");
    check(!host.querySelector("dialog"), "提交后无二次确认");
    push({ ...prompt, requestId: 2, real: true, choices: ["vscode"] });
    check(!checkbox().checked && host.querySelectorAll("[data-choice]").length === 1, "新请求重置勾选且只呈现可用项");
    click(find('[data-choice="vscode"]'), {}, decision(2, "vscode"), "默认仅本次");
    push({ ...prompt, requestId: 3 });
    flushSync(() => checkbox().click());
    flushSync(() => check(dispatchEscape(new KeyboardEvent("keydown", { key: "Escape" })) === "layer", "Esc 被模态层消费"));
    check(canonical(frames.splice(0)) === canonical([decision(3, null)]) && !host.querySelector("dialog"), "Esc 取消且不记忆");
    push({ ...prompt, requestId: 4 });
    flushSync(() => checkbox().click());
    const oldOption = find('[data-choice="externalDefault"]');
    flushSync(() => {
      receive({ ...prompt, requestId: 5, fileName: "deck.pptx", extension: ".pptx" });
      check(oldOption.isConnected, "模拟新请求到达、旧按钮仍在界面的时间窗口");
      oldOption.click();
    });
    check(find("dialog").textContent?.includes("deck.pptx") && !frames.length, "旧按钮不得为新文件提交选择");
    check(!checkbox().checked && !frames.length, "宿主替换请求不继承上次勾选");
    click(find(".file-open-close"), {}, decision(5, null), "关闭只取消当前请求");
    push({ ...prompt, requestId: 6 });
    push(null);
    check(!host.querySelector("dialog") && !frames.length, "宿主撤回不再回传结果");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
  return { checks };
}
