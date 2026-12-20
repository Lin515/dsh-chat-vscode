/**
 * `todo_write` 历史差异：官方 `todo-diff-model.ts` / `todo-history.ts` / `TodoRow` 的
 * 离线回归。
 *
 * 覆盖：
 * 1. 纯模型：首次记录、不可比较（调用起点缺失 / 最近写入损坏 / hasMore 可能藏着旧清单）、
 *    合法空清单、无变化、相对移动、增删状态、移除、未变化分组、坏参数回退、trim 后重名拒绝；
 * 2. 历史索引：严格早于调用起点的最近 durable `todo/write`，同 seq 不算更早；最近写入
 *    损坏不跳过、不退回更早合法基线；
 * 3. 真实适配器：运行中无差异、成功结算附带、错误/中断/坏参数回退通用、后续写入
 *    不改旧卡、prepend 修复旧基线、hasMore 单独翻成 false 的定点刷新、损坏基线在
 *    更旧合法基线与 hasMore=false 下仍不可用、合法空清单与真正首次对照、reset/重放
 *    与会话隔离、嵌套写入成为后续根调用的上一份清单；
 * 4. 真实渲染（react-dom/server）：行摘要（进度 + 差异摘要 + 多进行中 +N）、完整
 *    详情卡的中英文字、折叠的未变化组、样式关键声明。
 *
 * 运行：npm test（需在 esbuild.scripts.mjs 的 entries 登记 `scripts/todoChanges.test.ts`）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionAdapter } from "../src/dsh/adapter";
import type { HostToWebview } from "../src/shared/ipc";
import type { MessageView, ToolCallView } from "../src/shared/chat";
import {
  TodoHistoryIndex,
  todoChangesFromArgs,
  todoEntriesFromArgs,
  type TodoEntry,
  type TodoStatus,
} from "../src/shared/todoChanges";
import { todoProgressOf } from "../src/shared/toolCard";

// `Rows.tsx` 经 `bridge.ts` 在模块求值期挂 `window` 监听；无头环境补最小实现。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
const { ToolRow } = await import("../src/webview/components/Rows");
const { TodoChanges, todoChangesSummary } = await import("../src/webview/components/TodoChanges");
const { TextsContext, dictionaryFor } = await import("../src/webview/texts");

type Texts = ReturnType<typeof dictionaryFor>;
const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

const A: TodoEntry[] = [
  { content: "Build", status: "in_progress" },
  { content: "Review", status: "pending" },
  { content: "Old task", status: "pending" },
];
const B: TodoEntry[] = [
  { content: "Build", status: "completed" },
  { content: "Review", status: "pending" },
  { content: "Publish", status: "pending" },
];
const args = (todos: unknown) => JSON.stringify({ todos });
const plain = (items: readonly TodoEntry[]) => items.map(({ content, status }) => ({ title: content, status }));

// ---------- 1. 纯模型 ----------

{
  const first = todoChangesFromArgs(args(A), { todos: undefined }, false);
  assert.ok(first);
  assert.strictEqual(first.caption, "initial", "没有更早写入且无更多历史 => 首次记录");
  assert.deepStrictEqual(first.counts, { added: 3, updated: 0, removed: 0 });
  assert.deepStrictEqual(first.items, plain(A).map((item) => ({ ...item, change: "added" })));
  assert.deepStrictEqual(first.unchanged, [], "首次记录没有未变化分组");
  assert.strictEqual(first.empty, "noChanges");

  const diff = todoChangesFromArgs(args(B), { todos: A }, false);
  assert.ok(diff);
  assert.strictEqual(diff.caption, "compare");
  assert.deepStrictEqual(diff.counts, { added: 1, updated: 1, removed: 1 });
  assert.deepStrictEqual(diff.items, [
    { title: "Build", status: "completed", previousStatus: "in_progress", change: "updated", update: "status" },
    { title: "Publish", status: "pending", change: "added" },
    { title: "Old task", status: "pending", change: "removed" },
  ]);
  assert.deepStrictEqual(diff.unchanged, [{ title: "Review", status: "pending" }]);
  assert.strictEqual(diff.empty, "noChanges");
}
console.log("todoChanges: 首次记录 / 增删状态 / 未变化分组 ✓");

{
  const same = todoChangesFromArgs(args(B), { todos: B }, false);
  assert.ok(same);
  assert.deepStrictEqual(same.counts, { added: 0, updated: 0, removed: 0 });
  assert.deepStrictEqual(same.items, []);
  assert.deepStrictEqual(same.unchanged, plain(B));
  assert.strictEqual(same.empty, "noChanges");

  const emptyFirst = todoChangesFromArgs(args([]), { todos: undefined }, false);
  assert.ok(emptyFirst);
  assert.deepStrictEqual(emptyFirst.items, []);
  assert.deepStrictEqual(emptyFirst.counts, { added: 0, updated: 0, removed: 0 });
  assert.strictEqual(emptyFirst.caption, "initial");
  assert.strictEqual(emptyFirst.empty, "empty", "首次写入空清单显示清单为空");

  const previousEmpty = todoChangesFromArgs(args(B), { todos: [] }, false);
  assert.ok(previousEmpty);
  assert.strictEqual(previousEmpty.caption, "compare", "已记录的上一份空清单仍按比较处理");
  assert.deepStrictEqual(previousEmpty.counts, { added: 3, updated: 0, removed: 0 });

  const bothEmpty = todoChangesFromArgs(args([]), { todos: [] }, false);
  assert.ok(bothEmpty);
  assert.strictEqual(bothEmpty.caption, "compare");
  assert.strictEqual(bothEmpty.empty, "noChanges");
  assert.deepStrictEqual(bothEmpty.counts, { added: 0, updated: 0, removed: 0 });

  const removedOnly = todoChangesFromArgs(args([A[0], A[2]]), { todos: A }, false);
  assert.ok(removedOnly);
  assert.deepStrictEqual(removedOnly.items, [{ title: "Review", status: "pending", change: "removed" }]);
  assert.deepStrictEqual(removedOnly.unchanged, plain([A[0], A[2]]));
  assert.deepStrictEqual(removedOnly.counts, { added: 0, updated: 0, removed: 1 });
}
console.log("todoChanges: 无变化 / 空清单 / 仅移除 ✓");

{
  const unavailableMissing = todoChangesFromArgs(args(B), undefined, false);
  assert.ok(unavailableMissing);
  assert.strictEqual(unavailableMissing.caption, "unavailable", "调用起点不可用 => 旧清单不可用");
  assert.strictEqual(unavailableMissing.counts, null);
  assert.deepStrictEqual(unavailableMissing.items, plain(B));
  assert.deepStrictEqual(unavailableMissing.unchanged, []);
  assert.strictEqual(unavailableMissing.empty, "empty");

  const unavailableMore = todoChangesFromArgs(args(B), { todos: undefined }, true);
  assert.ok(unavailableMore);
  assert.strictEqual(unavailableMore.caption, "unavailable", "窗口外可能还有旧写入 => 不可比较");
  assert.strictEqual(unavailableMore.counts, null);
  assert.deepStrictEqual(unavailableMore.items, plain(B));
  assert.deepStrictEqual(unavailableMore.unchanged, []);

  const unavailableEmpty = todoChangesFromArgs(args([]), { todos: undefined }, true);
  assert.ok(unavailableEmpty);
  assert.strictEqual(unavailableEmpty.caption, "unavailable");
  assert.strictEqual(unavailableEmpty.empty, "empty");

  const knownWithMore = todoChangesFromArgs(args(B), { todos: A }, true);
  assert.ok(knownWithMore);
  assert.strictEqual(knownWithMore.caption, "compare", "窗口里已有上一份清单时 hasMore 不影响比较");
  assert.deepStrictEqual(knownWithMore.counts, { added: 1, updated: 1, removed: 1 });
}
console.log("todoChanges: 调用起点不可用 / 窗口外可能有旧清单 ✓");

{
  // 最近一条写入损坏：不跳过、不猜测，即使 hasMore=false，也只能给出 unavailable
  // 且 counts 为 null；与合法空清单、真正首次明确区分。
  const damaged = todoChangesFromArgs(args(B), { todos: null }, false);
  assert.ok(damaged);
  assert.strictEqual(damaged.caption, "unavailable");
  assert.strictEqual(damaged.counts, null);
  assert.deepStrictEqual(damaged.items, plain(B), "损坏基线只列当前清单，不把当前项标成新增/更新");
  assert.deepStrictEqual(damaged.unchanged, []);
  assert.strictEqual(damaged.empty, "empty");

  const damagedWithMore = todoChangesFromArgs(args(B), { todos: null }, true);
  assert.ok(damagedWithMore);
  assert.strictEqual(damagedWithMore.caption, "unavailable");
  assert.strictEqual(damagedWithMore.counts, null);
  assert.deepStrictEqual(damagedWithMore.items, plain(B));

  const damagedEmpty = todoChangesFromArgs(args([]), { todos: null }, false);
  assert.ok(damagedEmpty);
  assert.strictEqual(damagedEmpty.caption, "unavailable", "当前空清单也不把损坏基线猜成首次");
  assert.strictEqual(damagedEmpty.counts, null);
  assert.strictEqual(damagedEmpty.empty, "empty");

  const first = todoChangesFromArgs(args(B), { todos: undefined }, false);
  assert.ok(first);
  assert.strictEqual(first.caption, "initial");
  assert.deepStrictEqual(first.counts, { added: 3, updated: 0, removed: 0 });

  const emptyBaseline = todoChangesFromArgs(args(B), { todos: [] }, false);
  assert.ok(emptyBaseline);
  assert.strictEqual(emptyBaseline.caption, "compare", "合法空数组是已记录的空清单，不是损坏也不是首次");
  assert.deepStrictEqual(emptyBaseline.counts, { added: 3, updated: 0, removed: 0 });
  assert.deepStrictEqual(emptyBaseline.items, plain(B).map((item) => ({ ...item, change: "added" })));
}
console.log("todoChanges: 损坏基线不可用 / 合法空清单 / 真正首次对照 ✓");

{
  const moved = todoChangesFromArgs(args([A[1], A[0], A[2]]), { todos: A }, false);
  assert.ok(moved);
  assert.deepStrictEqual(moved.items, [
    { title: "Review", status: "pending", change: "updated", update: "moved" },
    { title: "Build", status: "in_progress", change: "updated", update: "moved" },
  ]);
  assert.deepStrictEqual(moved.unchanged, [{ title: "Old task", status: "pending" }]);
  assert.deepStrictEqual(moved.counts, { added: 0, updated: 2, removed: 0 });

  const inserted = todoChangesFromArgs(
    args([{ content: "New", status: "pending" }, ...A]),
    { todos: A },
    false,
  );
  assert.ok(inserted);
  assert.deepStrictEqual(inserted.counts, { added: 1, updated: 0, removed: 0 }, "插入不把后面的项误判为移动");
  assert.deepStrictEqual(inserted.unchanged, plain(A));

  const both = todoChangesFromArgs(
    args([
      { content: "Review", status: "completed" },
      { content: "Build", status: "in_progress" },
      { content: "Old task", status: "pending" },
    ]),
    { todos: A },
    false,
  );
  assert.ok(both);
  assert.deepStrictEqual(both.items, [
    {
      title: "Review",
      status: "completed",
      previousStatus: "pending",
      change: "updated",
      update: "status",
    },
    { title: "Build", status: "in_progress", change: "updated", update: "moved" },
  ], "状态变化与移动同时发生只记一次更新，标签取状态变化");
  assert.deepStrictEqual(both.counts, { added: 0, updated: 2, removed: 0 });
}
console.log("todoChanges: 相对移动 / 插入不算移动 / 状态变化优先 ✓");

{
  const trimmed = todoChangesFromArgs(args([{ content: "  Build  ", status: "completed" }]), { todos: A }, false);
  assert.ok(trimmed);
  assert.strictEqual(trimmed.items[0]?.title, "Build", "当前标题按官方 todosDetail trim");
  assert.strictEqual(trimmed.items[0]?.status, "completed");
  assert.deepStrictEqual(todoEntriesFromArgs(args(A)), A);

  const bad = [
    "not json",
    "null",
    "42",
    "[]",
    "{}",
    args("nope"),
    args([null]),
    args([[]]),
    args([{ content: "", status: "pending" }]),
    args([{ content: "   ", status: "pending" }]),
    args([{ content: 42, status: "pending" }]),
    args([{ content: "Build", status: "done" }]),
    args([{ content: "Build", status: "pending" }, { content: " Build ", status: "completed" }]),
  ];
  for (const raw of bad) {
    assert.strictEqual(todoEntriesFromArgs(raw), null, `不可识别的参数应回退通用：${raw}`);
    assert.strictEqual(todoChangesFromArgs(raw, { todos: A }, false), undefined);
  }
}
console.log("todoChanges: trim 匹配 / 重复与坏参数拒绝 ✓");

{
  assert.deepStrictEqual(todoProgressOf(args(A)), { done: 0, total: 3, active: "Build" });
  assert.deepStrictEqual(todoProgressOf(args([])), { done: 0, total: 0 }, "官方 TodoRow 对空清单显示 0/0");
  assert.deepStrictEqual(todoProgressOf(args([
    { content: "done", status: "completed" },
    { content: "one", status: "in_progress" },
    { content: "two", status: "in_progress" },
  ])), { done: 1, total: 3, active: "one", extra: 1 });
  assert.deepStrictEqual(todoProgressOf(args([
    { content: 42, status: "in_progress" },
    { content: "two", status: "in_progress" },
  ])), { done: 0, total: 2 }, "首个进行中项正文不可用时只给计数");
  assert.strictEqual(todoProgressOf("半截"), undefined);
  assert.strictEqual(todoProgressOf(args([null])), undefined);
}
console.log("todoChanges: 行进度摘要（含空数组 0/0 与多个进行中 +N）✓");

// ---------- 2. 历史索引 ----------

{
  const index = new TodoHistoryIndex();
  index.recordCall("c1", 10);
  assert.deepStrictEqual(index.baselineOf("c1"), { todos: undefined }, "调用起点已登记但还没有更早写入");
  assert.strictEqual(index.baselineOf("missing"), undefined, "调用起点未登记 => 不可用");

  index.recordWrite(5, A);
  assert.deepStrictEqual(index.baselineOf("c1"), { todos: A });
  index.recordWrite(10, B);
  assert.deepStrictEqual(index.baselineOf("c1"), { todos: A }, "与调用同 seq 的写入不算更早");

  index.recordCall("c2", 12);
  assert.deepStrictEqual(index.baselineOf("c2"), { todos: B }, "取严格早于起点的最近一条写入");
  index.recordWrite(11, A);
  assert.deepStrictEqual(index.baselineOf("c2"), { todos: A }, "较近的写入覆盖更早的那条基线");

  // 最近一条损坏：保留在索引里，不跳过它去取 seq 5 的更旧合法基线，也不退化成首次。
  index.recordWrite(20, [{ content: "bad", status: "bogus" }]);
  index.recordCall("c3", 30);
  assert.deepStrictEqual(index.baselineOf("c3"), { todos: null }, "最近损坏快照 => 损坏基线，不跳过");
  index.recordWrite(21, [null]);
  index.recordCall("c4", 25);
  assert.deepStrictEqual(index.baselineOf("c4"), { todos: null }, "[null] 损坏基线优先于更早合法基线");
  index.recordWrite(22, "not-an-array");
  index.recordCall("c5", 25);
  assert.deepStrictEqual(index.baselineOf("c5"), { todos: null }, "非数组损坏快照同样不跳过");

  // 合法空数组与损坏不同，原样作为已记录的空清单返回。
  index.recordWrite(23, []);
  index.recordCall("c6", 24);
  assert.deepStrictEqual(index.baselineOf("c6"), { todos: [] }, "合法空数组保留为空清单基线");
  // 损坏之后又有合法写入：最近一条合法快照恢复可用。
  index.recordWrite(24, B);
  index.recordCall("c7", 25);
  assert.deepStrictEqual(index.baselineOf("c7"), { todos: B }, "最近合法写入覆盖更早的损坏快照");

  index.clear();
  assert.strictEqual(index.baselineOf("c1"), undefined);
  assert.strictEqual(index.baselineOf("c2"), undefined);
  index.recordCall("c8", 40);
  assert.deepStrictEqual(index.baselineOf("c8"), { todos: undefined }, "clear 后是真正首次");
}
console.log("todoHistory: 严格早于调用 / 最近写入 / 损坏不跳过 / 合法空清单 / clear ✓");

// ---------- 3. 适配器历史取得与投影 ----------

type Wire = Parameters<SessionAdapter["applyEvent"]>[0];

function wire(type: string, data: unknown, seq: number): Wire {
  return { type, seq, time: 1000 + seq, data } as unknown as Wire;
}
function callEvent(seq: number, callId: string, rawArgs: string, name = "todo_write"): Wire {
  return wire("tool/call", { turn: 1, step: 1, callId, name, arguments: rawArgs }, seq);
}
function writeEvent(seq: number, todos: unknown): Wire {
  return wire("todo/write", { todos }, seq);
}
function resultEvent(seq: number, callId: string, options: { isError?: boolean; text?: string } = {}): Wire {
  return wire("tool/result", {
    turn: 1,
    step: 1,
    message: {
      id: `r-${callId}`,
      role: "tool",
      toolCallId: callId,
      isError: options.isError === true,
      content: [{ type: "text", text: options.isError === true ? "boom" : options.text ?? "ok" }],
      source: { kind: "tool", callId },
    },
  }, seq);
}
function snapshot(events: Wire[], hasMore: boolean): Parameters<SessionAdapter["applyFrame"]>[0] {
  return {
    type: "snapshot",
    records: events.map((event) => ({ type: "event", event })),
    hasMore,
  } as unknown as Parameters<SessionAdapter["applyFrame"]>[0];
}

function harness() {
  const frames: HostToWebview[] = [];
  const adapter = new SessionAdapter((frame) => frames.push(frame));
  const tool = (callId: string): ToolCallView | undefined => {
    for (const message of adapter.snapshotMessages()) {
      for (const segment of message.segments) {
        if (segment.kind === "tool" && segment.tool.id === callId) return segment.tool;
      }
    }
    return undefined;
  };
  const message = (id: string): MessageView | undefined =>
    adapter.snapshotMessages().find((candidate) => candidate.id === id);
  return { adapter, frames, tool, message };
}

{
  const { adapter, tool } = harness();
  adapter.applyEvent(callEvent(10, "c1", args(A)));
  assert.strictEqual(tool("c1")?.status, "running");
  assert.strictEqual(tool("c1")?.todoChanges, undefined, "运行中不提前给差异卡");
  assert.deepStrictEqual(tool("c1")?.todo, { done: 0, total: 3, active: "Build" });

  adapter.applyEvent(writeEvent(11, A));
  adapter.applyEvent(resultEvent(12, "c1"));
  const c1 = tool("c1");
  assert.ok(c1);
  assert.strictEqual(c1.status, "ok");
  assert.strictEqual(c1.todoChanges?.caption, "initial");
  assert.deepStrictEqual(c1.todoChanges?.counts, { added: 3, updated: 0, removed: 0 });
  const firstCard = c1.todoChanges;

  adapter.applyEvent(callEvent(20, "c2", args(B)));
  adapter.applyEvent(writeEvent(21, B));
  adapter.applyEvent(resultEvent(22, "c2"));
  const c2 = tool("c2");
  assert.ok(c2);
  assert.strictEqual(c2.todoChanges?.caption, "compare");
  assert.deepStrictEqual(c2.todoChanges?.counts, { added: 1, updated: 1, removed: 1 });
  assert.deepStrictEqual(c2.todoChanges?.items, [
    { title: "Build", status: "completed", previousStatus: "in_progress", change: "updated", update: "status" },
    { title: "Publish", status: "pending", change: "added" },
    { title: "Old task", status: "pending", change: "removed" },
  ]);
  assert.deepStrictEqual(c2.todoChanges?.unchanged, [{ title: "Review", status: "pending" }]);
  assert.strictEqual(tool("c1")?.todoChanges, firstCard, "后续写入不改已结算旧卡的基线 / 投影");
}
console.log("todoAdapter: 运行中通用 / 首次记录 / 后续写入与旧卡固定 ✓");

{
  const { adapter, tool } = harness();
  adapter.applyEvent(callEvent(10, "bad", args(A)));
  adapter.applyEvent(resultEvent(11, "bad", { isError: true }));
  assert.strictEqual(tool("bad")?.status, "error");
  assert.strictEqual(tool("bad")?.todoChanges, undefined, "错误结果回退通用 IN/OUT");

  adapter.applyEvent(callEvent(20, "stopped", args(B)));
  adapter.applyEvent(wire("turn/end", { turn: 1, reason: { kind: "aborted" } }, 21));
  assert.strictEqual(tool("stopped")?.status, "stopped");
  assert.strictEqual(tool("stopped")?.todoChanges, undefined, "中断结果回退通用 IN/OUT");

  adapter.applyEvent(callEvent(30, "invalid", '{"todos":[null]}'));
  adapter.applyEvent(resultEvent(31, "invalid"));
  assert.strictEqual(tool("invalid")?.status, "ok");
  assert.strictEqual(tool("invalid")?.todoChanges, undefined, "成功但参数不可识别仍走通用");

  adapter.applyEvent(callEvent(40, "other", args(A), "custom_tool"));
  adapter.applyEvent(resultEvent(41, "other"));
  assert.strictEqual(tool("other")?.todo, undefined, "非 todo_write 工具不套待办摘要 / 差异");
}
console.log("todoAdapter: 错误 / 中断 / 坏参数 / 其它工具回退 ✓");

{
  const { adapter, tool } = harness();
  adapter.applyFrame(snapshot([
    callEvent(10, "c2", args(B)),
    writeEvent(11, B),
    resultEvent(12, "c2"),
  ], true));
  assert.strictEqual(tool("c2")?.todoChanges?.caption, "unavailable", "开窗带 hasMore 且窗口内无更早写入 => 不可比较");
  assert.strictEqual(tool("c2")?.todoChanges?.counts, null);

  adapter.absorbRecords([{ type: "event", event: writeEvent(5, A) } as never], false);
  adapter.settleHistory();
  const repaired = tool("c2")?.todoChanges;
  assert.ok(repaired);
  assert.strictEqual(repaired.caption, "compare", "加载更早历史重折后修复旧调用基线");
  assert.deepStrictEqual(repaired.counts, { added: 1, updated: 1, removed: 1 });
  assert.deepStrictEqual(repaired.unchanged, [{ title: "Review", status: "pending" }]);
  assert.strictEqual(adapter.hasMoreHistory(), false);
}
console.log("todoAdapter: prepend 修复缺失基线 ✓");

{
  // 有更旧合法基线（seq 5 的 A）+ 最近损坏的 [null]（seq 15）+ hasMore=false：
  // 最终展示模型必须是 unavailable / counts:null，既不退回更早的 A 做 compare，
  // 也不误报成首次 initial。
  const { adapter, tool } = harness();
  adapter.applyFrame(snapshot([
    writeEvent(5, A),
    writeEvent(15, [null]),
    callEvent(20, "corrupt", args(B)),
    writeEvent(21, B),
    resultEvent(22, "corrupt"),
  ], false));
  const model = tool("corrupt")?.todoChanges;
  assert.ok(model);
  assert.strictEqual(model.caption, "unavailable");
  assert.strictEqual(model.counts, null);
  assert.deepStrictEqual(model.items, plain(B), "损坏基线只展示当前清单，不标变化");
  assert.deepStrictEqual(model.unchanged, []);
  assert.strictEqual(model.empty, "empty");
  const html = renderTodo(model, "zh");
  assert.ok(html.includes("旧清单不可用") && !html.includes("首次记录") && !html.includes("与上次清单相比"));
  assert.ok(!html.includes("data-change") && !html.includes("todo-detail-unchanged"));
  assert.strictEqual(todoChangesSummary(model, zh), undefined, "损坏基线不给行尾差异摘要");

  // 合法空清单基线仍按 compare 处理。
  const emptyBaseline = harness();
  emptyBaseline.adapter.applyFrame(snapshot([
    writeEvent(5, []),
    callEvent(10, "afterEmpty", args(B)),
    writeEvent(11, B),
    resultEvent(12, "afterEmpty"),
  ], false));
  const compared = emptyBaseline.tool("afterEmpty")?.todoChanges;
  assert.ok(compared);
  assert.strictEqual(compared.caption, "compare");
  assert.deepStrictEqual(compared.counts, { added: 3, updated: 0, removed: 0 });

  // 真正首次：窗口内没有任何更早写入且 hasMore=false。
  const first = harness();
  first.adapter.applyFrame(snapshot([
    callEvent(10, "first", args(B)),
    writeEvent(11, B),
    resultEvent(12, "first"),
  ], false));
  const initial = first.tool("first")?.todoChanges;
  assert.ok(initial);
  assert.strictEqual(initial.caption, "initial");
  assert.deepStrictEqual(initial.counts, { added: 3, updated: 0, removed: 0 });
}
console.log("todoAdapter: 更旧合法基线 + 最近损坏 [null]（hasMore=false）最终不可用 / 合法空清单 / 真正首次 ✓");

{
  const { adapter, frames, tool } = harness();
  adapter.applyFrame(snapshot([
    callEvent(10, "c1", args(A)),
    writeEvent(11, A),
    resultEvent(12, "c1"),
  ], true));
  assert.strictEqual(tool("c1")?.todoChanges?.caption, "unavailable");
  assert.strictEqual(tool("c1")?.todoChanges?.counts, null);

  const before = frames.length;
  adapter.absorbRecords([], false);
  adapter.settleHistory();
  const refreshed = tool("c1")?.todoChanges;
  assert.ok(refreshed);
  assert.strictEqual(refreshed.caption, "initial", "hasMore 单独翻成 false 后重新投影为首次记录");
  assert.deepStrictEqual(refreshed.counts, { added: 3, updated: 0, removed: 0 });
  const emitted = frames.slice(before);
  assert.ok(emitted.some((frame) => frame.type === "patch" && (frame as { patch?: { hasMoreHistory?: boolean } }).patch?.hasMoreHistory === false), "照旧发 hasMoreHistory patch");
  assert.ok(emitted.some((frame) => frame.type === "message/segment" && (frame as { segment?: { id?: string } }).segment?.id === "tool:c1"), "只推重算后变化的待办段");
  assert.ok(!emitted.some((frame) => frame.type === "messages/reset"), "无新事件不触发整份重折 / 重发消息");
}
console.log("todoAdapter: hasMore 定点刷新（无新事件）✓");

{
  // hasMore 从 true 翻成 false 也不能把损坏的最近写入“修成”首次。
  const { adapter, frames, tool } = harness();
  adapter.applyFrame(snapshot([
    writeEvent(5, A),
    writeEvent(15, [null]),
    callEvent(20, "corrupt", args(B)),
    writeEvent(21, B),
    resultEvent(22, "corrupt"),
  ], true));
  assert.strictEqual(tool("corrupt")?.todoChanges?.caption, "unavailable");
  assert.strictEqual(tool("corrupt")?.todoChanges?.counts, null);

  const before = frames.length;
  adapter.absorbRecords([], false);
  adapter.settleHistory();
  const after = tool("corrupt")?.todoChanges;
  assert.ok(after);
  assert.strictEqual(after.caption, "unavailable", "hasMore 翻成 false 后损坏基线仍不可用");
  assert.strictEqual(after.counts, null);
  assert.deepStrictEqual(after.items, plain(B));
  const emitted = frames.slice(before);
  assert.ok(emitted.some((frame) => frame.type === "patch" && (frame as { patch?: { hasMoreHistory?: boolean } }).patch?.hasMoreHistory === false));
  assert.ok(!emitted.some((frame) => frame.type === "message/segment"), "投影未变化不重发待办段");
  assert.ok(!emitted.some((frame) => frame.type === "messages/reset"));
}
console.log("todoAdapter: hasMore 翻 false 不把损坏基线误报成首次 ✓");

{
  const a = harness();
  const b = harness();
  a.adapter.applyEvent(writeEvent(5, A));
  a.adapter.applyEvent(callEvent(10, "ca", args(B)));
  a.adapter.applyEvent(writeEvent(11, B));
  a.adapter.applyEvent(resultEvent(12, "ca"));
  assert.strictEqual(a.tool("ca")?.todoChanges?.caption, "compare");

  b.adapter.applyEvent(callEvent(20, "cb", args(A)));
  b.adapter.applyEvent(writeEvent(21, A));
  b.adapter.applyEvent(resultEvent(22, "cb"));
  assert.strictEqual(b.tool("cb")?.todoChanges?.caption, "initial", "另一会话的写入不进入本会话历史");
  assert.deepStrictEqual(b.tool("cb")?.todoChanges?.counts, { added: 3, updated: 0, removed: 0 });

  a.adapter.applyFrame(snapshot([], false));
  assert.strictEqual(a.tool("ca"), undefined);
  b.adapter.applyEvent(callEvent(30, "cb2", args(B)));
  b.adapter.applyEvent(writeEvent(31, B));
  b.adapter.applyEvent(resultEvent(32, "cb2"));
  assert.strictEqual(b.tool("cb2")?.todoChanges?.caption, "compare", "重置一个适配器不影响另一个会话");

  a.adapter.applyEvent(callEvent(40, "ca2", args(A)));
  a.adapter.applyEvent(writeEvent(41, A));
  a.adapter.applyEvent(resultEvent(42, "ca2"));
  assert.strictEqual(a.tool("ca2")?.todoChanges?.caption, "initial", "reset 后不残留旧窗口的待办历史");
}
console.log("todoAdapter: 会话隔离 / reset 清理 ✓");

{
  const events: Wire[] = [
    writeEvent(5, A),
    wire("tool/ptc-dispatch-start", {
      parentCallId: "root", rootCallId: "root", subCallId: "nested", name: "todo_write", arguments: args(B),
    }, 8),
    writeEvent(9, B),
    callEvent(20, "after", args(B)),
    writeEvent(21, B),
    resultEvent(22, "after"),
  ];
  const live = harness();
  for (const event of events) live.adapter.applyEvent(event);
  assert.strictEqual(live.tool("nested"), undefined, "嵌套 todo_write 不另建聊天工具卡");
  assert.strictEqual(live.tool("after")?.todoChanges?.caption, "compare");
  assert.deepStrictEqual(live.tool("after")?.todoChanges?.counts, { added: 0, updated: 0, removed: 0 }, "嵌套写入成为后续根调用的上一份清单");

  const replay = harness();
  replay.adapter.applyFrame(snapshot(events, false));
  assert.deepStrictEqual(replay.tool("after")?.todoChanges, live.tool("after")?.todoChanges, "整体重放得到同一份差异投影");
  assert.deepStrictEqual(replay.tool("after")?.todo, live.tool("after")?.todo);
}
console.log("todoAdapter: 嵌套写入进入历史 / 整体重放一致 ✓");

// ---------- 4. 真实渲染 ----------

const openNode = { open: true, openedWhileActive: false, setOpen: () => {} };
function renderTodo(changes: NonNullable<ToolCallView["todoChanges"]>, locale: "zh" | "en" = "zh"): string {
  const texts = locale === "zh" ? zh : en;
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement("div", { className: "row-body tool-special todo-changes-body" }, createElement(TodoChanges, { changes })),
    ),
  );
}
function renderRow(tool: ToolCallView, locale: "zh" | "en" = "zh"): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: locale === "zh" ? zh : en },
      createElement(ToolRow, { tool, node: openNode }),
    ),
  );
}

{
  const diff = todoChangesFromArgs(args(B), { todos: A }, false);
  assert.ok(diff);
  const html = renderTodo(diff, "zh");
  assert.ok(html.includes("todo-detail-caption") && html.includes("与上次清单相比"));
  assert.ok(html.includes("更新 1") === false, "详情卡不重复行摘要的计数");
  assert.ok(html.includes("In progress") === false && html.includes("进行中") && html.includes("已完成") && html.includes("待处理"), "状态标签按当前语言渲染");
  assert.ok(html.includes(">进行中</span>") && html.includes("→") && html.includes("已完成"), "状态变化显示旧状态 → 新状态");
  assert.ok(html.includes('aria-label="状态变化"'), "状态变化图标的无障碍名取官方 updatedItem");
  assert.ok(html.includes('data-change="added"') && html.includes('aria-label="新增"'));
  assert.ok(html.includes('data-change="removed"') && html.includes('aria-label="移除"'));
  assert.ok(html.includes("Old task") && html.includes("Publish"));
  assert.ok(html.includes("todo-detail-unchanged"), "未变化项有折叠组");
  assert.ok(html.includes("1 项未变化"));
  const detailsTag = /<details[^>]*class="todo-detail-unchanged"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(detailsTag !== "" && !detailsTag.includes(" open"), "未变化组默认收起（没有 open 属性）");
  assert.ok(html.indexOf("Old task") < html.indexOf("todo-detail-unchanged"), "变化项在主列表，未变化项在其后的折叠组");

  const english = renderTodo(diff, "en");
  assert.ok(english.includes("Changes since the previous list"));
  assert.ok(english.includes("In progress") && english.includes("Completed") && english.includes("Pending"));
  assert.ok(english.includes("1 unchanged") && english.includes('aria-label="Status changed"'));
  assert.ok(english.includes('aria-label="Added"') && english.includes('aria-label="Removed"'));
}
console.log("todoRender: 详情卡双语 / 状态变化箭头 / 未变化折叠组 ✓");

{
  const moved = todoChangesFromArgs(args([A[1], A[0], A[2]]), { todos: A }, false);
  assert.ok(moved);
  const html = renderTodo(moved, "en");
  assert.ok(html.includes(">Pending</span>") && html.includes("· Reordered") && html.includes('aria-label="Reordered"'));
  assert.ok(!html.includes("→"), "仅移动不显示旧状态箭头");

  const unavailable = todoChangesFromArgs(args(B), undefined, false);
  assert.ok(unavailable);
  const un = renderTodo(unavailable, "en");
  assert.ok(un.includes("Previous list unavailable"));
  assert.ok(!un.includes("todo-detail-unchanged") && !un.includes("data-change"), "不可比较只列当前清单，不标变化也不折叠");
  assert.ok(un.includes("Build") && un.includes("Review") && un.includes("Publish"));

  const firstEmpty = todoChangesFromArgs(args([]), { todos: undefined }, false);
  assert.ok(firstEmpty);
  const empty = renderTodo(firstEmpty, "zh");
  assert.ok(empty.includes("首次记录") && empty.includes("任务清单为空"));
  assert.ok(!empty.includes("todo-detail-list") && !empty.includes("todo-detail-unchanged"));

  const same = todoChangesFromArgs(args(B), { todos: B }, false);
  assert.ok(same);
  const sameHtml = renderTodo(same, "zh");
  assert.ok(sameHtml.includes("与上次清单相比") && sameHtml.includes("清单没有变化"));
  assert.ok(sameHtml.includes("3 项未变化") && !sameHtml.includes('data-change="'));
}
console.log("todoRender: 移动标注 / 不可比较 / 首次空清单 / 无变化 ✓");

{
  const diff = todoChangesFromArgs(args(B), { todos: A }, false);
  assert.ok(diff);
  const list = [...A];
  const parallel: TodoEntry[] = [
    list[0],
    { content: "Also running", status: "in_progress" as TodoStatus },
    { content: "Third running", status: "in_progress" as TodoStatus },
    ...list.slice(1),
  ];
  const tool: ToolCallView = {
    id: "c2",
    name: "todo_write",
    title: "",
    detail: "ignored",
    status: "ok",
    input: args(parallel),
    output: "Updated todo list: 0 pending, 3 in progress, 0 completed.",
    todo: todoProgressOf(args(parallel)),
    todoChanges: diff,
  };
  const html = renderRow(tool, "zh");
  assert.ok(html.includes("更新任务清单"));
  assert.ok(html.includes("0/5 已完成 · Build"), "进度摘要含首个进行中项");
  assert.ok(html.includes('class="row-detail-name">0/5 已完成 · Build</span>') && !html.includes("row-detail-dir"), "进度分数不能被拆成目录与文件名");
  assert.ok(html.includes("新增 1 · 更新 1 · 移除 1 · +2"), `行尾差异摘要与 +N 按官方顺序拼接：${html}`);
  assert.ok(html.includes("row-body tool-special todo-changes-body"), "详情卡挂在不带框的 row-body.tool-special 内");
  assert.ok(html.includes("与上次清单相比") && html.includes("todo-detail-unchanged"));
  assert.ok(!html.includes("io-label") && !html.includes("&quot;todos&quot;"), "有差异卡时不再渲染通用 IN/OUT");
  assert.ok(!html.includes("Updated todo list: 0 pending"), "结果回执正文不混进差异卡");

  const english = renderRow(tool, "en");
  assert.ok(english.includes("Update to-do list"));
  assert.ok(english.includes("0/5 completed · Build"));
  assert.ok(english.includes("1 added · 1 updated · 1 removed · +2"));
  assert.ok(english.includes("Changes since the previous list"));

  // 运行中 / 错误 / 坏参数没有差异卡：仍渲染通用 IN/OUT，行尾没有差异摘要。
  const running: ToolCallView = {
    ...tool,
    status: "running",
    todoChanges: undefined,
    output: undefined,
  };
  const runningHtml = renderRow(running, "zh");
  assert.ok(runningHtml.includes("row-running") && !runningHtml.includes("todo-changes-body"));
  const failed: ToolCallView = {
    ...tool,
    status: "error",
    todoChanges: undefined,
    output: "boom",
  };
  const failedHtml = renderRow(failed, "zh");
  assert.ok(failedHtml.includes("io-card") && failedHtml.includes("boom") && !failedHtml.includes("todo-changes-body"));
  assert.ok(!failedHtml.includes("新增 1"), "错误行不显示差异摘要");
  const bad: ToolCallView = {
    ...tool,
    input: '{"todos":[null]}',
    todo: undefined,
    todoChanges: undefined,
  };
  const badHtml = renderRow(bad, "zh");
  assert.ok(badHtml.includes("更新任务清单") && badHtml.includes("io-card") && !badHtml.includes("todo-changes-body"), "坏参数仍显示待办节点名，但展开体回退通用 IN/OUT");
}
console.log("todoRender: 行摘要 / 差异摘要 +N / 详情卡替代 IN/OUT / 回退 ✓");

{
  const diff = todoChangesFromArgs(args(B), { todos: A }, false);
  assert.ok(diff);
  assert.strictEqual(todoChangesSummary(diff, zh), "新增 1 · 更新 1 · 移除 1");
  assert.strictEqual(todoChangesSummary(diff, en), "1 added · 1 updated · 1 removed");
  assert.strictEqual(todoChangesSummary(todoChangesFromArgs(args(B), { todos: B }, false)!, zh), "清单没有变化");
  assert.strictEqual(todoChangesSummary(todoChangesFromArgs(args(B), undefined, false)!, zh), undefined);
  assert.strictEqual(todoChangesSummary(todoChangesFromArgs(args([]), { todos: undefined }, false)!, en), "No changes to the list");
}
console.log("todoRender: 行尾摘要的零变化 / 不可比较分支 ✓");

{
  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "todoChanges.css"), "utf8");
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`^[ \\t]*${escaped}[ \\t]*\\{([\\s\\S]*?)\\}`, "mu").exec(css);
    assert.ok(match, `todoChanges.css 缺少选择器 ${selector}`);
    return match[1] ?? "";
  };
  const shell = rule(".row-body.tool-special.todo-changes-body");
  for (const declaration of ["padding: 0", "border: 0", "background: none", "max-height: none", "overflow: visible"]) {
    assert.ok(shell.includes(declaration), `待办挂载位应去掉外框并放开限高：${declaration}`);
  }
  const root = rule(".todo-detail");
  assert.match(root, /margin:\s*calc\(4 \* var\(--dp\)\) 0 calc\(4 \* var\(--dp\)\) calc\(4 \* var\(--dp\)\)/, "卡片自身留出官方 4px 外边距");
  assert.match(root, /border:\s*0\.5px solid var\(--border\)/);
  assert.match(root, /background:\s*var\(--code-bg\)/);
  assert.match(root, /color:\s*var\(--description\)/);
  const list = rule(".todo-detail-list");
  assert.match(list, /max-height:\s*calc\(320 \* var\(--dp\)\)/);
  assert.match(list, /overflow-y:\s*auto/);
  assert.match(rule(".todo-detail-item[data-change=\"added\"] .todo-detail-status"), /color:\s*var\(--success\)/);
  assert.match(rule(".todo-detail-item[data-change=\"removed\"] .todo-detail-status"), /color:\s*var\(--error\)/);
  assert.match(rule(".todo-detail-item[data-change=\"removed\"] .todo-detail-text"), /text-decoration:\s*line-through/);
  assert.match(rule(".todo-detail-unchanged[open] summary svg"), /transform:\s*rotate\(90deg\)/);
  assert.match(rule(".todo-detail-status-text"), /white-space:\s*nowrap/);
}
console.log("todoRender: 官方卡片样式关键声明（挂载位 / 圆角边框 / 滚动 / 增删色 / 折叠箭头）✓");

console.log("\ntodoChanges: all assertions passed");
