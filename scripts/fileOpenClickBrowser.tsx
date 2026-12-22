/** 正文文件链接单击的真实发帧回归；在独立 jsdom realm 中驱动生产组件。 */
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { MessageView } from "../src/shared/chat";
import { Message } from "../src/webview/components/Message";
import { Markdown } from "../src/webview/components/Markdown";
import { ToolCardBody } from "../src/webview/components/ToolCards";
import { fileLinkPort, fileOpenPolicy, type FileOpenPolicy } from "../src/webview/fileLinks";
import { FileOpenPolicyContext } from "../src/webview/fileOpenPolicyContext";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

interface Frame {
  type: string;
  [key: string]: unknown;
}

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
  const open = (
    path: string,
    line: number | undefined,
    extra: { readonly real?: true; readonly plainClick?: true } = {},
  ): Frame => ({
    type: "openFile",
    path,
    ...(line === undefined ? {} : { line }),
    link: true,
    ...extra,
  });
  const browser = (path: string): Frame => ({ type: "openFileInBrowser", path });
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

  try {
    const office = "docs/weekly-report.pptx";
    const body: MessageView = {
      id: "a:1",
      role: "assistant",
      ts: 1,
      segments: [{
        kind: "text",
        id: "answer",
        text: `看 [周报](${office})、\`weekly-report.pptx\` 与 [网页](out/index.html)。`,
      }],
      produced: [{ path: office, seq: 1 }],
    };

    // 配置关闭：正文锚点与行内代码的普通单击（含 Shift）标 plainClick；
    // Ctrl/Cmd 只读不标；Alt 与 Ctrl/Cmd + HTML 保持原档。
    show(withPolicy(fileOpenPolicy(false), <Message message={body} />));
    const closedTargets = [
      { label: "Office 锚点", element: find(`a[href="${office}"]`), path: office, line: undefined },
      { label: "Office 行内代码", element: find("code > button.file-mention"), path: office, line: undefined },
    ];
    for (const { label, element, path, line } of closedTargets) {
      click(element, {}, open(path, line, { plainClick: true }), `${label} 普通单击`);
      click(element, { shiftKey: true }, open(path, line, { plainClick: true }), `${label} Shift+单击`);
      click(element, { ctrlKey: true }, open(path, line), `${label} Ctrl+单击`);
      click(element, { metaKey: true }, open(path, line), `${label} Cmd+单击`);
      click(element, { ctrlKey: true, shiftKey: true }, open(path, line), `${label} Ctrl+Shift+单击`);
      click(element, { altKey: true }, open(path, line, { real: true }), `${label} Alt+单击`);
      click(element, { altKey: true, shiftKey: true }, open(path, line, { real: true }), `${label} Alt+Shift+单击`);
    }
    const closedHtml = find('a[href="out/index.html"]');
    click(closedHtml, {}, open("out/index.html", undefined, { plainClick: true }), "配置关闭 HTML 普通单击");
    click(closedHtml, { shiftKey: true }, open("out/index.html", undefined, { plainClick: true }), "配置关闭 HTML Shift+单击");
    click(closedHtml, { ctrlKey: true }, browser("out/index.html"), "配置关闭 HTML Ctrl+单击");
    click(closedHtml, { metaKey: true }, browser("out/index.html"), "配置关闭 HTML Cmd+单击");
    click(closedHtml, { ctrlKey: true, shiftKey: true }, browser("out/index.html"), "配置关闭 HTML Ctrl+Shift+单击");
    click(closedHtml, { altKey: true }, open("out/index.html", undefined, { real: true }), "配置关闭 HTML Alt+单击");

    // 配置打开：普通单击（含 Shift）直接 real 且不标；Ctrl/Cmd 仍不进真实文件档。
    show(withPolicy(fileOpenPolicy(true), <Message message={body} />));
    const openTargets = [
      { label: "Office 锚点", element: find(`a[href="${office}"]`), path: office, line: undefined },
      { label: "Office 行内代码", element: find("code > button.file-mention"), path: office, line: undefined },
    ];
    for (const { label, element, path, line } of openTargets) {
      click(element, {}, open(path, line, { real: true }), `配置打开 ${label} 普通单击`);
      click(element, { shiftKey: true }, open(path, line, { real: true }), `配置打开 ${label} Shift+单击`);
      click(element, { ctrlKey: true }, open(path, line), `配置打开 ${label} Ctrl+单击`);
      click(element, { metaKey: true }, open(path, line), `配置打开 ${label} Cmd+单击`);
      click(element, { altKey: true }, open(path, line, { real: true }), `配置打开 ${label} Alt+单击`);
    }
    const openHtml = find('a[href="out/index.html"]');
    click(openHtml, {}, open("out/index.html", undefined, { real: true }), "配置打开 HTML 普通单击");
    click(openHtml, { shiftKey: true }, open("out/index.html", undefined, { real: true }), "配置打开 HTML Shift+单击");
    click(openHtml, { ctrlKey: true }, browser("out/index.html"), "配置打开 HTML Ctrl+单击");
    click(openHtml, { metaKey: true }, browser("out/index.html"), "配置打开 HTML Cmd+单击");
    click(openHtml, { altKey: true }, open("out/index.html", undefined, { real: true }), "配置打开 HTML Alt+单击");

    // 已发出的 @文件：与正文锚点 / 行内代码同矩阵；草稿 Ctrl/Cmd 走 read 不带标记。
    const sent: MessageView = {
      id: "u:1",
      role: "user",
      ts: 1,
      text: `看 @${office} 与 @out/index.html 的说明`,
      segments: [],
    };
    show(withPolicy(fileOpenPolicy(false), <Message message={sent} />));
    const sentFile = findText("button.mention-link", `@${office}`);
    click(sentFile, {}, open(office, undefined, { plainClick: true }), "已发送 @Office 普通单击");
    click(sentFile, { shiftKey: true }, open(office, undefined, { plainClick: true }), "已发送 @Office Shift+单击");
    click(sentFile, { ctrlKey: true }, open(office, undefined), "已发送 @Office Ctrl+单击");
    click(sentFile, { metaKey: true }, open(office, undefined), "已发送 @Office Cmd+单击");
    click(sentFile, { altKey: true }, open(office, undefined, { real: true }), "已发送 @Office Alt+单击");
    const sentHtml = findText("button.mention-link", "@out/index.html");
    click(sentHtml, {}, open("out/index.html", undefined, { plainClick: true }), "已发送 @HTML 普通单击");
    click(sentHtml, { ctrlKey: true }, browser("out/index.html"), "已发送 @HTML Ctrl+单击");
    click(sentHtml, { metaKey: true }, browser("out/index.html"), "已发送 @HTML Cmd+单击");
    click(sentHtml, { altKey: true }, open("out/index.html", undefined, { real: true }), "已发送 @HTML Alt+单击");

    show(withPolicy(fileOpenPolicy(true), <Message message={sent} />));
    const sentFileOpen = findText("button.mention-link", `@${office}`);
    click(sentFileOpen, {}, open(office, undefined, { real: true }), "配置打开已发送 @Office 普通单击");
    click(sentFileOpen, { shiftKey: true }, open(office, undefined, { real: true }), "配置打开已发送 @Office Shift+单击");
    click(sentFileOpen, { ctrlKey: true }, open(office, undefined), "配置打开已发送 @Office Ctrl+单击");
    const sentHtmlOpen = findText("button.mention-link", "@out/index.html");
    click(sentHtmlOpen, {}, open("out/index.html", undefined, { real: true }), "配置打开已发送 @HTML 普通单击");
    click(sentHtmlOpen, { ctrlKey: true }, browser("out/index.html"), "配置打开已发送 @HTML Ctrl+单击");

    // 未传 policy 的 Markdown（工具结果 / 计划 / 轨迹同类入口）：不吃配置、不带 plainClick。
    show(withPolicy(
      fileOpenPolicy(true),
      <Markdown
        text={`[工具](${office})、\`weekly-report.pptx\` 与 [网页](out/index.html)。`}
        fileLinks={fileLinkPort([office])}
      />,
    ));
    click(find(`a[href="${office}"]`), {}, open(office, undefined), "未传 policy Office 锚点普通单击");
    click(find("code > button.file-mention"), {}, open(office, undefined), "未传 policy Office 行内代码普通单击");
    click(find('a[href="out/index.html"]'), {}, open("out/index.html", undefined), "未传 policy HTML 普通单击");
    click(find('a[href="out/index.html"]'), { ctrlKey: true }, browser("out/index.html"), "未传 policy HTML Ctrl+单击");

    show(withPolicy(
      fileOpenPolicy(true),
      <ToolCardBody card={{ kind: "web_search", answer: `[工具结果](${office})`, sources: [], truncated: false }} />,
    ));
    click(find(`a[href="${office}"]`), {}, open(office, undefined), "工具结果 Office 链接普通单击");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
  return { checks };
}
