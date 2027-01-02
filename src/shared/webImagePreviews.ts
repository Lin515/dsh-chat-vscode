/** 网页卡与折叠预览共用：来源页保留官方 HTTP(S) 判据，图片按 webview CSP 只允许 HTTPS。 */
import type { WebSourceImageView, WebSourceView } from "./chat";
import { tileSource, webImagePreviews as officialPreviews } from "../vendor/ui-primitives/web-block";

export { safeHref as safeWebHref, linkLabel as webSourceLabel } from "../vendor/ui-primitives/web-block";

/** 先剔除明文候选，再由官方逻辑验证 URL 并选择缩略图或原图。 */
function secureImage(image: WebSourceImageView): WebSourceImageView {
  return {
    url: /^https:/i.test(image.url.trimStart()) ? image.url : "",
    thumbnailUrl: image.thumbnailUrl && /^https:/i.test(image.thumbnailUrl.trimStart()) ? image.thumbnailUrl : undefined,
  };
}

export function webImageTileSource(image: WebSourceImageView): string | undefined {
  return tileSource(secureImage(image));
}

export function webImagePreviews(sources: readonly WebSourceView[]) {
  return officialPreviews(sources.map(source => source.image ? { ...source, image: secureImage(source.image) } : source));
}
