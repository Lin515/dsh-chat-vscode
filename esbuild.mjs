import esbuild from "esbuild";
import { rmSync } from "node:fs";
import { highlightWarmupPlugin } from "./scripts/highlightWarmup.mjs";
import { katexAssetsPlugin } from "./scripts/katexAssets.mjs";

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");

rmSync("dist", { recursive: true, force: true });

/** @type {import('esbuild').BuildOptions} */
const host = {
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: production ? false : "inline",
  minify: production,
  logLevel: "info",
};

/** @type {import('esbuild').BuildOptions} */
const webview = {
  entryPoints: { webview: "src/webview/main.tsx" },
  outdir: "dist",
  bundle: true,
  platform: "browser",
  // 动态 import 拆成单独文件：六十多种语言的高亮语法与公式排版用到才加载，不拖慢每次打开。
  // 产物是 ES 模块，`chatView.ts` 里的 script 必须带 `type="module"`。
  format: "esm",
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  target: "es2022",
  sourcemap: production ? false : "inline",
  minify: production,
  logLevel: "info",
  // 根 tsconfig 是给宿主用的（不含 jsx），这里显式指定自动运行时，
  // 否则 esbuild 会退回经典转换并要求 React 全局变量
  jsx: "automatic",
  loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "file" },
  // KaTeX 字体只保留 WOFF2，产物落在 dist/fonts/<name>-<hash>.woff2；
  // 插件同时把 CSS 的 @font-face 收敛为单个相对 `./fonts/...` URL 并在构建后核对。
  assetNames: "fonts/[name]-[hash]",
  plugins: [katexAssetsPlugin({ cssFile: "dist/webview.css", fontsDir: "dist/fonts" }), highlightWarmupPlugin()],
  define: {
    "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development"),
  },
};

/**
 * supervisor 进程（设计 `docs/design-supervisor.md`）：**随扩展一起分发**，
 * 由扩展用 VS Code 自带的 Node 拉起（`src/dsh/runtimeResolve.ts`）。
 *
 * 固定 CJS + `node20`：运行它的是 VS Code 自带的 Electron-as-Node，
 * 产物不能依赖"某个特定 Electron 版本才有"的语法/API。
 */
/** @type {import('esbuild').BuildOptions} */
const supervisor = {
  entryPoints: ["src/supervisor/main.ts"],
  outfile: "dist/supervisor.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: production ? false : "inline",
  minify: production,
  logLevel: "info",
};

// 离线预览没有扩展宿主，单独构建同一份字号规则，不纳入 dist 发布包。
/** @type {import("esbuild").BuildOptions} */
const previewFontZoom = {
  entryPoints: ["src/shared/fontZoom.ts"],
  outfile: "build/preview-font-zoom.js",
  bundle: true,
  format: "iife",
  globalName: "previewFontZoom",
};

/**
 * DSH 控制面板（独立编辑器标签页）：独立浏览器 bundle 与独立样式表。
 *
 * 入口在 `src/controlPanelUi/`，产物固定为 `dist/controlPanel.js` 与
 * `dist/controlPanel.css`（CSS 由入口 import 的 tokens.css / controlPanel.css
 * 合并输出，esbuild 以 outfile 的同名 .css 落盘）。宿主只按这两个文件名挂 CSP
 * 本地资源；聊天 webview 的 `dist/webview.js` / `dist/webview.css` 不受影响。
 */
/** @type {import('esbuild').BuildOptions} */
const controlPanel = {
  entryPoints: ["src/controlPanelUi/main.tsx"],
  outfile: "dist/controlPanel.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: production ? false : "inline",
  minify: production,
  logLevel: "info",
  jsx: "automatic",
  define: {
    "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development"),
  },
};

const builds = [host, webview, supervisor, previewFontZoom, controlPanel];
if (watch) {
  await Promise.all(builds.map(async (options) => (await esbuild.context(options)).watch()));
  console.log("[dsh-chat] watching for changes...");
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
  console.log("[dsh-chat] build complete");
}
