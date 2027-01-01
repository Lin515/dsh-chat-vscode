/**
 * 把语法高亮的预热从「页面显示之前」挪到「显示之后的空闲时段」（只服务 webview 构建）。
 *
 * 官方 `highlight.ts` 在模块加载时用 `setTimeout(0)` 预热 TypeScript / Shell / JSON 三种语法，
 * 这段同步计算约 0.4 秒，恰好排在首次绘制前面，每开一个聊天标签都要白等它。
 * 供应商副本要求逐字不改，所以在 esbuild 读取它时替换这一处，源文件与来源锁都不动。
 *
 * 语义不变：预热前就有代码要着色时，官方的按需创建照常工作，只是由那段代码自己承担这次计算。
 * 官方改了写法、找不到这一处时直接报构建错误，免得悄悄变回原来的慢启动。
 */
import { readFileSync } from "node:fs";

const SOURCE = /[\\/]vendor[\\/]ui-primitives[\\/]markdown[\\/]highlight\.ts$/u;
const WARMUP = "setTimeout(() => { highlighter() }, 0)";
/** 先让出对话内容首次到达与渲染的时间，再等浏览器空闲。 */
const DEFERRED = "setTimeout(() => { requestIdleCallback(() => { highlighter() }, { timeout: 5000 }) }, 2000)";

export function highlightWarmupPlugin() {
  return {
    name: "highlight-warmup",
    setup(build) {
      build.onLoad({ filter: SOURCE }, (args) => {
        const source = readFileSync(args.path, "utf8");
        if (source.split(WARMUP).length !== 2) {
          throw new Error("官方 highlight.ts 的预热写法变了，需要更新 scripts/highlightWarmup.mjs");
        }
        return { contents: source.replace(WARMUP, DEFERRED), loader: "ts" };
      });
    },
  };
}
