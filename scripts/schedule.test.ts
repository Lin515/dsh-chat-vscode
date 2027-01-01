/**
 * 自动化任务（DSH `schedule`）：线格式收窄、显示口径、运行时间编辑与接线 / 样式。
 *
 * 为什么逐条钉：这一块的每一处错误都表现为**一句与事实相反的话**——
 * 「没有自动化任务」（其实没读到）、「一次性」（其实是一条读不懂的规则）、
 * 「已保存」（其实服务端回了 `schedule_conflict`）。所以形状读取、频率文本、
 * 草稿比对与变更装配都要有离线断言；接线那几条钉的是「宿主每次请求都回帧」
 * 「界面只交任务 id」「两段式删除」这些肉眼难复查的点。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import type { ScheduleItemView } from "../src/shared/chat";
import { DshClient } from "../src/dsh/client";
import {
  clockLabel,
  cronFieldError,
  deviceZone,
  everyAmount,
  formatScheduleStamp,
  formatWeekdays,
  orderSchedules,
  recordTimeZone,
  relativeAmount,
  relativeText,
  scheduleChangeFromDraft,
  scheduleCreateDraft,
  scheduleDraft,
  scheduleDraftDiffers,
  scheduleFrequency,
  scheduleRuleZone,
  scheduleTimingIssue,
  secondPrecision,
  zoneChoices,
  type ScheduleTexts,
} from "../src/shared/schedule";
import { rruleIssue } from "../src/shared/scheduleRule";
import {
  scheduleDeleteOutcome,
  scheduleEntriesFromCatalog,
  scheduleExpectedOf,
  scheduleHistoryFromWire,
  scheduleUpdateOutcome,
} from "../src/dsh/scheduleView";

/** 一份够用的英文词典：断言只关心拼装出的句子，不关心语言。 */
const texts: ScheduleTexts = {
  scheduleOnce: "Once",
  scheduleEvery: (value, unit) => `Every ${value} ${unit}`,
  scheduleUnitSec: () => "sec",
  scheduleUnitMin: () => "min",
  scheduleUnitHour: (value) => (value === 1 ? "hour" : "hours"),
  scheduleUnitDay: (value) => (value === 1 ? "day" : "days"),
  scheduleDaily: (time, zone) => (zone ? `Every day at ${time} (${zone})` : `Every day at ${time}`),
  scheduleWeekly: (weekdays, time, zone) =>
    zone ? `Weekly on ${weekdays} at ${time} (${zone})` : `Weekly on ${weekdays} at ${time}`,
  scheduleCron: (expression, zone) => (zone ? `Cron ${expression} (${zone})` : `Cron ${expression}`),
  scheduleWeekday1: "Mon",
  scheduleWeekday2: "Tue",
  scheduleWeekday3: "Wed",
  scheduleWeekday4: "Thu",
  scheduleWeekday5: "Fri",
  scheduleWeekday6: "Sat",
  scheduleWeekday7: "Sun",
  scheduleWeekdayJoin: ", ",
  scheduleRelativeFuture: (value, unit) => `in ${value} ${unit}`,
  scheduleRelativeOverdue: (value, unit) => `overdue by ${value} ${unit}`,
  scheduleRelativeNow: "now",
};

/** 目录条目（真形状：规则 + 绑定 + 状态；`lastDelivery` 可选）。 */
function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "schedule-1",
    kind: "every",
    title: "构建检查",
    prompt: "检查构建",
    everySeconds: 300,
    scheduledAt: "2026-10-15T02:00:00.000Z",
    sessionId: "s1",
    status: "active",
    ...overrides,
  };
}

function item(overrides: Partial<ScheduleItemView> = {}): ScheduleItemView {
  return {
    id: "schedule-1",
    sessionId: "s1",
    title: "构建检查",
    prompt: "检查构建",
    kind: "every",
    status: "active",
    scheduledAt: "2026-10-15T02:00:00.000Z",
    everySeconds: 300,
    ...overrides,
  };
}

// ---------- 1. 目录收窄：身份三件套缺一不可，编辑基准只留规则字段 ----------
{
  const entries = scheduleEntriesFromCatalog([
    entry(),
    // 缺 id / 缺 sessionId / 缺 scheduledAt / 缺 kind：都拼不出一条诚实的行
    entry({ id: undefined }),
    entry({ sessionId: undefined }),
    entry({ scheduledAt: undefined }),
    entry({ kind: undefined }),
    "not an object",
    // 目录条目比记录多三个成员：编辑基准里一个都不许出现
    entry({ lastDelivery: { scheduledAt: "2026-10-15T01:00:00.000Z", deliveredAt: "2026-10-15T01:00:01.000Z" } }),
  ]);
  assert.strictEqual(entries.length, 2, "只有两条读得出身份：一条普通、一条带投递");
  assert.strictEqual(entries[0].item.id, "schedule-1");
  assert.strictEqual(entries[0].item.sessionId, "s1");
  assert.strictEqual(entries[0].item.status, "active");
  assert.strictEqual(entries[0].item.lastDelivery, undefined);
  assert.deepStrictEqual(
    entries[1].item.lastDelivery,
    { scheduledAt: "2026-10-15T01:00:00.000Z", deliveredAt: "2026-10-15T01:00:01.000Z" },
    "最近一次投递读得到（界面据此显示「已结束」的时间）",
  );
  const expected = entries[0].expected;
  assert.deepStrictEqual(expected, {
    id: "schedule-1",
    kind: "every",
    title: "构建检查",
    prompt: "检查构建",
    scheduledAt: "2026-10-15T02:00:00.000Z",
    everySeconds: 300,
  }, "编辑基准只留 ScheduleRecord 自己的字段（官方 timingSnapshot 同口径）");

  // 缺关键规则字段的种类读不出基准 → 不给编辑入口，但**仍然显示这一行**
  const broken = scheduleEntriesFromCatalog([entry({ kind: "weekly", weekdays: [1, "2"] })]);
  assert.strictEqual(broken.length, 1);
  assert.strictEqual(broken[0].expected, undefined, "半张星期表不是「少一天」而是坏帧：不给编辑基准");
  assert.strictEqual(broken[0].item.weekdays, undefined);
  assert.strictEqual(broken[0].item.editable, false, "读不出基准的行要在一开始就标成只读");
  assert.strictEqual(entries[0].item.editable, true, "读得出基准的行可编辑");
}
console.log("schedule: 目录收窄与编辑基准 ✓");

// ---------- 2. 各种规则的编辑基准逐字段对齐 ----------
{
  assert.deepStrictEqual(
    scheduleExpectedOf({
      id: "x", kind: "at", title: "t", prompt: "p", scheduledAt: "2026-10-15T02:00:00.000Z", sessionId: "s1",
    } as never),
    { id: "x", kind: "at", title: "t", prompt: "p", scheduledAt: "2026-10-15T02:00:00.000Z" },
    "一次性的基准不该多出规则字段",
  );
  assert.deepStrictEqual(
    scheduleExpectedOf({
      id: "x", kind: "cron", title: "t", prompt: "p", scheduledAt: "2026-10-15T02:00:00.000Z",
      expression: "0 9 * * *", timeZone: "Asia/Shanghai",
    } as never),
    {
      id: "x", kind: "cron", title: "t", prompt: "p", scheduledAt: "2026-10-15T02:00:00.000Z",
      expression: "0 9 * * *", timeZone: "Asia/Shanghai",
    },
  );
  assert.strictEqual(
    scheduleExpectedOf({ id: "x", kind: "weekly", title: "t", prompt: "p", scheduledAt: "z" } as never),
    undefined,
    "墙上时钟规则缺 time / timeZone / weekdays 就拼不出基准",
  );
  assert.strictEqual(
    scheduleExpectedOf({ id: "x", kind: "after", title: "t", prompt: "p", scheduledAt: "z" } as never),
    undefined,
    "after 必须有 afterSeconds（它决定记录的拼写）",
  );
}
console.log("schedule: 编辑基准逐种类 ✓");

// ---------- 3. 执行记录的三种「没有」分开，变更结果两支分明 ----------
{
  const page = scheduleHistoryFromWire({
    id: "schedule-1",
    records: [{ scheduledAt: "2026-10-15T01:00:00.000Z", deliveredAt: "2026-10-15T01:00:02.000Z", prompt: "检查构建" }],
    earlierRecordsUnavailable: true,
    earlierRecordsPruned: false,
    retention: { days: 30, records: 200 },
    nextBefore: "msg-1",
  });
  assert.ok(page);
  assert.strictEqual(page.records.length, 1);
  assert.strictEqual(page.records[0].prompt, "检查构建");
  assert.strictEqual(page.code, undefined);
  assert.strictEqual(page.nextBefore, "msg-1");
  assert.strictEqual(page.earlierRecordsUnavailable, true);
  assert.strictEqual(page.earlierRecordsPruned, false);
  assert.deepStrictEqual(page.retention, { days: 30, records: 200 });

  // 旧记录没有 prompt 快照：不许拿当前指令顶替（读出来就是 undefined）
  const legacy = scheduleHistoryFromWire({ id: "x", records: [{ scheduledAt: "a", deliveredAt: "b" }] });
  assert.strictEqual(legacy?.records[0].prompt, undefined);

  // 失败支：任务不存在 / 游标失效——两者都**不是**「空历史」
  const missing = scheduleHistoryFromWire({ id: "x", code: "schedule_not_found" });
  assert.strictEqual(missing?.code, "schedule_not_found");
  const lost = scheduleHistoryFromWire({ id: "x", code: "delivery_cursor_not_found" });
  assert.strictEqual(lost?.code, "delivery_cursor_not_found");
  // 既没有 code 也没有 records 数组：整帧认不出（丢掉，不动现有记录）
  assert.strictEqual(scheduleHistoryFromWire({ id: "x" }), undefined);
  assert.strictEqual(scheduleHistoryFromWire(null), undefined);

  assert.deepStrictEqual(scheduleUpdateOutcome({ id: "x", updated: true, record: {} }), { ok: true, code: undefined });
  assert.deepStrictEqual(
    scheduleUpdateOutcome({ id: "x", updated: false, code: "schedule_conflict" }),
    { ok: false, code: "schedule_conflict" },
    "没改成一律带稳定错误码回来",
  );
  assert.deepStrictEqual(
    scheduleUpdateOutcome({ code: "not_future", message: "…" }),
    { ok: false, code: "not_future" },
    "工具错误那一支没有 updated 字段，同样算没改成",
  );
  assert.deepStrictEqual(scheduleUpdateOutcome({}), { ok: false, code: "internal_error" });
  assert.deepStrictEqual(scheduleDeleteOutcome({ id: "x", deleted: true }), { ok: true, code: undefined });
  assert.deepStrictEqual(scheduleDeleteOutcome({ id: "x", deleted: false, code: "schedule_not_found" }), {
    ok: false,
    code: "schedule_not_found",
  });
}
console.log("schedule: 执行记录与变更结算 ✓");

// ---------- 4. 频率与相对时间的措辞 ----------
{
  assert.strictEqual(scheduleFrequency(item({ kind: "at" }), texts), "Once");
  assert.strictEqual(scheduleFrequency(item({ kind: "after", afterSeconds: 600 }), texts), "Once");
  assert.strictEqual(scheduleFrequency(item(), texts), "Every 5 min", "300 秒读作 5 分（不是 300 秒）");
  assert.strictEqual(
    scheduleFrequency(item({ kind: "every", everySeconds: 43_200 }), texts),
    "Every 12 hours",
    "英文单位分单复数（12 小时不是 12 hour）",
  );
  assert.strictEqual(scheduleFrequency(item({ kind: "every", everySeconds: 86_400 }), texts), "Every 1 day");
  assert.deepStrictEqual(everyAmount(86_400), { value: 1, unit: "day" });
  assert.strictEqual(everyAmount(5_400).value, 90, "5400 秒读作 90 分，不做小数小时");
  assert.strictEqual(everyAmount(90).unit, "second");
  assert.strictEqual(
    scheduleFrequency(item({ kind: "daily", time: "23:00:00.000", timeZone: "Asia/Shanghai" }), texts, {
      system: "Asia/Shanghai",
    }),
    "Every day at 23:00",
    "规则时区与系统时区相同 → 不名时区",
  );
  const dailyOther = scheduleFrequency(
    item({ kind: "daily", time: "09:30:15.000", timeZone: "UTC" }),
    texts,
    { system: "Asia/Shanghai", locale: "en" },
  );
  assert.ok(dailyOther?.startsWith("Every day at 09:30:15 ("), `别的时区要名出来：${dailyOther}`);
  assert.strictEqual(
    scheduleFrequency(item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1, 3, 5] }), texts, {
      system: "UTC",
    }),
    "Weekly on Mon, Wed, Fri at 09:00",
  );
  assert.strictEqual(
    scheduleFrequency(item({ kind: "cron", expression: "*/15 9-17 * * 1-5", timeZone: "UTC" }), texts, { system: "UTC" }),
    "Cron */15 9-17 * * 1-5",
    "本扩展对 cron 显示规范表达式本身（官方解析失败时的退回形态）",
  );
  // 关键字段缺失 / 词表外的种类：**不猜**，返回 undefined
  assert.strictEqual(scheduleFrequency(item({ kind: "every", everySeconds: undefined }), texts), undefined);
  assert.strictEqual(scheduleFrequency(item({ kind: "weekly", weekdays: undefined }), texts), undefined);
  assert.strictEqual(scheduleFrequency(item({ kind: "future-kind" }), texts), undefined);

  assert.strictEqual(clockLabel("23:00:00.000"), "23:00");
  assert.strictEqual(clockLabel("09:30:15.500"), "09:30:15");
  assert.strictEqual(secondPrecision("09:30"), "09:30:00");
  assert.strictEqual(secondPrecision("09:30:15"), "09:30:15");
  assert.strictEqual(formatWeekdays([7, 1], texts), "Sun, Mon", "顺序原样保留（服务端给的是升序）");

  const now = Date.parse("2026-10-15T02:00:00.000Z");
  assert.deepStrictEqual(relativeAmount("2026-10-15T02:00:00.000Z", now), "now");
  assert.deepStrictEqual(relativeAmount("2026-10-15T02:05:00.000Z", now), { value: 5, unit: "minute" });
  assert.deepStrictEqual(
    relativeAmount("2026-10-15T01:59:30.000Z", now),
    { value: 30, unit: "second" },
    "过去的一律向下取整",
  );
  assert.deepStrictEqual(
    relativeAmount("2026-10-15T02:01:30.000Z", now),
    { value: 2, unit: "minute" },
    "未来的一律向上取整（还差 90 秒读作 2 分钟）",
  );
  assert.deepStrictEqual(
    relativeAmount("2026-10-15T03:01:00.000Z", now),
    { value: 2, unit: "hour" },
    "单位取「幅度不小于它」的最大者（61 分钟读作 2 小时，不是 61 分）",
  );
  assert.strictEqual(relativeAmount("not a time", now), undefined);
  assert.strictEqual(relativeText("2026-10-15T02:05:00.000Z", now, texts), "in 5 min");
  assert.strictEqual(relativeText("2026-10-15T01:55:00.000Z", now, texts), "overdue by 5 min");
  assert.strictEqual(relativeText("2026-10-15T02:00:00.000Z", now, texts), "now");
  const countdownAt = "2026-10-15T02:00:03.000Z";
  assert.deepStrictEqual(
    [0, 1_000, 2_000, 3_000, 4_000].map((elapsed) => relativeText(countdownAt, now + elapsed, texts)),
    ["in 3 sec", "in 2 sec", "in 1 sec", "now", "overdue by 1 sec"],
    "逐秒推进到期时间，不显示负倒计时；越过目标后按权威状态显示逾期而不自称已执行",
  );
}
console.log("schedule: 频率与相对时间 ✓");

// ---------- 5. 排序：过期在前，其余按目标升序 ----------
{
  const at = (iso: string, id: string) => item({ scheduledAt: iso, id });
  const now = Date.parse("2026-10-15T02:00:00.000Z");
  const ordered = orderSchedules(
    [
      at("2026-10-15T05:00:00.000Z", "future-late"),
      at("2026-10-15T01:00:00.000Z", "overdue"),
      at("2026-10-15T03:00:00.000Z", "future-soon"),
      at("2026-10-15T02:00:00.000Z", "due-now"),
    ],
    now,
  );
  assert.deepStrictEqual(
    ordered.map((one) => one.id),
    ["overdue", "due-now", "future-soon", "future-late"],
    "过期的排最前（含正好到点），其余按目标时刻升序",
  );
}
console.log("schedule: 显示顺序 ✓");

// ---------- 6. 运行时间草稿：种子、比对与提交 ----------
{
  // 固定间隔种子按能被整除的最大单位给
  const every = scheduleDraft(item({ kind: "every", everySeconds: 3_600 }));
  assert.strictEqual(every.repeat, "every");
  assert.strictEqual(every.amount, "1");
  assert.strictEqual(every.unit, "hour");
  assert.strictEqual(scheduleDraft(item({ kind: "every", everySeconds: 90 })).unit, "second");

  // 一次性的种子按规则时区展开它已提交的那个时刻（`after` 也折成「一次」）
  const once = scheduleDraft(item({ kind: "at", scheduledAt: "2026-10-15T02:00:00.000Z", timeZone: undefined }));
  assert.strictEqual(once.repeat, "once");
  assert.strictEqual(once.timeZone, deviceZone(), "一次性记录不存时区 → 草稿用设备时区解释");
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(once.date));
  assert.strictEqual(once.time.length, 12, "草稿保留毫秒（未改动的行原样提交回去）");

  // 墙上时钟规则保留自己存的时区与时间
  const weekly = scheduleDraft(item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1, 3] }));
  assert.strictEqual(weekly.timeZone, "UTC");
  assert.deepStrictEqual(weekly.weekdays, [1, 3]);
  assert.strictEqual(weekly.time, "09:00:00");
  // 规则时区：daily/weekly/cron 存显式时区，rrule 的时区写在 DTSTART 的 TZID 里，
  // 一次性与固定间隔只存 UTC 时刻（官方 recordTimeZone 口径）
  assert.strictEqual(recordTimeZone(item({ kind: "weekly", timeZone: "UTC" })), "UTC");
  assert.strictEqual(recordTimeZone(item({ kind: "cron", timeZone: "Europe/Berlin" })), "Europe/Berlin");
  assert.strictEqual(recordTimeZone(item({ kind: "at", timeZone: undefined })), undefined);
  assert.strictEqual(recordTimeZone(item({ kind: "every", timeZone: undefined })), undefined);
  assert.strictEqual(
    recordTimeZone(item({ kind: "rrule", rrule: "DTSTART;TZID=Asia/Tokyo:20261106T090000\nRRULE:FREQ=DAILY" })),
    "Asia/Tokyo",
    "rrule 的规则时区来自 DTSTART 的 TZID（否则执行记录会用读者设备时区读）",
  );
  assert.strictEqual(
    recordTimeZone(item({ kind: "rrule", rrule: "DTSTART:20261106T090000Z\nRRULE:FREQ=DAILY" })),
    undefined,
    "UTC 的 DTSTART 没有 TZID",
  );
  assert.strictEqual(scheduleRuleZone(item({ kind: "cron", timeZone: "UTC" })), "UTC");
  assert.strictEqual(scheduleRuleZone(item({ kind: "after", timeZone: undefined })), deviceZone());

  // 比对：等价的写法（09:00 与 09:00:00）不算改动
  assert.strictEqual(
    scheduleDraftDiffers({ ...weekly, time: "09:00" }, item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1, 3] })),
    false,
    "补齐秒的同义写法不算修改",
  );
  assert.strictEqual(
    scheduleDraftDiffers(weekly, item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1, 3] })),
    false,
  );
  assert.strictEqual(
    scheduleDraftDiffers({ ...weekly, weekdays: [1, 3, 5] }, item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1, 3] })),
    true,
  );
  assert.strictEqual(
    scheduleDraftDiffers(every, item({ kind: "daily", time: "09:00:00.000", timeZone: "UTC" })),
    true,
    "换了种类当然算改动（服务端允许换种类并重锚）",
  );
  assert.strictEqual(
    scheduleDraftDiffers(scheduleDraft(item()), item()),
    false,
    "刚种下的草稿与已存规则一致（不然一展开就亮「有未保存的修改」）",
  );

  // 提交：逐档的字段名要与服务端的 ScheduleTimingChange 一致
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...weekly, time: "09:00", date: "", amount: "60", unit: "second", expression: "" }),
    { change: { kind: "weekly", weekly: { time: "09:00:00", time_zone: "UTC", weekdays: [1, 3] } } },
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...every, amount: "2", unit: "hour" }),
    { change: { kind: "every", every_seconds: 7_200 } },
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...once, date: "2099-01-01", time: "09:00", timeZone: "Asia/Shanghai" }),
    { change: { kind: "at", at: { date: "2099-01-01", time: "09:00:00", time_zone: "Asia/Shanghai" } } },
    "一次性提交本地日历 + 显式时区（LocalAtInput）",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...weekly, repeat: "daily" as const, time: "07:30" }),
    { change: { kind: "daily", daily: { time: "07:30:00", time_zone: "UTC" } } },
    "换种类：daily 只带自己的字段",
  );
  // 下限与形态校验：本地拦得住的不必走一次往返
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...every, amount: "30", unit: "second" }),
    { error: "frequency_too_high" },
    "固定间隔下限 60 秒（服务端 MIN_EVERY_INTERVAL_SECONDS）",
  );
  assert.deepStrictEqual(scheduleChangeFromDraft({ ...every, amount: "0" }), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft({ ...weekly, weekdays: [] }), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft({ ...weekly, time: "9:00" }), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft({ ...once, date: "2099/01/01" }), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft({ ...weekly, timeZone: "  " }), { error: "invalid_time_zone" });
  assert.deepStrictEqual(
    scheduleChangeFromDraft({ ...weekly, repeat: "cron" as const, expression: "0 9 * * 1-5" }),
    { change: { kind: "cron", cron: { expression: "0 9 * * 1-5", time_zone: "UTC" } } },
  );
}
console.log("schedule: 运行时间草稿与提交 ✓");

// ---------- 7. cron 方言：只认契约列出的形态 ----------
{
  for (const ok of ["* * * * *", "0 9 * * *", "*/15 9-17 * * 1-5", "0 0 1,15 * 0", "30 6-8/2 1-31 1,6,12 0-7"]) {
    assert.strictEqual(cronFieldError(ok), undefined, `合法表达式被拒：${ok}`);
  }
  assert.strictEqual(cronFieldError("60 * * * *"), "minute");
  assert.strictEqual(cronFieldError("* 24 * * *"), "hour");
  assert.strictEqual(cronFieldError("* * 0 * *"), "dayOfMonth");
  assert.strictEqual(cronFieldError("* * * 13 *"), "month");
  assert.strictEqual(cronFieldError("* * * * 8"), "dayOfWeek");
  // 明确不支持的写法（L / W / # / 英文名 / 宏 / 六段 / 单值带步长 / 逆序范围 / 零步长）
  for (const bad of ["0 9 L * *", "0 9 * * 1#2", "0 9 * * MON", "@daily", "0 0 1 1 * 0", "5/2 * * * *", "10-1 * * * *", "*/0 * * * *", ""]) {
    assert.notStrictEqual(cronFieldError(bad), undefined, `非法表达式被放行：${bad}`);
  }
  assert.strictEqual(cronFieldError("0 9 * * 1-5"), undefined, "范围 + 逗号列表是合法形态");
}
console.log("schedule: cron 方言校验 ✓");

// ---------- 7b. cron 提交与 dirty 用官方规范式（同一份 parser 的摘录，见 src/shared/cron.ts） ----------
{
  const cronItem = (expression: string) =>
    item({ kind: "cron", expression, timeZone: "UTC", scheduledAt: "2026-11-07T01:00:00.000Z" });
  const draftOf = (expression: string) => ({ ...scheduleDraft(cronItem("0 9 * * 1-5")), expression });

  // 列表 / 范围 / 前导零 / 星期日 7 与 0：同一条规则的不同写法收成同一个规范式
  const canonical: [string, string][] = [
    ["0 9 * * 1,2,3,4,5", "0 9 * * 1-5"],
    ["0 9 * * 1-5", "0 9 * * 1-5"],
    ["0 9 * * 7", "0 9 * * 0"],
    ["0 9 * * 0", "0 9 * * 0"],
    ["07 09 * * 0", "7 9 * * 0"],
    ["0 9 * * 1-7", "0 9 * * 0-6"],
    ["0 9 * * 1,3,5", "0 9 * * 1-5/2"],
    ["*/5 * * * *", "*/5 * * * *"],
  ];
  for (const [input, expected] of canonical) {
    assert.deepStrictEqual(
      scheduleChangeFromDraft({ ...draftOf(input), timeZone: "UTC" }),
      { change: { kind: "cron", cron: { expression: expected, time_zone: "UTC" } } },
      `提交要发规范式：${input} -> ${expected}`,
    );
  }

  // 等价写法不算改动；非法仍算 dirty（保存时才由同一个校验拒绝，不能当作 clean）
  for (const equivalent of ["0 9 * * 1,2,3,4,5", "0 9 * * 1-5", "00 09 * * 1-5"]) {
    assert.strictEqual(
      scheduleDraftDiffers(draftOf(equivalent), cronItem("0 9 * * 1-5")),
      false,
      `等价写法被误判有修改：${equivalent}`,
    );
  }
  assert.strictEqual(scheduleDraftDiffers(draftOf("0 9 * * 7"), cronItem("0 9 * * 0")), false, "星期日 7 与 0 是同一条规则");
  assert.strictEqual(scheduleDraftDiffers(draftOf("0 9 * * 1"), cronItem("0 9 * * 1-5")), true, "真正改了星期仍算修改");
  assert.strictEqual(
    scheduleDraftDiffers(draftOf("0 9 * * 1-"), cronItem("0 9 * * 1-5")),
    true,
    "非法表达式不能因为两侧都读不出而被当成没改",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(draftOf("0 9 * * 1-")),
    { error: "invalid_rule", field: "dayOfWeek" },
    "非法表达式仍由字段级校验拒绝（保留中英文细分提示）",
  );

  // STAR 标记不是等价写法：`*` 参与 Vixie 的 DOM/DOW AND-OR 判定，`1-31` 是受限字段。
  // 规范式必须保留这一位（不能把 `1-31` 收成 `*`），否则两条规则的匹配语义会被抹平。
  assert.deepStrictEqual(
    scheduleChangeFromDraft(draftOf("0 9 * * *")),
    { change: { kind: "cron", cron: { expression: "0 9 * * *", time_zone: "UTC" } } },
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(draftOf("0 9 1-31 * *")),
    { change: { kind: "cron", cron: { expression: "0 9 1-31 * *", time_zone: "UTC" } } },
  );
  assert.strictEqual(
    scheduleDraftDiffers(draftOf("0 9 1-31 * *"), cronItem("0 9 * * *")),
    true,
    "STAR 标记不同就是不同的规则",
  );
  assert.strictEqual(
    scheduleDraftDiffers(draftOf("0 9 */2 * *"), cronItem("0 9 1-31/2 * *")),
    true,
    "星号步长与显式范围步长不是同一写法",
  );
}
console.log("schedule: cron 规范式（提交 / dirty / STAR 标记） ✓");

// ---------- 7c. RRULE：直接消费官方 RRule.parse 的完整接受集合 ----------
{
  const rruleItem = (rrule: string) =>
    item({ kind: "rrule", rrule, scheduledAt: "2026-11-07T01:00:00.000Z" });
  const rruleDraft = (rrule: string) => ({ ...scheduleDraft(rruleItem("DTSTART:20260916T010000Z\nRRULE:FREQ=DAILY")), repeat: "rrule" as const, rrule });
  const rule = (body: string, start = "DTSTART:20260916T010000Z") => `${start}\nRRULE:${body}`;

  // 官方 rrule.spec 的合法边界：COUNT/UNTIL 上界、0100 年、INTERVAL 安全整数、
  // BY* 的负值/上界、BYDAY 序号、别名时区、以及行首尾空白与空行的归一化。
  const accepted = [
    rule("FREQ=DAILY"),
    rule("FREQ=DAILY;COUNT=1000"),
    rule("FREQ=DAILY;UNTIL=99991231T235959Z"),
    rule("FREQ=DAILY", "DTSTART:01000101T000000Z"),
    rule(`FREQ=DAILY;INTERVAL=${Number.MAX_SAFE_INTEGER}`),
    rule("FREQ=YEARLY;BYMONTH=1,12;BYMONTHDAY=-31,31;BYHOUR=0,23;BYMINUTE=0,59;BYSECOND=59"),
    rule("FREQ=YEARLY;BYYEARDAY=-366,366;BYWEEKNO=-53,53;BYDAY=MO"),
    rule("FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYSETPOS=-366,366"),
    rule("FREQ=MONTHLY;BYMONTHDAY=+5"),
    rule("FREQ=WEEKLY", "DTSTART;TZID=US/Eastern:20260916T010000"),
    rule("FREQ=DAILY", "DTSTART;TZID=UTC:20260916T010000"),
  ];
  for (const rrule of accepted) {
    assert.deepStrictEqual(
      scheduleChangeFromDraft(rruleDraft(rrule)),
      { change: { kind: "rrule", rrule } },
      `官方接受的 RRULE 被本地拒了：${JSON.stringify(rrule)}`,
    );
  }
  assert.deepStrictEqual(
    scheduleChangeFromDraft(rruleDraft(" DTSTART:20260916T010000Z\r\n\n RRULE:FREQ=DAILY \n")),
    { change: { kind: "rrule", rrule: "DTSTART:20260916T010000Z\nRRULE:FREQ=DAILY" } },
    "两行首尾空白与空行按官方 expression 归一化后再提交",
  );

  // 官方 rrule.spec 的拒绝集合，按 domain.ts 的 syntax/time_zone/density 映射成
  // invalid_rule / invalid_time_zone / frequency_too_high。
  const rejected: [string, "invalid_rule" | "invalid_time_zone" | "frequency_too_high"][] = [
    ["", "invalid_rule"],
    ["RRULE:FREQ=DAILY", "invalid_rule"],
    ["RRULE:FREQ=DAILY\nDTSTART:20260916T010000Z", "invalid_rule"],
    ["DTSTART:20260916T010000Z\nEXDATE:20260917T010000Z", "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART:20260916T010000"), "invalid_rule"],
    ["DTSTART;VALUE=DATE:20260916\nRRULE:FREQ=DAILY", "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART:00991231T000000Z"), "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART:20260230T010000Z"), "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART;TZID=UTC:20260916T240000"), "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART;TZID=America/New_York:20260308T023000"), "invalid_rule"],
    [rule("NOT_A_RULE"), "invalid_rule"],
    [rule("=DAILY"), "invalid_rule"],
    [rule("FREQ="), "invalid_rule"],
    [rule("FREQ=DAILY;"), "invalid_rule"],
    [rule("FREQ=DAILY;FREQ=WEEKLY"), "invalid_rule"],
    [rule("freq=daily"), "invalid_rule"],
    [rule("FREQ=DAILY;BYEASTER=0"), "invalid_rule"],
    [rule("INTERVAL=2"), "invalid_rule"],
    [rule("FREQ=NOTREAL"), "invalid_rule"],
    [rule("FREQ=DAILY;INTERVAL=0"), "invalid_rule"],
    [rule("FREQ=DAILY;INTERVAL=-1"), "invalid_rule"],
    [rule("FREQ=DAILY;INTERVAL=9007199254740992"), "invalid_rule"],
    [rule("FREQ=DAILY;COUNT=0"), "invalid_rule"],
    [rule("FREQ=DAILY;COUNT=1001"), "invalid_rule"],
    [rule("FREQ=DAILY;UNTIL=20260917T010000"), "invalid_rule"],
    [rule("FREQ=DAILY;UNTIL=20260230T010000Z"), "invalid_rule"],
    [rule("FREQ=DAILY;UNTIL=00991231T000000Z"), "invalid_rule"],
    [rule("FREQ=WEEKLY;WKST=XX"), "invalid_rule"],
    [rule("FREQ=DAILY;BYSECOND=-1"), "invalid_rule"],
    [rule("FREQ=DAILY;BYMINUTE=60"), "invalid_rule"],
    [rule("FREQ=DAILY;BYHOUR=9,"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYMONTHDAY=0"), "invalid_rule"],
    [rule("FREQ=YEARLY;BYYEARDAY=367"), "invalid_rule"],
    [rule("FREQ=YEARLY;BYWEEKNO=+54"), "invalid_rule"],
    [rule("FREQ=YEARLY;BYMONTH=13"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0"), "invalid_rule"],
    [rule("FREQ=DAILY;BYHOUR=12,12"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYMONTHDAY=1,+1"), "invalid_rule"],
    [rule("FREQ=DAILY;BYDAY=XX"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYDAY=0MO"), "invalid_rule"],
    [rule("FREQ=YEARLY;BYDAY=54MO"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYDAY=2TU,+2TU"), "invalid_rule"],
    [rule("FREQ=DAILY;COUNT=2;UNTIL=20261001T000000Z"), "invalid_rule"],
    [rule("FREQ=MINUTELY;BYSECOND=0"), "invalid_rule"],
    [rule("FREQ=HOURLY;BYDAY=MO"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYWEEKNO=1"), "invalid_rule"],
    [rule("FREQ=DAILY;BYYEARDAY=1"), "invalid_rule"],
    [rule("FREQ=WEEKLY;BYMONTHDAY=1"), "invalid_rule"],
    [rule("FREQ=WEEKLY;BYDAY=1MO"), "invalid_rule"],
    [rule("FREQ=YEARLY;BYWEEKNO=1;BYDAY=1MO"), "invalid_rule"],
    [rule("FREQ=MONTHLY;BYSETPOS=1"), "invalid_rule"],
    [rule("FREQ=DAILY;BYSETPOS=1"), "invalid_rule"],
    [rule("FREQ=DAILY;BYHOUR=9,15;BYSETPOS=3"), "invalid_rule"],
    [rule(`FREQ=YEARLY;BYDAY=MO;BYSETPOS=${Array.from({ length: 32 }, (_, index) => index + 1).join(",")}`), "invalid_rule"],
    [rule("FREQ=DAILY", "DTSTART;TZID=Not/A_Zone:20260916T010000"), "invalid_time_zone"],
    [rule("FREQ=DAILY", "DTSTART;TZID=EST:20260916T010000"), "invalid_time_zone"],
    [rule("FREQ=SECONDLY;INTERVAL=300"), "frequency_too_high"],
    [rule("FREQ=SECONDLY;BYSECOND=0"), "frequency_too_high"],
    [rule("FREQ=DAILY;BYSECOND=0,30"), "frequency_too_high"],
    [
      rule(
        `FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: 9 }, (_, index) => index + 1).join(",")};BYHOUR=${Array.from({ length: 24 }, (_, index) => index).join(",")};BYMINUTE=${Array.from({ length: 60 }, (_, index) => index).join(",")}`,
      ),
      "frequency_too_high",
    ],
  ];
  for (const [rrule, error] of rejected) {
    assert.deepStrictEqual(
      scheduleChangeFromDraft(rruleDraft(rrule)),
      { error },
      `官方拒绝的 RRULE 被本地放行或报错档不符：${JSON.stringify(rrule)}`,
    );
  }
  assert.strictEqual(rruleIssue(rule("FREQ=DAILY")), undefined);
  assert.strictEqual(rruleIssue(rule("FREQ=SECONDLY")), "density");
  assert.strictEqual(rruleIssue(rule("FREQ=DAILY", "DTSTART;TZID=Not/A_Zone:20260916T010000")), "time_zone");

  // dirty：行空白噪声不算修改（官方 timingFromDraft 取 RRule.expression），表达式内容变了才算。
  const storedRrule = rule("FREQ=WEEKLY;BYDAY=MO;COUNT=3");
  const storedItem = rruleItem(storedRrule);
  const noisy = { ...scheduleDraft(storedItem), rrule: `\n ${storedRrule.replace("\n", " \r\n ")} \n` };
  assert.strictEqual(scheduleDraftDiffers(noisy, storedItem), false, "只加行空白不算修改");
  assert.strictEqual(
    scheduleDraftDiffers({ ...scheduleDraft(storedItem), rrule: storedRrule.replace("COUNT=3", "COUNT=4") }, storedItem),
    true,
    "真正改了 COUNT 仍算修改",
  );
  assert.strictEqual(
    scheduleDraftDiffers({ ...scheduleDraft(storedItem), rrule: "RRULE:FREQ=WEEKLY;BYDAY=MO" }, storedItem),
    true,
    "缺 DTSTART 的坏规则不能被当成「没改」",
  );
}
console.log("schedule: RRULE 官方校验（语法 / TZID / UNTIL / 密度 / dirty） ✓");

// ---------- 7d. 一次性时刻：官方 DTSTART + RRULE 路径的真实日历与 DST 边界 ----------
{
  const onceDraft = (date: string, time: string, timeZone: string) => ({
    ...scheduleCreateDraft().timing,
    repeat: "once" as const,
    date,
    time,
    timeZone,
  });

  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2099-01-01", "09:00", "Asia/Shanghai")),
    { change: { kind: "at", at: { date: "2099-01-01", time: "09:00:00", time_zone: "Asia/Shanghai" } } },
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2000-01-01", "09:00", "UTC")),
    { change: { kind: "at", at: { date: "2000-01-01", time: "09:00:00", time_zone: "UTC" } } },
    "未来判据留给服务端（官方 taskDraftIssue 同口径）",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2099-02-30", "09:00", "UTC")),
    { error: "invalid_rule" },
    "不存在的日历日期在提交前被官方 DTSTART 校验拒绝",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("0099-12-31", "09:00", "UTC")),
    { error: "invalid_rule" },
    "官方 RRULE 的年份下限是 0100",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2026-03-08", "02:30", "America/New_York")),
    { error: "invalid_rule" },
    "DST 春季前跳缺口里的本地时刻不存在",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2026-03-08", "03:00", "America/New_York")),
    { change: { kind: "at", at: { date: "2026-03-08", time: "03:00:00", time_zone: "America/New_York" } } },
    "缺口之后的第一分钟是合法本地时刻",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2026-11-01", "01:30", "America/New_York")),
    { change: { kind: "at", at: { date: "2026-11-01", time: "01:30:00", time_zone: "America/New_York" } } },
    "DST 秋季重叠的本地时刻存在（服务端与 parser 取较早的一次）",
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2099-01-01", "09:00", "Not/A_Zone")),
    { error: "invalid_time_zone" },
  );
  assert.deepStrictEqual(
    scheduleChangeFromDraft(onceDraft("2099-01-01", "09:00", "US/Eastern")),
    { change: { kind: "at", at: { date: "2099-01-01", time: "09:00:00", time_zone: "US/Eastern" } } },
    "运行时认识的别名时区被接受（规范名由服务端决定）",
  );

  // daily / weekly / cron 的时区也走官方 canonicalizeTimeZone，不再只判非空。
  const dailyDraft = (timeZone: string) => ({
    ...scheduleDraft(item({ kind: "daily", time: "09:00:00.000", timeZone: "UTC" })),
    timeZone,
  });
  assert.deepStrictEqual(scheduleChangeFromDraft(dailyDraft("Invalid/Zone")), { error: "invalid_time_zone" });
  assert.deepStrictEqual(scheduleChangeFromDraft(dailyDraft("+08:00")), { error: "invalid_time_zone" }, "纯偏移不是 IANA 名");
  assert.deepStrictEqual(scheduleChangeFromDraft(dailyDraft("US/Eastern")), {
    change: { kind: "daily", daily: { time: "09:00:00", time_zone: "US/Eastern" } },
  });

  const weeklyDraft = (timeZone: string) => ({
    ...scheduleDraft(item({ kind: "weekly", time: "09:00:00.000", timeZone: "UTC", weekdays: [1] })),
    timeZone,
  });
  assert.deepStrictEqual(scheduleChangeFromDraft(weeklyDraft("Invalid/Zone")), { error: "invalid_time_zone" });

  const cronDraft = (expression: string, timeZone: string) => ({
    ...scheduleDraft(item({ kind: "cron", expression: "0 9 * * *", timeZone: "UTC" })),
    expression,
    timeZone,
  });
  assert.deepStrictEqual(scheduleChangeFromDraft(cronDraft("0 9 * * *", "Invalid/Zone")), { error: "invalid_time_zone" });
  assert.deepStrictEqual(
    scheduleChangeFromDraft(cronDraft("0 9 * * 1-", "Invalid/Zone")),
    { error: "invalid_rule", field: "dayOfWeek" },
    "表达式语法先于时区（与 Cron.parse 的顺序一致）",
  );
  assert.deepStrictEqual(scheduleChangeFromDraft(cronDraft("0 9 * * 1-5", "US/Eastern")), {
    change: { kind: "cron", cron: { expression: "0 9 * * 1-5", time_zone: "US/Eastern" } },
  });

  // 间隔文本与官方 taskDraftIssue 的 `/^[1-9]\d*$/` 同一判据：前导零 / 指数 / 0 都不行。
  const everyDraft = (amount: string, unit: "second" | "minute" | "hour") => ({
    ...scheduleDraft(item({ kind: "every", everySeconds: 60 })),
    amount,
    unit,
  });
  assert.deepStrictEqual(scheduleChangeFromDraft(everyDraft("01", "minute")), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft(everyDraft("1e2", "minute")), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft(everyDraft("9007199254740992", "second")), { error: "invalid_rule" });
  assert.deepStrictEqual(scheduleChangeFromDraft(everyDraft("1", "second")), { error: "frequency_too_high" });
  assert.deepStrictEqual(scheduleChangeFromDraft(everyDraft("2", "hour")), {
    change: { kind: "every", every_seconds: 7_200 },
  });

  // 界面用的统一入口：合法返回 undefined，非法给出与提交同名的错误码。
  assert.strictEqual(
    scheduleTimingIssue({ ...scheduleDraft(item({ kind: "daily", time: "09:00:00.000", timeZone: "UTC" })) }),
    undefined,
  );
  assert.deepStrictEqual(
    scheduleTimingIssue({ ...scheduleCreateDraft().timing, repeat: "rrule", rrule: "RRULE:FREQ=DAILY" }),
    { error: "invalid_rule" },
  );
  assert.deepStrictEqual(scheduleTimingIssue(cronDraft("0 9 * * 1-", "UTC")), {
    error: "invalid_rule",
    field: "dayOfWeek",
  });
  // 编辑时传比较基线：时间组没改就不重新校验已存规则（官方 changes.timing 短路）。
  const badStored = item({ kind: "rrule", rrule: "RRULE:FREQ=DAILY", scheduledAt: "2026-11-07T01:00:00.000Z" });
  assert.strictEqual(
    scheduleTimingIssue(scheduleDraft(badStored), badStored),
    undefined,
    "未触碰的坏 RRULE 不阻止只改名称的保存",
  );
  assert.deepStrictEqual(
    scheduleTimingIssue({ ...scheduleDraft(badStored), rrule: "RRULE:FREQ=WEEKLY" }, badStored),
    { error: "invalid_rule" },
    "真正改了规则才校验",
  );
}
console.log("schedule: 一次性 / daily / weekly / cron 的日历、时区与 DST 边界 ✓");


// ---------- 8. 时区清单：系统时区在最前，存的别名不许丢 ----------
{
  const system = deviceZone();
  const choices = zoneChoices("Pacific/Kiritimati", system);
  assert.strictEqual(choices[0], system, "系统时区排最前（编辑面板的第一个选项就是「本机时区」）");
  assert.ok(choices.includes("UTC"), "UTC 一定在清单里");
  assert.ok(choices.includes("Pacific/Kiritimati"), "存下来的时区始终在清单里（否则一次编辑就把用户的时区改掉）");
  assert.ok(choices.filter((zone) => zone === "UTC").length === 1, "清单去重");
  assert.strictEqual(new Set(choices).size, choices.length);
}
console.log("schedule: 时区清单 ✓");

// ---------- 9. 绝对时间文本：跨年才带年份；显式时区只给执行记录 ----------
{
  // 同一时刻 UTC 仍是旧年，东京已是新年。目标和「现在」须在同一时区比较。
  using clock = mock.timers;
  clock.enable({ apis: ["Date"], now: Date.parse("2026-12-31T16:30:00Z") });
  const target = "2027-01-01T02:00:00.000Z";
  assert.strictEqual(formatScheduleStamp(target, "en", "UTC"), "Jan 1, 2027, 02:00", "跨年带年份");
  assert.strictEqual(formatScheduleStamp(target, "en", "Asia/Tokyo"), "Jan 1, 11:00", "同年省略年份");
  assert.strictEqual(formatScheduleStamp("bogus", "en"), "bogus", "读不出的时刻原样返回");

  // 不传时区 = 读者设备时区（列表 / 详情的“下次运行”，官方 formatScheduleAbsolute 口径）。
  const deviceAt = Date.UTC(new Date().getFullYear(), 9, 15, 2, 0, 0);
  assert.strictEqual(
    formatScheduleStamp(new Date(deviceAt).toISOString(), "en"),
    new Intl.DateTimeFormat("en", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(deviceAt),
    "不传时区时按设备时区读（不能把规则时区的钟点当成读者钟点）",
  );
}
console.log("schedule: 绝对时间文本 ✓");

// ---------- 10. 接线与样式：宿主回帧、整份目录、界面只交 id、两段式删除、分区渲染 ----------
{
  const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), "utf8");

  const controller = read("src", "dsh", "controller.ts");
  assert.ok(
    /const entries = scheduleEntriesFromCatalog\(value\);/.test(controller) &&
      /scope\.schedules = entries\.map\(\(entry\) => entry\.item\);/.test(controller),
    "宿主缓存全量目录，投影与操作按当前范围检查，不裁剪原始基准",
  );
  assert.ok(
    /scope\.schedulesStatus = "unsupported"/.test(controller) && /endpointAbsent\(error\)/.test(controller),
    "端点不存在要单独判定（能力缺失 ≠ 这次没拿到）",
  );
  assert.ok(
    /frame\.event === SCHEDULE_CHANGED_EVENT/.test(controller),
    "收到 schedule/changed 广播要重读已读过的会话（掉线期间的广播没有重放）",
  );
  assert.ok(
    /scope\.schedulesWanted = true;\s*\n\s*void this\.loadSchedules\(scope, true\);/.test(controller),
    "会话域建起来就静默预取一次：抽屉入口的指示灯要在没打开过面板的会话上也亮得起来",
  );
  assert.ok(
    /else if \(!silent\) \{\s*\n\s*scope\.schedulesStatus = "error";/.test(controller),
    "后台刷新失败要保留上次结果（一次抖动不许把「已读到」改写成「读取失败」）",
  );
  assert.ok(
    /const value = await client\.scheduleDelete\(item\.sessionId, message\.id, revision\)/.test(controller),
    "删除请求要带原始会话绑定（界面只给 id）；新代另带比较基准",
  );
  assert.ok(
    /const expected = scope\.scheduleExpected\.get\(message\.id\)/.test(controller) &&
      /client\.scheduleUpdate\(\s*item\.sessionId,\s*message\.id,\s*expected,\s*message\.change,/.test(controller),
    "旧代更新用读取时留下的原文当比较基准",
  );
  assert.ok(
    /schedules\/result/.test(controller) && /schedules\/history/.test(controller) && /schedules\/limits/.test(controller),
    "宿主每条路都要回帧——界面「正在保存 / 正在读取」只认它们收场",
  );

  const client = read("src", "dsh", "client.ts");
  for (const method of ["scheduleCatalog", "scheduleHistory", "scheduleUpdate", "scheduleDelete", "scheduleCreate", "scheduleRun", "scheduleDeliveryLimits", "scheduleEditPatch"]) {
    assert.ok(new RegExp(`\\n  ${method}\\(`).test(client), `客户端要封装 ${method}`);
  }
  assert.ok(
    /METHODS\.scheduleCatalog/.test(client) &&
      /METHODS\.scheduleHistory/.test(client) &&
      /METHODS\.scheduleUpdate/.test(client) &&
      /METHODS\.scheduleDelete/.test(client) &&
      /METHODS\.scheduleCreate/.test(client) &&
      /METHODS\.scheduleRun/.test(client) &&
      /METHODS\.scheduleDeliveryLimits/.test(client),
    "端点都要走 METHODS 的登记名（不写字面量）",
  );
  assert.ok(
    /request: \{ \.\.\.\(modern \? \{\} : \{ sessionId \}\), id, limit, \.\.\.\(before !== undefined \? \{ before \} : \{\}\) \}/.test(client),
    "执行记录的 limit 必填、before 是排他游标（不给就不带这个字段）",
  );

  const ipc = read("src", "shared", "ipc.ts");
  for (const frame of ['"listSchedules"', '"scheduleHistory"', '"updateSchedule"', '"deleteSchedule"', '"schedules/history"', '"schedules/result"']) {
    assert.ok(ipc.includes(frame), `IPC 协议要登记 ${frame}`);
  }

  const schedules = read("src", "webview", "components", "Schedules.tsx");
  assert.match(
    schedules,
    /if \(schedules\.length === 0\) return;\s*const timer = setInterval\(\(\) => setNow\(Date\.now\(\)\), 1_000\);\s*return \(\) => clearInterval\(timer\);/,
    "非空目录每秒重采样真实时刻，空目录与卸载时清理，不依赖后台任务是否正在运行",
  );
  assert.match(schedules, /now=\{now\}/, "时钟传到行，倒计时与排序同拍更新");
  const createCard = schedules.slice(schedules.indexOf("function ScheduleCreateCard("), schedules.indexOf("export function ScheduleRow("));
  assert.match(
    createCard,
    /if \(result === undefined \|\| !scheduleResultSettles\(pending, result\)\) return;[\s\S]*?if \(result\.op === "create" && result\.ok\) \{\s*setCreated\(true\);\s*onClose\(\);\s*return;\s*\}\s*setFailure\(changeErrorText\(result\.code, texts\)\);/,
    "只在本次创建成功回执后收起；失败保留草稿，旧回执或其它操作不能关闭新建卡",
  );
  assert.ok(
    /post\(\{\s*type: "updateSchedule", id: item\.id, change: built\.change, opId,?\s*\}\)/.test(schedules) ||
      /post\(\{ type: "updateSchedule", id: item\.id, change: built\.change, opId \}\)/.test(schedules),
    "旧代界面只交任务 id 与新的运行时间（expected 由宿主拼）",
  );
  assert.ok(
    /next\.state !== "pending"\) return;[\s\S]{0,400}?post\(\{\s*type: "deleteSchedule",/.test(schedules),
    "删除是两段式：只有第二下确认（pressKill 返回 pending）才真的发请求",
  );
  assert.ok(
    /entry\?\.code !== undefined/.test(schedules) &&
      /entry\.code === "schedule_not_found" \? texts\.scheduleRecordsMissing : texts\.scheduleRecordsCursorLost/.test(schedules) &&
      /entry\.code === "delivery_cursor_not_found" \? " is-error" : ""/.test(schedules) &&
      /entry\?\.code !== undefined[\s\S]{0,600}?texts\.scheduleRecordsRetry/.test(schedules) &&
      /entry\?\.error !== undefined/.test(schedules),
    "「任务不存在」与「这次没拿到」要分开显示；`code` 只保留手动重试，不自动重发",
  );
  const editorState = read("src", "webview", "scheduleEditorState.ts");

  // RRULE / 一次性校验必须消费官方原文副本，不允许另写 Intl 日历 / DST 判断。
  const scheduleRuleSource = read("src", "shared", "scheduleRule.ts");
  assert.match(scheduleRuleSource, /from "\.\.\/vendor\/dsh-util-time\/rrule"/);
  assert.match(scheduleRuleSource, /from "\.\.\/vendor\/dsh-util-time\/instant"/);
  assert.doesNotMatch(scheduleRuleSource, /Intl\.DateTimeFormat/, "不得用 Intl 重写官方 DST 判断");
  assert.match(
    read("src", "vendor", "dsh-util-time", "rrule.ts"),
    /import \* as rrulePackage from 'rrule'/,
    "rrule 的命名空间导入是唯一声明性绑定适配",
  );

  assert.ok(
    /dispatchEditor\(\{ type: "catalog", item \}\)/.test(schedules) &&
      /scheduleEditorStateDirty\(state\) \? state : scheduleEditorState\(action\.item\)/.test(editorState),
    "服务端刷新不许覆盖用户正在编辑的草稿，也不许换掉比较基准（没有未保存修改时才换新值）",
  );
  assert.ok(
    /basicDisabled=\{controls\.basicDisabled\}/.test(schedules) &&
      /disabled=\{controls\.fieldsDisabled \|\| item\.editable === false\}/.test(schedules),
    "读不出规则基准的行只读；旧代基础字段只读但时间仍可改",
  );
  assert.ok(
    /seenDelivery[\s\S]{0,400}?post\(\{ type: "scheduleHistory", id: item\.id, opId \}\)/.test(schedules),
    "又投递过一次要重读最新一页（记录是按需读的，不跟着刷新就会少掉刚发生的那次）",
  );

  const panels = read("src", "webview", "components", "Panels.tsx");
  assert.ok(/<SchedulesSection/.test(panels), "后台任务抽屉里要渲染自动化任务分区");
  assert.ok(/status=\{schedulesStatus\}/.test(panels), "分区要拿到清单的读取状态（三态分开）");
  assert.ok(/sessions=\{sessions\}/.test(panels), "分区要拿到会话列表（目标与目录候选）");

  const app = read("src", "webview", "App.tsx");
  assert.ok(
    /schedules=\{state\.schedules\}[\s\S]{0,600}?sessionId=\{state\.session\?\.id\}/.test(app),
    "App 要把目录、状态、执行记录、结算与会话列表一并交给 JobsPanel",
  );

  const state = read("src", "webview", "state.ts");
  assert.ok(
    /case "schedules\/history":[\s\S]*?const replacing = action\.mode === "replace"/.test(state),
    "replace / append 由宿主的 mode 决定（同一时刻可能两次请求在飞）",
  );
  assert.ok(
    /case "schedules\/result":/.test(state) && /op: action\.op,/.test(state) && /ok: action\.ok,/.test(state),
    "变更结算整对象替换（连着两次失败也要各推进一次）",
  );

  const css = read("src", "webview", "styles", "app.css");
  const block = (selector: string) => {
    const match = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([\\s\\S]*?)\\}`, "u").exec(css);
    assert.ok(match, `app.css 里找不到选择器 ${selector}`);
    return match[1];
  };
  assert.ok(
    /white-space:\s*nowrap/.test(block(".schedule-field > .schedule-field-label")),
    "字段标签不许折行（英文 Time zone 比中文长）",
  );
  assert.ok(/max-height:/.test(block(".schedule-record-prompt")), "记录里的指令限高内滚（长指令不许把面板撑长）");
  assert.ok(/overflow-wrap:\s*anywhere/.test(block(".schedule-record-prompt")), "长 token 也要能断行");
  assert.ok(/nowrap/.test(block(".schedule-btn")), "按钮文案不许折行");
  assert.match(block(".schedule-row-actions"), /flex-wrap:\s*wrap/, "操作条窄屏自动换行");
  assert.match(block(".schedule-btn"), /min-height:/, "操作按钮保留可点击高度");
  assert.match(block(".schedule-btn"), /text-overflow:\s*ellipsis/, "英文长按钮可省略");
  assert.match(block(".schedule-field"), /flex-direction:\s*column/, "表单标签不挤占英文控件宽度");
  for (const status of ["active", "paused"]) {
    assert.match(block(`.schedule-row[data-status="${status}"] .schedule-status`), /color:/, "状态胶囊单独配色");
  }
  assert.match(block(".schedule-confirm-actions"), /flex-wrap:\s*wrap/, "确认区按钮也适应窄侧栏");
}
console.log("schedule: 接线与样式 ✓");

// 不建立网络连接，直接核对新旧客户端请求载荷（包括缺失比较基准的 null）。
{
  const calls: unknown[] = [];
  const client = Object.create(DshClient.prototype) as DshClient;
  client.request = async <T>(method: string, params: unknown): Promise<T> => {
    calls.push({ method, params });
    return undefined as T;
  };
  const timing = { kind: "rrule", rrule: "DTSTART:20261106T090000Z\nRRULE:FREQ=DAILY" };
  const expected = { kind: "every", everySeconds: 300 };
  void client.scheduleHistory("creator", "task", 20, "cursor", true);
  void client.scheduleUpdate("creator", "task", expected, timing, { updatedAt: "revision" });
  void client.scheduleDelete("creator", "task", {});
  void client.scheduleHistory("legacy", "task", 20);
  void client.scheduleUpdate("legacy", "task", expected, timing);
  void client.scheduleDelete("legacy", "task");
  assert.deepEqual(calls, [
    { method: "schedule/history", params: { request: { id: "task", limit: 20, before: "cursor" } } },
    { method: "schedule/edit", params: { request: { id: "task", action: "update", patch: { timing }, expectedUpdatedAt: "revision" } } },
    { method: "schedule/edit", params: { request: { id: "task", action: "delete", expectedUpdatedAt: null } } },
    { method: "schedule/history", params: { request: { sessionId: "legacy", id: "task", limit: 20 } } },
    { method: "schedule/update", params: { request: { sessionId: "legacy", id: "task", expected, change: timing } } },
    { method: "schedule/delete", params: { request: { sessionId: "legacy", id: "task" } } },
  ]);
}

// rc.1 的全局目录、RRULE 与直接返回目录条目的编辑结果。
{
  const rrule = "DTSTART;TZID=Asia/Shanghai:20261106T090000\nRRULE:FREQ=DAILY";
  const current = entry({ kind: "rrule", rrule, sessionId: undefined, target: { kind: "new", create: {} }, involvedSessionIds: ["creator", "editor"], updatedAt: "2026-11-05T00:00:00Z" });
  const parsed = scheduleEntriesFromCatalog([current]);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].item.involvedSessionIds, ["creator", "editor"]);
  assert.equal(parsed[0].item.api, "edit");
  assert.equal(parsed[0].item.updatedAt, current.updatedAt);
  assert.equal(parsed[0].item.editable, true);
  const draft = scheduleDraft(parsed[0].item);
  assert.equal(draft.repeat, "rrule");
  assert.equal(scheduleDraftDiffers(draft, parsed[0].item), false);
  assert.equal(scheduleDraftDiffers({ ...scheduleDraft(item()), repeat: "rrule" }, item()), true);
  assert.deepEqual(scheduleChangeFromDraft({ ...draft, rrule: " " }), { error: "invalid_rule" });
  assert.deepEqual(scheduleChangeFromDraft(draft), { change: { kind: "rrule", rrule } });
  assert.deepEqual(scheduleUpdateOutcome(current), { ok: true, code: undefined });
  assert.deepEqual(scheduleUpdateOutcome({ id: "x", code: "schedule_conflict" }), { ok: false, code: "schedule_conflict" });
  assert.equal(scheduleEntriesFromCatalog([{ ...current, involvedSessionIds: ["creator", 12] }]).length, 0);
  assert.deepEqual(scheduleEntriesFromCatalog([{ ...current, involvedSessionIds: [] }])[0].item.involvedSessionIds, []);
}


// ---------- 11. 文案登记：条目齐全，且一律走词典 ----------
{
  const messages = readFileSync(join(process.cwd(), "src", "webview", "messages.ts"), "utf8");
  const keys = messages.match(/^\s{2}(schedule[A-Za-z0-9]+):/gm) ?? [];
  assert.ok(keys.length >= 60, `自动化任务的文案条目太少（${keys.length}）——是不是漏登记了`);
  // 关键条目必须在（少了任何一条，界面上就会出现原始 key 或英文兜底）
  for (const key of ["scheduleSection", "scheduleEmpty", "scheduleUnsupported", "scheduleSave", "scheduleDeleteConfirmAction", "scheduleRecordsMore"]) {
    assert.ok(keys.some((line) => line.trim().startsWith(`${key}:`)), `消息表缺 ${key}`);
  }
  // 组件里不许出现写死的中文文案（一律走 texts，见根 AGENTS 的中英双语约定）
  const schedules = readFileSync(join(process.cwd(), "src", "webview", "components", "Schedules.tsx"), "utf8");
  const hardcoded = schedules
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .filter((line) => /["'>][^"'<>]*[\u4e00-\u9fa5][^"'<>]*["'<]/.test(line));
  assert.deepStrictEqual(hardcoded, [], "组件里不许写死中文文案（一律走 texts）");
}
console.log("schedule: 文案登记 ✓");

console.log("\nschedule: all assertions passed");
