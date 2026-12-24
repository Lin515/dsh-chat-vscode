/**
 * 工具详情（33 个 Details 节点 + `interrupt_agent` 兼容附加）的离线回归：
 * 1. 语言无关模型 `toolDetailsOf`：目标名单、成功/失败/运行/畸形/spill 回退边界、
 *    子代理回执与元数据、团队/后台任务/终端/目标/计划/检查/会话查询的真实文本形状；
 * 2. 界面 `ToolDetails` / `detailsHeading` 的中英渲染、Intl 日期/间隔/星期/频率、
 *    标题与摘要（含运行中）、空态、分组、状态、Markdown 与代码块；
 * 3. 样式文件只画 `.td-*` 内部卡片，不重复声明行壳的 `.row-body.tool-special` 去框。
 *
 * 纯离线：不启动 DSH、不发消息、不访问网络。运行：npm test（由主会话登记 entries）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCallView } from "../src/shared/chat";
import type { ToolCardFacts } from "../src/shared/toolCard";
import type { DetailArg, DetailKey, DetailsText, DetailsView } from "../src/shared/toolDetails";

// `bridge.ts` / Markdown 等模块在求值期可能需要最小 window；无头环境补上。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { DETAILS_TOOL_NAMES, isDetailsTool, toolDetailsOf } = await import("../src/shared/toolDetails");
const { ToolDetails, detailsHeading, detailText } = await import("../src/webview/components/ToolDetails");
const { LocaleContext, TextsContext, dictionaryFor } = await import("../src/webview/texts");

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

function facts(
  name: string,
  text: string,
  args: Record<string, unknown> = {},
  extra: Partial<ToolCardFacts> = {},
): ToolCardFacts {
  return {
    name,
    argsRaw: JSON.stringify(args),
    output: text,
    content: [{ type: "text", text }],
    isError: false,
    interrupted: false,
    settled: true,
    ...extra,
  };
}

function details(
  name: string,
  text: string,
  args: Record<string, unknown> = {},
  extra: Partial<ToolCardFacts> = {},
): DetailsView | undefined {
  return toolDetailsOf(facts(name, text, args, extra));
}

function renderView(view: DetailsView, locale: "zh" | "en"): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(ToolDetails, { view }),
    ),
  );
}

function renderWithLocale(view: DetailsView, locale: "zh" | "en", stateLocale: string): string {
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      { value: stateLocale },
      createElement(
        TextsContext.Provider,
        { value: dictionaryFor(locale) },
        createElement(ToolDetails, { view }),
      ),
    ),
  );
}

// ---------- 1. 目标名单 ----------

{
  const required = [
    "list_subagent_models", "subagent", "subagent_fork", "list_agents", "send_message",
    "session_send_message", "wait_agent", "spawn_teammate", "team_task_create", "team_task_get",
    "team_task_update", "team_task_list",
    "job_list", "job_output", "job_kill",
    "create_goal", "get_goal", "update_goal", "schedule_create", "schedule_list", "schedule_view",
    "schedule_edit",
    "cordis_inspect",
    "session_event_read", "session_event_search", "session_event_trace", "session_search", "session_trace",
    "terminal_open", "terminal_read", "terminal_list", "terminal_signal", "terminal_close",
  ];
  assert.strictEqual(required.length, 33);
  for (const name of required) assert.ok(isDetailsTool(name), `${name} 应在 Details 目标名单内`);
  assert.ok(isDetailsTool("interrupt_agent"), "interrupt_agent 作为官方兼容附加保留");
  for (const name of [
    "lsp", "cordis_inspect_list", "cordis_inspect_query", "cordis_inspect_self",
    "schedule_delete", "schedule_update", "bash", "todo_write", "terminal_send", "unknown",
  ]) {
    assert.ok(!DETAILS_TOOL_NAMES.has(name), `${name} 不得进入 Details 模型`);
    assert.strictEqual(detailsHeading({ id: "c", name, title: "", status: "ok" }, en), undefined);
  }
}

// ---------- 2. 33 个目标工具都有成功路径 ----------

{
  const goal = JSON.stringify({
    goal: {
      id: "g1", objective: "Ship compact tool cards", revision: 1,
      roundsStarted: 0, maxGoalRounds: 8, phase: "active",
    },
    activation: "disarmed",
  });
  const schedule = {
    id: "s1", title: "Review the build", scheduledAt: "2099-09-10T09:00:00.000Z",
    status: "active", kind: "every", everySeconds: 3600,
  };
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["list_subagent_models", "deepseek-chat — Fast\nunknown", { model: "deepseek-chat" }],
    ["subagent", "started subagent child-1", { description: "Review", prompt: "Do work" }],
    ["subagent_fork", "started subagent child-1", { description: "Fork", prompt: "Do work" }],
    ["list_agents", "lead [running] — root agent", {}],
    ["send_message", '{"status":"accepted"}', { agent: "reviewer", message: "hello" }],
    ["session_send_message", '{"message_id":"m-1"}', { session_id: "s-1", message: "hello" }],
    ["wait_agent", '{"timedOut":true}', {}],
    ["spawn_teammate", '{"member":{"id":"a1","status":"running"}}', { name: "A" }],
    ["team_task_create", '{"id":"t1","subject":"Review","status":"pending"}', {}],
    ["team_task_get", '{"id":"t1","subject":"Review"}', {}],
    ["team_task_update", '{"id":"t1","subject":"Review"}', {}],
    ["team_task_list", '{"tasks":[{"id":"t1","subject":"Review"}]}', {}],
    ["job_list", "j1 [bash] running — Build", {}],
    ["job_output", "hello\n[status: completed]", { job_id: "j1" }],
    ["job_kill", "requested cancellation of job j1", { job_id: "j1" }],
    ["create_goal", goal, {}],
    ["get_goal", goal, {}],
    ["update_goal", goal, {}],
    ["schedule_create", JSON.stringify(schedule), {}],
    ["schedule_list", JSON.stringify([schedule]), {}],
    ["schedule_view", JSON.stringify(schedule), {}],
    ["schedule_edit", '{"id":"task-1","deleted":true}', {}],
    ["cordis_inspect", '{"provider":"Service","method":"get","data":{"value":1}}', {}],
    ["session_event_read", 'Session s1 — Session one\nTarget event seq 2:\n```json\n{"seq":2,"time":2000,"type":"tool/call","data":{"name":"x"}}\n```\n', {}],
    ["session_event_search", "1. seq 2 | tool/call | current | 2026-01-01T00:00:00.000Z\n   Snippet: needle", {}],
    ["session_event_trace", "Session s1 — Session one\nCreated: 2026-01-01T00:00:00.000Z\nParent: none", {}],
    ["session_search", "1. Session s1 — Session one\n   Created: 2026-01-01T00:00:00.000Z\n   Snippet: needle", {}],
    ["session_trace", "Session s1 — Session one\nCreated: 2026-01-01T00:00:00.000Z\n\nAncestors (nearest first):\n- none (target is a root session)\n\nDescendants:\n- none", {}],
    ["terminal_open", "started terminal session pty-1 (shell) [type: shell]\nready", {}],
    ["terminal_read", "line\n[lines: 0-1 of 2]", { sessionId: "pty-1" }],
    ["terminal_list", "pty-1 [shell] running pid=4", {}],
    ["terminal_signal", "delivered SIGINT to foreground process group 12", { sessionId: "pty-1" }],
    ["terminal_close", "closed terminal session pty-1", { sessionId: "pty-1" }],
    ["interrupt_agent", '{"previousStatus":"running"}', { agent: "reviewer" }],
  ];
  for (const [name, text, args] of cases) {
    const view = details(name, text, args);
    assert.ok(view !== undefined, `${name} 的成功夹具应折出 DetailsView`);
    assert.ok(Array.isArray(view.items), `${name} 应有 items`);
  }
}

// ---------- 3. 回退边界 ----------

{
  const running = toolDetailsOf({ ...facts("list_agents", "lead [running] — root agent"), settled: false });
  assert.strictEqual(running, undefined, "运行中不产生详情");
  assert.strictEqual(details("list_agents", "lead [running] — root agent", {}, { isError: true }), undefined);
  assert.strictEqual(details("list_agents", "lead [running] — root agent", {}, { interrupted: true }), undefined);
  assert.strictEqual(details("list_agents", "reviewer running"), undefined, "不认识的文本行回退");
  assert.strictEqual(details("list_agents", "lead [running] — root agent", {}, { content: [] }), undefined, "非单文本块回退");
  assert.strictEqual(details("job_list", "bad", {}, { argsRaw: "{bad" }), undefined, "坏参数回退");
  assert.strictEqual(details("create_goal", "not-json"), undefined);
  assert.strictEqual(details("schedule_create", '{"id":"s","prompt":"x","kind":"at","scheduledAt":"invalid","state":"scheduled","deliveryMode":"session-local"}'), undefined);
  assert.strictEqual(details("team_task_list", '{"tasks":[],"nextCursor":"bad"}'), undefined);
  assert.strictEqual(details("cordis_inspect", "{}"), undefined);
  assert.strictEqual(details("session_search", "not a result"), undefined);
  assert.strictEqual(details("session_event_read", "not a result"), undefined);
  assert.strictEqual(details("terminal_read", "bad", { sessionId: "pty-1" }), undefined);
  assert.strictEqual(details("job_kill", "unexpected", { job_id: "j1" }), undefined);
  assert.strictEqual(details("terminal_close", "unexpected", { sessionId: "pty-1" }), undefined);
  assert.strictEqual(details("interrupt_agent", "unexpected", { agent_id: "a1" }), undefined);
  assert.strictEqual(details("lsp", "src/a.ts:2:3", { file_path: "src/main.ts", line: 2, character: 3, operation: "findReferences" }), undefined);
}

// ---------- 4. 子代理回执、元数据与历史回复 ----------

{
  const args = { description: "Review the changes", prompt: "Read the diff and report defects." };
  const metaBlock = facts("subagent", "Delegation accepted.", args, { meta: { kind: "activation", name: "reviewer" } });
  const view = toolDetailsOf(metaBlock);
  assert.ok(view);
  const item = view.items[0];
  assert.ok(item);
  assert.strictEqual(item.title?.kind, "message");
  assert.strictEqual(item.groups?.[0]?.label && detailText(item.groups[0].label, en, "en"), "Task");
  assert.deepStrictEqual(item.fields.map((f) => detailText(f.label, en, "en")), ["Agent task description", "Agent name"]);
  assert.deepStrictEqual(item.fields.map((f) => detailText(f.value, en, "en")), [args.description, "reviewer"]);
  assert.deepStrictEqual(toolDetailsOf({ ...metaBlock, content: [] }), view, "有效 activation meta 不依赖结果文本");
  assert.strictEqual(toolDetailsOf({ ...metaBlock, isError: true }), undefined);

  const zhView = toolDetailsOf(metaBlock);
  assert.ok(zhView);
  assert.deepStrictEqual(zhView.items[0]?.fields.map((f) => detailText(f.label, zh, "zh")), ["智能体任务描述", "智能体名称"]);

  for (const meta of [
    null, [], {}, { kind: "other", subagentId: "child-1" }, { kind: "activation" },
    { kind: "activation", subagentId: 1 }, { kind: "activation", subagentId: " " },
    { kind: "activation", subagentId: "child-1", name: 1 }, { kind: "activation", subagentId: "child-1", name: " " },
  ]) {
    assert.strictEqual(toolDetailsOf(facts("subagent", "started subagent child-1", {}, { meta })), undefined, `畸形 meta 回退: ${JSON.stringify(meta)}`);
  }

  const legacy = details("subagent", "started subagent child-1", { description: "Research", prompt: "Do work" });
  assert.ok(legacy);
  assert.deepStrictEqual(legacy.items[0]?.fields.map((f) => detailText(f.value, en, "en")), ["Research", "child-1"]);
  const jobReceipt = details("subagent", "started background subagent job job-1", { prompt: "Do work" });
  assert.ok(jobReceipt);
  assert.strictEqual(detailText(jobReceipt.items[0]?.fields[0]?.label ?? "", en, "en"), "Job ID");
  const reply = details("subagent", "A useful reply", { prompt: "Do work" });
  assert.ok(reply);
  assert.strictEqual(reply.items[0]?.markdown, "A useful reply");
  assert.strictEqual(detailText(reply.summary ?? "", en, "en"), "Agent response");
  const replyHtml = renderView(reply, "zh");
  assert.ok(replyHtml.includes("智能体回复") && replyHtml.includes("A useful reply"));
}

// ---------- 5. 智能体 / 团队 / 后台任务 / 终端列表 ----------

{
  const agents = details("list_agents", "lead [running] — root agent\nreviewer/checker [inactive] — Check tests\nold-id [unavailable]");
  assert.ok(agents);
  assert.strictEqual(detailText(agents.summary ?? "", en, "en"), "3 agents");
  assert.strictEqual(detailText(agents.summary ?? "", zh, "zh"), "3 个智能体");
  const first = agents.items[0];
  assert.ok(first);
  assert.strictEqual(detailText(first.title ?? "", en, "en"), "root agent");
  assert.strictEqual(detailText(first.subtitle ?? "", en, "en"), "lead");
  assert.strictEqual(detailText(first.badge?.label ?? "", en, "en"), "Running");
  assert.strictEqual(first.badge?.tone, "info");
  assert.strictEqual(agents.items[2]?.badge?.tone, "neutral");
  const historical = details("list_agents", "a1 [running] — Build\na2 [ready] parent=a1 depth=1 — Review\na3 [diagnostic: corrupt] parent=a1 depth=1", { scope: "descendants" });
  assert.ok(historical);
  assert.strictEqual(detailText(historical.items[1]?.subtitle ?? "", en, "en"), "a2");
  assert.strictEqual(detailText(historical.items[2]?.badge?.label ?? "", en, "en"), "diagnostic: corrupt");
  assert.strictEqual(historical.items[2]?.subtitle, undefined);

  const structured = details("list_agents", JSON.stringify([{ name: "lead", status: "running", description: "root agent" }, { name: "reviewer", status: "inactive" }]));
  assert.ok(structured);
  assert.strictEqual(detailText(structured.items[0]?.title ?? "", en, "en"), "root agent");
  assert.strictEqual(detailText(structured.items[0]?.subtitle ?? "", en, "en"), "lead");
  assert.strictEqual(detailText(structured.items[1]?.title ?? "", en, "en"), "reviewer");
  assert.strictEqual(detailText(structured.items[1]?.badge?.label ?? "", zh, "zh"), "未运行");

  const capacity = details("list_agents", "Subagent capacity: running=2, limit=8\nlead [running] — root agent\nreviewer/checker [inactive] — Check tests\nold-id [unavailable]");
  assert.deepStrictEqual(capacity, agents);
  const wrapped = details("list_agents", JSON.stringify({ running: 2, limit: 8, agents: [{ name: "lead", status: "running", description: "root agent" }, { name: "reviewer", status: "inactive" }] }));
  assert.deepStrictEqual(wrapped, structured);
  const emptyAgents = details("list_agents", "(no subagents)");
  assert.ok(emptyAgents);
  assert.strictEqual(emptyAgents.items.length, 0);
  assert.strictEqual(detailText(emptyAgents.empty ?? "", en, "en"), "No results");
  const unreadable = details("list_agents", JSON.stringify(["corrupt", "unsupported", "unavailable"].map((status) => ({ name: status, status }))));
  assert.ok(unreadable);
  assert.deepStrictEqual(unreadable.items.map((item) => detailText(item.badge?.label ?? "", en, "en")), ["Corrupt", "Unsupported", "Unavailable"]);
  assert.deepStrictEqual(unreadable.items.map((item) => detailText(item.badge?.label ?? "", zh, "zh")), ["已损坏", "不支持", "不可用"]);

  const jobs = details("job_list", "j1 [bash] running — Build");
  assert.ok(jobs);
  assert.strictEqual(jobs.items[0]?.subtitle, "j1");
  assert.strictEqual(detailText(jobs.items[0]?.fields[0]?.label ?? "", en, "en"), "Type");
  assert.strictEqual(jobs.items[0]?.fields[0]?.value, "bash");
  assert.strictEqual(details("job_list", "(no background jobs)")?.items.length, 0);

  const terminals = details("terminal_list", "pty-1 [shell] running pid=4\npty-2 (done) [shell] exited code=2 signal=null");
  assert.ok(terminals);
  assert.strictEqual(detailText(terminals.summary ?? "", en, "en"), "2 terminals");
  assert.strictEqual(detailText(terminals.items[0]?.title ?? "", en, "en"), "pty-1");
  assert.strictEqual(detailText(terminals.items[0]?.badge?.label ?? "", en, "en"), "Running");
  assert.strictEqual(detailText(terminals.items[1]?.title ?? "", en, "en"), "done");
  assert.strictEqual(detailText(terminals.items[1]?.subtitle ?? "", en, "en"), "pty-2");
  assert.strictEqual(terminals.items[1]?.badge?.tone, "neutral");
  assert.deepStrictEqual(terminals.items[1]?.fields.map((f) => detailText(f.label, en, "en")), ["Type", "Exit code"]);
  assert.strictEqual(details("terminal_list", "(no terminal sessions)")?.items.length, 0);
}

// ---------- 6. 团队任务 / 消息回执 / 等待 / 模型列表 / 后台任务 ----------

{
  const task = { id: "task-1", subject: "Review", owner: "reviewer/checker", status: "pending" };
  for (const tool of ["team_task_create", "team_task_get", "team_task_update"]) {
    const view = details(tool, JSON.stringify(task));
    assert.ok(view, `${tool} 应识别任务对象`);
    assert.strictEqual(detailText(view.summary ?? "", en, "en"), "Review");
    assert.ok(view.items[0]?.fields.some((f) => detailText(f.label, zh, "zh") === "负责人" && f.value === "reviewer/checker"));
  }
  const list = details("team_task_list", JSON.stringify({ tasks: [task], nextCursor: 3 }));
  assert.ok(list);
  assert.strictEqual(detailText(list.caption ?? "", en, "en"), "More tasks available; next cursor is 3");
  assert.strictEqual(detailText(list.summary ?? "", en, "en"), "1 team tasks");
  assert.strictEqual(detailText(list.items[0]?.fields.find((f) => detailText(f.label, en, "en") === "Owner")?.value ?? "", en, "en"), "reviewer/checker");
  const noOwner = details("team_task_get", '{"id":"task-1","subject":"Review","ownerId":"child-1"}');
  assert.ok(noOwner);
  assert.ok(noOwner.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Owner" && f.value === "child-1"));

  const sessionAccepted = details("session_send_message", '{"message_id":"message-accepted"}', { session_id: "session-review", message: "Review the change\nCheck the result." });
  assert.ok(sessionAccepted);
  assert.strictEqual(detailText(sessionAccepted.summary ?? "", en, "en"), "session-review · Accepted");
  assert.strictEqual(detailText(sessionAccepted.items[0]?.description ?? "", en, "en"), "Review the change\nCheck the result.");
  assert.strictEqual(detailText(sessionAccepted.items[0]?.badge?.label ?? "", zh, "zh"), "已接收");
  for (const malformed of ["null", "[]", "{}", '{"message_id":1}', '{"message_id":" "}']) {
    assert.strictEqual(details("session_send_message", malformed, { session_id: "s" }), undefined);
  }

  const queued = details("send_message", '{"status":"queued"}', { agent: "reviewer", message: "hello" });
  assert.ok(queued);
  assert.strictEqual(detailText(queued.items[0]?.badge?.label ?? "", en, "en"), "Queued");
  assert.strictEqual(queued.items[0]?.badge?.tone, "warning");
  const delivered = details("send_message", "message delivered to agent reviewer/checker", { agent: "reviewer/checker", message: "hello" });
  assert.ok(delivered);
  assert.strictEqual(detailText(delivered.summary ?? "", en, "en"), "reviewer/checker · Message delivered");
  const legacyTarget = details("send_message", "message delivered to agent reviewer", { agent_id: "reviewer", message: "hello" });
  assert.ok(legacyTarget);
  assert.strictEqual(detailText(legacyTarget.summary ?? "", en, "en"), "reviewer · Message delivered");

  const interrupted = details("interrupt_agent", '{"previousStatus":"running"}', { agent_id: "a1" });
  assert.ok(interrupted);
  assert.ok(interrupted.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Previous status" && detailText(f.value, en, "en") === "Running"));

  const waited = details("wait_agent", '{"timedOut":true}');
  assert.ok(waited);
  assert.strictEqual(detailText(waited.summary ?? "", en, "en"), "Wait timed out");
  assert.strictEqual(waited.expandedSummary, "");
  const noProgress = details("wait_agent", '{"timedOut":false,"noProgress":{"message":"No peer"}}');
  assert.ok(noProgress);
  assert.strictEqual(noProgress.items[0]?.description, "No peer");
  assert.strictEqual(detailText(noProgress.items[0]?.title ?? "", zh, "zh"), "没有正在运行的子智能体");

  const models = details("list_subagent_models", "deepseek-chat — Fast\nunknown", { model: "deepseek-chat" });
  assert.ok(models);
  assert.strictEqual(detailText(models.summary ?? "", en, "en"), "deepseek-chat");
  assert.strictEqual(models.items.length, 2);
  assert.strictEqual(models.items[0]?.description, "Fast");
  assert.strictEqual(models.items[1]?.description, "unknown");

  const killed = details("job_kill", "requested cancellation of job j1", { job_id: "j1", reason: "stop" });
  assert.ok(killed);
  assert.strictEqual(killed.items[0]?.description, "stop");
  assert.strictEqual(detailText(killed.items[0]?.badge?.label ?? "", en, "en"), "Cancellation requested");
  const already = details("job_kill", "job j1 had already finished completed", { job_id: "j1" });
  assert.ok(already);
  assert.strictEqual(detailText(already.items[0]?.badge?.label ?? "", en, "en"), "Already finished");

  const out = details("job_output", "hello\n[output truncated]\n[status: completed, exit code: 0]", { job_id: "j1" });
  assert.ok(out);
  assert.strictEqual(out.items[0]?.code?.text, "hello");
  assert.strictEqual(detailText(out.items[0]?.description ?? "", en, "en"), "exit code: 0 · Output truncated");
  assert.strictEqual(out.expandedSummary, "j1");
  const outOnly = details("job_output", "hello\n[status: completed]", { job_id: "j1" });
  assert.ok(outOnly);
  assert.strictEqual(outOnly.items[0]?.description, undefined);
}

// ---------- 7. 持久终端 ----------

{
  const opened = details("terminal_open", "started terminal session pty-1 (shell) [type: shell]\nready");
  assert.ok(opened);
  assert.strictEqual(opened.items[0]?.code?.text, "ready");
  assert.strictEqual(detailText(opened.items[0]?.title ?? "", en, "en"), "shell");
  assert.strictEqual(detailText(opened.items[0]?.subtitle ?? "", en, "en"), "pty-1");
  const unnamed = details("terminal_open", "started terminal session pty-2 [type: shell]\nready");
  assert.ok(unnamed);
  assert.strictEqual(detailText(unnamed.items[0]?.title ?? "", en, "en"), "pty-2");
  assert.strictEqual(unnamed.items[0]?.subtitle, undefined);

  const read = details("terminal_read", "line\n[lines: 0-1 of 2]\n[output truncated]", { sessionId: "pty-1" });
  assert.ok(read);
  assert.strictEqual(read.items[0]?.code?.text, "line");
  assert.strictEqual(detailText(read.items[0]?.subtitle ?? "", en, "en"), "Lines 0–1 of 2");
  assert.strictEqual(detailText(read.items[0]?.description ?? "", en, "en"), "Output truncated");

  const signal = details("terminal_signal", "delivered SIGINT to foreground process group 12", { sessionId: "pty-1" });
  assert.ok(signal);
  assert.ok(signal.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Process group" && f.value === "12"));
  assert.ok(signal.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Signal" && f.value === "SIGINT"));

  const closed = details("terminal_close", "closed terminal session pty-1", { sessionId: "pty-1" });
  assert.ok(closed);
  assert.strictEqual(detailText(closed.items[0]?.badge?.label ?? "", en, "en"), "Closed");
  const closing = details("terminal_close", "terminal session pty-1 was already closing", { sessionId: "pty-1" });
  assert.ok(closing);
  assert.strictEqual(detailText(closing.items[0]?.badge?.label ?? "", en, "en"), "Closing");
}

// ---------- 8. 目标与自动化任务 ----------

{
  const active = JSON.stringify({
    goal: { id: "g1", objective: "Ship compact tool cards", revision: 1, roundsStarted: 0, maxGoalRounds: 8, phase: "active" },
    activation: "disarmed",
  });
  const view = details("create_goal", active);
  assert.ok(view);
  assert.strictEqual(view.items[0]?.title, "Ship compact tool cards");
  assert.strictEqual(view.items[0]?.fields[0]?.value && detailText(view.items[0].fields[0].value, en, "en"), "Awaiting continuation");
  assert.strictEqual(view.items[0]?.fields[0]?.value && detailText(view.items[0].fields[0].value, zh, "zh"), "等待继续");
  assert.strictEqual(view.items[0]?.fields[1]?.value, "0 / 8");
  const htmlEn = renderView(view, "en");
  assert.ok(htmlEn.includes("Awaiting continuation") && htmlEn.includes("Rounds") && htmlEn.includes("0 / 8"));
  const htmlZh = renderView(view, "zh");
  assert.ok(htmlZh.includes("等待继续") && htmlZh.includes("执行轮次"));

  const blocked = JSON.stringify({
    goal: { id: "g2", objective: "Blocked task", revision: 2, roundsStarted: 3, maxGoalRounds: 5, phase: "blocked", blockedReason: { code: "WAIT", message: "Waiting for input" } },
    activation: "armed",
  });
  const blockedView = details("update_goal", blocked);
  assert.ok(blockedView);
  assert.strictEqual(blockedView.items[0]?.fields[2]?.value, "Waiting for input");
  assert.strictEqual(blockedView.items[0]?.fields[0]?.value && detailText(blockedView.items[0].fields[0].value, en, "en"), "Blocked");
  assert.strictEqual(blockedView.items[0]?.fields[2]?.label && detailText(blockedView.items[0].fields[2].label, en, "en"), "Blocker");
  const nullGoal = details("get_goal", '{"goal":null,"activation":"armed"}');
  assert.ok(nullGoal);
  assert.strictEqual(nullGoal.items.length, 0);
  assert.strictEqual(detailText(nullGoal.empty ?? "", en, "en"), "No goal");
  assert.strictEqual(details("get_goal", '{"goal":{"id":"g","objective":"x","revision":1,"roundsStarted":0,"maxGoalRounds":1,"phase":"weird"},"activation":"armed"}'), undefined);

  const scheduledAt = "2099-09-10T09:00:00.000Z";
  const schedule = {
    id: "schedule-1", title: "Review the build", scheduledAt, status: "active", kind: "every", everySeconds: 3600,
  };
  const scheduleView = details("schedule_create", JSON.stringify(schedule));
  assert.ok(scheduleView);
  const fields = scheduleView.items[0]?.fields ?? [];
  assert.deepStrictEqual(fields.map((f) => detailText(f.label, en, "en")), ["Scheduled for", "Repeat", "Status"]);
  assert.deepStrictEqual(fields[0]?.value, { kind: "date", value: scheduledAt, style: "scheduled" });
  assert.deepStrictEqual(fields[1]?.value, { kind: "frequency", frequency: { kind: "every", seconds: 3600 } });
  assert.strictEqual(fields[2]?.value && detailText(fields[2].value, en, "en"), "Enabled");
  const expectedDate = new Intl.DateTimeFormat("en", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  }).format(new Date(scheduledAt));
  const schedHtml = renderView(scheduleView, "en");
  assert.ok(schedHtml.includes("Scheduled for") && schedHtml.includes("Every 1 h") && schedHtml.includes("Enabled"));
  assert.ok(schedHtml.includes(expectedDate), `计划时间应由 Intl 在界面格式化：${expectedDate}`);
  assert.ok(!schedHtml.includes(scheduledAt), "宿主不预格式化日期，界面不应显示原 ISO");
  const schedZh = renderView(scheduleView, "zh");
  assert.ok(schedZh.includes("计划时间") && schedZh.includes("每 1 小时") && schedZh.includes("已开启"));

  const daily = details("schedule_view", JSON.stringify({ ...schedule, kind: "daily", time: "09:00:00.000", timeZone: "Asia/Shanghai" }));
  assert.ok(daily);
  assert.strictEqual(daily.items[0]?.fields[1]?.value && detailText(daily.items[0].fields[1].value, en, "en"), "Every day at 09:00 (Asia/Shanghai)");
  const weekly = details("schedule_view", JSON.stringify({ ...schedule, kind: "weekly", time: "09:30", timeZone: "UTC", weekdays: [1, 3, 5] }));
  assert.ok(weekly);
  assert.strictEqual(weekly.items[0]?.fields[1]?.value && detailText(weekly.items[0].fields[1].value, en, "en"), "Weekly on Mon, Wed, Fri at 09:30 (UTC)");
  assert.strictEqual(weekly.items[0]?.fields[1]?.value && detailText(weekly.items[0].fields[1].value, zh, "zh"), "每周 周一、周三、周五 09:30（UTC）");
  const cron = details("schedule_view", JSON.stringify({ ...schedule, kind: "cron", expression: "0 9 * * *", timeZone: "UTC" }));
  assert.ok(cron);
  assert.strictEqual(cron.items[0]?.fields[1]?.value && detailText(cron.items[0].fields[1].value, en, "en"), "Cron 0 9 * * * (UTC)");
  const rrule = details("schedule_view", JSON.stringify({ ...schedule, kind: "rrule", rrule: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY" }));
  assert.ok(rrule);
  assert.strictEqual(rrule.items[0]?.fields[1]?.value && detailText(rrule.items[0].fields[1].value, en, "en"), "Custom");
  assert.strictEqual(details("schedule_view", JSON.stringify({ ...schedule, kind: "rrule", rrule: "bad" })), undefined);
  assert.strictEqual(details("schedule_view", JSON.stringify({ ...schedule, kind: "weekly", weekdays: [0], time: "09:00", timeZone: "UTC" })), undefined);
  assert.strictEqual(details("schedule_view", JSON.stringify({ ...schedule, scheduledAt: "2099-09-10T09:00:00+08:00" })), undefined, "非规范 ISO 回退");

  const legacySchedule = details("schedule_view", JSON.stringify({ id: "s2", prompt: "Legacy prompt", kind: "at", scheduledAt, state: "scheduled", deliveryMode: "session-local" }));
  assert.ok(legacySchedule);
  assert.strictEqual(legacySchedule.items[0]?.title, "Legacy prompt");
  assert.strictEqual(legacySchedule.items[0]?.fields[2]?.value && detailText(legacySchedule.items[0].fields[2].value, en, "en"), "Scheduled");
  const overdue = details("schedule_view", JSON.stringify({ id: "s3", prompt: "Legacy overdue", kind: "after", afterSeconds: 60, scheduledAt, state: "overdue", deliveryMode: "host" }));
  assert.ok(overdue);
  assert.strictEqual(overdue.items[0]?.fields[2]?.value && detailText(overdue.items[0].fields[2].value, zh, "zh"), "已到期，等待会话恢复");

  const list = details("schedule_list", JSON.stringify([schedule]));
  assert.ok(list);
  assert.strictEqual(detailText(list.summary ?? "", en, "en"), "1 automation tasks");
  assert.strictEqual(list.items.length, 1);
  const listWrapped = details("schedule_list", JSON.stringify({ items: [schedule] }));
  assert.deepStrictEqual(listWrapped, list);
  const empty = details("schedule_list", "[]");
  assert.ok(empty);
  assert.strictEqual(empty.items.length, 0);
  assert.strictEqual(detailText(empty.empty ?? "", en, "en"), "No automation tasks");
  assert.strictEqual(details("schedule_list", "not-json"), undefined);

  const deleted = details("schedule_edit", '{"id":"details-task","deleted":true}');
  assert.ok(deleted);
  assert.strictEqual(deleted.items[0]?.title, "details-task");
  assert.strictEqual(deleted.items[0]?.fields[0]?.value && detailText(deleted.items[0].fields[0].value, en, "en"), "Deleted");
  const paused = details("schedule_edit", JSON.stringify({ ...schedule, status: "paused" }));
  assert.ok(paused);
  assert.strictEqual(paused.items[0]?.fields[2]?.value && detailText(paused.items[0].fields[2].value, en, "en"), "Paused");
  assert.strictEqual(details("schedule_delete", JSON.stringify({ ...schedule, deleted: true })), undefined, "schedule_delete 不在目标名单");
}

// ---------- 9. Cordis 检查与会话查询 ----------

{
  const providers = details("cordis_inspect", '{"providers":[{"name":"Service","status":"ready"}]}');
  assert.ok(providers);
  assert.strictEqual(detailText(providers.summary ?? "", en, "en"), "1 inspect providers");
  assert.strictEqual(providers.items[0]?.badge?.label && detailText(providers.items[0].badge.label, en, "en"), "Ready");
  const query = details("cordis_inspect", '{"provider":"Service","method":"get","data":{"value":1}}');
  assert.ok(query);
  assert.strictEqual(detailText(query.summary ?? "", en, "en"), "Service.get");
  assert.strictEqual(query.caption && detailText(query.caption, en, "en"), "Recorded result");
  assert.ok(details("cordis_inspect", '{"mode":"host","value":1}', { pluginId: "plugin-1" }) === undefined, "旧 self 形状不猜");

  const inspection = details("cordis_inspect", JSON.stringify({
    provider: "Service", method: "get",
    data: { name: "Service", description: "Inspect Services", status: "running", inputSchema: { type: "object" }, nested: { value: 1 }, empty: [], owner: "client-ui-tool" },
  }));
  assert.ok(inspection);
  const item = inspection.items[0];
  assert.ok(item);
  assert.strictEqual(detailText(item.title ?? "", en, "en"), "Service");
  assert.strictEqual(item.description, "Inspect Services");
  assert.strictEqual(detailText(item.badge?.label ?? "", en, "en"), "Running");
  const ownerField = item.fields.find((f) => detailText(f.label, en, "en") === "owner");
  assert.strictEqual(ownerField?.value, "client-ui-tool", "提供方自带 owner 字段不翻译");
  assert.ok(item.groups?.some((g) => detailText(g.label, en, "en") === "Input schema"));
  assert.ok(item.groups?.some((g) => detailText(g.label, en, "en") === "nested"));
  const nestedHtml = renderView(inspection, "en");
  assert.ok(nestedHtml.includes('<details class="td-group"') && nestedHtml.includes("Input schema"));

  const many = details("cordis_inspect", JSON.stringify({ provider: "P", method: "m", data: Array.from({ length: 41 }, (_, i) => ({ id: String(i) })) }));
  assert.ok(many);
  assert.ok(many.items.length >= 41);
  assert.ok(many.items.some((i) => i.description && detailText(i.description, en, "en").includes("1 more items available in Inspect")));

  const sessionSearch = details("session_search", "1. Session s1 — Session one\n   Created: 2026-01-01T00:00:00.000Z\n   Snippet: needle");
  assert.ok(sessionSearch);
  assert.strictEqual(detailText(sessionSearch.items[0]?.title ?? "", en, "en"), "Session one");
  assert.strictEqual(detailText(sessionSearch.items[0]?.subtitle ?? "", en, "en"), "s1");
  assert.strictEqual(detailText(sessionSearch.items[0]?.description ?? "", en, "en"), "needle");
  assert.strictEqual(detailText(sessionSearch.items[0]?.fields[0]?.label ?? "", en, "en"), "Time");
  assert.strictEqual(sessionSearch.items[0]?.fields[0]?.value?.kind, "date");
  assert.strictEqual(detailText(sessionSearch.summary ?? "", en, "en"), "1 matches");

  const emptySearch = details("session_search", "No prior session matches found.");
  assert.ok(emptySearch);
  assert.strictEqual(emptySearch.items.length, 0);
  assert.strictEqual(detailText(emptySearch.summary ?? "", en, "en"), "0 matches");
  const emptyEventSearch = details("session_event_search", "Session s1 — Session one\n\nNo prior event matches found.");
  assert.ok(emptyEventSearch);
  assert.strictEqual(emptyEventSearch.items.length, 0);

  const eventSearch = details("session_event_search", "1. seq 2 | tool/call | current | 2026-01-01T00:00:00.000Z\n   Snippet: needle");
  assert.ok(eventSearch);
  assert.strictEqual(detailText(eventSearch.items[0]?.title ?? "", en, "en"), "needle");
  assert.strictEqual(detailText(eventSearch.items[0]?.subtitle ?? "", en, "en"), "tool/call · #2");
  assert.ok(eventSearch.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Record status" && f.value === "current"));

  const capped = details("session_search", "1. Session s1 — Session one\n   Snippet: needle\n\nResult cap reached.");
  assert.ok(capped);
  assert.strictEqual(detailText(capped.caption ?? "", en, "en"), "Result limit reached; narrow the search for more");

  const eventRead = details("session_event_read", 'Session s1 — Session one\nTarget event seq 2:\n```json\n{"seq":2,"time":2000,"type":"tool/call","data":{"name":"x"}}\n```\nSurrounding:\nseq 1 | user/message');
  assert.ok(eventRead);
  assert.strictEqual(detailText(eventRead.items[0]?.title ?? "", en, "en"), "tool/call");
  assert.strictEqual(detailText(eventRead.items[0]?.subtitle ?? "", en, "en"), "Session one · s1");
  assert.ok(eventRead.items.some((i) => i.fields.some((f) => detailText(f.label, en, "en") === "Event sequence" && f.value === "2")));
  assert.ok(eventRead.items.some((i) => i.groups?.some((g) => detailText(g.label, en, "en") === "Surrounding events")));

  const sessionTrace = details("session_trace", "Session s1 — Session one\nCreated: 2026-01-01T00:00:00.000Z\n\nAncestors (nearest first):\n- none (target is a root session)\n\nDescendants:\n- s2 — Child | 1970-01-01T00:00:01.000Z | live, persisted\n  s3 — Grandchild | 1970-01-01T00:00:01.000Z | live, persisted");
  assert.ok(sessionTrace);
  assert.strictEqual(sessionTrace.items.length, 3);
  assert.strictEqual(detailText(sessionTrace.items[2]?.title ?? "", en, "en"), "Descendant sessions");
  assert.strictEqual(sessionTrace.items[2]?.lines?.length, 2);
  assert.strictEqual(sessionTrace.items[2]?.lines?.[0], "s2 — Child | 1970-01-01T00:00:01.000Z | live, persisted");
  assert.strictEqual(sessionTrace.items[2]?.lines?.[1], "  s3 — Grandchild | 1970-01-01T00:00:01.000Z | live, persisted");
  assert.strictEqual(sessionTrace.items[1]?.description && detailText(sessionTrace.items[1].description, en, "en"), "None");

  const eventTrace = details("session_event_trace", "Session s1 — Session one\nCreated: 1970-01-01T00:00:00.000Z\nParent: none\nBest match: seq 1");
  assert.ok(eventTrace);
  assert.strictEqual(detailText(eventTrace.items[0]?.title ?? "", en, "en"), "Session one");
  assert.ok(eventTrace.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Best match" && f.value === "seq 1"));
  assert.ok(eventTrace.items[0]?.fields.some((f) => detailText(f.label, en, "en") === "Parent" && detailText(f.value, en, "en") === "None"));

  assert.strictEqual(details("session_search", "1. Session — title"), undefined);
  assert.strictEqual(details("session_event_search", "1. seq bad | tool/call | current | 2026-01-01T00:00:00.000Z"), undefined);
  assert.strictEqual(details("session_event_read", 'Session s1 — title\nTarget event seq 1:\n```json\n{"type":"x"}\n```'), undefined);
}

// ---------- 10. 日期本地化与无效 locale 回退 ----------

{
  const scheduled = { kind: "date" as const, value: "2026-09-10T09:00:00.000Z", style: "scheduled" as const };
  assert.strictEqual(detailText(scheduled, en, "en_US"), "2026-09-10T09:00:00.000Z", "无效 locale 回退到记录值");
  assert.strictEqual(detailText({ kind: "date", value: "invalid", style: "medium" }, en, "en"), "invalid");
  assert.strictEqual(detailText({ kind: "interval", seconds: 90 }, en, "en"), "90 s");
  assert.strictEqual(detailText({ kind: "interval", seconds: 7200 }, en, "en"), "2 h");
  assert.strictEqual(detailText({ kind: "interval", seconds: 172800 }, en, "en"), "2 d");
  assert.strictEqual(detailText({ kind: "interval", seconds: 120 }, zh, "zh"), "2 分钟");
  assert.strictEqual(detailText({ kind: "weekdays", days: [1, 7] }, en, "en"), "Mon, Sun");
  assert.strictEqual(detailText({ kind: "goalState", phase: "active", activation: "armed" }, en, "en"), "Active");
  assert.strictEqual(detailText({ kind: "goalState", phase: "active", activation: "disarmed" }, en, "en"), "Awaiting continuation");
  assert.strictEqual(detailText({ kind: "status", status: "completed" }, zh, "zh"), "已完成");
  assert.strictEqual(detailText({ kind: "status", status: "unknown-status" }, en, "en"), "unknown-status");
}

// ---------- 10b. 带参数消息、无效星期与未知键的本地化兜底 ----------

{
  const parameterized: Array<[DetailKey, DetailArg[], string, string]> = [
    ["detailDays", [2], "2 d", "2 天"],
    ["detailHours", [2], "2 h", "2 小时"],
    ["detailMinutes", [2], "2 min", "2 分钟"],
    ["detailSeconds", [2], "2 s", "2 秒"],
    ["detailScheduleEvery", ["2 h"], "Every 2 h", "每 2 h"],
    ["detailScheduleCount", [2], "2 automation tasks", "2 个自动化任务"],
    ["detailScheduleDaily", ["09:00", "UTC"], "Every day at 09:00 (UTC)", "每天 09:00（UTC）"],
    ["detailScheduleWeekly", ["Mon", "09:00", "UTC"], "Weekly on Mon at 09:00 (UTC)", "每周 Mon 09:00（UTC）"],
    ["detailScheduleCron", ["0 9 * * *", "UTC"], "Cron 0 9 * * * (UTC)", "Cron 0 9 * * *（UTC）"],
    ["detailMoreInInspect", [2], "2 more items available in Inspect", "另有 2 项，可在「查看」中读取"],
    ["detailAgentsCount", [2], "2 agents", "2 个智能体"],
    ["detailJobsCount", [2], "2 background jobs", "2 个后台任务"],
    ["detailTerminalsCount", [2], "2 terminals", "2 个终端"],
    ["detailTasksCount", [2], "2 team tasks", "2 个团队任务"],
    ["detailTasksNextPage", ["cursor-2"], "More tasks available; next cursor is cursor-2", "后面还有任务；下一页位置为 cursor-2"],
    ["detailOutputLines", ["1", "2", "5"], "Lines 1–2 of 5", "第 1–2 行，共 5 行"],
    ["detailProvidersCount", [2], "2 inspect providers", "2 个检查提供方"],
    ["detailMatchesCount", [2], "2 matches", "2 条匹配"],
  ];
  for (const [key, args, enText, zhText] of parameterized) {
    const value: DetailsText = { kind: "message", key, args };
    assert.strictEqual(detailText(value, en, "en"), enText, `${key} 英文带参数消息`);
    assert.strictEqual(detailText(value, zh, "zh"), zhText, `${key} 中文带参数消息`);
  }

  const nestedArg: DetailsText = {
    kind: "message",
    key: "detailScheduleEvery",
    args: [{ kind: "interval", seconds: 3600 }],
  };
  assert.strictEqual(detailText(nestedArg, en, "en"), "Every 1 h");
  assert.strictEqual(detailText(nestedArg, zh, "zh"), "每 1 小时");

  for (const value of [
    { kind: "message", key: "detailDays", args: ["2"] },
    { kind: "message", key: "detailDays", args: [Number.NaN] },
    { kind: "message", key: "detailScheduleDaily", args: ["09:00"] },
    { kind: "message", key: "detailScheduleWeekly", args: ["Mon", "09:00"] },
    { kind: "message", key: "detailOutputLines", args: ["1", "2"] },
  ] satisfies DetailsText[]) {
    assert.strictEqual(detailText(value, en, "en"), "None", "缺参或参数类型不符回退到本地化文案");
    assert.strictEqual(detailText(value, zh, "zh"), "无", "缺参或参数类型不符回退到中文文案");
  }

  const unknownKey = JSON.parse('{"kind":"message","key":"detailUnknownKey","args":[2]}') as DetailsText;
  assert.strictEqual(detailText(unknownKey, en, "en"), "None", "未知消息键不裸露 key");
  assert.strictEqual(detailText(unknownKey, zh, "zh"), "无", "未知消息键中文兜底");

  assert.strictEqual(detailText({ kind: "weekdays", days: [0, 8] }, en, "en"), "None");
  assert.strictEqual(detailText({ kind: "weekdays", days: [0, 8] }, zh, "zh"), "无");
  assert.strictEqual(detailText({ kind: "weekdays", days: [1, 8, 7] }, en, "en"), "Mon, Sun");
  assert.strictEqual(detailText({ kind: "weekdays", days: [1, 8, 7] }, zh, "zh"), "周一、周日");
  assert.strictEqual(detailText({ kind: "weekdays", days: [1.5, Number.NaN] }, en, "en"), "None");
  assert.strictEqual(detailText({ kind: "weekdays", days: [1.5, Number.NaN] }, zh, "zh"), "无");

  const invalidWeekly: DetailsText = {
    kind: "frequency",
    frequency: { kind: "weekly", weekdays: [0], time: "09:00", zone: "UTC" },
  };
  assert.strictEqual(detailText(invalidWeekly, en, "en"), "None");
  assert.strictEqual(detailText(invalidWeekly, zh, "zh"), "无");
}

// ---------- 11. 界面 SSR：中英、状态、分组、Markdown、空态、unchanged ----------

{
  const agents = details("list_agents", "lead [running] — root agent\nreviewer/checker [inactive] — Check tests");
  assert.ok(agents);
  const zhHtml = renderView(agents, "zh");
  assert.ok(
    zhHtml.includes('class="tool-section td-root"') && zhHtml.includes('class="tool-section-body td-body"') &&
      zhHtml.includes("调用结果"),
    "详情是一个 tool-section：抬头固定、td-body 独立滚动",
  );
  assert.ok(zhHtml.includes("root agent") && zhHtml.includes("lead") && zhHtml.includes("运行中") && zhHtml.includes("未运行"));
  assert.ok(zhHtml.includes('class="td-badge" data-tone="info"'));
  const enHtml = renderView(agents, "en");
  assert.ok(enHtml.includes("Recorded result") && enHtml.includes("Running") && enHtml.includes("Inactive"));
  assert.ok(!enHtml.includes("undefined") && !enHtml.includes("detailAgentsCount"));

  const singleCode = details("job_output", "hello\n[status: completed]", { job_id: "j1" });
  assert.ok(singleCode);
  const singleCodeHtml = renderView(singleCode, "zh");
  assert.ok(
    singleCodeHtml.includes('class="tool-section td-root"') &&
      singleCodeHtml.includes('class="tool-section-body td-body is-single-code"'),
    "job_output 单项长代码详情标出 is-single-code：外层正文不滚，只滚代码正文",
  );
  assert.match(
    singleCodeHtml,
    /class="tool-section-body td-body is-single-code"[\s\S]*?<div class="td-code">[\s\S]*?<div class="code-block">[\s\S]*?class="code-block-head"[\s\S]*?class="icon-btn"[\s\S]*?title="复制"[\s\S]*?class="code-block-body"[\s\S]*?hello/,
    "job_output 的代码语言栏与复制留在滚动正文之外，代码正文保留",
  );
  assert.ok(!singleCodeHtml.includes("is-collapsed"), "详情里的短代码默认展开显示");
  const multiCode: DetailsView = {
    items: [
      { title: "first", fields: [], code: { text: "one" } },
      { title: "second", fields: [], code: { text: "two" } },
    ],
  };
  assert.ok(!renderView(multiCode, "zh").includes("is-single-code"), "多项代码详情不套单项长代码布局");

  const empty = details("job_list", "(no background jobs)");
  assert.ok(empty);
  assert.ok(renderView(empty, "en").includes("No results"));
  assert.ok(renderView(empty, "zh").includes("暂无结果"));

  const manual: DetailsView = {
    items: [
      {
        title: "Task",
        status: { value: "completed", label: { kind: "message", key: "detailStatusCompleted" } },
        change: { value: "updated", label: { kind: "message", key: "detailStatusCompleted" } },
        previousStatus: { kind: "status", status: "running" },
        fields: [],
      },
      { title: "Done", status: { value: "in_progress", label: { kind: "message", key: "detailTodoInProgress" } }, fields: [] },
      { title: "Todo", status: { value: "pending", label: { kind: "message", key: "detailTodoPending" } }, fields: [] },
      { title: "Updated", status: { value: "completed", label: { kind: "message", key: "detailStatusCompleted" } }, change: { value: "updated", label: { kind: "message", key: "detailStatusCompleted" } }, fields: [] },
      { title: "Added", change: { value: "added", label: { kind: "message", key: "detailStatusCompleted" } }, fields: [] },
      { title: "Removed", change: { value: "removed", label: { kind: "message", key: "detailStatusCompleted" } }, fields: [] },
    ],
    unchanged: { label: "1 unchanged", items: [{ title: "Old", fields: [] }] },
  };
  const manualHtml = renderView(manual, "en");
  assert.ok(manualHtml.includes("td-status") && manualHtml.includes("td-pending") && manualHtml.includes("td-previous"));
  assert.ok(manualHtml.includes("Running") && manualHtml.includes("In progress") && manualHtml.includes("Pending"));
  assert.ok(manualHtml.includes('data-change="added"') && manualHtml.includes('data-change="removed"'));
  assert.ok(manualHtml.includes("→") && manualHtml.includes("· Completed"));
  assert.ok(manualHtml.includes('class="td-unchanged"') && manualHtml.includes("1 unchanged"));
}

// ---------- 12. 标题与摘要（含运行中） ----------

{
  const runningSubagent: ToolCallView = {
    id: "c1", name: "subagent", title: "", status: "running",
    input: '{"description":"Review the diff\\nMore detail","prompt":"Full prompt"}',
  };
  assert.deepStrictEqual(detailsHeading(runningSubagent, en), { title: "Create subagent", detail: "Review the diff" });
  assert.deepStrictEqual(detailsHeading(runningSubagent, zh), { title: "创建子智能体", detail: "Review the diff" });
  const promptOnly: ToolCallView = { ...runningSubagent, input: '{"prompt":"  Prompt first\\nSecond"}' };
  assert.deepStrictEqual(detailsHeading(promptOnly, en), { title: "Create subagent", detail: "Prompt first" });
  const preparing: ToolCallView = { ...runningSubagent, input: "" };
  assert.deepStrictEqual(detailsHeading(preparing, en), { title: "Create subagent", detail: "" });
  const fork: ToolCallView = { ...runningSubagent, name: "subagent_fork", input: '{"description":"Fork task"}' };
  assert.deepStrictEqual(detailsHeading(fork, en), { title: "Fork subagent", detail: "Fork task" });

  const settled = details("subagent", "started subagent child-1", { description: "Review the changes", prompt: "Long prompt" });
  assert.ok(settled);
  const settledTool: ToolCallView = { id: "c2", name: "subagent", title: "", status: "ok", input: '{"description":"Review the changes","prompt":"Long prompt"}', details: settled, detail: "ignored" };
  assert.deepStrictEqual(detailsHeading(settledTool, en), { title: "Create subagent", detail: "Review the changes" });

  const waitingRunning: ToolCallView = { id: "w1", name: "wait_agent", title: "", status: "running", input: '{"timeout":100}' };
  assert.deepStrictEqual(detailsHeading(waitingRunning, en), { title: "Waiting for messages…", detail: "" });
  const waitEndedView = details("wait_agent", '{"timedOut":false}');
  assert.ok(waitEndedView);
  assert.deepStrictEqual(
    detailsHeading({ ...waitingRunning, status: "ok", details: waitEndedView }, en),
    { title: "Wait ended", detail: "" },
  );
  const waitNoProgress = details("wait_agent", '{"timedOut":false,"noProgress":{"message":"No peer"}}');
  assert.ok(waitNoProgress);
  assert.deepStrictEqual(
    detailsHeading({ ...waitingRunning, status: "ok", details: waitNoProgress }, zh),
    { title: "没有正在运行的子智能体", detail: "" },
  );

  const inspectProviders: ToolCallView = { id: "i1", name: "cordis_inspect", title: "", status: "ok", input: "{}" };
  assert.deepStrictEqual(detailsHeading(inspectProviders, en), { title: "Inspect providers", detail: "" });
  const inspectQuery: ToolCallView = { ...inspectProviders, input: '{"query":"runtime"}' };
  assert.strictEqual(detailsHeading(inspectQuery, en)?.title, "Query runtime");
  assert.strictEqual(detailsHeading(inspectQuery, zh)?.title, "查询运行时");
  assert.strictEqual(detailsHeading({ ...inspectProviders, input: "" }, en)?.title, "Inspect providers");

  const goalView = details("create_goal", JSON.stringify({ goal: { id: "g", objective: "Ship compact tool cards", revision: 1, roundsStarted: 0, maxGoalRounds: 8, phase: "active" }, activation: "armed" }));
  assert.ok(goalView);
  assert.deepStrictEqual(
    detailsHeading({ id: "g1", name: "create_goal", title: "", status: "ok", details: goalView }, en),
    { title: "Create goal", detail: "Ship compact tool cards" },
  );

  const titleCases: Array<[string, string, string]> = [
    ["list_subagent_models", "List models", "查看可用模型"],
    ["list_agents", "List subagents", "查看子智能体"],
    ["send_message", "Send message", "发送消息"],
    ["session_send_message", "Send message", "发送消息"],
    ["spawn_teammate", "Create teammate", "创建队友"],
    ["team_task_create", "Create team task", "创建团队任务"],
    ["team_task_get", "Read team task", "读取团队任务"],
    ["team_task_update", "Update team task", "更新团队任务"],
    ["team_task_list", "List team tasks", "查看团队任务"],
    ["job_list", "List background jobs", "查看后台任务"],
    ["job_output", "Read job output", "读取任务输出"],
    ["job_kill", "Cancel background job", "取消后台任务"],
    ["create_goal", "Create goal", "创建目标"],
    ["get_goal", "View goal", "查看目标"],
    ["update_goal", "Update goal", "更新目标"],
    ["schedule_create", "Create automation task", "创建自动化任务"],
    ["schedule_list", "List automation tasks", "查看自动化任务"],
    ["schedule_view", "View automation task", "查看自动化任务详情"],
    ["schedule_edit", "Edit automation task", "编辑自动化任务"],
    ["session_event_read", "Read event", "读取事件"],
    ["session_event_search", "Search events", "搜索事件"],
    ["session_event_trace", "Trace event", "追踪事件"],
    ["session_search", "Search sessions", "搜索会话"],
    ["session_trace", "Trace session", "追踪会话"],
    ["terminal_open", "Open terminal", "创建终端"],
    ["terminal_read", "Read terminal", "读取终端"],
    ["terminal_list", "List terminals", "查看终端"],
    ["terminal_signal", "Signal terminal", "发送终端信号"],
    ["terminal_close", "Close terminal", "关闭终端"],
    ["interrupt_agent", "Interrupt agent", "中断智能体"],
  ];
  for (const [name, titleEn, titleZh] of titleCases) {
    const tool: ToolCallView = { id: "t", name, title: "", status: "running", input: "{}", detail: "arg summary" };
    assert.strictEqual(detailsHeading(tool, en)?.title, titleEn, `${name} 英文标题`);
    assert.strictEqual(detailsHeading(tool, zh)?.title, titleZh, `${name} 中文标题`);
  }
  // 非目标工具没有 Details 标题，保持通用。
  assert.strictEqual(detailsHeading({ id: "b", name: "bash", title: "", status: "running", input: "{}" }, en), undefined);
}

// ---------- 13. 所有详情模型共同拒绝 spill 输出 ----------

{
  const notice = "(Omitted 12 bytes. Full formatted result stored at: /tmp/result.txt. Read it with read)";
  const spilledList = toolDetailsOf(facts("list_subagent_models", notice, { model: "m" }));
  assert.strictEqual(spilledList, undefined, "spill 输出不得被当成模型列表行");
  assert.strictEqual(toolDetailsOf(facts("session_event_trace", `Session s1 — title\nCreated: 1970-01-01T00:00:00.000Z\n\n${notice}`)), undefined);
  assert.strictEqual(toolDetailsOf(facts("job_list", `${notice}`)), undefined);
  assert.strictEqual(toolDetailsOf(facts("terminal_list", notice)), undefined);
  assert.strictEqual(toolDetailsOf(facts("list_agents", notice)), undefined);
  const meta = { kind: "activation", name: "reviewer" };
  assert.strictEqual(toolDetailsOf(facts("subagent", notice, { prompt: "Do work" }, { meta })), undefined, "带 spill 文本时即使有有效 meta 也回退");
  assert.ok(toolDetailsOf(facts("subagent", "", { prompt: "Do work" }, { meta, content: [] })) !== undefined, "有效 meta 且无文本仍可折回执");
}

// ---------- 14. 样式：内部卡片存在，公共去框归行壳 ----------

{
  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "toolDetails.css"), "utf8");
  assert.ok(css.includes(".td-root"));
  assert.ok(css.includes(".td-list"));
  assert.ok(css.includes(".td-badge[data-tone='success']"));
  assert.ok(css.includes(".td-body"));
  assert.ok(!css.includes("max-height: calc(320 * var(--dp))"), "详情不再自己限高，滚动交给 .td-body");
  assert.ok(!css.includes(".row-body.tool-special"), "外框由行壳负责，详情样式不重复写");
}

console.log("toolDetails: 33 个 Details 节点 + interrupt_agent 兼容附加的模型、双语与渲染断言通过 ✓");
