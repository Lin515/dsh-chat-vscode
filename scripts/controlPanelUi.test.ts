/**
 * 控制面板界面的离线回归（`src/controlPanelUi/`）。
 *
 * 三部分：
 * 1. 独立 jsdom realm 里挂载生产 `App`，用真实宿主生成的 `ControlPanelViewState` 帧驱动：
 *    保存 / 失败重试、草稿保留、聚焦诊断、复制反馈、页首日志、按钮标签与中英文；
 * 2. `test/preview/control-panel-frames.json` 必须与真实宿主 `buildControlPanelViewState`
 *    生成结果逐字一致，预览页只回放该产物；
 * 3. 响应式断点（容器查询：<560 单列、>=560 两列、>=860 三列）与预览入口静态接线。
 *
 * 不连接真实 DSH、不证明真实浏览器布局；真实浏览器验收由预览页完成。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import {
  buildPreviewControlPanelFrames,
  renderPreviewControlPanelFrames,
} from "./previewControlPanelFrames";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");

const root = process.cwd();
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");

// ---------- 1. 预览夹具必须来自真实宿主组装函数 ----------
const fixtureText = read("test", "preview", "control-panel-frames.json");
const rebuilt = buildPreviewControlPanelFrames();
assert.strictEqual(
  fixtureText,
  renderPreviewControlPanelFrames(rebuilt),
  "预览夹具与真实宿主 buildControlPanelViewState 产物不一致；重跑 node build/preview-control-panel-frames.mjs",
);
assert.strictEqual(rebuilt.source, "buildControlPanelViewState");
assert.strictEqual(rebuilt.generatedBy, "scripts/previewControlPanelFramesCli.ts");
for (const name of [
  "internal-connected",
  "internal-connected-external-available",
  "pending-command",
  "external-occupied",
  "external-checking",
  "external-needs-auth",
  "external-pending-url",
  "external-pending-tls",
  "desktop-connected",
  "desktop-pending-exe",
  "remote-external",
  "unconfigured",
] as const) {
  assert.ok(rebuilt.scenarios.includes(name), `夹具应有场景 ${name}`);
  for (const language of ["zh", "en"] as const) {
    const state = rebuilt.states[name]?.[language];
    assert.ok(state, `夹具应有 ${name}/${language}`);
    assert.strictEqual(state!.language, language, `${name}/${language} 的语言字段来自真实宿主`);
  }
}
{
  const available = rebuilt.states["internal-connected-external-available"]!.zh;
  assert.strictEqual(available.live.connection, "connected");
  assert.strictEqual(available.live.target, "internal");
  assert.strictEqual(available.capabilities.externalState, "available");
  const pending = rebuilt.states["pending-command"]!.zh;
  assert.strictEqual(pending.pending.command, true);
  assert.strictEqual(pending.capabilities.internalControlled, true);
  assert.strictEqual(rebuilt.states["external-occupied"]!.zh.capabilities.externalState, "occupied");
  const remote = rebuilt.states["remote-external"]!.zh;
  assert.strictEqual(remote.capabilities.remote, true);
  assert.strictEqual(rebuilt.states["external-needs-auth"]!.zh.capabilities.externalState, "needsAuth");
}
assert.ok(!/accessToken|refreshToken|password|authorization/i.test(fixtureText), "夹具不得包含访问令牌或凭据字段");

// ---------- 2. 响应式与预览页静态接线 ----------
{
  const css = read("src", "controlPanelUi", "controlPanel.css");
  const cards = /\.cp-cards\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(/grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(cards), "默认单列");
  const twoStart = css.indexOf("@container control-panel (min-width: 560px)");
  const threeStart = css.indexOf("@container control-panel (min-width: 860px)");
  assert.ok(twoStart >= 0 && threeStart > twoStart, "两列过渡在 560px，三列在 860px，且顺序正确");
  const twoBlock = css.slice(twoStart, threeStart);
  const threeBlock = css.slice(threeStart);
  assert.ok(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(twoBlock), "中间宽度两列");
  assert.ok(/grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(threeBlock), "宽屏三列");
  assert.ok(/container-type:\s*inline-size/.test(css), "断点按面板容器而非视口");

  const preview = read("test", "controlPanel.html");
  assert.ok(preview.includes("../dist/controlPanel.js"), "预览页加载生产面板脚本");
  assert.ok(preview.includes("../dist/controlPanel.css"), "预览页加载生产面板样式");
  assert.ok(preview.includes("preview/control-panel-frames.json"), "预览页读取真实宿主夹具");
  assert.ok(preview.includes("controlPanelPost") && preview.includes("data-locale") && preview.includes("data-width"), "预览页可切换语言 / 窄屏");
  assert.ok(preview.includes("preview-focus") && preview.includes("URLSearchParams"), "预览页支持聚焦诊断与地址参数");
  assert.ok(!preview.includes("acquireVsCodeApi"), "预览页不伪造 VS Code API，走离线宿主回放");
}

// ---------- 3. 生产组件在独立 jsdom 里跑真实交互 ----------
const bundled = await build({
  absWorkingDir: root,
  entryPoints: [join(root, "test", "controlPanelUiBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "ControlPanelUiBrowser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://control-panel.test.invalid/",
  runScripts: "outside-only",
});
try {
  const result = (await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nControlPanelUiBrowser.run()`,
  )) as { checks: number };
  assert.ok(result.checks > 30, `界面交互断言数量应覆盖主要行为，实际 ${result.checks}`);
  console.log(`controlPanelUi: 控制面板界面 ${result.checks} 项断言通过（保存 / 聚焦 / 草稿 / 令牌 / 按钮标签 / 页首日志 / 中英文）`);
} finally {
  dom.window.close();
}

console.log("controlPanelUi: 真实宿主夹具、响应式断点与预览入口接线通过");
