/**
 * 收起的工具行尾部图片预览素材：`read_image` 的结果图与 `web_search` 来源里的图，
 * 去重并保持首次出现的顺序。
 *
 * 网络图片由共享适配层筛选；程序的 subCalls 已按先序平铺全部后代。
 */
import type { ToolCallView } from "../shared/chat";
import { webImagePreviews } from "../shared/webImagePreviews";
import { imageKey } from "../vendor/ui-attachment/inline-images";

export { useSeen, VISIBLE_IMAGES as PREVIEW_VISIBLE_IMAGES, MAGNIFY_DELAY_MS } from "../vendor/ui-attachment/inline-images";

/** 一行收起时尾部预览中的一张图。 */
export interface ToolRowPreviewImage {
  /** 优先用附件 id；没有 id 时按显示地址去重。 */
  readonly key: string;
  /** 缩略图实际显示地址：`data:` 或 `https:`。 */
  readonly src: string;
  /** 悬浮 / 键盘预览的图片名。 */
  readonly name: string;
  /** 网络图片的来源页链接（http / https）；本地结果图没有。 */
  readonly href?: string;
  /** 是否网络图片：网络图加载失败时从组里移除，本地图失败时给重试按钮。 */
  readonly remote: boolean;
}

/** `web_search` 来源里的图；地址选择与安全校验全部交给共享实现。 */
function webSearchPreviews(tool: ToolCallView): ToolRowPreviewImage[] {
  const card = tool.card;
  if (card?.kind !== "web_search") return [];
  return webImagePreviews(card.sources).map((preview) => ({
    key: imageKey({ remote: preview }),
    src: preview.url,
    name: preview.name,
    ...(preview.href === undefined ? {} : { href: preview.href }),
    remote: true,
  }));
}

/** `read_image` 成功结算后的结果图；字节尚未到达的空串不占位。 */
function readImagePreviews(tool: ToolCallView): ToolRowPreviewImage[] {
  const card = tool.card;
  if (card?.kind !== "image") return [];
  const out: ToolRowPreviewImage[] = [];
  const images = tool.images ?? [];
  for (let index = 0; index < images.length; index += 1) {
    const src = images[index];
    if (!src) continue;
    const ref = card.images[index];
    const key = imageKey(ref?.attachmentId ? { attachment: { attachmentId: ref.attachmentId } } : { preview: { url: src } });
    out.push({ key, src, name: ref?.name ?? "", remote: false });
  }
  return out;
}

/** 同一图片只出现一次，保持首次出现的顺序。 */
export function distinctToolRowPreviews(images: readonly ToolRowPreviewImage[]): ToolRowPreviewImage[] {
  if (images.length < 2) return images.slice();
  const seen = new Set<string>();
  const out: ToolRowPreviewImage[] = [];
  for (const image of images) {
    if (seen.has(image.key)) continue;
    seen.add(image.key);
    out.push(image);
  }
  return out;
}

/**
 * 一个工具行的图片素材：它自己的 `read_image` / `web_search` 图，加上全部子调用（含嵌套）的。
 * @param tool - 任意工具视图（根调用或程序调用）。
 * @returns 去重后的预览图，按调用先序、结果顺序排列。
 */
export function toolRowPreviewImages(tool: ToolCallView): ToolRowPreviewImage[] {
  const out: ToolRowPreviewImage[] = [];
  const collect = (call: ToolCallView) => {
    if (call.card?.kind === "image") out.push(...readImagePreviews(call));
    if (call.card?.kind === "web_search") out.push(...webSearchPreviews(call));
  };
  collect(tool);
  if (tool.subCalls) for (const sub of tool.subCalls) collect(sub);
  return distinctToolRowPreviews(out);
}
