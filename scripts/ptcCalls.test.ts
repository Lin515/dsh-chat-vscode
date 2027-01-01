/**
 * PTC（`run_code`）子派发接入聊天视图：宿主投影 → JSON 过线 → 生产 reducer。
 *
 * 口径来自官方 0.4.1-alpha.1 `ui-chat` 的 tool-call 折叠：子调用按首次挂接顺序
 * 平铺挂在根 `run_code` 的 `subCalls` 下，id = subCallId、parentCallId 保留；
 * 实时与历史重放同路；重复 start 去重、无 start 的 result 仍成立、并发不按完成顺序；
 * 轮次关闭时未结算子调用与根一起收成 stopped；子调用不登记根产物、不抢根状态，
 * 相对参数不产生打开动作，行号与差异可单独展示。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { SessionAdapter } from "../src/dsh/adapter";
import type { MessageView, ToolCallView } from "../src/shared/chat";
import type { HostToWebview } from "../src/shared/ipc";
import { jsonSafeFrame } from "../src/shared/wire";
import { initialState, reducer } from "../src/webview/state";

function harness() {
  const frames: HostToWebview[] = [];
  let state = initialState;
  const adapter = new SessionAdapter((frame) => {
    const received = JSON.parse(JSON.stringify(jsonSafeFrame(frame))) as HostToWebview;
    frames.push(received);
    state = reducer(state, received);
  });
  const messages = () => adapter.snapshotMessages();
  const assertSynced = () => assert.deepStrictEqual(state.messages, JSON.parse(JSON.stringify(messages())),
    "界面经 JSON 增量归约后必须与宿主完整快照一致");
  const tool = (callId: string): ToolCallView | undefined => {
    for (const message of messages()) {
      for (const segment of message.segments) {
        if (segment.kind === "tool" && segment.tool.id === callId) return segment.tool;
      }
    }
    return undefined;
  };
  const message = (id = "a:1"): MessageView => {
    const found = messages().find((candidate) => candidate.id === id);
    assert.ok(found, `应存在消息 ${id}`);
    return found;
  };
  return { adapter, frames, messages, tool, message, assertSynced, view: () => state };
}

let seq = 0;
function wire(type: string, data: unknown, extra: Record<string, unknown> = {}) {
  seq += 1;
  return { type, seq, time: 1_789_147_200_000 + seq, data, ...extra };
}

function call(adapter: SessionAdapter, callId: string, name: string, args: Record<string, unknown>): void {
  adapter.applyEvent(wire("tool/call", { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) }));
}

function result(adapter: SessionAdapter, callId: string, options: { meta?: unknown; isError?: boolean } = {}): void {
  adapter.applyEvent(wire("tool/result", {
    turn: 1,
    step: 1,
    ...(options.meta === undefined ? {} : { meta: options.meta }),
    message: {
      source: { kind: "tool", callId },
      role: "tool",
      content: [{ type: "text", text: options.isError ? "boom" : "ok" }],
      isError: options.isError === true,
    },
  }));
}

function dispatchStart(
  adapter: SessionAdapter,
  root: string, parent: string, sub: string, name: string, args: Record<string, unknown>,
): void {
  adapter.applyEvent(wire("tool/ptc-dispatch-start", {
    rootCallId: root, parentCallId: parent, subCallId: sub, name, arguments: args,
  }));
}

function dispatchResult(
  adapter: SessionAdapter,
  root: string, parent: string, sub: string, name: string, args: Record<string, unknown>,
  options: { text?: string; isError?: boolean; error?: unknown; meta?: unknown } = {},
): void {
  adapter.applyEvent(wire("tool/ptc-dispatch", {
    rootCallId: root,
    parentCallId: parent,
    subCallId: sub,
    name,
    arguments: args,
    isError: options.isError === true,
    ...(options.error === undefined ? {} : { error: options.error }),
    ...(options.meta === undefined ? {} : { meta: options.meta }),
    content: [{ type: "text", text: options.text ?? "" }],
  }));
}

function subcall(h: ReturnType<typeof harness>, root: string, id: string): ToolCallView | undefined {
  return h.tool(root)?.subCalls?.find((sub) => sub.id === id);
}

// ---------- 1. 实时：子调用挂进根 subCalls，不改成根状态，也不另建顶层段 ----------
{
  const { adapter, frames, tool, message, assertSynced } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }));
  call(adapter, "root", "run_code", { code: "return 1", description: "Run program" });
  const rootRef = tool("root")!;
  assert.strictEqual(tool("root")!.subCalls, undefined, "没有子调用时省略 subCalls");
  dispatchStart(adapter, "root", "root", "root:ptc:1", "bash", { command: "ls notes", description: "List notes" });
  assert.strictEqual(rootRef.subCalls?.length, 1, "根工具快照引用同步更新");
  assert.strictEqual(rootRef.subCalls![0].id, "root:ptc:1");
  assert.strictEqual(rootRef.subCalls![0].parentCallId, "root");
  assert.strictEqual(rootRef.subCalls![0].status, "running");
  assert.strictEqual(rootRef.status, "running", "子调用运行不改变根状态");
  assert.strictEqual(message().segments.filter((s) => s.kind === "tool").length, 1, "不另建顶层工具段");
  dispatchResult(adapter, "root", "root", "root:ptc:1", "bash", { command: "ls notes", description: "List notes" }, { text: "demo.txt" });
  const sub = rootRef.subCalls![0];
  assert.strictEqual(sub.status, "ok");
  assert.strictEqual(sub.output, "demo.txt");
  assert.ok(sub.card && sub.card.kind === "terminal", "复用终端卡投影");
  assert.deepStrictEqual(frames.filter(f => f.type === "message/subCalls")
    .map(f => [f.segmentId, f.index, f.insert, f.subCalls[0].status]),
    [["tool:root", 0, true, "running"], ["tool:root", 0, false, "ok"]]);
  assertSynced();
  result(adapter, "root");
  assert.strictEqual(tool("root")!.status, "ok");
  assert.strictEqual(tool("root")!.subCalls?.length, 1, "根结果结算保留子调用");
  dispatchStart(adapter, "root", "root", "root:ptc:2", "grep", { pattern: "x" });
  assert.strictEqual(tool("root")!.status, "ok", "根已结算后到达的子调用不污染根状态");
  assert.strictEqual(tool("root")!.subCalls?.length, 2, "根已结算后到达的子调用仍挂入");
  assert.strictEqual(message().segments.filter((s) => s.kind === "tool").length, 1);
  assertSynced();
}
console.log("ptcCalls: 实时子调用挂载 / 根状态隔离 / 根结果后到达 ✓");

// ---------- 2. 无 start 结果、无根 call 的根结果、历史重放一致 ----------
{
  const events = [
    wire("turn/start", { turn: 1 }),
    wire("tool/ptc-dispatch", {
      rootCallId: "root", parentCallId: "root", subCallId: "root:ptc:1", name: "read",
      arguments: { file_path: "a.ts" }, isError: false, content: [{ type: "text", text: "contents" }],
      meta: { path: "/exec/a.ts" },
    }),
    wire("tool/result", {
      turn: 1, step: 1,
      message: { source: { kind: "tool", callId: "root" }, role: "tool", content: [{ type: "text", text: "root done" }] },
    }),
  ];
  const live = harness();
  for (const event of events) live.adapter.applyEvent(event);
  assert.strictEqual(live.tool("root:ptc:1"), undefined, "子调用不冒充顶层工具行");
  assert.strictEqual(live.tool("root")!.status, "ok");
  assert.strictEqual(live.tool("root")!.subCalls?.length, 1, "无 start 的 result 仍挂成子调用");
  assert.strictEqual(live.tool("root")!.subCalls![0].status, "ok");
  assert.strictEqual(live.tool("root")!.subCalls![0].filePath, "/exec/a.ts");
  const replay = harness();
  replay.adapter.applyFrame({ type: "snapshot", header: { version: 1, id: "ptc", createdAt: 1 }, cursor: seq, hasMore: false, records: events.map((event) => ({ type: "event", event })), projections: { asOfSeq: seq, values: {} } });
  assert.deepStrictEqual(replay.tool("root")?.subCalls, live.tool("root")?.subCalls, "历史重放得到同一份子调用投影");
  assert.strictEqual(replay.messages().length, live.messages().length);
  const prepend = harness();
  prepend.adapter.applyFrame({ type: "snapshot", header: { version: 1, id: "ptc", createdAt: 1 }, cursor: seq, hasMore: true, records: events.map((event) => ({ type: "event", event })), projections: { asOfSeq: seq, values: {} } });
  prepend.adapter.prependRecords([{ type: "event", event: { type: "turn/start", seq: 1, time: 1, data: { turn: 1 } } }], false);
  assert.strictEqual(prepend.tool("root")?.subCalls?.length, 1, "整体重折保留子调用");
  for (const h of [live, replay, prepend]) {
    assert.ok(!h.frames.some(f => f.type === "message/subCalls"), "无根时暂存，历史重放不逐项过线");
    h.assertSynced();
    dispatchStart(h.adapter, "root", "root", "late", "read", { file_path: "late.ts" });
    h.assertSynced();
  }
}
console.log("ptcCalls: 无 start 结果 / 缺根 call / 历史重放与重折 ✓");

// ---------- 3. 重放去重、首次挂接顺序、并发与嵌套身份 ----------
{
  const { adapter, tool, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "a", "read", { file_path: "a" });
  dispatchStart(adapter, "root", "root", "b", "read", { file_path: "b" });
  dispatchStart(adapter, "root", "root", "a", "read", { file_path: "a" });
  dispatchResult(adapter, "root", "root", "b", "read", { file_path: "b" }, { text: "b first" });
  dispatchResult(adapter, "root", "root", "b", "read", { file_path: "b" }, { text: "b second" });
  dispatchStart(adapter, "root", "a", "n", "grep", { pattern: "x" });
  dispatchResult(adapter, "root", "root", "a", "read", { file_path: "a" }, { text: "a done" });
  dispatchResult(adapter, "root", "a", "n", "grep", { pattern: "x" }, { text: "n done" });
  dispatchResult(adapter, "root", "root", "a", "read", { file_path: "a" }, { text: "a final" });
  const subs = tool("root")!.subCalls!;
  assert.deepStrictEqual(subs.map((s) => s.id), ["a", "n", "b"], "先序首次挂接顺序，不按完成顺序");
  assert.deepStrictEqual(subs.map((s) => s.parentCallId), ["root", "a", "root"]);
  assert.strictEqual(subs[0].output, "a final", "重复 result 覆盖同一子调用");
  assert.strictEqual(subs[2].output, "b second");
  assert.strictEqual(subs.length, 3, "重复 start 不重复挂接");
  assertSynced();
}
console.log("ptcCalls: 去重 / 先序并发顺序 / 嵌套身份 ✓");

// ---------- 4. 环与改挂拒绝、游离子树后续收养 ----------
{
  const { adapter, tool, frames, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "a", "read", { file_path: "a" });
  dispatchStart(adapter, "root", "a", "b", "read", { file_path: "b" });
  dispatchStart(adapter, "root", "b", "a", "read", { file_path: "a" });
  dispatchStart(adapter, "root", "b", "b", "read", { file_path: "b" });
  dispatchStart(adapter, "root", "b", "root", "read", { file_path: "root" });
  dispatchStart(adapter, "root", "other", "b", "read", { file_path: "b" });
  assert.deepStrictEqual(tool("root")!.subCalls!.map((s) => s.id), ["a", "b"], "环 / 自引用 / 改挂均被拒");
  dispatchResult(adapter, "root", "detached", "d", "read", { file_path: "d" }, { text: "adopted" });
  assert.strictEqual(tool("root")!.subCalls?.length, 2, "未挂到根的游离子树暂不呈现");
  dispatchStart(adapter, "root", "root", "detached", "bash", { command: "ls", description: "list" });
  assert.deepStrictEqual(tool("root")!.subCalls!.map((s) => s.id), ["a", "b", "detached", "d"], "收养时保留已挂好的子树");
  assert.strictEqual(tool("root")!.subCalls![3].status, "ok");
  const adoption = frames.at(-1);
  assert.ok(adoption?.type === "message/subCalls" && adoption.insert && adoption.index === 2);
  assert.deepStrictEqual(adoption.subCalls.map(s => s.id), ["detached", "d"]);
  assertSynced();
}
console.log("ptcCalls: 环 / 改挂拒绝与游离子树收养 ✓");

// ---------- 5. 失败 / 取消 / 停止，根与子互不污染 ----------
{
  const { adapter, tool, assertSynced } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }));
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "a", "read", { file_path: "a" });
  dispatchStart(adapter, "root", "root", "b", "read", { file_path: "b" });
  dispatchResult(adapter, "root", "root", "a", "read", { file_path: "a" }, { text: "denied", isError: true, error: { name: "ToolError", code: "DENIED" } });
  assert.strictEqual(tool("root")!.subCalls![0].status, "error");
  assert.strictEqual(tool("root")!.status, "running", "子调用失败不污染根状态");
  adapter.applyEvent(wire("turn/end", { turn: 1, reason: { kind: "aborted" } }));
  assert.strictEqual(tool("root")!.status, "stopped", "根未结算收成 stopped");
  assert.strictEqual(tool("root")!.subCalls![0].status, "error", "已失败子调用不被中断覆盖");
  assert.strictEqual(tool("root")!.subCalls![1].status, "stopped", "未结算子调用随轮次收成 stopped");
  assert.ok(tool("root")!.subCalls![1].endedAt, "合成中断带结束时刻");
  assertSynced();
}
{
  const { adapter, tool } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }));
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "a", "read", { file_path: "a" });
  result(adapter, "root");
  assert.strictEqual(tool("root")!.status, "ok");
  adapter.applyEvent(wire("turn/end", { turn: 1, reason: { kind: "completed" } }));
  assert.strictEqual(tool("root")!.status, "ok", "根已结算不被子调用中断改写");
  assert.strictEqual(tool("root")!.subCalls![0].status, "stopped", "根已结算仍要收掉运行中的子调用");
}
{
  const { adapter, tool } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }));
  call(adapter, "root", "run_code", { code: "x" });
  dispatchResult(adapter, "root", "root", "a", "bash", { command: "ls", description: "x" }, { text: "", isError: true, error: { name: "Interrupted", code: "interrupted" } });
  assert.strictEqual(tool("root")!.subCalls![0].status, "stopped", "error.code=interrupted 按 stopped 呈现");
}
console.log("ptcCalls: 失败 / 取消 / 停止与根子状态隔离 ✓");

// ---------- 6. 复用投影但收紧根级动作：产物 / 相对路径 / diff / 终端目录 ----------
{
  const { adapter, tool, message } = harness();
  adapter.sessionCwd = "/work";
  call(adapter, "root", "run_code", { code: "x" });
  dispatchResult(adapter, "root", "root", "w1", "write", { file_path: "rel.ts", content: "x" }, { meta: { path: "/exec/rel.ts" } });
  dispatchResult(adapter, "root", "root", "w2", "write", { file_path: "rel2.ts", content: "x" });
  dispatchResult(adapter, "root", "root", "e1", "edit", { file_path: "rel.ts", old_string: "a", new_string: "b" }, { meta: { diffs: [{ path: "rel.ts", oldText: "a", newText: "actual" }] } });
  dispatchResult(adapter, "root", "root", "t1", "bash", { command: "pwd", workdir: "sub", description: "inspect" }, { text: "/work" });
  const subs = tool("root")!.subCalls!;
  assert.strictEqual(subs[0].filePath, "/exec/rel.ts", "绝对记录值可打开");
  assert.strictEqual(subs[1].filePath, undefined, "嵌套相对参数不成为打开目标");
  assert.ok(subs[2].diff?.[0].lines.some(line => line.text === "actual"), "展示真实差异而非参数预览");
  assert.strictEqual(subs[2].filePath, undefined, "差异内相对路径不成为打开目标");
  assert.ok(subs[3].card && subs[3].card.kind === "terminal");
  assert.strictEqual(subs[3].card!.cwd, undefined, "嵌套终端不借会话目录回退");
  assert.strictEqual(message().produced, undefined, "子调用不登记根产物");
  call(adapter, "root2", "write", { file_path: "root.ts", content: "x" });
  result(adapter, "root2", { meta: { path: "/exec/root.ts" } });
  assert.deepStrictEqual(message().produced?.map((p) => p.path), ["/exec/root.ts"], "根调用产物登记不受影响");
}
console.log("ptcCalls: 根产物 / 相对路径 / diff / 终端目录保护 ✓");

// ---------- 7. 畸形事件安全忽略，不产生工具段 ----------
{
  const { adapter, messages } = harness();
  for (const data of [
    null,
    {},
    { rootCallId: "", parentCallId: "root", subCallId: "s", name: "read", arguments: {} },
    { rootCallId: "root", parentCallId: "root", subCallId: "s" },
  ]) {
    adapter.applyEvent(wire("tool/ptc-dispatch-start", data));
  }
  assert.deepStrictEqual(messages(), [], "畸形子派发不建消息 / 工具行");
}
console.log("ptcCalls: 畸形事件安全忽略 ✓");

// 同一子调用的图片可同步命中缓存，也可能在新结果之后才返回。
{
  const { adapter, tool, frames, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x" });
  dispatchResult(adapter, "root", "root", "other", "read", {}, { text: "other body" });
  frames.length = 0;
  const image = (id: string) => adapter.applyEvent(wire("tool/ptc-dispatch", {
    rootCallId: "root", parentCallId: "root", subCallId: "img", name: "read_image",
    arguments: { file_path: "shot.png" }, isError: false,
    content: [{ type: "image", attachment: { attachmentId: id, mediaType: "image/png" } }],
  }));
  const pending: ((images: string[]) => void)[] = [];
  adapter.loadImages = (_, done) => pending.push(done);
  image("first");
  adapter.loadImages = (_, done) => done(["data:image/png;base64,Yg=="]);
  image("second");
  pending[0](["data:image/png;base64,YQ=="]);
  assert.deepStrictEqual(tool("root")?.subCalls?.[1]?.images, ["data:image/png;base64,Yg=="], "旧回调不能覆盖新结果");
  assert.strictEqual(tool("root")?.images, undefined);
  assert.strictEqual(frames.length, 2, "同步图片不重复发帧，过期回调不发帧");
  assertSynced();
  adapter.loadImages = (_, done) => pending.push(done);
  image("third");
  assertSynced();
  pending[1](["data:image/png;base64,Yw=="]);
  assert.strictEqual(frames.length, 4);
  assert.ok(frames.every(f => f.type === "message/subCalls" && f.index === 1 && f.subCalls.length === 1),
    "图片占位和回填都不能重发其他子项");
  assertSynced();
}

// 插入子树会移动后续兄弟的位置。过线后按新位置整项替换，不能把旧结果的可选字段留下。
{
  const { adapter, frames, view, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "a", "run_code", {});
  const args = { file_path: "relative.ts" };
  dispatchResult(adapter, "root", "root", "b", "read", args, { meta: { path: "/exec/b.ts" } });
  const children = () => {
    const root = view().messages[0].segments[0];
    assert.ok(root.kind === "tool" && root.tool.subCalls);
    return root.tool.subCalls;
  };
  const before = children();
  dispatchStart(adapter, "root", "a", "nested", "read", args);
  assertSynced();
  assert.strictEqual(before.length, 2, "不能修改旧状态的清单");
  assert.strictEqual(children()[2], before[1], "插入时复用未变化的兄弟");
  dispatchResult(adapter, "root", "root", "b", "read", args, { isError: true, text: "failed" });
  assertSynced();
  assert.strictEqual(children()[2].filePath, undefined);
  assert.strictEqual(before[1].filePath, "/exec/b.ts");
  const update = frames.at(-1);
  assert.ok(update?.type === "message/subCalls" && !update.insert && update.index === 2);
  for (const invalid of [{ index: 0 }, { index: -1 }, { index: 3 }, { index: 4, insert: true },
    { messageId: "missing" }, { segmentId: "missing" }]) {
    const state = view();
    assert.deepStrictEqual(reducer(state, { ...update, ...invalid }).messages, state.messages,
      "错误位置或目标不能修改其他子项");
  }
}

// 本地问卷判定原地更新子项；应在独立问卷卡摘除前送达，不依赖后续整条消息刷新。
{
  const { adapter, frames, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x" });
  const items = [{ id: "q", question: "Pick", options: [{ label: "A" }] }];
  dispatchStart(adapter, "root", "root", "ask", "ask_user_question", { questions: items });
  adapter.addQuestion({ requestId: "req", items, state: "waiting" });
  frames.length = 0;
  adapter.resolveQuestion("req", { q: { selected: ["A"] } });
  const answer = frames[0];
  assert.ok(answer?.type === "message/subCalls" && !answer.insert && answer.subCalls[0].question?.state === "answered");
  assertSynced();
}

// 固定正文尺寸，只计子调用阶段；不能将累计正文、根程序输入或其他子项随帧重复发送。
{
  const { adapter, frames, assertSynced } = harness();
  call(adapter, "root", "run_code", { code: "x".repeat(8192) });
  frames.length = 0;
  const text = "a".repeat(8192);
  const count = 20;
  for (let i = 0; i < count; i++) {
    const args = { file_path: `${i}.ts` };
    dispatchStart(adapter, "root", "root", `r${i}`, "read", args);
    dispatchResult(adapter, "root", "root", `r${i}`, "read", args, { text });
  }
  assert.strictEqual(frames.length, 2 * count);
  assert.ok(frames.every(f => f.type === "message/subCalls" && f.subCalls.length === 1));
  const bytes = Buffer.byteLength(JSON.stringify(frames));
  assert.ok(bytes < 2 * count * text.length, `增量过线不应超过有效正文两倍，实际 ${bytes} 字节`);
  assertSynced();
}
console.log("ptcCalls: 增量定位 / 整项替换 / 传输量上限 ✓");

// 结算字段按 0.4.1-alpha.1 契约逐字段校验：畸形事件实时与重放都安全跳过。
{
  const root = { rootCallId: "root", parentCallId: "root" };
  const badBase = { ...root, subCallId: "bad", name: "read", arguments: { file_path: "bad.ts" } };
  const pendingBase = { ...root, subCallId: "pending", name: "read", arguments: { file_path: "pending.ts" } };
  const malformed: unknown[] = [
    { ...badBase, isError: "true", content: [{ type: "text", text: "x" }] },
    { ...badBase, isError: "false", content: [{ type: "text", text: "x" }] },
    { ...badBase, isError: 0, content: [] },
    { ...badBase, content: [] },
    { ...badBase, isError: false, content: "not-array" },
    { ...badBase, isError: false, content: { type: "text", text: "x" } },
    { ...badBase, isError: false, content: null },
    { ...badBase, isError: false },
    { ...badBase, isError: false, content: [{ type: "text", text: { toString: "invalid" } }] },
    { ...badBase, isError: false, content: [{ type: "text", text: 42 }] },
    { ...badBase, isError: false, content: [{ type: "reasoning", text: null }] },
    { ...badBase, isError: false, content: [null] },
    { ...badBase, isError: false, content: ["text"] },
    { ...badBase, isError: false, content: [{ text: "missing type" }] },
    { ...badBase, isError: false, content: [{ type: 42, text: "x" }] },
    { ...badBase, isError: false, content: [{ type: "image" }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: "x" } }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: 42, mediaType: "image/png" } }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: "x", mediaType: "image/png", bytes: "1" } }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: "x", mediaType: "image/png", width: 0 } }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: "x", mediaType: "image/png", originalDimensions: { width: 1 } } }] },
    { ...badBase, isError: false, content: [{ type: "image", offloaded: false, attachment: { attachmentId: "x", mediaType: "image/png" } }] },
    { ...badBase, isError: false, content: [{ type: "image", attachment: { attachmentId: "x", mediaType: "text/html" } }] },
    { ...badBase, isError: false, content: [{ type: "file", attachment: { attachmentId: "x", name: 42 } }] },
    { ...badBase, isError: false, content: [{ type: "file", attachment: { attachmentId: "x", name: "a.bin", bytes: -1 } }] },
    { ...badBase, isError: false, content: [{ type: "tool-call", id: "x", name: "bash" }] },
    { ...badBase, isError: true, content: [], error: "boom" },
    { ...badBase, isError: true, content: [], error: null },
    { ...badBase, isError: true, content: [], error: {} },
    { ...badBase, isError: true, content: [], error: { name: "X" } },
    { ...badBase, isError: true, content: [], error: { name: "X", code: 1 } },
    { ...badBase, isError: true, content: [], error: { name: "X", code: "Y", reason: 1 } },
    { ...badBase, isError: false, content: [], error: { name: "ToolError", code: "DENIED" } },
    { ...badBase, isError: false, content: [], arguments: undefined },
  ];
  const events = [
    wire("turn/start", { turn: 1 }),
    wire("tool/call", { turn: 1, step: 1, callId: "root", name: "run_code", arguments: JSON.stringify({ code: "x" }) }),
    wire("tool/ptc-dispatch-start", pendingBase),
    ...malformed.map((data) => wire("tool/ptc-dispatch", data)),
    wire("tool/ptc-dispatch", { ...pendingBase, isError: "true", content: [{ type: "text", text: "should not settle" }] }),
    wire("tool/ptc-dispatch", { ...pendingBase, isError: false, content: [], error: { name: "Interrupted", code: "interrupted" } }),
    wire("tool/ptc-dispatch", { ...pendingBase, isError: false, content: [{ type: "text", text: { broken: true } }] }),
    wire("tool/ptc-dispatch-start", { ...root, subCallId: "bad-start", name: "read" }),
    wire("tool/ptc-dispatch-start", { ...root, subCallId: "bad-start", name: "read", arguments: () => {} }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "no-start-error", name: "bash", arguments: { command: "x", description: "x" },
      isError: true, error: { name: "ToolError", code: "DENIED", reason: "denied detail" }, content: [],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "plain-error", name: "read", arguments: { file_path: "plain.ts" },
      isError: true, content: [{ type: "text", text: "plain failure" }],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "empty", name: "read", arguments: { file_path: "empty.ts" },
      isError: false, content: [],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "interrupted", name: "read", arguments: { file_path: "stop.ts" },
      isError: true, error: { name: "Interrupted", code: "interrupted" }, content: [],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "image-ok", name: "read_image", arguments: { file_path: "shot.png" },
      isError: false, meta: [1, "x", null],
      content: [{
        type: "image",
        attachment: {
          attachmentId: "sha256:img", mediaType: "image/png", bytes: 3, width: 1, height: 1,
          name: "shot.png", originalDimensions: { width: 2, height: 2 }, coordinateSpace: { width: 1, height: 1 },
        },
      }],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "file-ok", name: "read", arguments: { file_path: "a.bin" },
      isError: false, content: [{ type: "file", attachment: { attachmentId: "sha256:f", name: "a.bin", bytes: 3 } }],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "reasoning-ok", name: "read", arguments: { file_path: "r.ts" },
      isError: false, content: [{ type: "reasoning", text: "thinking" }],
    }),
    wire("tool/ptc-dispatch", {
      ...root, subCallId: "future-ok", name: "read", arguments: { file_path: "future.ts" },
      isError: false, content: [{ type: "future-block", payload: { nested: true } }],
    }),
  ];
  const live = harness();
  assert.doesNotThrow(() => { for (const event of events) live.adapter.applyEvent(event); });
  const replay = harness();
  const lastSeq = events[events.length - 1].seq;
  assert.doesNotThrow(() => replay.adapter.applyFrame({
    type: "snapshot", header: { version: 1, id: "ptc-invalid", createdAt: 1 }, cursor: lastSeq, hasMore: false,
    records: events.map((event) => ({ type: "event", event })), projections: { asOfSeq: lastSeq, values: {} },
  }));
  const liveSubs = live.tool("root")?.subCalls ?? [];
  const byId = new Map(liveSubs.map((sub) => [sub.id, sub]));
  assert.strictEqual(byId.has("bad"), false, "畸形结算不建立子调用");
  assert.strictEqual(byId.has("bad-start"), false, "畸形 start 不建立子调用");
  assert.strictEqual(byId.get("pending")?.status, "running", "畸形结算不改写在途子调用");
  assert.strictEqual(byId.get("pending")?.output, undefined, "畸形结算不写入输出");
  assert.strictEqual(byId.get("no-start-error")?.status, "error", "无 start 的合法错误仍挂入");
  assert.strictEqual(byId.get("no-start-error")?.output, "", "空内容错误正文为空");
  assert.strictEqual(byId.get("plain-error")?.status, "error", "无 error 对象的合法 isError 仍成立");
  assert.strictEqual(byId.get("plain-error")?.output, "plain failure");
  assert.strictEqual(byId.get("empty")?.status, "ok", "空内容合法");
  assert.strictEqual(byId.get("empty")?.output, "");
  assert.strictEqual(byId.get("interrupted")?.status, "stopped", "合法中断错误仍按 stopped 呈现");
  assert.strictEqual(byId.get("image-ok")?.status, "ok", "合法图片与可选字段不被误杀");
  assert.strictEqual(byId.get("file-ok")?.status, "ok", "合法文件块不被误杀");
  assert.strictEqual(byId.get("reasoning-ok")?.status, "ok", "合法思考块不被误杀");
  assert.strictEqual(byId.get("future-ok")?.status, "ok", "扩展词汇表的未知内容块仍合法");
  assert.deepStrictEqual(replay.tool("root")?.subCalls, live.tool("root")?.subCalls,
    "历史重放对畸形过滤与实时一致");
  live.assertSynced();
  replay.assertSynced();
}
console.log("ptcCalls: 结算字段结构校验 / 实时与重放拒绝畸形 ✓");

// ---------- step/end 只中断所属 turn+step 的在途 PTC 子调用；实时与重放同路 ----------
{
  const before = [
    wire("turn/start", { turn: 1 }),
    wire("step/start", { turn: 1, step: 1 }),
    wire("tool/call", {
      turn: 1, step: 1, callId: "root1", name: "run_code", arguments: JSON.stringify({ code: "r1" }),
    }),
    wire("tool/ptc-dispatch-start", {
      rootCallId: "root1", parentCallId: "root1", subCallId: "r1:read", name: "read",
      arguments: { file_path: "a.ts" },
    }),
    wire("tool/ptc-dispatch", {
      rootCallId: "root1", parentCallId: "root1", subCallId: "r1:ok", name: "read",
      arguments: { file_path: "b.ts" }, isError: false, content: [{ type: "text", text: "valid" }],
    }),
    wire("tool/call", {
      turn: 1, step: 1, callId: "plain", name: "read", arguments: JSON.stringify({ file_path: "plain.ts" }),
    }),
    // 故意不发 step/start：根归属必须取 tool/call 自带的 turn/step，而不是当前 step 记忆。
    wire("tool/call", {
      turn: 1, step: 2, callId: "root2", name: "run_code", arguments: JSON.stringify({ code: "r2" }),
    }),
    wire("tool/ptc-dispatch-start", {
      rootCallId: "root2", parentCallId: "root2", subCallId: "r2:read", name: "read",
      arguments: { file_path: "c.ts" },
    }),
    wire("turn/start", { turn: 2 }),
    wire("step/start", { turn: 2, step: 1 }),
    wire("tool/call", {
      turn: 2, step: 1, callId: "root3", name: "run_code", arguments: JSON.stringify({ code: "r3" }),
    }),
    wire("tool/ptc-dispatch-start", {
      rootCallId: "root3", parentCallId: "root3", subCallId: "r3:read", name: "read",
      arguments: { file_path: "d.ts" },
    }),
  ];
  const endFirst = wire("step/end", { turn: 1, step: 1 });
  const endSecond = wire("step/end", { turn: 1, step: 2 });
  const live = harness();
  for (const event of before) live.adapter.applyEvent(event);
  live.frames.length = 0;
  live.adapter.applyEvent(wire("step/end", { turn: 2 }));
  live.adapter.applyEvent(wire("step/end", { turn: "2", step: 1 }));
  assert.strictEqual(live.frames.length, 0, "畸形步骤边界不能误停当前在途调用");
  live.adapter.applyEvent(endFirst);

  assert.strictEqual(subcall(live, "root1", "r1:read")?.status, "stopped", "所属步骤的在途子调用收成 stopped");
  assert.ok(subcall(live, "root1", "r1:read")?.endedAt, "合成中断带结束时刻");
  assert.strictEqual(subcall(live, "root1", "r1:ok")?.status, "ok", "已有效结算的子调用不被改写");
  assert.strictEqual(subcall(live, "root1", "r1:ok")?.output, "valid");
  assert.strictEqual(subcall(live, "root2", "r2:read")?.status, "running", "其他步骤的在途子调用保持运行");
  assert.strictEqual(subcall(live, "root3", "r3:read")?.status, "running", "其他轮次的在途子调用保持运行");
  assert.strictEqual(live.tool("plain")?.status, "running", "无关的非 PTC 根行为不变");
  assert.strictEqual(live.tool("root1")?.status, "running", "step/end 不结算顶层根行");
  assert.strictEqual(live.frames.length, 1, "只为受影响的根发一条更新帧");
  const update = live.frames[0];
  assert.ok(update?.type === "message/segment");
  assert.strictEqual(update.messageId, "a:1");
  assert.strictEqual(update.segment.id, "tool:root1");
  assert.ok(update.segment.kind === "tool");
  assert.deepStrictEqual(update.segment.tool.subCalls?.map((sub) => [sub.id, sub.status]),
    [["r1:read", "stopped"], ["r1:ok", "ok"]], "更新帧带完整最新子调用快照");
  live.assertSynced();

  const replay = harness();
  replay.adapter.applyFrame({
    type: "snapshot", header: { version: 1, id: "ptc-step", createdAt: 1 }, cursor: endFirst.seq, hasMore: true,
    records: [...before, endFirst].map((event) => ({ type: "event", event })),
    projections: { asOfSeq: endFirst.seq, values: {} },
  });
  for (const id of ["root1", "root2", "root3", "plain"]) {
    assert.deepStrictEqual(replay.tool(id), live.tool(id), `${id} 步骤中断实时和重放一致`);
  }
  // 加载更早历史后再次重折，后续 step/end 仍应定位到正确的在途根。
  replay.adapter.prependRecords([
    { type: "event", event: { type: "turn/start", seq: 1, time: 1, data: { turn: 0 } } },
  ], false);
  assert.strictEqual(subcall(replay, "root1", "r1:read")?.status, "stopped");
  assert.strictEqual(subcall(replay, "root2", "r2:read")?.status, "running");
  replay.assertSynced();

  // 重复结束不重复结算、不再发帧；迟到结果仍能覆盖中断投影。
  live.frames.length = 0;
  live.adapter.applyEvent(wire("step/end", { turn: 1, step: 1 }));
  assert.strictEqual(live.frames.length, 0, "重复 step/end 无更新帧");
  assert.strictEqual(subcall(live, "root1", "r1:read")?.status, "stopped", "重复 step/end 不改已有中断");
  dispatchResult(live.adapter, "root1", "root1", "r1:read", "read", { file_path: "a.ts" }, { text: "late" });
  assert.strictEqual(subcall(live, "root1", "r1:read")?.status, "ok", "迟到结果覆盖中断状态");
  assert.strictEqual(subcall(live, "root1", "r1:read")?.output, "late");
  live.adapter.applyEvent(wire("step/end", { turn: 1, step: 1 }));
  assert.strictEqual(subcall(live, "root1", "r1:read")?.status, "ok", "迟到有效结果不再被重复结束改写");

  live.adapter.applyEvent(endSecond);
  replay.adapter.applyEvent(endSecond);
  assert.strictEqual(subcall(live, "root2", "r2:read")?.status, "stopped", "第二步只收所属步骤的子调用");
  assert.strictEqual(subcall(live, "root3", "r3:read")?.status, "running", "第二步不影响下一轮");
  assert.strictEqual(subcall(replay, "root2", "r2:read")?.status, "stopped", "重放同样按步骤收尾");
  assert.strictEqual(subcall(replay, "root3", "r3:read")?.status, "running");
  live.assertSynced();
  replay.assertSynced();
}
console.log("ptcCalls: step/end 步骤隔离 / 重放 / 重复结束与迟到结果 ✓");

// ---------- 根已错误结算，缺失结果的子 read 跨 step 不再 running ----------
{
  const { adapter, tool, frames, assertSynced } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }));
  adapter.applyEvent(wire("step/start", { turn: 1, step: 1 }));
  call(adapter, "root", "run_code", { code: "x" });
  dispatchStart(adapter, "root", "root", "missing", "read", { file_path: "missing.ts" });
  dispatchResult(adapter, "root", "root", "done", "read", { file_path: "done.ts" }, { text: "ok" });
  result(adapter, "root", { isError: true });
  assert.strictEqual(tool("root")!.status, "error", "根错误结算成立");
  assert.strictEqual(tool("root")!.subCalls![0].status, "running", "根错误已结算但子调用仍可运行");
  frames.length = 0;
  adapter.applyEvent(wire("step/end", { turn: 1, step: 1 }));
  assert.strictEqual(tool("root")!.status, "error", "根错误状态不被步骤中断改写");
  assert.strictEqual(tool("root")!.subCalls![0].status, "stopped", "缺结果的子 read 随所属步骤收成 stopped");
  assert.ok(tool("root")!.subCalls![0].endedAt);
  assert.strictEqual(tool("root")!.subCalls![1].status, "ok", "同根有效子结果保持不变");
  assert.strictEqual(tool("root")!.subCalls![1].output, "ok");
  const update = frames[0];
  assert.ok(update?.type === "message/segment" && update.segment.kind === "tool");
  assert.strictEqual(update.segment.tool.status, "error");
  assert.deepStrictEqual(update.segment.tool.subCalls?.map((sub) => [sub.id, sub.status]),
    [["missing", "stopped"], ["done", "ok"]], "更新帧反映根错误与子停态");
  adapter.applyEvent(wire("step/start", { turn: 1, step: 2 }));
  adapter.applyEvent(wire("step/end", { turn: 1, step: 2 }));
  assert.strictEqual(tool("root")!.subCalls![0].status, "stopped", "跨 step 后不再 running");
  adapter.applyEvent(wire("turn/end", { turn: 1, reason: { kind: "error" } }));
  assert.strictEqual(tool("root")!.subCalls![0].status, "stopped", "轮尾兜底不改已中断子调用");
  assert.strictEqual(tool("root")!.subCalls![1].status, "ok");
  assertSynced();
}
console.log("ptcCalls: 根错误已结算 / 缺结果子 read 跨 step / 更新帧 ✓");

// ---------- 快照从派发中途开始：游离根按 tool/result 坐标结算步骤 ----------
{
  const start = wire("tool/ptc-dispatch-start", {
    rootCallId: "orphan-root", parentCallId: "orphan-root", subCallId: "orphan-root:read",
    name: "read", arguments: { file_path: "missing.ts" },
  });
  const rootError = wire("tool/result", {
    turn: 1, step: 2,
    error: { name: "Error", code: "E_TEST" },
    message: {
      source: { kind: "tool", callId: "orphan-root" }, role: "tool",
      content: [{ type: "text", text: "root failed" }], isError: true,
    },
  });
  const end = wire("step/end", { turn: 1, step: 2 });
  const next = wire("step/start", { turn: 1, step: 3 });

  const live = harness();
  live.adapter.applyEvent(start);
  live.adapter.applyEvent(rootError);
  assert.strictEqual(live.tool("orphan-root")?.status, "error", "只有结果的游离根按错误结算");
  assert.strictEqual(subcall(live, "orphan-root", "orphan-root:read")?.status, "running",
    "根错误结算时缺结果子调用仍在跑");
  const rootSegment = live.messages().flatMap((message) => message.segments)
    .find((segment) => segment.kind === "tool" && segment.tool.id === "orphan-root");
  assert.ok(rootSegment && rootSegment.kind === "tool", "游离根补成工具段");
  assert.strictEqual(rootSegment.step, 2, "游离根工具段归属 tool/result 的步骤");

  live.frames.length = 0;
  live.adapter.applyEvent(wire("step/end", { turn: 1, step: 1 }));
  live.adapter.applyEvent(wire("step/end", { turn: 2, step: 2 }));
  assert.strictEqual(subcall(live, "orphan-root", "orphan-root:read")?.status, "running",
    "其他 turn/step 的结束不结算游离根的子调用");
  assert.strictEqual(live.frames.length, 0, "不匹配的步骤结束不发更新帧");

  live.adapter.applyEvent(end);
  assert.strictEqual(subcall(live, "orphan-root", "orphan-root:read")?.status, "stopped",
    "所属步骤结束把缺结果子调用收成 stopped");
  assert.ok(subcall(live, "orphan-root", "orphan-root:read")?.endedAt, "合成中断带结束时刻");
  assert.strictEqual(live.tool("orphan-root")?.status, "error", "步骤中断不改游离根的错误状态");
  const update = live.frames[0];
  assert.ok(update?.type === "message/segment" && update.segment.kind === "tool");
  assert.strictEqual(update.segment.id, "tool:orphan-root");
  assert.deepStrictEqual(update.segment.tool.subCalls?.map((sub) => [sub.id, sub.status]),
    [["orphan-root:read", "stopped"]], "步骤结束的更新帧带出子调用停态");
  live.adapter.applyEvent(next);
  assert.strictEqual(subcall(live, "orphan-root", "orphan-root:read")?.status, "stopped",
    "后续 step/start 不再把子调用改回运行中");
  live.assertSynced();

  // 真实快照从派发中途开始：没有 tool/call、step/start 与 turn/end，坐标必须来自 tool/result。
  const replay = harness();
  replay.adapter.applyFrame({
    type: "snapshot", header: { version: 1, id: "ptc-orphan-step", createdAt: 1 },
    cursor: next.seq, hasMore: false,
    records: [start, rootError, end, next].map((event) => ({ type: "event", event })),
    projections: { asOfSeq: next.seq, values: {} },
  });
  assert.strictEqual(replay.tool("orphan-root")?.status, "error", "快照中的游离根仍按错误结算");
  assert.strictEqual(subcall(replay, "orphan-root", "orphan-root:read")?.status, "stopped",
    "快照重放按 tool/result 坐标把子调用收成 stopped");
  const replaySegment = replay.messages().flatMap((message) => message.segments)
    .find((segment) => segment.kind === "tool" && segment.tool.id === "orphan-root");
  assert.ok(replaySegment && replaySegment.kind === "tool", "快照补出游离根工具段");
  assert.strictEqual(replaySegment.step, 2, "快照重放的根工具段归属结果步骤");
  assert.deepStrictEqual(replay.tool("orphan-root"), live.tool("orphan-root"),
    "游离根的实时与快照重放一致");
  replay.assertSynced();

  const late = wire("tool/ptc-dispatch", {
    rootCallId: "orphan-root", parentCallId: "orphan-root", subCallId: "orphan-root:read",
    name: "read", arguments: { file_path: "missing.ts" }, isError: false,
    content: [{ type: "text", text: "late valid" }],
  });
  live.adapter.applyEvent(late);
  replay.adapter.applyEvent(late);
  for (const [label, h] of [["实时", live], ["快照", replay]] as const) {
    assert.strictEqual(subcall(h, "orphan-root", "orphan-root:read")?.status, "ok",
      `${label}迟到有效结果覆盖中断状态`);
    assert.strictEqual(subcall(h, "orphan-root", "orphan-root:read")?.output, "late valid");
    assert.strictEqual(h.tool("orphan-root")?.status, "error", `${label}游离根仍保留错误状态`);
  }
  live.assertSynced();
  replay.assertSynced();

  const repeatedEnd = wire("step/end", { turn: 1, step: 2 });
  live.adapter.applyEvent(repeatedEnd);
  replay.adapter.applyEvent(repeatedEnd);
  for (const [label, h] of [["实时", live], ["快照", replay]] as const) {
    assert.strictEqual(subcall(h, "orphan-root", "orphan-root:read")?.status, "ok",
      `${label}重复步骤结束不改写迟到有效结果`);
  }
  live.assertSynced();
  replay.assertSynced();
}
console.log("ptcCalls: 游离根结果坐标 / 快照重放 / 步骤隔离与迟到结果 ✓");

console.log("\nptcCalls: all assertions passed");
