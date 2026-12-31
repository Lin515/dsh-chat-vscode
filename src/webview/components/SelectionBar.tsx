import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { chatSelectionText } from "../contextMenu";
import { copyText, flashCopied } from "../copyFeedback";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { placeSelectionBar, sameRange, setSelectionBarOpener } from "../selectionBar";
import type { Action } from "../state";
import type { Texts } from "../texts";
import { dp } from "../uiScale";

interface BarValue {
  /** 选中的文字（已去首尾空白）：动作用这一份，不在点击时重读选区。 */
  text: string;
  range: Range;
  pointerX: number;
}

const chatArea = (): Element | null => document.querySelector(".chat-scroll");

/** 正文区里当前的选区；没有、或有一端在正文区外时为 `undefined`。 */
function currentRange(): Range | undefined {
  return chatSelectionText(chatArea()).trim() ? window.getSelection()?.getRangeAt(0).cloneRange() : undefined;
}

/**
 * 选中正文后浮在选区上方的横排小条：「引用 / 复制」（只在 Claude Code 样式挂载）。
 *
 * - 松开鼠标、或用 Shift + 方向键选完时出现；选区与按下鼠标前相同则不出现
 *   （点按钮之类的操作不会清掉选区，不该每点一下又弹一次）；
 * - 不抢焦点、不清选区，Ctrl/Cmd+C 照常可用；
 * - 点别处、滚轮、选区变化、ESC、改窗口大小、窗口失焦都收起。流式输出的自动跟随
 *   也会滚动正文，那时跟着选区走，不收起。
 */
export function SelectionBarLayer({
  dispatch,
  texts,
  uiScale,
}: {
  dispatch: (action: Action) => void;
  texts: Texts;
  uiScale: number;
}) {
  const [value, setValue] = useState<BarValue | null>(null);
  const [place, setPlace] = useState<{ x: number; y: number } | undefined>();
  const ref = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setValue(null), []);

  useEffect(() => {
    let pressed: Range | undefined;
    let extending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inBar = (event: Event): boolean => event.target instanceof Node && !!ref.current?.contains(event.target);
    const show = (pointerX?: number): void => {
      const range = currentRange();
      if (!range) return;
      const rect = range.getBoundingClientRect();
      setValue({
        text: chatSelectionText(chatArea()).trim(),
        range,
        pointerX: pointerX ?? rect.left + rect.width / 2,
      });
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (inBar(event)) return;
      clearTimeout(timer);
      pressed = currentRange();
      setValue(null);
    };
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 0 || inBar(event)) return;
      const before = pressed;
      clearTimeout(timer);
      // 单击已有选区时，浏览器在这次事件之后才清掉它，晚一拍再读
      timer = setTimeout(() => {
        if (!sameRange(before, currentRange())) show(event.clientX);
      }, 0);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      extending = event.shiftKey && /^(Arrow|Home$|End$|Page)/.test(event.key);
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === "Shift" && extending) show();
      if (event.key === "Shift") extending = false;
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    setSelectionBarOpener(show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      setSelectionBarOpener(undefined);
    };
  }, []);

  useLayoutEffect(() => {
    if (!value) {
      setPlace(undefined);
      return;
    }
    const reposition = (): void => {
      const bar = ref.current;
      const chat = chatArea();
      if (!bar || !chat) return;
      const next = placeSelectionBar(
        value.range.getBoundingClientRect(),
        value.pointerX,
        { width: bar.offsetWidth, height: bar.offsetHeight },
        chat.getBoundingClientRect(),
        dp(6, uiScale),
      );
      if (next) setPlace(next);
      else setValue(null);
    };
    const onSelectionChange = (): void => {
      if (!sameRange(value.range, currentRange())) setValue(null);
    };
    reposition();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [value, uiScale, close]);

  useEscapeLayer(ESC_LAYER.contextMenu, value !== null, close);

  if (!value) return null;
  return (
    <div
      ref={ref}
      className="selection-bar"
      role="group"
      aria-label={texts.selectionActions}
      style={place ? { left: `${place.x}px`, top: `${place.y}px` } : { visibility: "hidden" }}
      // 按下时不让浏览器清掉选区、也不把焦点抢过来
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="selection-bar-item"
        onClick={() => {
          close();
          dispatch({ type: "ui/quoteText", text: value.text });
        }}
      >
        {texts.quoteSelection}
      </button>
      <button
        type="button"
        className="selection-bar-item"
        onClick={(event) => {
          const anchor = { x: event.clientX, y: event.clientY };
          close();
          copyText(value.text);
          flashCopied(anchor);
        }}
      >
        {texts.copy}
      </button>
    </div>
  );
}
