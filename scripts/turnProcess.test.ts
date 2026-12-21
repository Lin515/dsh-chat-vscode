/**
 * 工作步骤的过程分组、活动摘要与组标题（对齐官方 `ui-chat`）。
 *
 * 断言钉住：
 * 1. 回复（`text`）与提示（`notice`）在过程组之外、切分过程组；其余段属于过程组；
 * 2. 摘要按工具类别计数（次数不决定折叠），全是上下文注入时记 `context`；
 * 3. 运行中组显示最近运行活动 + 实时详情（标准 / 详细），简洁不显示详情；
 * 4. 已结束组按前三类拼摘要（中文省略重复的「已」、英文小写第二项、超三类加「等」）；
 * 5. 四档策略只由 `shared/transcriptView.ts` 决定（详细运行中平铺，简洁不显示
 *    已结算推理预览，完全展开不分组），见 `scripts/transcriptView.test.ts`。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import type { Segment, ToolCallView } from "../src/shared/chat";
import { presentationPolicyFor } from "../src/shared/transcriptView";
import {
  groupProcessSegments,
  isProcessSegment,
  isProgramCall,
  lastTextSegment,
  planTurnProcess,
  processActivityOf,
  processGroupTitle,
  processSummaryTitle,
  summarizeProcess,
  turnProcessOutcome,
  type ProcessActivity,
} from "../src/webview/turnProcess";
import { dictionaryFor } from "../src/webview/texts";

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

const text = (id: string, body: string, step?: number): Segment => ({ kind: "text", id, text: body, step });
const think = (id: string, body: string, streaming?: boolean): Segment => ({
  kind: "thinking", id, text: body, streaming,
});
const notice = (id: string, body = "@maxTokens"): Segment => ({ kind: "notice", id, level: "warn", text: body });
const injected = (id: string): Segment => ({ kind: "injected", id, injected: { sourceKind: "plugin", text: "x" } }) as Segment;
const command = (id: string): Segment => ({
  kind: "command", id, command: { commandId: "c1", name: "plan", state: "ok", text: "Plan mode on." },
}) as Segment;
const unknown = (id: string): Segment => ({ kind: "unknown", id, type: "file", json: "{}" }) as Segment;
const images = (id: string): Segment => ({ kind: "images", id, images: [] });

function tool(id: string, name: string, status: ToolCallView["status"] = "ok", extra: Partial<ToolCallView> = {}): Segment {
  const value: ToolCallView = {
    id,
    name,
    title: "",
    detail: "",
    status,
    ...extra,
  };
  return { kind: "tool", id: `tool:${id}`, tool: value };
}

const countsOf = (summary: ReturnType<typeof summarizeProcess>) =>
  summary.counts.map(({ kind, count }) => `${kind}:${count}`).join(",");

// ---------- 1. 活动类别（官方 process-activity.ts 的 activity()） ----------
{
  const cases: Array<[string, ProcessActivity]> = [
    ["read", "read"],
    ["read_image", "readImage"],
    ["grep", "search"],
    ["glob", "search"],
    ["session_inspect", "search"],
    ["write", "write"],
    ["edit", "edit"],
    ["apply_patch", "edit"],
    ["bash", "commands"],
    ["pwsh", "commands"],
    ["exec_command", "commands"],
    ["write_stdin", "commands"],
    ["terminal_run", "commands"],
    ["run_code", "code"],
    ["cua_run_code", "code"],
    ["web_search", "webSearch"],
    ["web_fetch", "webFetch"],
    ["subagent", "subagents"],
    ["subagent_explore", "subagents"],
    ["todo_write", "plan"],
    ["create_goal", "plan"],
    ["update_goal", "plan"],
    ["get_goal", "plan"],
    ["ask_user_question", "questions"],
    ["request_user_input", "questions"],
    ["something_else", "tools"],
  ];
  for (const [name, expected] of cases) {
    assert.strictEqual(processActivityOf(name), expected, `${name} → ${expected}`);
  }
  assert.strictEqual(isProgramCall("run_code"), true);
  assert.strictEqual(isProgramCall("cua_run_code"), true);
  assert.strictEqual(isProgramCall("bash"), false);
}
console.log("turnProcess: 工具类别与程序调用判据 ✓");

// ---------- 2. 过程分组：回复与提示在组外并截断过程组 ----------
{
  const segments: Segment[] = [
    think("r1", "先看看"),
    tool("t1", "read"),
    text("mid", "阶段回复"),
    tool("t2", "grep"),
    notice("retry", "@llmRetry:1:3"),
    tool("t3", "edit"),
  ];
  assert.strictEqual(isProcessSegment(think("x", "x")), true);
  assert.strictEqual(isProcessSegment(tool("x", "read")), true);
  assert.strictEqual(isProcessSegment(injected("x")), true);
  assert.strictEqual(isProcessSegment(text("x", "x")), false);
  assert.strictEqual(isProcessSegment(notice("x")), false);

  const closed = groupProcessSegments(segments, true);
  assert.deepStrictEqual(
    closed.map((group) => ({ anchor: group.anchorId, ids: group.segments.map((segment) => segment.id), closed: group.closed })),
    [
      { anchor: "r1", ids: ["r1", "tool:t1"], closed: true },
      { anchor: "tool:t2", ids: ["tool:t2"], closed: true },
      { anchor: "tool:t3", ids: ["tool:t3"], closed: true },
    ],
    "回复 mid 与提示 retry 把过程截成三组，且都不进组",
  );

  const open = groupProcessSegments(segments, false);
  assert.deepStrictEqual(
    open.map((group) => group.closed),
    [true, true, false],
    "轮次未结束时，被回复 / 提示截断的组已结束，最后一组仍在运行",
  );

  assert.deepStrictEqual(groupProcessSegments([text("a", "只有正文")], true), [], "没有过程段就没有过程组");
  assert.deepStrictEqual(groupProcessSegments([], true), [], "空消息没有过程组");

  const plan = planTurnProcess(segments, true, presentationPolicyFor("standard"));
  assert.strictEqual(plan.groups.length, 3);
  assert.strictEqual(plan.bySegment.has("mid"), false);
  assert.strictEqual(plan.bySegment.has("retry"), false);
  assert.strictEqual(plan.bySegment.get("r1")?.anchorId, "r1");
  assert.strictEqual(plan.grouped, true);
}
console.log("turnProcess: 回复 / 提示在过程组外并截断分组 ✓");

// ---------- 3. 摘要：按类别计数、去重、上下文只在全组都是注入时计数 ----------
{
  const readGroup: Segment[] = [
    think("r1", "想"),
    tool("t1", "read"),
    tool("t1b", "read"),
    tool("t2", "grep"),
    tool("t2b", "run_code"),
    tool("t2c", "web_search"),
  ];
  const summary = summarizeProcess(readGroup, true);
  assert.deepStrictEqual(summary.counts, [
    { kind: "read", count: 2 },
    { kind: "search", count: 1 },
    { kind: "code", count: 1 },
    { kind: "webSearch", count: 1 },
  ]);
  assert.strictEqual(countsOf(summary), "read:2,search:1,code:1,webSearch:1");
  assert.strictEqual(summary.running, undefined, "已结束组没有运行中活动");
  assert.strictEqual(summary.runningDetail, "", "已结束组没有实时详情");

  const deduped = summarizeProcess([tool("same", "read"), { ...tool("same", "read"), id: "tool:again" }], true);
  assert.strictEqual(countsOf(deduped), "read:1", "同一 callId 只计一次（子调用 / 重复段不重复计数）");

  assert.strictEqual(countsOf(summarizeProcess([think("r", "想")], true)), "", "只有思考的组没有类别计数");
  assert.strictEqual(countsOf(summarizeProcess([injected("i1"), injected("i2")], true)), "context:2", "全是上下文注入时记 context 数");
  assert.strictEqual(countsOf(summarizeProcess([injected("i1"), tool("t", "read")], true)), "read:1", "上下文与工具混合时上下文不计数");
  assert.strictEqual(countsOf(summarizeProcess([tool("s", "subagent"), tool("r", "read")], true)), "subagents:1,read:1", "子代理派发单独归类");
  assert.strictEqual(countsOf(summarizeProcess([command("c1"), unknown("u1"), images("i1")], true)), "", "命令 / 未知块 / 图片不增加工具类别");
}
console.log("turnProcess: 过程组摘要的类别计数 ✓");

// ---------- 4. 运行中活动、实时详情与准备阶段 ----------
{
  const running = summarizeProcess([
    tool("t1", "read", "ok", { detail: "a.ts" }),
    tool("t2", "pwsh", "running", { command: "pnpm test", detail: "pnpm test" }),
    think("r1", "正在核对端口", true),
  ], false);
  assert.strictEqual(running.running, "commands", "最近运行的工具类别");
  assert.strictEqual(running.runningDetail, "pnpm test", "运行中工具优先于推理详情");
  assert.strictEqual(running.preparing, undefined);

  const pending = summarizeProcess([tool("t1", "read", "pending", { input: '{"file_path":"src/a.ts"}' })], false);
  assert.strictEqual(pending.running, "read");
  assert.strictEqual(pending.preparing, true, "pending 工具是准备阶段");
  assert.strictEqual(pending.runningDetail, "src/a.ts", "按官方字段顺序从参数取实时详情");

  const details = summarizeProcess([
    tool("q", "ask_user_question", "running", { input: '{"questions":[{"question":"要发布吗？"}]}' }),
  ], false);
  assert.strictEqual(details.running, "questions");
  assert.strictEqual(details.runningDetail, "要发布吗？");

  const streamed = summarizeProcess([
    tool("t1", "bash", "running", { input: '{"command":"npm run build"}' }),
  ], false);
  assert.strictEqual(streamed.runningDetail, "npm run build", "完整参数 JSON 的命令字段");

  const partial = summarizeProcess([
    tool("t1", "bash", "running", { input: '{"command":"npm ru', command: "npm run" }),
  ], false);
  assert.strictEqual(partial.runningDetail, "npm run", "半截参数退回适配器已算出的命令");

  const reasoning = summarizeProcess([
    tool("t1", "read", "ok", { detail: "a.ts" }),
    think("r1", "旧段落\n\n**最新一段** 正在核对\n第二行", true),
  ], false);
  assert.strictEqual(reasoning.running, undefined, "没有运行中的工具");
  assert.strictEqual(reasoning.runningDetail, "最新一段 正在核对 第二行", "没有运行中工具时取最新流式推理的最后一段、去 **、单行");

  const long = summarizeProcess([
    tool("t1", "read", "running", { input: JSON.stringify({ file_path: "x".repeat(300) }) }),
  ], false);
  assert.strictEqual(long.runningDetail.length, 160, "实时详情最多 160 字符");
  assert.ok(long.runningDetail.endsWith("…"), "超长截断补省略号");

  const whitespace = summarizeProcess([
    tool("t1", "read", "running", { input: JSON.stringify({ file_path: "  a\n\tb  " }) }),
  ], false);
  assert.strictEqual(whitespace.runningDetail, "a b", "详情折叠空白为单行");
}
console.log("turnProcess: 运行中活动、实时详情与准备阶段 ✓");

// ---------- 5. 组标题：已结束摘要的连接规则 ----------
{
  const summary = (counts: ProcessActivity[]) => ({
    counts: counts.map((kind) => ({ kind, count: 1 })),
    runningDetail: "",
  });
  assert.strictEqual(processSummaryTitle(summary([]), zh), "已完成分析", "无工具类别 → 已完成分析");
  assert.strictEqual(processSummaryTitle(summary([]), en), "Analysis completed");
  assert.strictEqual(processSummaryTitle(summary(["read"]), zh), "已读取文件");
  assert.strictEqual(processSummaryTitle(summary(["read"]), en), "Read files");
  assert.strictEqual(
    processSummaryTitle(summary(["read", "search"]), zh),
    "已读取文件并搜索代码",
    "两项都以「已」开头时第二项省略「已」",
  );
  assert.strictEqual(
    processSummaryTitle(summary(["read", "search"]), en),
    "Read files and searched code",
    "英文第二项首字母小写",
  );
  assert.strictEqual(
    processSummaryTitle(summary(["read", "search", "edit"]), zh),
    "已读取文件，已搜索代码，修改了文件",
    "三项用逗号连接（edit 的官方摘要词是「修改了文件」）",
  );
  assert.strictEqual(
    processSummaryTitle(summary(["read", "search", "edit", "write"]), zh),
    "已读取文件，已搜索代码，修改了文件等",
    "超过三类只显示前三项并追加「等」",
  );
  assert.strictEqual(
    processSummaryTitle(summary(["commands", "questions"]), zh),
    "执行了命令并向用户提出了问题",
    "第二项不以「已」开头时原样连接",
  );
}
console.log("turnProcess: 已结束组标题（前三类 / 连接词 / 等） ✓");

// ---------- 6. 运行中组标题：简洁 vs 标准 vs 详细 ----------
{
  const openGroup = (segments: Segment[], closed = false) => {
    const [group] = groupProcessSegments(segments, closed);
    assert.ok(group, "应有过程组");
    return group;
  };
  const runningGroup = openGroup([tool("t1", "pwsh", "running", { command: "pnpm test" })]);
  assert.strictEqual(processGroupTitle(runningGroup, presentationPolicyFor("compact"), zh), "正在运行命令");
  assert.strictEqual(processGroupTitle(runningGroup, presentationPolicyFor("standard"), zh), "正在运行命令 · pnpm test");
  assert.strictEqual(processGroupTitle(runningGroup, presentationPolicyFor("detailed"), zh), "正在运行命令 · pnpm test");
  assert.strictEqual(processGroupTitle(runningGroup, presentationPolicyFor("verbose"), zh), "正在运行命令", "完全展开不带实时详情");
  assert.strictEqual(processGroupTitle(runningGroup, presentationPolicyFor("standard"), en), "Running commands · pnpm test");

  const preparing = openGroup([tool("t1", "read", "pending", { detail: "src/a.ts" })]);
  assert.strictEqual(processGroupTitle(preparing, presentationPolicyFor("compact"), zh), "准备读取文件");
  assert.strictEqual(processGroupTitle(preparing, presentationPolicyFor("standard"), zh), "准备读取文件 · src/a.ts");

  const thinkingOnly = openGroup([think("r1", "正在分析", true)]);
  assert.strictEqual(processGroupTitle(thinkingOnly, presentationPolicyFor("compact"), zh), "正在分析请求");
  assert.strictEqual(processGroupTitle(thinkingOnly, presentationPolicyFor("standard"), zh), "正在分析请求 · 正在分析");
  assert.strictEqual(processGroupTitle(thinkingOnly, presentationPolicyFor("standard"), en), "Analyzing the request · 正在分析");

  const afterWork = openGroup([tool("t1", "read"), think("r1", "下一步怎么改", true)]);
  assert.strictEqual(processGroupTitle(afterWork, presentationPolicyFor("compact"), zh), "已读取文件，正在思考下一步");
  assert.strictEqual(processGroupTitle(afterWork, presentationPolicyFor("standard"), zh), "已读取文件，正在思考下一步 · 下一步怎么改");

  const finished = openGroup([tool("t1", "read"), tool("t2", "grep")], true);
  assert.strictEqual(processGroupTitle(finished, presentationPolicyFor("standard"), zh), "已读取文件并搜索代码");
  assert.strictEqual(processGroupTitle(finished, presentationPolicyFor("compact"), zh), "已读取文件并搜索代码");
  assert.strictEqual(processGroupTitle(finished, presentationPolicyFor("verbose"), zh), "已读取文件并搜索代码");
}
console.log("turnProcess: 运行中组标题与简洁 / 标准 / 详细 / 完全展开的详情差异 ✓");

// ---------- 7. 四档分组：简洁 / 标准始终分组，详细只对已结束轮次分组，完全展开不分组 ----------
{
  const segments = [think("r1", "想"), tool("t1", "read"), text("a", "答案")];
  const groupedOf = (mode: "compact" | "standard" | "detailed" | "verbose", closed: boolean) =>
    planTurnProcess(segments, closed, presentationPolicyFor(mode)).grouped;
  assert.strictEqual(groupedOf("compact", false), true);
  assert.strictEqual(groupedOf("compact", true), true);
  assert.strictEqual(groupedOf("standard", false), true);
  assert.strictEqual(groupedOf("standard", true), true);
  assert.strictEqual(groupedOf("detailed", false), false, "详细：运行中轮次平铺，不用组头");
  assert.strictEqual(groupedOf("detailed", true), true, "详细：轮次结束后保留过程组头");
  assert.strictEqual(groupedOf("verbose", false), false, "完全展开：运行中不分组");
  assert.strictEqual(groupedOf("verbose", true), false, "完全展开：历史也不分组");

  const plan = planTurnProcess(segments, true, presentationPolicyFor("standard"));
  assert.strictEqual(plan.bySegment.get("r1")?.anchorId, "r1");
  assert.strictEqual(plan.bySegment.has("a"), false, "回复不在过程组里");
}
console.log("turnProcess: 四档分组策略（详细运行中平铺 / 完全展开不分组） ✓");

// ---------- 8. 轮次收场性质与整轮折叠资格 ----------
{
  assert.strictEqual(turnProcessOutcome([], undefined), "completed");
  assert.strictEqual(turnProcessOutcome([], "@interrupted"), "stopped");
  assert.strictEqual(turnProcessOutcome([notice("n", "@stopped")], undefined), "stopped");
  assert.strictEqual(turnProcessOutcome([], "@turnFailed"), "failed");
  assert.strictEqual(turnProcessOutcome([notice("n", "@llmRetry:1:3")], undefined), "completed");
  assert.strictEqual(turnProcessOutcome([notice("n", "@maxTokens")], undefined), "completed", "max-tokens 是正常收场");
}
console.log("turnProcess: 轮次收场性质（已完成 / 已停止 / 失败） ✓");

// ---------- 9. 最后一段正文与复制载荷（不变） ----------
{
  const segments = [text("a", "第一段"), tool("t", "read"), text("b", "最后一段")];
  assert.strictEqual(lastTextSegment(segments)?.text, "最后一段");
  assert.strictEqual(lastTextSegment([tool("t", "read")]), undefined);
  assert.strictEqual(lastTextSegment([text("empty", "  "), tool("t", "read")])?.id, "empty", "空白正文仍是最后一段（不按内容判定）");
}
console.log("turnProcess: 轮尾复制载荷取最后一段正文 ✓");

console.log("\nturnProcess: all assertions passed");
