/**
 * 顶栏「更多操作」菜单回归（`components/MoreActions.tsx`）。
 *
 * 两半：
 * 1. 在独立 jsdom realm 里渲染**生产组件**并驱动真实的点击 / 键盘 / 指针 / ESC 归属链
 *    （见 `scripts/moreActionsBrowser.tsx`）——验证条目动作、焦点管理、外点关闭、
 *    ESC 只关菜单、`desktopConnected` 二选一与中英文案；
 * 2. 读源码 / 样式表钉住静态接线：编辑器入口已收进菜单且按会话位置显隐、更多按钮不挂
 *    `data-mini="hide"`、菜单定位 / 层级 / 英文省略号规则，以及新样式在 app.css 之后引入。
 *
 * 不连接 DSH、不发真实消息。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const { build } = require("esbuild") as typeof import("esbuild");

const root = process.cwd();
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");
const app = read("src", "webview", "App.tsx");
const more = read("src", "webview", "components", "MoreActions.tsx");
const icons = read("src", "webview", "icons.tsx");
const css = read("src", "webview", "styles", "moreActions.css");
const appCss = read("src", "webview", "styles", "app.css");
const main = read("src", "webview", "main.tsx");

// ---------- 1. 顶栏接线：编辑器入口与打开类按钮都在更多操作菜单 ----------
{
  assert.ok(
    !/texts\.openInEditor/.test(app) && !/<IconOpenInEditor\b/.test(app),
    "「在编辑器中打开」不再作为顶栏常驻按钮",
  );
  // 连接条在桌面端没有响应时也有一颗「打开 DSH 桌面端」，它不是顶栏入口。
  const outsideConnectionBar = app.replace(/const CONNECT_POST[\s\S]*?\n\};/u, "");
  assert.notEqual(outsideConnectionBar, app, "找不到连接条的指令表");
  assert.ok(
    !/type: "openInBrowser"|type: "openDesktop"/.test(outsideConnectionBar),
    "顶栏 App.tsx 不再直接渲染浏览器 / 桌面端二选一按钮",
  );
  assert.ok(
    /<MoreActions\s+desktopConnected=\{state\.desktopConnected === true\}\s+inEditorTab=\{state\.inEditorTab === true\}\s+panel=\{state\.panel\}\s+workspaceManageable=\{state\.workspace\?\.management !== undefined\}\s+dispatch=\{dispatch\}\s*\/>/.test(app),
    "顶栏右侧渲染 MoreActions，并把桌面端连接态、编辑区标签状态、当前面板、工作区管理能力与视图 dispatch 传进去",
  );
  assert.ok(
    /workspaceManageable\s*\?[\s\S]{0,220}?id:\s*"workspace-manage"[\s\S]{0,180}?texts\.workspaceManage/.test(more),
    "工作区管理入口只在宿主提供管理快照时出现，文字取词典 workspaceManage",
  );
  assert.ok(
    more.indexOf('id: "workspace-manage"') > 0 &&
      more.indexOf('id: "workspace-manage"') < more.indexOf('id: "notifications"'),
    "工作区管理排在消息通知之前",
  );
  assert.ok(
    more.includes('postUserAction({ type: "panel/open", panel: "workspaces" })'),
    "工作区管理由宿主定位已打开的抽屉",
  );
  assert.ok(
    /id: "open-in-editor"[\s\S]{0,160}?texts\.openInEditor/.test(more),
    "「在编辑器中打开」在 MoreActions 菜单里",
  );
  assert.ok(
    /className="icon-btn more-actions-trigger"/.test(more) && /<IconMore size=\{15\} \/>/.test(more),
    "更多操作触发按钮用 icon-btn + 横向三点 IconMore",
  );
  assert.ok(
    !/more-actions-trigger[\s\S]{0,300}?data-mini/.test(more) && !/data-mini/.test(more),
    "更多操作按钮不挂 data-mini=hide（窄栏 / 迷你模式也保留）",
  );
  for (const icon of ["IconMore", "IconBell", "IconDsh", "IconOpenInEditor"]) {
    assert.ok(new RegExp(`export const ${icon}\\b`).test(icons), `icons.tsx 应有 ${icon}`);
  }
}

// ---------- 2. 动作接线：每个条目的帧 / 面板 ID 都是既有契约 ----------
{
  for (const [action, frame] of [
    ["openExtensionSettings", /postUserAction\(\{ type: "openExtensionSettings" \}\)/],
    ["openInEditor", /postUserAction\(\{ type: "openInEditor" \}\)/],
    ["openDesktop", /postUserAction\(\{ type: "openDesktop" \}\)/],
    ["openInBrowser", /postUserAction\(\{ type: "openInBrowser" \}\)/],
    ["showControlPanel", /postUserAction\(\{ type: "showControlPanel" \}\)/],
  ] as const) {
    assert.ok(frame.test(more), `MoreActions 应使用既有动作 ${action}`);
  }
  assert.ok(
    more.includes('postUserAction({ type: "panel/open", panel: "toolbar-preferences" })'),
    "特殊配置由宿主定位已打开的面板并刷新偏好",
  );
  assert.ok(
    /dispatch\(\{ type: "ui\/openPanel", panel: "notifications" \}\)/.test(more),
    "消息通知走现有 ui/openPanel 的 notifications 抽屉",
  );
  assert.ok(
    /useEscapeLayer\(ESC_LAYER\.floating, open/.test(more),
    "ESC 走现有归属链登记为浮层，消费一次只关菜单",
  );
  assert.ok(
    !/stopGeneration|type: "stop"|stopReconnect/.test(more),
    "菜单不得自己发停止生成的帧",
  );
  // 旧的日志 / 诊断独立项已并入控制面板：菜单里不能再出现这两条帧。
  assert.ok(
    !/type: "showLogs"|type: "showDiagnostics"/.test(more) && !/texts\.moreShowDiagnostics/.test(more),
    "更多操作菜单不再有日志 / 诊断独立条目",
  );
  const panelIndex = more.indexOf('id: "control-panel"');
  assert.ok(panelIndex > 0, "更多操作菜单应有 DSH 控制面板入口");
  assert.ok(
    more.indexOf('id: "open-in-editor"') < panelIndex && panelIndex < more.indexOf('id: "open-in-browser"'),
    "编辑器入口在控制面板之前，控制面板紧挨在打开浏览器 / 桌面端上方",
  );
}

// ---------- 3. 样式：独立文件、在 app.css 之后引入、定位层级与英文省略号 ----------
{
  assert.ok(
    /import "\.\/styles\/moreActions\.css";/.test(main),
    "main.tsx 应引入独立的 moreActions.css",
  );
  assert.ok(
    main.indexOf("./styles/app.css") < main.indexOf("./styles/moreActions.css"),
    "moreActions.css 必须在 app.css 之后引入（同特异性下覆盖 .ctx-menu 的视口 fixed 定位）",
  );
  const menuRule = /\.more-actions-menu\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(menuRule, "moreActions.css 应有 .more-actions-menu 规则");
  assert.ok(/position:\s*absolute/.test(menuRule), "顶栏菜单相对触发按钮定位（absolute，不是视口 fixed）");
  assert.ok(/right:\s*0/.test(menuRule), "菜单右对齐触发按钮（窄侧栏不向右溢出）");
  assert.ok(/left:\s*auto/.test(menuRule), "覆盖 .ctx-menu 的 left 声明");
  assert.ok(
    /max-width:\s*min\(calc\(280 \* var\(--dp\)\),\s*calc\(100vw - calc\(16 \* var\(--dp\)\)\)\)/.test(menuRule),
    "菜单最大宽度同时受 280dp 与视口减 16dp 约束（窄栏不被裁切）",
  );
  assert.ok(
    /min-width:\s*min\(calc\(176 \* var\(--dp\)\),\s*calc\(100vw - calc\(16 \* var\(--dp\)\)\)\)/.test(menuRule),
    "min-width 也必须钳进视口，任何宽度下都不超过 max-width",
  );
  assert.ok(
    /max-height:\s*min\(calc\(360 \* var\(--dp\)\),\s*calc\(100vh - calc\(48 \* var\(--dp\)\)\)\)/.test(menuRule) &&
      /overflow-y:\s*auto/.test(menuRule),
    "短窗口里菜单要有 max-height 并自己纵向滚动",
  );
  const zIndex = Number(/z-index:\s*(\d+)/.exec(menuRule)?.[1]);
  assert.ok(Number.isFinite(zIndex), "菜单必须有显式 z-index");
  assert.ok(zIndex > 31, `菜单 z-index（${zIndex}）必须压过抽屉遮罩 / 抽屉（30/31）`);
  assert.ok(zIndex < 40, `菜单 z-index（${zIndex}）必须在页面拖放浮层（40）之下`);
  const itemText = /\.more-actions-item-text\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(
    /min-width:\s*0/.test(itemText) && /overflow:\s*hidden/.test(itemText),
    "英文条目文字必须能收缩并被裁切（min-width:0 + overflow:hidden）",
  );
  assert.ok(
    /white-space:\s*nowrap/.test(itemText) && /text-overflow:\s*ellipsis/.test(itemText),
    "条目文字一行、按需省略号（英文比中文长，不按中文字数固定宽度）",
  );
  assert.ok(
    /\.more-actions-item\s*\{[^}]*display:\s*flex/.test(css) &&
      /\.more-actions-item\s*>\s*svg\s*\{[^}]*flex:\s*0 0 auto/.test(css),
    "条目是图标 + 可收缩文字行的 flex 布局，图标不参与收缩",
  );
  assert.ok(/title=\{item\.label\}/.test(more), "条目带完整文案 title（窄屏省略时仍可读）");
  assert.ok(
    /className="ctx-menu more-actions-menu"/.test(more) &&
      /className="ctx-menu-item more-actions-item"/.test(more),
    "菜单复用 .ctx-menu / .ctx-menu-item 的皮肤与焦点底色",
  );
  // 旧右键菜单样式本身不受影响：新规则是独立文件里的覆盖，不改 app.css 的 .ctx-menu。
  assert.ok(/\.ctx-menu \{[\s\S]*?position:\s*fixed/.test(appCss), "app.css 的右键菜单仍是视口 fixed");
}

// ---------- 4. 生产组件在 jsdom 里跑真实交互 ----------
const bundled = await build({
  absWorkingDir: root,
  entryPoints: [join(root, "scripts", "moreActionsBrowser.tsx")],
  bundle: true,
  platform: "browser",
  format: "iife",
  globalName: "MoreActionsTests",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://more-actions.test.invalid/",
  runScripts: "outside-only",
});
try {
  dom.window.eval(`
    globalThis.__posted = [];
    globalThis.acquireVsCodeApi = () => ({
      postMessage(message) { globalThis.__posted.push(message); },
      setState() {},
    });
  `);
  const result: unknown = await dom.window.eval(
    `${bundled.outputFiles[0]!.text}\nMoreActionsTests.run()`,
  );
  console.log("moreActions: 顶栏更多菜单的条目动作 / 焦点 / ESC 归属链 / 外点关闭 / 桌面端二选一 / 中英文案通过", result);
} finally {
  dom.window.close();
}
