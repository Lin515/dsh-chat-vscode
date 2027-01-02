/**
 * 历史抽屉范围选择器与投影列表的判据（`historyDirectoryView.ts`）及渲染。
 *
 * 契约：有投影只用投影的两份列表，缺席退回顶层列表；多根才有选择器，选项只有
 * 「全部工作区根目录」与各显式根；`current` 按 `currentCwd` 规范化匹配根名（空列表也
 * 成立），手选当前根发回 `current`；根外当前目录是唯一临时 current 项；无证据用中性
 * 占位项，不默认显示全部根；显式其它目录与 roots 保留；同名去重、Windows / POSIX、
 * 中英渲染与旧宿主回退。
 *
 * 运行：npm test（在 esbuild.scripts.mjs 的 entries 里登记）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HistoryDirectoryView, SessionSummaryView } from "../src/shared/chat";
import { dirKey } from "../src/webview/composerDir";
import {
  activeHistoryScopeOption,
  historyDirectoryLabels,
  historyLists,
  historyScopeKey,
  historyScopeOptions,
  historyScopeValue,
  parseHistoryScopeValue,
} from "../src/webview/historyDirectoryView";
import { dictionaryFor, TextsContext } from "../src/webview/texts";

// `bridge.ts`（`History.tsx` 间接引入）在模块求值期挂 window 监听：无头环境先补最小 window。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
const { HistoryPanel } = await import("../src/webview/components/History");

const row = (id: string, over: Partial<SessionSummaryView> = {}): SessionSummaryView => ({
  id,
  title: id.toUpperCase(),
  updatedAt: Date.now(),
  running: false,
  ...over,
});
const dir = (path: string, name?: string) => ({
  path,
  name: name ?? path.split(/[/\\]/u).filter(Boolean).pop() ?? path,
});
const view = (over: Partial<HistoryDirectoryView> = {}): HistoryDirectoryView => ({
  scope: { kind: "current" },
  roots: [dir("C:\\client\\app"), dir("C:\\server\\app")],
  currentCwd: "C:\\client\\app",
  mixedDirectories: false,
  sessions: [],
  archivedSessions: [],
  ...over,
});
const labelsFor = (locale: "zh" | "en" = "en") => {
  const texts = dictionaryFor(locale);
  return { roots: texts.historyScopeRoots, currentUnknown: texts.historyScope };
};
const optionsFor = (over: Partial<HistoryDirectoryView> = {}) => historyScopeOptions(view(over), labelsFor());

// ---------- 1. 范围值编码：路径里的冒号 / 引号不参与解析 ----------
{
  const scopes = [
    { kind: "current" as const },
    { kind: "roots" as const },
    { kind: "directory" as const, path: "D:\\a\\b:c" },
    { kind: "directory" as const, path: "/home/me/a\"b" },
  ];
  for (const scope of scopes) {
    assert.deepStrictEqual(parseHistoryScopeValue(historyScopeValue(scope)), scope, `范围往返失败：${scope.kind}`);
  }
  assert.strictEqual(parseHistoryScopeValue(""), undefined);
  assert.strictEqual(parseHistoryScopeValue("{}"), undefined);
  assert.strictEqual(parseHistoryScopeValue('{"kind":"directory","path":""}'), undefined);
  assert.strictEqual(historyScopeKey({ kind: "current" }), "current");
  assert.strictEqual(historyScopeKey({ kind: "roots" }), "roots");
  assert.strictEqual(
    historyScopeKey({ kind: "directory", path: "c:/Foo/" }),
    historyScopeKey({ kind: "directory", path: "C:\\foo" }),
    "范围身份在 Windows 上不区分大小写 / 斜杠",
  );
}

// ---------- 2. 选项：全部根 / 各显式根；current 按 currentCwd 匹配根名，不再单列「当前目录」 ----------
{
  const en = dictionaryFor("en");
  const options = optionsFor();
  assert.deepStrictEqual(
    options.map((option) => option.label),
    [en.historyScopeRoots, "client/app", "server/app"],
    "只有全部根与各显式根（同名根补父段），不再单列「当前目录」",
  );
  assert.strictEqual(options[2]?.title, "C:\\server\\app", "目录选项悬停给完整路径");
  assert.deepStrictEqual(options[1]?.scope, { kind: "current" }, "currentCwd 匹配的根项代表 current");
  assert.strictEqual(options[1]?.value, historyScopeValue({ kind: "current" }), "手选当前根发回 current");
  assert.strictEqual(options[2]?.value, historyScopeValue({ kind: "directory", path: "C:\\server\\app" }), "其它显式根仍是 directory");
  for (const scope of [{ kind: "roots" as const }, { kind: "directory" as const, path: "C:\\server\\app" }]) {
    const back = historyScopeOptions(view({ scope }), labelsFor()).find((option) => option.title === "C:\\client\\app");
    assert.deepStrictEqual(parseHistoryScopeValue(back!.value), { kind: "current" }, "手选当前根回到跟随 current");
  }
  assert.strictEqual(optionsFor({ currentCwd: "C:\\server\\app" })[2]?.scope.kind, "current", "空列表也按 currentCwd 选对根");
  for (const roots of [[], [dir("C:\\client\\app")]]) {
    assert.deepStrictEqual(historyScopeOptions(view({ roots }), labelsFor()), [], "单根 / 无根不提供范围选项");
  }

  // 表驱动：Windows 规范化、根外临时项、同名去重、显式目录（同当前根 / 其它根 / 根外）与 roots。
  const cases: [string, Partial<HistoryDirectoryView>, string[], string, string][] = [
    ["Windows 盘符大小写 / 斜杠规范化匹配根", { roots: [dir("C:\\work\\alpha"), dir("C:\\work\\beta")], currentCwd: "c:/WORK/alpha/" }, [en.historyScopeRoots, "alpha", "beta"], "alpha", "current"],
    ["根外当前目录以实际短名成为唯一临时 current 项", { currentCwd: "D:\\scratch\\notes" }, [en.historyScopeRoots, "client/app", "server/app", "notes"], "notes", "current"],
    ["根外当前目录与根同名时逐级补父段", { currentCwd: "D:\\third\\app" }, [en.historyScopeRoots, "client/app", "server/app", "third/app"], "third/app", "current"],
    ["显式 directory 等于当前根：归到同一项，不重复列项", { scope: { kind: "directory", path: "c:/WORK/alpha/" }, roots: [dir("C:\\work\\alpha"), dir("C:\\work\\beta")], currentCwd: "C:\\work\\alpha" }, [en.historyScopeRoots, "alpha", "beta"], "alpha", "current"],
    ["显式 directory 是另一个根：保留该根的 directory 选中态", { scope: { kind: "directory", path: "c:/WORK/BETA/" }, roots: [dir("C:\\work\\alpha"), dir("C:\\work\\beta")], currentCwd: "C:\\work\\alpha" }, [en.historyScopeRoots, "alpha", "beta"], "beta", "directory"],
    ["显式根外 directory 保留为选中项", { scope: { kind: "directory", path: "D:\\legacy\\old" }, currentCwd: "C:\\client\\app" }, [en.historyScopeRoots, "client/app", "server/app", "old"], "old", "directory"],
    ["显式 directory 等于根外当前目录：归到同一 current 项", { scope: { kind: "directory", path: "D:\\scratch\\notes" }, currentCwd: "D:\\scratch\\notes" }, [en.historyScopeRoots, "client/app", "server/app", "notes"], "notes", "current"],
    ["roots 范围保留", { scope: { kind: "roots" } }, [en.historyScopeRoots, "client/app", "server/app"], en.historyScopeRoots, "roots"],
  ];
  for (const [name, over, expectedLabels, activeLabel, activeKind] of cases) {
    const currentView = view(over);
    const currentOptions = historyScopeOptions(currentView, labelsFor());
    assert.deepStrictEqual(currentOptions.map((option) => option.label), expectedLabels, name);
    const active = activeHistoryScopeOption(currentView, currentOptions);
    assert.strictEqual(active?.label, activeLabel, name);
    assert.strictEqual(active?.scope.kind, activeKind, name);
  }

  const outside = optionsFor({ currentCwd: "D:\\scratch\\notes" });
  assert.strictEqual(outside.filter((option) => option.scope.kind === "current").length, 1, "根外当前目录只有唯一临时项");
  assert.ok(!outside.some((option) => option.scope.kind === "directory" && option.scope.path === "D:\\scratch\\notes"), "根外当前目录不成为 directory 候选");
  for (const scope of [{ kind: "roots" as const }, { kind: "directory" as const, path: "C:\\server\\app" }]) {
    const switched = optionsFor({ scope, currentCwd: "D:\\scratch\\notes" });
    assert.deepStrictEqual(switched.map((option) => option.label), [en.historyScopeRoots, "client/app", "server/app", "notes"], "切走后仍保留根外 current 临时项");
    assert.strictEqual(parseHistoryScopeValue(switched[3]!.value)?.kind, "current", "选回的是跟随 current");
  }

  for (const currentCwd of [undefined, "", "   "]) {
    const noEvidence = optionsFor({ currentCwd });
    assert.deepStrictEqual(noEvidence.map((option) => option.label), [en.historyScopeRoots, "client/app", "server/app", en.historyScope], "无证据用中性占位项");
    assert.strictEqual(activeHistoryScopeOption(view({ currentCwd }), noEvidence)?.label, en.historyScope, "不默认假显示全部根");
  }
  assert.deepStrictEqual(optionsFor({ scope: { kind: "roots" }, currentCwd: undefined }).map((option) => option.label), [en.historyScopeRoots, "client/app", "server/app"], "占位只在 current 下出现");

  const posixRoots = [dir("/work/Repo"), dir("/work/repo")];
  const posix = view({ scope: { kind: "directory", path: "/work/repo" }, roots: posixRoots, currentCwd: "/work/Repo" });
  assert.deepStrictEqual(activeHistoryScopeOption(posix, historyScopeOptions(posix, labelsFor()))?.scope, { kind: "directory", path: "/work/repo" }, "POSIX 大小写不同：显式 directory 不能选成当前根");
  const posixMiss = optionsFor({ roots: [dir("/work/Repo"), dir("/work/Other")], currentCwd: "/work/repo" });
  assert.strictEqual(posixMiss.find((option) => option.title === "/work/Repo")?.scope.kind, "directory", "POSIX 大小写不同不命中根");
  assert.strictEqual(posixMiss.filter((option) => option.scope.kind === "current").length, 1, "不命中根的当前目录是唯一临时项");
}

// ---------- 3. 列表来源：投影优先，缺席才回退；不混用 ----------
{
  const projected = historyLists(
    view({ sessions: [row("projected")], archivedSessions: [row("archived")], mixedDirectories: true }),
    [row("fallback")],
    [row("fallback-archived")],
  );
  assert.deepStrictEqual(projected.sessions.map((item) => item.id), ["projected"], "有投影时只用投影的普通列表");
  assert.deepStrictEqual(projected.archivedSessions.map((item) => item.id), ["archived"], "有投影时只用投影的归档列表");
  assert.strictEqual(projected.projected, true);
  assert.strictEqual(projected.mixedDirectories, true);

  const fallback = historyLists(undefined, [row("old")], [row("old-archived")]);
  assert.deepStrictEqual(fallback.sessions.map((item) => item.id), ["old"], "旧宿主退回顶层列表");
  assert.deepStrictEqual(fallback.archivedSessions.map((item) => item.id), ["old-archived"]);
  assert.strictEqual(fallback.projected, false);
  assert.strictEqual(fallback.mixedDirectories, false);
}

// ---------- 4. 混合目录短名：同名补父段，完整路径另存 title ----------
{
  const labels = historyDirectoryLabels([
    row("a", { cwd: "C:\\client\\app" }),
    row("b", { cwd: "C:\\server\\app" }),
    row("c"),
  ]);
  assert.strictEqual(labels.get(dirKey("C:\\client\\app")), "client/app");
  assert.strictEqual(labels.get(dirKey("C:\\server\\app")), "server/app");
  assert.strictEqual(labels.has(dirKey("C:\\missing")), false, "没有 cwd 的行不占短名");
}

// ---------- 5. 真渲染：投影列表、空结果仍见范围选择器、混合目录子标题 ----------
const esc = (text: string): string =>
  text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#x27;");
const optionsOf = (markup: string) =>
  [...markup.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/gu)].map((match) => ({
    label: match[2]!,
    value: /value="([^"]*)"/u.exec(match[1]!)?.[1] ?? "",
    selected: /\bselected=""/u.test(match[1]!),
  }));
const selectedOf = (markup: string) => {
  const selected = optionsOf(markup).filter((option) => option.selected);
  assert.strictEqual(selected.length, 1, "范围下拉框恰好一项处于选中态");
  return selected[0]!;
};
function renderPanel(history: HistoryDirectoryView | undefined, fallback: SessionSummaryView[] = [], locale: "zh" | "en" = "en"): string {
  return renderToStaticMarkup(
    createElement(TextsContext.Provider, { value: dictionaryFor(locale) }, createElement(HistoryPanel, {
      sessions: fallback,
      archivedSessions: [],
      history,
      currentId: undefined,
      onClose: () => {},
    })),
  );
}

// 5a) 有投影：渲染投影行，不渲染回退行的标题；当前根按名称选中
{
  const en = dictionaryFor("en");
  const markup = renderPanel(view({ sessions: [row("PROJECTED")] }), [row("FALLBACK")]);
  assert.ok(markup.includes("PROJECTED") && !markup.includes("FALLBACK"), "有投影只渲染投影列表，不混入回退列表");
  assert.ok(markup.includes('class="drawer-scope"'), "有投影时有独立范围选择器");
  assert.ok(markup.includes(`aria-label="${esc(en.historyScope)}"`), "下拉框保留本地化无障碍名称");
  assert.ok(!markup.includes(`>${esc(en.historyScope)}<`), "当前根有名字时不另画占位文案");
  assert.deepStrictEqual(optionsOf(markup).map((option) => option.label), [en.historyScopeRoots, "client/app", "server/app"], "选项只有全部根与各显式根");
  assert.strictEqual(selectedOf(markup).label, "client/app", "默认 current 按 currentCwd 显示为对应根名");
  assert.strictEqual(selectedOf(markup).value, esc(historyScopeValue({ kind: "current" })));
}

// 5b) 当前范围没有结果：范围选择器仍在，仍按 currentCwd 选对根（空列表也能选对）
{
  const en = dictionaryFor("en");
  const markup = renderPanel(view({ sessions: [], archivedSessions: [], currentCwd: "C:\\server\\app" }));
  assert.ok(markup.includes('class="drawer-scope"'), "列表为空时范围选择器仍可见");
  assert.ok(markup.includes(esc(en.noScopedSessions)), "空范围用「此范围没有会话」而不是「还没有历史」");
  assert.strictEqual(selectedOf(markup).label, "server/app", "空列表也按 currentCwd 选中对应根名");
}

// 5c) 旧宿主：没有范围选择器，沿用旧的空态文案
{
  const en = dictionaryFor("en");
  const markup = renderPanel(undefined, []);
  assert.ok(!markup.includes('class="drawer-scope"'), "旧宿主不显示无法生效的范围选择器");
  assert.ok(markup.includes(esc(en.noSessions)), "旧宿主保持原来的空态文案");
}

// 5c2) 同一历史投影在单根 / 无根下仍显示会话，但不画范围选择器
for (const roots of [[], [dir("C:\\client\\app")]]) {
  const markup = renderPanel(view({ roots, sessions: [row("CURRENT")] }));
  assert.ok(markup.includes("CURRENT"));
  assert.ok(!markup.includes('class="drawer-scope"'));
}

// 5c3) 宿主把范围路径规范化成另一种拼写（盘符大小写 / 斜杠方向）：仍要选中同一目录
{
  const canonical = view({
    scope: { kind: "directory", path: "c:/WORK/alpha/" },
    roots: [dir("C:\\work\\alpha"), dir("C:\\work\\beta")],
    currentCwd: "C:\\work\\beta",
    sessions: [row("ONE", { cwd: "C:\\work\\alpha" })],
  });
  const markup = renderPanel(canonical);
  assert.strictEqual(selectedOf(markup).label, "alpha");
  assert.strictEqual(selectedOf(markup).value, esc(historyScopeValue({ kind: "directory", path: "C:\\work\\alpha" })), "选中值取候选里的规范拼写");
  assert.ok(
    !optionsOf(markup).some((option) => option.value === esc(historyScopeValue({ kind: "directory", path: "c:/WORK/alpha/" }))),
    "不再补一条与同一目录重复的原始拼写选项",
  );
}

// 5c4) 根外当前目录 / 无证据占位 / 显式 directory 同当前根 / 中英渲染
{
  const en = dictionaryFor("en");
  const zh = dictionaryFor("zh");
  const outside = renderPanel(view({ currentCwd: "D:\\scratch\\notes" }));
  assert.deepStrictEqual(optionsOf(outside).map((option) => option.label), [en.historyScopeRoots, "client/app", "server/app", "notes"]);
  assert.strictEqual(selectedOf(outside).label, "notes", "根外当前目录显示实际短名，不能错显全部根");
  assert.strictEqual(selectedOf(outside).value, esc(historyScopeValue({ kind: "current" })));
  const noEvidence = renderPanel(view({ currentCwd: undefined }));
  assert.strictEqual(selectedOf(noEvidence).label, en.historyScope, "无证据选中中性占位项，不默认显示全部根");
  assert.notStrictEqual(selectedOf(noEvidence).label, en.historyScopeRoots);
  const sameAsCurrent = renderPanel(view({
    scope: { kind: "directory", path: "c:/WORK/alpha/" },
    roots: [dir("C:\\work\\alpha"), dir("C:\\work\\beta")],
    currentCwd: "C:\\work\\alpha",
  }));
  assert.strictEqual(selectedOf(sameAsCurrent).label, "alpha");
  assert.strictEqual(selectedOf(sameAsCurrent).value, esc(historyScopeValue({ kind: "current" })));
  assert.strictEqual(optionsOf(sameAsCurrent).filter((option) => option.label === "alpha").length, 1, "directory 同当前根不重复列项");
  const zhMarkup = renderPanel(view({ sessions: [row("ZH")] }), [], "zh");
  assert.ok(zhMarkup.includes(`aria-label="${esc(zh.historyScope)}"`) && zhMarkup.includes(esc(zh.historyScopeRoots)));
  assert.strictEqual(selectedOf(zhMarkup).label, "client/app", "中文渲染同样按根名选中");
  assert.strictEqual(selectedOf(renderPanel(view({ currentCwd: undefined }), [], "zh")).label, zh.historyScope);
}

// 5d) 混合目录：行内显示去重短名，完整路径在 title 上；非混合不显示
{
  const mixed = view({
    mixedDirectories: true,
    sessions: [
      row("ONE", { cwd: "C:\\client\\app" }),
      row("TWO", { cwd: "C:\\server\\app" }),
    ],
  });
  const markup = renderPanel(mixed);
  assert.ok(markup.includes('class="session-item-dir"'), "混合目录的结果行显示创建目录");
  assert.ok(markup.includes("client/app") && markup.includes("server/app"), "同名目录逐级补父段");
  assert.ok(markup.includes('title="C:\\client\\app"'), "创建目录短名的悬停标题是完整路径");

  const single = renderPanel(view({ mixedDirectories: false, sessions: [row("ONE", { cwd: "C:\\client\\app" })] }));
  assert.ok(!single.includes('class="session-item-dir"'), "单一目录列表不重复显示同一个目录名");
}

// ---------- 6. 接线源码：范围共用、点行只按 id 打开、不改空会话目录 ----------
{
  const history = readFileSync(join(process.cwd(), "src", "webview", "components", "History.tsx"), "utf8");
  assert.ok(
    /post\(\{ type: "historyScope", scope: next \}\)/.test(history),
    "范围选择器发 historyScope（不是 listSessions / 换会话）",
  );
  assert.ok(
    /const scope = history\?\.scope;/.test(history) &&
      !/archived \? history\.scope|view === "archived" \? history\.scope/.test(history),
    "范围是宿主投影的一份状态，普通 / 归档共用（不在 view 分支里各存一份）",
  );
  assert.ok(
    /activeHistoryScopeOption\(history, scopeOptions\)/.test(history) && /value=\{selectValue\}/.test(history),
    "选中项按 currentCwd / 范围身份解析，不按编码字节串硬找",
  );
  assert.ok(
    /currentUnknown: texts\.historyScope/.test(history) && !/historyScopeCurrent/.test(history),
    "不再使用已删除的「当前目录」词典；无证据占位复用中性的「范围」文案",
  );
  const batchLoops = [...history.matchAll(/for \(const sessionId of visibleSelected\)/g)];
  assert.strictEqual(batchLoops.length, 2, "恢复 / 删除只遍历当帧可见选中项；批量归档整批交给宿主判断能否一次归档");
  assert.ok(
    /post\(\{ type: "archiveSessions", sessionIds: visibleSelected \}\)/.test(history),
    "批量归档只发一条 archiveSessions，由宿主选择 workspace/archiveAllSessions 或逐条归档",
  );
  assert.ok(
    /const visibleSelected = selectableIds\.filter\(\(sessionId\) => selected\.has\(sessionId\)\)/.test(history) &&
      /const selectedCount = visibleSelected\.length/.test(history),
    "批量数量与动作共用「当帧可见且可选」的选中集",
  );
  assert.ok(
    /post\(\{ type: "openSession", sessionId: session\.id \}\)/.test(history),
    "点历史行仍按 id 打开会话",
  );
  assert.ok(
    !/pickWorkspace|switchRoot|pickOtherRoot/.test(history),
    "历史抽屉不改空会话目录（不出现目录选择动作）",
  );
  const app = readFileSync(join(process.cwd(), "src", "webview", "App.tsx"), "utf8");
  assert.ok(/history=\{state\.history\}/.test(app), "App 把 state.history 交给历史抽屉");
}

console.log("historyDirectoryView.test: ok");
