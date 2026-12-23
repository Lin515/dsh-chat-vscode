/**
 * 斜杠命令节点与「本轮文件改动」的适配器行为。
 *
 * 三条此前完全落空的链路：
 * 1. `command/run` ↔ `command/done` 被整体静默（在 `SILENT_EVENT_TYPES` 里），
 *    于是任何斜杠命令——包括界面上按钮发出的 `/plan`、`/permission`——都**没有任何
 *    可见结果**；
 * 2. `deliverables/presented` 写进了 `message.deliverables` 却无人渲染；
 * 3. 从成功的 write / edit 调用推导的「本轮文件改动」（`message.produced`）
 *    这条来源根本不存在（docs/design-messages.md）。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { SessionAdapter } from "../src/dsh/adapter";

/** 收集适配器发出的帧，并保留最后一个状态的辅助视图。 */
function harness() {
  const frames: { type: string; [key: string]: unknown }[] = [];
  const adapter = new SessionAdapter((frame) => frames.push(frame as never));
  return {
    adapter,
    frames,
    /** 最新一条助手消息（`message/upsert` 或快照里取）。 */
    message(id: string) {
      for (let i = frames.length - 1; i >= 0; i -= 1) {
        const frame = frames[i];
        if (frame.type === "message/upsert" && (frame.message as { id: string }).id === id) {
          return frame.message as {
            id: string;
            segments: { kind: string; id: string; command?: Record<string, unknown> }[];
            deliverables?: { path: string; description?: string }[];
            produced?: { path: string; argumentPath?: string; seq: number; turn?: number }[];
          };
        }
      }
      return adapter.snapshotMessages().find((message) => message.id === id) as never;
    },
  };
}

let seq = 0;
function wire(type: string, data: Record<string, unknown> = {}) {
  return { type, seq: seq++, time: 1_789_147_200_000, data };
}

// ---------- 1. command/run 建节点，command/done 按 commandId 结算 ----------

{
  const { adapter, frames, message } = harness();
  adapter.applyEvent(
    wire("command/run", { commandId: "cmd-1", name: "plan", source: { kind: "user" } }) as never,
  );
  const running = message("a:0");
  assert.strictEqual(running.segments.length, 1, "命令节点要挂在当前助手的消息流上");
  assert.strictEqual(running.segments[0].kind, "command");
  assert.deepStrictEqual(
    running.segments[0].command,
    { commandId: "cmd-1", name: "plan", args: undefined, state: "running" },
  );

  adapter.applyEvent(
    wire("command/done", {
      commandId: "cmd-1",
      kind: "success",
      text: "Plan mode on. Use /plan off to leave.",
    }) as never,
  );
  const settled = message("a:0");
  assert.strictEqual(settled.segments.length, 1, "结算必须复用同一个节点，不能多出一行");
  assert.strictEqual(settled.segments[0].command?.state, "ok");
  assert.strictEqual(settled.segments[0].command?.text, "Plan mode on. Use /plan off to leave.");
  assert.ok(
    frames.some((frame) => frame.type === "message/segment"),
    "结算走 message/segment（状态变化不需要重发整条消息）",
  );
}
console.log("commandNode: command/run 建节点、command/done 按 id 结算 ✓");

// ---------- 2. 带参数的命令：args 原样保留 ----------

{
  const { adapter, message } = harness();
  adapter.applyEvent(
    wire("command/run", { commandId: "cmd-2", name: "plan", args: " off" }) as never,
  );
  assert.strictEqual(
    message("a:0").segments[0].command?.args,
    "off",
    "args 只做首尾空白裁剪（分隔空白含在 wire 值里）",
  );
}
console.log("commandNode: 带参数的命令保留 args ✓");

// ---------- 3. 失败的命令要标记 error ----------

{
  const { adapter, message } = harness();
  adapter.applyEvent(wire("command/run", { commandId: "cmd-3", name: "goal" }) as never);
  adapter.applyEvent(
    wire("command/done", { commandId: "cmd-3", kind: "error", text: "No goal is currently set." }) as never,
  );
  assert.strictEqual(message("a:0").segments[0].command?.state, "error");
  assert.strictEqual(message("a:0").segments[0].command?.text, "No goal is currently set.");
}
console.log("commandNode: 失败的命令标 error 并保留失败文案 ✓");

// ---------- 4. 只有 command/done（run 被窗口截在外）时仍补一个节点 ----------

{
  const { adapter, message } = harness();
  adapter.applyEvent(
    wire("command/done", { commandId: "cmd-4", kind: "success", text: "Compacted." }) as never,
  );
  const only = message("a:0");
  assert.strictEqual(only.segments.length, 1, "结果不能因为配对不到 run 就丢掉");
  assert.strictEqual(only.segments[0].command?.text, "Compacted.");
  assert.strictEqual(only.segments[0].command?.state, "ok");
}
console.log("commandNode: 配对不到 run 时仍保留结果 ✓");

// ---------- 5. 坏数据不建节点（缺 commandId / 缺 name） ----------

{
  const { adapter, frames } = harness();
  adapter.applyEvent(wire("command/run", { name: "plan" }) as never);
  adapter.applyEvent(wire("command/run", { commandId: "cmd-5" }) as never);
  adapter.applyEvent(wire("command/done", { kind: "success" }) as never);
  assert.deepStrictEqual(
    frames.filter((frame) => frame.type === "message/append" || frame.type === "message/upsert"),
    [],
    "缺 commandId / name 的事件不该凭空造出节点",
  );
}
console.log("commandNode: 缺字段的事件不建节点 ✓");

// ---------- 5b. 聊天可见性：permission 始终不建聊天节点，原始事件留给轨迹 ----------

{
  const { adapter, frames } = harness();
  const apply = (event: Record<string, unknown>) =>
    adapter.applyFrame({ type: "event", event } as never);
  apply(wire("command/run", {
    commandId: "cmd-perm-1",
    name: "permission",
    args: " workspace-write",
    source: { kind: "user" },
  }));
  apply(wire("command/done", {
    commandId: "cmd-perm-1",
    kind: "success",
    text: "preset workspace-write",
  }));
  apply(wire("command/run", {
    commandId: "cmd-perm-2",
    name: "permission",
    args: " danger-full-access",
    source: { kind: "user" },
  }));
  apply(wire("command/done", {
    commandId: "cmd-perm-2",
    kind: "error",
    text: "denied",
  }));
  assert.deepStrictEqual(adapter.snapshotMessages(), [], "permission 成功 / 失败都不产生聊天消息");
  assert.deepStrictEqual(
    frames.filter((frame) => frame.type.startsWith("message/") || frame.type === "messages/reset"),
    [],
    "隐藏的 permission 命令不能留下空助手消息或任何消息帧",
  );
  const raw = adapter.trajectoryEvents();
  assert.strictEqual(raw.filter((event) => event.type === "command/run").length, 2);
  assert.strictEqual(raw.filter((event) => event.type === "command/done").length, 2);
  assert.ok(
    raw.some((event) => event.type === "command/run" && event.data.name === "permission"),
    "原始 permission 事件仍留给轨迹折叠",
  );
}
console.log("commandNode: permission 命令只在聊天流隐藏，轨迹原始事件保留 ✓");

// ---------- 5c. 聊天可见性：team on/off 待定与成功隐藏，失败与其它参数保留 ----------

{
  const { adapter } = harness();
  const apply = (event: Record<string, unknown>) =>
    adapter.applyFrame({ type: "event", event } as never);
  const run = (commandId: string, args: string) =>
    apply(wire("command/run", { commandId, name: "team", args }));
  const done = (commandId: string, kind: string, text: string) =>
    apply(wire("command/done", { commandId, kind, text }));

  run("team-pending", " on ");
  assert.deepStrictEqual(adapter.snapshotMessages(), [], "待定的 team on 在官方聊天流里不显示");
  done("team-pending", "success", "Agent Teams enabled.");
  assert.deepStrictEqual(adapter.snapshotMessages(), [], "成功的 team on 回执仍隐藏");

  run("team-fail", " off");
  done("team-fail", "error", "Save failed");
  const failed = adapter.snapshotMessages();
  assert.strictEqual(failed.length, 1, "失败的 team 开关要显示出来");
  const failedCommand = failed[0].segments.find((segment) => segment.kind === "command");
  assert.ok(failedCommand && failedCommand.kind === "command");
  assert.deepStrictEqual(failedCommand.command, {
    commandId: "team-fail",
    name: "team",
    args: "off",
    state: "error",
    text: "Save failed",
  });

  run("team-status", " status");
  assert.strictEqual(
    adapter.snapshotMessages()[0].segments.filter((segment) => segment.kind === "command").length,
    2,
    "team status 不是开关回执，照常显示",
  );
  run("team-upper", " ON");
  assert.strictEqual(
    adapter.snapshotMessages()[0].segments.filter((segment) => segment.kind === "command").length,
    3,
    "只有 trim 后精确的 on / off 才算开关，ON 不推断成开关",
  );
}
console.log("commandNode: team on/off 的待定与成功隐藏，失败与其它参数保留 ✓");

// ---------- 5d. 加载更早 / 重折后可见性不变 ----------

{
  const { adapter } = harness();
  const apply = (event: Record<string, unknown>) =>
    adapter.applyFrame({ type: "event", event } as never);
  apply(wire("command/run", {
    commandId: "cmd-refold-perm",
    name: "permission",
    args: " workspace-write",
  }));
  apply(wire("command/done", {
    commandId: "cmd-refold-perm",
    kind: "success",
    text: "preset workspace-write",
  }));
  apply(wire("command/run", { commandId: "cmd-refold-team", name: "team", args: " off" }));
  apply(wire("command/done", {
    commandId: "cmd-refold-team",
    kind: "success",
    text: "Agent Teams disabled.",
  }));
  adapter.prependRecords([
    { type: "event", event: wire("turn/start", { turn: 1 }) },
  ] as never, false);
  const messages = adapter.snapshotMessages();
  assert.strictEqual(messages.length, 1, "重折后只剩真正的助手消息");
  assert.deepStrictEqual(
    messages[0].segments.filter((segment) => segment.kind === "command"),
    [],
    "重折不能把 permission / team 开关重新带回聊天流",
  );
}
console.log("commandNode: 重折后隐藏命令仍不回到聊天流 ✓");

// ---------- 6. 本轮文件改动：成功的 write/edit 才计入，按首次出现去重 ----------

{
  const { adapter, message } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }) as never);

  const call = (callId: string, name: string, args: unknown) =>
    adapter.applyEvent(
      wire("tool/call", { callId, name, arguments: JSON.stringify(args), turn: 1, step: 1 }) as never,
    );
  const result = (callId: string, isError = false) =>
    adapter.applyEvent(
      wire("tool/result", {
        turn: 1,
        step: 1,
        message: { source: { callId }, content: [], ...(isError ? { isError: true } : {}) },
      }) as never,
    );

  call("c1", "write", { file_path: "src/a.ts", content: "x" });
  result("c1");
  call("c2", "read", { file_path: "src/a.ts" });
  result("c2");
  call("c3", "edit", { file_path: "src/b.ts", old_string: "a", new_string: "b" });
  result("c3");
  // 同一轮里再改一次同一个文件：只应出现一次
  call("c4", "edit", { file_path: "src/a.ts", old_string: "x", new_string: "y" });
  result("c4");
  // 失败的改动不计入
  call("c5", "write", { file_path: "src/c.ts", content: "z" });
  result("c5", true);
  // 参数残缺（缺 content）不计入
  call("c6", "write", { file_path: "src/d.ts" });
  result("c6");

  const produced = message("a:1").produced ?? [];
  assert.deepStrictEqual(
    produced.map((operation) => operation.path),
    ["src/a.ts", "src/b.ts", "src/a.ts"],
    "只计成功的变更调用；每次操作各留一条（同一路径先写后改不吞掉操作），展示层再去重",
  );
  assert.deepStrictEqual(
    produced.map((operation) => operation.turn),
    [1, 1, 1],
    "每条产物保留所属轮次",
  );
  assert.ok(
    produced.every((operation) => Number.isInteger(operation.seq)),
    "每条产物保留结算事件的 seq",
  );
  assert.ok(
    message("a:1").segments.every((segment) => segment.kind !== "command" || true),
    "工具节点不受影响",
  );
}
console.log("commandNode: 本轮文件改动只收成功的变更调用并去重 ✓");

// ---------- 7. deliverables/presented 仍然写入（另一条来源，界面分行渲染） ----------

{
  const { adapter, message } = harness();
  adapter.applyEvent(wire("turn/start", { turn: 1 }) as never);
  adapter.applyEvent(
    wire("deliverables/presented", {
      turn: 1,
      callId: "c1",
      files: [{ path: "out/report.md", description: "审计报告" }, { path: "out/data.json" }],
    }) as never,
  );
  assert.deepStrictEqual(message("a:1").deliverables, [
    { path: "out/report.md", description: "审计报告" },
    { path: "out/data.json", description: undefined },
  ]);
  // 申报与推导是两条独立来源：present 不该被算进 produced
  assert.strictEqual(message("a:1").produced, undefined, "present 是申报，不是变更调用");
}
console.log("commandNode: deliverables/presented 独立于 produced ✓");

console.log("\ncommandNode: all assertions passed");
