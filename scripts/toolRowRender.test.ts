/**
 * 工具节点的渲染事实（服务端渲染，无浏览器）：
 *
 * 1. 技能节点**只显示 SKILL 正文**：不显示参数（输入），也不显示「输入 / 输出」标题；
 * 2. 读 / 写 / 编辑节点与技能节点在真有可打开目标时，行头带两行悬停提示：
 *    按住 Ctrl/Cmd 单击打开只读副本（原有动作）、按住 Alt 单击打开可编辑的真实
 *    文件 / SKILL.md；没有目标（例如服务端没给技能路径）时不提示一个不存在的操作。
 *    只读那一档排在编辑文件之前（见 `readonlyCopyHint` 与 `toolOpenFileHint`）。
 *
 * 用 `react-dom/server` 的 `renderToStaticMarkup`：断言落在产出的 HTML 上，而不是
 * 源码正则上。Ctrl/Cmd 单击本身是事件处理器，静态标记看不到；这里钉住的是
 * 「提示只挂在有动作的节点上」「技能正文确实进了展开体」两件用户可见事实。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCallView } from "../src/shared/chat";
import type { NodeOpenPort } from "../src/webview/nodeOpen";
import { altLabel, modifierLabel } from "../src/webview/modifierLabel";

// `bridge.ts` 在模块求值期挂 `window` 监听；无头环境补最小实现，见 questionRender。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { ToolRow } = await import("../src/webview/components/Rows");
const { modifierTargetOf } = await import("../src/webview/components/ToolRowFiles");
const { TextsContext, dictionaryFor } = await import("../src/webview/texts");
const { SessionAdapter } = await import("../src/dsh/adapter");
const alt = altLabel();
const modifier = modifierLabel();

/** 展开态的端口：测试里恒为展开，才能看到展开体。 */
const openNode: NodeOpenPort = {
  open: true,
  openedWhileActive: false,
  setOpen: () => {},
};

function render(
  tool: ToolCallView,
  skillPath?: string,
  locale: "zh" | "en" = "zh",
  onInspectCall?: (callId: string) => void,
): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(ToolRow, {
        tool,
        node: openNode,
        skillPaths: skillPath && tool.skillName ? new Map([[tool.skillName, skillPath]]) : undefined,
        ...(onInspectCall === undefined ? {} : { onInspectCall }),
      }),
    ),
  );
}

/**
 * 用真实 `SessionAdapter` 折事件，取回目标调用最后下发的工具视图。
 *
 * 这里不看适配器内部字段，只消费它真正发给界面的 `message/append` /
 * `message/segment` 帧；测试随后把同一份视图交给 `ToolRow` 做 SSR。
 */
function toolFromAdapter(callId: string, events: ReadonlyArray<Record<string, unknown>>): ToolCallView {
  const tools = new Map<string, ToolCallView>();
  const adapter = new SessionAdapter((frame) => {
    if (
      (frame.type === "message/append" || frame.type === "message/segment") &&
      frame.segment.kind === "tool"
    ) {
      tools.set(frame.segment.tool.id, frame.segment.tool);
    }
  });
  for (const event of events) adapter.applyEvent(event as never);
  const tool = tools.get(callId);
  assert.ok(tool, `适配器应通过消息帧下发 ${callId}`);
  return tool;
}

const SKILL_OUTPUT = [
  '<skill_content name="build">',
  "<skill_resources>",
  "Base directory for this skill: /skills/build",
  "</skill_resources>",
  "",
  "<skill_instructions>",
  "# Build",
  "",
  "先读文档，再构建。",
  "</skill_instructions>",
  "</skill_content>",
].join("\n");

const skillTool = (overrides: Partial<ToolCallView> = {}): ToolCallView => ({
  id: "call-skill",
  name: "skill",
  title: "",
  detail: "build",
  status: "ok",
  input: '{"name":"build"}',
  output: SKILL_OUTPUT,
  skillName: "build",
  ...overrides,
});

// ---------- 1. 技能节点：只给正文 ----------

{
  const html = render(skillTool(), "/skills/build/SKILL.md");
  assert.ok(html.includes("先读文档，再构建。"), "技能正文要进展开体");
  assert.ok(!html.includes("io-label"), "不再显示「输入 / 输出」标题");
  assert.ok(!html.includes("&quot;name&quot;"), "不再显示调用参数 JSON");
  assert.ok(html.includes("加载技能"), "技能节点用自有标题");
  assert.ok(
    html.includes(`按住 ${alt} 单击打开可编辑的 SKILL.md`),
    "服务端给了 SKILL.md 路径时，行头要有编辑文件修饰键提示",
  );
  assert.ok(
    html.includes(`按住 ${modifier} 单击打开只读副本`),
    "只读副本那一档也要提示，并排在编辑文件那一行之前",
  );
  // 行头的 title 是这段说明的唯一出口：两行的**先后**也在这里真渲染一次，
  // 光有子串断言时把顺序写反照样绿。
  const headTitle = /<button[^>]*class="row-head[^"]*"[^>]*title="([^"]*)"/.exec(html)?.[1] ?? "";
  assert.ok(
    headTitle.indexOf("只读副本") >= 0 && headTitle.indexOf("只读副本") < headTitle.indexOf("可编辑的 SKILL.md"),
  `行头悬停必须是「只读副本」在前、「编辑 SKILL.md」在后：${headTitle}`,
  );
}
  console.log("toolRowRender: 技能节点只显示 SKILL 正文，并提示修饰键编辑 SKILL.md ✓");

// ---------- 1b. 服务端没给路径：不挂动作，也不提示 ----------

{
  const html = render(skillTool());
  assert.ok(html.includes("先读文档，再构建。"), "正文照旧显示");
  assert.ok(!html.includes("编辑文件") && !html.includes("可编辑的 SKILL.md"), "没有 SKILL.md 路径时不得提示一个不存在的动作");
}
console.log("toolRowRender: 缺少 SKILL.md 路径时不提示、不构造本机路径 ✓");

// ---------- 1c. 出错 / 旧结果：正文原样显示，仍然没有标题 ----------

{
  const html = render(skillTool({ status: "error", output: "skill 加载失败：unknown" }));
  assert.ok(html.includes("skill 加载失败：unknown"));
  assert.ok(!html.includes("io-label"), "错误正文也不套「输出」标题");
}
console.log("toolRowRender: 技能加载失败时正文原样显示，不套输出标题 ✓");

// ---------- 2. 读 / 写 / 编辑节点：有文件路径才提示 ----------

for (const name of ["read", "write", "edit"]) {
  const withPath = render({
    id: `call-${name}`,
    name,
    title: "",
    detail: "src/a.ts",
    status: "ok",
    input: '{"file_path":"src/a.ts"}',
    filePath: "src/a.ts",
  });
  assert.ok(
    withPath.includes(`按住 ${alt} 单击编辑文件`),
    `${name}: 有文件路径时行头要有编辑文件修饰键提示`,
  );
  assert.ok(
    withPath.includes(`按住 ${modifier} 单击打开只读副本`),
    `${name}: 只读副本那一档也要提示，并排在编辑文件那一行之前`,
  );

  const withoutPath = render({
    id: `call-${name}-none`,
    name,
    title: "",
    detail: "src/a.ts",
    status: "ok",
    input: '{"file_path":"src/a.ts"}',
  });
  assert.ok(
    !withoutPath.includes("is-file-openable"),
    `${name}: 没有 filePath 时行头不得挂修饰键动作（detail 自己的普通点击是另一档）`,
  );
}
console.log("toolRowRender: 读 / 写 / 编辑节点只在有路径时提示 Ctrl/Cmd 打开文件 ✓");

// ---------- 2b. 修饰键目标：读取节点带起始行，编辑节点不猜行号 ----------

{
  const readTool = (overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-read",
    name: "read",
    title: "",
    detail: "src/a.ts",
    status: "ok",
    input: '{"file_path":"src/a.ts"}',
    filePath: "src/a.ts",
    ...overrides,
  });

  assert.deepStrictEqual(
    modifierTargetOf(readTool({ readLines: { start: 12, end: 40 } })),
    { path: "src/a.ts", line: 12 },
    "读取节点带行号区间时，打开目标要带起始行",
  );
  assert.deepStrictEqual(
    modifierTargetOf(readTool()),
    { path: "src/a.ts" },
    "读取节点没有带行号区间时只打开文件，不带行号",
  );

  assert.deepStrictEqual(
    modifierTargetOf({
      id: "call-edit",
      name: "edit",
      title: "",
      detail: "src/a.ts",
      status: "ok",
      input: '{"file_path":"src/a.ts"}',
      filePath: "src/a.ts",
      diff: [{ path: "src/a.ts", lines: [{ kind: "add", text: "x" }], added: 1, removed: 0 }],
    }),
    { path: "src/a.ts" },
    "编辑节点没有行号数据，只打开文件、不猜行号",
  );

  assert.deepStrictEqual(
    modifierTargetOf(skillTool(), "/skills/build/SKILL.md"),
    { path: "/skills/build/SKILL.md" },
    "技能节点用服务端给的 SKILL.md 路径，不带行号",
  );
  assert.strictEqual(
    modifierTargetOf(skillTool()),
    undefined,
    "没有 SKILL.md 路径时不得按技能名拼路径",
  );

  assert.strictEqual(
    modifierTargetOf({
      id: "call-pwsh",
      name: "pwsh",
      title: "",
      detail: "npm test",
      status: "ok",
      input: '{"command":"npm test"}',
    }),
    undefined,
    "没有文件路径的普通节点没有打开目标",
  );
}
console.log("toolRowRender: 读取节点带起始行，编辑节点只打开文件、不猜行号 ✓");

// write 内容在参数尚未完成时也必须是原文，不影响 edit 或既有 diff。
{
  const write = (input: string, overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "write-stream", name: "write", title: "", detail: "a.ts", status: "running", input, ...overrides,
  });
  const html = render(write(String.raw`{"file_path":"a.ts","content":"  one\r\n\t<script>two</script>\\n`));
  assert.ok(html.includes("write-preview"));
  assert.ok(html.includes("1KB"), "半截写入沿用已解码进度");
  const edit = render(write(JSON.stringify({ old_string: "文".repeat(1024), new_string: "字" }), { name: "edit" }));
  assert.ok(edit.includes("2KB"), "编辑按解码字符数累加后向上取整");
  assert.ok(html.includes("  one\r\n\t&lt;script&gt;two&lt;/script&gt;\\n"), "真实CRLF/缩进与字面反斜杠n；HTML保持文本");
  assert.ok(!html.includes("&quot;content&quot;"), "不展示参数JSON");
  assert.ok(html.includes("参数尚未完整"));
  assert.ok(html.includes("不代表已写入文件"));
  assert.ok(render(write('{"content":""}')).includes("write-preview"), "空content也可展开");
  for (const status of ["error", "stopped"] as const) {
    const interrupted = render(write('{"content":"partial', { status, output: "not saved" }));
    assert.ok(interrupted.includes("partial") && interrupted.includes("参数尚未完整") && interrupted.includes("not saved"));
  }
  const invalid = render(write(String.raw`{"content":"bad\q"}`));
  assert.ok(!invalid.includes("write-preview"), "无效JSON不回显原文预览");
  assert.ok(
    invalid.includes('class="row-body tool-detail"') && invalid.includes("tool-section io-section") &&
      invalid.includes("io-label"),
    "无效 write 回退到统一外框里的通用 IN/OUT 参数展示",
  );
  assert.ok(invalid.includes("&quot;content&quot;") && invalid.includes("bad\\q"), "回退显示原始参数原文");
  assert.ok(invalid.includes('title="复制输入"'), "回退保留输入复制能力");
  assert.ok(!render(write('{"content":"edit"}', { name: "edit" })).includes("write-preview"));
  const diff = render(write('{"content":"raw preview"}', {
    status: "ok", diff: [{ path: "a.ts", lines: [{ kind: "add", text: "final diff" }], added: 1, removed: 0 }],
  }));
  assert.ok(diff.includes("final diff") && !diff.includes("raw preview"), "既有diff接管，不重复展示");
  assert.ok(diff.includes('class="tool-section-title diff-lang">typescript</span>'), "从文件路径识别差异语言");
  const textDiff = render(write('{"content":"a"}', {
    status: "ok", diff: [{ path: "a.txt", lines: [{ kind: "add", text: "a" }], added: 1, removed: 0 }],
  }));
  assert.match(textDiff, /diff-lang-bar[\s\S]*代码块[\s\S]*<button[\s\S]*diff-hunk/, "纯文本差异也有标题与复制工具条");
}
console.log("toolRowRender: write 原文/空内容/失败中断/安全回退/仅write/diff交接 ✓");

// ---------- 3a. 文件修改行：有 diff 时隐藏通用 IN/OUT，无 diff 时保留输入输出 ----------
{
  const mutation = (
    name: string,
    status: ToolCallView["status"],
    input: string,
    overrides: Partial<ToolCallView> = {},
  ): ToolCallView => ({
    id: `call-mutation-${name}-${status}`, name, title: "", detail: "a.ts", status, input, ...overrides,
  });
  const zh = dictionaryFor("zh");
  const copyCount = (html: string, title: string) => html.split(`title="${title}"`).length - 1;
  const invalidWrite = String.raw`{"content":"bad\q"}`;

  for (const status of ["running", "pending", "error", "stopped"] as const) {
    const html = render(mutation("write", status, invalidWrite, { output: "write failed: bad args" }));
    assert.ok(!html.includes("write-preview"), `${status} 无效 write 不显示原文预览`);
    assert.ok(
      html.includes('class="row-body tool-detail"') && html.includes("tool-section io-section"),
      `${status} 无效 write 在统一外框里保留通用 IN/OUT 分区`,
    );
    assert.ok(html.includes("&quot;content&quot;") && html.includes("bad\\q"), `${status} 无效 write 显示原参数`);
    assert.ok(html.includes("write failed: bad args"), `${status} 无效 write 显示错误正文`);
    assert.strictEqual(copyCount(html, zh.toolCopyInput), 1, `${status} 无效 write 保留输入复制`);
    assert.strictEqual(copyCount(html, zh.toolCopyOutput), 1, `${status} 无效 write 保留输出复制`);
  }
  for (const status of ["running", "pending", "error", "stopped"] as const) {
    const html = render(mutation("edit", status, '{"file_path":"a.ts","old_string":"old', { output: "edit interrupted" }));
    assert.ok(
      html.includes('class="row-body tool-detail"') && html.includes("tool-section io-section"),
      `${status} 未完成 edit 在统一外框里保留通用 IN/OUT 分区`,
    );
    assert.ok(html.includes("&quot;old_string&quot;") && html.includes("edit interrupted"), `${status} 未完成 edit 保留原参数与错误`);
    assert.strictEqual(copyCount(html, zh.toolCopyInput), 1, `${status} 未完成 edit 可复制输入`);
    assert.strictEqual(copyCount(html, zh.toolCopyOutput), 1, `${status} 未完成 edit 可复制输出`);
  }
  const interruptedEdit = render(mutation("edit", "stopped", JSON.stringify({
    file_path: "a.ts", old_string: "old", new_string: "new",
  }), { output: "edit interrupted" }));
  assert.ok(
    interruptedEdit.includes("&quot;old_string&quot;") && interruptedEdit.includes("&quot;new_string&quot;"),
    "中断 edit 的完整参数同样回退展示",
  );
  assert.strictEqual(copyCount(interruptedEdit, zh.toolCopyInput), 1, "中断 edit 的完整参数可复制");
  assert.strictEqual(copyCount(interruptedEdit, zh.toolCopyOutput), 1, "中断 edit 的错误输出可复制");

  for (const name of ["edit", "apply_patch"] as const) {
    const input = name === "edit"
      ? JSON.stringify({ file_path: "a.ts", old_string: "old", new_string: "new" })
      : JSON.stringify({ input: "*** Begin Patch\n*** Add File: a.ts\n+new\n*** End Patch" });
    const html = render(mutation(name, "ok", input, { output: "Success. Updated the following files:" }));
    assert.ok(
      html.includes('class="row-body tool-detail"') && html.includes("tool-section io-section"),
      `成功且无 diff 的 ${name} 保留通用 IN/OUT`,
    );
    assert.ok(html.includes('io-label">输入') && html.includes('io-label">输出'), `成功且无 diff 的 ${name} 同时展示输入与输出`);
    assert.ok(
      name === "edit"
        ? html.includes("&quot;old_string&quot;") && html.includes("&quot;new_string&quot;")
        : html.includes("Begin Patch"),
      `成功且无 diff 的 ${name} 展示原参数`,
    );
    assert.ok(html.includes("Success. Updated the following files:"), `成功且无 diff 的 ${name} 展示成功回执`);
    assert.strictEqual(copyCount(html, zh.toolCopyInput), 1, `成功且无 diff 的 ${name} 保留输入复制`);
    assert.strictEqual(copyCount(html, zh.toolCopyOutput), 1, `成功且无 diff 的 ${name} 保留输出复制`);
    assert.ok(!html.includes("is-static"), `成功且无 diff 的 ${name} 有正文时显示可开合箭头`);
  }

  for (const name of ["edit", "apply_patch"] as const) {
    const input = name === "edit"
      ? JSON.stringify({ file_path: "a.ts", old_string: "PARAM_OLD", new_string: "PARAM_NEW" })
      : JSON.stringify({ input: "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch" });
    const html = render(mutation(name, "ok", input, {
      output: "Success. Updated the following files:",
      diff: [{ path: "a.ts", lines: [{ kind: "add", text: "final change" }], added: 1, removed: 0 }],
    }));
    assert.ok(html.includes("final change"), `有 diff 的 ${name} 由 diff 展示变更`);
    assert.ok(!html.includes("io-section") && !html.includes("io-label"), `有 diff 的 ${name} 隐藏通用 IN/OUT`);
    assert.ok(!html.includes("PARAM_OLD") && !html.includes("Begin Patch"), `有 diff 的 ${name} 不重复展示原参数`);
    assert.ok(!html.includes("Success. Updated the following files:"), `有 diff 的 ${name} 不重复展示成功回执`);
  }

  const invalidSuccess = render(mutation("write", "ok", invalidWrite, { output: "Wrote a.ts" }));
  assert.ok(!invalidSuccess.includes("write-preview"), "成功状态但参数无效的 write 不猜预览");
  assert.ok(
    invalidSuccess.includes('class="row-body tool-detail"') && invalidSuccess.includes("tool-section io-section") &&
      invalidSuccess.includes("&quot;content&quot;"),
    "成功状态但参数无效的 write 仍回退到既有参数展示",
  );
  assert.strictEqual(copyCount(invalidSuccess, zh.toolCopyInput), 1, "成功状态但参数无效的 write 仍可复制原参数");

  const preview = render(mutation("write", "ok", JSON.stringify({
    file_path: "a.ts", content: "fresh content",
  }), { output: "Wrote a.ts" }));
  assert.ok(preview.includes("write-preview") && preview.includes("fresh content"), "有效 write 预览照常显示");
  assert.ok(!preview.includes("&quot;content&quot;"), "有效 write 预览不再重复原始 JSON 参数");
  assert.strictEqual(copyCount(preview, zh.toolCopyInput), 0, "write 预览不为原始 JSON 参数再给一份输入复制");
  assert.ok(preview.includes("Wrote a.ts"), "write 的成功回执仍单独显示在输出区");

  const diffWrite = render(mutation("write", "ok", JSON.stringify({
    file_path: "a.ts", content: "raw preview",
  }), {
    output: "Wrote a.ts",
    diff: [{ path: "a.ts", lines: [{ kind: "add", text: "final diff" }], added: 1, removed: 0 }],
  }));
  assert.ok(
    diffWrite.includes("final diff") && !diffWrite.includes("raw preview") && !diffWrite.includes("write-preview"),
    "既有 diff 接管，不重复展示预览",
  );
  assert.ok(!diffWrite.includes("io-section") && !diffWrite.includes("Wrote a.ts"), "有效 diff 接管后不重复渲染成功回执");
}
console.log("toolRowRender: 文件修改行有 diff 时隐藏通用 IN/OUT，无 diff 与失败/中断/无效 write 保留参数、输出与复制 ✓");

// ---------- 3a-bis. 真实适配器链路：失败 / 中断 edit 的参数回退与结果 diff 优先 ----------
{
  const args = { file_path: "src/a.ts", old_string: "const before = 1;", new_string: "const after = 2;" };
  const call = (seq: number, callId: string, name: string, value: unknown) => ({
    type: "tool/call", seq, time: 1000 + seq * 10,
    data: { callId, name, arguments: JSON.stringify(value) },
  });
  const result = (seq: number, callId: string, text: string, options: { isError?: boolean; meta?: unknown } = {}) => ({
    type: "tool/result", seq, time: 1000 + seq * 10,
    data: {
      turn: 1, step: 1, ...(options.meta === undefined ? {} : { meta: options.meta }),
      message: {
        id: `m-${callId}`, role: "tool", toolCallId: callId, isError: options.isError === true,
        content: [{ type: "text", text }], source: { kind: "tool", callId },
      },
    },
  });
  const zh = dictionaryFor("zh");
  const copyCount = (html: string, title: string) => html.split(`title="${title}"`).length - 1;
  const rowBodies = (html: string) => (html.match(/class="row-body(?!-)/g) ?? []).length;
  const fallback = (tool: ToolCallView, label: string) => {
    assert.strictEqual(tool.diff, undefined, `${label}: 不保留参数推导 diff`);
    const html = render(tool);
    assert.ok(html.includes("&quot;old_string&quot;") && html.includes("&quot;new_string&quot;"), `${label}: 显示完整原参数`);
    assert.ok(html.includes("const before = 1;") && html.includes("const after = 2;"), `${label}: 参数值完整`);
    assert.ok(!html.includes("diff-hunk") && !html.includes("diff-lang"), `${label}: 不渲染参数 diff`);
    assert.strictEqual(rowBodies(html), 1, `${label}: 唯一阅读外框`);
    assert.strictEqual((html.match(/&quot;old_string&quot;/g) ?? []).length, 1, `${label}: 原参数只有一份正文`);
    assert.strictEqual(copyCount(html, zh.toolCopyInput), 1, `${label}: 一份输入局部复制`);
    return html;
  };

  // 失败：isError 结果没有 meta.diffs；迟到的完整 tool/call 也不能把推导 diff 挂回来。
  const failedId = "call-adapter-edit-failed";
  const failedEvents = [call(1, failedId, "edit", args), result(2, failedId, "Error: old_string not found", { isError: true })];
  const failed = toolFromAdapter(failedId, failedEvents);
  assert.strictEqual(failed.status, "error");
  const failedHtml = fallback(failed, "失败 edit");
  assert.ok(failedHtml.includes("Error: old_string not found"), "失败 edit 显示错误结果");
  assert.strictEqual(copyCount(failedHtml, zh.toolCopyOutput), 1, "失败 edit 一份输出局部复制");
  const lateFailed = toolFromAdapter(failedId, [...failedEvents, call(3, failedId, "edit", args)]);
  assert.strictEqual(lateFailed.status, "error", "迟到的 tool/call 不改回运行中");
  assert.strictEqual(lateFailed.diff, undefined, "迟到参数不重新挂上推导 diff");

  // 中断：turn/end abort 合成未结算调用，没有真实结果 diff。
  const stoppedId = "call-adapter-edit-interrupted";
  const stopped = toolFromAdapter(stoppedId, [
    { type: "turn/start", seq: 1, time: 1000, data: { turn: 1 } },
    call(2, stoppedId, "edit", args),
    { type: "turn/end", seq: 3, time: 1040, data: { turn: 1, reason: { kind: "aborted" } } },
  ]);
  assert.strictEqual(stopped.status, "stopped");
  const stoppedHtml = fallback(stopped, "中断 edit");
  assert.strictEqual(copyCount(stoppedHtml, zh.toolCopyOutput), 0, "合成中断无结果正文，不给空输出复制");

  // 真实结果 diff 始终优先：成功、失败都取 meta.diffs；失败同时保留错误正文。
  const metaArgs = { file_path: "src/a.ts", old_string: "PARAM_OLD", new_string: "PARAM_NEW" };
  const meta = { diffs: [{ path: "src/a.ts", oldText: "RESULT_OLD", newText: "RESULT_NEW" }] };
  const hasResultDiff = (tool: ToolCallView) =>
    tool.diff?.some((hunk) => hunk.lines.some((line) => line.text === "RESULT_NEW")) === true;
  for (const isError of [false, true]) {
    const callId = `call-adapter-edit-meta-${isError ? "failed" : "ok"}`;
    const events = [
      call(1, callId, "edit", metaArgs),
      result(2, callId, isError ? "Error: partially applied" : "Success. Updated the following files:", { isError, meta }),
    ];
    const settled = toolFromAdapter(callId, events);
    assert.strictEqual(settled.status, isError ? "error" : "ok");
    assert.ok(hasResultDiff(settled), `${isError ? "失败" : "成功"} edit 优先取结果 meta.diffs`);
    const html = render(settled);
    assert.ok(html.includes("RESULT_NEW") && !html.includes("PARAM_OLD") && !html.includes("&quot;old_string&quot;"), "真实结果 diff 接管正文，不回退参数");
    if (isError) {
      assert.ok(html.includes("Error: partially applied"), "失败 edit 的 diff 与错误同时显示");
      assert.strictEqual(copyCount(html, zh.toolCopyOutput), 1, "失败 edit 的 diff 与错误输出保留局部复制");
      assert.ok(hasResultDiff(toolFromAdapter(callId, [...events, call(3, callId, "edit", metaArgs)])), "迟到 tool/call 不覆盖真实结果 diff");
    }
  }

  // 成功与运行中的参数预览继续保留；write 与 apply_patch 行为不变。
  const runningId = "call-adapter-edit-running";
  const running = toolFromAdapter(runningId, [call(1, runningId, "edit", metaArgs)]);
  assert.strictEqual(running.status, "running");
  assert.ok(running.diff?.length, "运行中保留参数预览");
  const runningHtml = render(running);
  assert.ok(runningHtml.includes("PARAM_NEW") && !runningHtml.includes("&quot;old_string&quot;"), "运行中预览进入正文");
  const okId = "call-adapter-edit-ok";
  const ok = toolFromAdapter(okId, [call(1, okId, "edit", metaArgs), result(2, okId, "Success. Updated the following files:")]);
  assert.ok(ok.status === "ok" && (ok.diff?.length ?? 0) > 0 && render(ok).includes("PARAM_NEW"), "成功且无 meta.diffs 仍保留参数预览");

  const writeId = "call-adapter-write-failed";
  const failedWrite = toolFromAdapter(writeId, [
    call(1, writeId, "write", { file_path: "src/a.ts", content: "write body" }),
    result(2, writeId, "Error: write failed", { isError: true }),
  ]);
  assert.ok(failedWrite.status === "error" && (failedWrite.diff?.length ?? 0) > 0, "失败 write 的参数预览保持既有行为");
  assert.ok(render(failedWrite).includes("write body"), "失败 write 仍显示既有正文");

  const patchId = "call-adapter-patch-failed";
  const failedPatch = toolFromAdapter(patchId, [
    call(1, patchId, "apply_patch", { input: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch" }),
    result(2, patchId, "Error: patch failed", { isError: true }),
  ]);
  assert.ok(failedPatch.status === "error" && failedPatch.diff === undefined, "apply_patch 无参数推导 diff，行为不变");
  const patchHtml = render(failedPatch);
  assert.ok(patchHtml.includes("*** Begin Patch") && patchHtml.includes("Error: patch failed") && !patchHtml.includes("diff-hunk"), "失败 apply_patch 仍显示原参数与错误");
}
console.log("toolRowRender: 真实适配器下失败/中断 edit 回退原参数与错误，真实结果 diff、成功与运行中预览及 write/apply_patch 行为保持 ✓");

// ---------- 3b. 成功且无 diff、无目标列表的单文件 apply_patch：保留输入输出，展开有正文 ----------
{
  const singlePatch = (): ToolCallView => ({
    id: "call-single-patch",
    name: "apply_patch",
    title: "",
    detail: "src/only.ts",
    status: "ok",
    input: JSON.stringify({ input: "*** Begin Patch\n*** Add File: src/only.ts\n+one\n*** End Patch" }),
    output: "Success. Updated the following files:",
  });
  const withoutAction = render(singlePatch());
  assert.ok(
    withoutAction.includes("tool-section io-section") && withoutAction.includes("Success. Updated the following files:"),
    "无 diff 单文件补丁保留输入输出",
  );
  assert.ok(withoutAction.includes("Begin Patch") && withoutAction.includes("&quot;input&quot;"), "无 diff 单文件补丁展示原参数");
  assert.ok(!withoutAction.includes("is-static"), "有输入输出时保持可开合");
  const withAction = render(singlePatch(), undefined, "zh", () => undefined);
  assert.ok(withAction.includes("row-inspect") && withAction.includes("查看"), "有效查看动作随展开体渲染");
  assert.ok(
    withAction.includes("tool-section io-section") && withAction.includes("Success. Updated the following files:"),
    "有查看动作时同样保留输入输出",
  );
}
console.log("toolRowRender: 成功且无 diff 的单文件 apply_patch 保留输入输出并可开合，轨迹动作照常出现 ✓");

{
  const html = render({
    id: "call-code", name: "run_code", title: "", detail: "List files", status: "ok",
    input: JSON.stringify({ description: "List files", code: "return 42" }),
    card: { kind: "code", code: "return 42" }, output: "result: 42",
  });
  assert.match(html, /row-title">List files<\/span>/);
  assert.match(
    html,
    /class="row-body tool-detail"[\s\S]*class="tool-section code-block[\s\S]*源代码[\s\S]*return 42[\s\S]*class="tool-section io-section"[\s\S]*io-label">输出<\/span>[\s\S]*result: 42/,
    "源码段与输出段同处唯一外框，按分区先后排列",
  );
  assert.strictEqual(html.split("return 42").length, 2, "源码和输出各自可复制，输入不重复展示");
}

// ---------- 4. workflow：script（旧 code 兜底）走代码块，其余参数留在 IN ----------
{
  const workflow = (input: string, overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-workflow", name: "workflow", title: "", detail: "demo", status: "ok",
    input, output: 'workflow "demo" completed (1 agent).\nReturn value:\n{"ok":true}', ...overrides,
  });
  const current = render(workflow(JSON.stringify({ script: "const value = 1;", objective: "demo" })));
  assert.ok(current.includes("code-block"), "workflow 脚本用代码块");
  assert.ok(current.includes("const value = 1;"), "脚本原文进入正文");
  assert.ok(current.includes("objective"), "其余参数仍显示");
  assert.ok(!current.includes("&quot;script&quot;"), "脚本字段不在 IN JSON 里重复出现");

  const legacy = render(workflow(JSON.stringify({ code: "return 1;", task: "old" })));
  assert.ok(legacy.includes("return 1;") && legacy.includes("task"), "旧 code 字段兼容且其余参数不丢");

  const running = render(workflow('{"script":"const value', { status: "running", output: "" }));
  assert.ok(!running.includes("code-block"), "半截参数不提前把脚本当完整代码块");
}
console.log("toolRowRender: workflow script/code 代码块与其余参数共存、不重复 ✓");

// ---------- 4b. 节点阅读盒：整个工具行一个统一外框，框内每个内容段各是一个 section ----------
//
// 外框的视觉规则归 CSS；这里钉的是**产出的 DOM 结构**：工具卡 / 节点代码卡 /
// 通用 IN-OUT 都是同一个 `.row-body.tool-detail` 里的 `.tool-section`，内部不再
// 出现 `card-body` 之类的第二层框；同节点有多段内容（workflow 的脚本 + 其余参数）
// 也共用一个外框、靠分区横线隔开，滚动仍由各分区自己的 body 承担。
{
  const read = render({
    id: "call-read-frame", name: "read", title: "", detail: "a.ts", status: "ok",
    input: '{"file_path":"a.ts"}', filePath: "a.ts",
    card: {
      kind: "read", label: "a.ts", totalLines: 1, lang: "ts",
      lines: [{ number: 1, text: "const value = 1;" }],
    },
  });
  assert.match(
    read,
    /<div class="row-body tool-detail"><section class="tool-section tool-card is-read">/,
    "工具卡是唯一 .row-body.tool-detail 外框里的一个 section",
  );
  assert.ok(!read.includes('class="card-body"'), "不再用 .card-body 把外框让给内层卡片");
  assert.strictEqual((read.match(/class="row-body/g) ?? []).length, 1, "单卡节点只应有一个阅读框");

  const workflow = render({
    id: "call-workflow-frame", name: "workflow", title: "", detail: "demo", status: "ok",
    input: JSON.stringify({ script: "const value = 1;", objective: "demo" }),
    output: "workflow done",
  });
  assert.match(workflow, /<div class="row-body tool-detail">/, "workflow 只渲染一个统一外框");
  assert.match(workflow, /<section class="tool-section code-block/, "源码是统一外框里的一个分区");
  assert.ok(!workflow.includes('class="card-body"'), "节点代码卡也不再走 .card-body 让框");
  assert.strictEqual(
    (workflow.match(/class="row-body/g) ?? []).length,
    1,
    "代码与其余参数共用同一个外框，不再各画一层阅读框",
  );
  assert.strictEqual(
    (workflow.match(/<section class="tool-section/g) ?? []).length,
    3,
    "代码 / 输入 / 输出各是一个 section，滚动仍各自独立",
  );
}
console.log("toolRowRender: 节点内容各段套同一阅读框，工具卡/代码卡不套第二圈 ✓");

// ---------- 4c. 结果图：跟「输出」正文共用同一个阅读框，不单独开块 ----------
//
// 用户 2026-11-02 口径：读取图片节点此前把图放在输出框下方**另一个**带框的块里，
// 看起来像与这次调用并列的另一段内容。图是这次调用的输出，应直接接在「输出」正文
// 下方、共用同一个阅读框。任何回带 image 内容块的工具走同一条通用 IN/OUT 路径，
// 所以这里同时钉 read_image 与普通工具。
{
  const imageTool = (name: string, overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: `call-${name}`, name, title: "", detail: "D:\\pics\\shot.png", status: "ok",
    input: '{"file_path":"D:\\\\pics\\\\shot.png"}',
    output: "image/png image, 685x382 px, 15715 bytes",
    images: ["data:image/png;base64,QUJD"],
    ...overrides,
  });

  const rowBodies = (html: string) => (html.match(/class="row-body(?!-)/g) ?? []).length;

  for (const name of ["read_image", "browser_take_screenshot"]) {
    const html = render(imageTool(name));
    assert.strictEqual(
      rowBodies(html),
      1,
      `${name}: 结果图不再单独开一个阅读框（整节点只有一个输出框）`,
    );
    assert.match(html, /class="tool-section-body io-body is-media"/, `${name}: 含图的输出分区不吃文本段的限高`);
    assert.match(
      html,
      /<section class="tool-section io-section"><div class="tool-section-head io-head">[\s\S]*?<span class="tool-section-title io-label">输出<\/span>[\s\S]*?<div class="tool-section-body io-body is-media">[\s\S]*?image\/png image[\s\S]*?class="row-body-images"[\s\S]*?<img/,
      `${name}: 图必须排在「输出」正文之后、同一个 \`.io-section\` 的滚动正文里`,
    );
  }

  const imageOnly = render(imageTool("read_image", { output: "" }));
  assert.strictEqual(rowBodies(imageOnly), 1, "只有图、没有结果文本时也只有一个框");
  assert.ok(imageOnly.includes("输出"), "图片本身就是输出，仍给「输出」标题");
  assert.ok(imageOnly.includes("row-body-images"));

  const pending = render(imageTool("read_image", { images: [""] }));
  assert.ok(!pending.includes("row-body-images"), "字节未到的空图不占位");
  assert.ok(!pending.includes("io-body is-media"), "没有真实图片时不挂不限高档");
}
console.log("toolRowRender: 结果图接在输出正文下方、与输出共用阅读框 ✓");

// ---------- 5. inspect：只有明确工具 + 成功 + 整段 JSON 才挂 JSON 着色面 ----------
{
  const inspect = (name: string, output: string, overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: `call-${name}`, name, title: "", detail: "inspect", status: "ok",
    input: '{"query":"x"}', output, ...overrides,
  });
  const json = render(inspect("cordis_inspect_list", '{"providers":[{"id":"a"}]}'));
  assert.ok(json.includes("md-code-surface"), "inspect 成功且整段 JSON 时用共享 JSON 着色面");
  assert.ok(json.includes("providers"), "完整 OUT 原字符串仍显示（不拆字段）");

  const packageInspect = render(inspect("cordis_package_inspect", '{"packageId":"a","props":null}'));
  assert.ok(packageInspect.includes("md-code-surface"), "本地实际存在的 package inspect 也覆盖");
  assert.ok(packageInspect.includes("packageId"), "完整 OUT 原字符串仍显示");

  // IN 的完整参数本身也会挂 JSON 着色面，所以这些反例都按**数量**钉 OUT 没有第二面。
  const generic = render(inspect("custom_tool", '{"providers":[{"id":"a"}]}'));
  assert.strictEqual(
    (generic.match(/md-code-surface/g) ?? []).length,
    1,
    "其它工具的 JSON 形 OUT 不按 JSON 着色（只有 IN 那一面）",
  );

  const partial = render(inspect("cordis_inspect_query", '{"data":[1,2'));
  assert.strictEqual((partial.match(/md-code-surface/g) ?? []).length, 1, "半截 OUT 纯文回退（只有 IN 那一面）");

  const failed = render(inspect("cordis_inspect_self", '{"plugins":[]}', { status: "error", output: "boom" }));
  assert.strictEqual((failed.match(/md-code-surface/g) ?? []).length, 1, "错误 OUT 纯文回退（只有 IN 那一面）");

  // running 的同一段 OUT 先由原 span 纯文承载；切 ok 后仍是同一个 CodeText 宿主，
  // 只切换 lang/active，不能按 jsonOutput 条件替换成另一个组件（会卸载 TextNode）。
  const running = render(inspect("cordis_inspect_query", '{\n  "provider": "fix', { status: "running" }));
  assert.ok(running.includes("provider"), "running 的 OUT 原样显示");
  assert.ok(!running.includes("md-code-surface"), "running 不挂 JSON 面、不请求高亮");
  const sameOutput = '{\n  "provider": "fix"}';
  const settled = render(inspect("cordis_inspect_query", sameOutput, { status: "ok" }));
  assert.ok(settled.includes("md-code-surface"), "同 output 切 ok 后才挂 JSON 面");
  assert.ok(settled.includes("provider"), "OUT 承载文本不变");

  const rowsSource = readFileSync(join(process.cwd(), "src", "webview", "components", "Rows.tsx"), "utf8");
  assert.match(
    rowsSource,
    /\{showOutput \? \([\s\S]{0,600}?<CodeText[\s\S]{0,220}?lang=\{jsonOutput \? "json" : undefined\}[\s\S]{0,80}?active=\{jsonOutput\}/,
    "OUT 始终由同一个 CodeText 承载，JSON 资格只控 lang/active",
  );
  assert.doesNotMatch(
    rowsSource,
    /\{jsonOutput \? \(\s*<CodeText/,
    "不能用 jsonOutput 条件切换 OUT 宿主组件（选区会随 TextNode 卸载丢失）",
  );
}
console.log("toolRowRender: inspect JSON 只对明确工具与完整成功结果生效 ✓");

// ---------- 6. read 卡：共享着色面挂在完整窗口的正文上 ----------
{
  const read = render({
    id: "call-read", name: "read", title: "", detail: "a.ts", status: "ok",
    input: '{"file_path":"a.ts"}', filePath: "a.ts",
    card: {
      kind: "read", label: "a.ts", totalLines: 2, lang: "ts",
      lines: [{ number: 1, text: "/* multi" }, { number: 2, text: "line */" }],
    },
  });
  assert.ok(read.includes("md-code-surface"), "read 卡正文用共享着色面（窗口整段 tokenize 后切行）");
  assert.ok(read.includes("/* multi") && read.includes("line */"), "多行注释原文完整");

  // 旧记录 / 未映射扩展名可能没有 meta.lang：语言解析必须按横幅里的路径回退，
  // 否则整卡 0 token（缺 lang 的旧记录形态）。显式 text / plaintext 由 resolveLanguage 保持纯文。
  const noLang = render({
    id: "call-read-nolang", name: "read", title: "", detail: "Rows.tsx", status: "ok",
    input: '{"file_path":"Rows.tsx"}', filePath: "Rows.tsx",
    card: {
      kind: "read", label: "Rows.tsx", totalLines: 1,
      lines: [{ number: 1, text: 'import { x } from "y";' }],
    },
  });
  assert.ok(noLang.includes("import { x } from"), "缺 lang 时正文仍完整");
  const toolCardsSource = readFileSync(join(process.cwd(), "src", "webview", "components", "ToolCards.tsx"), "utf8");
  assert.match(
    toolCardsSource,
    /resolveLanguage\(card\.lang, card\.label\)/,
    "ReadCard 的语言解析必须带 meta.path（card.label）扩展名回退",
  );
}
console.log("toolRowRender: read 卡共享着色面、完整窗口正文与缺 lang 路径回退 ✓");

// ---------- 7. 状态接线：running 的 write/edit 明确传 streaming，不凭参数完整推 settled ----------
{
  const diffSource = readFileSync(join(process.cwd(), "src", "webview", "components", "Diff.tsx"), "utf8");
  assert.match(diffSource, /phase = "streaming"/, "DiffView 缺省不启高亮（调用方必须显式 settled）");
  assert.match(
    diffSource,
    /useCodeHighlight\(\{ code: sides\.oldText, lang, active, elementRef: rootRef \}\)/,
    "diff 两侧按 active 统一门控",
  );
  const writeBody = readFileSync(join(process.cwd(), "src", "webview", "components", "WriteBody.tsx"), "utf8");
  assert.match(writeBody, /phase=\{active \? "streaming" : "settled"\}/, "write/ edit 的 diff 由工具活性决定");
  assert.match(writeBody, /active=\{!active\}/, "write 原文预览只在水合后着色");
  assert.match(writeBody, /useSelectionFreeze\(ref, \{ preview, diff, layout \}\)/, "选区冻结仍绑定实际滚动区 ref");
  assert.match(writeBody, /bodyRef=\{ref\}/, "write 预览与 diff 的 ref 传给真正滚动的 section body");
  const rowsSource = readFileSync(join(process.cwd(), "src", "webview", "components", "Rows.tsx"), "utf8");
  assert.match(rowsSource, /phase=\{running \? "streaming" : "settled"\}/, "Rows 把 running 明确翻译成 streaming");
}
console.log("toolRowRender: 运行中 write/edit 保持纯文（phase/active 显式传入）✓");

// ---------- 8. 工具 IN：完整 JSON 对象 / 数组在结算后按 JSON 着色，宿主始终同一 CodeText ----------
{
  const tool = (input: string, overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-in-json", name: "custom_tool", title: "", detail: "demo", status: "ok",
    input, output: "", ...overrides,
  });
  const json = render(tool('{"key":"value","count":1}'));
  assert.match(json, /<span[^>]*class="io-text mono md-code-surface"/, "完整 JSON 对象 IN 挂共享着色面");
  assert.ok(json.includes("&quot;key&quot;"), "IN 仍显示完整参数");
  const array = render(tool("[true,1]"));
  assert.match(array, /class="io-text mono md-code-surface"/, "JSON 数组同样着色");
  const running = render(tool('{"key":"value"}', { status: "running" }));
  assert.ok(!running.includes("md-code-surface"), "运行中先纯文，结算后才着色");
  const half = render(tool('{"key":"val'));
  assert.ok(!half.includes("md-code-surface"), "半截 JSON 不着色");
  const scalar = render(tool('"just-text"'));
  assert.ok(!scalar.includes("md-code-surface"), "JSON 标量参数不着色");
  const nonJson = render(tool("not json"));
  assert.ok(!nonJson.includes("md-code-surface"), "非 JSON 参数保持原样纯文");
  // IN 从第一帧起就是 CodeText；资格变化只改 lang/active，不替换组件（选区不随宿主卸载丢失）。
  const rowsSource = readFileSync(join(process.cwd(), "src", "webview", "components", "Rows.tsx"), "utf8");
  assert.match(
    rowsSource,
    /<CodeText\s+className="io-text mono"\s+text=\{inputText\}\s+lang=\{jsonInput \? "json" : undefined\}\s+active=\{jsonInput\}/,
    "IN 始终由同一个 CodeText 承载，资格只控 lang/active",
  );
  assert.doesNotMatch(rowsSource, /\{jsonInput \? \(\s*<CodeText/, "不能按 JSON 资格切换 IN 宿主组件");
}
console.log("toolRowRender: IN 完整 JSON 结算后着色，半截/标量/运行中纯文且宿主稳定 ✓");

// 终端 null / 负数退出状态必须跨过视图类型边界，不能显示成成功或“退出码 null”。
for (const locale of ["zh", "en"] as const) {
  for (const exitCode of [null, -1073741819]) {
    const tool: ToolCallView = { id: "terminal", name: "pwsh", title: "", detail: "", status: "error", output: "partial output", exitCode };
    const label = exitCode === null ? dictionaryFor(locale).toolNoExitCode : dictionaryFor(locale).toolExitCode(exitCode);
    assert.ok(render(tool, undefined, locale).includes(label), `${locale} 通用工具行保留退出状态标签`);
    tool.card = { kind: "terminal", command: "exit", output: "partial output", exitCode };
    const card = render(tool, undefined, locale);
    assert.ok(card.includes(label), `${locale} 终端卡保留退出状态标签`);
    assert.ok(card.includes(dictionaryFor(locale).terminalFailed), `${locale} null / 负数不误报成功`);
  }
}

// ---------- 8b. 真实适配器链路：无 description 的一次性 shell 与超时转后台结果 ----------
{
  const call = (seq: number, callId: string, name: string, args: unknown) => ({
    type: "tool/call", seq, time: 1000 + seq * 10,
    data: { callId, name, arguments: JSON.stringify(args) },
  });
  const result = (seq: number, callId: string, text: string, meta?: unknown) => ({
    type: "tool/result", seq, time: 1000 + seq * 10,
    data: {
      turn: 1, step: 1, ...(meta === undefined ? {} : { meta }),
      message: {
        id: `m-${callId}`, role: "tool", toolCallId: callId, isError: false,
        content: [{ type: "text", text }], source: { kind: "tool", callId },
      },
    },
  });
  const zh = dictionaryFor("zh");
  const PROMOTED = "partial\n[still running after 120000ms; moved to background job bash-7]";

  for (const [name, cwd] of [["bash", "/work"], ["pwsh", "C:\\work"]] as const) {
    for (const [exitCode, output, status] of [
      [2, "boom\n[exit code: 2]", "error"],
      [0, "clean", "ok"],
    ] as const) {
      const callId = `call-one-shot-${name}-${exitCode}`;
      const tool = toolFromAdapter(callId, [
        call(1, callId, name, { command: "Get-ChildItem" }),
        result(2, callId, output, { cwd }),
      ]);
      assert.strictEqual(tool.status, status, `${name} 无 description 的一次性命令状态`);
      assert.strictEqual(tool.exitCode, exitCode, "适配器写入真实退出码");
      const card = tool.card;
      assert.ok(card && card.kind === "terminal", "适配器把无 description 的绝对 cwd 结果折成终端卡");
      assert.strictEqual(card.cwd, cwd);
      assert.strictEqual(card.output, exitCode === 2 ? "boom" : "clean");
      assert.strictEqual(card.exitCode, exitCode);
      const html = render(tool);
      assert.ok(html.includes("is-terminal"), `${name} 最终显示终端卡`);
      assert.ok(html.includes(exitCode === 2 ? zh.terminalFailed : zh.terminalDone), "状态标签与退出状态一致");
      assert.ok(html.includes(exitCode === 2 ? zh.toolExitCode(2) : "clean"), "非零退出码胶囊 / 输出");
      assert.ok(!html.includes("&quot;command&quot;"), "有终端卡就不再展示通用参数 JSON");
    }
  }

  // 没有绝对 meta.cwd 的 description-less 结果仍是持久 shell：不画终端卡
  {
    const callId = "call-persistent-shell";
    const tool = toolFromAdapter(callId, [
      call(1, callId, "pwsh", { command: "cd /tmp" }),
      result(2, callId, "ok", { cwd: "relative" }),
    ]);
    assert.strictEqual(tool.card, undefined, "相对 cwd 不给终端卡");
    const html = render(tool);
    assert.ok(!html.includes("is-terminal"), "持久 shell 走通用 IN/OUT");
    assert.ok(!html.includes(zh.terminalDone), "不显示已完成");
    assert.ok(html.includes("&quot;command&quot;"), "通用路径保留参数");
  }

  // 超时转后台：有 / 无 description、bash / pwsh 都不能写出推断的退出码或已完成卡
  for (const name of ["bash", "pwsh"]) {
    for (const described of [true, false]) {
      const args = described
        ? { command: "npm run dev", description: "Run dev server" }
        : { command: "npm run dev" };
      const callId = `call-promoted-${name}-${described ? "described" : "bare"}`;
      const tool = toolFromAdapter(callId, [
        call(1, callId, name, args),
        result(2, callId, PROMOTED, { cwd: "/work" }),
      ]);
      assert.strictEqual(tool.status, "ok", "转后台的结果不是工具错误（官方 data-state ok）");
      assert.strictEqual(tool.card, undefined, "超时转后台退回通用 IN/OUT");
      assert.strictEqual(tool.exitCode, undefined, "不得推断 exitCode 0");
      assert.strictEqual(tool.signal, undefined);
      assert.strictEqual(Object.hasOwn(tool, "exitCode"), false, "视图里不留下推断的 exitCode 字段");
      assert.strictEqual(Object.hasOwn(tool, "signal"), false);
      assert.ok(tool.output?.includes("[still running after 120000ms; moved to background job bash-7]"), "原始输出与标记保留");
      const html = render(tool);
      assert.ok(!html.includes("is-terminal"), "不画终端卡");
      assert.ok(!html.includes("tool-detail-exit"), "通用路径不显示退出状态");
      assert.ok(!html.includes(zh.terminalDone), "不显示已完成");
      assert.ok(html.includes("[still running after 120000ms; moved to background job bash-7]"), "通用输出展示仍在运行");
      assert.ok(html.includes("&quot;command&quot;"), "通用路径显示原始输入");
    }
  }

  // spill 预览同样不推断退出状态（适配器不写 exitCode，卡片仍退回通用）
  {
    const callId = "call-spill-shell";
    const text = "截断的正文\n\n(Some 12 bytes omitted. Full formatted result stored at: D:\\tmp\\x.txt. Read it with the read tool.)";
    const tool = toolFromAdapter(callId, [
      call(1, callId, "pwsh", { command: "ls", description: "List" }),
      result(2, callId, text, { cwd: "C:\\work" }),
    ]);
    assert.strictEqual(tool.card, undefined);
    assert.strictEqual(tool.exitCode, undefined, "spill 预览也不得推断 exitCode 0");
    assert.strictEqual(Object.hasOwn(tool, "exitCode"), false);
  }

  // 标记在输出中间：不降级，正常解析退出状态
  {
    const callId = "call-promoted-earlier-line";
    const tool = toolFromAdapter(callId, [
      call(1, callId, "pwsh", { command: "ls", description: "List" }),
      result(2, callId, `${PROMOTED}\nordinary output`, { cwd: "C:\\work" }),
    ]);
    assert.strictEqual(tool.card?.kind, "terminal", "只有行尾标记才降级");
    assert.strictEqual(tool.exitCode, 0);
    assert.ok(render(tool).includes(zh.terminalDone), "正常结束仍显示已完成");
  }
}
console.log("toolRowRender: 无 description 的绝对 cwd 一次性 shell / 超时转后台不推断退出状态 ✓");

// ---------- 9. 官方行头：leading 槽位、工具图标映射与专用卡容器 ----------
{
  const icons = await import("../src/webview/icons");
  const html = render({
    id: "call-official-row",
    name: "read",
    title: "",
    detail: "a.ts",
    status: "ok",
    input: '{"file_path":"a.ts"}',
    filePath: "a.ts",
  });
  assert.match(html, /class="row-leading"/, "行头用官方 DisclosureRow 的 leading 槽位");
  assert.doesNotMatch(html, /class="row-sep"/, "标题与摘要之间不画分隔点");
  assert.match(html, /class="row-detail is-text"/, "摘要照常显示");
  assert.match(html, /viewBox="0 0 16 16"/, "行首图标用官方 16px 视窗 SVG");
  assert.ok(html.indexOf('class="row-leading"') < html.indexOf('class="row-title"'), "leading 在标题之前");

  const rendered = (icon: unknown, props?: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(icon as never, props));
  const mapping: ReadonlyArray<readonly [string[], unknown]> = [
    [["bash", "pwsh"], icons.IconApiOutline],
    [["read", "read_image", "web_fetch", "document_render", "document_convert", "document_recalculate"], icons.IconBrowseOutline],
    [["grep", "glob", "session_search", "session_event_trace", "lsp"], icons.IconSearchOutline],
    [["write", "edit", "apply_patch"], icons.IconEditOutline],
    [["run_code", "cua_run_code"], icons.IconCodeOutline],
    [["web_search"], icons.IconGlobeOutline],
    [["todo_write", "team_task_create"], icons.IconChecklistOutline],
    [["present"], icons.IconDeliverDocOutline],
    [["timeline_tasks"], icons.IconTimelineOutline],
    [["ask_user_question"], icons.IconQuestionOutline],
    [["skill"], icons.IconSkillOutline],
    [["cordis_inspect", "cordis_inspect_list", "cordis_inspect_query", "cordis_inspect_self"], icons.IconCordisPluginOutline],
    [["schedule_create", "schedule_list"], icons.IconClockOutline],
    [["create_goal", "get_goal", "update_goal"], icons.IconGoalOutline],
    [["job_list", "job_output", "job_kill"], icons.IconTerminalOutline],
    [["terminal_open", "terminal_read"], icons.IconCodeOutline],
    [["subagent", "subagent_fork", "list_agents", "send_message", "wait_agent", "spawn_teammate"], icons.IconAgentsOutline],
    [["cordis_package_inspect", "cordis_runtime_inspect"], icons.IconBrowseOutline],
    [["unknown_tool", "cua"], icons.IconSparkleOutline],
  ];
  for (const [names, icon] of mapping) {
    const expected = rendered(icon, { size: 14 });
    for (const name of names) {
      assert.strictEqual(
        rendered(() => icons.toolRowIcon(name)),
        expected,
        `${name} 必须用官方指定的行首图标`,
      );
    }
  }
}

// 程序行头只统计直接子调用，清单仍按先序显示全部后代。
{
  const { subCallTitle } = await import("../src/webview/components/PtcProgram");
  const texts = dictionaryFor("zh");
  const closed = (tool: ToolCallView) => renderToStaticMarkup(createElement(TextsContext.Provider,
    { value: texts }, createElement(ToolRow, { tool, node: { ...openNode, open: false } })));
  const read = { name: "read", title: "", parentCallId: "root" };
  const program: ToolCallView = {
    id: "root", name: "run_code", title: "", status: "running",
    input: JSON.stringify({ description: "  Inspect sources\nsecond line" }),
    subCalls: [
      { ...read, id: "a", status: "error" },
      { ...read, id: "nested-error", parentCallId: "a", name: "grep", status: "error" },
      { ...read, id: "b", status: "ok" },
      { ...read, id: "c", status: "running", detail: "current.ts", startedAt: 50 },
      { ...read, id: "nested", parentCallId: "c", name: "grep", status: "running", startedAt: 100 },
    ],
  };
  const head = closed(program);
  assert.ok(head.includes(texts.ptcSummary("read", 3, 1)), "嵌套调用不改变活动、总数和失败数");
  assert.ok(head.includes(texts.ptcProgress(texts.toolRead, "current.ts", 2)), "最新动作和完成数仅取直接调用");
  assert.ok(head.includes(">Inspect sources<") && !head.includes("second line"));
  assert.strictEqual(subCallTitle(program, texts).action, "Inspect sources");
  // 让行头与过程组消费同一批候选，隔离两者刻意不同的后代筛选范围。
  const { summarizeProcess } = await import("../src/webview/turnProcess");
  for (const [first, second, expected] of [
    [0, undefined, "first.ts"], [NaN, 20, "second.ts"], [20, Infinity, "first.ts"],
    [10, 10, "second.ts"], [undefined, undefined, "second.ts"],
  ] as const) {
    const pair: ToolCallView = { ...program, subCalls: [
      { ...read, id: "one", status: "running", detail: "first.ts", startedAt: first },
      { ...read, id: "two", status: "pending", detail: "second.ts", startedAt: second },
    ] };
    assert.ok(closed(pair).includes(texts.ptcProgress(texts.toolRead, expected, 0)), `行头：${first}, ${second}`);
    const summary = summarizeProcess([{ kind: "tool", id: "tool:root", tool: pair }], false);
    assert.strictEqual(summary.runningDetail, expected, `过程组：${first}, ${second}`);
  }
  const opened = render(program);
  assert.ok(opened.includes(texts.ptcSummary("read", 3, 1)));
  assert.deepStrictEqual([...opened.matchAll(/data-ptc-subcall-id="([^"]+)"/g)].map(m => m[1]),
    ["a", "nested-error", "b", "c", "nested"]);
  const icon = renderToStaticMarkup(subCallTitle(program.subCalls![0], texts).icon);
  assert.ok(icon.includes("width:calc(13 * var(--dp))") && icon.includes("height:calc(13 * var(--dp))"));
  assert.ok(opened.includes(icon), "子调用图标由组件渲染为 13dp");

  // 专用标题和待办摘要共用派生；未知工具仅在独立行使用通用标题。
  const base = { id: "s", title: "", status: "ok" } as const;
  const agent = { ...base, name: "subagent", input: JSON.stringify({ description: "Review code\nmore" }) };
  const todo = { ...base, name: "todo_write", todo: { done: 2, total: 5, active: "Ship", extra: 1 } };
  for (const [tool, action, target] of [
    [agent, texts.toolTitleSubagent, "Review code"],
    [todo, texts.toolTodoTitle, `${texts.toolTodoProgress(2, 5)} · Ship`],
  ] as const) {
    const model = subCallTitle(tool, texts);
    assert.strictEqual(model.action, action);
    assert.strictEqual(model.target, target);
    const row = closed(tool);
    assert.ok(row.includes(action) && row.includes(target));
  }
  const custom = { ...base, name: "my_custom_tool", detail: "raw target" };
  assert.strictEqual(subCallTitle(custom, texts).action, custom.name);
  const generic = closed(custom);
  assert.ok(generic.includes(`>${texts.toolGeneric}<`) && generic.includes("my_custom_tool · raw target"));
}
console.log("toolRowRender: 程序行头按直接子调用统计，清单保留后代、图标尺寸与标题语义 ✓");


// ---------- 收起的工具行尾部缩略图预览 ----------
{
  const { toolRowPreviewImages, distinctToolRowPreviews } = await import("../src/webview/toolRowPreview");
  const closedNode = (tool: ToolCallView) => renderToStaticMarkup(createElement(TextsContext.Provider,
    { value: dictionaryFor("zh") }, createElement(ToolRow, { tool, node: { ...openNode, open: false } })));
  const A = "data:image/png;base64,QQ==";
  const B = "data:image/png;base64,Qg==";
  const C = "data:image/png;base64,Qw==";
  const D = "data:image/png;base64,RA==";
  const imageRow = (images: string[], overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-img", name: "read_image", title: "", detail: "pics/a.png", status: "ok",
      input: '{"file_path":"pics/a.png"}', output: "image/png image",
      images,
      card: { kind: "image", path: "pics/a.png", images: images.map((_, index) => ({ width: 1, height: 1, bytes: 1, name: "pic-" + (index + 1) + ".png" })) },
      ...overrides,
    });
  const webRow = (sources: unknown[], overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-web", name: "web_search", title: "", status: "ok",
    input: '{"queries":["cats"]}', output: "results",
    card: { kind: "web_search", sources: sources as never, truncated: false },
    ...overrides,
  });
  const sources = [
    { url: "https://page.example/a", title: "Page A", snippet: "s", image: { url: "https://img.example/full-a.png", thumbnailUrl: "https://img.example/thumb-a.png", alt: "A" } },
    { url: "https://page.example/b", title: "Page B", image: { url: "https://img.example/full-b.png", alt: "B" } },
    { url: "http://page.example/c", title: "Page C", image: { url: "https://img.example/full-c.png" } },
    { url: "https://page.example/d", title: "Page D" },
  ];
  const webPreviews = toolRowPreviewImages(webRow(sources));
  assert.deepStrictEqual(
    webPreviews.map((image) => image.src),
    ["https://img.example/thumb-a.png", "https://img.example/full-b.png", "https://img.example/full-c.png"],
    "web 预览走 shared/webImagePreviews：优先缩略图、否则原图，无图来源不占位",
  );
  assert.strictEqual(webPreviews[0]?.href, "https://page.example/a");
  assert.strictEqual(webPreviews[2]?.href, "http://page.example/c", "http 来源仍可作为链接");

  const row = imageRow([A, B, A, C, D]);
  assert.deepStrictEqual(
    toolRowPreviewImages(row).map((image) => image.src),
    [A, B, C, D],
    "同一张图（同地址）只出现一次，保持首次顺序",
  );
  assert.strictEqual(toolRowPreviewImages(imageRow([A, "", B])).length, 2, "字节未到的空图不占位");
  const sameAttachment = imageRow([A, B]);
  assert.ok(sameAttachment.card?.kind === "image");
  for (const ref of sameAttachment.card.images) ref.attachmentId = "sha256:same";
  assert.deepStrictEqual(toolRowPreviewImages(sameAttachment).map(image => [image.key, image.src]),
    [["sha256:same", A]], "同一附件即使显示地址不同，也只保留第一张");
  assert.deepStrictEqual(distinctToolRowPreviews([]), []);

  const html = closedNode(row);
  assert.match(
    html,
    /<div class="row-line"><button class="row-head[^"]*"[\s\S]*?<\/button><span class="row-accessory"><span class="tool-row-preview"/,
    "缩略图挂在切换按钮之外的行尾附件里",
  );
  assert.strictEqual((html.match(/class="trp-thumb"/g) ?? []).length, 3, "收起行最多画前三张");
  assert.ok(html.includes(">+1<") && html.includes(">+3<"), "宽布局 +N 与窄布局 +N 都在");
  assert.ok(html.includes("loading=\"lazy\"") && html.includes("decoding=\"async\""), "缩略图懒加载");
  assert.ok(html.includes("查看原图"), "本地缩略图给原图入口的无障碍文案");
  assert.ok(html.includes("pic-1.png"), "图片名进入 alt");
  assert.ok(!render(row).includes("tool-row-preview"), "展开后由正文图库接管，行尾不再重复预览");
  const failedRow: ToolCallView = {
    id: "call-img-fail", name: "read_image", title: "", detail: "pics/a.png", status: "error",
    input: '{"file_path":"pics/a.png"}', output: "boom", images: [A],
  };
  assert.ok(!closedNode(failedRow).includes("tool-row-preview"), "失败 / 中止行不画收起预览");

  const webHtml = closedNode(webRow(sources));
  assert.ok(/referrer[Pp]olicy="no-referrer"/.test(webHtml), "网络缩略图不带 Referer");
  assert.match(
    webHtml,
    /<a class="trp-thumb" data-remote="link" href="https:\/\/page\.example\/a" target="_blank" rel="noopener noreferrer"/,
    "有来源页的网络图是真实外链入口",
  );
  const { ToolRowPreview } = await import("../src/webview/components/ToolRowPreview");
  const bareRemote = renderToStaticMarkup(createElement(TextsContext.Provider, { value: dictionaryFor("zh") },
    createElement(ToolRowPreview, {
      images: [{ key: "https://img.example/no-page.png", src: "https://img.example/no-page.png", name: "No page", remote: true }],
    })));
  assert.match(
    bareRemote,
    /<span class="trp-thumb" data-remote="image" role="img"[^>]*tabindex="0"/,
    "没有来源页的网络图仍可键盘聚焦预览",
  );
  assert.match(bareRemote, /referrer[Pp]olicy="no-referrer"/, "无来源页的网络图也不带 Referer");

  const subImages = imageRow([A, B], { id: "sub-a", name: "read_image" });
  const subDup = imageRow([B], { id: "sub-b" });
  const nested = imageRow([C], { id: "sub-c", parentCallId: "sub-a" });
  const webSub = webRow(
    [{ url: "https://page.example/e", title: "Page E", image: { url: "https://img.example/full-e.png" } }],
    { id: "sub-d" },
  );
  const programRow = (subCalls: ToolCallView[], overrides: Partial<ToolCallView> = {}): ToolCallView => ({
    id: "call-program", name: "run_code", title: "", status: "running",
    input: '{"description":"Work"}', subCalls, ...overrides,
  });
  const program = programRow([subImages, subDup, nested, webSub]);
  assert.deepStrictEqual(
    toolRowPreviewImages(program).map((image) => image.src),
    [A, B, C, "https://img.example/full-e.png"],
    "程序行汇总全部子调用（含嵌套）的 read_image / web_search 图并去重",
  );
  const programHtml = closedNode(program);
  assert.strictEqual((programHtml.match(/class="trp-thumb"/g) ?? []).length, 3);
  assert.ok(programHtml.includes(">+1<"), "程序行宽布局 +1");
  assert.ok(!closedNode(programRow([subImages], { status: "error" })).includes("tool-row-preview"), "失败程序行不画预览");
  assert.ok(!closedNode(programRow([subImages], { status: "stopped" })).includes("tool-row-preview"), "中止程序行不画预览");
  assert.ok(!render(program).includes("tool-row-preview"), "展开的程序行不画尾部预览");

  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "toolDetails.css"), "utf8");
  assert.match(css, /@container \(max-width: calc\(460em \/ 13\)\) \{[\s\S]*?\.trp-item\[data-rest\],\s*\.trp-more\[data-layout='wide'\],\s*\.tool-row-preview\[data-first-missing\]\s*\{\s*display: none;/, "≤460dp 只保留第一张并隐藏宽计数");
  assert.match(css, /\.trp-more\[data-layout='narrow'\]\s*\{\s*display: inline;/, "≤460dp 显示窄计数");
  assert.match(css, /\.trp-card\s*\{[\s\S]*?position: fixed;/, "放大预览用固定定位卡片，不被行裁切");
  console.log("toolRowRender: 收起行缩略图汇总、去重、前三张与 ≤460dp 规则、https / no-referrer 来源 ✓");
}


// ---------- 收起行缩略图的点击 / 键盘 / 悬浮 / 失败 / 懒加载（离线 jsdom） ----------
{
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://preview.test.invalid/" });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.Event = dom.window.Event;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.FocusEvent = dom.window.FocusEvent;
  globals.MutationObserver = dom.window.MutationObserver;
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.acquireVsCodeApi = () => ({ postMessage() {}, setState() {} });
  // jsdom 没有布局：行头裁切检查（Range 量宽）与 ResizeObserver 补最小实现。
  (dom.window.Range.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => new dom.window.DOMRect();
  globals.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const preview = await import("../src/webview/imagePreview");
  const texts = dictionaryFor("zh");
  const A = "data:image/png;base64,QQ==";
  const B = "data:image/png;base64,Qg==";
  const C = "data:image/png;base64,Qw==";
  const D = "data:image/png;base64,RA==";
  const imageTool = (images: string[]): ToolCallView => ({
    id: "call-img", name: "read_image", title: "", detail: "pics/a.png", status: "ok",
    input: '{"file_path":"pics/a.png"}', output: "image/png image", images,
    card: {
      kind: "image", path: "pics/a.png",
      images: images.map((_, index) => ({ width: 1, height: 1, bytes: 1, name: "pic-" + (index + 1) + ".png" })),
    },
  });
  const webSources = [
    { url: "https://page.example/a", title: "Page A", image: { url: "https://img.example/full-a.png", thumbnailUrl: "https://img.example/thumb-a.png" } },
    { url: "https://page.example/b", title: "Page B", image: { url: "https://img.example/full-b.png" } },
  ];
  const webTool = (): ToolCallView => ({
    id: "call-web", name: "web_search", title: "", status: "ok",
    input: '{"queries":["cats"]}', output: "results",
    card: { kind: "web_search", sources: webSources as never, truncated: false },
  });
  const roots: Array<{ container: HTMLElement; root: ReturnType<typeof createRoot> }> = [];
  const mount = (tool: ToolCallView) => {
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const state = { toggles: 0 };
    const root = createRoot(container);
    roots.push({ container, root });
    act(() => {
      root.render(React.createElement(TextsContext.Provider, { value: texts }, React.createElement(ToolRow, {
        tool,
        node: { open: false, openedWhileActive: false, setOpen: () => { state.toggles += 1; } },
      })));
    });
    return { container, state };
  };
  const cleanup = () => {
    for (const { root, container } of roots.splice(0)) {
      act(() => { root.unmount(); });
      container.remove();
    }
    act(() => { preview.closeImagePreview(); });
  };
  try {
    {
      const view = mount(imageTool([A, B, C, D]));
      const thumbs = [...view.container.querySelectorAll<HTMLButtonElement>("button.trp-thumb")];
      assert.strictEqual(thumbs.length, 3, "最多三张");
      assert.ok(thumbs[0] && !thumbs[0].closest(".row-head"), "缩略图不在切换按钮里");
      act(() => { thumbs[0]!.click(); });
      assert.strictEqual(view.state.toggles, 0, "点缩略图不开合行");
      assert.strictEqual(preview.imagePreviewValue()?.src, A, "单击本地图打开原图浮层");
      act(() => { preview.closeImagePreview(); });
      const head = view.container.querySelector<HTMLButtonElement>(".row-head");
      assert.ok(head);
      act(() => { head!.click(); });
      assert.strictEqual(view.state.toggles, 1, "点行头仍然开合行");
      cleanup();
    }
    {
      const view = mount(webTool());
      const link = view.container.querySelector<HTMLAnchorElement>("a.trp-thumb");
      assert.ok(link);
      assert.strictEqual(link!.getAttribute("href"), "https://page.example/a");
      assert.strictEqual(link!.getAttribute("target"), "_blank");
      assert.strictEqual(link!.getAttribute("rel"), "noopener noreferrer");
      assert.ok(!link!.closest(".row-head"), "来源链接不在切换按钮里");
      assert.strictEqual(link!.querySelector("img")?.getAttribute("referrerpolicy"), "no-referrer");
      link!.addEventListener("click", (event) => event.preventDefault());
      act(() => { link!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });
      assert.strictEqual(view.state.toggles, 0, "点来源链接不开合行");
      act(() => { link!.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true })); });
      const card = dom.window.document.querySelector<HTMLElement>(".trp-card");
      assert.ok(card, "键盘聚焦显示放大预览");
      assert.strictEqual(card!.querySelector("img")?.getAttribute("referrerpolicy"), "no-referrer", "放大预览也不带 Referer");
      assert.ok(card!.textContent?.includes("Page A"), "预览卡片带图片名");
      act(() => { link!.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })); });
      assert.strictEqual(dom.window.document.querySelector(".trp-card"), null, "失焦关闭预览");
      cleanup();
    }
    {
      const view = mount(imageTool([A, B]));
      const thumb = view.container.querySelector<HTMLButtonElement>("button.trp-thumb");
      assert.ok(thumb);
      const second = view.container.querySelectorAll<HTMLButtonElement>("button.trp-thumb")[1]!;
      const focusSecond = () => second.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true }));
      const blurSecond = () => second.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
      const onlySecond = () => {
        assert.strictEqual(dom.window.document.querySelectorAll(".trp-card").length, 1, "指针不动、焦点换图时只允许一张预览");
        assert.strictEqual(dom.window.document.querySelector(".trp-caption")?.textContent, "pic-2.png");
      };
      const scheduled: Array<() => void> = [];
      const realSetTimeout = globals.setTimeout;
      const realClearTimeout = globals.clearTimeout;
      globals.setTimeout = ((fn: () => void) => { scheduled.push(fn); return scheduled.length; }) as unknown as typeof setTimeout;
      globals.clearTimeout = (() => {}) as typeof clearTimeout;
      try {
        act(() => { thumb!.dispatchEvent(new dom.window.MouseEvent("pointerover", { bubbles: true })); });
        assert.strictEqual(dom.window.document.querySelector(".trp-card"), null, "悬停不立刻弹出");
        assert.strictEqual(scheduled.length, 1, "悬停进入延时");
        act(() => { focusSecond(); });
        act(() => { for (const run of scheduled.splice(0)) run(); });
        onlySecond(); // 即使旧延时已经入队也不会抢回浮层。
        act(() => { blurSecond(); });
        act(() => { thumb!.dispatchEvent(new dom.window.MouseEvent("pointerover", { bubbles: true })); });
        act(() => { for (const run of scheduled.splice(0)) run(); });
      } finally {
        globals.setTimeout = realSetTimeout;
        globals.clearTimeout = realClearTimeout;
      }
      const card = dom.window.document.querySelector(".trp-card");
      assert.ok(card, "悬停 200ms 后显示放大预览");
      assert.ok(card!.textContent?.includes("pic-1.png"));
      act(() => { focusSecond(); });
      onlySecond();
      act(() => { thumb!.dispatchEvent(new dom.window.MouseEvent("pointerout", { bubbles: true })); });
      onlySecond();
      act(() => { blurSecond(); });
      act(() => { thumb!.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true })); });
      act(() => { thumb!.dispatchEvent(new dom.window.MouseEvent("pointerout", { bubbles: true })); });
      assert.strictEqual(dom.window.document.querySelector(".trp-card"), null, "移出关闭预览");
      act(() => { thumb!.dispatchEvent(new dom.window.FocusEvent("focusin", { bubbles: true })); });
      assert.ok(dom.window.document.querySelector(".trp-card"), "键盘聚焦也显示预览");
      act(() => { thumb!.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true })); });
      assert.strictEqual(dom.window.document.querySelector(".trp-card"), null, "失焦关闭预览");
      cleanup();
    }
    {
      const view = mount(webTool());
      const first = view.container.querySelector<HTMLAnchorElement>("a.trp-thumb");
      assert.ok(first);
      act(() => { first!.querySelector("img")!.dispatchEvent(new dom.window.Event("error")); });
      assert.strictEqual(view.container.querySelectorAll(".trp-thumb").length, 1, "失败的网图移出组");
      assert.strictEqual(view.container.querySelector("a.trp-thumb[href='https://page.example/a']"), null, "失败的网图不再保留入口");
      assert.strictEqual(view.container.querySelector("a.trp-thumb")?.getAttribute("href"), "https://page.example/b");
      assert.ok(view.container.querySelector(".tool-row-preview")?.hasAttribute("data-first-missing"), "首图失败标记让窄布局不再保留缩略图");
      cleanup();

      const local = mount(imageTool([A]));
      const img = local.container.querySelector(".trp-thumb img");
      assert.ok(img);
      act(() => { img!.dispatchEvent(new dom.window.Event("error")); });
      const retry = local.container.querySelector<HTMLButtonElement>("button.trp-thumb[data-failed]");
      assert.ok(retry, "本地图失败显示重试按钮");
      assert.strictEqual(retry!.getAttribute("title"), texts.imageLoadFailed);
      act(() => { retry!.click(); });
      assert.strictEqual(local.container.querySelector("button.trp-thumb[data-failed]"), null, "重试后回到图片");
      assert.ok(local.container.querySelector(".trp-thumb img"), "重试重新挂 img");
      cleanup();
    }
    {
      const observers: Array<{ callback: (entries: Array<{ isIntersecting: boolean }>) => void }> = [];
      class FakeIntersectionObserver {
        constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
          observers.push({ callback });
        }
        observe(): void {}
        disconnect(): void {}
      }
      globals.IntersectionObserver = FakeIntersectionObserver;
      try {
        const view = mount(imageTool([A]));
        assert.strictEqual(view.container.querySelector(".trp-thumb img"), null, "进入视口前不挂 img");
        assert.ok(view.container.querySelector(".trp-thumb[aria-busy]"), "占位带忙碌状态");
        act(() => {
          for (const observer of observers) observer.callback([{ isIntersecting: true }]);
        });
        assert.ok(view.container.querySelector(".trp-thumb img"), "进入视口后才挂 img");
        cleanup();
      } finally {
        delete globals.IntersectionObserver;
      }
    }
  } finally {
    cleanup();
    dom.window.close();
  }
  console.log("toolRowRender: 收起缩略图点击 / 键盘 / 悬浮 / 失败 / 懒加载（jsdom） ✓");
}

console.log("\ntoolRowRender: all assertions passed");
