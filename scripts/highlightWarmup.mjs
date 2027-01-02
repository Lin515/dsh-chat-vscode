/**
 * 聊天 webview 构建适配：延后高亮预热，处理按需加载的语法分块失败。
 *
 * 官方 `highlight.ts` 在模块加载时用 `setTimeout(0)` 预热 TypeScript / Shell / JSON 三种语法，
 * 这段同步计算约 0.4 秒，恰好排在首次绘制前面，每开一个聊天标签都要白等它。
 * 在 esbuild 读取时仅适配预热调度与语法加载错误处理，供应商副本和来源锁不变。
 *
 * 预热前有代码要着色时，仍由官方按需创建引擎。两处适配必须各自唯一命中。
 */
import { readFileSync } from "node:fs";

const SOURCE = /[\\/]vendor[\\/]ui-primitives[\\/]markdown[\\/]highlight\.ts$/u;
const WARMUP = "setTimeout(() => { highlighter() }, 0)";
/** 先让出对话内容首次到达与渲染的时间，再等浏览器空闲。 */
const DEFERRED = "setTimeout(() => { requestIdleCallback(() => { highlighter() }, { timeout: 5000 }) }, 2000)";

/**
 * 官方懒加载只写成功路径：`load()` 拒绝或 `loadLanguageSync` 抛错时既没有 catch，
 * `requested` 也永久保留，造成未处理 rejection 且该语言永不重试，等待者只能等到超时。
 * 这里只补失败分支：释放该语言的 `requested`，并以失败的 grammar id 通知订阅者
 * （成功仍无参数通知）。宿主适配层按 id 只结束对应语言的等待，其他语言不受影响；
 * 不在失败分支里自动重试，由下一次按需请求重新发起加载。监听器抛出的异常不在 catch 内。
 */
const LAZY_LOAD = [
  "  if (!requested.has(resolved)) {",
  "    requested.add(resolved)",
  "    void load().then((mod) => {",
  "      highlighter().loadLanguageSync(mod.default)",
  "      loadCount += 1",
  "      for (const listener of listeners) listener()",
  "    })",
  "  }",
].join("\n");
const LAZY_LOAD_SAFE = [
  "  if (!requested.has(resolved)) {",
  "    requested.add(resolved)",
  "    const fail = () => {",
  "      requested.delete(resolved)",
  "      for (const listener of listeners) (listener as (failed?: string) => void)(resolved)",
  "    }",
  "    void load().then((mod) => {",
  "      try {",
  "        highlighter().loadLanguageSync(mod.default)",
  "      } catch {",
  "        fail()",
  "        return",
  "      }",
  "      loadCount += 1",
  "      for (const listener of listeners) listener()",
  "    }, fail)",
  "  }",
].join("\n");

export function highlightWarmupPlugin() {
  return {
    name: "highlight-warmup",
    setup(build) {
      build.onLoad({ filter: SOURCE }, (args) => {
        const source = readFileSync(args.path, "utf8");
        if (source.split(WARMUP).length !== 2) {
          throw new Error("官方 highlight.ts 的预热写法变了，需要更新 scripts/highlightWarmup.mjs");
        }
        if (source.split(LAZY_LOAD).length !== 2) {
          throw new Error("官方 highlight.ts 的懒加载写法变了，需要更新 scripts/highlightWarmup.mjs");
        }
        return {
          contents: source.replace(WARMUP, DEFERRED).replace(LAZY_LOAD, LAZY_LOAD_SAFE),
          loader: "ts",
        };
      });
    },
  };
}
