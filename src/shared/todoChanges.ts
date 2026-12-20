/**
 * `todo_write` 历史差异模型：官方 `todo-diff-model.ts` / `todo-history.ts` 的
 * 语言中立移植。
 *
 * 官方把「上一次待办」记成 durable `todo/write` 快照，不是调用参数里的任何
 * `previous` 字段，也不是结果正文。每次 `todo_write` 的基线是**严格早于本次调用**
 * 的最近一条 `todo/write`；之后的写入不会改旧卡，加载更早历史后基线重新从完整
 * 事件序列求出。这里的 `TodoHistoryIndex` 只做这件事，实例由适配器持有（一个
 * 会话一个适配器），因此不存在跨会话共享的模块级状态。
 *
 * 差异投影逐条对齐官方 `todoDiffModel` / `todosDetail`：
 * - 按 trim 后的标题匹配；重复标题、空内容、未知状态都判为不可识别，整张卡退回
 *   通用 IN/OUT（返回 undefined）。
 * - 新增 / 移除 / 状态变化 / 相对顺序移动分别计数；插入或删除导致的位置平移不算
 *   移动（先压缩掉不保留的项再比较相对位置）。
 * - 状态变化与移动同时发生时只记一次「更新」，标签取状态变化，并保留旧状态。
 * - 未变化项单独放进 `unchanged`，界面默认折叠。
 * - 调用起点不在窗口里（没有基线）、最近一条写入的快照损坏，或可能还有更早
 *   未加载的写入时，给出 `unavailable` 且没有差异摘要（`counts: null`），只列
 *   当前清单。损坏的最近写入不跳过，也不退回去猜更早的合法写入。
 * - 基线存在且 `todos` 为空数组时是「已记录的上一份空清单」，与「从没记录过」
 *   （`todos: undefined`）不同：前者按比较处理，后者按首次记录处理。
 *
 * 断言见 `scripts/todoChanges.test.ts`。
 */

/** 官方待办状态词表。 */
export type TodoStatus = "pending" | "in_progress" | "completed";

/** 一条已校验的待办（标题为当前参数 trim 后的文本）。 */
export interface TodoEntry {
  readonly content: string;
  readonly status: TodoStatus;
}

/**
 * 某次调用之前记录的待办清单。
 * - 数组（可为空）：最近一条 `todo/write` 是合法快照；空数组是已记录的上一份空清单。
 * - `undefined`：调用起点已加载，但此前没有任何写入（真正首次）。
 * - `null`：最近一条 `todo/write` 的快照损坏；不跳过它去取更早写入，也不猜测。
 */
export interface TodoBaseline {
  readonly todos: readonly TodoEntry[] | null | undefined;
}

/** 列表项相对上一份清单的变化类别。 */
export type TodoChangeKind = "added" | "removed" | "updated";

/** `updated` 的两种原因；与官方的 `updatedItem` / `movedItem` 标签一一对应。 */
export type TodoUpdateKind = "status" | "moved";

/** 详情卡里的一行（已校验的待办 + 可选的差异标注）。 */
export interface TodoChangesItem {
  readonly title: string;
  readonly status: TodoStatus;
  readonly change?: TodoChangeKind;
  /** 状态变化时上一份清单里的状态；移动项没有这个字段。 */
  readonly previousStatus?: TodoStatus;
  /** 仅在 `change === "updated"` 时出现：状态变化优先于顺序调整。 */
  readonly update?: TodoUpdateKind;
}

/** 差异摘要的三项计数；界面按当前语言拼「新增 N · 更新 N · 移除 N」。 */
export interface TodoChangesCounts {
  readonly added: number;
  readonly updated: number;
  readonly removed: number;
}

/** 卡片抬头：首次记录 / 与上次清单相比 / 旧清单不可用。 */
export type TodoChangesCaption = "initial" | "compare" | "unavailable";

/** 没有可见变化项时的空态：清单为空 / 清单没有变化。 */
export type TodoChangesEmpty = "empty" | "noChanges";

/** `ToolCallView.todoChanges` 的完整载荷；只有成功的 `todo_write` 才会附带。 */
export interface TodoChanges {
  readonly caption: TodoChangesCaption;
  /** 新增、状态/顺序更新、移除的项（按官方顺序：当前顺序在前，被移除项在后）。 */
  readonly items: readonly TodoChangesItem[];
  /** 未变化的项；界面默认折叠。`unavailable` 时为空。 */
  readonly unchanged: readonly TodoChangesItem[];
  readonly empty: TodoChangesEmpty;
  /** `null` 表示不显示差异摘要（不可比较）；全零表示「清单没有变化」。 */
  readonly counts: TodoChangesCounts | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTodoStatus(value: unknown): value is TodoStatus {
  return value === "pending" || value === "in_progress" || value === "completed";
}

/** 解析调用参数；不是 JSON 对象一律按「没有参数」处理。 */
export function parseTodoArgs(argsRaw: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(argsRaw || "{}");
  } catch {
    return undefined;
  }
  return isRecord(parsed) ? parsed : undefined;
}

/**
 * 官方 `todosDetail` 的参数校验与取值。
 *
 * @param argsRaw - `todo_write` 的原始参数 JSON。
 * @returns 校验通过的待办（标题已 trim），或 null（整张卡应回退通用 IN/OUT）。
 */
export function todoEntriesFromArgs(argsRaw: string): TodoEntry[] | null {
  const args = parseTodoArgs(argsRaw);
  if (args === undefined || !Array.isArray(args.todos)) return null;
  const entries: TodoEntry[] = [];
  const seen = new Set<string>();
  for (const todo of args.todos) {
    if (!isRecord(todo) || typeof todo.content !== "string") return null;
    const title = todo.content.trim();
    if (title === "" || !isTodoStatus(todo.status)) return null;
    if (seen.has(title)) return null;
    seen.add(title);
    entries.push({ content: title, status: todo.status });
  }
  return entries;
}

/**
 * 规范化一条 durable `todo/write` 的 `data.todos`。
 *
 * 真实写入由工具 trim 并校验过；这里仍逐项验形状。合法空数组是已记录的空清单；
 * 损坏的快照返回 null，由历史索引保留为「最近写入损坏」，不跳过也不当成没写过。
 */
function snapshotOf(value: unknown): readonly TodoEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: TodoEntry[] = [];
  for (const todo of value) {
    if (!isRecord(todo) || typeof todo.content !== "string" || !isTodoStatus(todo.status)) {
      return null;
    }
    entries.push({ content: todo.content, status: todo.status });
  }
  return entries;
}

/**
 * 比较本次 `todo_write` 与它记录的上一份清单。
 *
 * @param argsRaw - 本次调用的原始参数 JSON。
 * @param baseline - 该调用之前记录的基线；undefined 表示调用起点不可用。
 * @param hasMore - 是否可能还有更早未加载的历史（可能藏着上一份清单）。
 * @returns 语言中立的历史差异；参数不可识别时返回 undefined（走通用 IN/OUT）。
 */
export function todoChangesFromArgs(
  argsRaw: string,
  baseline: TodoBaseline | undefined,
  hasMore: boolean,
): TodoChanges | undefined {
  const current = todoEntriesFromArgs(argsRaw);
  if (current === null) return undefined;
  const currentItems: TodoChangesItem[] = current.map((todo) => ({
    title: todo.content,
    status: todo.status,
  }));
  const stored = baseline?.todos;
  const previous: TodoChangesItem[] | null = stored === undefined || stored === null
    ? null
    : stored.map((todo) => ({ title: todo.content, status: todo.status }));
  const damaged = baseline !== undefined && baseline.todos === null;

  // 官方 `todoDiffModel`：调用起点不在窗口里、最近写入损坏，或「没有更早记录」
  // 但外面可能还有未加载的历史时，只展示当前清单并说明旧清单不可用；不猜差异。
  if (baseline === undefined || damaged || (previous === null && hasMore)) {
    return {
      caption: "unavailable",
      items: currentItems,
      unchanged: [],
      empty: "empty",
      counts: null,
    };
  }

  const previousByTitle = new Map(previous?.map((item) => [item.title, item]) ?? []);
  const currentTitles = new Set(currentItems.map((item) => item.title));
  // 只保留「两边都还在」的项，压缩后比较相对顺序：插入/删除不会让其余项误报移动。
  const retainedPositions = new Map(
    previous?.filter((item) => currentTitles.has(item.title)).map((item, index) => [item.title, index]) ?? [],
  );
  let retainedIndex = 0;
  const items: TodoChangesItem[] = [];
  const unchanged: TodoChangesItem[] = [];
  let added = 0;
  let updated = 0;
  for (const item of currentItems) {
    const before = previousByTitle.get(item.title);
    previousByTitle.delete(item.title);
    if (before === undefined) {
      added += 1;
      items.push({ ...item, change: "added" });
      continue;
    }
    const moved = retainedPositions.get(item.title) !== retainedIndex++;
    const statusChanged = before.status !== item.status;
    if (statusChanged || moved) {
      updated += 1;
      items.push({
        ...item,
        ...(statusChanged ? { previousStatus: before.status } : {}),
        change: "updated",
        update: statusChanged ? "status" : "moved",
      });
    } else {
      unchanged.push(item);
    }
  }
  // 上一份里当前已不存在的项（Map 剩下的），保留旧状态作为展示状态。
  for (const item of previousByTitle.values()) {
    items.push({ ...item, change: "removed" });
  }
  const removed = previousByTitle.size;
  return {
    caption: previous === null ? "initial" : "compare",
    items,
    unchanged,
    // 首次写入空清单才说「清单为空」；有上一份时即便本次为空，也是「没有变化」之外
    // 的移除项，或者两边都空时的「清单没有变化」。
    empty: currentItems.length === 0 && previous === null ? "empty" : "noChanges",
    counts: { added, updated, removed },
  };
}

/**
 * 每个会话适配器独享的待办历史索引。
 *
 * 索引只保存 durable 写入与调用起点；按 `seq` 取严格早于调用起点的最近写入，
 * 因此重复投递、乱序到达和整体重放都得到同一份基线。适配器只登记根级
 * `tool/call`；`todo/write` 快照本身仍全部入索引，所以嵌套写入会成为后续根调用的
 * 上一份清单。`recordCall` 接受任意调用身份，纯模型也能单独验证嵌套查询。
 */
export class TodoHistoryIndex {
  /** 每条 durable 写入的规范化快照；`null` 表示该条写入损坏（保留在索引里，不跳过）。 */
  private readonly writes = new Map<number, readonly TodoEntry[] | null>();
  private readonly calls = new Map<string, number>();

  /**
   * 记录一条 durable `todo/write`。
   * @param seq - 事件序号。
   * @param rawTodos - 事件的 `data.todos`（逐项验形状，损坏快照记为 null，不跳过）。
   */
  recordWrite(seq: number, rawTodos: unknown): void {
    if (typeof seq !== "number" || !Number.isFinite(seq)) return;
    this.writes.set(seq, snapshotOf(rawTodos));
  }

  /**
   * 登记一次 `todo_write` 调用的起点。
   * @param callId - 调用身份（适配器用根级 `tool/call` 的 callId）。
   * @param startSeq - 调用开始事件的 seq。
   */
  recordCall(callId: string, startSeq: number): void {
    if (!callId || typeof startSeq !== "number" || !Number.isFinite(startSeq)) return;
    this.calls.set(callId, startSeq);
  }

  /**
   * 取某次调用开始前最近一条写入。
   * @param callId - 调用身份。
   * @returns 基线；调用起点未登记时为 undefined。窗口里没有更早写入时返回
   *   `{ todos: undefined }`（调用起点已加载，但此前没有记录）。最近一条写入
   *   损坏时返回 `{ todos: null }`，不会跳过它去取更早的合法写入。
   */
  baselineOf(callId: string): TodoBaseline | undefined {
    const startSeq = this.calls.get(callId);
    if (startSeq === undefined) return undefined;
    let nearest: number | undefined;
    for (const seq of this.writes.keys()) {
      if (seq >= startSeq) continue;
      if (nearest === undefined || seq > nearest) nearest = seq;
    }
    if (nearest === undefined) return { todos: undefined };
    const snapshot = this.writes.get(nearest);
    // 索引里查到的写入只可能是合法数组或 null；缺失按损坏处理（不猜成首次）。
    return { todos: snapshot === undefined ? null : snapshot };
  }

  /** 丢弃本窗口的全部索引（整体重折 / 新开窗时重建）。 */
  clear(): void {
    this.writes.clear();
    this.calls.clear();
  }
}
