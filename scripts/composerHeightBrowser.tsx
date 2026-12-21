/**
 * 输入框自适应高度：可用宽度变化后必须按新宽度重新量高（真实 React DOM + jsdom）。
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
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import { initialState, type AppState } from "../src/webview/state";

interface ResizeObserverLike {
  new (callback: (entries: Array<{ contentRect: { width: number }; contentBoxSize?: Array<{ inlineSize: number }> }>) => void): {
    observe(target: Element): void;
    disconnect(): void;
  };
}

export function run(): { checks: number } {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const w = window as typeof window & {
    __layoutWidth: number;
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

  root.unmount();
  host.remove();
  return { checks };
}
