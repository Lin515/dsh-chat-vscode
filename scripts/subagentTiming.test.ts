/**
 * 子代理计时（`subagentTiming` 投影）的离线回归：形状解析、界面读法与宿主账本。
 *
 * 官方语义（`dsh-subagent` 的 `SubagentTimingProjection` 与 `ui-subagent` 的
 * `activityDuration`）：
 *
 * - `settledMs` 是子代理自己有描述符之后**已结束轮次**的累计耗时；
 * - `active` 是尚未 `turn/end` 的那一轮的同一切面边界；界面运行中算到当前时刻，
 *   已停止只到 `through`（被中断的轮次），**不**拿更新的会话元数据补齐；
 * - `lastTurnEndedAt` 是 0.3.0-rc.1 新增的可选字段；旧版 v3 冷检查点没有它，
 *   界面只能显示累计，不能把会话 `updatedAt` 说成「最近一轮结束」。
 *
 * 本文件逐条钉住：
 *
 * - ① 投影解析：契约形状照收、`lastTurnCompleted` 有意不消费、坏字段独立丢弃；
 * - ② 耗时语义：运行用 now、停止用 through、反向边界不减成负数、缺字段不猜；
 * - ③ 中英文案：紧随时长分档；旧版缺 `lastTurnEndedAt` 时只说累计；
 * - ④ 计时**不参与排序**（`orderSubagentEntries` 的判定条目不变）；
 * - ⑤ 宿主：`session/list` 的 `projections.values.subagentTiming` 能让**没打开 scope**
 *   的子代理行拿到计时；旧水位 hint 不能盖回已打开子代理域的新值；
 * - ⑥ 已打开子代理域的 live 投影更新父目录快照里的那一行；
 * - ⑦ 连接换代后同水位的 baseline 仍能重新确立计时（域投影存储里的值与水位一并作废），
 *   换来的旧列表盖不回去，更高水位照常更新，旧水位帧 / hint 仍被拒收。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、无 token）。
 */
import assert from "node:assert";
import {
  sameSubagentTiming,
  subagentTimingDisplayChanged,
  subagentTimingFromProjection,
} from "../src/dsh/projections";
import { orderSubagentEntries } from "../src/dsh/subagentOrder";
import { dictionaryFor } from "../src/webview/texts";
import {
  formatSubagentDuration,
  subagentDetailNow,
  subagentElapsedMs,
  subagentTimingFace,
} from "../src/webview/subagentTiming";
import type { SubagentTimingView, SubagentView } from "../src/shared/chat";

process.on("unhandledRejection", (error) => {
  console.error("[subagentTiming] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

// 动态 import：让 alias（esbuild 打包期）把 controller 依赖的 vscode 换成 stub。
const { ChatController } = await import("../src/dsh/controller");
const { ingestProjection } = await import("../src/dsh/projectionIngest");

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

// ---------- ① 投影解析 ----------
{
  assert.deepStrictEqual(
    subagentTimingFromProjection({
      settledMs: 5_100,
      active: { since: 9_000, through: 9_500 },
      lastTurnCompleted: true,
      lastTurnEndedAt: 12_000,
    }),
    { settledMs: 5_100, active: { since: 9_000, through: 9_500 }, lastTurnEndedAt: 12_000 },
    "契约形状照收；lastTurnCompleted 有意不消费（状态由已读账本与驻留状态决定）",
  );
  // 0.3.0-rc.1 之前的 v3 冷检查点：没有 lastTurnEndedAt 是正常形态
  assert.deepStrictEqual(
    subagentTimingFromProjection({ settledMs: 4_000, lastTurnCompleted: true }),
    { settledMs: 4_000 },
    "旧版没有 lastTurnEndedAt：只收累计，不编一个结束时刻",
  );
  assert.strictEqual(subagentTimingFromProjection(undefined), undefined, "键缺失 = 没有结论");
  assert.strictEqual(subagentTimingFromProjection(null), undefined);
  assert.strictEqual(subagentTimingFromProjection({ active: { since: 1, through: 2 } }), undefined, "settledMs 是承重字段");
  assert.strictEqual(subagentTimingFromProjection({ settledMs: -1 }), undefined);
  assert.deepStrictEqual(subagentTimingFromProjection({ settledMs: 4, lastTurnEndedAt: 1e25 }), { settledMs: 4 });
  assert.deepStrictEqual(
    subagentTimingFromProjection({ settledMs: 10, active: { since: "bad", through: 2 }, lastTurnEndedAt: -5 }),
    { settledMs: 10 },
    "坏 active / 负结束时刻各自丢弃，已结束轮的累计仍然可用",
  );
  assert.strictEqual(
    sameSubagentTiming(
      { settledMs: 10, active: { since: 1, through: 2 } },
      { settledMs: 10, active: { since: 1, through: 2 } },
    ),
    true,
  );
  assert.strictEqual(
    sameSubagentTiming({ settledMs: 10 }, { settledMs: 10, lastTurnEndedAt: 20 }),
    false,
    "结束时刻变化要算不同（旧值不能盖住新值）",
  );
  console.log("  ① 投影解析：契约字段 / 旧版缺键 / 坏字段各自落地 ✓");
}

// ---------- ② 耗时语义 ----------
{
  const running: SubagentTimingView = { settledMs: 1_000, active: { since: 5_000, through: 7_000 } };
  assert.strictEqual(subagentElapsedMs(running, true, 8_000), 4_000, "运行中：已结束累计 + 本轮到现在");
  assert.strictEqual(subagentElapsedMs(running, false, 8_000), 3_000, "已停止：只到投影切面的 through");
  assert.strictEqual(
    subagentElapsedMs({ settledMs: 200, active: { since: 5_000, through: 4_000 } }, false, 8_000),
    200,
    "反向边界按 0 计，不把时钟回拨成负数",
  );
  assert.strictEqual(subagentElapsedMs({ settledMs: 4_000 }, false, 8_000), 4_000, "没有未结束轮次就只报累计");
  assert.strictEqual(subagentElapsedMs(undefined, true, 8_000), undefined, "没有计时证据：什么都不画");
  assert.strictEqual(
    subagentTimingDisplayChanged(running, { ...running, active: { since: 5_000, through: 7_900 } }, true),
    false,
    "运行中的 through 只随日志前进，显示以 now 为终点 ⇒ 不必重推",
  );
  assert.strictEqual(
    subagentTimingDisplayChanged(running, { ...running, active: { since: 5_000, through: 7_900 } }, false),
    true,
    "已停止那一档读 through（中断上界）⇒ 必须重推",
  );
  assert.strictEqual(
    subagentTimingDisplayChanged(running, { ...running, settledMs: 9_000 }, true),
    true,
    "累计变了当然要重推",
  );
  console.log("  ② 耗时：运行用 now、停止到 through、反向边界与重推判据 ✓");
}

// ---------- ③ 中英文案与旧版缺 lastTurnEndedAt ----------
{
  assert.strictEqual(formatSubagentDuration(0, zh), "0 秒");
  assert.strictEqual(formatSubagentDuration(65_000, zh), "1 分 05 秒");
  assert.strictEqual(formatSubagentDuration(3_661_000, zh), "1 小时 01 分");
  assert.strictEqual(formatSubagentDuration(90_000_000, zh), "1 天 01 小时");
  assert.strictEqual(formatSubagentDuration(65_000, en), "1m 05s");
  assert.strictEqual(formatSubagentDuration(90_000_000, en), "1d 01h");

  const running = subagentTimingFace(
    { settledMs: 1_000, active: { since: 5_000, through: 7_000 } },
    true,
    8_000,
    zh,
    "zh",
  );
  assert.deepStrictEqual(running, {
    compact: "4 秒",
    detail: "本轮已运行 3 秒 · 累计 4 秒",
  });

  const ended = subagentTimingFace(
    { settledMs: 5_100, lastTurnEndedAt: 12_000 },
    false,
    99_000,
    zh,
    "zh",
  );
  assert.ok(ended, "有 lastTurnEndedAt 就能显示最近一轮结束");
  assert.strictEqual(ended.compact, "5 秒");
  assert.match(ended.detail, /^最近一轮结束于 \d{1,2}:\d{2}:\d{2} · 累计 5 秒$/);

  const old = subagentTimingFace({ settledMs: 4_000 }, false, 99_000, zh, "zh");
  assert.deepStrictEqual(
    old,
    { compact: "4 秒", detail: "累计 4 秒" },
    "旧版缺 lastTurnEndedAt：只说累计，绝不拿会话 updatedAt 冒充结束时刻",
  );
  assert.ok(!old!.detail.includes("结束"), "旧版的悬停文案里不能出现「结束于」");

  const interrupted = subagentTimingFace(
    { settledMs: 200, active: { since: 5_000, through: 6_200 } },
    false,
    99_000,
    en,
    "en",
  );
  assert.deepStrictEqual(interrupted, {
    compact: "1s",
    detail: "as of the last update · total 1s",
  });
  console.log("  ③ 文案：中英时长分档 / 结束时刻 / 旧版不猜 / 中断说明 ✓");
}

// ---------- ③b 悬停冻结详情时钟（行尾不冻） ----------
//
// 原生 `title` 没有原地更新通道：运行中的行每秒改写它，浏览器就会每秒重弹提示。
// 冻结的是**详情文案的时钟**（`detailNow`），行尾紧凑时长仍读 `now`，投影数据照旧。
{
  const timing: SubagentTimingView = { settledMs: 1_000, active: { since: 5_000, through: 7_000 } };
  const live = subagentTimingFace(timing, true, 9_000, zh, "zh");
  const frozen = subagentTimingFace(timing, true, 9_000, zh, "zh", { detailNow: 8_000 });
  assert.strictEqual(frozen?.compact, live?.compact, "行尾紧凑时长仍读当前时刻（冻结不影响它）");
  assert.strictEqual(frozen?.detail, "本轮已运行 3 秒 · 累计 4 秒", "详情冻结在进入悬停的那一刻");
  const later = subagentTimingFace(timing, true, 10_000, zh, "zh", { detailNow: 8_000 });
  assert.strictEqual(later?.detail, frozen?.detail, "行尾前进一秒后，冻结的详情一个字都不变");
  assert.notStrictEqual(later?.compact, frozen?.compact, "行尾那一份照旧每秒前进");
  assert.strictEqual(
    subagentTimingFace(timing, true, 10_000, zh, "zh")?.detail,
    "本轮已运行 5 秒 · 累计 6 秒",
    "不给 detailNow 时详情仍读 now（默认行为与从前逐字相同）",
  );

  // 已停止那一档不读时钟：冻结与实时给出同一个值（提示不会因为悬停而停在旧边界）
  const stopped: SubagentTimingView = { settledMs: 1_000, active: { since: 5_000, through: 7_500 } };
  assert.deepStrictEqual(
    subagentTimingFace(stopped, false, 99_000, zh, "zh", { detailNow: 8_000 }),
    subagentTimingFace(stopped, false, 99_000, zh, "zh"),
    "已停止只到投影的 through：冻结时刻不参与",
  );
  assert.strictEqual(
    subagentTimingFace(stopped, false, 9_000, zh, "zh", { detailNow: 8_000 })?.detail,
    "计时截至最后一次更新 · 累计 3 秒",
  );
  // 运行中 → 停止：悬停期间这一次改动要把提示换成 through 口径，不能继续挂着
  // 「本轮已运行」（此后不再随时钟变化）。
  assert.notStrictEqual(
    subagentTimingFace(stopped, false, 9_000, zh, "zh", { detailNow: 8_000 })?.detail,
    subagentTimingFace(timing, true, 9_000, zh, "zh", { detailNow: 8_000 })?.detail,
    "停止那一刻提示必须换成投影 through 的口径",
  );

  // 冻结只在「冻结时刻仍属于当前这一轮」时成立：悬停期间这一行收尾后又开了新一轮
  // （`active.since` 晚于冻结时刻）时，旧锚点不再代表「本轮」，详情改读当前时刻，
  // 由目录行把冻结推进到那一刻（只改写一次），不退回每秒实时读数。
  const nextTurn: SubagentTimingView = { settledMs: 5_000, active: { since: 12_000, through: 12_000 } };
  assert.strictEqual(
    subagentDetailNow(timing, true, 14_000, undefined),
    undefined,
    "不在悬停：没有冻结，详情与行尾同源（读当前时刻）",
  );
  assert.strictEqual(
    subagentDetailNow(timing, true, 14_000, 9_000),
    9_000,
    "冻结时刻仍属于当前轮（active.since 不晚于冻结时刻）：继续冻结，详情不随时钟",
  );
  assert.strictEqual(
    subagentDetailNow(nextTurn, true, 14_000, 9_000),
    14_000,
    "悬停期间开始新一轮（active.since 晚于冻结时刻）：旧锚点作废，这一帧改读当前时刻",
  );
  assert.strictEqual(
    subagentDetailNow(nextTurn, false, 14_000, 9_000),
    9_000,
    "已停止那一档不读时钟：冻结值原样交给 through 口径",
  );
  assert.strictEqual(
    subagentDetailNow({ settledMs: 5_000 }, true, 14_000, 9_000),
    9_000,
    "运行中却没有轮次边界可比：没有新一轮的证据，保持冻结",
  );
  // 旧锚点算新一轮会得到负数再截成 0（缺陷值），重新冻结后必须是那一刻的真实读数。
  assert.strictEqual(
    subagentTimingFace(nextTurn, true, 14_000, zh, "zh", { detailNow: 9_000 })?.detail,
    "本轮已运行 0 秒 · 累计 5 秒",
    "前置：拿上一轮锚点算新一轮正是缺陷值（0 秒），helper 不该再返回它",
  );
  const refrozen = subagentTimingFace(nextTurn, true, 14_000, zh, "zh", {
    detailNow: subagentDetailNow(nextTurn, true, 14_000, 9_000),
  });
  assert.deepStrictEqual(refrozen, {
    compact: "7 秒",
    detail: "本轮已运行 2 秒 · 累计 7 秒",
  });
  const refrozenLater = subagentTimingFace(nextTurn, true, 15_000, zh, "zh", {
    detailNow: subagentDetailNow(nextTurn, true, 15_000, 14_000),
  });
  assert.strictEqual(refrozenLater?.detail, refrozen?.detail, "重新冻结后新一轮里详情继续稳定");
  assert.notStrictEqual(refrozenLater?.compact, refrozen?.compact, "重新冻结不影响行尾每秒前进");
  console.log(
    "  ③b 悬停冻结：详情不随时钟、行尾照旧、停止改一次、新一轮重新冻结、已停止无差别 ✓",
  );
}

// ---------- ④ 计时不参与排序 ----------
{
  const rows: SubagentView[] = [
    { id: "a", label: "a", mode: "one-shot", createdAt: 1, timing: { settledMs: 99_000 } },
    { id: "b", label: "b", mode: "one-shot", createdAt: 2 },
    { id: "c", label: "c", mode: "one-shot", createdAt: 3 },
  ];
  const activityAt = new Map([["a", 10], ["b", 30], ["c", 20]]);
  assert.deepStrictEqual(
    orderSubagentEntries(rows, activityAt).map((row) => row.id),
    ["b", "c", "a"],
    "排序仍只看判定时间与创建时刻（计时是新字段，不参与比较）",
  );
  assert.deepStrictEqual(
    orderSubagentEntries(rows.map((row) => ({ ...row, timing: { settledMs: 1 } })), activityAt).map((row) => row.id),
    ["b", "c", "a"],
    "计时值变化不改变顺序",
  );
  console.log("  ④ 计时不改排序 ✓");
}

// ---------- ⑤ / ⑥ 宿主账本：列表 hint 与已打开域 live 投影 ----------
const ID_M = "session-main";
const ID_A = "child-aaaa";
const LABEL_A = "整理投影字段";
const CWD = process.cwd();

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

interface Entry {
  id: string;
  label: string;
  activity?: "running" | "inactive";
  timing?: SubagentTimingView;
}

interface SummaryRow {
  sessionId: string;
  updatedAt: number;
  cwd?: string;
  origin?: string;
  parentSessionId?: string;
  running?: boolean;
  projections?: { asOfSeq: number; values: Record<string, unknown> };
}

const state: { items: SummaryRow[] } = { items: [] };
const parentRow = (): SummaryRow => ({ sessionId: ID_M, updatedAt: 1, cwd: CWD });
const childRow = (timing: unknown, asOfSeq: number, updatedAt = 1): SummaryRow => ({
  sessionId: ID_A,
  updatedAt,
  cwd: CWD,
  origin: "subagent",
  parentSessionId: ID_M,
  projections: { asOfSeq, values: { subagentTiming: timing } },
});

const fakeClient = () => ({
  async listSessions() {
    return { items: state.items };
  },
  async request(method: string) {
    if (method === "commands/list") return [];
    return undefined;
  },
  async sessionProjections() {
    return { values: {} };
  },
  async getJson() {
    return undefined;
  },
  async settingsDescribe() {
    return { namespaces: [] };
  },
  followSession() {
    return { cancel() {} };
  },
  followJobs() {
    return { cancel() {} };
  },
  followControl() {
    return { cancel() {} };
  },
});

const fakeServer = () => ({
  externalUrl: undefined,
  commandConfigured: true,
  onHeartbeat() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});

const fakeMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

function makeDriver() {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  controller.subscribe((target, frame) => frames.push({ target, frame: frame as unknown as Record<string, unknown> }));
  const internals = controller as never as {
    client: unknown;
    connection: string;
    scopes: Map<string, { running: boolean; projections: { seqOf(key: string): number | undefined } }>;
    /** 计时账本（下发时目录行从这里读，见 `resolveSubagentDisplay`）。 */
    subagentTimings: Map<string, SubagentTimingView>;
    onEventFrame(frame: Record<string, unknown>): Promise<void>;
    onControlFrame(frame: Record<string, unknown>): void;
    invalidateSubagentCatalogs(): void;
    snapshotFor(viewId: string): { subagentEntries: Entry[] };
    registerSubagent(scope: unknown, entry: unknown): void;
    projectionHandlers: never;
  };
  internals.client = fakeClient() as never;
  internals.connection = "connected";
  return {
    frames,
    internals,
    refresh: () => controller.refreshSessions(),
    open: (viewId: string, sessionId: string, subagent?: { parentSessionId: string; mode: "one-shot" | "continuable" }) =>
      (controller as unknown as {
        openSession(viewId: string, sessionId: string, subagent?: unknown, seed?: unknown): Promise<void>;
      }).openSession(viewId, sessionId, subagent),
  };
}

/** 最近一条发给 viewId 的目录列表帧里那一行。 */
function lastRow(frames: Captured[], viewId: string, id: string): Entry | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId || frame.type !== "subagents/list") continue;
    return (frame.entries as Entry[]).find((entry) => entry.id === id);
  }
  return undefined;
}

/** 子代理页手上那份父目录快照（`ChatState.subagent.parentEntries`）里的那一行。 */
function lastParentRow(frames: Captured[], viewId: string, id: string): Entry | undefined {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const { target, frame } = frames[index];
    if (target !== viewId) continue;
    const source = (frame.type === "patch" ? frame.patch : frame.type === "state" ? frame.state : undefined) as
      | { subagent?: { parentEntries?: Entry[] } }
      | undefined;
    const found = source?.subagent?.parentEntries?.find((entry) => entry.id === id);
    if (found) return found;
  }
  return undefined;
}

{
  const d = makeDriver();
  await d.open("v1", ID_M);
  d.internals.registerSubagent(d.internals.scopes.get(ID_M), {
    id: ID_A,
    label: LABEL_A,
    mode: "one-shot",
  });
  // 未打开 ID_A 的 scope：先用 session/list 的 projections.values 打底。
  state.items = [
    parentRow(),
    childRow({ settledMs: 5_100, lastTurnEndedAt: 12_000 }, 50),
  ];
  await d.refresh();
  const hinted = lastRow(d.frames, "v1", ID_A);
  assert.deepStrictEqual(
    hinted?.timing,
    { settledMs: 5_100, lastTurnEndedAt: 12_000 },
    "没打开子代理 scope 也要从 session/list 的投影提示拿到计时",
  );

  // 旧水位 hint（同一会话更旧的 asOfSeq）不能把已知计时盖回去。
  state.items = [parentRow(), childRow({ settledMs: 0 }, 40)];
  await d.refresh();
  assert.deepStrictEqual(
    lastRow(d.frames, "v1", ID_A)?.timing,
    { settledMs: 5_100, lastTurnEndedAt: 12_000 },
    "更低 asOfSeq 的会话列表提示不能覆盖更新的计时",
  );

  // 打开子代理后，它自己的 live 投影（更高水位）更新父目录快照里的那一行。
  await d.open("v1", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  const scope = d.internals.scopes.get(ID_A);
  assert.ok(scope, "前置：子代理域已建立");
  ingestProjection(
    d.internals.projectionHandlers,
    scope as never,
    "subagentTiming",
    { settledMs: 200, active: { since: 5_000, through: 6_200 }, lastTurnCompleted: false },
    60,
  );
  assert.deepStrictEqual(
    lastParentRow(d.frames, "v1", ID_A)?.timing,
    { settledMs: 200, active: { since: 5_000, through: 6_200 } },
    "已打开子代理域的 live 投影要用同一份账本更新父目录快照",
  );

  // 随后一份更旧水位的列表 hint 仍然不能盖回。
  state.items = [parentRow(), childRow({ settledMs: 1 }, 55)];
  await d.refresh();
  assert.deepStrictEqual(
    lastParentRow(d.frames, "v1", ID_A)?.timing,
    { settledMs: 200, active: { since: 5_000, through: 6_200 } },
    "列表的旧提示不能覆盖已打开域的新计时",
  );

  // 运行中只前进 through 的帧不重推（显示以 now 为终点）；但下一次状态帧会带上最新边界。
  await d.internals.onEventFrame({ type: "emit", event: "api-session/status", args: [ID_A, true] });
  const before = d.frames.length;
  ingestProjection(
    d.internals.projectionHandlers,
    scope as never,
    "subagentTiming",
    { settledMs: 200, active: { since: 5_000, through: 6_900 }, lastTurnCompleted: false },
    61,
  );
  assert.strictEqual(d.frames.length, before, "运行中仅 through 前进不重推");
  const activityFrame = { type: "emit", event: "api-session/status", args: [ID_A, false] };
  await d.internals.onEventFrame(activityFrame);
  assert.ok(d.frames.length > before, "状态变化必须发帧");
  assert.deepStrictEqual(
    lastParentRow(d.frames, "v1", ID_A)?.timing,
    { settledMs: 200, active: { since: 5_000, through: 6_900 } },
    "运行中跳过的 through 更新仍先写进目录行，状态收尾那一帧带的是最新切面",
  );
  console.log("  ⑤ / ⑥ 列表 hint 覆盖未打开 scope、live 投影更新、旧水位不覆盖 ✓");
}

{
  const d = makeDriver();
  state.items = [parentRow(), childRow({ settledMs: 1_000 }, 12)];
  await d.open("v1", ID_M);
  d.internals.registerSubagent(d.internals.scopes.get(ID_M), { id: ID_A, label: LABEL_A, mode: "one-shot" });
  await d.refresh();
  const live = { type: "projection", sessionId: ID_A, key: "subagentTiming", value: { settledMs: 99 } };
  const end = { settledMs: 5_100, lastTurnEndedAt: 12_000 };
  d.internals.onControlFrame({ ...live, seq: 20, changes: [{ key: "subagentTiming", val: end }] });
  assert.deepStrictEqual(lastRow(d.frames, "v1", ID_A)?.timing, end, "只看父会话也应立即收到子代理收尾计时");
  const snapshotTiming = () => d.internals.snapshotFor("v1").subagentEntries.find((row) => row.id === ID_A)?.timing;
  assert.deepStrictEqual(snapshotTiming(), end, "完整快照与实时目录一致");
  d.internals.onControlFrame({ ...live, seq: 21, changes: [] });
  d.internals.onControlFrame(live);
  await d.refresh();
  assert.deepStrictEqual(lastRow(d.frames, "v1", ID_A)?.timing, end, "空批、无水位和陈旧列表不覆盖实时计时");
  assert.ok(!d.internals.scopes.has(ID_A), "接收计时不应新建子会话域");
  d.internals.invalidateSubagentCatalogs();
  d.internals.onControlFrame({ type: "baseline", value: { projections: { [ID_A]: childRow({ settledMs: 500 }, 2).projections } } });
  assert.deepStrictEqual(lastRow(d.frames, "v1", ID_A)?.timing, { settledMs: 500 }, "换连接后接受更低的真实水位");
  state.items = [parentRow()];
  const pending = d.refresh();
  d.internals.onControlFrame({ ...live, seq: 3 });
  await pending;
  assert.deepStrictEqual(snapshotTiming(), live.value, "请求期间收到的新计时不被旧列表裁掉");
  await d.refresh();
  assert.equal(snapshotTiming(), undefined, "下一份完整列表仍缺席时清除计时");
}

// ---------- ⑦ 换代后同水位 baseline 重新确立计时（真实打开的子代理域） ----------
//
// 现场的来路：同 client 自动重连与收线共用 `invalidateSubagentCatalogs`（清计时账本与
// 水位、作废目录）。若只清账本、留着域投影存储里那一行 `subagentTiming`，新连接重放的
// **同水位** baseline 会被 `ProjectionStore` 的「lower-or-equal seq loses」拒掉，效果不派发，
// 计时账本再也没人回填；紧接着一份更低 `asOfSeq` 的 `session/list` 却因为水位已作废而被
// 接受，显示于是从 5100ms 退回 1000ms——「换个连接，子代理计时变少了」。
//
// 每处显示断言都读**现算**的那一份（`snapshotFor` 与增量 patch 同一个 `subagentContextOf`
// → `parentCatalogOf` → `resolveSubagentDisplay`）：目录行下发时才现读计时账本，所以这样读到
// 的是账本此刻的值，不是上一帧的残留——「没重推」和「重推了但账本是空的」都骗不过它。
{
  const d = makeDriver();
  const SETTLED = { settledMs: 5_100, lastTurnEndedAt: 12_000 };
  const liveFrame = (seq: number, timing: unknown) => ({
    type: "projection",
    sessionId: ID_A,
    seq,
    changes: [{ key: "subagentTiming", val: timing }],
  });
  const baselineFrame = (asOfSeq: number, timing: unknown) => ({
    type: "baseline",
    value: { projections: { [ID_A]: { asOfSeq, values: { subagentTiming: timing } } } },
  });
  const shownTiming = () =>
    (d.internals.snapshotFor("v1") as { subagent?: { parentEntries?: Entry[] } }).subagent
      ?.parentEntries?.find((entry) => entry.id === ID_A)?.timing;

  state.items = [parentRow(), childRow({ settledMs: 1_000 }, 12)];
  await d.open("v1", ID_M);
  d.internals.registerSubagent(d.internals.scopes.get(ID_M), { id: ID_A, label: LABEL_A, mode: "one-shot" });
  await d.refresh();
  // 真实打开子域：这一路的计时来自会话自己的投影，不是列表 hint。
  await d.open("v1", ID_A, { parentSessionId: ID_M, mode: "one-shot" });
  const scope = d.internals.scopes.get(ID_A);
  assert.ok(scope, "前置：子代理域已建立");

  d.internals.onControlFrame(liveFrame(20, SETTLED));
  assert.deepStrictEqual(d.internals.subagentTimings.get(ID_A), SETTLED, "前置：live 投影进了账本");
  assert.deepStrictEqual(shownTiming(), SETTLED, "前置：目录行带的是 5100ms");

  // 换代：清计时账本与水位，作废目录与域存储里的计时值 / 水位
  d.internals.invalidateSubagentCatalogs();
  assert.strictEqual(d.internals.subagentTimings.get(ID_A), undefined, "前置：换代清掉计时账本");

  // 新连接补一份**同一水位**的 baseline（服务端重放同一份折叠值）
  const beforeBaseline = d.frames.length;
  d.internals.onControlFrame(baselineFrame(20, SETTLED));
  assert.ok(
    d.frames.length > beforeBaseline,
    "同水位 baseline 必须真正落地并派发效果：被当成陈旧帧的话，计时账本就再也没人回填",
  );
  assert.strictEqual(
    scope.projections.seqOf("subagentTiming"),
    20,
    "值和水位都作废了，同水位重放才不会被「lower-or-equal seq loses」拒收",
  );
  assert.deepStrictEqual(d.internals.subagentTimings.get(ID_A), SETTLED, "baseline 派发后账本回填 5100ms");
  assert.deepStrictEqual(shownTiming(), SETTLED, "换代之后下发的目录行仍是 5100ms（不是空、不是 1000）");

  // 随后一份更旧的完整列表（seq=12、1000ms）：水位已重新确立，不许把显示盖回去。
  state.items = [parentRow(), childRow({ settledMs: 1_000 }, 12)];
  await d.refresh();
  assert.deepStrictEqual(d.internals.subagentTimings.get(ID_A), SETTLED, "低 asOfSeq 的旧列表不得改写计时账本");
  assert.deepStrictEqual(shownTiming(), SETTLED, "换代后更低 asOfSeq 的旧列表不得把计时盖回 1000ms");

  // 更高水位的真实帧照常更新。
  d.internals.onControlFrame(liveFrame(21, { settledMs: 6_000 }));
  assert.deepStrictEqual(shownTiming(), { settledMs: 6_000 }, "换代之后更高水位的帧照常更新");

  // 反向：作废值 / 水位不等于打开「旧水位覆盖新值」的口子——
  // 换代后迟到的低水位帧、同水位重放与列表旧水位 hint 都仍被拒收。
  d.internals.onControlFrame(liveFrame(15, { settledMs: 4_000 }));
  d.internals.onControlFrame(liveFrame(21, { settledMs: 7_000 }));
  state.items = [parentRow(), childRow({ settledMs: 9_000 }, 12)];
  await d.refresh();
  assert.deepStrictEqual(
    shownTiming(),
    { settledMs: 6_000 },
    "换代后低水位迟到帧（15）、同水位重放（21）与列表旧水位 hint（12）都必须被拒收",
  );
  console.log("  ⑦ 换代：同水位 baseline 重新确立计时、旧列表盖不回、更高水位照常、旧水位仍拒收 ✓");
}

console.log("\nsubagentTiming: all assertions passed");
