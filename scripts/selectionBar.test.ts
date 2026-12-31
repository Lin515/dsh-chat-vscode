/**
 * 选中正文后的横排小条（Claude Code 样式）：落点、选区比较、右键去向与挂载条件。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { openSelectionBar, placeSelectionBar, sameRange, setSelectionBarOpener } from "../src/webview/selectionBar";

const view = { left: 0, right: 400, top: 50, bottom: 600 };
const size = { width: 100, height: 30 };
const at = (top: number, bottom: number) => ({ left: 40, right: 300, top, bottom });

// 上方优先，横向以鼠标居中
assert.deepStrictEqual(placeSelectionBar(at(200, 220), 200, size, view, 6), { x: 150, y: 164 });
// 上方放不下才到下方
assert.deepStrictEqual(placeSelectionBar(at(60, 80), 200, size, view, 6), { x: 150, y: 86 });
// 选区比可视区还高：贴上沿，不出界
assert.deepStrictEqual(placeSelectionBar(at(-100, 900), 200, size, view, 6), { x: 150, y: 56 });
// 贴边时推回正文区里
assert.strictEqual(placeSelectionBar(at(200, 220), 2, size, view, 6)?.x, 6);
assert.strictEqual(placeSelectionBar(at(200, 220), 398, size, view, 6)?.x, 294);
// 选区滚出正文区：不显示
assert.strictEqual(placeSelectionBar(at(10, 40), 200, size, view, 6), undefined);
assert.strictEqual(placeSelectionBar(at(610, 640), 200, size, view, 6), undefined);
console.log("selectionBar: 落点 ✓");

const node = {} as Node;
const range = (startOffset: number, endOffset: number) => ({ startContainer: node, startOffset, endContainer: node, endOffset });
assert.strictEqual(sameRange(range(1, 5), range(1, 5)), true);
assert.strictEqual(sameRange(range(1, 5), range(1, 6)), false);
assert.strictEqual(sameRange(undefined, undefined), false, "没有选区不算相同");
console.log("selectionBar: 选区比较 ✓");

// 没挂载（默认样式）：右键照旧走竖排菜单；挂载后改开小条
assert.strictEqual(openSelectionBar(10), false);
const opened: number[] = [];
setSelectionBarOpener((x) => opened.push(x));
assert.strictEqual(openSelectionBar(10), true);
setSelectionBarOpener(undefined);
assert.strictEqual(openSelectionBar(20), false);
assert.deepStrictEqual(opened, [10]);

const app = readFileSync("src/webview/App.tsx", "utf8");
assert.match(app, /interfaceStyle === "claude-code" \? \(\s*<SelectionBarLayer/, "只在 Claude Code 样式挂载");
const bar = readFileSync("src/webview/components/SelectionBar.tsx", "utf8");
assert.ok(bar.indexOf("{texts.quoteSelection}") < bar.indexOf("{texts.copy}"), "引用在前");
console.log("selectionBar: 右键去向与挂载条件 ✓");

console.log("\nselectionBar: all assertions passed");
