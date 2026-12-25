/**
 * 标题上的会话类型标识：主会话是单个气泡，子代理是前后相叠的两个气泡。
 *
 * 1. 类型只认窗口绑定的 `subagent` 上下文，不从标题、树或 id 猜；
 * 2. 两个 SVG 真渲染，轮廓与路径不同，且都保持 24 视窗、14dp、装饰性隐藏；
 * 3. 标题栏把它放在标题前，两种标识沿用同一中性色，悬停与读屏名称有中英文两套；
 * 4. 预览页原有的 `?subagent=1` 夹具已经带 `state.subagent`，不需要另造状态。
 *
 * 运行：npm test。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MESSAGES } from "../src/webview/messages";
import { SessionMark, sessionMarkKind } from "../src/webview/sessionMark";

const read = (...parts: string[]): string => readFileSync(join(process.cwd(), ...parts), "utf8");
const app = read("src", "webview", "App.tsx");
const css = read("src", "webview", "styles", "app.css");
const preview = read("test", "preview.html");

// ---------- 1. 身份判据：只看窗口绑定的子代理上下文 ----------
{
  assert.equal(sessionMarkKind({}), "main", "没有 subagent 上下文的普通会话是主会话");
  assert.equal(sessionMarkKind({ subagent: undefined }), "main", "明确缺省仍是主会话");
  assert.equal(
    sessionMarkKind({
      subagent: { parentSessionId: "s1", parentTitle: "主会话", mode: "continuable", parentEntries: [] },
    }),
    "subagent",
    "带 subagent 上下文的是子代理会话",
  );
}
console.log("sessionMark: 只认窗口绑定的子代理上下文 ✓");

// ---------- 2. 两个图案真渲染，轮廓明显不同 ----------
{
  const main = renderToStaticMarkup(createElement(SessionMark, { kind: "main" }));
  const subagent = renderToStaticMarkup(createElement(SessionMark, { kind: "subagent" }));
  assert.match(main, /data-session-mark="main"/);
  assert.match(subagent, /data-session-mark="subagent"/);
  assert.notEqual(main, subagent, "主会话与子代理必须是两套可辨认的图案");
  assert.equal((main.match(/<path/g) ?? []).length, 2, "主会话保留单气泡 + 星芒");
  assert.equal((subagent.match(/<path/g) ?? []).length, 3, "子代理画前后两个气泡与前方星芒");
  for (const markup of [main, subagent]) {
    assert.match(markup, /viewBox="0 0 24 24"/);
    assert.match(markup, /aria-hidden="true"/);
    assert.match(markup, /focusable="false"/);
    assert.match(markup, /stroke="currentColor"/);
    assert.match(markup, /width:calc\(14 \* var\(--dp\)\)/);
  }
  assert.match(subagent, /M14\.5 8V6\.5/, "子代理的后方气泡保留独立轮廓");
  assert.match(subagent, /M10\.5 12\.5H17/, "子代理的前方气泡压在后一个气泡之前");
}
console.log("sessionMark: 单气泡与双气泡 SSR 轮廓、尺寸和装饰语义 ✓");

// ---------- 3. 标题栏接线、统一中性色与双语名称 ----------
{
  const kindAt = app.indexOf("const markKind = sessionMarkKind(state);");
  const brandAt = app.indexOf('className="header-brand"');
  const titleAt = app.indexOf("<SessionTitle state={state} agentsBusy={agentsBusy} />");
  assert.ok(kindAt > 0 && brandAt > kindAt && titleAt > brandAt, "标识按当前会话类型渲染在标题前方");
  assert.match(app, /data-session-kind=\{markKind\}/);
  assert.match(app, /role="img"/);
  assert.match(app, /aria-label=\{markLabel\}/);
  assert.match(app, /title=\{`DeepSeek Harness · \$\{markLabel\}`\}/);
  assert.match(app, /<SessionMark kind=\{markKind\} \/>/);
  assert.match(app, /markKind === "subagent" \? texts\.sessionKindSubagent : texts\.sessionKindMain/);
  assert.doesNotMatch(app, /function BrandMark\(/, "旧的全场景品牌标识已被会话类型标识替换");
  assert.doesNotMatch(app, /header-brand is-/, "主会话与子代理不再靠额外修饰类着色");
  assert.match(
    css,
    /\.header-brand\s*\{[^}]*color:\s*var\(--description\)/,
    "标识沿用标题栏的中性色，与其余会话界面按钮同一色调",
  );
  assert.doesNotMatch(css, /\.header-brand\.is-subagent/, "子代理标识不能另着强调色");
  assert.deepEqual(MESSAGES.sessionKindMain, { zh: "主会话", en: "Main session" });
  assert.deepEqual(MESSAGES.sessionKindSubagent, { zh: "子代理会话", en: "Subagent session" });
  assert.ok(
    preview.includes('if (query.get("subagent") === "1")') &&
      preview.includes("state.subagent = {"),
    "预览页的 ?subagent=1 夹具已有子代理上下文，可直接观察双气泡标识",
  );
}
console.log("sessionMark: 标题栏接线、统一中性色与中英文名称 ✓");
