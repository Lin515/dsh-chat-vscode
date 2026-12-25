/**
 * 文件入口的单击发帧、悬停与无障碍标题：生产组件 + 真实点击事件链（离线 jsdom）。
 *
 * 覆盖正文、辅助 Markdown、直接打开与改动对比，以及配置、语言和坐标变化。
 * 只观察界面和 acquireVsCodeApi 发出的帧，不连接 DSH、不调用系统程序。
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
    // jsdom 不提供浏览器顶层模态行为，只补开合；焦点与布局另在预览中验证。
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.__fileOpenFrames = [];
    globalThis.acquireVsCodeApi = () => ({ postMessage(frame) { __fileOpenFrames.push(frame); } });
  `);
  const result: unknown = await dom.window.eval(`${bundled.outputFiles[0]!.text}\nFileOpenClickTests.run()`);
  console.log("fileOpenClick: 各入口的发帧与提示、补丁目标跳转、单步选择与取消通过", result);
} finally {
  dom.window.close();
}
