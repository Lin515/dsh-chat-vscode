/** 授权卡的点击行为：真实 React DOM（jsdom）驱动生产组件，离线、不连接 DSH。 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "approvalQuestionBrowser.tsx")],
  bundle: true, platform: "browser", format: "iife", globalName: "ApprovalQuestionBrowser",
  jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://approval-question.test.invalid/", runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.__approvalFrames = [];
    globalThis.acquireVsCodeApi = () => ({ postMessage(frame) { __approvalFrames.push(frame); } });
  `);
  const result = (await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nApprovalQuestionBrowser.run()`,
  )) as { checks: number };
  console.log(`approvalQuestionBrowser: 授权卡点击 ${result.checks} 项断言 ✓`);
} finally {
  dom.window.close();
}
