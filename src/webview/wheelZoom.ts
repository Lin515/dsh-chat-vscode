import { useInsertionEffect, useLayoutEffect, useRef } from "react";
import { bottomGap, GESTURE_WINDOW_MS } from "./autoScroll";
import type { ReadingPort } from "./readingPlacement";
import { post } from "./bridge";

/**
 * Ctrl + 滚轮缩放聊天界面（触控板捏合在 Chromium 里也是带 `ctrlKey` 的滚轮事件）。
 *
 * 开关跟随 VS Code 的 `editor.mouseWheelZoom`，由宿主下发。界面只把滚轮折成步数发给宿主；
 * 字号的当前值、范围与保存都在宿主（见 `shared/fontZoom.ts`），改完按普通的字号补丁回来，
 * 连着滚也不会拿旧值计算。
 */

/** 一格鼠标滚轮在 Chromium 里约 100px；过了这条线就算一整格，只走一步。 */
const NOTCH_PX = 40;
/** 捏合与高分辨率滚轮每次只有几个像素，攒够这么多才走一步。 */
const FINE_STEP_PX = 20;
/** 停手这么久之后，攒下的零头不带到下一次。 */
const IDLE_MS = 300;

/** 自己处理滚轮缩放的区域：图片浮层（缩放图片）与轨迹时间线（缩放时间轴）。 */
const OWN_ZOOM_SELECTOR = ".image-preview, .trajectory-plot";

type WheelInput = Pick<WheelEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "deltaY" | "deltaMode" | "timeStamp">;

export function isZoomWheel(event: WheelInput): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
}

/** 滚轮事件 → 步数（向上滚为正 = 放大，0 = 还没攒够）。 */
export function createWheelSteps(): (event: WheelInput) => number {
  let sum = 0;
  let last = Number.NEGATIVE_INFINITY;
  return ({ deltaY, deltaMode, timeStamp }) => {
    if (deltaY === 0) return 0;
    if (timeStamp - last > IDLE_MS || Math.sign(deltaY) !== Math.sign(sum)) sum = 0;
    last = timeStamp;
    // 行 / 页模式的一次事件就是一格
    if (deltaMode !== 0 || Math.abs(deltaY) >= NOTCH_PX) {
      sum = 0;
      return deltaY < 0 ? 1 : -1;
    }
    sum += deltaY;
    const steps = Math.trunc(sum / FINE_STEP_PX);
    sum -= steps * FINE_STEP_PX;
    return steps === 0 ? 0 : -steps;
  };
}

interface Point {
  readonly x: number;
  readonly y: number;
}

/** 依次探测的高度偏移（px）：指针落在段落间隙或控件上时，就近找一行字。 */
const PROBE_OFFSETS = [0, -16, 16, -32, 32, -48, 48];
/** 找到的字离探测点超过这个距离就不算：点在空白处时浏览器可能给出很远的一个字。 */
const NEAR_PX = 24;

/** (x, y) 附近的那个字；附近没有文字（图片、不可选中的控件）时缺席。 */
function characterAt(scroller: HTMLElement, x: number, y: number): Range | undefined {
  const caret = scroller.ownerDocument.caretPositionFromPoint?.(x, y);
  const node = caret?.offsetNode;
  if (!caret || node?.nodeType !== 3 /* TEXT_NODE */ || !scroller.contains(node)) return undefined;
  const length = (node as Text).length;
  if (length === 0) return undefined;
  const range = scroller.ownerDocument.createRange();
  const start = Math.min(caret.offset, length - 1);
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  const { top, bottom, height } = range.getBoundingClientRect();
  return height > 0 && bottom > y - NEAR_PX && top < y + NEAR_PX ? range : undefined;
}

/**
 * 记下滚动区里 `point` 处的内容，返回「把它放回原来高度」的动作。
 *
 * 认**字**不认元素：换字号后段落会重新折行，对齐元素的话长段落里正在看的那一行会跑掉；
 * 指针落在段落间隙时命中的更是整块正文，按比例估会差出几百像素。附近没有文字才退回元素。
 * 指针不在滚动区里（例如停在输入框上）就取滚动区中点。
 */
export function holdPlace(scroller: HTMLElement, point: Point | undefined): () => void {
  // 小幅上翻也会放掉跟随，不能用回底按钮的 40px 容差。只容忍滚动位置的取整误差。
  if (bottomGap(scroller) <= 1) return () => undefined;
  const view = scroller.getBoundingClientRect();
  const inside = point !== undefined
    && point.x >= view.left && point.x < view.right && point.y >= view.top && point.y < view.bottom;
  const x = inside ? point.x : view.left + view.width / 2;
  const y = inside ? point.y : view.top + view.height / 2;
  let target: Range | Element | undefined;
  for (const offset of PROBE_OFFSETS) {
    target = characterAt(scroller, x, y + offset);
    if (target) break;
  }
  if (!target) {
    const element = scroller.ownerDocument.elementFromPoint(x, y);
    if (!element || element === scroller || !scroller.contains(element)) return () => undefined;
    target = element;
  }
  const before = target.getBoundingClientRect();
  // 字很小，对齐顶边即可；退回元素时它可能很高，按指针在其中的比例对位
  const ratio = before.height > 0 ? Math.min(1, Math.max(0, (y - before.top) / before.height)) : 0;
  const held = target;
  return () => {
    const after = held.getBoundingClientRect();
    // 这段内容恰好被换掉了：没有可对的位置，不动
    if (after.height === 0) return;
    // 对到视口坐标而不是滚动区内坐标：标题栏与输入区也会变高，内容该留在指针底下
    scroller.scrollTop += after.top - before.top + ratio * (after.height - before.height);
  };
}

/**
 * 接上滚轮，并在字号变化前后守住阅读位置。
 *
 * **必须在写 `--font-size` 的那条 insertion effect 之前调用**：同一组件里的 insertion effect
 * 按声明顺序跑，这里要先量到旧字号下的位置。贴底时不插手，由自动滚动钉住底部。
 */
export function useWheelZoom(enabled: boolean, fontSizePx: number | undefined, reading: ReadingPort): void {
  const pointer = useRef<Point & { at: number }>();
  const restore = useRef<() => void>();

  useLayoutEffect(() => {
    if (!enabled) return;
    const steps = createWheelSteps();
    const onWheel = (event: WheelEvent): void => {
      if (!isZoomWheel(event)) return;
      if (event.target instanceof Element && event.target.closest(OWN_ZOOM_SELECTOR)) return;
      // 拦在捕获阶段：不让滚动手势的监听把它当成「用户往上翻」而放掉跟随
      event.preventDefault();
      event.stopPropagation();
      const count = steps(event);
      if (count === 0) return;
      // 捕获阶段拦截后，轮次跳转和查找的手势监听收不到事件，主动结束旧定位。
      reading.cancel();
      pointer.current = { x: event.clientX, y: event.clientY, at: performance.now() };
      post({ type: "zoomFontSize", steps: count });
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => {
      pointer.current = undefined;
      window.removeEventListener("wheel", onWheel, { capture: true });
    };
  }, [enabled, reading]);

  useInsertionEffect(() => {
    const el = reading.scrollEl.current;
    const point = pointer.current;
    // 手动改配置或收到其他窗口的字号更新时，不复用过期的滚轮位置。
    if (enabled && el && point && performance.now() - point.at <= GESTURE_WINDOW_MS) {
      restore.current = holdPlace(el, point);
    }
  }, [enabled, fontSizePx, reading]);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  }, [fontSizePx]);
}
