/** 工作步骤展示四档：生产 Message + 真实 DOM 点击，离线且不连接 DSH。 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "transcriptModesBrowser.tsx")],
  bundle: true, platform: "browser", format: "iife", globalName: "TranscriptModesTests",
  jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://transcript-modes.test.invalid/", runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.acquireVsCodeApi = () => ({ postMessage() {} });
  `);
  const result: unknown = await dom.window.eval(`${bundled.outputFiles[0]!.text}\nTranscriptModesTests.run()`);
  console.log("transcriptModes: 四档折叠 / 分组 / 预览 / 程序调用行的真实 DOM 点击通过", result);
} finally {
  dom.window.close();
}
