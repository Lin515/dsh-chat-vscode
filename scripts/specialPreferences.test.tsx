/**
 * 特殊配置（工具栏保留优先级 + 文件打开方式）的界面回归。
 *
 * jsdom 先建立，再把生产组件打成独立 IIFE 放进该 realm 里加载；不连接 DSH、不写设置。
 * 覆盖：双页签切换与键盘、各自重置、顶部单击打开本机原件开关、文件类型的三种状态、
 * 可用 / 不支持方式、增删 / 加回、无效与重复输入、宿主回帧权威、新增行滚入可见区、
 * 英文文案与窄栏样式。
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");
const bundled = await build({
  absWorkingDir: process.cwd(),
  entryPoints: [join(process.cwd(), "scripts", "specialPreferencesBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "SpecialPreferencesBrowser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://special-preferences.test.invalid/",
  runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    // jsdom 不提供浏览器顶层模态行为，只补开合；焦点与布局另在预览中验证。
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    globalThis.__specialPreferenceFrames = [];
    globalThis.__specialPreferenceScrolled = [];
    HTMLElement.prototype.scrollIntoView = function () {
      __specialPreferenceScrolled.push(this.getAttribute("data-file-extension"));
    };
    globalThis.acquireVsCodeApi = () => ({
      postMessage(frame) { __specialPreferenceFrames.push(frame); },
      setState() {},
    });
  `);
  const result = (await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nSpecialPreferencesBrowser.run()`,
  )) as { checks: number };
  console.log(`specialPreferences: 双页签 / 文件类型编辑界面 ${result.checks} 项断言 ✓`);
} finally {
  dom.window.close();
}

// jsdom 之后再加载状态归约模块：验证宿主文件偏好的镜像与不丢字段。
{
  const { initialState, reducer } = await import("../src/webview/state");
  const { DEFAULT_FILE_OPEN_PREFERENCE, FILE_OPEN_EXTENSIONS } = await import("../src/shared/fileOpen");
  const preference = {
    extensions: [".md"],
    choices: { ".md": "vscode" as const },
    available: ["vscode" as const],
    openRealFileOnClick: true,
  };
  if (initialState.fileOpenPreference !== DEFAULT_FILE_OPEN_PREFERENCE) {
    throw new Error("初始 fileOpenPreference 应为 DEFAULT_FILE_OPEN_PREFERENCE");
  }
  if (
    initialState.fileOpenPreference.extensions !== FILE_OPEN_EXTENSIONS ||
    initialState.fileOpenPreference.extensions.length !== 22 ||
    initialState.fileOpenPreference.available.join(",") !== "vscode,vscodeReal" ||
    initialState.fileOpenPreference.openRealFileOnClick !== false
  ) {
    throw new Error("初始文件打开偏好应为默认 22 项 + vscode / vscodeReal 占位 + 单击开关关闭");
  }
  const applied = reducer(initialState, { type: "fileOpen/preference", preference });
  if (applied.fileOpenPreference !== preference) throw new Error("reducer 应原样镜像宿主下发的 fileOpen/preference");
  if (applied.toolbarPreference !== initialState.toolbarPreference) throw new Error("文件偏好帧不得改动工具栏偏好");
  const snapshot = reducer(applied, { type: "state", state: {} as never });
  if (snapshot.fileOpenPreference !== preference) throw new Error("会话快照不得覆盖文件打开偏好");
  const toolbarFrame = reducer(applied, {
    type: "toolbar/preference",
    preference: initialState.toolbarPreference,
  });
  if (toolbarFrame.fileOpenPreference !== preference) throw new Error("工具栏偏好帧不得改动文件打开偏好");
  console.log("specialPreferences: fileOpen/preference 状态镜像与会话快照保留 ✓");
}

// 样式：新增的页签 / 行控件必须能换行与省略，窄侧栏不撑破。
{
  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "app.css"), "utf8").replace(/\r\n/g, "\n");
  const rule = (selector: string): string => {
    const lines = css.split("\n");
    const index = lines.findIndex((line) => line === selector || line.startsWith(selector + ",") || line.startsWith(selector + " {"));
    if (index < 0) throw new Error("app.css 找不到规则 " + selector);
    const start = lines.slice(0, index).join("\n").length + (index === 0 ? 0 : 1);
    const open = css.indexOf("{", start);
    const close = css.indexOf("}", open);
    return css.slice(open + 1, close);
  };
  const expect = (selector: string, declarations: readonly string[]): void => {
    const body = rule(selector);
    for (const declaration of declarations) {
      if (!body.includes(declaration)) throw new Error(`${selector} 缺少 ${declaration}`);
    }
  };
  expect(".special-preferences-tabs", ["flex-wrap: wrap"]);
  expect(".special-preferences-tab", [
    "min-width: 0", "max-width: 100%", "white-space: nowrap", "overflow: hidden", "text-overflow: ellipsis",
  ]);
  expect(".special-preferences-panel", ["min-height: 0", "flex: 1 1 auto"]);
  expect(".special-preferences-panel[hidden]", ["display: none"]);
  expect(".toolbar-preferences-body", ["flex: 1 1 auto", "min-height: 0", "overflow: auto"]);
  expect(".file-preferences-opening", ["min-width: 0", "padding-bottom", "border-bottom"]);
  expect(".toolbar-preferences-body .file-preferences-opening", ["margin-top: 0"]);
  expect(".file-preferences-opening-label", [
    "display: flex", "align-items: center", "min-width: 0", "flex-wrap: nowrap",
  ]);
  expect(".file-preferences-opening-label input", [
    "flex: 0 0 auto", "margin: 0", "accent-color: var(--primary)",
  ]);
  expect(".file-preferences-opening-label span", ["min-width: 0", "overflow-wrap: anywhere"]);
  expect(".toolbar-preferences-body .file-preferences-opening-description", [
    "overflow-wrap: anywhere", "font-size: var(--font-size-xs)",
  ]);
  expect(".toolbar-preferences-body .file-preferences-intro", ["margin-top"]);
  expect(".file-preferences-add", ["flex-wrap: wrap"]);
  expect(".file-preferences-input", ["min-width: 0", "max-width: 100%"]);
  expect(".file-preferences-filter", ["min-width: 0", "max-width: 100%"]);
  if (!css.includes(".file-preferences-input,\n.file-preferences-filter {")) {
    throw new Error("筛选框应与添加输入框共用基础样式");
  }
  expect(".file-preferences-list-header", [
    "display: flex", "align-items: center", "flex-wrap: nowrap", "min-width: 0", "max-width: 100%",
  ]);
  expect(".file-preferences-list-header h3", [
    "flex: 1 1 0", "min-width: 0", "overflow: hidden", "text-overflow: ellipsis", "white-space: nowrap",
  ]);
  expect(".file-preferences-list-header .file-preferences-filter", ["flex: 1 1 0"]);
  expect(".file-preference-row", ["display: grid", "minmax(0, 1fr)", "align-items: center"]);
  expect(".file-preference-extension", ["min-width: 0", "white-space: nowrap", "text-overflow: ellipsis"]);
  expect(".file-preference-actions", ["display: flex", "min-width: 0", "max-width: 100%"]);
  expect(".file-preference-select", ["min-width: 0", "max-width: 100%", "text-overflow: ellipsis"]);
  expect(".toolbar-preferences-body .file-preference-warning", ["color: var(--warning)", "overflow-wrap: anywhere"]);
  console.log("specialPreferences: 双页签 / 顶部开关 / 文件类型行的窄栏与省略样式 ✓");
}
