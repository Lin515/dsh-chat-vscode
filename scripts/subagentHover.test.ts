/**
 * 子代理目录行的悬停提示回归：原生 `title` 在悬停期间不得被每秒重设。
 *
 * 缺陷（用户报告）：子代理运行中悬停目录行，提示随耗时每秒变化而闪烁。根因是行把
 * `timing.detail` 拼进原生 `title`，而宿主时钟每秒推进一次——原生提示没有「原地
 * 改写」的通道，属性一写浏览器就重新弹出。修法是不再把每秒前进的时钟交给提示：
 * 指针进入时冻结详情时钟，行尾紧凑时长照旧每秒前进。
 *
 * 本文件在独立 jsdom realm 里渲染**生产组件**（`App.tsx` 的 `SubagentCatalogRow`）
 * 并驱动真实指针事件，断言的是确定事实（title 写了几次、节点是否被替换、行尾是否
 * 仍在前进）。原生提示的实际弹出与闪烁属于浏览器 / 系统绘制，jsdom 观察不到，
 * 由 `?timing=1` 预览与安装端做人工验收。
 *
 * 不连接 DSH、不发真实消息。
 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");

const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "subagentHoverBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "SubagentHoverTests",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://hover.test.invalid/",
  runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.acquireVsCodeApi = () => ({ postMessage() {}, setState() {} });
  `);
  const result: unknown = await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nSubagentHoverTests.run()`,
  );
  console.log("subagentHover: 悬停期间原生 title 不重设、行尾继续前进、停止 / 移出与重入取新值通过", result);
} finally {
  dom.window.close();
}
