/**
 * Ctrl + 滚轮缩放的字号规则（`dshChat.fontSize`，整数 px）。
 *
 * 一步 1px：界面尺寸按「字号 ÷ 13」等比走，整数字号每一档都能看出变化，也正好是设置项
 * 接受的取值。
 */

/** 没有配置字号（auto）时的实际字号，与 `webview/uiScale.ts` 的基准同一个数。 */
export const AUTO_FONT_SIZE_PX = 13;
/** 滚轮能到的范围；设置里手填的更大值照常生效。 */
export const MIN_ZOOM_FONT_SIZE_PX = 8;
export const MAX_ZOOM_FONT_SIZE_PX = 24;

/** 从当前字号走 `steps` 步（正 = 放大）。已经超出上限的手填值只能往回走，不会被拽到上限。 */
export function zoomedFontSize(current: number | undefined, steps: number): number {
  const from = current ?? AUTO_FONT_SIZE_PX;
  const next = from + steps;
  return steps > 0
    ? Math.max(from, Math.min(MAX_ZOOM_FONT_SIZE_PX, next))
    : Math.max(MIN_ZOOM_FONT_SIZE_PX, next);
}
