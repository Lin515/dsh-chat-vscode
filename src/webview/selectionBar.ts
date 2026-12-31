/**
 * 选中文字后的浮动小条（Claude Code 样式）：时机与落点的纯逻辑，以及右键的接入口。
 *
 * 浮层本身在 `components/SelectionBar.tsx`，只在 Claude Code 样式下挂载；没挂载时
 * `openSelectionBar` 返回 false，右键照旧走 `contextMenu.ts` 的竖排菜单。
 */

/** 视口坐标的矩形（`DOMRect` 满足它）。 */
export interface BarRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * 小条的左上角：默认在选区上方，上方放不下才到下方；选区比可视区还高、两头都
 * 放不下时贴着可视区上沿。横向以鼠标落点居中，再推回可视区里。
 *
 * 选区整个滚出可视区时返回 `undefined`（没有可贴的地方，不显示）。
 */
export function placeSelectionBar(
  selection: BarRect,
  pointerX: number,
  size: { width: number; height: number },
  view: BarRect,
  gap: number,
): { x: number; y: number } | undefined {
  if (selection.bottom <= view.top || selection.top >= view.bottom) return undefined;
  const above = selection.top - gap - size.height;
  const below = selection.bottom + gap;
  const y = above >= view.top ? above
    : below + size.height <= view.bottom ? below
      : view.top + gap;
  const x = Math.max(view.left + gap, Math.min(pointerX - size.width / 2, view.right - gap - size.width));
  return { x, y };
}

/** 选区两端的快照：判断「还是不是刚才那段」。 */
export type RangeEnds = Pick<Range, "startContainer" | "startOffset" | "endContainer" | "endOffset">;

export function sameRange(left: RangeEnds | undefined, right: RangeEnds | undefined): boolean {
  return !!left && !!right
    && left.startContainer === right.startContainer && left.startOffset === right.startOffset
    && left.endContainer === right.endContainer && left.endOffset === right.endOffset;
}

let opener: ((pointerX: number) => void) | undefined;

/** 浮层挂载时登记自己，卸载时传 `undefined`。 */
export function setSelectionBarOpener(next: ((pointerX: number) => void) | undefined): void {
  opener = next;
}

/** 右键压在正文选区时改开小条；返回 false 表示当前样式没有小条。 */
export function openSelectionBar(pointerX: number): boolean {
  if (!opener) return false;
  opener(pointerX);
  return true;
}
