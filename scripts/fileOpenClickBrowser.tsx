/** 文件打开入口的真实发帧回归；在独立 jsdom realm 中驱动生产组件。 */
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ChangesSummaryView, MessageView, ToolCallView } from "../src/shared/chat";
import {
  DEFAULT_FILE_OPEN_PREFERENCE, FILE_OPEN_CHOICES, NO_FILE_EXTENSION, offersOpenChoice,
  type FileOpenChoice, type FileOpenPreference, type FileOpenPrompt,
} from "../src/shared/fileOpen";
import { ChangesCard } from "../src/webview/components/ChangesCard";
import { FileOpenPromptLayer } from "../src/webview/components/FileOpenDialog";
import { Message } from "../src/webview/components/Message";
import { Markdown } from "../src/webview/components/Markdown";
import { FileChips, ToolRow } from "../src/webview/components/Rows";
import { ToolCardBody } from "../src/webview/components/ToolCards";
import { dispatchEscape } from "../src/webview/escapeOwner";
import { fileLinkPort } from "../src/webview/fileLinks";
import { FileOpenPolicyContext } from "../src/webview/fileOpenPolicyContext";
import { resolvedFilePath } from "../src/webview/linkHovers";
import { altLabel, modifierLabel } from "../src/webview/modifierLabel";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

interface Frame {
  type: string;
  [key: string]: unknown;
}

type OpenExtra = {
  readonly real?: true;
  readonly openWith?: "choose" | "default";
  readonly openDirectoryInOS?: true;
};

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
  const alt = altLabel();
  const modifier = modifierLabel();
  const render = (node: ReactNode, dictionary = texts): void => {
    flushSync(() => root.render(<TextsContext.Provider value={dictionary}>{node}</TextsContext.Provider>));
  };
  const show = (node: ReactNode): void => {
    render(null);
    render(node);
  };
  const fileOpenPolicy = (openRealFileOnClick: boolean, extensions = DEFAULT_FILE_OPEN_PREFERENCE.extensions): FileOpenPreference =>
    ({ ...DEFAULT_FILE_OPEN_PREFERENCE, openRealFileOnClick, extensions, available: FILE_OPEN_CHOICES });
  const withPolicy = (policy: FileOpenPreference, node: ReactNode): ReactNode => (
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
  /** 正文矩阵：Shift 不改变结果；Alt 单独请求本机原件；Ctrl/Cmd 依文件类型启用及保护情况分派。 */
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
   * 正文入口预期：清单内无 Ctrl/Cmd 且未按 Alt 时固定只发 choose（不带 real，不跟随
   * 普通单击偏好），Ctrl/Cmd 通常走 default，受保护类型走 choose（含与 Alt 同按，不带 real）；清单外无
   * Ctrl/Cmd 仍发 choose（由宿主按最终 stat 裁决，偏好打开时附带 real），Ctrl/Cmd
   * 只读。Alt 无论清单内外都只发 real（不带 openWith）；Ctrl/Cmd+Alt 的清单外文件
   * 同样只请求本机原件。
   */
  const expectedBody = (list: boolean, policy: boolean, combo: Combo, protectedType = false): OpenExtra => {
    let intent: OpenExtra;
    if (combo.ctrl) {
      intent = list ? { openWith: protectedType ? "choose" : "default" } : combo.alt ? { real: true } : {};
    } else if (combo.alt) {
      intent = { real: true };
    } else if (list) {
      intent = { openWith: "choose" };
    } else {
      intent = policy ? { openWith: "choose", real: true } : { openWith: "choose" };
    }
    return combo.ctrl || combo.alt ? { ...intent, openDirectoryInOS: true } : intent;
  };
  const plainCombo = combos[0]!;

  try {
    const office = "docs/weekly-report.pptx";
    const html = "out/index.HtML";
    const pdf = "docs/manual.pdf";
    const code = "src/a.ts";
    const binary = "bin/report.EXE";
    const extensionless = "bin/runner";
    const body: MessageView = {
      id: "a:1",
      role: "assistant",
      ts: 1,
      segments: [{
        kind: "text",
        id: "answer",
        text: `看 [周报](${office})、[网页](${html})、[手册](${pdf})、[产物](${binary})、[未知](${extensionless})、[源码行](${code}#L12)、\`weekly-report.pptx\` 与 \`a.ts\`。`,
      }],
      produced: [
        { path: office, seq: 1 },
        { path: html, seq: 2 },
        { path: pdf, seq: 3 },
        { path: code, seq: 4 },
      ],
    };

    // 正文锚点、行内代码：常规清单内、受保护清单内和清单外的完整修饰键矩阵。
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(policy, <Message message={body} />));
      const targets = [
        { label: "Office 锚点", element: find(`a[href="${office}"]`), path: office, line: undefined, list: true },
        { label: "HTML 锚点", element: find(`a[href="${html}"]`), path: html, line: undefined, list: true },
        { label: "PDF 锚点", element: find(`a[href="${pdf}"]`), path: pdf, line: undefined, list: true },
        { label: "二进制产物锚点", element: find(`a[href="${binary}"]`), path: binary, line: undefined, list: true, protectedType: true },
        { label: "无后缀锚点", element: find(`a[href="${extensionless}"]`), path: extensionless, line: undefined, list: true, protectedType: true },
        { label: "带行号源码锚点", element: find(`a[href="${code}#L12"]`), path: code, line: 12, list: false },
        { label: "Office 行内代码", element: findText("code > button.file-mention", "weekly-report.pptx"), path: office, line: undefined, list: true },
        { label: "源码行内代码", element: findText("code > button.file-mention", "a.ts"), path: code, line: undefined, list: false },
      ];
      for (const target of targets) {
        const expectedTitle = target.list
          ? [
              target.path,
              ...(target.protectedType ? [] : [texts.openWithDefaultHint(modifierLabel())]),
              texts.openRealFileHint(altLabel()),
            ].join("\n")
          : [
              target.path,
              ...(policy.openRealFileOnClick
                ? [texts.readonlyCopyHint(modifierLabel())]
                : [texts.openRealFileHint(altLabel())]),
            ].join("\n");
        check(
          target.element.title === expectedTitle,
          `${policyLabel} ${target.label} 悬停：期望 ${JSON.stringify(expectedTitle)}，实际 ${JSON.stringify(target.element.title)}`,
        );
        for (const combo of combos) {
          click(
            target.element,
            combo.modifiers,
            open(target.path, target.line, expectedBody(target.list, policy.openRealFileOnClick, combo, target.protectedType)),
            `${policyLabel} ${target.label} ${combo.name}`,
          );
        }
      }
    }

    // 仅切换记忆，不换清单、开关或消息：同一条正文也必须立即更新提示。
    const saved = fileOpenPolicy(false);
    for (const [choice, hint] of [
      ["externalDefault", texts.openRealFileHint(alt)], ["vscodeReal", texts.openWithDefaultHint(modifier)],
    ] as const) {
      render(withPolicy({ ...saved, choices: { ".pdf": choice, ".exe": "vscodeReal" } }, <Message message={body} />));
      const link = find(`a[href="${pdf}"]`);
      check(link.title === `${pdf}\n${hint}`, `${choice} 记忆去掉等效提示：${link.title}`);
      check(find(`a[href="${binary}"]`).title === binary, "两种修饰键都等效时只显示路径");
      click(link, {}, open(pdf, undefined, { openWith: "choose" }), "去重后普通单击仍由宿主裁决");
    }

    // 保持同一条正文，模拟特殊配置回帧：移除内置项、启用自定义项，再清空清单；普通
    // 单击偏好打开时清单内自定义类型仍只发 choose（不带 real），Alt 仍只请求本机原件。
    for (const policy of [false, true]) {
      for (const extensions of [[".ts"], []]) {
        const enabled = extensions.includes(".ts");
        const policyLabel = policy ? "偏好打开" : "偏好关闭";
        render(withPolicy(fileOpenPolicy(policy, extensions), <Message message={body} />));
        const manual = find(`a[href="${pdf}"]`);
        const source = findText("code > button.file-mention", "a.ts");
        check(
          !manual.title.includes(texts.openWithDefaultHint(modifierLabel())),
          `${policyLabel} 移除 PDF 后悬停不再提示 Ctrl/Cmd 默认程序`,
        );
        check(
          manual.title ===
            [pdf, ...(policy ? [texts.readonlyCopyHint(modifierLabel())] : [texts.openRealFileHint(altLabel())])].join("\n"),
          `${policyLabel} 移除 PDF 后悬停按普通单击偏好只留一档：${manual.title}`,
        );
        click(manual, { ctrlKey: true }, open(pdf, undefined, { openDirectoryInOS: true }), `${policyLabel} 移除 PDF 后 Ctrl 只读`);
        click(
          manual,
          {},
          open(pdf, undefined, policy ? { openWith: "choose", real: true } : { openWith: "choose" }),
          `${policyLabel} 移除 PDF 后普通单击按偏好发 choose`,
        );
        check(
          source.title.includes(texts.openWithDefaultHint(modifierLabel())) === enabled,
          `${policyLabel} 自定义类型悬停的 Ctrl/Cmd 默认程序提示随清单更新`,
        );
        if (enabled) {
          check(
            source.title ===
              [code, texts.openWithDefaultHint(modifierLabel()), texts.openRealFileHint(altLabel())].join("\n"),
            `${policyLabel} 自定义类型悬停始终给出两行快捷键提示：${source.title}`,
          );
          click(source, {}, open(code, undefined, { openWith: "choose" }), `${policyLabel} 自定义类型普通单击只发 choose`);
          click(source, { shiftKey: true }, open(code, undefined, { openWith: "choose" }), `${policyLabel} 自定义类型 Shift+单击只发 choose`);
        } else {
          check(
            source.title ===
              [code, ...(policy ? [texts.readonlyCopyHint(modifierLabel())] : [texts.openRealFileHint(altLabel())])].join("\n"),
            `${policyLabel} 清空清单后悬停按普通单击偏好只留一档：${source.title}`,
          );
        }
        click(source, { metaKey: true }, open(code, undefined, enabled ? { openWith: "default", openDirectoryInOS: true } : { openDirectoryInOS: true }), `${policyLabel} 自定义类型 Cmd 随清单更新`);
        click(source, { altKey: true }, open(code, undefined, { real: true, openDirectoryInOS: true }), `${policyLabel} 自定义类型 Alt 只请求本机原件`);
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
        const expectedTitle = target.list
          ? [target.path, texts.openWithDefaultHint(modifierLabel()), texts.openRealFileHint(altLabel())].join("\n")
          : [
              target.path,
              ...(policy.openRealFileOnClick
                ? [texts.readonlyCopyHint(modifierLabel())]
                : [texts.openRealFileHint(altLabel())]),
            ].join("\n");
        check(
          target.element.title === expectedTitle,
          `${policyLabel} ${target.label} 悬停：期望 ${JSON.stringify(expectedTitle)}，实际 ${JSON.stringify(target.element.title)}`,
        );
        for (const combo of combos) {
          click(
            target.element,
            combo.modifiers,
            open(target.path, target.line, expectedBody(target.list, policy.openRealFileOnClick, combo)),
            `${policyLabel} ${target.label} ${combo.name}`,
          );
        }
      }
    }

    const directTitle = (path: string, policy: FileOpenPreference) => [
      path,
      ...(offersOpenChoice(path, policy.extensions)
        ? [texts.openWithDefaultHint(modifier), texts.openRealFileHint(alt)]
        : policy.openRealFileOnClick
          ? [texts.readonlyCopyHint(modifier)]
          : [texts.openRealFileHint(alt)]),
    ].join("\n");
    const directFrame = (
      path: string,
      policy: FileOpenPreference,
      combo: Combo,
      changes?: { seq: number; turn: number; index: number },
    ): Frame => ({
      type: "openFile",
      path,
      link: true,
      diff: false,
      ...(changes === undefined ? {} : { changes }),
      ...expectedBody(offersOpenChoice(path, policy.extensions), policy.openRealFileOnClick, combo),
    });
    // 辅助 Markdown 与正文文件链接共用同一份特殊类型与修饰键矩阵。
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(
        policy,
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
        const special = offersOpenChoice(target.path, policy.extensions);
        const title = special
          ? [target.path, texts.openWithDefaultHint(modifier), texts.openRealFileHint(alt)].join("\n")
          : directTitle(target.path, policy);
        check(target.element.title === title, `${policyLabel} ${target.label} 悬停：${target.element.title}`);
        for (const combo of combos) {
          click(
            target.element,
            combo.modifiers,
            open(target.path, undefined, expectedBody(special, policy.openRealFileOnClick, combo)),
            `${policyLabel} ${target.label} ${combo.name}`,
          );
        }
      }
    }

    show(withPolicy(
      fileOpenPolicy(true),
      <ToolCardBody card={{ kind: "web_search", answer: `[工具结果](${office})`, sources: [], truncated: false }} />,
    ));
    click(find(`a[href="${office}"]`), {}, open(office, undefined, { openWith: "choose" }), "工具结果 Office 链接普通单击进入打开方式选择");
    click(find(`a[href="${office}"]`), { ctrlKey: true }, open(office, undefined, { openWith: "default", openDirectoryInOS: true }), "工具结果 Office 链接 Ctrl+单击系统默认程序");
    click(find(`a[href="${office}"]`), { altKey: true }, open(office, undefined, { real: true, openDirectoryInOS: true }), "工具结果 Office 链接 Alt+单击本机原件");

    const openNode = { open: true, openedWhileActive: false, setOpen: () => {} };
    const renderTool = (policy: FileOpenPreference, tool: ToolCallView, patchRoot?: string): void => {
      show(withPolicy(policy, <ToolRow tool={tool} node={openNode} patchRoot={patchRoot} />));
    };
    const messageWithTool = (id: string, tool: ToolCallView): MessageView => ({
      id,
      role: "assistant",
      ts: 1,
      segments: [{ kind: "tool", id: `tool:${id}`, tool }],
    });
    const openPatchMessage = (
      message: MessageView,
      options: { summary?: ChangesSummaryView; cwd?: string; workingDirectory?: string } = {},
    ): void => {
      show(withPolicy(
        fileOpenPolicy(true),
        <Message
          message={message}
          cwd={options.cwd ?? "/repo"}
          workingDirectory={options.workingDirectory ?? "/repo/sub"}
          changesSummary={options.summary}
          transcriptView="verbose"
        />,
      ));
      const head = find("button.row-head");
      flushSync(() => {
        head.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
    };
    const diffGeometry = (contentTops: readonly number[]): { body: HTMLElement; hunks: HTMLElement[] } => {
      const body = find(".diff-body");
      const hunks = [...host.querySelectorAll<HTMLElement>(".diff-hunk")];
      const rect = (top: number): DOMRect => ({
        x: 0, y: top, top, left: 0, right: 0, bottom: top + 10, width: 0, height: 10,
        toJSON: () => ({}),
      });
      body.getBoundingClientRect = () => rect(100);
      hunks.forEach((hunk, index) => {
        hunk.getBoundingClientRect = () => rect(contentTops[index]! - body.scrollTop);
      });
      return { body, hunks };
    };
    const clickPatchJump = (element: HTMLElement, body: HTMLElement, expectedTop: number, why: string): void => {
      frames.length = 0;
      flushSync(() => {
        element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      check(frames.length === 0, `${why}：普通单击不发打开帧`);
      check(body.scrollTop === expectedTop, `${why}：期望 scrollTop ${expectedTop}，实际 ${body.scrollTop}`);
    };

    // 所有直接入口都执行文件链接分派，并明确不请求对比。
    const checkDirect = (element: HTMLElement, path: string, policy: FileOpenPreference, label: string, title = element.title) => {
      for (const combo of combos) {
        click(element, combo.modifiers, directFrame(path, policy, combo), `${label} ${combo.name}`);
      }
      check(title === directTitle(path, policy), `${label} 悬停与单击档同步：${title}`);
    };

    // 补丁文件卡与同名行头分别验证，不能互换策略。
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
      checkDirect(target, "src/new.ts", policy, `${policyLabel} 补丁文件卡`);
      check(
        target.querySelector('svg[data-icon="open-file"]') !== null &&
          target.querySelector('svg[data-icon="jump-to-diff"]') === null,
        `${policyLabel} 直接打开的补丁目标保持外链图标`,
      );
      // 行头摘要里的同名目标不支持普通单击直接打开（单击仍是开合节点），Alt 提示保留。
      const summaryTarget = find("span.row-file-target");
      check(
        summaryTarget.title ===
          `src/new.ts\n${texts.readonlyCopyHint(modifier)}\n${texts.toolOpenFileHint(alt)}`,
        `${policyLabel} 行头文件目标仍提示 Alt（普通单击不开文件）：${summaryTarget.title}`,
      );
    }

    // 有对应 diff 的多文件补丁目标：普通单击只把 diff 正文滚到该文件第一条 hunk，
    // 不发打开帧；其余修饰键档按文件链接分派打开文件。目标路径是相对拼写，
    // hunk.path 是执行世界的绝对路径，按该轮可信改动清单记录的历史根匹配。
    const patchDiffTool: ToolCallView = {
      ...patchTool,
      id: "call-patch-diff",
      fileTargets: [
        { id: 1, label: "src/new.ts", filePath: "src/new.ts" },
        { id: 2, label: "src/old.ts", filePath: "src/old.ts" },
        { id: 3, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
        { id: 4, label: "src/untracked.ts", filePath: "src/untracked.ts" },
      ],
      diff: [
        { path: "D:/repo/src/old.ts", lines: [{ kind: "add", text: "old" }], added: 1, removed: 0 },
        { path: "D:/repo/src/new.ts", lines: [{ kind: "add", text: "new" }], added: 1, removed: 0 },
        { path: "D:/repo/src/from.ts", lines: [{ kind: "del", text: "from" }], added: 0, removed: 1 },
        { path: "D:/repo/src/to.ts", lines: [{ kind: "add", text: "to" }], added: 1, removed: 0 },
        { path: "D:/repo/src/new.ts", lines: [{ kind: "add", text: "new again" }], added: 1, removed: 0 },
      ],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      renderTool(policy, patchDiffTool, "D:\\repo");
      const body = find(".diff-body");
      const hunks = [...host.querySelectorAll<HTMLElement>(".diff-hunk")];
      check(
        hunks.length === 5 && hunks.every((hunk, index) => hunk.dataset.diffIndex === String(index)),
        `${policyLabel} 每个 hunk 带稳定下标`,
      );
      const rect = (top: number): DOMRect => ({
        x: 0, y: top, top, left: 0, right: 0, bottom: top + 10, width: 0, height: 10,
        toJSON: () => ({}),
      });
      const contentTops = [110, 410, 510, 610, 710];
      body.getBoundingClientRect = () => rect(100);
      hunks.forEach((hunk, index) => {
        hunk.getBoundingClientRect = () => rect(contentTops[index]! - body.scrollTop);
      });
      const target = findText("button.tool-patch-link", "src/new.ts");
      const oldTarget = findText("button.tool-patch-link", "src/old.ts");
      const moveTarget = findText("button.tool-patch-link", "src/to.ts");
      const untracked = findText("button.tool-patch-link", "src/untracked.ts");
      const jumpTitle = (path: string) =>
        [path, texts.patchTargetJumpHint, texts.readonlyCopyHint(modifier), texts.openChangesHint(alt)].join("\n");
      check(target.title === jumpTitle("src/new.ts"), `${policyLabel} 可跳目标悬停说明跳转、只读与本机原件`);
      check(moveTarget.title === jumpTitle("src/to.ts"), `${policyLabel} 移动目标悬停同样不随配置变化`);
      for (const element of [target, oldTarget, moveTarget]) {
        check(
          element.querySelector('svg[data-icon="jump-to-diff"]') !== null &&
            element.querySelector('svg[data-icon="open-file"]') === null,
          `${policyLabel} 可跳目标使用跳转图标：${element.textContent}`,
        );
      }
      check(
        untracked.querySelector('svg[data-icon="open-file"]') !== null &&
          untracked.querySelector('svg[data-icon="jump-to-diff"]') === null,
        `${policyLabel} 无对应 diff 的目标保持外链图标`,
      );
      check(
        untracked.title === directTitle("src/untracked.ts", policy),
        `${policyLabel} 无对应 diff 的补丁目标悬停跟随直接入口`,
      );
      click(
        untracked,
        {},
        directFrame("src/untracked.ts", policy, plainCombo),
        `${policyLabel} 无对应 diff 的补丁目标普通单击打开文件`,
      );
      for (const [element, expectedTop, why] of [
        [target, 310, "普通单击跳到该文件第一条 hunk（不是第二条）"],
        [oldTarget, 10, "跳到旧文件所在 hunk"],
        [moveTarget, 510, "移动目标优先跳到目标路径的改动"],
      ] as const) {
        frames.length = 0;
        flushSync(() => {
          element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        });
        check(frames.length === 0, `${policyLabel} ${why}：普通单击不发打开帧`);
        check(body.scrollTop === expectedTop, `${policyLabel} ${why}：期望 scrollTop ${expectedTop}，实际 ${body.scrollTop}`);
      }
      for (const combo of combos.filter((candidate) => candidate.name !== "普通单击")) {
        click(
          target,
          combo.modifiers,
          directFrame("src/new.ts", policy, combo),
          `${policyLabel} 可跳目标 ${combo.name}`,
        );
      }
    }

    // 真实 Message 通过 changesSummary 接入历史根：同一行里根 README.md 没有 hunk，
    // docs/README.md 精确认领唯一 hunk；foo.ts 与 sub/foo.ts 各自落到自己的绝对路径。
    const scopedPatchTool: ToolCallView = {
      ...patchTool,
      id: "call-patch-scoped",
      fileTargets: [
        { id: 1, label: "foo.ts", filePath: "foo.ts" },
        { id: 2, label: "sub/foo.ts", filePath: "sub/foo.ts" },
        { id: 3, label: "README.md", filePath: "README.md" },
        { id: 4, label: "docs/README.md", filePath: "docs/README.md" },
      ],
      diff: [
        { path: "/repo/foo.ts", lines: [{ kind: "add", text: "root foo" }], added: 1, removed: 0 },
        { path: "/repo/sub/foo.ts", lines: [{ kind: "add", text: "nested foo" }], added: 1, removed: 0 },
        { path: "/repo/docs/README.md", lines: [{ kind: "add", text: "docs" }], added: 1, removed: 0 },
      ],
    };
    const scopedMessage = messageWithTool("a:scoped", scopedPatchTool);
    const scopedSummary: ChangesSummaryView = {
      turn: 1,
      cwd: "/repo",
      files: [{ path: "foo.ts", display: "foo.ts", added: 1, deleted: 0 }],
      total: 1,
      added: 1,
      deleted: 0,
    };
    const checkScopedJump = (label: string): void => {
      const { body } = diffGeometry([110, 410, 610]);
      const rootFoo = findText("button.tool-patch-link", "foo.ts");
      const nestedFoo = findText("button.tool-patch-link", "sub/foo.ts");
      const rootReadme = findText("button.tool-patch-link", "README.md");
      const docsReadme = findText("button.tool-patch-link", "docs/README.md");
      check(
        rootFoo.querySelector('svg[data-icon="jump-to-diff"]') !== null &&
          nestedFoo.querySelector('svg[data-icon="jump-to-diff"]') !== null,
        `${label}：foo.ts 与 sub/foo.ts 都有各自可跳的 hunk`,
      );
      check(
        rootReadme.querySelector('svg[data-icon="open-file"]') !== null &&
          rootReadme.querySelector('svg[data-icon="jump-to-diff"]') === null,
        `${label}：新增的根 README.md 没有 hunk，保持直接打开图标，不抢 docs/README.md 的 hunk`,
      );
      check(
        docsReadme.querySelector('svg[data-icon="jump-to-diff"]') !== null,
        `${label}：docs/README.md 精确认领自己的 hunk`,
      );
      clickPatchJump(rootFoo, body, 10, `${label} foo.ts 跳到 /repo/foo.ts，不是最新目录下的第二个 hunk`);
      clickPatchJump(nestedFoo, body, 310, `${label} sub/foo.ts 跳到 /repo/sub/foo.ts`);
      clickPatchJump(docsReadme, body, 510, `${label} docs/README.md 跳到 /repo/docs/README.md`);
    };

    openPatchMessage(scopedMessage, { summary: scopedSummary });
    checkScopedJump("可信 changesSummary 的 cwd=/repo");

    // 旧 Host 有清单但没有 cwd：回退会话创建目录 /repo，同样不能用最新 workingDirectory。
    const oldHostSummary: ChangesSummaryView = {
      turn: scopedSummary.turn,
      files: scopedSummary.files,
      total: scopedSummary.total,
      added: scopedSummary.added,
      deleted: scopedSummary.deleted,
    };
    openPatchMessage(scopedMessage, { summary: oldHostSummary });
    checkScopedJump("旧 Host 清单缺 cwd 时回退创建目录");

    // 没有可信清单：不拿最新 workingDirectory=/repo/sub 倒推；foo.ts 后缀歧义不跳，
    // sub/foo.ts 与 docs/README.md 按唯一后缀认领，根 README.md 不抢。
    openPatchMessage(scopedMessage);
    {
      const { body } = diffGeometry([110, 410, 610]);
      const rootFoo = findText("button.tool-patch-link", "foo.ts");
      const nestedFoo = findText("button.tool-patch-link", "sub/foo.ts");
      const rootReadme = findText("button.tool-patch-link", "README.md");
      const docsReadme = findText("button.tool-patch-link", "docs/README.md");
      check(
        rootFoo.querySelector('svg[data-icon="open-file"]') !== null &&
          rootFoo.querySelector('svg[data-icon="jump-to-diff"]') === null,
        "没有可信清单时 foo.ts 不能按最新 workingDirectory=/repo/sub 误跳到 /repo/sub/foo.ts",
      );
      check(
        rootReadme.querySelector('svg[data-icon="open-file"]') !== null &&
          rootReadme.querySelector('svg[data-icon="jump-to-diff"]') === null,
        "没有可信清单时根 README.md 仍不抢 docs/README.md 的 hunk",
      );
      check(
        nestedFoo.querySelector('svg[data-icon="jump-to-diff"]') !== null &&
          docsReadme.querySelector('svg[data-icon="jump-to-diff"]') !== null,
        "没有可信清单时 sub/foo.ts 与 docs/README.md 仍按唯一后缀认领",
      );
      clickPatchJump(nestedFoo, body, 310, "无根 sub/foo.ts 的唯一后缀认领");
      clickPatchJump(docsReadme, body, 510, "无根 docs/README.md 的唯一后缀认领");
    }

    // 原 /repo/apps/web 的 ../shared/a.ts 用该轮清单记录根解析到 /repo/apps/shared/a.ts；
    // 即使最新 workingDirectory 已切到 /repo/sub 也不漂到 /repo/shared/a.ts。
    const historicalTool: ToolCallView = {
      ...patchTool,
      id: "call-patch-history",
      fileTargets: [{ id: 1, label: "../shared/a.ts", filePath: "../shared/a.ts" }],
      diff: [
        { path: "/repo/apps/shared/a.ts", lines: [{ kind: "add", text: "right" }], added: 1, removed: 0 },
        { path: "/repo/shared/a.ts", lines: [{ kind: "add", text: "drift" }], added: 1, removed: 0 },
      ],
    };
    const historicalMessage = messageWithTool("a:history", historicalTool);
    const historicalSummary: ChangesSummaryView = {
      turn: 1,
      cwd: "/repo/apps/web",
      files: [],
      total: 0,
      added: 0,
      deleted: 0,
    };
    openPatchMessage(historicalMessage, { summary: historicalSummary, cwd: "/repo", workingDirectory: "/repo/sub" });
    {
      const { body } = diffGeometry([110, 410]);
      const target = findText("button.tool-patch-link", "../shared/a.ts");
      check(
        target.querySelector('svg[data-icon="jump-to-diff"]') !== null,
        "Message + changesSummary 按历史根 /repo/apps/web 解析父目录相对目标",
      );
      clickPatchJump(
        target,
        body,
        10,
        "最新 workingDirectory 切到 /repo/sub 后仍跳到 /repo/apps/shared/a.ts 首条 hunk",
      );
    }
    // 没有可信清单时，即使 workingDirectory 恰好是旧根，含 .. 的相对目标也不靠后缀猜。
    openPatchMessage(historicalMessage, { cwd: "/repo", workingDirectory: "/repo/apps/web" });
    {
      const target = findText("button.tool-patch-link", "../shared/a.ts");
      check(
        target.querySelector('svg[data-icon="open-file"]') !== null &&
          target.querySelector('svg[data-icon="jump-to-diff"]') === null,
        "没有可信清单时含 .. 的相对目标不靠后缀猜，也不读最新 workingDirectory",
      );
    }

    // 移动目标两侧都有 hunk：目标路径先定案后，源侧 hunk 也归它占用，根 README.md 不能抢。
    const movePatchTool: ToolCallView = {
      ...patchTool,
      id: "call-patch-move",
      fileTargets: [
        { id: 1, label: "README.md", filePath: "README.md" },
        { id: 2, from: "docs/README.md", label: "docs/b.md", filePath: "docs/b.md" },
      ],
      diff: [
        { path: "/repo/docs/README.md", lines: [{ kind: "del", text: "old readme" }], added: 0, removed: 1 },
        { path: "/repo/docs/b.md", lines: [{ kind: "add", text: "new b" }], added: 1, removed: 0 },
      ],
    };
    for (const [label, summary] of [
      ["可信清单根", scopedSummary],
      ["无历史根", undefined],
    ] as const) {
      openPatchMessage(messageWithTool(`a:move-${label}`, movePatchTool), { summary });
      const { body } = diffGeometry([110, 410]);
      const rootReadme = findText("button.tool-patch-link", "README.md");
      const moveTarget = findText("button.tool-patch-link", "docs/b.md");
      check(
        rootReadme.querySelector('svg[data-icon="open-file"]') !== null &&
          rootReadme.querySelector('svg[data-icon="jump-to-diff"]') === null,
        `${label}：移动目标已匹配 docs/b.md 后，根 README.md 不能靠后缀抢走源侧 docs/README.md`,
      );
      check(
        moveTarget.querySelector('svg[data-icon="jump-to-diff"]') !== null,
        `${label}：移动目标跳到目标路径 docs/b.md`,
      );
      clickPatchJump(moveTarget, body, 310, `${label}：移动目标 docs/README.md -> docs/b.md 跳到目标侧 hunk`);
    }

    // 删除目标没有 filePath，只以 label 占住删除 hunk；新增的根 README.md 与删除目标
    // 都不能跳，ToolFileViews 只给有 filePath 的目标按钮，删除目标保持静态文本。
    const deletePatchTool: ToolCallView = {
      ...patchTool,
      id: "call-patch-delete",
      fileTargets: [
        { id: 1, label: "README.md", filePath: "README.md" },
        { id: 2, label: "docs/README.md" },
      ],
      diff: [
        { path: "/repo/docs/README.md", lines: [{ kind: "del", text: "deleted" }], added: 0, removed: 1 },
      ],
    };
    for (const [label, summary] of [
      ["可信清单根", scopedSummary],
      ["无历史根", undefined],
    ] as const) {
      openPatchMessage(messageWithTool(`a:delete-${label}`, deletePatchTool), { summary });
      const rootReadme = findText("button.tool-patch-link", "README.md");
      check(
        rootReadme.querySelector('svg[data-icon="open-file"]') !== null &&
          rootReadme.querySelector('svg[data-icon="jump-to-diff"]') === null,
        `${label}：删除目标占住 docs/README.md 的删除 hunk，根 README.md 不能靠后缀抢跳`,
      );
      const staticTarget = findText("span.tool-patch-target", "docs/README.md");
      check(
        staticTarget.querySelector("button") === null &&
          ![...host.querySelectorAll<HTMLElement>("button.tool-patch-link")].some(
            (button) => button.textContent === "docs/README.md",
          ),
        `${label}：删除目标没有 filePath，只渲染静态占位，不能做成可点击按钮`,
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
      checkDirect(link, "src/a.ts", policy, `${policyLabel} 工具行摘要`, find("span.row-detail").title);
      frames.length = 0;
      const key = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      flushSync(() => {
        link.dispatchEvent(key);
      });
      const sent = frames.splice(0);
      const expected = canonical(directFrame("src/a.ts", policy, plainCombo));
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
      checkDirect(fileButton, "src/f.ts", policy, `${policyLabel} 工具文件列表`);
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
    // 行头修饰键与文件链接一样识别特殊类型：Ctrl/Cmd 走系统默认程序并提示，Alt 本机原件。
    const pdfReadTool: ToolCallView = {
      ...readTool,
      id: "call-read-pdf",
      detail: pdf,
      filePath: pdf,
      input: JSON.stringify({ file_path: pdf }),
    };
    renderTool(fileOpenPolicy(false), pdfReadTool);
    const pdfHead = find("button.row-head");
    check(
      pdfHead.title ===
        `${texts.openWithDefaultHint(modifier)}\n${texts.toolOpenFileHint(alt)}`,
      `特殊类型行头提示默认程序与 Alt：${pdfHead.title}`,
    );
    for (const combo of combos.filter((candidate) => candidate.ctrl || candidate.alt)) {
      click(
        pdfHead,
        combo.modifiers,
        directFrame(pdf, fileOpenPolicy(false), combo),
        `特殊类型行头 ${combo.name}`,
      );
    }

    // 轮尾文件芯片：没有本轮坐标时普通单击直接打开文件；有坐标时普通单击仍看本轮
    // 快照对比（配置不改变），其余修饰键档按文件链接分派打开文件。
    const changes = {
      seq: 5,
      turn: 2,
      files: [{ path: "src/a.ts", display: "src/a.ts", added: 1, deleted: 0 }],
    };
    for (const [policyLabel, policy] of [["配置关闭", fileOpenPolicy(false)], ["配置打开", fileOpenPolicy(true)]] as const) {
      show(withPolicy(policy, <FileChips label="本轮文件改动" paths={[{ path: "src/a.ts" }]} />));
      const chip = find("button.file-chip");
      checkDirect(chip, "src/a.ts", policy, `${policyLabel} 无坐标芯片`);
      check(chip.getAttribute("aria-label") === "打开文件 src/a.ts", "无坐标芯片应宣告打开文件");

      show(withPolicy(policy, <FileChips label="本轮文件改动" paths={[{ path: "src/a.ts" }]} changes={changes} />));
      const listedChip = find("button.file-chip");
      check(listedChip.getAttribute("aria-label") === texts.openChangesAria("src/a.ts"), "带坐标芯片应宣告查看改动");
      const coords = { seq: 5, turn: 2, index: 0 };
      click(
        listedChip,
        {},
        { type: "openFile", path: "src/a.ts", link: true, diff: true, changes: coords },
        `${policyLabel} 文件芯片有坐标 普通单击看改动（配置不改变）`,
      );
      click(
        listedChip,
        { altKey: true },
        directFrame("src/a.ts", policy, combos.find((combo) => combo.name === "Alt+单击")!, coords),
        `${policyLabel} 文件芯片有坐标 Alt+单击本机原件`,
      );
      click(
        listedChip,
        { ctrlKey: true },
        directFrame("src/a.ts", policy, combos.find((combo) => combo.name === "Ctrl+单击")!, coords),
        `${policyLabel} 文件芯片有坐标 Ctrl+单击只读`,
      );
      check(
        listedChip.title ===
          [resolvedFilePath(undefined, "src/a.ts"), texts.readonlyCopyHint(modifier), texts.openChangesHint(alt)].join("\n"),
        `${policyLabel} 文件芯片有坐标仍保留 Alt 提示：${listedChip.title}`,
      );
    }

    // 保持相同的组件实例，分别更新配置、语言与改动清单，防止沿用旧端口或旧标题。
    const deliverables = <FileChips label="Files" paths={[{ path: code }, { path: pdf }]} changes={changes} />;
    render(withPolicy(fileOpenPolicy(false), deliverables));
    const unlisted = findText("button.file-chip", "manual.pdf");
    checkDirect(unlisted, pdf, fileOpenPolicy(false), "清单未命中的交付文件");
    const enabled = fileOpenPolicy(true);
    render(withPolicy(enabled, deliverables));
    checkDirect(unlisted, pdf, enabled, "切换单击配置后");
    const en = dictionaryFor("en");
    render(withPolicy(enabled, deliverables), en);
    check(findText("button.file-chip", "a.ts").getAttribute("aria-label") === `View changes in ${code}`, "英语带坐标芯片应宣告查看改动");
    const updated = findText("button.file-chip", "manual.pdf");
    check(updated.getAttribute("aria-label") === `Open file ${pdf}`, "英语未命中清单的芯片应宣告打开文件");
    check(
      updated.title ===
        `${pdf}\n${en.openWithDefaultHint(modifier)}\n${en.openRealFileHint(alt)}`,
      "热更新后使用新语言，特殊类型保留默认程序与 Alt 提示",
    );
    click(updated, {}, directFrame(pdf, enabled, plainCombo), "热更新后特殊类型无坐标入口进入打开方式选择");
    render(withPolicy(enabled, <FileChips label="Files" paths={[{ path: code }]} />), en);
    check(find("button.file-chip").getAttribute("aria-label") === `Open file ${code}`, "失去坐标后不再宣告查看改动");
    show(<FileChips label="文件" paths={[{ path: code }]} changes={changes} kinds={{ [code]: "deleted" }} />);
    check(find("button.file-chip").getAttribute("aria-label") === texts.deletedFileAria(code), "删除提示优先于改动坐标");

    const summary = {
      turn: 2,
      files: [{ path: "src/a.ts", display: "src/a.ts", added: 1, deleted: 0 }],
      total: 1,
      added: 1,
      deleted: 0,
    };
    // 创建目录、当前执行目录与清单根故意不同。沿用上面的手势矩阵，只补目标身份回归。
    {
      const creation = "/create/repo";
      const execution = "/exec/repo";
      const recorded = { ...summary, cwd: "/turn/repo" };
      const policy = fileOpenPolicy(false);
      const path = "src/relative.ts";
      const chip = (file: string, workingDirectory?: string, listed?: ChangesSummaryView, deleted = false) => {
        const message: MessageView = {
          id: "a:chip", role: "assistant", ts: 1, segments: [], produced: [{ path: file, seq: 1 }],
          ...(listed && { changes: { seq: 5, turn: 2 } }),
        };
        render(withPolicy(policy, <Message message={message} cwd={creation} workingDirectory={workingDirectory}
          changesSummary={listed} fileKinds={deleted ? { [file]: "deleted" } : undefined} />));
        return find("button.file-chip");
      };
      const push = (data: unknown) => flushSync(() => window.dispatchEvent(new MessageEvent("message", { data })));
      render(null);
      frames.length = 0;
      push({ type: "images/scope", connectionId: "chips-scope" });
      push({ type: "state", state: { session: { id: "chips-session", cwd: creation }, workingDirectory: execution } });
      const current = chip(path, execution);
      check(current.title === directTitle(`${execution}/${path}`, policy), "无清单时按执行目录展示");
      await Promise.resolve(); // pathInfo 在微任务中批量发出探测。
      const request = frames.find((frame) => frame.type === "resolveFileLinks");
      check(canonical(request?.["paths"]) === canonical([path]), "探测使用原始相对路径");
      push({
        type: "fileLinks/resolved", requestId: request?.["requestId"], connectionId: "chips-scope",
        sessionId: "chips-session", items: { [path]: { kind: "directory", inWorkspace: true } },
      });
      check(current.title === `${execution}/${path}\n${texts.folderSystemHint(modifier, alt)}`, "按原始路径命中回帧");
      click(current, {}, directFrame(path, policy, plainCombo), "点击使用原始相对路径");
      push({ type: "patch", patch: { workingDirectory: "/next" } });
      check(chip(path, "/next", recorded).title === directTitle(`/next/${path}`, policy), "未列入清单的芯片随执行目录更新");
      push({ type: "state", state: { session: null } });
      const listed = chip("src/a.ts", execution, recorded);
      check(listed.title.startsWith("/turn/repo/src/a.ts\n"), "有坐标时仍按该轮清单根展示");
      click(listed, {}, { type: "openFile", path: "src/a.ts", link: true, diff: true,
        changes: { seq: 5, turn: 2, index: 0 } }, "有坐标时保留快照对比");
      check(chip("/abs.ts", execution).title === directTitle("/abs.ts", policy), "绝对路径不换根");
      check(chip(path, execution, undefined, true).title === `${execution}/${path}\n${texts.fileDeletedHint}`, "删除说明保留");
      check(chip(path).title === directTitle(path, policy), "远端缺执行目录时不补创建目录");
    }

    // 轮尾改动文件卡片：普通单击固定看本轮快照对比；修饰键档按文件链接分派打开文件。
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
        { type: "openFile", path: "src/a.ts", link: true, diff: true, changes: coords },
        `${policyLabel} 改动卡片 普通单击看改动（配置不改变）`,
      );
      click(
        row,
        { altKey: true },
        directFrame("src/a.ts", policy, combos.find((combo) => combo.name === "Alt+单击")!, coords),
        `${policyLabel} 改动卡片 Alt+单击本机原件`,
      );
      click(
        row,
        { ctrlKey: true },
        directFrame("src/a.ts", policy, combos.find((combo) => combo.name === "Ctrl+单击")!, coords),
        `${policyLabel} 改动卡片 Ctrl+单击只读`,
      );
      check(
        row.title ===
          [resolvedFilePath(undefined, "src/a.ts"), texts.readonlyCopyHint(modifier), texts.openChangesHint(alt)].join("\n"),
        `${policyLabel} 改动卡片普通单击看改动，仍保留 Alt 提示：${row.title}`,
      );
    }

    // 通过生产消息桥驱动对话框，而不是直接调用组件回调。
    show(<FileOpenPromptLayer />);
    const promptPath = `/home/user/文档 目录/季度 报告/${"很长的无分隔符文件名".repeat(8)}-manual.PDF`;
    const prompt: FileOpenPrompt = {
      requestId: 1, absolutePath: promptPath, extension: ".pdf",
      choices: ["vscode", "vscodeReal", "externalDefault", "externalOther", "revealFolder"],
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
    const pathElement = find(".file-open-file-path");
    check(pathElement.textContent === prompt.absolutePath, "显示宿主确认的完整绝对路径，不截成 basename");
    check(pathElement.title === prompt.absolutePath, "悬停说明同样保留完整路径");
    check(find("dialog").getAttribute("aria-describedby") === pathElement.id, "完整路径作为模态框的辅助说明");
    check(checkbox().labels?.[0]?.textContent?.includes(prompt.extension), "勾选框说明含规范化扩展名");
    check(
      [...host.querySelectorAll("[data-choice]")].map((option) => option.getAttribute("data-choice")).join(",") ===
        prompt.choices.join(","),
      "选择器永久按宿主顺序列出两种 VS Code 方式与外部选项",
    );
    check(
      find('[data-choice="vscode"]').textContent?.includes(texts.fileOpenVsCodeReadonly) &&
        find('[data-choice="vscodeReal"]').textContent?.includes(texts.fileOpenVsCodeReal),
      "弹窗两项 VS Code 方式分别写明只读副本与本机原件",
    );
    const readonlyIcon = find('[data-choice="vscode"] svg');
    const realIcon = find('[data-choice="vscodeReal"] svg');
    check(
      readonlyIcon.outerHTML === realIcon.outerHTML,
      `弹窗只读副本与本机原件使用同一图标：${readonlyIcon.outerHTML} / ${realIcon.outerHTML}`,
    );
    flushSync(() => checkbox().click());
    check(checkbox().checked && !frames.length, "勾选只更新本地状态，不提前保存");
    click(find('[data-choice="externalDefault"]'), {}, decision(1, "externalDefault", true), "选择程序同时提交记忆");
    check(!host.querySelector("dialog"), "提交后无二次确认");
    push({ ...prompt, requestId: 2, choices: ["vscode", "vscodeReal", "revealFolder"] });
    check(
      !checkbox().checked &&
        [...host.querySelectorAll("[data-choice]")].map((option) => option.getAttribute("data-choice")).join(",") ===
          "vscode,vscodeReal,revealFolder",
      "新请求重置勾选且只呈现宿主下发的 VS Code 方式和文件定位",
    );
    click(find('[data-choice="vscodeReal"]'), {}, decision(2, "vscodeReal"), "选择本机原件且默认仅本次");
    push({ ...prompt, requestId: 3 });
    flushSync(() => checkbox().click());
    flushSync(() => check(dispatchEscape(new KeyboardEvent("keydown", { key: "Escape" })) === "layer", "Esc 被模态层消费"));
    check(canonical(frames.splice(0)) === canonical([decision(3, null)]) && !host.querySelector("dialog"), "Esc 取消且不记忆");
    push({ ...prompt, requestId: 4 });
    flushSync(() => checkbox().click());
    const oldOption = find('[data-choice="externalDefault"]');
    const replacementPath = "/home/user/文档 目录/季度 报告/deck.pptx";
    flushSync(() => {
      receive({ ...prompt, requestId: 5, absolutePath: replacementPath, extension: ".pptx" });
      check(oldOption.isConnected, "模拟新请求到达、旧按钮仍在界面的时间窗口");
      oldOption.click();
    });
    check(
      find(".file-open-file-path").textContent === replacementPath && !frames.length,
      "替换后显示新目标的完整路径，旧按钮不得为新文件提交选择",
    );
    check(!checkbox().checked && !frames.length, "宿主替换请求不继承上次勾选");
    click(find(".file-open-close"), {}, decision(5, null), "关闭只取消当前请求");
    push({ ...prompt, requestId: 6 });
    push(null);
    check(!host.querySelector("dialog") && !frames.length, "宿主撤回不再回传结果");
    push({
      requestId: 7, absolutePath: "/home/user/bin/runner", extension: NO_FILE_EXTENSION,
      choices: ["vscode", "vscodeReal", "revealFolder"],
    });
    check(checkbox().labels?.[0]?.textContent === texts.fileOpenRememberExtensionless, "无后缀目标的记忆提示不插入空名称");
    check(!host.querySelector('[data-choice="externalDefault"], [data-choice="externalOther"]'), "无后缀选择器不显示外部应用");
    check(find('[data-choice="revealFolder"]').textContent?.includes(texts.fileOpenRevealFolder), "选择器显示打开所在文件夹");
    flushSync(() => checkbox().click());
    click(find('[data-choice="revealFolder"]'), {}, decision(7, "revealFolder", true), "选择所在文件夹提交新方式及记忆意愿");
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
  return { checks };
}
