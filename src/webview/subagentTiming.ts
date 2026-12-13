/**
 * 子代理计时的**界面读法**（纯函数）：累计耗时、运行中本轮、最近一轮结束时刻。
 *
 * 语义照官方 `dsh-client-ui-subagent` 的 `activityDuration` 与
 * `subagentActivities`，只读宿主下发的 `subagentTiming` 原始边界，不自己重算
 * 轮次、也不猜状态：
 *
 * - **运行中**：终点是当前时刻（菜单开着且有运行行时才走时钟，见 `App.tsx`）；
 * - **已停止且有 `active`**：终点是该轮的同一切面 `through`，不推断停止原因；
 * - **已停止且无 `active`**：只显示 `settledMs`（已结束轮的累计）；`lastTurnEndedAt`
 *   存在时才显示「最近一轮结束于 …」，旧版没有这个字段就只显示累计。
 *
 * 行尾的紧凑时长与悬停详情是**两份**读数：行尾每秒前进，提示可以停在悬停那一刻
 * （`detailNow`）。原生 `title` 只能整体重设，悬停期间每秒改写会让提示反复弹出，
 * 所以冻结的是**详情文案的时钟**，不是宿主投影的计时数据。
 *
 * 冻结只在「冻结时刻仍属于当前这一轮」时成立：悬停期间这一行收尾后又开始了新一轮
 * （`active.since` 晚于冻结时刻）时，上一轮的锚点不再代表「本轮」，详情改读当前时刻，
 * 由调用方把冻结推进到那一刻（见 `subagentDetailNow`）。不退回每秒实时读数——那等于
 * 恢复每秒改写 `title`，提示又会每秒重弹。
 *
 * 文案全部从词典取（中英各一份），本模块只负责选分支与算数。纯函数、不引 React：
 * 断言见 `scripts/subagentTiming.test.ts`。
 */
import type { SubagentTimingView } from "../shared/chat";

/** 本模块需要的词典成员（`Texts` 的子集，便于离线测试直接给一份手写词典）。 */
export interface SubagentTimingTexts {
  subagentTimingTotal: (duration: string) => string;
  subagentTimingRunning: (open: string, total: string) => string;
  subagentTimingStopped: (total: string) => string;
  subagentTimingEndedAt: (clock: string, total: string) => string;
  durationSeconds: (seconds: number) => string;
  durationMinutes: (minutes: number, seconds: string) => string;
  durationHours: (hours: number, minutes: string) => string;
  durationDays: (days: number, hours: string) => string;
}

/** 一行要显示的两份文案：行尾紧凑时长 + 悬停详情。 */
export interface SubagentTimingFace {
  compact: string;
  detail: string;
}

/** `subagentTimingFace` 的可选项；只影响悬停详情那一份文案。 */
export interface SubagentTimingOptions {
  /**
   * 详情文案（悬停提示）读的时钟。
   *
   * 悬停期间传**进入那一刻**的时刻，详情文案就不再随时钟每秒变化（原生 `title`
   * 每次改写都会让浏览器重新弹出提示）。行尾的 `compact` 始终读 `now`，与它无关。
   * 缺省与 `now` 相同；已停止那一档不读时钟，传什么都不影响。悬停跨过轮次边界时
   * 用 `subagentDetailNow` 求出这一帧该读的时钟。
   */
  readonly detailNow?: number;
}

/**
 * 悬停冻结在这一帧该不该继续生效，返回详情该读的时钟。
 *
 * @param timing 当前已消费的计时边界。
 * @param running 当前是否运行中（不是从计时字段推断）。
 * @param now 当前时刻（行尾这一帧正在显示的那一刻）。
 * @param frozenAt 指针进入时记下的时钟；`undefined` = 不在悬停。
 * @returns `undefined` = 不在悬停，详情读 `now`；否则是详情该读的时钟。
 *
 * **冻结时刻属于当前轮**才继续用 `frozenAt`：轮次起点不晚于冻结时刻
 * （`active.since <= frozenAt`），或此刻根本没有可比对的轮次边界。悬停期间这一行
 * 收尾后又开了新一轮（`active.since > frozenAt`）时，上一轮的锚点已经不代表「本轮」：
 * 继续拿它算本轮时长只会得到负数再被截成 0，并且一直停在那个错值，与仍在前进的行尾
 * 矛盾。这一档返回 `now`，调用方据此把冻结推进到当前时刻——只改写一次提示，之后
 * 照旧稳定。已停止那一档不读时钟，原样返回冻结值（`subagentTimingFace` 走 `through`）。
 */
export function subagentDetailNow(
  timing: SubagentTimingView | undefined,
  running: boolean,
  now: number,
  frozenAt: number | undefined,
): number | undefined {
  if (frozenAt === undefined) return undefined;
  if (!running) return frozenAt;
  const since = timing?.active?.since;
  if (since === undefined || since <= frozenAt) return frozenAt;
  return now;
}

/**
 * 子代理的累计耗时（毫秒）。
 *
 * 与官方 `activityDuration` 同口径：没有计时证据时 `undefined`（界面什么都不画）；
 * 没有未结束轮次就是 `settledMs`；有 `active` 时运行中算到 `now`，已停止只算到
 * `through`。反向边界（`through < since`）按 0 计，绝不把时钟回拨成负数。
 */
export function subagentElapsedMs(
  timing: SubagentTimingView | undefined,
  running: boolean,
  now: number,
): number | undefined {
  if (timing === undefined) return undefined;
  if (timing.active === undefined) return Math.max(0, timing.settledMs);
  const end = running ? now : timing.active.through;
  return Math.max(0, timing.settledMs) + Math.max(0, end - timing.active.since);
}

/** 两位补零（分钟 / 秒 / 小时在同一量级里保持固定宽度）。 */
function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 把毫秒格式化成词典管理的时长文案。
 *
 * 分档与官方 `formatDuration` 同一取舍：不足一分钟报秒；不足一小时报「分 + 秒」；
 * 不足一天报「小时 + 分」；再往上报「天 + 小时」。秒数向下取整——界面不显示
 * 还没走完的那一秒。
 */
export function formatSubagentDuration(ms: number, texts: SubagentTimingTexts): string {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return texts.durationDays(days, pad(hours % 24));
  if (hours > 0) return texts.durationHours(hours, pad(minutes % 60));
  if (minutes > 0) return texts.durationMinutes(minutes, pad(totalSeconds % 60));
  return texts.durationSeconds(totalSeconds);
}

/**
 * 一天内的本地钟点（`lastTurnEndedAt` 的展示）。
 *
 * 只用于「最近一轮结束于 …」这份**真实时刻**；没有这个字段的旧版不调用它，
 * 也就不存在拿会话 `updatedAt` 顶替的路径。
 */
export function formatSubagentClock(epochMs: number, locale: "zh" | "en"): string {
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(epochMs));
}

/**
 * 一行子代理的计时显示。
 *
 * @param timing 宿主下发的 `subagentTiming` 已消费字段；`undefined` = 这一版没有这项能力。
 * @param running 当前是否运行中（来自 `activity`，**不是**计时字段推断出来的）。
 * @param now 当前时刻（只有运行中那一档读它）。
 * @param texts 词典（中英由调用方选好）。
 * @param locale 处理本地钟点用（与词典同源，见 `textsLocale`）。
 * @param options 详情文案的时钟（悬停冻结用，见 `SubagentTimingOptions`）。
 */
export function subagentTimingFace(
  timing: SubagentTimingView | undefined,
  running: boolean,
  now: number,
  texts: SubagentTimingTexts,
  locale: "zh" | "en",
  options: SubagentTimingOptions = {},
): SubagentTimingFace | undefined {
  if (timing === undefined) return undefined;
  // 计时已定义 ⇒ `subagentElapsedMs` 一定有值；这里的 `?? 0` 只是为了不改写
  // 那个纯函数对「没有计时证据」的签名（undefined 的那一半已在上面返回）。
  const elapsedMs = subagentElapsedMs(timing, running, now) ?? 0;
  const total = formatSubagentDuration(elapsedMs, texts);
  if (running) {
    // 运行中那一档：行尾读 `now`（每秒前进），详情读 `detailNow`（悬停期间冻结）。
    // 两份累计各算一次——提示里的累计必须与它自己的本轮时长同一时刻。
    const detailNow = options.detailNow ?? now;
    const detailTotal = formatSubagentDuration(
      subagentElapsedMs(timing, running, detailNow) ?? elapsedMs,
      texts,
    );
    const detail = timing.active === undefined
      ? texts.subagentTimingTotal(detailTotal)
      : texts.subagentTimingRunning(
        formatSubagentDuration(Math.max(0, detailNow - timing.active.since), texts),
        detailTotal,
      );
    return { compact: total, detail };
  }
  // 已停止：有 active 时计时冻结在最后已知切面；没有 active 时
  // 只有 lastTurnEndedAt 能证明「最近一轮何时结束」，旧版缺它就只报累计。
  const detail = timing.active !== undefined
    ? texts.subagentTimingStopped(total)
    : timing.lastTurnEndedAt === undefined
      ? texts.subagentTimingTotal(total)
      : texts.subagentTimingEndedAt(formatSubagentClock(timing.lastTurnEndedAt, locale), total);
  return { compact: total, detail };
}
