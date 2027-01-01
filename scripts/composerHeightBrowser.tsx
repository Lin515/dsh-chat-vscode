/**
 * 输入框布局与镜像命中：宽度变化后按新宽度量高，引用提示与点击相符（真实 React DOM + jsdom）。
 *
 * 复现现场：webview 在隐藏 / 极窄布局时收到「添加文件(或选区)到对话」的 `ui/insertText`，
 * 草稿变化触发量高，`scrollHeight` 按逐字折行得到异常高度并写进 inline style；随后
 * webview 恢复显示，宽度回来了但草稿没变，旧实现只同步镜像层宽度、不重量输入框，
 * 于是输入框一直异常高，直到下一次输入才恢复。
 *
 * jsdom 没有排版引擎：文本域的宽度、`scrollHeight` 由本夹具按「当前宽度下逐字折行」
 * 的公式给出；`ResizeObserver` 由夹具手动触发，走生产组件自己注册的回调。
 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Composer } from "../src/webview/components/Composer";
import { altLabel, modifierLabel } from "../src/webview/modifierLabel";
import type { WebviewToHost } from "../src/shared/ipc";
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import { initialState, type AppState } from "../src/webview/state";

interface ResizeObserverLike {
  new (callback: (entries: Array<{ contentRect: { width: number }; contentBoxSize?: Array<{ inlineSize: number }> }>) => void): {
    observe(target: Element): void;
    disconnect(): void;
  };
}

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const w = window as typeof window & {
    __opened: Extract<WebviewToHost, { type: "openFile" | "revealPath" }>[];
    __layoutWidth: number;
    __scrollbarWidth: number;
    __heightReads: number;
    __resizeObservers: Array<{
      callback: (entries: Array<{ contentRect: { width: number }; contentBoxSize?: Array<{ inlineSize: number }> }>) => void;
      targets: Set<Element>;
    }>;
    __scrollHeightFor(value: string, width: number): number;
  };
  const textarea = (): HTMLTextAreaElement => {
    const node = document.querySelector<HTMLTextAreaElement>("textarea.composer-input");
    check(node !== null, "输入框存在");
    return node!;
  };
  const stateWith = (draft: string): AppState => ({ ...initialState, connection: "ready", draft });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const texts = dictionaryFor("zh");
  const render = (draft: string): void => {
    flushSync(() => {
      root.render(
        <TextsContext.Provider value={texts}>
          <Composer state={stateWith(draft)} onDraft={() => {}} />
        </TextsContext.Provider>,
      );
    });
  };
  const fireResize = (target: Element, width: number): void => {
    for (const observer of w.__resizeObservers) {
      if (!observer.targets.has(target)) continue;
      observer.callback([{ contentRect: { width }, contentBoxSize: [{ inlineSize: width }] }]);
    }
  };
  const expectedHeight = (value: string, width: number): number =>
    Math.min(w.__scrollHeightFor(value, width), window.innerHeight * 0.7);

  const existing = "如果输入框中本身已有内容，那么通过添加文件到对话功能添加引用时，极大概率会造成输入框异常扩大，如图所示";
  w.__layoutWidth = 400;
  render(existing);
  const normalHeight = expectedHeight(existing, 400);
  check(
    Math.abs(Number.parseFloat(textarea().style.height) - normalHeight) < 0.01,
    `宽布局下按实际内容量高（实际 ${textarea().style.height}，期望 ${normalHeight}px）`,
  );

  // webview 隐藏 / 极窄时宿主插入引用：草稿变了，按窄宽度量出的高度异常大。
  w.__layoutWidth = 20;
  const inserted = `${existing} @ToDo.md#L14-L16`;
  render(inserted);
  const narrowHeight = Number.parseFloat(textarea().style.height);
  const expectedAfterRestore = expectedHeight(inserted, 400);
  check(narrowHeight > expectedAfterRestore * 3, `窄布局下量出的高度确实异常放大（${narrowHeight}px）`);

  // webview 恢复显示：宽度回来，草稿没变。ResizeObserver 报新宽度后必须重量高度。
  w.__layoutWidth = 400;
  fireResize(textarea(), 400);
  const restoredHeight = Number.parseFloat(textarea().style.height);
  check(
    Math.abs(restoredHeight - expectedAfterRestore) < 0.01,
    `宽度恢复后高度按新宽度重算（实际 ${restoredHeight}px，期望 ${expectedAfterRestore}px）`,
  );
  check(restoredHeight < narrowHeight, "恢复后的高度不再停在窄布局的异常值");

  // 只有高度变化的观察回调（宽度没变）不应再次量高，否则会与自己的高度写入互相触发。
  const readsBefore = w.__heightReads;
  fireResize(textarea(), 400);
  fireResize(textarea(), 400);
  check(w.__heightReads === readsBefore, "宽度未变的重观察不重复量高（不形成观察回调循环）");

  // 拖窄侧栏（没有草稿变化）同样按新宽度重排，而不是停在旧折行高度。
  w.__layoutWidth = 200;
  fireResize(textarea(), 200);
  check(
    Math.abs(Number.parseFloat(textarea().style.height) - expectedHeight(inserted, 200)) < 0.01,
    "没有草稿变化时，宽度变化也按新宽度重量高度",
  );

  // 接近行尾时不能把测量瞬间出现的滚动条算进排版宽度：400px 宽下 78 个字占 2 行，
  // 滚动条挤掉 15px 后会变 3 行；若按 3 行写死高度，滚动条一消失就留下空行。
  w.__layoutWidth = 400;
  const nearFull = "字".repeat(78);
  render(nearFull);
  const nearFullHeight = Number.parseFloat(textarea().style.height);
  check(
    Math.abs(nearFullHeight - expectedHeight(nearFull, 400)) < 0.01 &&
      w.__scrollHeightFor(nearFull, 400) < w.__scrollHeightFor(nearFull, 400 - w.__scrollbarWidth),
    `接近行尾时按完整宽度量高，不把测量瞬间的滚动条折行算进去（实际 ${nearFullHeight}px，期望 ${expectedHeight(nearFull, 400)}px）`,
  );
  check(textarea().style.overflowY === "hidden", "未超过高度上限时不显示纵向滚动条");

  // 内容真的超过封顶高度时才放开滚动条，删回短草稿后又收起。
  render("字".repeat(3000));
  const cappedHeight = Number.parseFloat(textarea().style.height);
  check(
    Math.abs(cappedHeight - window.innerHeight * 0.7) < 0.01,
    `超长草稿封顶到视口高度上限（实际 ${cappedHeight}px）`,
  );
  check(textarea().style.overflowY === "auto", "超过高度上限时才放开纵向滚动条");
  render("短");
  check(
    textarea().style.overflowY === "hidden" &&
      Math.abs(Number.parseFloat(textarea().style.height) - expectedHeight("短", 400)) < 0.01,
    "删回短草稿后收起滚动条并恢复实际高度",
  );

  // 只模拟镜像字框，事件仍发给覆盖在镜像上的同一个 textarea。故意让光标停在
  // 另一条引用中：悬停不能靠 selectionStart 猜目标，点击则在浏览器落光标后分派。
  const draft = "@main.ts  @report.pdf  @docs/  正文";
  render(draft);
  const input = textarea();
  const marks = host.querySelectorAll(".composer-mirror .mention-mark");
  check(marks.length === 3 && input.value === draft, "镜像中有文件、特殊类型与目录三条引用");
  marks.forEach((mark, index) => {
    Object.defineProperty(mark, "getClientRects", { value: () => [new DOMRect(0, index * 20 - input.scrollTop, 80, 18)] });
  });
  // mousemove / scroll 是连续事件，等到下一帧再读组件提交后的标题。
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const hover = async (row: number): Promise<string> => {
    input.dispatchEvent(new MouseEvent("mousemove", {
      bubbles: true, clientX: 10, clientY: row * 20 + 5,
    }));
    await nextFrame();
    return input.title;
  };
  const click = (token: string, modifiers: MouseEventInit) => {
    input.setSelectionRange(draft.indexOf(token) + 1, draft.indexOf(token) + 1);
    w.__opened.length = 0;
    flushSync(() => input.dispatchEvent(new MouseEvent("click", { bubbles: true, ...modifiers })));
    return w.__opened[0];
  };
  const alt = texts.openRealFileHint(altLabel());
  input.setSelectionRange(1, 1);
  const pdfTitle = await hover(1);
  check(pdfTitle.endsWith(`${texts.openWithDefaultHint(modifierLabel())}\n${alt}`), `悬停 PDF 提示默认程序与本机原件，实际：${pdfTitle}`);
  check(!click("@report.pdf", {}), "普通单击只移动光标");
  const pdf = click("@report.pdf", { ctrlKey: true });
  check(pdf?.type === "openFile" && pdf.path === "report.pdf" && pdf.openWith === "default", "Ctrl 打开 PDF 用默认程序");
  check((await hover(0)).endsWith(`${texts.readonlyCopyHint(modifierLabel())}\n${alt}`), "跨引用悬停切换到只读与本机原件提示");
  const file = click("@main.ts", { metaKey: true });
  check(file?.type === "openFile" && file.path === "main.ts" && !file.real && !file.openWith, "Cmd 打开普通文件只读副本");
  check((await hover(2)).endsWith(texts.folderSystemHint(modifierLabel(), altLabel())), "目录提示系统资源管理器");
  const folder = click("@docs/", { altKey: true });
  check(folder?.type === "revealPath" && folder.openDirectoryInOS, "Alt 请求系统资源管理器打开目录");
  check(await hover(3) === "", "移到普通文字时清除提示");
  await hover(0);
  input.scrollTop = 20;
  input.dispatchEvent(new Event("scroll"));
  await nextFrame();
  check(input.title === pdfTitle, "滚动后指针不动也要更新标题");
  render("正文");
  check(input.title === "", "编辑移除引用后不保留旧标题");

  root.unmount();
  host.remove();
  return { checks };
}
