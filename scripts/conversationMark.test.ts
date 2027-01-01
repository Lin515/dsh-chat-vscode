/**
 * 会话里的分界线（压缩 / 切换模型）：何时记、挂在哪、两种界面样式各画什么。
 *
 * 切换模型以请求实际用的模型为准（`request/context`），不看 `model/selection`——
 * 后者只是「下一次想用什么」，来回改几次不该留下几条线。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionAdapter } from "../src/dsh/adapter";
import type { ChatState, InterfaceStyle, MessageView, ModelRef, Segment } from "../src/shared/chat";
import type { HostToWebview } from "../src/shared/ipc";
import { Message } from "../src/webview/components/Message";
import { upcomingModelSwitch } from "../src/webview/modelSwitch";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

function harness() {
  const messages: MessageView[] = [];
  const inUse: (ModelRef | undefined)[] = [];
  const adapter = new SessionAdapter((original) => {
    const frame = structuredClone(original) as HostToWebview;
    if (frame.type === "messages/reset") messages.splice(0, messages.length, ...frame.messages);
    else if (frame.type === "message/upsert") {
      const index = messages.findIndex((message) => message.id === frame.message.id);
      if (index < 0) messages.push(frame.message);
      else messages[index] = frame.message;
    } else if (frame.type === "patch" && "modelInUse" in frame.patch) inUse.push(frame.patch.modelInUse);
  });
  return { adapter, messages, inUse };
}

const T = Date.now();
const event = (type: string, seq: number, data: Record<string, unknown>) =>
  ({ type, seq, time: T + seq, data }) as never;
const start = (seq: number, turn: number) => event("turn/start", seq, { turn });
const end = (seq: number, turn: number) => event("turn/end", seq, { turn, reason: { kind: "done" } });
const user = (seq: number, text: string) =>
  event("user/message", seq, { id: `u${seq}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" } });
const context = (seq: number, model: string, provider = "p") => event("request/context", seq, { provider, model, contextWindow: 1000 });
const select = (seq: number, model: string) => event("model/selection", seq, { provider: "p", model });
const answer = (seq: number, turn: number, model: string, step = 0) =>
  event("assistant/message", seq, {
    turn, step,
    message: { id: `m${seq}`, role: "assistant", content: [{ type: "text", text: `答${seq}` }], source: { kind: "model", provider: "p", model } },
  });
const markOf = (segment: Segment) => (segment.kind === "notice" ? segment.mark : undefined);
const marksIn = (messages: MessageView[]) => messages.flatMap((message) => [
  ...(message.modelSwitch ? [`${message.id}>${message.modelSwitch.model}`] : []),
  ...message.segments.flatMap((segment) => {
    const mark = markOf(segment);
    return mark ? [`${message.id}#${mark.kind === "model" ? mark.model : mark.kind}`] : [];
  }),
]);

// 轮间换模型：线挂在换过之后的那条提问上；选了又选回来不算
const events = [
  start(1, 1), user(2, "一"), context(3, "a"), answer(4, 1, "a"), end(5, 1),
  select(6, "b"), select(7, "a"),
  start(8, 2), user(9, "二"), context(10, "a"), answer(11, 2, "a"), end(12, 2),
  select(13, "b"),
  start(14, 3), user(15, "三"), context(16, "b"), answer(17, 3, "b"), end(18, 3),
];
{
  const { adapter, messages, inUse } = harness();
  for (const item of events) adapter.applyEvent(item);
  assert.deepStrictEqual(inUse.map((entry) => entry?.model), ["a", "b"], "只在真正换了的时候报「正在用的」，选择本身不算");
  assert.deepStrictEqual(marksIn(messages), ["u:15>b"], "只有真正换了模型的那一轮有分界");

  const replay = harness();
  replay.adapter.applyFrame({
    type: "snapshot", cursor: 18, hasMore: false,
    records: events.map((item) => ({ type: "event", event: item })),
  } as never);
  assert.deepStrictEqual(marksIn(replay.messages), ["u:15>b"], "重载窗口后分界还在同一处");
  assert.strictEqual(replay.inUse.at(-1)?.model, "b", "重放是静默的，结束后要补报正在用的模型");
  assert.strictEqual(replay.adapter.stickyState().modelInUse?.model, "b", "首帧快照也读得到");
}
console.log("conversationMark: 轮间换模型挂在提问上，来回选不算，重放一致 ✓");

// 轮次中途换模型：记成助手消息里的一段；同名模型换了服务商也算
{
  const { adapter, messages } = harness();
  for (const item of [start(1, 1), user(2, "一"), context(3, "a"), answer(4, 1, "a"), context(5, "a", "q"), answer(6, 1, "a", 1)]) {
    adapter.applyEvent(item);
  }
  assert.strictEqual(marksIn(messages)[0], "a:1#a", "中途换的线画在它发生的位置");
}
console.log("conversationMark: 轮次中途换模型画在原位 ✓");

// 刚选、还没用上：立刻在末尾画；发出去后挂到那条提问上；用上了就交给宿主记下的那条
{
  const ref = (model: string) => ({ provider: "p", model });
  const at = (choice: string | undefined, submitted: boolean, rows: MessageView[], inUse: string | null = "a", current = choice) =>
    upcomingModelSwitch({
      modelChoice: choice ? { ...ref(choice), submitted } : undefined,
      modelInUse: inUse ? ref(inUse) : undefined,
      model: current ? { ...ref(current), label: current } : undefined,
    } as Pick<ChatState, "modelChoice" | "modelInUse" | "model">, rows);
  const mark = { kind: "model", ...ref("b") };
  const ask: MessageView = { id: "u:1", role: "user", ts: T, text: "问", segments: [] };
  const reply: MessageView = { id: "a:1", role: "assistant", ts: T, segments: [{ kind: "text", id: "t", text: "答" }] };
  const next: MessageView = { ...ask, id: "u:2" };
  const shell: MessageView = { id: "a:2", role: "assistant", ts: T, streaming: true, segments: [] };

  assert.deepStrictEqual(at("b", false, [ask, reply]), { mark }, "选完立刻画在末尾");
  assert.strictEqual(at("a", false, [ask, reply]), undefined, "换回原来的就没有了");
  assert.strictEqual(at(undefined, false, [ask, reply], "a", "b"), undefined, "不是用户在这里选的（如退回部署默认）不画");
  assert.strictEqual(at("b", true, [ask, reply], "a", "c"), undefined, "别处又换成了第三个，旧选择不再画");
  assert.strictEqual(at("b", true, [], null), undefined, "还没发过请求的新会话不画");
  assert.deepStrictEqual(at("b", false, [ask, reply, next, shell]), { mark }, "等回答时才选的，不算在已发出的那条提问上");
  assert.deepStrictEqual(at("b", false, [ask, reply, { ...next, sendState: "sending" }]), { mark, messageId: "u:2" }, "发出去的那一刻就挂到提问上");
  assert.deepStrictEqual(at("b", true, [ask, reply, next, shell]), { mark, messageId: "u:2" }, "请求还没开始时留在提问上");
  assert.strictEqual(
    at("b", true, [ask, reply, { ...next, modelSwitch: { kind: "model", ...ref("b") } }, shell]), undefined,
    "宿主已记下同一条时不重复",
  );
  assert.strictEqual(at("b", true, [ask, reply, next, shell], "b"), undefined, "用上以后不再画");
}
console.log("conversationMark: 选完立刻画、发出后不跳、用上后不重复 ✓");

// 压缩：带上摘要正文
{
  const { adapter, messages } = harness();
  for (const item of [start(1, 1), user(2, "一"), context(3, "a"), event("compaction/summary", 4, { summary: [{ type: "text", text: "## 摘要" }] })]) {
    adapter.applyEvent(item);
  }
  const mark = messages.flatMap((message) => message.segments).map(markOf).find((entry) => entry !== undefined);
  assert.deepStrictEqual(mark, { kind: "compacted", summary: "## 摘要" });
}
console.log("conversationMark: 压缩带摘要 ✓");

// 渲染：Claude Code 样式画波浪线；默认样式不画模型线，压缩仍是原来的一行提示
{
  const message: MessageView = {
    id: "a:1", role: "assistant", ts: T, endedAt: T, streaming: false,
    segments: [
      { kind: "notice", id: "c", level: "info", text: "@compacted", mark: { kind: "compacted", summary: "正文" } },
      { kind: "notice", id: "m", level: "info", text: "b", mark: { kind: "model", provider: "p", model: "b" } },
      { kind: "text", id: "t", text: "好" },
    ],
  };
  const prompt: MessageView = { id: "u:1", role: "user", ts: T, text: "问", segments: [], modelSwitch: { kind: "model", provider: "p", model: "b" } };
  const html = (view: MessageView, interfaceStyle: InterfaceStyle) => renderToStaticMarkup(
    createElement(TextsContext.Provider, { value: dictionaryFor("zh") },
      createElement(Message, { message: view, interfaceStyle, modelName: (_provider: string, model: string) => `服务商/${model}` })),
  );
  const look = html(message, "claude-code");
  assert.strictEqual(look.match(/class="conversation-mark"/g)?.length, 2);
  assert.match(look, /<button[^>]*aria-expanded="false"[^>]*>上下文已压缩/, "有摘要的压缩线可以展开");
  assert.match(look, /已切换到 服务商\/b/);
  assert.match(html(prompt, "claude-code"), /已切换到 服务商\/b[\s\S]*class="bubble/, "线在提问上方");
  const plain = html(message, "dsh");
  assert.doesNotMatch(plain, /conversation-mark|已切换到/, "默认样式不画分界线");
  assert.match(plain, /notice-content">上下文已压缩/, "默认样式的压缩提示不变");
  assert.doesNotMatch(html(prompt, "dsh"), /已切换到/);
}
console.log("conversationMark: 两种样式的呈现 ✓");

console.log("\nconversationMark: all assertions passed");
