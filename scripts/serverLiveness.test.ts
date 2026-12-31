/** 离线断言：服务回应的连续拍数、重叠体检与真实客户端的帧通知。 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { DshClient } from "../src/dsh/client";
import { ServerLiveness, UNRESPONSIVE_AFTER_MISSES } from "../src/dsh/serverLiveness";

const changes: boolean[] = [];
const liveness = new ServerLiveness((value) => changes.push(value));
function miss(count: number): void {
  for (let i = 0; i < count; i++) liveness.beginProbe()(false);
}

miss(UNRESPONSIVE_AFTER_MISSES - 1);
assert.equal(liveness.unresponsive, false);
miss(2);
assert.equal(liveness.unresponsive, true);
assert.deepEqual(changes, [true], "达到阈值后不重复提示");
liveness.beginProbe()(true);
assert.deepEqual(changes, [true, false], "一次 HTTP 应答立即撤掉提示");

const overlapping = Array.from({ length: UNRESPONSIVE_AFTER_MISSES }, () => liveness.beginProbe());
for (const finish of overlapping) finish(false);
miss(UNRESPONSIVE_AFTER_MISSES - 2);
assert.equal(liveness.unresponsive, false, "重叠失败只计一拍");
miss(1);
assert.equal(liveness.unresponsive, true);

const late = liveness.beginProbe();
liveness.beginProbe()(true);
late(false);
miss(UNRESPONSIVE_AFTER_MISSES - 1);
assert.equal(liveness.unresponsive, false, "早于最近一次回应发起的失败不入账");

// 驱动真实客户端的 socket 监听器，避免用未来时间戳模拟持续活动。
const client = new DshClient("http://127.0.0.1", undefined, () => undefined);
const inner = client as unknown as { ws: EventEmitter; attachSocket(ws: EventEmitter): void };
const socket = Object.assign(new EventEmitter(), { close() {} });
inner.ws = socket;
inner.attachSocket(socket);
client.onDidReceiveFrame(() => liveness.respond());
const inFlight = liveness.beginProbe();
socket.emit("ping");
inFlight(false);
miss(UNRESPONSIVE_AFTER_MISSES - 1);
assert.equal(liveness.unresponsive, false, "Ping 撤销在途失败并重新计数");
miss(1);
socket.emit("message", JSON.stringify({ type: "end", streamId: "closed" }));
assert.equal(liveness.unresponsive, false, "数据帧立即撤掉提示，即使对应流已经结束");
client.dispose();
miss(UNRESPONSIVE_AFTER_MISSES);
socket.emit("ping");
socket.emit("message", "{}");
assert.equal(liveness.unresponsive, true, "旧 socket 的迟到事件不证明新连接有回应");
console.log("serverLiveness: 连续拍数、重叠探测、Ping 与数据帧恢复 ✓");
