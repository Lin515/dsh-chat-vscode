/**
 * 离线断言：周期探测 / 重试每拍重复得出同一结论时，状态日志只写一次；
 * 结论变化、恢复后再次出现或显式清空后才重新写。
 */
import assert from "node:assert";
import { StateLog } from "../src/dsh/stateLog";

const lines: string[] = [];
const log = new StateLog((line) => lines.push(line));

assert.strictEqual(log.report("k", "first"), true, "首次出现要写");
assert.strictEqual(log.report("k", "first"), false, "同一状态重复出现不写");
assert.strictEqual(log.report("k", "second"), true, "状态变化要写");
assert.strictEqual(log.report("other", "first"), true, "不同键互不影响");
assert.deepStrictEqual(lines, ["first", "second", "first"]);

assert.strictEqual(log.report("cycle", "A"), true, "循环首次出现要写");
assert.strictEqual(log.report("cycle", "B"), true, "循环状态变化要写");
assert.strictEqual(log.report("cycle", "A"), true, "A→B→A 回到旧文案也要写");
assert.deepStrictEqual(lines, ["first", "second", "first", "A", "B", "A"]);

log.clear("k");
assert.strictEqual(log.report("k", "second"), true, "恢复后再次出现要重新写");
assert.strictEqual(log.report("other", "first"), false, "只清指定键");

log.reset();
assert.strictEqual(log.report("k", "second"), true, "整体清空后要重新写");
console.log("stateLog: 状态变化日志去重通过 ✓");
