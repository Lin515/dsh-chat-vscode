/**
 * `apply_patch` 的补丁语法解析（纯函数）。
 *
 * 官方 `dsh web` 的工具行与执行器读的是**同一份** `parsePatch`：
 * `@deepseek-ai/dsh-fs-patch`（rc.4 的 `src/parse.ts` / `src/types.ts`，本身移植自
 * OpenAI Codex rust-v0.158.0 的 `parser.rs`）。本文件按原函数体逐条搬入本仓库的
 * 共享层，只做两处适配：去掉相对 import 的 `.ts` 后缀，以及把依赖包的品牌类型换成
 * 本地结构类型；解析行为、错误消息与行号口径不变。这样补丁行的摘要（多文件、
 * 移动、删除）与执行器认得的文件完全一致，不会用正则另猜一份。
 *
 * Copyright 2025 OpenAI. Apache-2.0 部分与改编说明见 THIRD-PARTY-NOTICES.md。
 * 纯函数、不引宿主：断言见 `scripts/toolFiles.test.ts`。
 */

/** 一段连续的更新块。 */
export interface PatchHunk {
  /** 该块在原始补丁文本中的 1 基行号（标记行或首条隐式块内容行）。 */
  lineNumber: number;
  /** `@@ ` 之后的内容，供文本匹配当搜索锚点。 */
  context?: string;
  /** 上下文与删除行（不含补丁前缀与行尾）。 */
  oldLines: string[];
  /** 上下文与新增行（不含补丁前缀与行尾）。 */
  newLines: string[];
  /** 该块之后是否跟着 `*** End of File`。 */
  isEndOfFile: boolean;
}

/** 有序的文件操作；移动是带目标路径的 update。 */
export type PatchOperation =
  | {
      kind: "add";
      path: string;
      lineNumber: number;
      /** 新增行按 LF 连接，每条新增行都带结尾 LF。 */
      content: string;
    }
  | {
      kind: "delete";
      path: string;
      lineNumber: number;
    }
  | {
      kind: "update";
      path: string;
      lineNumber: number;
      moveTo?: string;
      hunks: PatchHunk[];
    };

/** 语法错误：带原始输入（含包装行）中的 1 基行号。 */
export class PatchParseError extends Error {
  constructor(readonly lineNumber: number, readonly reason: string) {
    super(`Invalid patch at line ${lineNumber}: ${reason}`);
    this.name = "PatchParseError";
  }
}

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const EOF = "*** End of File";
const MOVE = "*** Move to: ";
const ADD = "*** Add File: ";
const DELETE = "*** Delete File: ";
const UPDATE = "*** Update File: ";

/** Rust 用 Unicode White_Space（都在 BMP 内）；JavaScript 的 trim 还会去掉 BOM。 */
const WHITE_SPACE = /\p{White_Space}/u;

/** 从两端裁剪；不直接对超长内部空白跑回溯正则。 */
function trim(value: string): string {
  let start = 0;
  while (start < value.length && WHITE_SPACE.test(value.charAt(start))) start++;
  return trimEnd(value.slice(start));
}

function trimEnd(value: string): string {
  let end = value.length;
  while (end > 0 && WHITE_SPACE.test(value.charAt(end - 1))) end--;
  return value.slice(0, end);
}

interface InputLine {
  text: string;
  number: number;
}

function patchLines(patch: string): InputLine[] {
  const leading = patch.slice(0, patch.length - patch.replace(/^\p{White_Space}+/u, "").length);
  const offset = leading.split("\n").length - 1;
  let lines = trim(patch).split(/\r?\n/u).map((text, index) => ({ text, number: offset + index + 1 }));
  const first = lines[0] as InputLine;
  const last = lines.at(-1) as InputLine;
  if (["<<EOF", "<<'EOF'", '<<"EOF"'].includes(first.text) && last.text.endsWith("EOF") && lines.length >= 4) {
    lines = lines.slice(1, -1);
  }
  // split 至少给一行；去掉包装后仍至少两行。
  const start = lines[0] as InputLine;
  const end = lines.at(-1) as InputLine;
  if (trim(start.text) !== BEGIN) {
    throw new PatchParseError(start.number, `Expected '${BEGIN}'`);
  }
  if (trim(end.text) !== END) {
    throw new PatchParseError(end.number, `Expected '${END}'`);
  }
  // Codex 把 Rust str::lines 的输出 join 起来，流式解析器又会剥掉 LF 前的 CR。
  return lines.map((line, index) =>
    index < lines.length - 1 ? { ...line, text: line.text.replace(/\r$/u, "") } : line,
  );
}

function emptyHunk(hunk: PatchHunk): boolean {
  return hunk.oldLines.length === 0 && hunk.newLines.length === 0;
}

function ensureUpdate(operation: PatchOperation | undefined, lineNumber: number): void {
  if (operation?.kind !== "update") return;
  const last = operation.hunks.at(-1);
  if (last === undefined) {
    throw new PatchParseError(operation.lineNumber, `Update for '${operation.path}' requires at least one hunk`);
  }
  if (emptyHunk(last)) {
    throw new PatchParseError(lineNumber, "Update hunk must contain context, added, or removed lines");
  }
}

function newHunk(lineNumber: number): PatchHunk {
  return { lineNumber, oldLines: [], newLines: [], isEndOfFile: false };
}

function readUpdate(operation: Extract<PatchOperation, { kind: "update" }>, line: InputLine): void {
  const text = trimEnd(line.text);
  const previous = operation.hunks.at(-1);
  const marker = text === "@@" || text.startsWith("@@ ");
  if (previous?.isEndOfFile) {
    if (text === "") return;
    if (!marker) throw new PatchParseError(line.number, "Expected '@@' after '*** End of File'");
  }
  if (previous === undefined && operation.moveTo === undefined && text.startsWith(MOVE)) {
    operation.moveTo = text.slice(MOVE.length);
    return;
  }
  if (marker) {
    if (previous !== undefined && emptyHunk(previous)) {
      throw new PatchParseError(line.number, "Update hunk must contain context, added, or removed lines");
    }
    const hunk = newHunk(line.number);
    if (text.startsWith("@@ ")) hunk.context = text.slice(3);
    operation.hunks.push(hunk);
    return;
  }
  if (text === EOF) {
    if (previous !== undefined) {
      if (emptyHunk(previous)) {
        throw new PatchParseError(line.number, "Update hunk must contain context, added, or removed lines");
      }
      previous.isEndOfFile = true;
    }
    return;
  }
  const prefix = line.text[0];
  if (line.text !== "" && prefix !== " " && prefix !== "+" && prefix !== "-") {
    throw new PatchParseError(line.number, "Expected a context (' '), added ('+'), removed ('-') line, or '@@'");
  }
  const hunk = previous ?? newHunk(line.number);
  if (previous === undefined) operation.hunks.push(hunk);
  const content = line.text.slice(1);
  if (prefix === "+") hunk.newLines.push(content);
  else if (prefix === "-") hunk.oldLines.push(content);
  else {
    hunk.oldLines.push(content);
    hunk.newLines.push(content);
  }
}

/**
 * 解析一份完整的 Codex 风格补丁，不读写文件。
 *
 * @param patch 补丁文本，可带字面 EOF heredoc 包装。
 * @returns 有序、可 JSON 序列化的操作；空补丁返回空数组。
 * @throws PatchParseError 语法错误或不支持的 Environment ID 头。
 */
export function parsePatch(patch: string): PatchOperation[] {
  const lines = patchLines(patch);
  const operations: PatchOperation[] = [];
  let ended = false;
  for (const line of lines.slice(1)) {
    const operation = operations.at(-1);
    // 结束标记即使在 update 模式里也按 Codex 的 batch-parser finish 步骤裁剪。
    const header = operation?.kind === "update" && line !== lines.at(-1) ? trimEnd(line.text) : trim(line.text);
    if (ended && line !== lines.at(-1)) {
      if (trim(line.text) !== "") throw new PatchParseError(line.number, `Unexpected content after '${END}'`);
      continue;
    }
    if (header === END) {
      ensureUpdate(operation, line.number);
      ended = true;
    } else if (header.startsWith(ADD)) {
      ensureUpdate(operation, line.number);
      operations.push({ kind: "add", path: header.slice(ADD.length), lineNumber: line.number, content: "" });
    } else if (header.startsWith(DELETE)) {
      ensureUpdate(operation, line.number);
      operations.push({ kind: "delete", path: header.slice(DELETE.length), lineNumber: line.number });
    } else if (header.startsWith(UPDATE)) {
      ensureUpdate(operation, line.number);
      operations.push({ kind: "update", path: header.slice(UPDATE.length), lineNumber: line.number, hunks: [] });
    } else if (operations.length === 0 && header.startsWith("*** Environment ID:")) {
      throw new PatchParseError(
        line.number,
        "Environment ID headers are unsupported; the caller selects the filesystem provider",
      );
    } else if (operation?.kind === "add" && line.text.startsWith("+")) {
      operation.content += `${line.text.slice(1)}\n`;
    } else if (operation?.kind === "update") {
      readUpdate(operation, line);
    } else {
      throw new PatchParseError(
        line.number,
        "Expected an Add File, Delete File, or Update File header; added content must start with +",
      );
    }
  }
  return operations;
}
