/**
 * 文件组 3 个工具（`apply_patch` / `read_image` / `present`）的模型与视图判据。
 *
 * 覆盖：
 * 1. `parsePatch`：与执行器同一份补丁解析（新增 / 更新 / 移动 / 删除 / 多文件 /
 *    EOF heredoc / CRLF / 语法错误的行号与原因）；
 * 2. `patchSummaryOf` / `toolRowFilePath` / `applyPatchTargetsOf`：补丁摘要、
 *    单文件打开目标、逐文件目标在运行 / 成功 / 失败 / 嵌套下的可打开性；
 * 3. `producedPaths` 与 `SessionAdapter` 产物：多文件登记、移动只登记目标、
 *    删除不登记、部分失败（`meta.stopped`）按失败行处理、重放不重复；
 * 4. `imageCardOf`（经 `toolCardOf`）与 `SessionAdapter` 的图片结果接线；
 * 5. `presentFileNames` / `present` 卡（经 `toolCardOf`）与 `SessionAdapter` 的
 *    摘要、状态、错误名 + 错误码回退；
 * 6. `ToolRow` 展开体：图片卡与交付正文不重复渲染通用 IN/OUT，补丁目标只列一次。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionAdapter } from "../src/dsh/adapter";
import { producedPaths } from "../src/dsh/produced";
import type { MessageView, ToolCallView, ToolFileTargetView } from "../src/shared/chat";
import type { HostToWebview } from "../src/shared/ipc";
import {
  parseToolArgs,
  presentFileNames,
  toolCardOf,
  type ToolCardFacts,
} from "../src/shared/toolCard";
import { parsePatch, PatchParseError } from "../src/shared/toolPatch";
import {
  PATCH_TARGET_MOVE,
  PATCH_TARGET_SEPARATOR,
  applyPatchTargetsOf,
  patchSummaryOf,
  toolRowFilePath,
} from "../src/shared/toolPath";

const patchArgs = (patch: string) => JSON.stringify({ input: patch });
const lines = (...value: string[]) => value.join("\n");

// ---------- 1. parsePatch：与执行器同一份语法 ----------

const MULTI_PATCH = lines(
  "*** Begin Patch",
  "*** Add File: src/new.ts",
  "+line one",
  "+line two",
  "*** Update File: src/old.ts",
  "@@ function old",
  " context",
  "-removed",
  "+added",
  "*** Update File: src/from.ts",
  "*** Move to: src/to.ts",
  "@@",
  "-old",
  "+new",
  "*** Delete File: src/gone.ts",
  "*** End Patch",
);

const ADD_PATCH = lines("*** Begin Patch", "*** Add File: src/new.ts", "+hello", "*** End Patch");
const UPDATE_PATCH = lines(
  "*** Begin Patch",
  "*** Update File: src/old.ts",
  "@@",
  "-old",
  "+new",
  "*** End Patch",
);
const MOVE_PATCH = lines(
  "*** Begin Patch",
  "*** Update File: src/from.ts",
  "*** Move to: src/to.ts",
  "@@",
  "-old",
  "+new",
  "*** End Patch",
);
const DELETE_PATCH = lines("*** Begin Patch", "*** Delete File: src/gone.ts", "*** End Patch");
const ABS_ADD_PATCH = lines("*** Begin Patch", "*** Add File: /repo/abs.ts", "+x", "*** End Patch");
const ABS_PATCH = lines(
  "*** Begin Patch",
  "*** Add File: /repo/abs-new.ts",
  "+a",
  "*** Update File: relative-old.ts",
  "@@",
  "-x",
  "+y",
  "*** End Patch",
);

{
  const operations = parsePatch(MULTI_PATCH);
  assert.deepStrictEqual(operations, [
    { kind: "add", path: "src/new.ts", lineNumber: 2, content: "line one\nline two\n" },
    {
      kind: "update",
      path: "src/old.ts",
      lineNumber: 5,
      hunks: [
        {
          lineNumber: 6,
          context: "function old",
          oldLines: ["context", "removed"],
          newLines: ["context", "added"],
          isEndOfFile: false,
        },
      ],
    },
    {
      kind: "update",
      path: "src/from.ts",
      lineNumber: 10,
      moveTo: "src/to.ts",
      hunks: [{ lineNumber: 12, oldLines: ["old"], newLines: ["new"], isEndOfFile: false }],
    },
    { kind: "delete", path: "src/gone.ts", lineNumber: 15 },
  ]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(operations)), operations, "解析结果可 JSON 往返");
  const moved = operations[2];
  assert.ok(moved !== undefined && moved.kind === "update");
  const movedHunk = moved.hunks[0];
  assert.ok(movedHunk !== undefined);
  assert.ok(!("context" in movedHunk), "无 @@ 文本的块不凭空带 context");
  assert.deepStrictEqual(parsePatch(lines("*** Begin Patch", "*** End Patch")), [], "空补丁返回空数组");

  // 隐式首块（无 @@ 标记）：行号取首条内容行
  const implicit = parsePatch(lines("*** Begin Patch", "*** Update File: a", " keep", "-old", "+new", "*** End Patch"));
  assert.deepStrictEqual(implicit, [
    {
      kind: "update",
      path: "a",
      lineNumber: 2,
      hunks: [
        { lineNumber: 3, oldLines: ["keep", "old"], newLines: ["keep", "new"], isEndOfFile: false },
      ],
    },
  ]);

  // *** End of File 只标在前一个块上，之后的 @@ 另起一块
  const eof = parsePatch(
    lines(
      "*** Begin Patch",
      "*** Update File: a.ts",
      "@@ first",
      " one",
      "*** End of File",
      "@@ second",
      " two",
      "*** End Patch",
    ),
  );
  assert.strictEqual(eof[0].kind, "update");
  if (eof[0].kind === "update") {
    assert.deepStrictEqual(eof[0].hunks, [
      { lineNumber: 3, context: "first", oldLines: ["one"], newLines: ["one"], isEndOfFile: true },
      { lineNumber: 6, context: "second", oldLines: ["two"], newLines: ["two"], isEndOfFile: false },
    ]);
  }
  const eofBlank = parsePatch(
    lines(
      "*** Begin Patch",
      "*** Update File: a",
      "@@",
      "-x",
      "+y",
      "*** End of File",
      "",
      "@@ next",
      "-z",
      "+w",
      "*** End Patch",
    ),
  );
  assert.strictEqual(eofBlank[0].kind, "update");
  if (eofBlank[0].kind === "update") {
    assert.strictEqual(eofBlank[0].hunks.length, 2, "EOF 后的空行不打断后续块");
    assert.strictEqual(eofBlank[0].hunks[0].isEndOfFile, true);
    assert.strictEqual(eofBlank[0].hunks[1].context, "next");
  }

  // 字面 EOF heredoc 包装；行号按含包装行的原始输入计
  const heredoc = parsePatch(
    ["<<'EOF'", "*** Begin Patch", "*** Add File: a.txt", "+x", "*** End Patch", "EOF"].join("\n"),
  );
  assert.deepStrictEqual(heredoc, [{ kind: "add", path: "a.txt", lineNumber: 3, content: "x\n" }]);
  for (const fence of ["<<EOF", '<<"EOF"']) {
    const wrapped = parsePatch([fence, "*** Begin Patch", "*** Add File: a.txt", "+x", "*** End Patch", "EOF"].join("\n"));
    assert.deepStrictEqual(wrapped, [{ kind: "add", path: "a.txt", lineNumber: 3, content: "x\n" }]);
  }

  // 前导空白计入行号；CRLF 正常解析
  const indented = parsePatch("\n\n*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch\n");
  assert.deepStrictEqual(indented, [{ kind: "add", path: "a.txt", lineNumber: 4, content: "x\n" }]);
  const crlf = parsePatch(["*** Begin Patch", "*** Update File: a", "@@", "-old", "+new", "*** End Patch"].join("\r\n"));
  assert.deepStrictEqual(crlf, [
    {
      kind: "update",
      path: "a",
      lineNumber: 2,
      hunks: [{ lineNumber: 3, oldLines: ["old"], newLines: ["new"], isEndOfFile: false }],
    },
  ]);

  // 新增文件没有内容行也合法
  const emptyAdd = parsePatch(lines("*** Begin Patch", "*** Add File: empty.txt", "*** End Patch"));
  assert.deepStrictEqual(emptyAdd, [{ kind: "add", path: "empty.txt", lineNumber: 2, content: "" }]);
}

{
  const parseError = (patch: string): PatchParseError => {
    try {
      parsePatch(patch);
    } catch (error) {
      assert.ok(error instanceof PatchParseError, `应当抛 PatchParseError：${String(error)}`);
      assert.ok(error instanceof Error);
      return error;
    }
    throw new Error("补丁应当解析失败");
  };
  const fails = (patch: string, lineNumber: number, reason: string) => {
    const error = parseError(patch);
    assert.strictEqual(error.name, "PatchParseError");
    assert.strictEqual(error.lineNumber, lineNumber, reason);
    assert.strictEqual(error.reason, reason);
    assert.strictEqual(error.message, `Invalid patch at line ${lineNumber}: ${reason}`);
  };

  fails("*** Add File: a\n+x\n*** End Patch", 1, "Expected '*** Begin Patch'");
  fails("*** Begin Patch\n*** Add File: a\n+x", 3, "Expected '*** End Patch'");
  fails(
    lines("*** Begin Patch", "*** Environment ID: env-1", "*** End Patch"),
    2,
    "Environment ID headers are unsupported; the caller selects the filesystem provider",
  );
  fails(
    lines("*** Begin Patch", "*** Add File: a", "plain", "*** End Patch"),
    3,
    "Expected an Add File, Delete File, or Update File header; added content must start with +",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "?bad", "*** End Patch"),
    4,
    "Expected a context (' '), added ('+'), removed ('-') line, or '@@'",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "*** End Patch"),
    2,
    "Update for 'a' requires at least one hunk",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "*** End Patch"),
    4,
    "Update hunk must contain context, added, or removed lines",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "@@", "+x", "*** End Patch"),
    4,
    "Update hunk must contain context, added, or removed lines",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "*** End of File", "+x", "*** End Patch"),
    4,
    "Update hunk must contain context, added, or removed lines",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "-x", "+y", "*** End of File", "oops", "*** End Patch"),
    7,
    "Expected '@@' after '*** End of File'",
  );
  fails(
    lines("*** Begin Patch", "*** Update File: a", "@@", "-x", "+y", "*** Move to: b", "*** End Patch"),
    6,
    "Expected a context (' '), added ('+'), removed ('-') line, or '@@'",
  );
  fails(
    lines("*** Begin Patch", "*** End Patch", "junk", "*** End Patch"),
    3,
    "Unexpected content after '*** End Patch'",
  );
  // 前导空行时错误行号也按原始输入计
  fails("\n\n*** Begin Patch\n*** Add File: a\nplain\n*** End Patch", 5,
    "Expected an Add File, Delete File, or Update File header; added content must start with +");
}
console.log("toolFiles: parsePatch 的多文件/移动/删除/EOF/包装/CRLF 与错误行号 ✓");

// ---------- 2. 补丁摘要与打开目标 ----------

{
  assert.strictEqual(PATCH_TARGET_SEPARATOR, ", ");
  assert.strictEqual(PATCH_TARGET_MOVE, " → ");

  const multi = patchSummaryOf(patchArgs(MULTI_PATCH));
  assert.strictEqual(
    multi.summary,
    "src/new.ts, src/old.ts, src/from.ts → src/to.ts, src/gone.ts",
    "摘要按补丁顺序拼接：多文件用逗号，移动写成源 → 目标",
  );
  assert.strictEqual(multi.filePath, undefined, "多文件没有整行单一打开目标");
  assert.deepStrictEqual(multi.targets, [
    { id: 2, label: "src/new.ts", filePath: "src/new.ts" },
    { id: 5, label: "src/old.ts", filePath: "src/old.ts" },
    { id: 10, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
    { id: 15, label: "src/gone.ts", filePath: undefined },
  ]);

  const add = patchSummaryOf(patchArgs(ADD_PATCH));
  assert.deepStrictEqual(add, {
    summary: "src/new.ts",
    filePath: "src/new.ts",
    targets: [{ id: 2, label: "src/new.ts", filePath: "src/new.ts" }],
  });
  const update = patchSummaryOf(patchArgs(UPDATE_PATCH));
  assert.deepStrictEqual(update, {
    summary: "src/old.ts",
    filePath: "src/old.ts",
    targets: [{ id: 2, label: "src/old.ts", filePath: "src/old.ts" }],
  });
  const move = patchSummaryOf(patchArgs(MOVE_PATCH));
  assert.deepStrictEqual(move, {
    summary: "src/from.ts → src/to.ts",
    targets: [{ id: 2, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" }],
  });
  assert.ok(!("filePath" in move), "移动不提供整行单一打开目标（只能展开后逐文件打开）");
  const remove = patchSummaryOf(patchArgs(DELETE_PATCH));
  assert.deepStrictEqual(remove, {
    summary: "src/gone.ts",
    targets: [{ id: 2, label: "src/gone.ts", filePath: undefined }],
  });
  assert.ok(!("filePath" in remove), "删除不提供打开目标");

  // 半截 / 非法 / 非字符串参数一律空摘要，不猜文件
  for (const raw of [
    "{}",
    "[]",
    "null",
    '{"input":"*** Begin Patch\\n*** Add File: a',
    JSON.stringify({ input: 42 }),
    JSON.stringify({ input: "" }),
    patchArgs("not a patch"),
    patchArgs(lines("*** Begin Patch", "*** Update File: a", "*** End Patch")),
  ]) {
    assert.deepStrictEqual(patchSummaryOf(raw), { summary: "", targets: [] }, `非法补丁应为空摘要：${raw}`);
  }
}

{
  const rowPath = (
    argsRaw: string,
    extra: Partial<Omit<Parameters<typeof toolRowFilePath>[0], "name" | "argsRaw">> = {},
  ) => toolRowFilePath({ name: "apply_patch", argsRaw, settled: true, isError: false, ...extra });

  // 单个新增 / 非移动更新：整行唯一目标
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH)), "src/new.ts");
  assert.strictEqual(rowPath(patchArgs(UPDATE_PATCH)), "src/old.ts");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { settled: false }), undefined, "运行中的相对参数不是打开目标");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { isError: true }), undefined, "失败的相对参数不是打开目标");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { parentCallId: "root" }), undefined, "嵌套的相对参数不是打开目标");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { isError: true, parentCallId: "root" }), undefined);

  // 绝对参数在运行中 / 失败 / 嵌套都可用
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH)), "/repo/abs.ts");
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH), { settled: false }), "/repo/abs.ts");
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH), { isError: true }), "/repo/abs.ts");
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH), { parentCallId: "root" }), "/repo/abs.ts");

  // 记录值优先：只在结算后读取，覆盖已有参数路径；无效记录值回退参数
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { meta: { path: "/exec/real.ts" } }), "/exec/real.ts");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { meta: { path: "relative/bad" } }), "src/new.ts");
  assert.strictEqual(rowPath(patchArgs(ADD_PATCH), { settled: false, meta: { path: "/exec/real.ts" } }), undefined);
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH), { settled: false, meta: { path: "/exec/real.ts" } }), "/repo/abs.ts");
  assert.strictEqual(rowPath(patchArgs(ABS_ADD_PATCH), { isError: true, meta: { path: "/exec/real.ts" } }), "/exec/real.ts");

  // 移动 / 删除 / 多文件没有整行唯一打开目标；即使记录值绝对也不凭空造动作
  assert.strictEqual(rowPath(patchArgs(MOVE_PATCH)), undefined);
  assert.strictEqual(rowPath(patchArgs(MOVE_PATCH), { meta: { path: "/exec/to.ts" } }), undefined);
  assert.strictEqual(rowPath(patchArgs(DELETE_PATCH)), undefined);
  assert.strictEqual(rowPath(patchArgs(DELETE_PATCH), { meta: { path: "/exec/gone.ts" } }), undefined);
  assert.strictEqual(rowPath(patchArgs(MULTI_PATCH)), undefined);
  assert.strictEqual(rowPath(patchArgs(MULTI_PATCH), { meta: { path: "/exec/any.ts" } }), undefined);
  assert.strictEqual(rowPath("not json"), undefined);
  assert.strictEqual(rowPath("not json", { meta: { path: "/exec/any.ts" } }), undefined);
  assert.strictEqual(rowPath(patchArgs("*** Begin Patch\n*** Update File: a\n*** End Patch")), undefined);
}
console.log("toolFiles: 补丁摘要与单文件打开目标（移动/删除/失败/多文件） ✓");

{
  const targetsOf = (
    argsRaw: string,
    extra: Partial<Omit<Parameters<typeof applyPatchTargetsOf>[0], "argsRaw">> = {},
  ) => applyPatchTargetsOf({ argsRaw, settled: true, isError: false, ...extra });

  // 单文件新增 / 更新 / 删除不另给逐文件列表；单文件移动要列（源 → 目标）
  assert.strictEqual(targetsOf(patchArgs(ADD_PATCH)), undefined);
  assert.strictEqual(targetsOf(patchArgs(UPDATE_PATCH)), undefined);
  assert.strictEqual(targetsOf(patchArgs(DELETE_PATCH)), undefined);
  assert.deepStrictEqual(targetsOf(patchArgs(MOVE_PATCH)), [
    { id: 2, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
  ]);

  // 多文件成功根调用：新增 / 更新 / 移动目标可打开，删除只显示文字
  const multi = targetsOf(patchArgs(MULTI_PATCH));
  assert.deepStrictEqual(multi, [
    { id: 2, label: "src/new.ts", filePath: "src/new.ts" },
    { id: 5, label: "src/old.ts", filePath: "src/old.ts" },
    { id: 10, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
    { id: 15, label: "src/gone.ts", filePath: undefined },
  ]);

  // 运行中 / 失败 / 嵌套：相对目标不可打开，但 id / 标签 / 移动源仍保留
  for (const state of [
    { settled: false },
    { isError: true },
    { parentCallId: "root" },
    { isError: true, parentCallId: "root" },
  ]) {
    const targets = targetsOf(patchArgs(MULTI_PATCH), state);
    assert.ok(targets, `目标列表仍保留：${JSON.stringify(state)}`);
    assert.deepStrictEqual(targets.map((target) => [target.id, target.from, target.label]), [
      [2, undefined, "src/new.ts"],
      [5, undefined, "src/old.ts"],
      [10, "src/from.ts", "src/to.ts"],
      [15, undefined, "src/gone.ts"],
    ]);
    assert.ok(targets.every((target) => target.filePath === undefined), "相对目标不可打开");
  }
  const moveRunning = targetsOf(patchArgs(MOVE_PATCH), { settled: false });
  assert.ok(moveRunning);
  assert.strictEqual(moveRunning[0].filePath, undefined, "运行中的移动目标相对路径不可打开");

  // 绝对参数在运行 / 失败 / 嵌套都保留打开路径；同一次补丁里的相对目标仍被剔除
  for (const state of [{ settled: false }, { isError: true }, { parentCallId: "root" }]) {
    const targets = targetsOf(patchArgs(ABS_PATCH), state);
    assert.ok(targets);
    assert.strictEqual(targets[0].filePath, "/repo/abs-new.ts", `绝对目标保留：${JSON.stringify(state)}`);
    assert.strictEqual(targets[1].filePath, undefined, `相对目标仍不可打开：${JSON.stringify(state)}`);
  }
  const moveAbs = lines(
    "*** Begin Patch",
    "*** Update File: src/from.ts",
    "*** Move to: /repo/abs-to.ts",
    "@@",
    "-old",
    "+new",
    "*** End Patch",
  );
  const moveFailed = targetsOf(patchArgs(moveAbs), { isError: true });
  assert.ok(moveFailed);
  assert.strictEqual(moveFailed[0].filePath, "/repo/abs-to.ts", "失败的绝对移动目标仍可打开");
  assert.strictEqual(moveFailed[0].from, "src/from.ts");

  assert.strictEqual(targetsOf("{}"), undefined);
  assert.strictEqual(targetsOf("not json"), undefined);
  assert.strictEqual(targetsOf(patchArgs("not a patch")), undefined);
  assert.strictEqual(targetsOf(patchArgs(lines("*** Begin Patch", "*** End Patch"))), undefined);
}
console.log("toolFiles: 补丁逐文件目标的可打开性（移动/删除/失败/多文件） ✓");

// ---------- 3. producedPaths 与适配器产物 ----------

{
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs(MULTI_PATCH)), [
    "src/new.ts",
    "src/old.ts",
    "src/to.ts",
  ], "多文件：新增/更新登记文件本身，移动只登记目标，删除不登记");
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs(MOVE_PATCH)), ["src/to.ts"]);
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs(ADD_PATCH)), ["src/new.ts"]);
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs(UPDATE_PATCH)), ["src/old.ts"]);
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs(DELETE_PATCH)), []);
  assert.deepStrictEqual(producedPaths("apply_patch", patchArgs("not a patch")), []);
  assert.deepStrictEqual(producedPaths("apply_patch", "{}"), []);
  assert.deepStrictEqual(producedPaths("apply_patch", '{"input":'), []);
  assert.deepStrictEqual(
    producedPaths("apply_patch", JSON.stringify({ input: ADD_PATCH, file_path: "/ignored.ts" })),
    ["src/new.ts"],
    "apply_patch 只认补丁目标，不把其它参数当产物",
  );

  // 其余工具仍走 producedPath 的既有规则
  assert.deepStrictEqual(producedPaths("write", JSON.stringify({ file_path: "src/w.ts", content: "x" })), ["src/w.ts"]);
  assert.deepStrictEqual(
    producedPaths("edit", JSON.stringify({ file_path: "src/e.ts", old_string: "a", new_string: "b" })),
    ["src/e.ts"],
  );
  assert.deepStrictEqual(producedPaths("write", JSON.stringify({ file_path: "src/w.ts" })), []);
  assert.deepStrictEqual(producedPaths("read", JSON.stringify({ file_path: "src/w.ts" })), []);
  assert.deepStrictEqual(producedPaths("read_image", JSON.stringify({ file_path: "src/a.png" })), []);
  assert.deepStrictEqual(producedPaths("pwsh", JSON.stringify({ command: "echo hi" })), []);
}
console.log("toolFiles: producedPaths 多目标补丁与单目标工具委派 ✓");

interface Harness {
  adapter: SessionAdapter;
  frames: HostToWebview[];
  message(id?: string): MessageView;
  tool(callId: string): ToolCallView;
}

function harness(): Harness {
  const frames: HostToWebview[] = [];
  const adapter = new SessionAdapter((frame) => frames.push(frame));
  const message = (id = "a:1") => {
    const snapshot = adapter.snapshotMessages().find((candidate) => candidate.id === id);
    assert.ok(snapshot, `应存在消息 ${id}`);
    return snapshot;
  };
  const tool = (callId: string) => {
    for (const candidate of adapter.snapshotMessages()) {
      for (const segment of candidate.segments) {
        if (segment.kind === "tool" && segment.tool.id === callId) return segment.tool;
      }
    }
    throw new Error(`找不到工具调用 ${callId}`);
  };
  return { adapter, frames, message, tool };
}

let seq = 0;
function wire(type: string, data: unknown) {
  seq += 1;
  return { type, seq, time: 1_789_147_200_000 + seq, data };
}

function call(
  adapter: SessionAdapter,
  callId: string,
  name: string,
  args: unknown,
  options: { parentCallId?: string } = {},
): void {
  adapter.applyEvent(
    wire("tool/call", {
      turn: 1,
      step: 1,
      callId,
      name,
      arguments: typeof args === "string" ? args : JSON.stringify(args),
      ...(options.parentCallId === undefined ? {} : { parentCallId: options.parentCallId }),
    }) as never,
  );
}

function result(
  adapter: SessionAdapter,
  callId: string,
  options: {
    meta?: unknown;
    isError?: boolean;
    turn?: number;
    content?: unknown;
    error?: unknown;
  } = {},
) {
  const event = wire("tool/result", {
    turn: options.turn ?? 1,
    step: 1,
    ...(options.meta === undefined ? {} : { meta: options.meta }),
    ...(options.error === undefined ? {} : { error: options.error }),
    message: {
      id: `r-${callId}`,
      role: "tool",
      toolCallId: callId,
      isError: options.isError === true,
      content: options.content ?? [{ type: "text", text: options.isError ? "boom" : "ok" }],
      source: { kind: "tool", callId },
    },
  });
  adapter.applyEvent(event as never);
  return event;
}

{
  // 多文件 apply_patch：摘要、运行中/结算后的逐文件目标、产物登记与重放去重
  const h = harness();
  call(h.adapter, "p-multi", "apply_patch", { input: MULTI_PATCH });
  const running = h.tool("p-multi");
  assert.strictEqual(running.status, "running");
  assert.strictEqual(running.detail, "src/new.ts, src/old.ts, src/from.ts → src/to.ts, src/gone.ts");
  assert.strictEqual(running.command, running.detail, "补丁摘要就是行头 detail / command");
  assert.strictEqual(running.filePath, undefined, "多文件没有整行打开目标");
  assert.deepStrictEqual(running.fileTargets?.map((target) => target.label), [
    "src/new.ts",
    "src/old.ts",
    "src/to.ts",
    "src/gone.ts",
  ]);
  assert.ok(running.fileTargets?.every((target) => target.filePath === undefined), "运行中的相对目标不可打开");

  const event = result(h.adapter, "p-multi", { turn: 1 });
  const done = h.tool("p-multi");
  assert.strictEqual(done.status, "ok");
  assert.strictEqual(done.filePath, undefined);
  assert.deepStrictEqual(done.fileTargets, [
    { id: 2, label: "src/new.ts", filePath: "src/new.ts" },
    { id: 5, label: "src/old.ts", filePath: "src/old.ts" },
    { id: 10, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
    { id: 15, label: "src/gone.ts", filePath: undefined },
  ]);
  assert.deepStrictEqual(h.message().produced, [
    { path: "src/new.ts", seq: event.seq, turn: 1 },
    { path: "src/old.ts", seq: event.seq, turn: 1 },
    { path: "src/to.ts", seq: event.seq, turn: 1 },
  ], "一次补丁按目标顺序登记全部产物，删除不登记，移动只登记目标");
  const snapshot = h.message().produced;
  h.adapter.applyEvent(event as never);
  assert.deepStrictEqual(h.message().produced, snapshot, "同一结果重放不重复登记产物");
}

{
  // 单文件新增：整行可打开；产物一条；无逐文件列表
  const h = harness();
  call(h.adapter, "p-add", "apply_patch", { input: ADD_PATCH });
  const event = result(h.adapter, "p-add");
  const done = h.tool("p-add");
  assert.strictEqual(done.status, "ok");
  assert.strictEqual(done.filePath, "src/new.ts");
  assert.strictEqual(done.fileTargets, undefined);
  assert.deepStrictEqual(h.message().produced, [{ path: "src/new.ts", seq: event.seq, turn: 1 }]);
}

{
  // 单文件移动：行头无打开目标；展开目标指向移动后的路径；产物只登记目标
  const h = harness();
  call(h.adapter, "p-move", "apply_patch", { input: MOVE_PATCH });
  assert.strictEqual(h.tool("p-move").filePath, undefined);
  assert.strictEqual(h.tool("p-move").fileTargets?.[0].filePath, undefined, "运行中相对移动目标不可打开");
  const event = result(h.adapter, "p-move");
  const done = h.tool("p-move");
  assert.strictEqual(done.status, "ok");
  assert.strictEqual(done.filePath, undefined);
  assert.deepStrictEqual(done.fileTargets, [
    { id: 2, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
  ]);
  assert.deepStrictEqual(h.message().produced, [{ path: "src/to.ts", seq: event.seq, turn: 1 }]);
}

{
  // 单文件删除：摘要可见但不登记产物、没有打开目标
  const h = harness();
  call(h.adapter, "p-del", "apply_patch", { input: DELETE_PATCH });
  assert.strictEqual(h.tool("p-del").detail, "src/gone.ts");
  result(h.adapter, "p-del");
  const done = h.tool("p-del");
  assert.strictEqual(done.status, "ok");
  assert.strictEqual(done.filePath, undefined);
  assert.strictEqual(done.fileTargets, undefined);
  assert.strictEqual(h.message().produced, undefined, "删除不登记为产物");
}

{
  // 部分失败（meta.stopped）：apply_patch 行按 error；相对目标不可打开；不登记产物
  const h = harness();
  call(h.adapter, "p-stop", "apply_patch", { input: MULTI_PATCH });
  result(h.adapter, "p-stop", { meta: { stopped: true } });
  const stopped = h.tool("p-stop");
  assert.strictEqual(stopped.status, "error");
  assert.strictEqual(stopped.detail, "src/new.ts, src/old.ts, src/from.ts → src/to.ts, src/gone.ts");
  assert.ok(stopped.fileTargets && stopped.fileTargets.every((target) => target.filePath === undefined));
  assert.strictEqual(h.message().produced, undefined, "部分失败不能登记产物");

  // 同一 meta.stopped 对其它工具不改变成功语义
  const other = harness();
  call(other.adapter, "w-stop", "write", { file_path: "src/w.ts", content: "x" });
  result(other.adapter, "w-stop", { meta: { path: "/exec/src/w.ts", stopped: true } });
  assert.strictEqual(other.tool("w-stop").status, "ok", "stopped 只对 apply_patch 改变行状态");
  assert.deepStrictEqual(other.message().produced?.map((operation) => operation.path), ["/exec/src/w.ts"]);
}

{
  // 失败 / 嵌套：不登记产物；相对目标不可打开；绝对目标仍保留打开路径
  const h = harness();
  call(h.adapter, "p-abs", "apply_patch", { input: ABS_PATCH });
  result(h.adapter, "p-abs", { isError: true });
  const failed = h.tool("p-abs");
  assert.strictEqual(failed.status, "error");
  assert.strictEqual(failed.filePath, undefined);
  assert.strictEqual(failed.fileTargets?.[0].filePath, "/repo/abs-new.ts", "失败的绝对目标仍保留");
  assert.strictEqual(failed.fileTargets?.[1].filePath, undefined, "失败的相对目标不可打开");
  assert.strictEqual(h.message().produced, undefined);

  const nested = harness();
  call(nested.adapter, "p-nested", "apply_patch", { input: MULTI_PATCH }, { parentCallId: "root" });
  result(nested.adapter, "p-nested");
  assert.strictEqual(nested.tool("p-nested").status, "ok");
  assert.ok(nested.tool("p-nested").fileTargets?.every((target) => target.filePath === undefined));
  assert.strictEqual(nested.message().produced, undefined, "嵌套调用不登记根产物");

  // 单文件失败时相对参数不成为打开目标；记录值绝对时优先
  const single = harness();
  call(single.adapter, "p-fail", "apply_patch", { input: ADD_PATCH });
  result(single.adapter, "p-fail", { isError: true });
  assert.strictEqual(single.tool("p-fail").filePath, undefined);
  const recorded = harness();
  call(recorded.adapter, "p-fail", "apply_patch", { input: ADD_PATCH });
  result(recorded.adapter, "p-fail", { isError: true, meta: { path: "/exec/real.ts" } });
  assert.strictEqual(recorded.tool("p-fail").filePath, "/exec/real.ts", "失败时绝对记录值仍可打开");
  assert.strictEqual(recorded.message().produced, undefined);
}

{
  // 无效 meta.path：绝对参数按目标回退登记，相对目标不登记
  const h = harness();
  call(h.adapter, "p-fallback", "apply_patch", { input: ABS_PATCH });
  const event = result(h.adapter, "p-fallback", { meta: { path: "relative-invalid" } });
  assert.strictEqual(h.tool("p-fallback").status, "ok");
  assert.deepStrictEqual(h.message().produced, [
    { path: "/repo/abs-new.ts", seq: event.seq, turn: 1 },
  ], "绝对参数在无效记录值下回退登记；相对目标不登记");

  // 绝对记录值覆盖参数拼写，保留 argumentPath 别名
  const recorded = harness();
  call(recorded.adapter, "p-recorded", "apply_patch", { input: ADD_PATCH });
  const recordedEvent = result(recorded.adapter, "p-recorded", { meta: { path: "/exec/real.ts" } });
  assert.strictEqual(recorded.tool("p-recorded").filePath, "/exec/real.ts");
  assert.deepStrictEqual(recorded.message().produced, [
    { path: "/exec/real.ts", argumentPath: "src/new.ts", seq: recordedEvent.seq, turn: 1 },
  ]);
}

{
  // 非法补丁：摘要空、无目标、不登记产物，但行照常结算
  const h = harness();
  call(h.adapter, "p-bad", "apply_patch", { input: "not a patch" });
  assert.strictEqual(h.tool("p-bad").detail, "");
  assert.strictEqual(h.tool("p-bad").filePath, undefined);
  assert.strictEqual(h.tool("p-bad").fileTargets, undefined);
  result(h.adapter, "p-bad");
  assert.strictEqual(h.tool("p-bad").status, "ok");
  assert.strictEqual(h.message().produced, undefined);
}
console.log("toolFiles: SessionAdapter 的补丁摘要/目标/移动/删除/失败/多文件与产物 ✓");

// ---------- 4. presentFileNames 与 present 卡 ----------

{
  assert.strictEqual(
    presentFileNames(JSON.stringify({ files: [{ path: "out/a.md" }, { path: "out/b.pdf" }] })),
    "out/a.md, out/b.pdf",
  );
  assert.strictEqual(
    presentFileNames(JSON.stringify({ files: [{ path: "a" }, { path: 42 }, null, "x", { name: "no-path" }, { path: "b" }] })),
    "a, b",
    "只取对象上的字符串 path，其余项跳过",
  );
  assert.strictEqual(presentFileNames(JSON.stringify({ files: [] })), "", "files 为空数组时为空串");
  for (const raw of [
    '{"files":[{"path":"out/a.md"},{"path":"out/',
    "not json",
    "{}",
    "[]",
    "null",
    '"text"',
    JSON.stringify({ files: "out/a.md" }),
    JSON.stringify({ files: { path: "out/a.md" } }),
  ]) {
    assert.strictEqual(presentFileNames(raw), raw, `不是带 files 数组的对象时原样显示：${raw}`);
  }
}

{
  const card = (overrides: Partial<ToolCardFacts> = {}) =>
    toolCardOf({
      name: "present",
      argsRaw: JSON.stringify({ files: [{ path: "out/a.md" }] }),
      isError: false,
      interrupted: false,
      settled: true,
      ...overrides,
    });

  assert.deepStrictEqual(card({ settled: false }), { kind: "present", details: "" }, "运行中就有交付卡，正文为空");
  assert.deepStrictEqual(card({ settled: false, argsRaw: '{"files":[{"path":"out/' }), {
    kind: "present",
    details: "",
  });
  assert.deepStrictEqual(card({ settled: false, isError: true }), { kind: "present", details: "" });

  // 内容块按顺序拍平：text 取原文，其它块 JSON 序列化，换行连接
  assert.deepStrictEqual(
    card({
      content: [{ type: "text", text: "第一行" }, { type: "text", text: "第二行" }],
      output: "ignored",
    }),
    { kind: "present", details: "第一行\n第二行" },
    "有内容块时正文取内容块，不取拍平输出",
  );
  assert.deepStrictEqual(
    card({ content: [{ type: "text", text: "a" }, { type: "json", value: 1 }] }),
    { kind: "present", details: 'a\n{"type":"json","value":1}' },
  );
  assert.deepStrictEqual(card({ content: undefined, output: "仅输出" }), { kind: "present", details: "仅输出" });
  assert.deepStrictEqual(card({ content: undefined, output: undefined }), { kind: "present", details: "" });

  // 空内容失败回退为「错误名: 错误码」；有内容时内容优先
  assert.deepStrictEqual(
    card({ content: [], output: "", isError: true, errorName: "ToolError", errorCode: "E_FAIL" }),
    { kind: "present", details: "ToolError: E_FAIL" },
  );
  assert.deepStrictEqual(
    card({ content: undefined, output: "", isError: true, errorName: "ToolError", errorCode: "E_FAIL" }),
    { kind: "present", details: "ToolError: E_FAIL" },
  );
  assert.deepStrictEqual(
    card({ content: [{ type: "text", text: "boom" }], isError: true, errorName: "ToolError", errorCode: "E_FAIL" }),
    { kind: "present", details: "boom" },
  );
  for (const partial of [
    { errorName: "ToolError" },
    { errorCode: "E_FAIL" },
  ]) {
    assert.deepStrictEqual(
      card({ content: [], output: "", isError: true, ...partial }),
      { kind: "present", details: "" },
      "错误名与错误码缺一不拼回退文本",
    );
  }
  assert.deepStrictEqual(
    card({ content: [], output: "", isError: true, errorName: "", errorCode: "E_FAIL" }),
    { kind: "present", details: ": E_FAIL" },
    "错误名按原样拼接（空串不额外过滤）",
  );
  assert.deepStrictEqual(
    card({ content: [], output: "", isError: false, errorName: "ToolError", errorCode: "E_FAIL" }),
    { kind: "present", details: "" },
    "成功结果不拼错误名 + 错误码",
  );
  assert.deepStrictEqual(
    card({ content: [{ type: "text", text: "中断" }], interrupted: true }),
    { kind: "present", details: "中断" },
    "中断也保留交付正文",
  );
}
console.log("toolFiles: presentFileNames 与 present 卡（正文拍平/错误回退） ✓");

// ---------- 5. imageCardOf 与 read_image 卡 ----------

const ENVELOPE = lines(
  "<path>/repo/shot.png</path>",
  "<type>image</type>",
  "<content>",
  "iVBORw0KGgo=",
  "</content>",
);
const IMAGE_ATTACHMENT = {
  attachmentId: "sha256:abc",
  mediaType: "image/png",
  bytes: 1234,
  width: 640,
  height: 480,
  name: "shot.png",
};

{
  const card = (overrides: Partial<ToolCardFacts> = {}) =>
    toolCardOf({
      name: "read_image",
      argsRaw: JSON.stringify({ file_path: "src/shot.png" }),
      output: "raw output",
      content: [{ type: "text", text: ENVELOPE }, { type: "image", attachment: IMAGE_ATTACHMENT }],
      meta: { path: "/repo/shot.png" },
      isError: false,
      interrupted: false,
      settled: true,
      ...overrides,
    });
  const withContent = (content: unknown[], overrides: Partial<ToolCardFacts> = {}) => card({ content, ...overrides });

  assert.deepStrictEqual(card(), {
    kind: "image",
    path: "/repo/shot.png",
    images: [
      {
        attachmentId: "sha256:abc",
        mediaType: "image/png",
        bytes: 1234,
        width: 640,
        height: 480,
        name: "shot.png",
      },
    ],
  });

  // 被缩小过的图片保留原始尺寸；可选字段不凭空出现
  const big = {
    attachmentId: "sha256:big",
    mediaType: "image/jpeg",
    bytes: 9999,
    width: 800,
    height: 600,
    originalDimensions: { width: 3200, height: 2400 },
  };
  const bigCard = withContent([{ type: "text", text: ENVELOPE }, { type: "image", attachment: big }]);
  assert.ok(bigCard && bigCard.kind === "image");
  assert.deepStrictEqual(bigCard.images, [big]);
  assert.ok(!("name" in bigCard.images[0]), "未给 name 时不带该字段");
  assert.strictEqual(bigCard.extraText, undefined, "无额外文本时不带 extraText");

  // 额外文本按顺序换行连接，信封本身不重复出现
  const extra = withContent([
    { type: "text", text: ENVELOPE },
    { type: "text", text: "note one" },
    { type: "image", attachment: IMAGE_ATTACHMENT },
    { type: "text", text: "note two" },
  ]);
  assert.ok(extra && extra.kind === "image");
  assert.strictEqual(extra.extraText, "note one\nnote two");
  assert.strictEqual(extra.images.length, 1);

  // 多张图按结果顺序；支持四种媒体类型
  const second = { ...IMAGE_ATTACHMENT, attachmentId: "sha256:second", mediaType: "image/webp", name: undefined };
  const two = withContent([
    { type: "text", text: ENVELOPE },
    { type: "image", attachment: IMAGE_ATTACHMENT },
    { type: "image", attachment: second },
  ]);
  assert.ok(two && two.kind === "image");
  assert.deepStrictEqual(two.images.map((image) => image.attachmentId), ["sha256:abc", "sha256:second"]);
  for (const mediaType of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
    const supported = withContent([
      { type: "text", text: ENVELOPE },
      { type: "image", attachment: { ...IMAGE_ATTACHMENT, mediaType } },
    ]);
    assert.ok(supported && supported.kind === "image", `${mediaType} 应当给图片卡`);
  }

  // 路径：结算记录优先；根调用缺记录值不给卡；嵌套旧记录回退 file_path
  const imagePath = (overrides: Partial<ToolCardFacts> = {}): string => {
    const value = card(overrides);
    assert.ok(value && value.kind === "image", "应当得到图片卡");
    return value.path;
  };
  assert.strictEqual(imagePath({ meta: { path: "/repo/real.png" } }), "/repo/real.png");
  assert.strictEqual(imagePath({ meta: { path: "relative/ok.png" } }), "relative/ok.png");
  assert.strictEqual(card({ meta: undefined }), undefined, "根调用缺记录值不给图片卡");
  for (const meta of [null, [], { path: "" }, { path: 42 }, {}]) {
    assert.strictEqual(card({ meta }), undefined, `根调用记录值非法不给图片卡：${JSON.stringify(meta)}`);
  }
  assert.strictEqual(imagePath({ meta: undefined, parentCallId: "root" }), "src/shot.png");
  assert.strictEqual(imagePath({ meta: { path: "" }, parentCallId: "root" }), "src/shot.png");
  assert.strictEqual(imagePath({ meta: { path: "/repo/meta.png" }, parentCallId: "root" }), "/repo/meta.png");

  // 调用头与状态门
  for (const argsRaw of [
    "not json",
    "{}",
    JSON.stringify({ file_path: "" }),
    JSON.stringify({ file_path: "   " }),
    JSON.stringify({ file_path: 42 }),
    JSON.stringify({ path: "/repo/shot.png" }),
  ]) {
    assert.strictEqual(card({ argsRaw }), undefined, `调用头不合法不给图片卡：${argsRaw}`);
  }
  assert.strictEqual(card({ settled: false }), undefined, "运行中不给图片卡");
  assert.strictEqual(card({ isError: true }), undefined, "失败不给图片卡");
  assert.strictEqual(card({ interrupted: true }), undefined, "中断不给图片卡");

  // 内容块形状门：缺信封 / 缺图 / 含其它块 / 信封不完整都退回通用路径
  assert.strictEqual(card({ content: undefined }), undefined);
  assert.strictEqual(card({ content: [] }), undefined);
  assert.strictEqual(withContent([{ type: "image", attachment: IMAGE_ATTACHMENT }]), undefined, "缺模型信封");
  assert.strictEqual(withContent([{ type: "text", text: ENVELOPE }]), undefined, "没有图片块");
  assert.strictEqual(withContent([{ type: "text", text: ENVELOPE }, { type: "text", text: "note" }]), undefined);
  assert.strictEqual(
    withContent([{ type: "text", text: "<path>/a</path>\n<type>image</type>\n<content>\nx" }, { type: "image", attachment: IMAGE_ATTACHMENT }]),
    undefined,
    "信封不完整不给卡",
  );
  assert.strictEqual(
    withContent([{ type: "text", text: `${ENVELOPE}\n` }, { type: "image", attachment: IMAGE_ATTACHMENT }]),
    undefined,
    "信封后带多余字符不算信封",
  );
  assert.strictEqual(
    withContent([{ type: "text", text: ENVELOPE }, { type: "image", attachment: IMAGE_ATTACHMENT }, { type: "reasoning", text: "x" }]),
    undefined,
    "含非 text/image 块整卡退回通用路径",
  );
  assert.strictEqual(withContent([{ type: "text", text: ENVELOPE }, "plain", { type: "image", attachment: IMAGE_ATTACHMENT }]), undefined);
  assert.strictEqual(withContent([{ type: "text", text: ENVELOPE }, { type: "text", text: 42 }, { type: "image", attachment: IMAGE_ATTACHMENT }]), undefined);

  // 任一图片引用字段不合法 → 整卡退回，不画残缺图库
  const invalidAttachments: Array<[string, unknown]> = [
    ["attachment 缺失", undefined],
    ["attachment 为 null", null],
    ["attachment 为数组", []],
    ["attachmentId 为空", { ...IMAGE_ATTACHMENT, attachmentId: "" }],
    ["attachmentId 非字符串", { ...IMAGE_ATTACHMENT, attachmentId: 42 }],
    ["mediaType 缺失", { ...IMAGE_ATTACHMENT, mediaType: undefined }],
    ["mediaType 不支持", { ...IMAGE_ATTACHMENT, mediaType: "image/bmp" }],
    ["mediaType 为 SVG", { ...IMAGE_ATTACHMENT, mediaType: "image/svg+xml" }],
    ["bytes 为 0", { ...IMAGE_ATTACHMENT, bytes: 0 }],
    ["bytes 为负", { ...IMAGE_ATTACHMENT, bytes: -1 }],
    ["bytes 非整数", { ...IMAGE_ATTACHMENT, bytes: 1.5 }],
    ["bytes 非数字", { ...IMAGE_ATTACHMENT, bytes: "1234" }],
    ["width 为 0", { ...IMAGE_ATTACHMENT, width: 0 }],
    ["height 为负", { ...IMAGE_ATTACHMENT, height: -5 }],
    ["width 非整数", { ...IMAGE_ATTACHMENT, width: 12.5 }],
    ["height 非数字", { ...IMAGE_ATTACHMENT, height: "480" }],
    ["name 非字符串", { ...IMAGE_ATTACHMENT, name: 42 }],
    ["originalDimensions 为 null", { ...IMAGE_ATTACHMENT, originalDimensions: null }],
    ["originalDimensions 为数组", { ...IMAGE_ATTACHMENT, originalDimensions: [] }],
    ["originalDimensions 缺高度", { ...IMAGE_ATTACHMENT, originalDimensions: { width: 100 } }],
    ["originalDimensions 高度为 0", { ...IMAGE_ATTACHMENT, originalDimensions: { width: 100, height: 0 } }],
    ["originalDimensions 宽度非整数", { ...IMAGE_ATTACHMENT, originalDimensions: { width: 1.2, height: 10 } }],
  ];
  for (const [label, attachment] of invalidAttachments) {
    assert.strictEqual(
      withContent([{ type: "text", text: ENVELOPE }, { type: "image", attachment }]),
      undefined,
      `图片引用不合法应整卡退回：${label}`,
    );
  }
  assert.strictEqual(
    withContent([
      { type: "text", text: ENVELOPE },
      { type: "image", attachment: IMAGE_ATTACHMENT },
      { type: "image", attachment: { ...IMAGE_ATTACHMENT, bytes: 0 } },
    ]),
    undefined,
    "第二张图不合法同样整卡退回",
  );
}
console.log("toolFiles: imageCardOf 的路径/信封/额外文本/引用校验与降级 ✓");

// ---------- 6. SessionAdapter 的 present / read_image 接线 ----------

{
  const h = harness();
  const raw = JSON.stringify({ files: [{ path: "out/a.md" }, { path: "out/b.pdf" }] });
  call(h.adapter, "pr1", "present", raw);
  const running = h.tool("pr1");
  assert.strictEqual(running.detail, "out/a.md, out/b.pdf");
  assert.strictEqual(running.command, "out/a.md, out/b.pdf");
  assert.deepStrictEqual(running.card, { kind: "present", details: "" });

  result(h.adapter, "pr1", { content: [{ type: "text", text: "已交付两份文件" }] });
  const done = h.tool("pr1");
  assert.strictEqual(done.status, "ok");
  assert.deepStrictEqual(done.card, { kind: "present", details: "已交付两份文件" });
  assert.strictEqual(h.message().produced, undefined, "present 不登记为写类产物");

  // 半截参数原样当摘要
  const half = harness();
  const partial = '{"files":[{"path":"out/a.md"},{"path":"out/';
  call(half.adapter, "pr-half", "present", partial);
  assert.strictEqual(half.tool("pr-half").detail, partial);
  assert.deepStrictEqual(half.tool("pr-half").card, { kind: "present", details: "" });

  // 空内容失败：错误名 + 错误码进交付正文
  const failed = harness();
  call(failed.adapter, "pr-fail", "present", { files: [] });
  result(failed.adapter, "pr-fail", {
    content: [],
    error: { name: "DeliverError", code: "E_PRESENT" },
  });
  const failedTool = failed.tool("pr-fail");
  assert.strictEqual(failedTool.status, "error");
  assert.deepStrictEqual(failedTool.card, { kind: "present", details: "DeliverError: E_PRESENT" });

  // 多个文本块按行拍平
  const multi = harness();
  call(multi.adapter, "pr-multi", "present", { files: [{ path: "out/a.md" }] });
  result(multi.adapter, "pr-multi", {
    content: [{ type: "text", text: "第一行" }, { type: "text", text: "第二行" }],
  });
  assert.deepStrictEqual(multi.tool("pr-multi").card, { kind: "present", details: "第一行\n第二行" });
}

{
  // 真实中断路径：turn/end 到来时 present 仍未结算 → synthesizeInterrupted 合成
  // 官方中断结果（stopped，且带 Interrupted: interrupted），空正文的交付卡不能为空。
  for (const kind of ["aborted", "completed"]) {
    const h = harness();
    const callId = `pr-stop-${kind}`;
    h.adapter.applyEvent(wire("turn/start", { turn: 1 }) as never);
    call(h.adapter, callId, "present", { files: [{ path: "out/a.md" }] });
    call(h.adapter, `read-stop-${kind}`, "read", { file_path: "a.ts" });
    const ended = wire("turn/end", { turn: 1, reason: { kind } });
    h.adapter.applyEvent(ended as never);

    const stopped = h.tool(callId);
    assert.strictEqual(stopped.status, "stopped", `${kind}: 未结算的 present 要收成 stopped`);
    assert.strictEqual(stopped.endedAt, ended.time, `${kind}: 合成结果要带结束时间`);
    assert.deepStrictEqual(
      stopped.card,
      { kind: "present", details: "Interrupted: interrupted" },
      `${kind}: present 的中断回退要给出官方错误名与错误码`,
    );
    const frame = h.frames
      .filter((candidate) => candidate.type === "message/segment")
      .reverse()
      .find((candidate) => candidate.type === "message/segment" && candidate.segment.id === `tool:${callId}`);
    assert.ok(frame && frame.type === "message/segment");
    assert.ok(frame.segment.kind === "tool");
    assert.strictEqual(frame.segment.tool.status, "stopped", `${kind}: 传输快照也是 stopped`);
    assert.deepStrictEqual(frame.segment.tool.card, { kind: "present", details: "Interrupted: interrupted" });

    const read = h.tool(`read-stop-${kind}`);
    assert.strictEqual(read.status, "stopped", `${kind}: 普通工具的 stopped 语义不变`);
    assert.strictEqual(read.card, undefined, `${kind}: 中断的 read 仍然不给卡`);
  }
}

{
  const h = harness();
  const attachment = {
    ...IMAGE_ATTACHMENT,
    attachmentId: "sha256:shot",
    bytes: 2048,
    width: 800,
    height: 600,
    originalDimensions: { width: 1600, height: 1200 },
  };
  call(h.adapter, "img1", "read_image", { file_path: "/repo/shot.png" });
  result(h.adapter, "img1", {
    meta: { path: "/repo/shot.png" },
    content: [
      { type: "text", text: ENVELOPE },
      { type: "image", attachment },
      { type: "text", text: "额外说明" },
    ],
  });
  const tool = h.tool("img1");
  assert.strictEqual(tool.status, "ok");
  assert.strictEqual(tool.filePath, "/repo/shot.png");
  assert.deepStrictEqual(tool.card, {
    kind: "image",
    path: "/repo/shot.png",
    images: [
      {
        attachmentId: "sha256:shot",
        mediaType: "image/png",
        bytes: 2048,
        width: 800,
        height: 600,
        name: "shot.png",
        originalDimensions: { width: 1600, height: 1200 },
      },
    ],
    extraText: "额外说明",
  });
  assert.deepStrictEqual(tool.images, [""], "未注入 loadImages 时先占图位，不丢图片卡");

  // 嵌套调用无记录值时卡片路径回退到调用参数
  call(h.adapter, "img2", "read_image", { file_path: "pics/nested.png" }, { parentCallId: "root" });
  result(h.adapter, "img2", {
    content: [{ type: "text", text: ENVELOPE }, { type: "image", attachment: IMAGE_ATTACHMENT }],
  });
  const nested = h.tool("img2");
  assert.ok(nested.card && nested.card.kind === "image");
  assert.strictEqual(nested.card.path, "pics/nested.png");
  assert.deepStrictEqual(nested.images, [""]);
}
console.log("toolFiles: SessionAdapter 的 present 摘要/状态/错误回退与 read_image 图片卡 ✓");

// ---------- 7. ToolRow 展开体：专用视图不重复 IO ----------

(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
const { ToolRow } = await import("../src/webview/components/Rows");
const { TextsContext, dictionaryFor } = await import("../src/webview/texts");

const openNode = {
  open: true,
  openedWhileActive: false,
  setOpen: () => {},
};

function render(tool: ToolCallView, locale: "zh" | "en" = "zh"): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(ToolRow, { tool, node: openNode }),
    ),
  );
}

const bodyCount = (html: string) => (html.match(/class="row-body(?!-)/g) ?? []).length;

{
  const imageTool: ToolCallView = {
    id: "call-img",
    name: "read_image",
    title: "",
    detail: "/repo/shot.png",
    status: "ok",
    input: JSON.stringify({ file_path: "/repo/shot.png" }),
    output: `${ENVELOPE}\nnote one`,
    images: ["data:image/png;base64,QUJD"],
    filePath: "/repo/shot.png",
    card: {
      kind: "image",
      path: "/repo/shot.png",
      images: [{ attachmentId: "sha256:abc", mediaType: "image/png", bytes: 1234, width: 640, height: 480 }],
      extraText: "note one",
    },
  };
  const html = render(imageTool);
  assert.ok(html.includes('class="tool-section tool-card is-image"'), "read_image 展开为统一外框里的图片卡分区");
  assert.ok(html.includes('class="tool-section-body tool-image-body is-media"'), "图片卡正文是独立的不限高滚动区");
  assert.ok(html.includes('<div class="tool-image-path">/repo/shot.png</div>'));
  assert.ok(html.includes('<div class="tool-image-size">640x480px，1234 字节</div>'));
  assert.ok(html.includes('<div class="tool-image-extra">note one</div>'));
  assert.strictEqual((html.match(/<img /g) ?? []).length, 1, "图只画一次");
  assert.strictEqual((html.match(/class="row-body-images"/g) ?? []).length, 1, "只有一个图库");
  assert.strictEqual(bodyCount(html), 1, "图片卡只占一个阅读框");
  assert.ok(!html.includes("io-section") && !html.includes("io-label"), "有图片卡时不再渲染通用 IN/OUT");
  assert.ok(!html.includes("&quot;file_path&quot;"), "参数 JSON 不重复出现");
  assert.ok(!html.includes(ENVELOPE), "模型侧信封原文不进图片卡正文");

  const downscaled = render({
    ...imageTool,
    id: "call-img-down",
    card: {
      kind: "image",
      path: "/repo/shot.png",
      images: [
        {
          attachmentId: "sha256:abc",
          mediaType: "image/png",
          bytes: 1234,
          width: 640,
          height: 480,
          originalDimensions: { width: 2000, height: 1500 },
        },
      ],
      extraText: "note one",
    },
  });
  assert.ok(downscaled.includes("640x480px（由 2000x1500px 缩小），1234 字节"), "被缩小过时同时给出原始尺寸");

  const pending = render({ ...imageTool, id: "call-img-pending", images: [""] });
  assert.ok(!pending.includes("<img"), "字节未到时只给路径与尺寸");
  assert.ok(pending.includes("640x480px，1234 字节"));
  assert.strictEqual(bodyCount(pending), 1);
}
console.log("toolFiles: ToolRow 的 read_image 图片卡替代通用 IN/OUT，不重复图库 ✓");

{
  const presentTool: ToolCallView = {
    id: "call-present",
    name: "present",
    title: "",
    detail: "out/a.md, out/b.pdf",
    command: "out/a.md, out/b.pdf",
    status: "ok",
    input: JSON.stringify({ files: [{ path: "out/a.md" }, { path: "out/b.pdf" }] }),
    output: "交付完成",
    card: { kind: "present", details: "交付完成" },
  };
  const html = render(presentTool);
  assert.ok(html.includes('<pre class="tool-present-output mono">交付完成</pre>'), "交付正文渲染为原始结果");
  assert.ok(html.includes("交付文件"), "present 有自有标题");
  assert.match(html, /交付文件<\/span><span class="row-detail-prefix">已交付<\/span><span class="row-detail is-text"/, "状态紧跟标题、先于文件名");
  assert.strictEqual(bodyCount(html), 1, "交付正文只占一个阅读框");
  assert.ok(!html.includes("io-section") && !html.includes("io-label"), "present 不渲染通用 IN/OUT");
  assert.ok(!html.includes("&quot;files&quot;"), "参数 JSON 不重复出现");
  assert.ok(html.includes("tool-present-output mono"), "交付正文只渲染一次");
  assert.strictEqual((html.match(/class="tool-present-output/g) ?? []).length, 1);

  const english = render(presentTool, "en");
  assert.ok(english.includes("Present files") && english.includes("Delivered") && english.includes("交付完成"));

  const statuses: Array<[ToolCallView["status"], string]> = [
    ["running", "正在交付"],
    ["pending", "正在交付"],
    ["stopped", "已中断"],
    ["error", "交付失败"],
    ["ok", "已交付"],
  ];
  for (const [status, label] of statuses) {
    const row = render({ ...presentTool, id: `call-present-${status}`, status });
    assert.ok(row.includes(`class="row-detail-prefix">${label}</span>`), `${status} 显示状态「${label}」`);
    if (status === "running" || status === "pending") {
      assert.ok(!row.includes("tool-present-output"), "运行中尚未有结果正文");
      assert.ok(row.includes("row-running-section"), "运行中仍有状态体");
      assert.ok(!row.includes("io-section"), "运行中也不落到通用 IN/OUT");
    }
  }
  const failed = render({
    ...presentTool,
    id: "call-present-failed",
    status: "error",
    output: "",
    card: { kind: "present", details: "DeliverError: E_PRESENT" },
  });
  assert.ok(failed.includes("DeliverError: E_PRESENT"), "错误名 + 错误码回退进入交付正文");
}
console.log("toolFiles: ToolRow 的 present 正文/状态/双语替代通用 IN/OUT ✓");

{
  const targets: ToolFileTargetView[] = [
    { id: 2, label: "src/new.ts", filePath: "src/new.ts" },
    { id: 10, from: "src/from.ts", label: "src/to.ts", filePath: "src/to.ts" },
    { id: 15, label: "src/gone.ts" },
  ];
  const patchTool: ToolCallView = {
    id: "call-patch",
    name: "apply_patch",
    title: "",
    detail: "src/new.ts, src/from.ts → src/to.ts, src/gone.ts",
    command: "src/new.ts, src/from.ts → src/to.ts, src/gone.ts",
    status: "ok",
    input: patchArgs(MULTI_PATCH),
    output: "Success. Updated the following files:",
    fileTargets: targets,
  };
  const html = render(patchTool);
  assert.ok(html.includes('class="tool-patch-targets"'));
  assert.strictEqual((html.match(/class="tool-patch-targets"/g) ?? []).length, 1, "目标列表只渲染一次");
  assert.strictEqual(
    (html.match(/class="lump-btn tool-patch-link"/g) ?? []).length,
    2,
    "新增 / 移动目标渲染为可打开按钮",
  );
  assert.strictEqual((html.match(/class="tool-patch-static"/g) ?? []).length, 1, "删除目标只显示文字");
  assert.ok(html.includes('<span class="tool-patch-from">src/from.ts</span> → '), "移动显示源 → 目标");
  assert.ok(html.includes('<span class="tool-patch-static">src/gone.ts</span>'));
  assert.strictEqual((html.match(/class="tool-patch-target"/g) ?? []).length, 3);
  assert.ok(!html.includes("tool-patch-separator"), "文件卡片之间用间距分隔，不插入逗号");
  assert.strictEqual((html.match(/class="tool-section io-section"/g) ?? []).length, 2, "成功且无 diff 的补丁行保留通用 IN/OUT");
  assert.ok(html.includes('io-label">输入') && html.includes('io-label">输出'), "原始补丁参数与成功回执作为输入输出正文");
  assert.ok(html.includes("&quot;input&quot;") && html.includes("Begin Patch"), "无 diff 补丁展示原参数");
  assert.ok(html.includes("Success. Updated the following files:"), "无 diff 补丁展示成功回执");
  assert.ok(
    html.includes(`title="${dictionaryFor("zh").toolCopyInput}"`) &&
      html.includes(`title="${dictionaryFor("zh").toolCopyOutput}"`),
    "无 diff 补丁的输入与输出都可复制",
  );
  assert.strictEqual(bodyCount(html), 1, "统一阅读外框只渲染一个");
  assert.ok(html.includes("编辑"), "apply_patch 有自有标题");
  assert.ok(!html.includes("is-file-openable"), "多文件没有整行打开动作，不挂行头修饰键提示");

  const diffHtml = render({
    ...patchTool,
    id: "call-patch-diff",
    diff: [{ path: "src/old.ts", lines: [{ kind: "add", text: "added" }], added: 1, removed: 0 }],
  });
  const targetsAt = diffHtml.indexOf('class="tool-patch-targets"');
  const diffAt = diffHtml.indexOf('class="tool-section diff');
  assert.ok(targetsAt >= 0 && diffAt > targetsAt, "有 diff 时文件目标列表仍排在 diff 之前");
  assert.ok(
    diffHtml.includes('class="tool-section patch-targets-section"') &&
      diffHtml.includes('class="tool-section-body tool-patch-targets-body"'),
    "文件目标列表与 diff 共用统一外框，各自是一个 section",
  );
  assert.ok(!diffHtml.includes("io-section"), "有 diff 时不再渲染 IN/OUT");
  assert.ok(!diffHtml.includes("&quot;input&quot;") && !diffHtml.includes("Begin Patch"), "有 diff 时不渲染原始补丁参数");

  const failedPatch = render({
    ...patchTool,
    id: "call-patch-failed",
    status: "error",
    output: "Patch rejected before any change",
    fileTargets: undefined,
  });
  assert.ok(failedPatch.includes("Patch rejected before any change"), "失败补丁仍显示可读的错误输出");
  assert.ok(failedPatch.includes('class="row-body tool-detail"') && failedPatch.includes("tool-section io-section"), "失败补丁回退到统一外框里的通用 IN/OUT，保留原参数与错误");
  assert.ok(failedPatch.includes('io-label">输入') && failedPatch.includes('io-label">输出'), "失败补丁同时给出原参数与错误正文");
  assert.ok(failedPatch.includes("&quot;input&quot;") && failedPatch.includes("Begin Patch"), "失败补丁保留原参数展示");
  assert.ok(
    failedPatch.includes(`title="${dictionaryFor("zh").toolCopyInput}"`) &&
      failedPatch.includes(`title="${dictionaryFor("zh").toolCopyOutput}"`),
    "失败补丁的原参数与错误输出都可复制",
  );

  // 失败 / 运行中的补丁行不渲染逐文件可打开列表（官方只在成功行给逐文件链接），
  // 但通用 IN/OUT 的原参数、错误与复制能力必须保留。
  for (const status of ["error", "stopped", "running"] as const) {
    const row = render({
      ...patchTool,
      id: `call-patch-${status}`,
      status,
      fileTargets: targets.map((target) => ({ ...target, filePath: undefined })),
    });
    assert.ok(!row.includes("tool-patch-targets"), `${status} 行不渲染逐文件目标列表`);
    assert.ok(row.includes('class="row-body tool-detail"') && row.includes("tool-section io-section"), `${status} 补丁行保留通用 IN/OUT 回退`);
    assert.ok(row.includes("&quot;input&quot;") && row.includes(patchTool.output!), `${status} 补丁行保留原参数与输出`);
    assert.ok(row.includes(`title="${dictionaryFor("zh").toolCopyInput}"`), `${status} 补丁行可复制原参数`);
  }
}
console.log("toolFiles: ToolRow 的 apply_patch 逐文件目标（新增/移动/删除）只列一次 ✓");

console.log("\ntoolFiles: all assertions passed");
