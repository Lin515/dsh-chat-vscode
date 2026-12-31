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
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageView, Segment, ToolCallView } from "../src/shared/chat";
import { presentationPolicyFor } from "../src/shared/transcriptView";
import {
  deferredCollapseMessageIds,
  finalAnswerSegmentIds,
  foldedSegmentIds,
  groupProcessSegments,
  isProcessSegment,
  isProgramCall,
  lastTextSegment,
  latestInteractionStart,
  planTurnProcess,
  processActivityOf,
  processGroupTitle,
  processSummaryTitle,
  summarizeProcess,
  turnProcessOutcome,
  type ProcessActivity,
} from "../src/webview/turnProcess";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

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

/** 统计完整参数串是否被 JSON.parse（只数等于累计参数的整串解析）。 */
function countFullParses<T>(run: () => T): { value: T; parsed: string[] } {
  const original = JSON.parse;
  const parsed: string[] = [];
  const counted = ((text: string, reviver?: (key: string, value: unknown) => unknown) => {
    parsed.push(text);
    return reviver === undefined ? original(text) : original(text, reviver as never);
  }) as typeof JSON.parse;
  JSON.parse = counted;
  try {
    assert.strictEqual(JSON.parse, counted, "确认已安装整串解析计数器");
    return { value: run(), parsed };
  } finally {
    JSON.parse = original;
  }
}

const fullParsesOf = (parsed: readonly string[], raw: string): number =>
  parsed.filter((text) => text === raw).length;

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

// ---------- 10. 「收起后显示的回复」：仅最终回答时阶段回复随过程折叠 ----------
{
  const stepTool = (id: string, name: string, step: number): Segment => ({ ...tool(id, name), step });
  const staged: Segment[] = [
    { ...think("think0", "先看"), step: 0 },
    text("progress", "阶段回复", 0),
    stepTool("t1", "read", 0),
    text("final", "最终答案", 1),
  ];
  assert.deepStrictEqual([...finalAnswerSegmentIds(staged)], ["final"], "最终回答 = 最后一步无工具调用时的正文");

  const toolInLastStep = [...staged, stepTool("t2", "grep", 1)];
  assert.deepStrictEqual([...finalAnswerSegmentIds(toolInLastStep)], [], "最后一步带工具调用 → 没有最终回答");

  const onlyThinkingLast = [text("progress", "阶段回复", 0), stepTool("t1", "read", 0), { ...think("r1", "最后只思考"), step: 1 }];
  assert.deepStrictEqual([...finalAnswerSegmentIds(onlyThinkingLast)], [], "最后一步没有正文 → 没有最终回答");

  const noSteps = [think("r1", "想"), text("progress", "阶段回复"), tool("t1", "read"), text("final", "最终答案")];
  assert.deepStrictEqual([...finalAnswerSegmentIds(noSteps)], ["final"], "缺 step 的历史窗口退回最后一个非提示段是正文");
  assert.deepStrictEqual([...finalAnswerSegmentIds([text("progress", "阶段回复"), tool("t1", "read")])], [], "缺 step 时末尾是过程 → 没有最终回答");
  assert.deepStrictEqual([...finalAnswerSegmentIds([text("only", "唯一回复")])], ["only"], "只有一段正文就是最终回答");
  assert.deepStrictEqual([...finalAnswerSegmentIds([text("progress", "进展"), notice("n"), text("final", "最终")])], ["final"]);

  const allPolicy = presentationPolicyFor("standard", "completion", "all");
  const finalPolicy = presentationPolicyFor("standard", "completion", "final");
  const allIds = foldedSegmentIds(staged, allPolicy.foldedReplies);
  assert.ok(allIds.has("think0") && allIds.has("tool:t1"), "全部回复：过程段折叠");
  assert.strictEqual(allIds.has("progress"), false, "全部回复：阶段回复不折叠");
  assert.strictEqual(allIds.has("final"), false, "全部回复：最终回答不折叠");
  const finalIds = foldedSegmentIds(staged, finalPolicy.foldedReplies);
  assert.ok(finalIds.has("progress"), "仅最终回答：阶段回复随过程折叠");
  assert.strictEqual(finalIds.has("final"), false, "仅最终回答：最终回答保留");
  assert.strictEqual(foldedSegmentIds([...staged, notice("n")], "final").has("n"), false, "轮级提示始终不折叠");

  const finalPlan = planTurnProcess(staged, true, finalPolicy);
  assert.strictEqual(finalPlan.groups.length, 2, "阶段回复仍截断过程组（分组本身不随回复设置改变）");
  assert.strictEqual(finalPlan.bySegment.has("progress"), false, "阶段回复不在过程组里");
  assert.deepStrictEqual([...finalPlan.finalAnswerIds], ["final"]);
  assert.strictEqual(finalPlan.hasFoldableContent, true);

  const onlyProgress: Segment[] = [text("progress", "阶段回复", 0), stepTool("t1", "read", 0), text("final", "最终答案", 1)];
  assert.strictEqual(
    planTurnProcess(onlyProgress, true, allPolicy).hasFoldableContent,
    true,
    "全部回复：有过程段就可折叠",
  );
  const onlyReplyLastStep: Segment[] = [text("progress", "阶段回复", 0)];
  assert.strictEqual(
    planTurnProcess(onlyReplyLastStep, true, allPolicy).hasFoldableContent,
    false,
    "全部回复：只有回复的轮次没有可折叠内容",
  );
  const onlyReplyFinal = planTurnProcess(onlyReplyLastStep, true, finalPolicy);
  assert.strictEqual(onlyReplyFinal.hasFoldableContent, false, "仅最终回答：最后一步唯一的正文就是最终回答，不可折叠");
  assert.deepStrictEqual([...onlyReplyFinal.foldedIds], []);
  const onlyFinal: Segment[] = [text("final", "最终答案", 1)];
  assert.strictEqual(planTurnProcess(onlyFinal, true, finalPolicy).hasFoldableContent, false, "仅最终回答：只有最终回答时不可折叠");
  assert.strictEqual(planTurnProcess([], true, finalPolicy).hasFoldableContent, false, "空消息不可折叠");
}
console.log("turnProcess: 「收起后显示的回复」仅最终回答 / 全部回复的折叠集合 ✓");

// ---------- 11. 「下次输入时收起」：最新交互段延后折叠 ----------
{
  const user = (id: string, steering = false): MessageView => ({
    id, role: "user", ts: 0, segments: [], ...(steering ? { steering: true } : {}),
  });
  const assistant = (id: string): MessageView => ({ id, role: "assistant", ts: 0, segments: [] });

  const normal = [user("u1"), assistant("a:1"), user("u2"), assistant("a:2"), user("u3"), assistant("a:3")];
  assert.strictEqual(latestInteractionStart(normal), 4, "最新交互段从最后一条普通用户输入开始");
  assert.deepStrictEqual([...deferredCollapseMessageIds(normal, "completion", false)], [], "完成时收起没有例外");
  assert.deepStrictEqual([...deferredCollapseMessageIds(normal, undefined, false)], [], "缺省完成时收起");
  assert.deepStrictEqual([...deferredCollapseMessageIds(normal, "next-input", false)], ["a:3"], "下次输入时收起：最新交互段的助手消息延后");
  assert.deepStrictEqual([...deferredCollapseMessageIds(normal, "next-input", true)], [], "待发送的普通输入立即取消例外");

  const notificationTurn = [user("u1"), assistant("a:1"), assistant("a:2")];
  assert.deepStrictEqual([...deferredCollapseMessageIds(notificationTurn, "next-input", false)], ["a:1", "a:2"], "通知唤醒的后续轮次不另起交互段");

  const withSteering = [user("u1"), assistant("a:1"), user("u2", true), assistant("a:2")];
  assert.strictEqual(latestInteractionStart(withSteering), 0, "插话不开启新交互段");
  assert.deepStrictEqual([...deferredCollapseMessageIds(withSteering, "next-input", false)], ["a:1", "a:2"], "插话不取消延后折叠");

  const noOpeningTurn = [assistant("a:6"), user("u7", true), assistant("a:7")];
  assert.strictEqual(latestInteractionStart(noOpeningTurn), 0, "已加载窗口没有开启轮次时从第一条算起");
  assert.deepStrictEqual([...deferredCollapseMessageIds(noOpeningTurn, "next-input", false)], ["a:6", "a:7"], "窗口头缺用户输入时最新已加载轮次仍延后");

  const nextInputArrived = [user("u1"), assistant("a:1"), user("u2")];
  assert.deepStrictEqual([...deferredCollapseMessageIds(nextInputArrived, "next-input", false)], [], "下一次普通输入一出现就取消前一交互段的例外");

  const deferredDetailed = planTurnProcess([think("r1", "想"), tool("t1", "read"), text("a", "答案")], true, presentationPolicyFor("detailed", "next-input", "all"), true);
  assert.strictEqual(deferredDetailed.grouped, false, "详细 + 下次输入时收起：最新完成轮次仍平铺");
  const deferredStandard = planTurnProcess([think("r1", "想"), tool("t1", "read"), text("a", "答案")], true, presentationPolicyFor("standard", "next-input", "all"), true);
  assert.strictEqual(deferredStandard.grouped, true, "标准 + 下次输入时收起：仍保留过程组头");
  const completedDetailed = planTurnProcess([think("r1", "想"), tool("t1", "read"), text("a", "答案")], true, presentationPolicyFor("detailed", "next-input", "all"), false);
  assert.strictEqual(completedDetailed.grouped, true, "下一次输入后详细恢复历史分组");
}
console.log("turnProcess: 「下次输入时收起」最新交互段延后与下次输入取消 ✓");

// ---------- 12. 运行中实时详情：半截参数逐帧不解析全文 ----------
{
  const modes = ["compact", "standard", "detailed", "verbose"] as const;
  const cases = [
    { name: "write", base: '{"file_path":"src/a.ts","content":"', detail: "src/a.ts" },
    { name: "read", base: '{"file_path":"src/read.ts","offset":1,"limit":20,"note":"', detail: "src/read.ts" },
    { name: "edit", base: '{"file_path":"src/edit.ts","old_string":"a","new_string":"', detail: "src/edit.ts" },
    { name: "run_code", base: '{"description":"构建项目","code":"', detail: "构建项目" },
  ];
  for (const mode of modes) {
    const policy = presentationPolicyFor(mode);
    for (const item of cases) {
      let raw = item.base;
      const frames = [raw];
      for (let index = 0; index < 12; index += 1) {
        raw += "x".repeat(128);
        frames.push(raw);
      }
      for (const frame of frames) {
        const segments = [tool(`${mode}-${item.name}`, item.name, "running", {
          input: frame,
          detail: item.detail,
          command: item.detail,
        })];
        const { value: plan, parsed } = countFullParses(() =>
          planTurnProcess(segments, false, policy),
        );
        assert.strictEqual(
          fullParsesOf(parsed, frame),
          0,
          `${mode} 的 ${item.name} 半截参数逐帧不 JSON.parse 全文`,
        );
        const [group] = plan.groups;
        assert.ok(group);
        if (plan.grouped && policy.liveProcessDetail) {
          assert.ok(
            processGroupTitle(group, policy, zh).includes(item.detail),
            `${mode} 运行中组头用已闭合字段显示 ${item.detail}`,
          );
        } else {
          assert.strictEqual(group.summary.runningDetail, "", `${mode} 不计算不显示的实时详情`);
        }
      }
    }
  }

  // file_path 在长 content 之后才闭合：内容不能触发全文 parse，路径闭合后仍能显示。
  let lateRaw = '{"content":"';
  const lateFrames = [lateRaw];
  for (let index = 0; index < 8; index += 1) {
    lateRaw += "y".repeat(128);
    lateFrames.push(lateRaw);
  }
  lateRaw += '","file_path":"src/late.ts"';
  lateFrames.push(lateRaw);
  for (const frame of lateFrames) {
    // 模拟适配器按已闭合 file_path 更新可信摘要；过程计划自身不解析半截参数。
    const summarized = frame === lateRaw;
    const segments = [tool("late-write", "write", "running", {
      input: frame,
      ...(summarized ? { detail: "src/late.ts", command: "src/late.ts" } : {}),
    })];
    const { value: plan, parsed } = countFullParses(() =>
      planTurnProcess(segments, false, presentationPolicyFor("standard")),
    );
    assert.strictEqual(fullParsesOf(parsed, frame), 0, "长 content 逐帧不解析全文");
    assert.strictEqual(
      plan.groups[0]?.summary.runningDetail,
      summarized ? "src/late.ts" : "",
      "半截沿用适配器可信摘要，不显示半截原文",
    );
  }
}
console.log("turnProcess: 四档半截 write / read / edit / run_code 逐帧不解析全文 ✓");

// ---------- 13. 完整参数的查询 / 数组详情保留，无需详情时跳过解析 ----------
{
  const searchRaw = '{"queries":["alpha","beta"]}';
  for (const mode of ["compact", "standard", "detailed", "verbose"] as const) {
    const policy = presentationPolicyFor(mode);
    const { value: plan, parsed } = countFullParses(() =>
      planTurnProcess(
        [tool(`search-${mode}`, "web_search", "running", { input: searchRaw })],
        false,
        policy,
      ),
    );
    assert.strictEqual(
      fullParsesOf(parsed, searchRaw),
      mode === "standard" ? 1 : 0,
      `${mode} 只在显示实时详情时解析一次完整查询参数`,
    );
    const [group] = plan.groups;
    assert.ok(group);
    if (mode === "standard") {
      assert.strictEqual(group.summary.runningDetail, "alpha, beta", "完整 queries 数组仍拼接显示");
      assert.ok(processGroupTitle(group, policy, zh).includes("alpha, beta"));
    } else {
      assert.strictEqual(group.summary.runningDetail, "", `${mode} 不计算不显示的查询详情`);
    }
  }

  const questionsRaw = '{"questions":[{"question":"要发布吗？"}],"prompt":"后面的字符串"}';
  const questions = countFullParses(() =>
    planTurnProcess(
      [tool("question-complete", "ask_user_question", "running", { input: questionsRaw })],
      false,
      presentationPolicyFor("standard"),
    ),
  );
  assert.strictEqual(fullParsesOf(questions.parsed, questionsRaw), 1);
  assert.strictEqual(
    questions.value.groups[0]?.summary.runningDetail,
    "要发布吗？",
    "完整 questions 数组按字段优先级取题目",
  );

  const direct = summarizeProcess(
    [tool("direct-search", "web_search", "running", { input: searchRaw })],
    false,
  );
  assert.strictEqual(direct.runningDetail, "alpha, beta", "直接摘要接口仍保留完整数组详情");

  const closed = countFullParses(() =>
    summarizeProcess([tool("closed-search", "web_search", "running", { input: searchRaw })], true),
  );
  assert.strictEqual(fullParsesOf(closed.parsed, searchRaw), 0, "已结束组不计算实时详情");
  assert.strictEqual(closed.value.runningDetail, "");

  const omitted = countFullParses(() =>
    summarizeProcess(
      [tool("omitted-search", "web_search", "running", { input: searchRaw })],
      false,
      false,
    ),
  );
  assert.strictEqual(fullParsesOf(omitted.parsed, searchRaw), 0, "不需要详情时不解析完整参数");
  assert.strictEqual(omitted.value.runningDetail, "");

  const firstRaw = `{"content":"${"z".repeat(4096)}`;
  const multiple = countFullParses(() =>
    summarizeProcess([
      tool("first-running", "write", "running", { input: firstRaw }),
      tool("last-running", "bash", "running", { command: "npm test" }),
    ], false),
  );
  assert.strictEqual(fullParsesOf(multiple.parsed, firstRaw), 0, "只为最近运行工具计算详情");
  assert.strictEqual(multiple.value.runningDetail, "npm test");

}
console.log("turnProcess: 完整查询 / 数组详情保留，无需详情时跳过解析 ✓");

// ---------- 14. ToolRow：半截参数不解析全文，完整参数的大小 / 标题保留 ----------
{
  (globalThis as { window?: unknown }).window ??= {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const { ToolRow } = await import("../src/webview/components/Rows");
  const node = { open: false, openedWhileActive: false, setOpen: () => {} };
  const openNode = { open: true, openedWhileActive: false, setOpen: () => {} };
  // SSR 下 useLayoutEffect 的预期警告不进入测试输出。
  const quietly = <T,>(run: () => T): T => {
    const original = console.error;
    console.error = (...args) => {
      if (!String(args[0]).includes("useLayoutEffect does nothing on the server")) original(...args);
    };
    try {
      assert.notStrictEqual(console.error, original);
      return run();
    } finally {
      console.error = original;
    }
  };
  const renderRow = (value: ToolCallView, target = node): string =>
    quietly(() =>
      renderToStaticMarkup(
        createElement(
          TextsContext.Provider,
          { value: zh },
          createElement(ToolRow, { tool: value, node: target }),
        ),
      ),
    );
  const cases = [
    { name: "write", base: '{"file_path":"src/rows-write.ts","content":"', detail: "src/rows-write.ts" },
    { name: "read", base: '{"file_path":"src/rows-read.ts","offset":1,"limit":20,"note":"', detail: "src/rows-read.ts" },
    { name: "edit", base: '{"file_path":"src/rows-edit.ts","old_string":"a","new_string":"', detail: "src/rows-edit.ts" },
    { name: "run_code", base: '{"description":"运行行标题","code":"', detail: "运行行标题" },
  ];
  for (const item of cases) {
    let raw = item.base;
    const frames = [raw];
    for (let index = 0; index < 8; index += 1) {
      raw += "q".repeat(128);
      frames.push(raw);
    }
    for (const frame of frames) {
      const value: ToolCallView = {
        id: `rows-${item.name}`,
        name: item.name,
        title: "",
        detail: item.detail,
        command: item.detail,
        status: "running",
        input: frame,
      };
      const { value: html, parsed } = countFullParses(() => renderRow(value));
      assert.strictEqual(
        fullParsesOf(parsed, frame),
        0,
        `ToolRow ${item.name} 半截参数逐帧不 JSON.parse 全文`,
      );
      assert.ok(html.includes(item.detail), `ToolRow ${item.name} 用已闭合字段显示标题 / 摘要`);
    }
  }
  for (const name of ["subagent", "subagent_fork", "cordis_inspect", "workflow"]) {
    const input = '{"description":"文字里的 }';
    const { parsed } = countFullParses(() => renderRow({ id: name, name, title: "", status: "running", input }));
    assert.strictEqual(fullParsesOf(parsed, input), 0, `${name} 专用标题与正文不解析半截参数`);
  }
  const completeEdit = '{"file_path":"src/rows-edit.ts","old_string":"abc","new_string":"de"}';
  const editHtml = renderRow({
    id: "rows-complete-edit",
    name: "edit",
    title: "",
    detail: "src/rows-edit.ts",
    status: "running",
    input: completeEdit,
  });
  assert.ok(editHtml.includes("1KB"), "完整 edit 参数仍显示内容大小");
  const completeCode = '{"description":"运行行标题","code":"const x = 1;"}';
  const codeHtml = renderRow({
    id: "rows-complete-code",
    name: "run_code",
    title: "",
    detail: "",
    status: "running",
    input: completeCode,
  });
  assert.ok(codeHtml.includes("运行行标题"), "完整 run_code 参数仍用 description 作行标题");
  const arrayHtml = renderRow({
    id: "rows-array-input",
    name: "mystery_tool",
    title: "",
    status: "ok",
    input: "[1,2]",
  }, openNode);
  assert.ok(arrayHtml.includes("[\n  1,\n  2\n]"), "完整数组 IN 仍格式化，不降级为原文");
  const scalarHtml = renderRow({
    id: "rows-scalar-input",
    name: "mystery_tool",
    title: "",
    status: "ok",
    input: "1e2",
  }, openNode);
  assert.ok(scalarHtml.includes("100"), "完整标量 IN 仍格式化，不降级为原文");
}
console.log("turnProcess: ToolRow 半截参数不解析全文，完整参数大小 / 行标题保留 ✓");

// ---------- 15. PTC 子调用：根与平铺 subCalls 一起归类、全组去重、运行态按 startedAt ----------
{
  const view = (
    id: string,
    name: string,
    status: ToolCallView["status"] = "ok",
    extra: Partial<ToolCallView> = {},
  ): ToolCallView => ({ id, name, title: "", detail: "", status, ...extra });

  // 多种子工具按次数取前三类；同次数按首次出现顺序。
  const mixed = tool("root", "run_code", "ok", { subCalls: [
    view("read-1", "read"), view("read-2", "read"),
    view("search-1", "grep"), view("search-2", "glob"),
    view("cmd-1", "pwsh"), view("cmd-2", "bash"), view("edit", "edit"),
  ] });
  const summary = summarizeProcess([mixed, mixed, tool("read-1", "read")], true);
  assert.strictEqual(countsOf(summary), "read:2,search:2,commands:2,code:1,edit:1", "根、子与跨段调用全组去重");
  assert.strictEqual(processSummaryTitle(summary, zh), "已读取文件，已搜索代码，执行了命令等");
  assert.strictEqual(processSummaryTitle(summary, en), "Read files, searched code, ran commands, etc.");
  assert.strictEqual(countsOf(summarizeProcess([tool("r", "run_code", "ok", { subCalls: [] })], true)), "code:1");

  // 根、子调用一起参与运行态选择。并发时按时间，不按先序位置；同一时间取后者。
  const live = (rootTime?: number, readTime?: number, commandTime?: number) => {
    const root = tool("program", "run_code", "running", {
      startedAt: rootTime, detail: "program", subCalls: [
        view("file", "read", "pending", { startedAt: readTime, detail: "a.ts" }),
        view("cmd", "pwsh", "running", { startedAt: commandTime, command: "npm test" }),
      ],
    });
    const { running, runningDetail, preparing } = summarizeProcess([root], false);
    return [running, runningDetail, preparing];
  };
  assert.deepStrictEqual(live(100, 300, 200), ["read", "a.ts", true]);
  assert.deepStrictEqual(live(300, 100, 200), ["code", "program", undefined]);
  assert.deepStrictEqual(live(100, 200, 200), ["commands", "npm test", undefined]);
  assert.deepStrictEqual(live(), ["commands", "npm test", undefined]);

  // 关闭 / 简洁档不解析子调用参数；只解析最终选中的运行子调用一次。
  const hiddenRaw = '{"file_path":"src/' + "x".repeat(3000) + '.ts"}';
  const hiddenSub = tool("hidden-root", "run_code", "ok", {
    subCalls: [view("hidden-read", "read", "running", { startedAt: 200, input: hiddenRaw })],
  });
  const closedSub = countFullParses(() => summarizeProcess([hiddenSub], true));
  assert.strictEqual(fullParsesOf(closedSub.parsed, hiddenRaw), 0, "已结束组不解析子调用完整参数");
  assert.strictEqual(closedSub.value.runningDetail, "");
  const compactSub = countFullParses(() => summarizeProcess([hiddenSub], false, false));
  assert.strictEqual(fullParsesOf(compactSub.parsed, hiddenRaw), 0, "不需要实时详情时不解析子调用完整参数");
  assert.strictEqual(compactSub.value.runningDetail, "");
  const loserRaw = '{"file_path":"src/' + "y".repeat(3000) + '.ts"}';
  const winnerRaw = '{"description":"winner detail"}';
  const runningSubs = tool("live-root", "run_code", "running", {
    startedAt: 100,
    input: '{"description":"根"}',
    subCalls: [
      view("live-loser", "read", "running", { startedAt: 200, input: loserRaw }),
      view("live-winner", "write", "running", { startedAt: 300, input: winnerRaw }),
    ],
  });
  const livePlan = countFullParses(() => planTurnProcess([runningSubs], false, presentationPolicyFor("standard")));
  assert.strictEqual(fullParsesOf(livePlan.parsed, loserRaw), 0, "非最新运行子调用的完整参数不解析");
  assert.strictEqual(fullParsesOf(livePlan.parsed, winnerRaw), 1, "最新运行子调用只解析一次完整参数");
  assert.strictEqual(livePlan.value.groups[0]?.summary.running, "write");
  assert.strictEqual(livePlan.value.groups[0]?.summary.runningDetail, "winner detail");
}
console.log("turnProcess: PTC 子调用归类、去重与运行态 ✓");

console.log("\nturnProcess: all assertions passed");
