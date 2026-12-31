/**
 * 离线断言：「连着，但服务不回应」的记账（`src/dsh/serverLiveness.ts` 的纯状态机）。
 *
 * 心跳怎么喂它、连接条怎么显示，分别在 `connectionAttempts` / `autoConnectOnce` 与
 * `connectView` 里驱动真实代码断言；这里只钉住「什么时候才算无响应」。
 *
 * 运行：npm test
 */
import { ServerLiveness, UNRESPONSIVE_AFTER_MISSES } from "../src/dsh/serverLiveness";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
}

const BEAT = 5_000;

/** 从 `from` 起按心跳节拍连续记 `count` 拍没有回应，返回每拍的「是否变化」。 */
function miss(liveness: ServerLiveness, subject: object, count: number, from = 0): boolean[] {
  return Array.from({ length: count }, (_, index) => liveness.record(subject, from + index * BEAT, false, from + index * BEAT + 2_000));
}

console.log("serverLiveness: 连续多拍没有回应才算服务无响应");

{
  const liveness = new ServerLiveness();
  const client = {};
  const changes = miss(liveness, client, UNRESPONSIVE_AFTER_MISSES - 1);
  check("没到拍数不提示", !liveness.unresponsive && changes.every((changed) => !changed));
  const at = (UNRESPONSIVE_AFTER_MISSES - 1) * BEAT;
  check("到了拍数才提示，并且只在这一拍报告变化", liveness.record(client, at, false, at + 2_000) && liveness.unresponsive);
  check("继续没有回应：保持提示，不重复报告变化", !liveness.record(client, at + BEAT, false, at + BEAT + 2_000) && liveness.unresponsive);
  check("一次回应立即撤掉提示", liveness.record(client, at + 2 * BEAT, true, at + 2 * BEAT + 5) && !liveness.unresponsive);
  miss(liveness, client, UNRESPONSIVE_AFTER_MISSES - 1, at + 3 * BEAT);
  check("恢复之后从头计，不沿用旧的拍数", !liveness.unresponsive);
}

{
  const liveness = new ServerLiveness();
  const client = {};
  miss(liveness, client, UNRESPONSIVE_AFTER_MISSES - 1);
  const wake = 8 * 3_600_000;
  check(
    "电脑睡了八小时：唤醒后第一拍有回应就清账，不因空白时长提示",
    !liveness.record(client, wake, true, wake + 5) && !liveness.unresponsive,
  );
}

{
  const liveness = new ServerLiveness();
  const client = {};
  for (let index = 0; index < UNRESPONSIVE_AFTER_MISSES * 2; index += 1) liveness.record(client, 0, false, 2_000 + index);
  check("同一时段发起的重叠体检只算一拍", !liveness.unresponsive);
}

{
  const liveness = new ServerLiveness();
  const client = {};
  liveness.record(client, BEAT, true, BEAT + 5);
  liveness.record(client, 0, false, BEAT + 1_000);
  miss(liveness, client, UNRESPONSIVE_AFTER_MISSES - 1, 2 * BEAT);
  check("早于最近一次回应发起、却更晚才失败的体检不入账", !liveness.unresponsive);
}

{
  const liveness = new ServerLiveness();
  miss(liveness, {}, UNRESPONSIVE_AFTER_MISSES);
  check("前置：旧连接已无响应", liveness.unresponsive);
  check("换了连接：提示随旧连接一起撤掉", liveness.record({}, 60_000, false, 62_000) && !liveness.unresponsive);
  const client = {};
  miss(liveness, client, UNRESPONSIVE_AFTER_MISSES, 70_000);
  liveness.reset();
  check("清账后不再提示", !liveness.unresponsive);
}

if (failures > 0) {
  console.error(`\n✗ 服务无响应的判定：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log("\n✓ 服务无响应的判定全通过");
}
