/** 真 ScheduleEditor + 官方时间选择器的离线 DOM 回归，不启动浏览器、DSH 或服务器。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mock } from "node:test";
import { schedulePickerPlacement } from "../src/webview/schedulePickerSurface";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");

assert.deepEqual(schedulePickerPlacement({ left: 20, top: 30, bottom: 60 }, { width: 246, height: 198 }, 320, 400),
  { left: 20, top: 64 }, "空间足够时贴着触发器下缘");
assert.deepEqual(schedulePickerPlacement({ left: 210, top: 300, bottom: 330 }, { width: 246, height: 198 }, 320, 360),
  { left: 68, top: 98 }, "贴右下边时向上翻并保留横向视口边距");
assert.deepEqual(schedulePickerPlacement({ left: 60, top: 40, bottom: 70 }, { width: 148, height: 88 }, 160, 100),
  { left: 6, top: 6 }, "微视口上下都不够时仍完整在窗内");
assert.deepEqual(schedulePickerPlacement({ left: 210, top: 300, bottom: 330 }, { width: 246, height: 198 }, 320, 360, 1.5),
  { left: 65, top: 96 }, "缩放后的安全边距和锚点间距使用同一倍率");

const css = readFileSync("src/webview/styles/app.css", "utf8");
assert.match(css, /\.schedule-picker-panel\s*\{[^}]*max-width: calc\(100vw - 12 \* var\(--dp\)\)[^}]*max-height: calc\(100dvh - 12 \* var\(--dp\)\)[^}]*overflow: auto/);
assert.match(css, /\.schedule-calendar-day\.is-selected,\s*\.schedule-clock-option\.is-selected\s*\{[^}]*--vscode-menu-selectionBackground[^}]*--vscode-menu-selectionForeground/);
assert.match(css, /\.schedule-calendar-day:focus-visible,\s*\.schedule-clock-option:focus-visible,\s*\.schedule-clock-done:focus-visible\s*\{[^}]*--border-focus/);

const browser = await build({
  entryPoints: ["scripts/schedulePickerBrowser.tsx"],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "SchedulePickerChecks",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://schedule-picker.test.invalid/",
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
try {
  // jsdom 有独立的 Date。固定在 UTC 年末、基里蒂马蒂元旦，保留真实动画帧。
  using clock = mock.timers;
  clock.enable({ apis: ["Date"], now: Date.parse("2026-12-31T10:15:00Z") });
  dom.window.Date = Date;
  assert.equal(new dom.window.Date().toISOString(), "2026-12-31T10:15:00.000Z");
  // jsdom 不布局；交互断言使用实际组件，几何断言使用明确的 DOMRect，不冒充真机验收。
  await dom.window.eval(`${browser.outputFiles[0]!.text}\nSchedulePickerChecks.run()`);
} finally {
  dom.window.close();
}
console.log("schedulePicker: 日期、秒级时钟、既有规则校验、焦点、独立滚动和定位回归通过");
