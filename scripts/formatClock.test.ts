/**
 * 时刻写法：轮尾时间、会话列表、任务行共用 `formatClock`，按离「现在」的远近分级。
 *
 * 用户 2026-11-02 口径：当日只有 `hh:mm`；不是当日要给 `mm-dd hh:mm`；不是当年要给
 * `yyyy-mm-dd hh:mm`。基准时间由参数注入，断言不依赖跑测试时的系统日期。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { formatClock, formatCompactDuration, formatFullClock } from "../src/webview/components/primitives";
import { dictionaryFor } from "../src/webview/texts";

const now = new Date(2026, 10, 2, 20, 42); // 2026-11-02 20:42 本地时间

assert.strictEqual(formatClock(new Date(2026, 10, 2, 9, 5).getTime(), now), "09:05", "当日只给时刻");
assert.strictEqual(
  formatClock(new Date(2026, 10, 2, 23, 59).getTime(), now),
  "23:59",
  "当日跨过零点前的同一日仍是只有时刻",
);
assert.strictEqual(
  formatClock(new Date(2026, 9, 31, 8, 7).getTime(), now),
  "10-31 08:07",
  "同年不同日给月日与时刻，且月日补零",
);
assert.strictEqual(
  formatClock(new Date(2026, 0, 5, 0, 0).getTime(), now),
  "01-05 00:00",
  "年内较早的日期同样补零",
);
assert.strictEqual(
  formatClock(new Date(2025, 11, 31, 23, 30).getTime(), now),
  "2025-12-31 23:30",
  "跨年给完整年月日与时刻",
);
assert.strictEqual(
  formatClock(new Date(2025, 0, 1, 0, 0).getTime(), now),
  "2025-01-01 00:00",
  "跨年的个位数月日也补零",
);

// 同一日但年份不同不可能发生；这里固定「跨年判定优先于月日」：同月同日不同年仍给完整年月日。
assert.strictEqual(
  formatClock(new Date(2024, 10, 2, 20, 42).getTime(), now),
  "2024-11-02 20:42",
  "同月同日不同年按跨年处理",
);

// 完整时刻：始终带星期、两位年份与秒，各段补零；星期按界面语言。
assert.strictEqual(
  formatFullClock(new Date(2026, 11, 31, 20, 17, 9).getTime(), dictionaryFor("zh")),
  "周四 26/12/31 20:17:09",
);
assert.strictEqual(
  formatFullClock(new Date(2027, 0, 3, 8, 5, 0).getTime(), dictionaryFor("zh")),
  "周日 27/01/03 08:05:00",
  "周日对应词典的第 7 项，个位数补零",
);
assert.strictEqual(
  formatFullClock(new Date(2026, 11, 31, 20, 17, 9).getTime(), dictionaryFor("en")),
  "Thu 26/12/31 20:17:09",
);
console.log("formatClock: 完整时刻（星期 / 日期 / 秒，中英） ✓");

// 轮尾小结：时刻 + 用时 + 速度，缺项不留空标点。
{
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  const at = new Date(2026, 11, 31, 22, 26, 45).getTime();
  assert.strictEqual(formatCompactDuration(454_000), "7m34s");
  assert.strictEqual(formatCompactDuration(300), "1s", "不足一秒算一秒");
  assert.strictEqual(formatCompactDuration(59_600), "1m0s", "先取整再分段，不出现 60s");
  assert.strictEqual(formatCompactDuration(3_723_000), "1h2m3s");
  assert.strictEqual(
    zh.turnSummary(formatFullClock(at, zh), "7m34s", zh.tokensPerSecond("71")),
    "周四 26/12/31 22:26:45，用时：7m34s · 71 tok/s",
  );
  assert.strictEqual(
    en.turnSummary(formatFullClock(at, en), "7m34s", en.tokensPerSecond("71")),
    "Thu 26/12/31 22:26:45, took 7m34s · 71 tok/s",
  );
  assert.strictEqual(zh.turnSummary("周四", "7m34s", ""), "周四，用时：7m34s", "没有速度就不写");
  assert.strictEqual(zh.turnSummary("周四", "", ""), "周四", "没有计时只留时刻");
}
console.log("formatClock: 轮尾小结 ✓");
