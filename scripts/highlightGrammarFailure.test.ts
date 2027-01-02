/** 通过真实 webview 构建插件和拆分的 ESM 分块验证语法加载、失败隔离及重试。 */
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { highlightWarmupPlugin } from "./highlightWarmup.mjs";

const require = createRequire(import.meta.url);
const { build } = require("esbuild") as typeof import("esbuild");
type Plugin = import("esbuild").Plugin;

type HighlightApi = typeof import("../src/webview/markdown/highlight");

type Gateway = typeof globalThis & {
  requestIdleCallback?: (callback: () => void) => number;
  __highlightGrammarGates?: { ruby: Promise<void> };
};
const gateway = globalThis as Gateway;
// 插件把官方启动预热延后到 2 秒后的空闲回调；Node 没有该浏览器 API，测试补一个即可。
gateway.requestIdleCallback = (callback) => { callback(); return 0; };

const HIGHLIGHT_SOURCE = /[\\/]vendor[\\/]ui-primitives[\\/]markdown[\\/]highlight\.ts$/u;

const STUBS: Record<string, string> = {
  "@shikijs/langs/python": "throw new Error('python grammar chunk unavailable')\nexport default []\n",
  "@shikijs/langs/ruby": [
    "import real from '@shikijs/langs/ruby'",
    "await globalThis.__highlightGrammarGates.ruby",
    "export default real",
  ].join("\n"),
  "@shikijs/langs/rust": [
    "import real from '@shikijs/langs/rust'",
    "let first = true",
    "export default new Proxy(real, {",
    "  get(target, property, receiver) {",
    "    if (first) { first = false; throw new Error('rust grammar registration failed') }",
    "    return Reflect.get(target, property, receiver)",
    "  }",
    "})",
  ].join("\n"),
};

const grammarStubsPlugin: Plugin = {
  name: "highlight-grammar-stubs",
  setup(buildContext) {
    buildContext.onResolve({ filter: /^@shikijs\/langs\/(?:python|ruby|rust)$/u }, (args) => {
      if (!HIGHLIGHT_SOURCE.test(args.importer)) return null;
      return { path: args.path, namespace: "highlight-grammar-stub" };
    });
    buildContext.onLoad({ filter: /.*/u, namespace: "highlight-grammar-stub" }, (args) => {
      const contents = STUBS[args.path];
      assert.ok(contents !== undefined, `未知语法桩：${args.path}`);
      return { contents, loader: "js", resolveDir: process.cwd() };
    });
  },
};

// 兜底上限低于生产代码的 10 秒超时，不把本机耗时当作性能指标。
function withinDeadline<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), 5000);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const root = mkdtempSync(join(tmpdir(), "dsh-highlight-grammar-"));
const outdir = join(root, "out");

async function mismatchMessage(source: string, expected: RegExp): Promise<void> {
  const dir = join(root, "vendor", "ui-primitives", "markdown");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "highlight.ts");
  writeFileSync(file, source, "utf8");
  await assert.rejects(build({
    entryPoints: [file], write: false, logLevel: "silent", plugins: [highlightWarmupPlugin()],
  }), expected);
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
process.on("unhandledRejection", onUnhandled);

try {
  // 严格匹配：实际官方源码只改预热或只改懒加载块时，都必须直接报构建错误。
  const vendorSource = readFileSync(
    join(process.cwd(), "src", "vendor", "ui-primitives", "markdown", "highlight.ts"),
    "utf8",
  );
  const warmup = "setTimeout(() => { highlighter() }, 0)";
  assert.strictEqual(vendorSource.split(warmup).length, 2, "夹具应对准官方预热原文");
  await mismatchMessage(
    vendorSource.replace(warmup, "setTimeout(() => { highlighter() }, 1)"),
    /预热写法变了/u,
  );
  const lazyLoad = "  if (!requested.has(resolved)) {";
  assert.strictEqual(vendorSource.split(lazyLoad).length, 2, "夹具应对准官方懒加载原文");
  await mismatchMessage(
    vendorSource.replace(lazyLoad, "  if (!requested.has(resolved)) { // 官方漂移"),
    /懒加载写法变了/u,
  );
  console.log("highlight grammar: 构建适配点对官方源码失配严格报错 ✓");

  await build({
    entryPoints: { entry: "src/webview/markdown/highlight.ts" },
    outExtension: { ".js": ".mjs" },
    outdir,
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    platform: "browser",
    format: "esm",
    splitting: true,
    target: "es2022",
    write: true,
    logLevel: "silent",
    plugins: [highlightWarmupPlugin(), grammarStubsPlugin],
  });
  const api = (await import(pathToFileURL(join(outdir, "entry.mjs")).href)) as HighlightApi;

  // 1. Python 分块导入拒绝：并发等待者尽快回退、无未处理异常、不写失败缓存。
  api.resetHighlightCache();
  const failed = await withinDeadline(Promise.all([
    api.highlightCode("print('a')\n", "python"),
    api.highlightCode("print('b')\n", "python"),
    api.highlightCode("print('c')\n", "python"),
  ]), "Python 语法导入失败未及时释放等待者");
  assert.deepStrictEqual(failed, [null, null, null], "语法导入失败当次回退纯文本");
  assert.deepStrictEqual(api.highlightCacheStats(), { entries: 0, chars: 0, failures: 0 }, "语法加载失败不进入失败缓存");
  console.log("highlight grammar: Python 导入失败即时回退、并发等待者全部释放且无未处理异常 ✓");

  // 2. 同语言同文本再次请求会重新发起加载（Node 缓存的失败导入快速回退），而不是命中失败缓存或等超时。
  const retried = await withinDeadline(api.highlightCode("print('a')\n", "python"), "Python 失败后重试未重新发起加载");
  assert.strictEqual(retried, null);
  assert.deepStrictEqual(api.highlightCacheStats(), { entries: 0, chars: 0, failures: 0 }, "重试路径仍不写失败缓存");
  console.log("highlight grammar: 失败后同语言同文本可重新发起加载且快速回退 ✓");

  // 3. 语言隔离：Ruby 仍卡在加载时 Python 失败，只释放 Python 等待者；Ruby 放行后正常高亮。
  let releaseRuby!: () => void;
  const rubyGate = new Promise<void>((resolve) => { releaseRuby = resolve; });
  gateway.__highlightGrammarGates = { ruby: rubyGate };
  api.resetHighlightCache();
  const rubyA = api.highlightCode("def greet(name)\n  name\nend\n", "ruby");
  const rubyB = api.highlightCode("puts 'hi'\n", "ruby");
  let rubySettled = false;
  void rubyA.then(() => { rubySettled = true; }, () => { rubySettled = true; });
  const isolated = await withinDeadline(api.highlightCode("print('isolated')\n", "python"), "Python 失败未及时释放自身等待者");
  assert.strictEqual(isolated, null);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.strictEqual(rubySettled, false, "Python 失败不得释放 Ruby 等待者");
  releaseRuby();
  const [rubySpansA, rubySpansB] = await withinDeadline(Promise.all([rubyA, rubyB]), "Ruby 放行后未完成高亮");
  assert.ok(rubySpansA !== null && rubySpansA.some((span) => span.color !== undefined), "Ruby 加载成功后应带受控颜色");
  assert.ok(rubySpansB !== null && rubySpansB.some((span) => span.color !== undefined), "另一份 Ruby 文本也应完成高亮");
  console.log("highlight grammar: 失败只释放对应语言等待者，其他语言继续正常加载 ✓");

  // 4. 语法注册失败同样释放并按需重试；同一语言同一文本第二次请求成功并进入缓存。
  api.resetHighlightCache();
  const firstRust = await withinDeadline(api.highlightCode("fn main() {}\n", "rust"), "Rust 注册失败未及时回退");
  assert.strictEqual(firstRust, null, "语法注册失败时当次回退纯文本");
  assert.deepStrictEqual(api.highlightCacheStats(), { entries: 0, chars: 0, failures: 0 }, "语法注册失败不进入失败缓存");
  const secondRust = await withinDeadline(api.highlightCode("fn main() {}\n", "rust"), "Rust 注册失败后重试未成功");
  assert.ok(secondRust !== null && secondRust.some((span) => span.color !== undefined), "同语言同文本重试成功并恢复高亮");
  const rustStats = api.highlightCacheStats();
  assert.strictEqual(rustStats.entries, 1, "重试成功后结果进入缓存");
  assert.strictEqual(rustStats.failures, 0);
  console.log("highlight grammar: 注册失败一次后同语言同文本重试成功 ✓");

  // 5. 正常懒加载路径不受影响。
  api.resetHighlightCache();
  const yamlSpans = await withinDeadline(api.highlightCode("a: 1\n", "yaml"), "正常懒加载语法未完成");
  assert.ok(yamlSpans !== null && yamlSpans.some((span) => span.color !== undefined), "正常懒加载仍高亮");
  assert.strictEqual(await api.highlightCode("a: 1\n", "yaml"), yamlSpans, "成功结果仍命中缓存");

  // 让本轮未处理的 Promise 拒绝有机会触发 Node 事件。
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(unhandled, [], "语法导入或注册失败不得产生未处理 rejection");
  console.log("highlight grammar: 正常懒加载与成功缓存路径保持不变 ✓");
} finally {
  process.off("unhandledRejection", onUnhandled);
  rmSync(root, { recursive: true, force: true });
}
