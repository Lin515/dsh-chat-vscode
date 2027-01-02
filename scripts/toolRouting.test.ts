/** 工具视图的集成验收：真实事件适配 → JSON 过线 → 浏览器端点击。仅离线回放。 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { SessionAdapter } from "../src/dsh/adapter";
import type { ToolCallView } from "../src/shared/chat";
import { jsonSafeFrame } from "../src/shared/wire";
import { initialState, reducer } from "../src/webview/state";

function replayWithContent(
  name: string,
  args: object,
  content: unknown[],
  options: { isError?: boolean; meta?: unknown; error?: { name: string; code: string } } = {},
): ToolCallView {
  let tool: ToolCallView | undefined;
  const adapter = new SessionAdapter((frame) => {
    if (frame.type === "message/segment" && frame.segment.kind === "tool") tool = frame.segment.tool;
  });
  const callId = `call-${name}`;
  adapter.applyEvent({ type: "tool/call", seq: 1, time: 100, data: {
    name, callId, arguments: JSON.stringify(args),
  } });
  adapter.applyEvent({ type: "tool/result", seq: 2, time: 140, data: {
    meta: options.meta,
    ...(options.error ? { error: options.error } : {}),
    message: {
      id: `result-${name}`, role: "tool", toolCallId: callId, source: { kind: "tool", callId },
      isError: options.isError === true, content,
    },
  } });
  assert.ok(tool, `未收到 ${name} 的结算帧`);
  return tool;
}

function replay(name: string, args: object, output: string | string[], isError = false, meta?: unknown): ToolCallView {
  return replayWithContent(
    name,
    args,
    [output].flat().map((text) => ({ type: "text", text })),
    { isError, meta },
  );
}

/** 程序捕获子调用错误后正常返回；保留调用正在进行时的过线快照。 */
function replayProgram() {
  let state = initialState;
  const adapter = new SessionAdapter((frame) => {
    state = reducer(state, JSON.parse(JSON.stringify(jsonSafeFrame(frame))));
  });
  const snapshot = (): ToolCallView => {
    const tools = state.messages.flatMap(m => m.segments).filter(s => s.kind === "tool");
    assert.equal(tools.length, 1, "子调用不能占用独立聊天行");
    assert.equal(tools[0].tool.id, "program");
    return tools[0].tool;
  };
  const callId = "program";
  const code = 'inspect(await tools.read({file_path:"a.ts"})); try {await tools.read({file_path:"b.ts"})} catch {}';
  adapter.applyEvent({ type: "tool/call", seq: 1, time: 100, data: {
    callId, name: "run_code", arguments: JSON.stringify({ description: "Inspect sources", code }),
  } });
  const read = (file_path: string) => ({
    rootCallId: callId, parentCallId: callId, subCallId: `${callId}:${file_path}`, name: "read", arguments: { file_path },
  });
  adapter.applyEvent({ type: "tool/ptc-dispatch-start", seq: 2, time: 110, data: read("a.ts") });
  adapter.applyEvent({ type: "tool/ptc-dispatch", seq: 3, time: 120, data: {
    ...read("a.ts"), isError: false, content: [{ type: "text", text: "3: const marker = 42;" }],
    meta: { path: "/exec/a.ts", offset: 3, lines: [{ number: 3, text: "const marker = 42;" }], totalLines: 5, lang: "typescript" },
  } });
  adapter.applyEvent({ type: "tool/ptc-dispatch-start", seq: 4, time: 130, data: read("b.ts") });
  const active = snapshot();
  adapter.applyEvent({ type: "tool/ptc-dispatch", seq: 5, time: 140, data: {
    ...read("b.ts"), isError: true, content: [{ type: "text", text: "missing source" }],
  } });
  adapter.applyEvent({ type: "tool/result", seq: 6, time: 150, data: {
    message: { role: "tool", toolCallId: callId, source: { kind: "tool", callId }, isError: false,
      content: [{ type: "text", text: "program result" }] },
  } });
  const done = snapshot();
  // 迟到的子调用仍通过 PTC 投影；不能用根工具的相对补丁路径代替嵌套目标。
  const input = ["*** Begin Patch", "*** Add File: relative.ts", "+new", "*** Update File: /exec/b.ts",
    "*** Move to: /exec/c.ts", "@@", "-before", "+after", "*** Delete File: /exec/d.ts", "*** End Patch"].join("\n");
  for (const [index, call] of [
    { name: "skill", arguments: { name: "build" } },
    { name: "apply_patch", arguments: { input } },
  ].entries()) {
    adapter.applyEvent({ type: "tool/ptc-dispatch", seq: 7 + index, time: 160 + index, data: {
      rootCallId: callId, parentCallId: callId, subCallId: call.name, ...call,
      isError: false, content: [{ type: "text", text: "ok" }],
    } });
  }
  // 多文件补丁全部不可打开（相对路径与删除项）：修饰键点击仍不得切换详情。
  const unopenableInput = ["*** Begin Patch", "*** Add File: relative/second.ts", "+new",
    "*** Delete File: /exec/deleted.ts", "*** End Patch"].join("\n");
  adapter.applyEvent({ type: "tool/ptc-dispatch", seq: 9, time: 162, data: {
    rootCallId: callId, parentCallId: callId, subCallId: "patch-unopenable", name: "apply_patch",
    arguments: { input: unopenableInput }, isError: false,
    content: [{ type: "text", text: "ok" }],
  } });
  return { active, done, files: snapshot() };
}

/** 嵌套 web_search：官方在程序调用里也折同一张网页卡，且纯图标记随调用走。 */
function replayWebImageProgram(): { running: ToolCallView; settled: ToolCallView } {
  let state = initialState
  const adapter = new SessionAdapter((frame) => {
    state = reducer(state, JSON.parse(JSON.stringify(jsonSafeFrame(frame))))
  })
  const snapshot = (): ToolCallView => {
    const tools = state.messages.flatMap(m => m.segments).filter(s => s.kind === "tool")
    assert.equal(tools.length, 1, "嵌套 web_search 不占独立聊天行")
    return tools[0].tool
  }
  const callId = "program"
  const digest = "cd".repeat(32)
  const sub = {
    rootCallId: callId, parentCallId: callId, subCallId: "web-image", name: "web_search",
    arguments: { image: { source: `sha256:${digest}` } },
  }
  adapter.applyEvent({ type: "tool/call", seq: 1, time: 100, data: {
    callId, name: "run_code", arguments: JSON.stringify({ code: "await tools.web_search({ image: { source: 'x' } })" }),
  } })
  adapter.applyEvent({ type: "tool/ptc-dispatch-start", seq: 2, time: 110, data: sub })
  const running = snapshot().subCalls?.[0]
  assert.ok(running, "嵌套子调用应在运行中出现")
  assert.equal(running.card, undefined, "运行中的 web_search 还没有结果卡")
  assert.equal(running.searchByImage, true, "运行中的纯图搜索带语言无关标记")
  adapter.applyEvent({ type: "tool/ptc-dispatch", seq: 3, time: 120, data: {
    ...sub, isError: false, content: [{ type: "text", text: "search output" }],
    meta: { truncated: false, sources: [{
      url: "https://photos.example.com/bridge", title: "Bridge at sunset",
      image: { url: "https://images.example.com/full.jpg", thumbnailUrl: "https://images.example.com/thumb.webp", alt: "A bridge" },
    }] },
  } })
  const settled = snapshot().subCalls?.[0]
  assert.ok(settled, "嵌套子调用结算后仍挂在程序行下")
  assert.equal(settled.card?.kind, "web_search", "嵌套 web_search 也折出网页卡")
  assert.deepEqual(settled.card?.sources[0]?.image, {
    url: "https://images.example.com/full.jpg", thumbnailUrl: "https://images.example.com/thumb.webp", alt: "A bridge",
  }, "嵌套结果保留图片来源字段")
  return { running, settled }
}

function replayTodo(): ToolCallView {
  let tool: ToolCallView | undefined;
  const adapter = new SessionAdapter((frame) => {
    if (frame.type === "message/segment" && frame.segment.kind === "tool") tool = frame.segment.tool;
  });
  const callId = "call-todo";
  adapter.applyEvent({ type: "todo/write", seq: 1, time: 90, data: {
    todos: [{ content: "Build", status: "in_progress" }, { content: "Review", status: "pending" }],
  } });
  adapter.applyEvent({ type: "tool/call", seq: 2, time: 100, data: {
    name: "todo_write", callId, arguments: JSON.stringify({
      todos: [{ content: "Build", status: "completed" }, { content: "Review", status: "pending" }],
    }),
  } });
  adapter.applyEvent({ type: "tool/result", seq: 3, time: 140, data: {
    message: {
      id: "result-todo", role: "tool", toolCallId: callId, source: { kind: "tool", callId },
      isError: false, content: [{ type: "text", text: "Updated todo list: 1 done." }],
    },
  } });
  assert.ok(tool?.todoChanges, "未收到 todo_write 的差异卡");
  return tool;
}

const TIMELINE_RECEIPT = {
  version: 1,
  tree: "tree-1",
  title: "Ship release",
  branch: "main",
  at: 1_700_000_000_000,
  previousAt: 1_700_000_000_000 - 2 * 60 * 60 * 1000,
  before: 0.25,
  after: 0.75,
  total: 3,
  tasks: [
    { id: "task-1", title: "Write tests", note: "", status: "done", before: 0.5, after: 1 },
    { id: "task-2", title: "Wire rows", note: "", status: "active", before: 0, after: 0.5 },
    { id: "task-3", title: "Review", note: "blocked", status: "blocked", before: 0.25, after: 0.25 },
  ],
};

const IMAGE_ATTACHMENT = {
  attachmentId: "sha256:abc",
  mediaType: "image/png",
  bytes: 24588,
  width: 1496,
  height: 260,
  name: "shot.png",
};

function imageEnvelope(content: string): string {
  return ["<path>/repo/shot.png</path>", "<type>image</type>", "<content>", content, "</content>"].join("\n");
}

function readImageResult(content: unknown[]): ToolCallView {
  const tool = replayWithContent("read_image", { file_path: "/repo/shot.png" }, content, {
    meta: { path: "/repo/shot.png" },
  });
  tool.images = ["data:image/png;base64,QUJD"];
  return tool;
}

/** 运行中的 write：参数还没闭合，只剩原文预览（没有 diff 可画）。 */
const writeRunning: ToolCallView = {
  id: "call-write-running",
  name: "write",
  title: "",
  detail: "a.ts",
  status: "running",
  input: String.raw`{"file_path":"a.ts","content":"first line\nsecond line`,
};

/** 结算后没有 diff 的 write：预览与成功回执两段都在同一个统一外框里。 */
const writePreviewDone: ToolCallView = {
  id: "call-write-preview-done",
  name: "write",
  title: "",
  detail: "a.ts",
  status: "ok",
  input: JSON.stringify({ file_path: "a.ts", content: "first line\nsecond line\n" }),
  output: "Wrote a.ts",
};

{
  // 嵌套纯图搜索在运行与结算两侧都带着语言无关标记和同一张网页卡。
  replayWebImageProgram()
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
  office: replay("document_convert", { input: "/w/a.docx", format: "pdf" }, ["Converted", "page 1"]),
  cua: replay("cua", { method: "click", params: { target: "Save" } }, ["clicked\n", "second"]),
  cuaRun: replay("cua_run_code", { description: "Capture the window", code: "const app = await cua.getApp();" }, ["Captured\n", "done"]),
  timeline: replay("timeline_tasks", {}, "Updated progress", false, { timeline: TIMELINE_RECEIPT }),
  todo: replayTodo(),
  present: replay("present", { files: [{ path: "out/a.md" }] }, "Delivered a.md"),
  presentFailed: replayWithContent("present", { files: [] }, [], {
    isError: true, error: { name: "EmptyPresent", code: "E_EMPTY" },
  }),
  readImage: readImageResult([
    { type: "text", text: imageEnvelope("image/png image, 1496x260 px, 24588 bytes") },
    { type: "image", attachment: IMAGE_ATTACHMENT },
  ]),
  readImageExtra: readImageResult([
    { type: "text", text: imageEnvelope("iVBORw0KGgo=") },
    { type: "image", attachment: IMAGE_ATTACHMENT },
    { type: "text", text: "note one" },
  ]),
  readImageBytes: readImageResult([
    { type: "text", text: imageEnvelope("QkJC\nQkJC\nQkJC") },
    { type: "image", attachment: IMAGE_ATTACHMENT },
  ]),
  readImageNamed: readImageResult([
    { type: "text", text: imageEnvelope("screenshot2026") },
    { type: "image", attachment: IMAGE_ATTACHMENT },
  ]),
  readImageDataUrl: readImageResult([
    { type: "text", text: imageEnvelope("data:image/png;base64,QUJD") },
    { type: "image", attachment: IMAGE_ATTACHMENT },
  ]),
  readImageFallback: replay("read_image", { file_path: "/repo/shot.png" }, "plain note"),
  // write 的三种展开形态：运行中只有预览；结算无 diff 时预览 + 回执；有 diff 时只有 diff。
  writeRunning,
  writePreviewDone,
  writeDiff: replay("write", { file_path: "a.ts", content: "first line\nsecond line\n" }, "Wrote a.ts"),
  // 读取 / 搜索 / 终端 / 网页卡与源码：各自是同一外框内的一个 section。
  readCard: replay("read", { file_path: "a.ts" }, "1\tconst a = 1;\n2\treturn a;", false, {
    path: "a.ts",
    offset: 1,
    lines: [{ number: 1, text: "const a = 1;" }, { number: 2, text: "return a;" }],
    totalLines: 2,
    lang: "typescript",
  }),
  searchCard: replay("grep", { pattern: "a" }, "src/a.ts:1: const a = 1;", false, {
    shape: "matches",
    total: 1,
    truncated: false,
    files: [{ path: "src/a.ts", matches: [{ lineNumber: 1, line: "const a = 1;" }] }],
  }),
  terminalCard: replay("pwsh", { command: "npm test", description: "Run tests" }, "ok"),
  webSearch: replay("web_search", { queries: ["q"] }, "…", false, {
    truncated: false,
    answer: "答案是 X",
    sources: [{ url: "https://example.com/a", title: "Example" }],
  }),
  webFetch: replay("web_fetch", { url: "https://example.com/a" }, "正文", false, {
    url: "https://example.com/a",
    statusCode: 200,
    truncated: false,
  }),
  webSearchImages: replay("web_search", { type: "image", queries: ["bridge"] }, "…", false, {
    truncated: false,
    sources: [
      {
        url: "https://photos.example.com/bridge", title: "Bridge at sunset",
        image: {
          url: "https://images.example.com/full.jpg", thumbnailUrl: "https://images.example.com/thumb.webp",
          originUrl: "https://origin.example.net/bridge.jpg", alt: "A bridge",
        },
      },
      {
        url: "http://plain.example.org/photo", title: "Plain page",
        image: { url: "http://images.example.net/plain.jpg", alt: "Plain image" },
      },
      {
        url: "javascript:alert(1)", title: "Unsafe page",
        image: { url: "https://images.example.com/other.jpg", thumbnailUrl: "http://images.example.com/thumb.webp", alt: "Other image" },
      },
      { url: "https://article.example.com/post", title: "Article", snippet: "excerpt" },
    ],
  }),
  webSearchByImage: replay("web_search", { image: { source: `sha256:${"ab".repeat(32)}` } }, "…", false, {
    truncated: false,
    sources: [],
  }),
  runCode: replay("run_code", { description: "calc", code: "return 1 + 1;" }, "2"),
  program: replayProgram(),
  question: replay("ask_user_question", {
    questions: [{ id: "notes", question: "要不要同时补测试？", header: "回归", options: [{ label: "要" }, { label: "不要" }] }],
  }, JSON.stringify({ answers: [{ id: "notes", selected: ["要"] }] })),
  editError: replay("edit", { file_path: "a.ts", old_string: "old", new_string: "new" }, "boom", true),
  editErrorWithDiff: replay("edit", { file_path: "a.ts", old_string: "old", new_string: "new" }, "boom", true, {
    diffs: [{ path: "a.ts", oldText: "before", newText: "partially applied" }],
  }),
  skill: replay("skill", { name: "build" }, "<skill_instructions>\n# Build\nbody\n</skill_instructions>"),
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
  dom.window.eval("Range.prototype.getBoundingClientRect = () => ({ x:0,y:0,top:0,left:0,right:0,bottom:0,width:0,height:0,toJSON(){} });");
  const tests = dom.window.eval(`${bundled.outputFiles[0]!.text}\nToolRoutingTests`);
  tests.run(JSON.stringify(cases));
  console.log("toolRouting: 结算帧、双语开合、结构化详情与通用回退通过");
} finally {
  dom.window.close();
}
