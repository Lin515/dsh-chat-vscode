/** 工具视图的集成验收：真实事件适配 → JSON 过线 → 浏览器端点击。仅离线回放。 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { SessionAdapter } from "../src/dsh/adapter";
import type { ToolCallView } from "../src/shared/chat";

function replay(name: string, args: object, output: string | string[], isError = false, meta?: unknown): ToolCallView {
  let tool: ToolCallView | undefined;
  const adapter = new SessionAdapter((frame) => {
    if (frame.type === "message/segment" && frame.segment.kind === "tool") tool = frame.segment.tool;
  });
  const callId = `call-${name}`;
  adapter.applyEvent({ type: "tool/call", seq: 1, time: 100, data: {
    name, callId, arguments: JSON.stringify(args),
  } });
  adapter.applyEvent({ type: "tool/result", seq: 2, time: 140, data: {
    meta, message: {
      id: `result-${name}`, role: "tool", toolCallId: callId, source: { kind: "tool", callId },
      isError, content: [output].flat().map((text) => ({ type: "text", text })),
    },
  } });
  assert.ok(tool, `未收到 ${name} 的结算帧`);
  return tool;
}

// 取自离线验证时的 job_list、terminal_list 和 send_message 回执，替换不稳定的标识符。
const cases = {
  jobs: replay("job_list", {}, "task-a [pwsh] completed — npm run typecheck; if ($LASTEXITCODE) {exit $LASTEXITCODE}; npm test"),
  empty: replay("terminal_list", {}, "(no terminal sessions)"),
  output: replay("job_output", { job_id: "j1" }, "hello\n[status: completed, exit code: 0]"),
  receipt: replay("send_message", { agent: "report", message: "核对回放" }, "message delivered to agent report"),
  failed: replay("terminal_list", {}, "(no terminal sessions)", true),
  malformed: replay("job_list", {}, "unexpected response <b>raw</b>"),
  // 列表本可接受多行，不得将多内容块或落盘预览拼装为完整记录。
  split: replay("job_list", {}, ["a [pwsh] completed — npm test", "b [pwsh] completed — npm run build"]),
  spill: replay("list_subagent_models", {}, "model-a — sample\n\n(Omitted 12 bytes. Full formatted result stored at: /tmp/output.txt. Read it with the read tool.)"),
  noTimeline: replay("timeline_tasks", {}, "missing receipt"),
  patch: replay("apply_patch", { input: [
    "*** Begin Patch", "*** Add File: src/a.ts", "+new", "*** Update File: src/b.ts",
    "*** Move to: src/c.ts", "@@", "-before", "+after", "*** Delete File: src/d.ts", "*** End Patch",
  ].join("\n") }, "Success. Updated the following files:"),
  // 通用工具即使碰巧返回已知结构，也不能按结果猜测工具类型。
  generic: [
    "plugin_manager", "plugin_market", "load_workspace_dependencies", "enter_worktree", "exit_worktree",
    "list_host", "change_host", "timeline_tree", "timeline_pull", "timeline_read", "timeline_reply",
    "terminal_send", "user_terminal_list", "user_terminal_read", "constructor", "toString", "__proto__",
  ].map((name) => replay(name, { command: "list" }, "(no terminal sessions)")),
};
export type ToolRoutingCases = typeof cases;

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  entryPoints: [join(process.cwd(), "scripts", "toolRoutingBrowser.tsx")],
  bundle: true, platform: "browser", format: "iife", globalName: "ToolRoutingTests", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' }, write: false,
});
const dom = new JSDOM("<!doctype html><body></body>", {
  url: "https://tool-routing.test.invalid/", runScripts: "outside-only",
});
try {
  dom.window.eval("globalThis.ResizeObserver = class { observe() {} disconnect() {} };");
  const tests = dom.window.eval(`${bundled.outputFiles[0]!.text}\nToolRoutingTests`);
  tests.run(JSON.stringify(cases));
  console.log("toolRouting: 结算帧、双语开合、结构化详情与通用回退通过");
} finally {
  dom.window.close();
}
