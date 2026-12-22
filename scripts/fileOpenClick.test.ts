/**
 * 正文文件链接的普通单击发帧：真实 React 组件 + 真点击事件链（离线 jsdom）。
 *
 * 覆盖 Markdown 锚点、行内代码、已发出的 @文件（含 @file:line），以及配置关闭 /
 * 打开、未传 policy 的辅助 Markdown、工具结果与修饰键组合；只观察 acquireVsCodeApi
 * 发出的帧，不连接 DSH、不调用系统程序。行内代码、工具结果等使用生产组件直接渲染。
 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "fileOpenClickBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "FileOpenClickTests",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://file-open.test.invalid/",
  runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.__fileOpenFrames = [];
    globalThis.acquireVsCodeApi = () => ({ postMessage(frame) { __fileOpenFrames.push(frame); } });
  `);
  const result: unknown = await dom.window.eval(`${bundled.outputFiles[0]!.text}\nFileOpenClickTests.run()`);
  console.log("fileOpenClick: 正文锚点 / 行内代码 / 已发送 @文件 的 openWith / real 与修饰键矩阵通过", result);
} finally {
  dom.window.close();
}
