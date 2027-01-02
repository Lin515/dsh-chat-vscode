/**
 * 网页搜索图片的共享视图（官方 WebBlock 的 safeHref / linkLabel / tileSource / webImagePreviews 副本）：
 * 网络图片只接受 https，来源链接保留 http(s)，预览与卡片共用同一份判定。
 */
import assert from "node:assert";
import { safeWebHref, webImagePreviews, webImageTileSource, webSourceLabel } from "../src/shared/webImagePreviews";
import type { WebSourceView } from "../src/shared/chat";

const source = (over: Partial<WebSourceView> = {}): WebSourceView => ({
  url: "https://photos.example.com/bridge",
  title: "Bridge at sunset",
  ...over,
});

// https 缩略图优先；来源页可点击。
assert.deepStrictEqual(webImagePreviews([source({ image: {
  url: "https://images.example.com/full.jpg",
  thumbnailUrl: "https://images.example.com/thumb.webp",
  alt: "A bridge",
}}) ]), [{ url: "https://images.example.com/thumb.webp", name: "Bridge at sunset", href: "https://photos.example.com/bridge" }]);

// 缩略图不是 https 时回退到 https 原图；两者都不可用时跳过。
assert.deepStrictEqual(webImagePreviews([
  source({ image: { url: "https://images.example.com/full.jpg", thumbnailUrl: "http://images.example.com/thumb.webp" } }),
  source({ url: "https://other.example.com/page", title: "Other", image: { url: "http://images.example.com/plain.jpg", thumbnailUrl: "javascript:alert(1)" } }),
]), [{ url: "https://images.example.com/full.jpg", name: "Bridge at sunset", href: "https://photos.example.com/bridge" }]);

// 来源链接允许 http，危险协议不成为 href；没有标题时用主机名，解析失败退回原文。
assert.deepStrictEqual(webImagePreviews([
  source({ url: "http://plain.example.org/post", title: undefined, image: { url: "https://images.example.com/a.jpg" } }),
  source({ url: "javascript:alert(1)", title: "", image: { url: "https://images.example.com/b.jpg" } }),
  source({ url: "data:text/html,x", title: "Label", image: { url: "https://images.example.com/c.jpg" } }),
]), [
  { url: "https://images.example.com/a.jpg", name: "plain.example.org", href: "http://plain.example.org/post" },
  { url: "https://images.example.com/b.jpg", name: "javascript:alert(1)" },
  { url: "https://images.example.com/c.jpg", name: "Label" },
]);

assert.deepStrictEqual(webImagePreviews([
  source({ image: undefined }),
  source({ image: { url: "https://images.example.com/full.jpg", thumbnailUrl: "file:///C:/thumb.png", alt: "only alt" } }),
]), [{ url: "https://images.example.com/full.jpg", name: "Bridge at sunset", href: "https://photos.example.com/bridge" }]);

assert.strictEqual(safeWebHref("https://example.com/a"), "https://example.com/a");
assert.strictEqual(safeWebHref("http://example.com/a"), "http://example.com/a");
for (const unsafe of ["javascript:alert(1)", "data:text/html,x", "file:///C:/a", "//example.com/a", "not a url"]) {
  assert.strictEqual(safeWebHref(unsafe), undefined, `不得把 ${unsafe} 当链接`);
}
assert.strictEqual(webSourceLabel("not a url", undefined), "not a url");
assert.strictEqual(webSourceLabel("https://example.com/a", ""), "example.com");
assert.strictEqual(webImageTileSource({ url: "http://images.example.com/a.jpg", thumbnailUrl: "https://images.example.com/t.webp" }), "https://images.example.com/t.webp");
assert.strictEqual(webImageTileSource({ url: "http://images.example.com/a.jpg", thumbnailUrl: "http://images.example.com/t.webp" }), undefined);
console.log("web-image-previews: https 缩略图 / 安全来源链接 / 预览共享判定 ✓");
