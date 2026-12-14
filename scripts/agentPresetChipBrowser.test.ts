/** agent 预设胶囊的连点行为：真实 React DOM（jsdom）驱动生产组件，离线、不连接 DSH。 */
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "agentPresetChipBrowser.tsx")],
  bundle: true, platform: "browser", format: "iife", globalName: "AgentPresetChipBrowser",
  jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://agent-preset-chip.test.invalid/", runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.__presetFrames = [];
    globalThis.acquireVsCodeApi = () => ({
      postMessage(frame) { __presetFrames.push(frame); },
      setState() {},
    });
  `);
  const result = (await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nAgentPresetChipBrowser.run()`,
  )) as { checks: number };
  console.log(`agentPresetChipBrowser: 预设胶囊连点 ${result.checks} 项断言 ✓`);
} finally {
  dom.window.close();
}
