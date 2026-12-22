/**
 * 工具行的**打开目标 / 产物目标 / 终端目录**判据（纯函数，宿主与测试共用）。
 *
 * 三类消费者各自有独立规则，**不能合并成一条三档回退**：
 *
 * - 工具行（官方 `toolRowModel`）：先看调用参数里有没有路径；记录值只覆盖已有参数
 *   路径，不能凭空造动作。运行中 / 失败 / 嵌套调用的相对参数不可用；已成功结算的
 *   根调用才允许相对参数。绝对记录值不另加成功条件。
 * - 本轮产物（官方 `mutationResultPath`）：只在成功的、参数完整的第一方变更调用上
 *   使用；结果元数据自有 `path` 无效时，只有**参数本身绝对**才保留。
 * - 终端标签（官方 `terminalCardModel`）：记录 `meta.cwd` 原样优先；旧根调用用创建
 *   目录回退；运行中 / 嵌套调用只认请求里的绝对 `workdir`。
 *
 * 官方证据：`ui-tool/src/client/tool/models/{tool-call-model,recorded-path,
 * terminal-card-model}.ts` 与 `ui-deliverables/src/client/turn-deliverables.ts`。
 */

import { isRecord } from "./jsonValue";
import { isFilePathTool } from "./toolMeta";
import { parsePatch, PatchParseError } from "./toolPatch";
import type { ToolFileTargetView } from "./chat";
import {
  isAbsoluteWorkspacePath,
  normalizeWorkspaceSegments,
  recordedAbsolutePath,
  resolveWorkspacePath,
} from "./workspacePath";

/** 补丁多文件摘要里两个文件之间的分隔（官方 `FILE_TARGET_SEPARATOR`）。 */
export const PATCH_TARGET_SEPARATOR = ", ";

/** 补丁移动文件时源与目标之间的分隔（官方 `FILE_TARGET_MOVE`）。 */
export const PATCH_TARGET_MOVE = " → ";

/** `apply_patch` 一行摘要与文件目标（官方 `patchSummary`）。 */
export interface PatchSummary {
  /** 一行摘要：文件按顺序用 `, ` 连接，移动写成 `源 → 目标`；空 / 半截 / 非法补丁为空串。 */
  summary: string;
  /** 整行唯一可打开目标：只在**单个**新增 / 非移动更新时给出。 */
  filePath?: string;
  /** 每个文件操作的目标；删除的目标不可打开，移动只开目标路径。 */
  targets: ToolFileTargetView[];
}

/** 合法 JSON 对象参数；流式半截字符串按「没有参数」处理。 */
function parseArgs(argsRaw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(argsRaw || "{}") as unknown;
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** 首行（官方 `firstLine`）。 */
function firstLine(text: string): string {
  const cut = text.indexOf("\n");
  return cut === -1 ? text : text.slice(0, cut);
}

/** 首个非空字符串（官方 `pickString`：`""` 不算，未 trim）。 */
function pickString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

/** 一个 JSON 字符串字面量（含两端引号）在累计参数串里的区间。 */
interface StringRange {
  start: number;
  end: number;
}

type ArgsReaderState =
  | "start"
  | "key"
  | "colon"
  | "value"
  | "primitive"
  | "container"
  | "afterValue"
  | "done"
  | "dead";

/** JSON 只认这四种空白；其它字符（如 NBSP）不是合法 JSON 分隔。 */
function isJsonWhitespace(character: string): boolean {
  return character === " " || character === "\t" || character === "\n" || character === "\r";
}

/**
 * 顶层字符串字段的增量读取器（只服务流式标题 / 运行中详情的必要字段）。
 *
 * 与 `JSON.parse` 无关：只跟踪顶层对象结构，记录顶层字符串字面量的区间，按需解码。
 * - `update(argsRaw)` 按累计串调用，只扫描上次之后新增的字符（不做整串前缀比较）；
 *   已闭合字段只留下区间，后续帧直接查询，不重扫也不复制正文。
 * - 假定每次传入的是上次的前缀扩展；长度变短会自动 `reset()`，等长或非追加替换
 *   请调用方 `reset()` / 重建实例。
 * - 只认**顶层**字段：嵌套对象 / 数组里的同名键不参与；非字符串值只跳过。
 * - `complete` 只表示**结构完整**（括号平衡、字符串与转义合法、结尾只有空白），
 *   不校验数字与 `true` / `false` / `null` 的拼写；它只用于决定是否值得尝试
 *   `JSON.parse`，不替代 `JSON.parse` 的合法性判定。
 */
export class ToolArgsReader {
  private text = "";
  private at = 0;
  private state: ArgsReaderState = "start";
  private pendingKey: string | undefined;
  private stringRole: "key" | "top" | "nested" | undefined;
  private stringStart = 0;
  private pendingEscape = false;
  private hexRemaining = 0;
  private brackets: string[] = [];
  /** 每个顶层键**首次出现**的字符串字面量区间；首次是非字符串时不在表里。 */
  private readonly fieldRanges = new Map<string, StringRange>();
  private readonly seenKeys = new Set<string>();
  /** 所有顶层字符串值（含重复键），按出现顺序，供 `firstString()` 使用。 */
  private readonly stringRanges: StringRange[] = [];
  private firstStringNextRange = 0;
  private firstStringValue: string | undefined;

  /**
   * 传入最新累计参数串。只扫新增字符；缩短自动重置。返回 void。
   * 不比较整串前缀：等长或非追加替换必须由调用方 `reset()` / 重建。
   */
  update(argsRaw: string): void {
    if (argsRaw.length < this.text.length) this.reset();
    if (argsRaw.length === this.text.length) return;
    this.text = argsRaw;
    this.scan();
  }

  /** 整串目前是结构完整、无尾随非空白的 JSON 对象。 */
  get complete(): boolean {
    return this.state === "done";
  }

  /** 已扫描到的字符位置（进度）。 */
  get scannedLength(): number {
    return this.at;
  }

  /** 该顶层键是否已经出现过（任意值类型，值是否闭合看 `complete`）。 */
  hasField(key: string): boolean {
    return this.seenKeys.has(key);
  }

  /**
   * 该顶层键**首次出现**且已闭合的字符串值；未出现 / 未闭合 / 不是字符串 → undefined。
   * 空串原样返回 `""`。按需从字面量区间解码，不缓存解码后的正文。
   */
  stringField(key: string): string | undefined {
    const range = this.fieldRanges.get(key);
    if (range === undefined) return undefined;
    return decodeJsonString(this.text.slice(range.start, range.end));
  }

  /** 按给定键顺序取第一个非空已闭合顶层字符串（只查已扫描到的字段）。 */
  firstStringOf(keys: readonly string[]): string | undefined {
    for (const key of keys) {
      const value = this.stringField(key);
      if (value !== undefined && value !== "") return value;
    }
    return undefined;
  }

  /** 按出现顺序取第一个已闭合的非空顶层字符串。 */
  firstString(): string | undefined {
    if (this.firstStringValue !== undefined) return this.firstStringValue;
    while (this.firstStringNextRange < this.stringRanges.length) {
      const range = this.stringRanges[this.firstStringNextRange++]!;
      const value = decodeJsonString(this.text.slice(range.start, range.end));
      if (value !== undefined && value !== "") {
        this.firstStringValue = value;
        return value;
      }
    }
    return undefined;
  }

  reset(): void {
    this.text = "";
    this.at = 0;
    this.state = "start";
    this.pendingKey = undefined;
    this.stringRole = undefined;
    this.stringStart = 0;
    this.pendingEscape = false;
    this.hexRemaining = 0;
    this.brackets = [];
    this.fieldRanges.clear();
    this.seenKeys.clear();
    this.stringRanges.length = 0;
    this.firstStringNextRange = 0;
    this.firstStringValue = undefined;
  }

  private scan(): void {
    const text = this.text;
    while (this.at < text.length && this.state !== "dead") {
      const character = text[this.at] as string;
      if (this.stringRole !== undefined) {
        if (this.hexRemaining > 0) {
          if (!/[0-9a-fA-F]/.test(character)) {
            this.state = "dead";
            return;
          }
          this.hexRemaining -= 1;
          this.at += 1;
          continue;
        }
        if (this.pendingEscape) {
          this.pendingEscape = false;
          if (character === "u") {
            this.hexRemaining = 4;
            this.at += 1;
            continue;
          }
          if ('"\\/bfnrt'.includes(character)) {
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        }
        if (character === "\\") {
          this.pendingEscape = true;
          this.at += 1;
          continue;
        }
        if (character === '"') {
          const end = this.at + 1;
          this.finishString(end);
          this.at = end;
          continue;
        }
        if (character.charCodeAt(0) < 0x20) {
          this.state = "dead";
          return;
        }
        this.at += 1;
        continue;
      }
      switch (this.state) {
        case "start":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          if (character === "{") {
            this.state = "key";
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        case "key":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          if (character === "}") {
            this.state = "done";
            this.at += 1;
            continue;
          }
          if (character === '"') {
            this.beginString("key", this.at);
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        case "colon":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          if (character === ":") {
            this.state = "value";
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        case "value":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          if (character === '"') {
            this.beginString("top", this.at);
            this.at += 1;
            continue;
          }
          if (character === "{" || character === "[") {
            this.brackets.push(character);
            this.state = "container";
            this.at += 1;
            continue;
          }
          if (character === "}" || character === "]" || character === ",") {
            this.state = "dead";
            return;
          }
          this.state = "primitive";
          this.at += 1;
          continue;
        case "primitive":
          if (character === ",") {
            this.finishTopLevelValue();
            this.state = "key";
            this.at += 1;
            continue;
          }
          if (character === "}") {
            this.finishTopLevelValue();
            this.state = "done";
            this.at += 1;
            continue;
          }
          if (character === "{" || character === "[" || character === "]" || character === '"') {
            this.state = "dead";
            return;
          }
          this.at += 1;
          continue;
        case "container":
          if (character === '"') {
            this.beginString("nested", this.at);
            this.at += 1;
            continue;
          }
          if (character === "{" || character === "[") {
            this.brackets.push(character);
            this.at += 1;
            continue;
          }
          if (character === "}" || character === "]") {
            const open = this.brackets.pop();
            if ((character === "}" && open !== "{") || (character === "]" && open !== "[")) {
              this.state = "dead";
              return;
            }
            this.at += 1;
            if (this.brackets.length === 0) {
              this.finishTopLevelValue();
              this.state = "afterValue";
            }
            continue;
          }
          this.at += 1;
          continue;
        case "afterValue":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          if (character === ",") {
            this.state = "key";
            this.at += 1;
            continue;
          }
          if (character === "}") {
            this.state = "done";
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        case "done":
          if (isJsonWhitespace(character)) {
            this.at += 1;
            continue;
          }
          this.state = "dead";
          return;
        default:
          return;
      }
    }
  }

  private beginString(role: "key" | "top" | "nested", start: number): void {
    this.stringRole = role;
    this.stringStart = start;
    this.pendingEscape = false;
    this.hexRemaining = 0;
  }

  private finishString(end: number): void {
    const role = this.stringRole;
    this.stringRole = undefined;
    if (role === "key") {
      const key = decodeJsonString(this.text.slice(this.stringStart, end));
      if (key === undefined) {
        this.state = "dead";
        return;
      }
      this.pendingKey = key;
      this.state = "colon";
      return;
    }
    if (role === "top") {
      const range: StringRange = { start: this.stringStart, end };
      this.finishTopLevelValue(range);
      this.state = "afterValue";
    }
  }

  private finishTopLevelValue(range?: StringRange): void {
    const key = this.pendingKey;
    if (key !== undefined && !this.seenKeys.has(key)) {
      this.seenKeys.add(key);
      if (range !== undefined) this.fieldRanges.set(key, range);
    }
    if (range !== undefined) this.stringRanges.push(range);
    this.pendingKey = undefined;
  }
}

/**
 * 一次性结构完整判断（不调用 `JSON.parse`）：整串是单个 JSON 对象、字符串与转义
 * 合法、嵌套括号匹配、结尾只有空白。不校验数字 / 字面量拼写，不能替代
 * `JSON.parse`；调用方仍须 `try/catch`。正文或嵌套里的 `}` 不会被当成结尾。
 */
export function isCompleteJsonObject(raw: string): boolean {
  const reader = new ToolArgsReader();
  reader.update(raw);
  return reader.complete;
}

/**
 * 从一段（可能还在流式增长）的 JSON 文本里读一个**已闭合**的顶层字符串字段。
 *
 * 官方工具行参数是增量视图（`ToolArgs.complete('file_path')` + `args.text(...)`），
 * 所以 `{"file_path":"/a/x.ts","content":"仍在流` 这种半截载荷里，路径字段本身已经
 * 完整时就能给打开动作。这里用有界扫描器复刻这个判据，而不是拍正则猜路径：
 *
 * - 只认**顶层**键（嵌套对象里的同名键不参与）；
 * - 字符串必须闭合、转义合法（非法转义与未闭合一律当作「还不完整」）；
 * - 字段不是字符串、或扫到文本结束都没见到它，返回 undefined；
 * - 只解析这一个字段，不要求整份 JSON 合法——但它之后是否还有半截内容不影响结果。
 *
 * `path` 字段没有这条增量通道：官方只对 `file_path` 用 `complete('file_path')`，
 * `path` 的兜底仍要求整份参数是合法 JSON。
 */
export function completedTopLevelStringField(argsRaw: string, field: string): string | undefined {
  const reader = new ToolArgsReader();
  reader.update(argsRaw);
  return reader.stringField(field);
}

/**
 * 顶层第一个**已闭合**的非空字符串值（按出现顺序），用于没有专属摘要字段的
 * 工具（未知工具 / skill 等）的流式标题。只走顶层字段，嵌套对象和数组里的字符串
 * 不算；遇到还没闭合的字段就停下，不跳过它去猜后面的值。
 */
export function firstCompletedTopLevelString(argsRaw: string): string | undefined {
  const reader = new ToolArgsReader();
  reader.update(argsRaw);
  return reader.firstString();
}

/** 把已确认合法的 JSON 字符串字面量（含引号）解码成文本。 */
function decodeJsonString(literal: string): string | undefined {
  try {
    const decoded = JSON.parse(literal) as unknown;
    return typeof decoded === "string" ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 从调用参数派生要打开的路径（官方 `argumentSummary` + `deriveFilePath`）。
 *
 * 只有官方 `FILE_PATH_VARIANTS`（read / write / edit 及其同变体工具）才谈得上文件。
 * `file_path` 完整时优先用它（**包括流式半截载荷里已闭合的 `file_path`**）；否则
 * 仅在整份参数是合法 JSON 时按 `path`、`file_path` 的顺序取首个非空字符串。
 * `path` 不享受半截解析，`url` 永远不是文件路径。
 *
 * @param name 线格式工具名。
 * @param argsRaw 模型产出的原始 JSON 参数串。
 * @param reader 流式帧的增量读取器（可选）：只扫新增字符；`path` 仍要求
 *   `reader.complete` 且整串能通过 `JSON.parse`。不传时沿用整串扫描。
 */
export function argumentPathOf(
  name: string,
  argsRaw: string,
  reader?: ToolArgsReader,
): string | undefined {
  if (!isFilePathTool(name)) return undefined;
  if (reader !== undefined) {
    const streamed = reader.stringField("file_path");
    if (streamed !== undefined && streamed !== "") return firstLine(streamed);
    // `path` 没有增量通道：先要求结构完整，再用 JSON.parse 验证整份参数合法。
    if (!reader.complete) return undefined;
    if (!reader.hasField("path") && !reader.hasField("file_path")) return undefined;
    const args = parseArgs(argsRaw);
    if (!args) return undefined;
    const filePath = args.file_path;
    if (typeof filePath === "string" && filePath !== "") return firstLine(filePath);
    const picked = pickString(args, ["path", "file_path"]);
    return picked === undefined ? undefined : firstLine(picked);
  }
  // 与官方 `argumentSummary` 一样先看 `file_path`（`complete` 且 `text` 非空）
  const streamed = completedTopLevelStringField(argsRaw, "file_path");
  if (streamed !== undefined && streamed !== "") return firstLine(streamed);
  const args = parseArgs(argsRaw);
  if (!args) return undefined;
  const filePath = args.file_path;
  if (typeof filePath === "string" && filePath !== "") return firstLine(filePath);
  const picked = pickString(args, ["path", "file_path"]);
  return picked === undefined ? undefined : firstLine(picked);
}

/**
 * `apply_patch` 的补丁摘要（官方 `patchSummary`）。
 *
 * 只认完整参数里的 `input` 字符串，并交给与执行器同一份 `parsePatch`：语法不完整或
 * 非法（`PatchParseError`）时摘要为空，不猜文件。与官方**刻意不同**的一处是本扩展
 * 不做 cwd / home 相对化——标题保留路径原样，由界面按宽度省略前段（见文件头）。
 */
export function patchSummaryOf(argsRaw: string): PatchSummary {
  const args = parseArgs(argsRaw);
  const patch = args && typeof args.input === "string" ? args.input : undefined;
  if (patch === undefined) return { summary: "", targets: [] };
  let operations: ReturnType<typeof parsePatch>;
  try {
    operations = parsePatch(patch);
  } catch (error) {
    // 语法错误由执行器先拒掉，一个文件都不会改；其它异常不吞。
    if (!(error instanceof PatchParseError)) throw error;
    return { summary: "", targets: [] };
  }
  const targets: ToolFileTargetView[] = operations.map((operation) => {
    const moveTo = operation.kind === "update" ? operation.moveTo : undefined;
    return moveTo === undefined
      ? {
          id: operation.lineNumber,
          label: operation.path,
          filePath: operation.kind === "delete" ? undefined : operation.path,
        }
      : {
          id: operation.lineNumber,
          from: operation.path,
          label: moveTo,
          filePath: moveTo,
        };
  });
  const summary = targets
    .map((target) =>
      target.from === undefined ? target.label : `${target.from}${PATCH_TARGET_MOVE}${target.label}`,
    )
    .join(PATCH_TARGET_SEPARATOR);
  const only = operations.length === 1 ? operations[0] : undefined;
  let filePath: string | undefined;
  if (only?.kind === "add" || (only?.kind === "update" && only.moveTo === undefined)) {
    filePath = only.path;
  }
  return { summary, targets, ...(filePath === undefined ? {} : { filePath }) };
}

/** 工具行打开目标需要的全部事实。 */
export interface ToolRowPathFacts {
  /** 线格式工具名。 */
  name: string;
  /** 原始参数 JSON（流式期可能是半截文本）。 */
  argsRaw: string;
  /** 结算结果的 `meta`；运行中为 undefined。 */
  meta?: unknown;
  /** 是否已结算。 */
  settled: boolean;
  /** 结果是否失败（含中断）。 */
  isError: boolean;
  /**
   * 嵌套调用（PTC 子调用）的父调用 id。根调用的 `tool/call` 事件没有这个字段，
   * 而子调用的相对参数不是历史打开目标。
   */
  parentCallId?: string;
  /** 流式帧的增量读取器（可选）：提供时只扫新增字符，不重复解析累计参数。 */
  reader?: ToolArgsReader;
}

/**
 * 工具行的**打开目标**（官方 `toolRowModel` 的 `filePath`）。
 *
 * 顺序逐字对齐官方：
 * 1. 先从参数派生 `argumentPath`；没有参数路径时，孤立的 `meta.path` **不**新增动作。
 * 2. 已结算且 `meta.path` 绝对时优先用记录值。
 * 3. 否则仅当参数本身绝对，或调用已成功结算且是根调用时，才使用参数路径。
 *
 * 运行中、失败、嵌套调用的相对参数不成为打开目标；记录值有效时不受成功条件限制。
 */
export function toolRowFilePath(facts: ToolRowPathFacts): string | undefined {
  if (facts.name === "apply_patch") {
    const patch = patchSummaryOf(facts.argsRaw);
    const argumentPath = patch.filePath;
    if (argumentPath === undefined) return undefined;
    const recordedPath = facts.settled ? recordedAbsolutePath(facts.meta, "path") : undefined;
    const canUseArgumentPath =
      isAbsoluteWorkspacePath(argumentPath) ||
      (facts.settled && !facts.isError && facts.parentCallId === undefined);
    return recordedPath ?? (canUseArgumentPath ? argumentPath : undefined);
  }
  const argumentPath = argumentPathOf(facts.name, facts.argsRaw, facts.reader);
  if (argumentPath === undefined) return undefined;
  const recordedPath = facts.settled ? recordedAbsolutePath(facts.meta, "path") : undefined;
  const canUseArgumentPath =
    isAbsoluteWorkspacePath(argumentPath) ||
    (facts.settled && !facts.isError && facts.parentCallId === undefined);
  return recordedPath ?? (canUseArgumentPath ? argumentPath : undefined);
}

/** 补丁多目标可打开性需要的全部事实。 */
export interface ApplyPatchTargetsFacts {
  argsRaw: string;
  settled: boolean;
  isError: boolean;
  parentCallId?: string;
}

/**
 * 补丁行的逐文件目标（官方 `toolRowModel` 的 `fileTargets`）。
 *
 * 只在补丁有多个文件或含移动时返回；删除的目标不可打开，运行中 / 失败 / 嵌套调用的
 * 相对目标同样不可打开，只有绝对参数或成功结算的根调用才保留打开路径。
 */
export function applyPatchTargetsOf(facts: ApplyPatchTargetsFacts): ToolFileTargetView[] | undefined {
  const patch = patchSummaryOf(facts.argsRaw);
  if (patch.targets.length === 0) return undefined;
  if (!(patch.targets.length > 1 || patch.targets.some((target) => target.from !== undefined))) return undefined;
  const usable = (path: string) =>
    isAbsoluteWorkspacePath(path) ||
    (facts.settled && !facts.isError && facts.parentCallId === undefined);
  return patch.targets.map((target) =>
    target.filePath === undefined || usable(target.filePath) ? target : { ...target, filePath: undefined },
  );
}

/**
 * 一次成功变更调用最终登记为哪个产物路径（官方 `mutationResultPath`）。
 *
 * 与工具行的规则**无关**，三档：
 * - `meta` 不是记录对象、或没有自有 `path` 键 → 回退参数路径（含旧结果的相对拼写）；
 * - 自有 `path` 是绝对字符串 → 用记录值；
 * - 自有 `path` 存在但无效（相对 / 空串 / 非字符串）→ 只有参数本身绝对才保留，否则
 *   不登记。
 *
 * @param argumentPath 已确认完整的变更调用参数路径。
 * @param meta 结算结果的 `meta`。
 * @returns 产物路径，或 null（该结果无效、不能登记）。
 */
export function mutationResultPath(argumentPath: string, meta: unknown): string | null {
  if (!isRecord(meta) || !Object.hasOwn(meta, "path")) return argumentPath;
  if (typeof meta.path === "string" && isAbsoluteWorkspacePath(meta.path)) return meta.path;
  return isAbsoluteWorkspacePath(argumentPath) ? argumentPath : null;
}

/** 终端目录标签需要的事实。 */
export interface TerminalCwdFacts {
  /** 线格式工具名（bash / pwsh，以及已结算的 terminal_send）。 */
  name: string;
  /** 原始参数 JSON。 */
  argsRaw: string;
  /** 结算结果的 `meta`；运行中为 undefined。 */
  meta?: unknown;
  /** 是否已结算。 */
  settled: boolean;
  /** 是否嵌套调用（PTC 子调用）。 */
  parentCallId?: string;
  /** 会话**创建目录**（官方 `terminalCardModel` 的 `sessionCwd`）。 */
  sessionCwd?: string;
}

/** shell 调用里与目录标签有关的部分；不是合法 shell 调用时返回 null。 */
function shellWorkdirOf(name: string, argsRaw: string): { workdir: string | undefined } | null {
  if (name !== "bash" && name !== "pwsh") return null;
  const args = parseArgs(argsRaw);
  if (!args) return null;
  const { command, description, timeoutMs, workdir, run_in_background: background } = args;
  if (typeof command !== "string" || command.trim() === "") return null;
  if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
    return null;
  }
  if (workdir !== undefined && typeof workdir !== "string") return null;
  if (background !== undefined && typeof background !== "boolean") return null;
  // description 缺省按持久 shell 处理（结算后没有终端卡），但目录标签仍取调用里的
  // workdir：本判据只回答「标签该显示哪个目录」，不替卡片是否展示做决定。
  if (description === undefined) return { workdir };
  if (typeof description !== "string" || description.trim() === "") return null;
  return { workdir };
}

/** 合法 `terminal_send` 调用（官方 `terminalSendCall`）：它没有自己的 workdir。 */
function isTerminalSendCall(name: string, argsRaw: string): boolean {
  if (name !== "terminal_send") return false;
  const args = parseArgs(argsRaw);
  if (!args) return false;
  const { sessionId, text, submit, run_in_background: background } = args;
  if (typeof sessionId !== "string" || sessionId === "" || typeof text !== "string") return false;
  if (submit !== undefined && typeof submit !== "boolean") return false;
  if (background !== undefined && typeof background !== "boolean") return false;
  return true;
}

/**
 * 旧结果的目录回退（官方 `resolveTerminalCwd`）。
 *
 * 绝对 / 相对 `workdir` 都拼到创建目录上并折叠 `.` / `..`；省略 `workdir` 时就是
 * 创建目录本身。创建目录缺失时，相对拼写**只做原样规范化**（仍不是可读取的绝对目标）。
 */
function resolveTerminalCwd(workdir: string | undefined, sessionCwd: string | undefined): string | undefined {
  if (workdir === undefined || workdir === "") return sessionCwd;
  if (sessionCwd === undefined || sessionCwd === "") return normalizeWorkspaceSegments(workdir);
  return normalizeWorkspaceSegments(resolveWorkspacePath(sessionCwd, workdir));
}

/**
 * 终端卡的目录标签（官方 `terminalCardModel` 的 `cwd`）。
 *
 * - 已结算结果优先采用绝对 `meta.cwd`，原样保留记录值；`terminal_send` 也走这一档
 *   （它没有自己的 `workdir`，回退时取不到请求目录）；
 * - 没有记录值、且是已结算的根 shell 调用：相对 `workdir` 拼创建目录，省略则显示
 *   创建目录；参数派生的标签折叠 `.` / `..`；
 * - 运行中或嵌套调用只从请求取得绝对 `workdir` 标签，不替相对 / 省略参数猜目录；
 *   非 shell 调用（例如 `terminal_send`）不借 shell 的创建目录回退。
 */
export function terminalCwdOf(facts: TerminalCwdFacts): string | undefined {
  const shell = shellWorkdirOf(facts.name, facts.argsRaw);
  if (shell === null) {
    // 官方把 `shellCall ?? terminalSendCall` 一起解析：已结算的 terminal_send 同样
    // 认记录目录；但它没有 workdir，所以没有任何创建目录回退。
    if (!facts.settled || !isTerminalSendCall(facts.name, facts.argsRaw)) return undefined;
    return recordedAbsolutePath(facts.meta, "cwd");
  }
  const absoluteRequestCwd =
    shell.workdir !== undefined && isAbsoluteWorkspacePath(shell.workdir)
      ? normalizeWorkspaceSegments(shell.workdir)
      : undefined;
  if (!facts.settled) return absoluteRequestCwd;
  return (
    recordedAbsolutePath(facts.meta, "cwd") ??
    (facts.parentCallId === undefined ? resolveTerminalCwd(shell.workdir, facts.sessionCwd) : absoluteRequestCwd)
  );
}
