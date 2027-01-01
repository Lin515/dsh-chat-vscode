/**
 * 会话里**图片**的渲染断言（服务端渲染，无浏览器）。
 *
 * 为什么要有这一层：图片这条链路的失效方式全是「静默」的——用户发了一张图，
 * 界面上只有一个文件名芯片；模型回一张图，什么都不显示。源码正则能证明「代码里
 * 有这么一行」，但证明不了「用户真能看见一张图」。这里把消息真渲染一遍，
 * 断言落在产出的 HTML 上。
 *
 * 覆盖三处来源（都是同一条 `ImageGallery`）：
 * 1. **用户发出的图**（durable 附件 → `session/attachment` → data URL）；
 * 2. **助手消息里的 image 块**（`images` 段）；
 * 3. **工具结果里的图**（`tool.images`，由 `toolView.test.ts` 覆盖数据侧，
 *    这里钉「折叠态一个 `<img>` 都不渲染、展开态才渲染」这一条，2026-09-21 口径）。
 *
 * 以及两条降级口径：
 * - 字节还没回来（`dataUrl` 为空）→ 退回文件名芯片，**不画** `<img>`；
 * - 助手图库的空位（空串）→ 不渲染任何东西。
 *
 * 加载失败的降级文案（正文与图库共用同一条）另有一套：**知道是哪一张就把引用缀在
 * 后面**，`data:` / 空引用只给一句——见第 7b 节。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageView, ToolCallView } from "../src/shared/chat";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

// `bridge.ts` 在模块求值期就挂了 `window.addEventListener`（webview 里那是真实存在的
// 宿主）。无头环境里补一个最小 window，免得 import 阶段就炸——补在 import 之前。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { Message } = await import("../src/webview/components/Message");
const { ToolRow } = await import("../src/webview/components/Rows");

/** 渲染一条消息的 HTML。 */
const render = (message: MessageView, locale: "zh" | "en" = "zh"): string =>
  renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(Message, { message, transcriptView: "verbose" }),
    ),
  );

/**
 * SSR 下 `useLayoutEffect` 会打一条「does nothing on the server」的警告。
 *
 * 本文件渲染的是真组件（用户气泡里就有一个 useLayoutEffect，用来量高度），
 * 这条警告是**预期**的、与断言无关；不静音的话 `npm test` 的输出会被它淹掉。
 */
function quietly<T>(run: () => T): T {
  const original = console.error;
  console.error = () => {};
  try {
    return run();
  } finally {
    console.error = original;
  }
}

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
/** 界面文案走真词典：断言落在用户真会看到的措辞上。 */
const zh = dictionaryFor("zh");

const userMessage = (attachments: MessageView["attachments"]): MessageView => ({
  id: "u:1",
  role: "user",
  ts: Date.now(),
  text: "",
  segments: [],
  attachments,
});

// ---------- 1. 用户发出的图片：真画一张图（而不是文件名芯片） ----------
{
  const html = quietly(() =>
    render(
      userMessage([
        {
          id: "m0",
          kind: "image",
          name: "classroom_black_00001_.png",
          attachmentId: "sha256:034860c",
          mediaType: "image/jpeg",
          width: 1024,
          height: 1024,
          dataUrl: JPEG,
        },
      ]),
    ),
  );
  assert.ok(html.includes(`<img src="${JPEG}"`), `用户图片必须渲染成 <img>，实际：${html}`);
  assert.ok(html.includes('class="image-thumb"'), "缩略图要包在可点开的按钮里（原图预览入口）");
  assert.ok(
    html.includes('alt="classroom_black_00001_.png"'),
    "无障碍文本用附件名（比「消息里的图片」有信息量）",
  );
  assert.ok(
    !html.includes("chip-name"),
    "已经是真图了就不该再画一个文件名芯片（同一份附件画两遍）",
  );
  // 这张图**有**本地那一份（`attachmentId` 是 durable 句柄，源码里也借了原路径）：它照样
  // 不该变成「在编辑器里打开」——放大看是缩略图的常用动作，只有附件**芯片**才是打开入口。
  assert.ok(
    html.includes(`title="${zh.imagePreview}"`),
    `图片缩略图的悬停提示必须是原图浮层，实际：${html}`,
  );
  assert.ok(
    !html.includes("chip-open"),
    "图片缩略图不是「在编辑器里打开」的入口（那是附件芯片的动作，2026-10-14 复原）",
  );
  console.log("image: 用户发出的图片渲染为缩略图 ✓");
}

// ---------- 2. 字节还没到 / 取不到：退回文件名芯片，不画碎图 ----------
{
  const html = quietly(() =>
    render(
      userMessage([
        { id: "m0", kind: "image", name: "pending.png", attachmentId: "sha256:x", mediaType: "image/png" },
      ]),
    ),
  );
  assert.ok(!html.includes("<img"), `没有字节时不能画 <img>（会是一个碎图图标），实际：${html}`);
  assert.ok(html.includes("pending.png"), "退回文件名芯片：用户至少知道发出去的是什么");
  console.log("image: 字节未到时退回文件名芯片 ✓");
}

// ---------- 3. 文件附件仍是芯片（图片化不能把文件也带上） ----------
{
  const html = quietly(() =>
    render(userMessage([{ id: "m0", kind: "file", name: "merge-plan.pdf", bytes: 284417 }])),
  );
  assert.ok(html.includes("merge-plan.pdf"), "文件附件显示文件名");
  assert.ok(!html.includes("<img"), "文件附件不该被画成图片");
  // 只有服务端副本（没有本地路径 / 账本 id / durable 句柄）的那一枚是静态芯片：
  // 做成按钮却点了没反应更糟。
  assert.ok(!html.includes("chip-open"), "拿不到本地那一份的文件附件不该做成可点按钮");
  console.log("image: 文件附件仍是芯片 ✓");
}

// ---------- 3b. 附件芯片这一枚才是「在编辑器里打开」的入口 ----------
{
  const html = quietly(() =>
    render(userMessage([{ id: "m0", kind: "file", name: "notes.md", path: "notes.md" }])),
  );
  assert.ok(
    html.includes('class="chip chip-open"'),
    `有本地原文件的附件芯片要做成可点按钮，实际：${html}`,
  );
  // 悬停给的是**原文件完整路径**，不再复述「单击打开」——可点光标已经说明了这件事
  assert.ok(html.includes('title="notes.md"'), `可点芯片的悬停提示要是原文件路径，实际：${html}`);
  console.log("image: 附件芯片单击打开编辑器、悬停显示路径 ✓");
}

// ---------- 3c. 顺序：正文 → 附件芯片 → 图片，全在气泡内部（折叠只夹正文） ----------
//
// 用户 2026-10-26 口径：用户消息的附件要画在消息框**里面**，不是气泡下方另起一块；
// 顺序是正文最前，然后是文件芯片块，最后是图片。折叠高度只能落在正文 `.bubble-text`
// 上——夹在 `.bubble` 上会把图与芯片一起裁掉。
{
  const html = quietly(() =>
    render({
      id: "u:1",
      role: "user",
      ts: Date.now(),
      text: "看看这张图",
      segments: [],
      attachments: [
        { id: "a1", kind: "image", name: "shot.png", attachmentId: "sha256:a", dataUrl: JPEG },
        { id: "a2", kind: "file", name: "notes.md", path: "notes.md" },
      ],
    }),
  );
  // 气泡从 `<div class="bubble` 开始，到操作行 `.msg-actions` 之前结束：正文、芯片与
  // 图片都必须落在这段里，且依次是正文 → `.msg-chips` → 图片。
  const bubbleOpen = html.indexOf('<div class="bubble');
  const actionsAt = html.indexOf('class="msg-actions"');
  assert.ok(bubbleOpen >= 0 && actionsAt > bubbleOpen, `用户消息必须有气泡与操作行，实际：${html}`);
  const textAt = html.indexOf('<div class="bubble-text">');
  const chipsAt = html.indexOf('<div class="msg-chips">');
  const imageAt = html.indexOf('<div class="row-body-images">');
  assert.ok(
    textAt > bubbleOpen && textAt < actionsAt,
    `正文要在气泡里，且是气泡的第一块内容：${html}`,
  );
  assert.ok(
    chipsAt > textAt && chipsAt < actionsAt,
    `文件芯片在正文之后（正文最前，其次附件块）：${html}`,
  );
  assert.ok(
    imageAt > chipsAt && imageAt < actionsAt,
    `图片在附件芯片之后（顺序：正文 → 芯片 → 图片）：${html}`,
  );
  assert.ok(
    html.indexOf("<img") > imageAt,
    "缩略图落在图片块里，同样在气泡内部",
  );

  // 折叠高度只能夹正文：`.bubble.is-clamped` 自身不设 max-height / overflow
  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "app.css"), "utf8");
  const clamped = /^[ \t]*\.msg-user \.bubble\.is-clamped \.bubble-text[ \t]*\{([\s\S]*?)\}/mu.exec(css)?.[1];
  assert.ok(clamped, "折叠高度必须写在 .msg-user .bubble.is-clamped .bubble-text 上（只夹正文）");
  assert.match(clamped, /max-height:/, "正文折叠要有 max-height");
  assert.match(clamped, /overflow:\s*hidden/, "正文折叠要裁掉溢出");
  assert.ok(
    !/\.msg-user \.bubble\.is-clamped \{[^}]*max-height/u.test(css),
    "气泡自身不许设折叠高度（那会把附件一起夹掉）",
  );
  console.log("image: 正文 → 芯片 → 图片同在气泡里、折叠只夹正文 ✓");
}

// ---------- 4. 助手消息里的图片块：`images` 段渲染成图库 ----------
{
  const message: MessageView = {
    id: "a:1",
    role: "assistant",
    ts: Date.now(),
    segments: [{ kind: "images", id: "img1", images: [PNG] }],
  };
  const html = quietly(() => render(message));
  assert.ok(html.includes(`<img src="${PNG}"`), `助手图片块必须渲染，实际：${html}`);
  assert.ok(html.includes("row-body-images"), "与工具行图库共用同一套呈现");
  assert.ok(html.includes('data-label="图片"'), "没有自己名字的图带通用名字，供 Claude Code 样式显示");
  console.log("image: 助手消息里的图片块渲染为图库 ✓");
}

// ---------- 5. 图库里的空位不画（占位帧不该闪碎图） ----------
{
  const message: MessageView = {
    id: "a:2",
    role: "assistant",
    ts: Date.now(),
    segments: [{ kind: "images", id: "img1", images: ["", ""] }],
  };
  const html = quietly(() => render(message));
  assert.ok(!html.includes("<img"), `空位（字节未到）不该渲染 <img>，实际：${html}`);
  assert.ok(!html.includes("row-body-images"), "全是空位时整块图库都不该出现");
  console.log("image: 图库空位不渲染 ✓");
}

// ---------- 6. 工具结果里的图：**折叠态不渲染，展开才渲染** ----------
//
// 用户 2026-09-21 口径：结果里的图（`read_image` / 截图这类调用的产出）跟着展开态走。
// 这条**取代** 2026-09-18 的「图渲染在行下方、折叠态就看得见」——当时是「agent 发来的图
// 看不到」，现在要的正是折叠态不渲染（图多的时候收起的一片图占地方、也要解码）。
// 所以这里两个态都渲染一遍，把双向都钉住：
// - 收起（`open: undefined`，行收到的默认态）→ 连 `<img>` 都不许有；
// - 展开（`open: true`）→ 图库要出现在展开体里。
{
  const tool: ToolCallView = {
    id: "call_img",
    name: "read_image",
    title: "",
    detail: "demo-photo.jpg",
    status: "ok",
    input: '{"file_path":"demo-photo.jpg"}',
    output: "<path>demo-photo.jpg</path>",
    images: [PNG],
  };
  const renderTool = (open: boolean | undefined): string =>
    quietly(() =>
      renderToStaticMarkup(
        createElement(
          TextsContext.Provider,
          { value: dictionaryFor("zh") },
          createElement(ToolRow, {
            // 展开态平时由 `Message` 持有（见 src/webview/nodeOpen.ts）；
            // 这里单独渲染一行，给一份指定的端口。
            node: { open, openedWhileActive: false, setOpen: () => undefined },
            tool,
          }),
        ),
      ),
    );

  const closed = renderTool(undefined);
  assert.ok(
    !closed.includes("<img") && !closed.includes("row-body-images"),
    `折叠态不许渲染图片（这条口径要的就是它），实际：${closed}`,
  );
  assert.ok(closed.includes("demo-photo.jpg"), "折叠态至少要有这行的标题（读的是哪个文件）");

  const opened = renderTool(true);
  assert.ok(opened.includes(`<img src="${PNG}"`), `展开态必须画这张图，实际：${opened}`);
  assert.ok(opened.includes("row-body-images"), "与其它来源共用同一套图库呈现");
  assert.ok(
    opened.indexOf("row-body-images") > opened.indexOf("</button>"),
    "图库要在行头**之下**的展开体里，而不是行头里面",
  );
  console.log("image: 工具结果里的图折叠态不渲染、展开才渲染 ✓");
}

// ---------- 6b. 只有图的调用仍可展开（否则图永远看不见） ----------
//
// `Row` 的展开由 `hasBody` 把关：图片不算进去的话，「只有图、没有别的正文」的调用
// 会变成一行点不开的节点——图渲染得出、但用户永远打不开，是最难发现的那种失效。
// 这里对源码下断言（SSR 渲染不到点击行为）。
{
  const rows = readFileSync(join(process.cwd(), "src", "webview", "components", "Rows.tsx"), "utf8");
  assert.ok(
    /const hasBody =[\s\S]{0,500}?hasImages \|\|/.test(rows),
    "图片必须算进 hasBody：只有图的调用也要点得开",
  );
}
console.log("image: 只有图的调用可展开 ✓");

// ---------- 7. 两语文案都在（加载失败 / 原图预览） ----------
{
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  for (const [name, texts] of [["zh", zh], ["en", en]] as const) {
    assert.ok(texts.imagePreview.trim(), `${name}: 缺 imagePreview`);
    assert.ok(texts.imagePreviewClose.trim(), `${name}: 缺 imagePreviewClose`);
    assert.ok(texts.imageLoadFailed.trim(), `${name}: 缺 imageLoadFailed`);
    assert.ok(
      texts.imageLoadFailedAt("out/chart.png").includes("out/chart.png"),
      `${name}: 加载失败要知道是哪一张——引用没进文案`,
    );
  }
  assert.notStrictEqual(zh.imageLoadFailed, en.imageLoadFailed, "中英文案不能是同一串");
  assert.notStrictEqual(
    zh.imageLoadFailedAt("a.png"),
    en.imageLoadFailedAt("a.png"),
    "带引用的加载失败文案中英不能是同一串",
  );
  console.log("image: 图片相关文案中英齐备 ✓");
}

// ---------- 7b. 降级文案按引用选：知道是哪一张就缀上，`data:` / 空引用只给一句 ----------
//
// 正文里的图（`markdown/render.tsx` 的 `MarkdownImage`）与图库共用这条纯函数，所以这里能钉住
// 「哪种引用会进文案」这件用户看得见的事（`data:` 是几兆的内联字节，缀上去没意义）。
{
  const { failedImageText } = await import("../src/webview/localImages");
  const zh = dictionaryFor("zh");
  assert.strictEqual(
    failedImageText(zh, "out/chart.png"),
    zh.imageLoadFailedAt("out/chart.png"),
    "知道引用时要缀上引用",
  );
  assert.strictEqual(
    failedImageText(zh, "https://example.com/a.png"),
    zh.imageLoadFailedAt("https://example.com/a.png"),
    "远程引用（被 CSP 拦下的外链）也要能认出是哪一张",
  );
  for (const noRef of ["data:image/png;base64,AAAA", "", undefined]) {
    assert.strictEqual(failedImageText(zh, noRef), zh.imageLoadFailed, `${String(noRef)} 没有可缀的引用`);
  }
  console.log("image: 加载失败文案带上「是哪一张」✓");
}

console.log("\nimage-render: all assertions passed");
