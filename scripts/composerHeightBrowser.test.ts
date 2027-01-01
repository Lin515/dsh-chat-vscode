/** 输入框自适应高度与草稿引用交互：真实 React DOM（jsdom）驱动生产 Composer，离线。 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "composerHeightBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "ComposerHeightBrowser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://composer-height.test.invalid/",
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
try {
  dom.window.eval(`
    (() => {
      const metrics = { lineHeight: 20, padding: 8, charWidth: 10 };
      window.__layoutWidth = 400;
      window.__scrollbarWidth = 15;
      window.__heightReads = 0;
      window.__resizeObservers = [];
      window.__scrollHeightFor = function (value, width) {
        const perLine = Math.max(1, Math.floor(width / metrics.charWidth));
        const lines = Math.max(1, Math.ceil(Array.from(value).length / perLine));
        return lines * metrics.lineHeight + metrics.padding;
      };
      Object.defineProperty(HTMLTextAreaElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value() {
          const height = Number.parseFloat(this.style.height) || 0;
          return { x: 0, y: 0, top: 0, left: 0, right: __layoutWidth, bottom: height, width: __layoutWidth, height };
        },
      });
      Object.defineProperty(HTMLTextAreaElement.prototype, "offsetWidth", {
        configurable: true,
        get() { return __layoutWidth; },
      });
      Object.defineProperty(HTMLTextAreaElement.prototype, "clientWidth", {
        configurable: true,
        get() { return __layoutWidth; },
      });
      Object.defineProperty(HTMLTextAreaElement.prototype, "clientHeight", {
        configurable: true,
        get() { return Number.parseFloat(this.style.height) || 0; },
      });
      Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
        configurable: true,
        get() {
          __heightReads += 1;
          const full = __scrollHeightFor(this.value, __layoutWidth);
          // 真实排版：允许纵向滚动且内容高于可视高度时滚动条占宽，文字会更早折行。
          if (this.style.overflowY === "hidden") return full;
          const height = Number.parseFloat(this.style.height);
          const viewport = Number.isFinite(height) ? height : metrics.lineHeight + metrics.padding;
          return full > viewport ? __scrollHeightFor(this.value, __layoutWidth - __scrollbarWidth) : full;
        },
      });
      globalThis.ResizeObserver = class {
        constructor(callback) {
          this.callback = callback;
          this.targets = new Set();
          __resizeObservers.push(this);
        }
        observe(target) { this.targets.add(target); }
        disconnect() { this.targets.clear(); }
      };
      window.__opened = [];
      globalThis.acquireVsCodeApi = () => ({
        postMessage(frame) {
          if (frame.type === "openFile" || frame.type === "revealPath") window.__opened.push(frame);
        },
        setState() {},
      });
      Range.prototype.getBoundingClientRect = () => new DOMRect();
    })();
  `);
  const result = (await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nComposerHeightBrowser.run()`,
  )) as { checks: number };
  console.log(`composerHeightBrowser: 输入框量高与草稿引用悬停、点击 ${result.checks} 项断言 ✓`);
} finally {
  dom.window.close();
}
