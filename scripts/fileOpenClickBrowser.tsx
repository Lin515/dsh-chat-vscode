/** 正文文件链接单击的真实发帧回归；在独立 jsdom realm 中驱动生产组件。 */
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { MessageView, ToolCallView } from "../src/shared/chat";
import { ChangesCard } from "../src/webview/components/ChangesCard";
import { Message } from "../src/webview/components/Message";
import { Markdown } from "../src/webview/components/Markdown";
import { FileChips, ToolRow } from "../src/webview/components/Rows";
import { ToolCardBody } from "../src/webview/components/ToolCards";
import { fileLinkPort } from "../src/webview/fileLinks";
import { fileOpenPolicy, type FileOpenPolicy } from "../src/webview/fileOpenPort";
import { FileOpenPolicyContext } from "../src/webview/fileOpenPolicyContext";
import { resolvedFilePath } from "../src/webview/linkHovers";
import { altLabel, modifierLabel } from "../src/webview/modifierLabel";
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
   * default（含与 Alt 同按，不带 real）；清单外无 Ctrl/Cmd 仍发 choose（由宿主按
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

    // 辅助 Markdown（工具详情 / 计划 / 轨迹同类入口）：只跟随真实 / 只读档，不进入
    // 选择器也不触发外部程序；Shift 与正文一样不改变结果，Ctrl/Cmd 始终只读。
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(
        policy,
        <Markdown
          text={`[工具](${office})、\`weekly-report.pptx\` 与 [网页](${html})。`}
          fileLinks={fileLinkPort([office])}
        />,
      ));
      const real: OpenExtra = policy.realFileOnClick ? { real: true } : {};
      for (const target of [
        { label: "辅助 Office 锚点", element: find(`a[href="${office}"]`), path: office },
        { label: "辅助 Office 行内代码", element: findText("code > button.file-mention", "weekly-report.pptx"), path: office },
        { label: "辅助 HTML 锚点", element: find(`a[href="${html}"]`), path: html },
      ]) {
        click(target.element, {}, open(target.path, undefined, real), `${policyLabel} ${target.label} 普通单击`);
        click(target.element, { shiftKey: true }, open(target.path, undefined, real), `${policyLabel} ${target.label} Shift+单击`);
        click(target.element, { ctrlKey: true }, open(target.path, undefined), `${policyLabel} ${target.label} Ctrl+单击只读`);
        click(target.element, { metaKey: true }, open(target.path, undefined), `${policyLabel} ${target.label} Cmd+单击只读`);
        click(target.element, { altKey: true }, open(target.path, undefined, { real: true }), `${policyLabel} ${target.label} Alt+单击真实文件`);
        click(target.element, { ctrlKey: true, altKey: true }, open(target.path, undefined, { real: true }), `${policyLabel} ${target.label} Ctrl+Alt+单击真实文件`);
      }
    }

    show(withPolicy(
      fileOpenPolicy(true),
      <ToolCardBody card={{ kind: "web_search", answer: `[工具结果](${office})`, sources: [], truncated: false }} />,
    ));
    click(find(`a[href="${office}"]`), {}, open(office, undefined, { real: true }), "工具结果 Office 链接普通单击真实文件");
    click(find(`a[href="${office}"]`), { ctrlKey: true }, open(office, undefined), "工具结果 Office 链接 Ctrl+单击只读");
    click(find(`a[href="${office}"]`), { altKey: true }, open(office, undefined, { real: true }), "工具结果 Office 链接 Alt+单击真实文件");

    const openNode = { open: true, openedWhileActive: false, setOpen: () => {} };
    const alt = altLabel();
    const modifier = modifierLabel();
    const renderTool = (policy: FileOpenPolicy, tool: ToolCallView): void => {
      show(withPolicy(policy, <ToolRow tool={tool} node={openNode} />));
    };

    // 补丁文件卡（截图中的逐文件目标）：普通单击直接打开文件，跟随单击配置；Alt 恒
    // 真实，Ctrl/Cmd/Shift 恒只读。没有清单坐标，diff 不改变宿主直接打开的结果。
    const patchTool: ToolCallView = {
      id: "call-patch",
      name: "apply_patch",
      title: "",
      detail: "src/new.ts, src/old.ts",
      command: "src/new.ts, src/old.ts",
      status: "ok",
      input: JSON.stringify({ input: "*** Begin Patch\n*** End Patch" }),
      output: "Success",
      fileTargets: [
        { id: 1, label: "src/new.ts", filePath: "src/new.ts" },
        { id: 2, label: "src/old.ts", filePath: "src/old.ts" },
      ],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      renderTool(policy, patchTool);
      const target = findText("button.tool-patch-link", "src/new.ts");
      const plain = { type: "openFile", path: "src/new.ts", diff: true };
      click(
        target,
        {},
        policy.realFileOnClick ? { ...plain, real: true } : plain,
        `${policyLabel} 补丁文件卡 普通单击`,
      );
      click(target, { altKey: true }, { type: "openFile", path: "src/new.ts", diff: false, real: true }, `${policyLabel} 补丁文件卡 Alt+单击`);
      click(target, { ctrlKey: true }, { type: "openFile", path: "src/new.ts", diff: false }, `${policyLabel} 补丁文件卡 Ctrl+单击只读`);
      click(target, { metaKey: true }, { type: "openFile", path: "src/new.ts", diff: false }, `${policyLabel} 补丁文件卡 Cmd+单击只读`);
      click(target, { shiftKey: true }, { type: "openFile", path: "src/new.ts", diff: false }, `${policyLabel} 补丁文件卡 Shift+单击只读`);
      click(target, { ctrlKey: true, altKey: true }, { type: "openFile", path: "src/new.ts", diff: false, real: true }, `${policyLabel} 补丁文件卡 Ctrl+Alt+单击真实文件`);
      const expectedTitle = policy.realFileOnClick
        ? `src/new.ts\n${texts.readonlyCopyHint(modifier)}`
        : `src/new.ts\n${texts.readonlyCopyHint(modifier)}\n${texts.toolOpenFileHint(alt)}`;
      check(target.title === expectedTitle, `${policyLabel} 补丁文件卡悬停与单击档同步：${target.title}`);
      // 行头摘要里的同名目标不支持普通单击直接打开（单击仍是开合节点），Alt 提示保留。
      const summaryTarget = find("span.row-file-target");
      check(
        summaryTarget.title ===
          `src/new.ts\n${texts.readonlyCopyHint(modifier)}\n${texts.toolOpenFileHint(alt)}`,
        `${policyLabel} 行头文件目标仍提示 Alt（普通单击不开文件）：${summaryTarget.title}`,
      );
    }

    // 工具行摘要文件链接：普通单击直接打开文件（含键盘 Enter），跟随单击配置。
    const detailTool: ToolCallView = {
      id: "call-detail",
      name: "glob",
      title: "",
      detail: "src/a.ts",
      status: "ok",
      input: "{}",
      output: "",
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      renderTool(policy, detailTool);
      const link = find("span.row-detail-name.is-link");
      const plain = { type: "openFile", path: "src/a.ts", diff: false };
      click(link, {}, policy.realFileOnClick ? { ...plain, real: true } : plain, `${policyLabel} 工具行摘要 普通单击`);
      click(link, { ctrlKey: true }, plain, `${policyLabel} 工具行摘要 Ctrl+单击只读`);
      click(link, { altKey: true }, { ...plain, real: true }, `${policyLabel} 工具行摘要 Alt+单击真实文件`);
      click(link, { ctrlKey: true, altKey: true }, { ...plain, real: true }, `${policyLabel} 工具行摘要 Ctrl+Alt+单击真实文件`);
      const detailTitle = find("span.row-detail").title;
      check(
        detailTitle === (policy.realFileOnClick ? "src/a.ts" : `src/a.ts\n${texts.openRealFileHint(alt)}`),
        `${policyLabel} 工具行摘要悬停与单击档同步：${detailTitle}`,
      );
      frames.length = 0;
      const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      flushSync(() => {
        link.dispatchEvent(key);
      });
      const sent = frames.splice(0);
      const expected = canonical(policy.realFileOnClick ? { ...plain, real: true } : plain);
      check(
        sent.length === 1 && canonical(sent[0]) === expected,
        `${policyLabel} 工具行摘要 键盘 Enter：期望 ${expected}，实际 ${canonical(sent[0])}`,
      );
    }

    // 工具结果附带的文件列表：同样是普通单击直接打开文件。
    const filesTool: ToolCallView = {
      id: "call-files",
      name: "glob",
      title: "",
      detail: "query",
      status: "ok",
      input: "{}",
      output: "",
      files: [{ path: "src/f.ts" }],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      renderTool(policy, filesTool);
      const fileButton = findText("button.lump-btn", "src/f.ts");
      const plain = { type: "openFile", path: "src/f.ts", diff: true };
      click(fileButton, {}, policy.realFileOnClick ? { ...plain, real: true } : plain, `${policyLabel} 工具文件列表 普通单击`);
      click(fileButton, { altKey: true }, { type: "openFile", path: "src/f.ts", diff: false, real: true }, `${policyLabel} 工具文件列表 Alt+单击`);
      click(fileButton, { ctrlKey: true }, { type: "openFile", path: "src/f.ts", diff: false }, `${policyLabel} 工具文件列表 Ctrl+单击只读`);
      check(
        fileButton.title === (policy.realFileOnClick
          ? `src/f.ts\n${texts.readonlyCopyHint(modifier)}`
          : `src/f.ts\n${texts.readonlyCopyHint(modifier)}\n${texts.openRealFileHint(alt)}`),
        `${policyLabel} 工具文件列表悬停与单击档同步：${fileButton.title}`,
      );
    }

    // 读 / 写 / 编辑与技能节点的行头仍是普通单击开合节点，Alt 提示不随配置隐藏。
    const readTool: ToolCallView = {
      id: "call-read",
      name: "read",
      title: "",
      detail: "src/a.ts",
      status: "ok",
      input: '{"file_path":"src/a.ts"}',
      filePath: "src/a.ts",
    };
    renderTool(fileOpenPolicy(true), readTool);
    const readHead = find("button.row-head");
    check(
      readHead.title ===
        `${texts.readonlyCopyHint(modifier)}\n${texts.toolOpenFileHint(alt)}`,
      `行头开合节点仍提示 Alt（普通单击不开文件）：${readHead.title}`,
    );

    // 轮尾文件芯片：没有本轮坐标时普通单击直接打开文件，跟随配置；有坐标时普通单击
    // 仍看本轮快照对比（配置不改变），Alt 真实、Ctrl/Cmd/Shift 只读。
    const changes = {
      seq: 5,
      turn: 2,
      files: [{ path: "src/a.ts", display: "src/a.ts", added: 1, deleted: 0 }],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(policy, <FileChips label="本轮文件改动" paths={[{ path: "src/a.ts" }]} />));
      const chip = find("button.file-chip");
      const plain = { type: "openFile", path: "src/a.ts", diff: true };
      click(chip, {}, policy.realFileOnClick ? { ...plain, real: true } : plain, `${policyLabel} 文件芯片无坐标 普通单击`);
      click(chip, { altKey: true }, { type: "openFile", path: "src/a.ts", diff: false, real: true }, `${policyLabel} 文件芯片无坐标 Alt+单击`);
      click(chip, { ctrlKey: true }, { type: "openFile", path: "src/a.ts", diff: false }, `${policyLabel} 文件芯片无坐标 Ctrl+单击只读`);
      click(chip, { shiftKey: true }, { type: "openFile", path: "src/a.ts", diff: false }, `${policyLabel} 文件芯片无坐标 Shift+单击只读`);
      const expectedTitle = [
        resolvedFilePath(undefined, "src/a.ts"),
        texts.readonlyCopyHint(modifier),
        ...(policy.realFileOnClick ? [] : [texts.openChangesHint(alt)]),
      ].join("\n");
      check(chip.title === expectedTitle, `${policyLabel} 文件芯片无坐标悬停：${chip.title}`);

      show(withPolicy(policy, <FileChips label="本轮文件改动" paths={[{ path: "src/a.ts" }]} changes={changes} />));
      const listedChip = find("button.file-chip");
      const coords = { seq: 5, turn: 2, index: 0 };
      click(
        listedChip,
        {},
        { type: "openFile", path: "src/a.ts", diff: true, changes: coords },
        `${policyLabel} 文件芯片有坐标 普通单击看改动（配置不改变）`,
      );
      click(
        listedChip,
        { altKey: true },
        { type: "openFile", path: "src/a.ts", diff: false, real: true, changes: coords },
        `${policyLabel} 文件芯片有坐标 Alt+单击真实文件`,
      );
      click(
        listedChip,
        { ctrlKey: true },
        { type: "openFile", path: "src/a.ts", diff: false, changes: coords },
        `${policyLabel} 文件芯片有坐标 Ctrl+单击只读`,
      );
      check(
        listedChip.title ===
          [resolvedFilePath(undefined, "src/a.ts"), texts.readonlyCopyHint(modifier), texts.openChangesHint(alt)].join("\n"),
        `${policyLabel} 文件芯片有坐标仍保留 Alt 提示：${listedChip.title}`,
      );
    }

    // 轮尾改动文件卡片：普通单击固定看本轮快照对比，Alt 真实，配置不改变其单击语义。
    const summary = {
      turn: 2,
      files: [{ path: "src/a.ts", display: "src/a.ts", added: 1, deleted: 0 }],
      total: 1,
      added: 1,
      deleted: 0,
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(
        policy,
        <ChangesCard sessionId="s1" coordinates={{ turn: 2, seq: 5 }} summary={summary} />,
      ));
      const row = find("button.changes-card-row");
      const coords = { seq: 5, turn: 2, index: 0 };
      click(
        row,
        {},
        { type: "openFile", path: "src/a.ts", diff: true, changes: coords },
        `${policyLabel} 改动卡片 普通单击看改动（配置不改变）`,
      );
      click(
        row,
        { altKey: true },
        { type: "openFile", path: "src/a.ts", diff: false, real: true, changes: coords },
        `${policyLabel} 改动卡片 Alt+单击真实文件`,
      );
      click(
        row,
        { ctrlKey: true },
        { type: "openFile", path: "src/a.ts", diff: false, changes: coords },
        `${policyLabel} 改动卡片 Ctrl+单击只读`,
      );
      check(
        row.title ===
          [resolvedFilePath(undefined, "src/a.ts"), texts.readonlyCopyHint(modifier), texts.openChangesHint(alt)].join("\n"),
        `${policyLabel} 改动卡片普通单击看改动，仍保留 Alt 提示：${row.title}`,
      );
    }
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
  return { checks };
}
