/**
 * 专用工具行（Office / CUA / cua_run_code / timeline_tasks）的离线断言：
 *
 * 1. 纯模型：`extraToolOf` 的启用条件、参数推导、回执全量校验与运行态；
 * 2. 渲染：`extraHeading` 的标题 / 摘要 / 图标与 `ExtraToolBody` 的真实 SSR HTML
 *    （IN/OUT 卡、CUA 截图图库、媒体分区的 is-media 豁免、源码块、Timeline 任务卡的只读语义）；
 * 3. 样式不变量：`.row-body.tool-special` 的公共去框不在这里重复写。
 *
 * 不连接真实 DSH、不启动浏览器、不消耗模型 token。
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCallView } from "../src/shared/chat";
import type { ToolCardFacts } from "../src/shared/toolCard";
import {
  cuaActionModel,
  extraExpandable,
  extraToolOf,
  timelineReceiptOf,
  type ExtraToolView,
  type TimelineTaskReceipt,
} from "../src/shared/extraTools";
import { keyChord, keyPlatformOf, modifiedLabel } from "../src/shared/cuaKeys";

// `bridge.ts` / `localImages` 在模块求值期可能挂 window 监听；无头环境补最小实现。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { ExtraToolBody, extraHeading } = await import("../src/webview/components/ExtraTools");
const { TextsContext, dictionaryFor } = await import("../src/webview/texts");

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

function facts(
  name: string,
  args: unknown,
  options: Partial<ToolCardFacts> & { output?: string } = {},
): ToolCardFacts {
  const rawArgs = options.argsRaw ?? JSON.stringify(args);
  const output = options.output ?? "";
  return {
    name,
    argsRaw: rawArgs,
    output,
    content: options.content ?? (output === "" ? [] : [{ type: "text", text: output }]),
    meta: options.meta,
    isError: options.isError === true,
    interrupted: options.interrupted === true,
    settled: options.settled !== false,
    ...(options.sessionCwd === undefined ? {} : { sessionCwd: options.sessionCwd }),
    ...(options.exitCode === undefined ? {} : { exitCode: options.exitCode }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.parentCallId === undefined ? {} : { parentCallId: options.parentCallId }),
  };
}

function toolWith(extra: ExtraToolView, overrides: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: "call-extra",
    name: "tool",
    title: "",
    status: "ok",
    ...overrides,
    extra,
  } as ToolCallView;
}

function renderBody(view: ExtraToolView, tool: ToolCallView, texts = zh): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(ExtraToolBody, { view, tool }),
    ),
  );
}

// ==================== 1. Office ====================

{
  const view = extraToolOf(
    facts(
      "document_render",
      { input: "D:\\work\\report.docx" },
      {
        output: "Rendered 3 pages",
        content: [
          { type: "text", text: "Rendered 3 pages" },
          { type: "text", text: "Saved preview" },
          { type: "image", attachment: { attachmentId: "sha256:x", width: 800, height: 600, bytes: 100 } },
        ],
        meta: { path: "D:\\work\\report.docx" },
        sessionCwd: "D:\\work",
      },
    ),
  );
  assert.ok(view && view.kind === "office");
  assert.strictEqual(view.action, "render");
  assert.strictEqual(view.state, "ok");
  assert.strictEqual(view.summary, "report.docx", "输入路径相对会话目录缩短");
  assert.strictEqual(view.filePath, "D:\\work\\report.docx", "结算 meta 的绝对 path 是可打开目标");
  assert.strictEqual(view.output, "Rendered 3 pages\nSaved preview", "只取 text 块，忽略页面图片");
  assert.strictEqual(view.errorSummary, undefined);
  assert.strictEqual(extraExpandable(view), true);
  console.log("extraTools: Office 渲染行取输入路径与 text 块，不显示页面图片 ✓");
}

{
  const convert = extraToolOf(
    facts("office_convert", { input: "D:\\work\\sheet.xlsx", format: "pdf" }, { sessionCwd: "D:\\work", settled: false }),
  );
  assert.ok(convert && convert.kind === "office");
  assert.strictEqual(convert.action, "convert", "早期 office_* 名称同样映射到 Office 行");
  assert.strictEqual(convert.summary, "sheet.xlsx → pdf", "转换摘要是 输入 → 格式");
  assert.strictEqual(convert.filePath, "D:\\work\\sheet.xlsx", "运行中绝对参数即可打开");
  assert.strictEqual(convert.state, "running");
  assert.strictEqual(convert.output, undefined);
  assert.strictEqual(extraExpandable(convert), false, "运行中 Office 行无展开体");

  const recalc = extraToolOf(
    facts("document_recalculate", { input: "/w/book.xlsx", format: "xlsx" }, { sessionCwd: "/w", settled: false }),
  );
  assert.ok(recalc && recalc.kind === "office");
  assert.strictEqual(recalc.action, "recalculate");
  assert.strictEqual(recalc.summary, "book.xlsx → xlsx");

  const render = extraToolOf(
    facts("document_render", { input: "/w/a.docx", format: "pdf" }, { sessionCwd: "/w", settled: false }),
  );
  assert.ok(render && render.kind === "office");
  assert.strictEqual(render.summary, "a.docx", "render 不缀 format");

  assert.strictEqual(extraToolOf(facts("document_unknown", { input: "/w/a" })), undefined);
  for (const name of ["constructor", "toString", "__proto__"]) {
    assert.strictEqual(extraToolOf(facts(name, { input: "/w/a" })), undefined);
  }
  assert.strictEqual(extraToolOf(facts("read", { file_path: "/w/a" })), undefined);
  console.log("extraTools: Office 转换/重算摘要与旧名称 ✓");
}

{
  // 半截参数：摘要为空、没有可打开目标；仍保留 Office 行。
  const partial = extraToolOf(facts("document_render", {}, { argsRaw: '{"input":"D:\\\\wo', settled: false }));
  assert.ok(partial && partial.kind === "office");
  assert.strictEqual(partial.summary, "");
  assert.strictEqual(partial.filePath, undefined);

  // 相对参数：摘要照常缩短，但不能成为可打开目标。
  const relative = extraToolOf(
    facts("document_render", { input: "docs/a.docx" }, { sessionCwd: "/w", meta: { path: "docs/a.docx" } }),
  );
  assert.ok(relative && relative.kind === "office");
  assert.strictEqual(relative.summary, "docs/a.docx");
  assert.strictEqual(relative.filePath, undefined, "相对路径 / 相对 meta.path 都不算打开目标");

  // 记录值优先于参数；记录值非法时退回绝对参数。
  const recorded = extraToolOf(
    facts("document_render", { input: "/w/input.docx" }, { meta: { path: "/real/output.docx" } }),
  );
  assert.ok(recorded && recorded.kind === "office");
  assert.strictEqual(recorded.filePath, "/real/output.docx");
  const badRecorded = extraToolOf(
    facts("document_render", { input: "/w/input.docx" }, { meta: { path: "relative.docx" } }),
  );
  assert.ok(badRecorded && badRecorded.kind === "office");
  assert.strictEqual(badRecorded.filePath, "/w/input.docx");

  // Windows 与 POSIX 绝对形态都认（不依赖宿主平台）。
  const windows = extraToolOf(facts("document_render", { input: "C:\\a\\b.docx" }));
  assert.ok(windows && windows.kind === "office");
  assert.strictEqual(windows.filePath, "C:\\a\\b.docx");
  console.log("extraTools: Office 参数未完整 / 相对路径 / 记录值优先级 ✓");
}

{
  const failed = extraToolOf(
    facts(
      "document_convert",
      { input: "/w/a.docx", format: "pdf" },
      {
        isError: true,
        output: "Error: source not found\nstack line",
        content: [{ type: "text", text: "Error: source not found\nstack line" }],
      },
    ),
  );
  assert.ok(failed && failed.kind === "office");
  assert.strictEqual(failed.state, "error");
  assert.strictEqual(failed.output, "Error: source not found\nstack line");
  assert.strictEqual(failed.errorSummary, "Error: source not found", "错误摘要取通用结果文本首行");

  const interrupted = extraToolOf(
    facts("document_render", { input: "/w/a.docx" }, { interrupted: true, isError: false }),
  );
  assert.ok(interrupted && interrupted.kind === "office");
  assert.strictEqual(interrupted.state, "stopped");

  // 只有图片块：Office 不显示正文（官方 extractTextContent 为空即无输出）。
  const imageOnly = extraToolOf(
    facts("document_render", { input: "/w/a.docx" }, {
      content: [{ type: "image", attachment: { attachmentId: "sha256:x", width: 10, height: 10, bytes: 5 } }],
    }),
  );
  assert.ok(imageOnly && imageOnly.kind === "office");
  assert.strictEqual(imageOnly.output, undefined);
  assert.strictEqual(extraExpandable(imageOnly), false, "只有图片的 Office 结果没有展开体");
  console.log("extraTools: Office 错误/中断状态与纯图片结果 ✓");
}

// ==================== 2. CUA 动作模型 ====================

{
  // 基本动作与鼠标键、点击次数、按住时长。
  assert.deepStrictEqual(cuaActionModel({ method: "click", params: {} }), {
    kind: "click",
    modifiers: [],
    detail: { type: "none" },
  });
  assert.strictEqual(cuaActionModel({ method: "click", params: { mouseButton: "right" } }).kind, "rightClick");
  assert.strictEqual(cuaActionModel({ method: "click", params: { mouseButton: "middle" } }).kind, "middleClick");
  assert.strictEqual(cuaActionModel({ method: "click", params: { mouseButton: "weird" } }).kind, "click");
  assert.strictEqual(cuaActionModel({ method: "click", params: { clickCount: 2 } }).kind, "doubleClick");
  assert.strictEqual(cuaActionModel({ method: "click", params: { clickCount: 2, holdMs: 100 } }).kind, "doubleClickAndHold");
  assert.strictEqual(cuaActionModel({ method: "click", params: { clickCount: 2, holdMs: 0 } }).kind, "doubleClick");
  assert.strictEqual(cuaActionModel({ method: "click", params: { holdMs: 500 } }).kind, "clickAndHold");
  assert.strictEqual(cuaActionModel({ method: "click", params: { mouseButton: "right", holdMs: 1 } }).kind, "rightClickAndHold");
  assert.strictEqual(cuaActionModel({ method: "drag", params: { mouseButton: "right" } }).kind, "rightDrag");
  assert.strictEqual(cuaActionModel({ method: "drag", params: { mouseButton: "middle" } }).kind, "middleDrag");
  assert.strictEqual(cuaActionModel({ method: "drag", params: {} }).kind, "drag");

  // 修饰键只属于 click / drag。
  const ctrlClick = cuaActionModel({ method: "click", params: { modifiers: ["ctrl", "shift"] } });
  assert.deepStrictEqual(ctrlClick.modifiers, ["ctrl", "shift"]);
  assert.deepStrictEqual(
    cuaActionModel({ method: "typeText", params: { text: "hi", modifiers: ["ctrl"] } }).modifiers,
    [],
    "输入文本的修饰键不进入动作标签",
  );

  // invoke / 查找应用 / 读取状态 / 选文本。
  assert.deepStrictEqual(cuaActionModel({ method: "invoke", params: { action: "press" } }), {
    kind: "performAction",
    modifiers: [],
    detail: { type: "none" },
  });
  assert.strictEqual(cuaActionModel({ method: "findApps", params: { query: "" } }).kind, "findAllApps");
  assert.strictEqual(cuaActionModel({ method: "findApps", params: { query: null } }).kind, "findAllApps");
  assert.deepStrictEqual(cuaActionModel({ method: "findApps", params: { query: "notes" } }).detail, {
    type: "text",
    text: "notes",
  });
  assert.strictEqual(cuaActionModel({ method: "getState", params: {} }).kind, "getAppState");
  assert.strictEqual(cuaActionModel({ method: "getState", params: { windowId: "w1" } }).kind, "getState");
  assert.strictEqual(cuaActionModel({ method: "getState", params: { showDiff: true } }).kind, "getAppStateChanges");
  assert.strictEqual(
    cuaActionModel({ method: "getState", params: { windowId: "w1", showDiff: true } }).kind,
    "getStateChanges",
  );
  assert.strictEqual(cuaActionModel({ method: "selectText", params: {} }).kind, "selectText");
  assert.strictEqual(
    cuaActionModel({ method: "selectText", params: { selectionType: "cursor_before" } }).kind,
    "placeCursorBefore",
  );
  assert.strictEqual(
    cuaActionModel({ method: "selectText", params: { selectionType: "cursor_after" } }).kind,
    "placeCursorAfter",
  );
  assert.strictEqual(
    cuaActionModel({ method: "selectText", params: { selectionType: "other" } }).kind,
    "selectText",
  );

  // 按住 / 松开。
  assert.strictEqual(
    cuaActionModel({ method: "toggleMouse", params: { direction: "down", mouseButton: "right" } }).kind,
    "rightMouseDown",
  );
  assert.strictEqual(
    cuaActionModel({ method: "toggleMouse", params: { direction: "up", mouseButton: "middle" } }).kind,
    "middleMouseUp",
  );
  assert.strictEqual(cuaActionModel({ method: "sendKeyEvent", params: { direction: "down", key: "a" } }).kind, "keyDown");
  assert.strictEqual(cuaActionModel({ method: "sendKeyEvent", params: { direction: "up", key: "a" } }).kind, "keyUp");
  const badDirection = cuaActionModel({ method: "sendKeyEvent", params: { direction: "left", key: "a" } });
  assert.strictEqual(badDirection.kind, undefined);
  assert.deepStrictEqual(badDirection.detail, { type: "plain", text: "sendKeyEvent" });

  // 未知方法 / 缺方法 / 非对象 params。
  const unknown = cuaActionModel({ method: "fly", params: {} });
  assert.strictEqual(unknown.kind, undefined);
  assert.deepStrictEqual(unknown.detail, { type: "plain", text: "fly" });
  assert.deepStrictEqual(cuaActionModel({}), { kind: undefined, modifiers: [], detail: { type: "none" } });
  assert.deepStrictEqual(cuaActionModel(undefined), { kind: undefined, modifiers: [], detail: { type: "none" } });
  assert.strictEqual(cuaActionModel({ method: "click", params: [] }).kind, "click");
  assert.strictEqual(cuaActionModel({ method: "click", params: "x" }).kind, "click");
  console.log("extraTools: CUA 动作身份（鼠标键 / 按住 / 状态读取 / 按住输入）✓");
}

{
  // 文本摘要：首行、200 字符、省略号、引号。
  const long = `${"a".repeat(205)}\nsecond line`;
  const typed = cuaActionModel({ method: "typeText", params: { text: long } });
  assert.strictEqual(typed.detail.type, "text");
  assert.strictEqual((typed.detail as { text: string }).text, `${"a".repeat(200)}…`);
  const multiline = cuaActionModel({ method: "paste", params: { text: "first\nsecond" } });
  assert.deepStrictEqual(multiline.detail, { type: "text", text: "first…" });
  const short = cuaActionModel({ method: "selectText", params: { text: "abc" } });
  assert.deepStrictEqual(short.detail, { type: "text", text: "abc" });
  const exact = cuaActionModel({ method: "typeText", params: { text: "b".repeat(200) } });
  assert.strictEqual((exact.detail as { text: string }).text.length, 200, "恰好 200 字符不加省略号");
  const setNumber = cuaActionModel({ method: "setValue", params: { value: { a: 1 } } });
  assert.deepStrictEqual(setNumber.detail, { type: "plain", text: '{"a":1}' }, "非字符串值用紧凑 JSON");
  assert.deepStrictEqual(cuaActionModel({ method: "setValue", params: { value: 42 } }).detail, {
    type: "plain",
    text: "42",
  });
  assert.deepStrictEqual(cuaActionModel({ method: "setValue", params: {} }).detail, { type: "none" });
  assert.deepStrictEqual(cuaActionModel({ method: "getApp", params: { selector: "app-1" } }).detail, {
    type: "plain",
    text: "app-1",
  });
  console.log("extraTools: CUA 文本摘要截首行 / 200 字符 / 引号数据 ✓");
}

{
  // 滚动方向与行数。
  const down = cuaActionModel({ method: "scroll", params: { deltaLinesY: -3 } });
  assert.deepStrictEqual(down.detail, { type: "scroll", x: 0, y: -3 });
  assert.strictEqual(cuaActionModel({ method: "scroll", params: {} }).detail.type, "none");
  assert.deepStrictEqual(cuaActionModel({ method: "scroll", params: { deltaLinesX: 2, deltaLinesY: 1 } }).detail, {
    type: "scroll",
    x: 2,
    y: 1,
  });
  console.log("extraTools: CUA 滚动详情（方向 / 行数）✓");
}

// ==================== 3. CUA 按键记法 ====================

{
  assert.strictEqual(keyPlatformOf(["command", "shift"]), "macos");
  assert.strictEqual(keyPlatformOf(["win", "shift"]), "windows");
  assert.strictEqual(keyPlatformOf(["ctrl", "shift"]), undefined);
  assert.strictEqual(keyChord(["ctrl", "shift"], "s", "windows"), "Ctrl+Shift+S");
  assert.strictEqual(keyChord(["shift", "command"], "s", "macos"), "⇧⌘S");
  assert.strictEqual(keyChord(["command", "fn"], "s", "macos"), "Fn ⌘S");
  assert.strictEqual(keyChord(["ctrl", "ctrl", "alt"], "a", "windows"), "Ctrl+Alt+A");
  assert.strictEqual(keyChord(["ctrl"], "enter", "windows"), "Ctrl+Enter");
  assert.strictEqual(keyChord(["ctrl"], "enter", "macos"), "⌃Return");
  assert.strictEqual(keyChord([], "backspace", "windows"), "Backspace");
  assert.strictEqual(keyChord([], "backspace", "macos"), "Delete");
  assert.strictEqual(keyChord([], "delete", "windows"), "Delete");
  assert.strictEqual(keyChord([], "kp_add", "windows"), "Numpad +");
  assert.strictEqual(keyChord([], "f12", "windows"), "F12");
  assert.strictEqual(keyChord([], "left_arrow", "windows"), "←");
  assert.strictEqual(keyChord([], "ß", "windows"), "ß", "大写形态更长时保留原样");
  assert.strictEqual(keyChord(["weird"], "a", "windows"), "Weird+A", "未知修饰键首字母大写并跟随");
  assert.strictEqual(modifiedLabel(["ctrl"], "Click", "windows"), "Ctrl+Click");
  assert.strictEqual(modifiedLabel(["command"], "Click", "macos"), "⌘ Click");
  assert.strictEqual(modifiedLabel([], "Click", "windows"), "Click");
  console.log("extraTools: CUA 按键记法（Windows/macOS、别名、小键盘、未知键）✓");
}

// ==================== 4. CUA 视图与行头 ====================

{
  const factsClick = facts(
    "cua",
    { method: "click", params: { mouseButton: "right", modifiers: ["ctrl"] } },
    { output: "clicked", content: [{ type: "text", text: "clicked" }] },
  );
  const view = extraToolOf(factsClick);
  assert.ok(view && view.kind === "cua");
  assert.strictEqual(view.state, "ok");
  assert.strictEqual(view.action, "rightClick");
  assert.deepStrictEqual(view.modifiers, ["ctrl"]);
  assert.strictEqual(view.argsRaw, factsClick.argsRaw);
  assert.deepStrictEqual(view.result, [{ type: "text", text: "clicked" }]);
  assert.strictEqual(extraExpandable(view), true);

  const headingZh = extraHeading(toolWith(view), zh);
  assert.ok(headingZh);
  assert.strictEqual(headingZh.title, "Ctrl+右键点击");
  assert.strictEqual(headingZh.detail, undefined);
  assert.ok(headingZh.icon, "CUA 行头带动作图标");
  const headingEn = extraHeading(toolWith(view), en);
  assert.strictEqual(headingEn?.title, "Ctrl+Right-click");

  const iconHtml = renderToStaticMarkup(createElement("span", null, headingZh.icon));
  assert.ok(iconHtml.includes("<svg"), "CUA 动作图标渲染为 SVG");
  console.log("extraTools: CUA 行头（标签 + 修饰键前缀 + 图标）✓");
}

{
  const headingOf = (args: Record<string, unknown>, texts = en) => {
    const view = extraToolOf(facts("cua", args));
    assert.ok(view && view.kind === "cua");
    return extraHeading(toolWith(view), texts);
  };
  assert.strictEqual(headingOf({ method: "typeText", params: { text: "hello\nworld" } })?.title, "Type text");
  assert.strictEqual(headingOf({ method: "typeText", params: { text: "hello\nworld" } })?.detail, "“hello…”");
  assert.strictEqual(headingOf({ method: "findApps", params: { query: "" } })?.title, "List all apps");
  assert.strictEqual(headingOf({ method: "findApps", params: { query: "" } })?.detail, undefined);
  assert.strictEqual(headingOf({ method: "findApps", params: { query: "notes" } })?.detail, "“notes”");
  assert.strictEqual(headingOf({ method: "invoke", params: {} })?.title, "Perform action");
  assert.strictEqual(headingOf({ method: "getApp", params: { selector: "notes" } })?.detail, "notes");
  assert.strictEqual(headingOf({ method: "pressKey", params: { modifiers: ["command", "shift"], key: "s" } })?.detail, "⇧⌘S");
  assert.strictEqual(headingOf({ method: "pressKey", params: { modifiers: ["ctrl", "shift"], key: "s" } })?.detail, "Ctrl+Shift+S");
  assert.strictEqual(headingOf({ method: "pressKey", params: { key: "enter" } })?.detail, "Enter");
  assert.strictEqual(headingOf({ method: "scroll", params: { deltaLinesY: -3 } })?.detail, "Down 3 lines");
  assert.strictEqual(headingOf({ method: "scroll", params: { deltaLinesY: 1 } })?.detail, "Up 1 line");
  assert.strictEqual(headingOf({ method: "scroll", params: { deltaLinesX: -2 } })?.detail, "Right 2 lines");
  assert.strictEqual(headingOf({ method: "scroll", params: { deltaLinesX: 1 } })?.detail, "Left 1 line");
  assert.strictEqual(
    headingOf({ method: "scroll", params: { deltaLinesX: 2, deltaLinesY: -3 } })?.detail,
    "Down 3 lines, Left 2 lines",
  );
  assert.strictEqual(
    headingOf({ method: "scroll", params: { deltaLinesX: 2, deltaLinesY: -3 } }, zh)?.detail,
    "向下 3 行，向左 2 行",
  );
  assert.strictEqual(headingOf({ method: "scroll", params: { deltaLinesX: 2, deltaLinesY: -3 } }, zh)?.title, "滚动");
  assert.strictEqual(headingOf({ method: "scroll", params: {} })?.detail, undefined);
  assert.strictEqual(headingOf({ method: "typeText", params: { text: "你好" } }, zh)?.detail, "“你好”");
  assert.strictEqual(headingOf({ method: "fly", params: {} })?.title, "Computer use");
  assert.strictEqual(headingOf({ method: "fly", params: {} })?.detail, "fly");
  assert.strictEqual(headingOf({})?.title, "Computer use");
  assert.strictEqual(headingOf({})?.detail, undefined);
  assert.strictEqual(headingOf({ method: "screenshot", params: {} })?.title, "Take screenshot");
  assert.strictEqual(headingOf({ method: "click", params: { mouseButton: "middle" } })?.title, "Middle-click");
  assert.strictEqual(headingOf({ method: "click", params: { clickCount: 2, holdMs: 10 } })?.title, "Double-click and hold");
  assert.strictEqual(headingOf({ method: "setValue", params: { value: "abc" } })?.detail, "“abc”");
  assert.strictEqual(headingOf({ method: "selectText", params: { selectionType: "cursor_before", text: "x" } })?.title, "Place cursor before");
  console.log("extraTools: CUA 中英标题与参数摘要（引号 / 按键 / 滚动 / 未知方法）✓");
}

{
  // 四态：运行中、成功、失败、中断。
  const running = extraToolOf(
    facts("cua", { method: "pressKey", params: { key: "a" } }, { settled: false }),
  );
  assert.ok(running && running.kind === "cua");
  assert.strictEqual(running.state, "running");
  assert.deepStrictEqual(running.result, []);
  assert.strictEqual(extraExpandable(running), true);
  const runningHeading = extraHeading(toolWith(running, { status: "running" }), en);
  assert.strictEqual(runningHeading?.title, "Press key");
  assert.strictEqual(runningHeading?.detail, "A");
  assert.strictEqual(extraHeading(toolWith(running, { status: "pending" }), en)?.detail, undefined, "未派发时无摘要");

  const failed = extraToolOf(
    facts("cua", { method: "click", params: {} }, {
      isError: true,
      output: "element not found\nstack",
      content: [{ type: "text", text: "element not found\nstack" }],
    }),
  );
  assert.ok(failed && failed.kind === "cua");
  assert.strictEqual(failed.state, "error");
  const failedHeading = extraHeading(toolWith(failed, { status: "error" }), en);
  assert.strictEqual(failedHeading?.title, "Click");
  assert.strictEqual(failedHeading?.detail, "Failed: element not found");
  assert.strictEqual(extraHeading(toolWith(failed, { status: "error" }), zh)?.detail, "失败：element not found");

  const failedEmpty = extraToolOf(
    facts("cua", { method: "click", params: {} }, { isError: true, content: [], output: "" }),
  );
  assert.ok(failedEmpty && failedEmpty.kind === "cua");
  assert.strictEqual(extraHeading(toolWith(failedEmpty, { status: "error" }), en)?.detail, "Failed");

  const stopped = extraToolOf(
    facts("cua", { method: "click", params: {} }, { interrupted: true, isError: false }),
  );
  assert.ok(stopped && stopped.kind === "cua");
  assert.strictEqual(stopped.state, "stopped");
  assert.strictEqual(extraHeading(toolWith(stopped, { status: "stopped" }), en)?.detail, "Stopped");
  assert.strictEqual(extraHeading(toolWith(stopped, { status: "stopped" }), zh)?.detail, "已停止");
  console.log("extraTools: CUA 运行/成功/失败/中断四态与摘要 ✓");
}

{
  // 结果块投影：text / image 元数据 / other；绝不把图片字节带进视图。
  const view = extraToolOf(
    facts("cua", { method: "screenshot", params: {} }, {
      output: "ignored",
      content: [
        { type: "text", text: "Captured" },
        {
          type: "image",
          attachment: {
            attachmentId: "sha256:abc",
            name: "shot.png",
            width: 800,
            height: 600,
            bytes: 1234,
            dataUrl: "data:image/png;base64,BASE64_SHOULD_NOT_LEAK",
          },
        },
        { type: "weird", value: 1 },
        { type: "image", attachment: { attachmentId: "bad", width: -1, height: 1, bytes: 1 } },
      ],
    }),
  );
  assert.ok(view && view.kind === "cua");
  assert.deepStrictEqual(view.result, [
    { type: "text", text: "Captured" },
    { type: "image", attachmentId: "sha256:abc", name: "shot.png", width: 800, height: 600, bytes: 1234 },
    { type: "other", json: '{\n  "type": "weird",\n  "value": 1\n}' },
    { type: "other", json: '{\n  "type": "image",\n  "attachment": {\n    "attachmentId": "bad",\n    "width": -1,\n    "height": 1,\n    "bytes": 1\n  }\n}' },
  ]);
  assert.ok(!JSON.stringify(view).includes("BASE64_SHOULD_NOT_LEAK"), "视图里没有图片 base64");
  assert.ok(!JSON.stringify(view).includes("data:image"), "视图里没有 data URL");

  // 旧记录只有 output：退回正文。
  const legacy = extraToolOf(
    facts("cua", { method: "click", params: {} }, { output: "done", content: undefined }),
  );
  assert.ok(legacy && legacy.kind === "cua");
  assert.deepStrictEqual(legacy.result, [{ type: "text", text: "done" }]);

  // 空参数、空结果：不可展开。
  const empty = extraToolOf(
    facts("cua", {}, { argsRaw: "", content: [{ type: "text", text: "" }] }),
  );
  assert.ok(empty && empty.kind === "cua");
  assert.strictEqual(extraExpandable(empty), false);
  console.log("extraTools: CUA 结果块投影（图片仅元数据、无 base64）✓");
}

// ==================== 5. cua_run_code ====================

{
  const code = 'const app = await cua.getApp("notes")\nawait cua.click({ window: app })';
  const running = extraToolOf(facts("cua_run_code", { code }, { settled: false }));
  assert.ok(running && running.kind === "cua_run_code");
  assert.strictEqual(running.state, "running");
  assert.strictEqual(running.body, code, "运行中即显示代码正文");
  assert.deepStrictEqual(running.result, []);
  assert.strictEqual(extraExpandable(running), true);
  const heading = extraHeading(toolWith(running, { status: "running" }), en);
  assert.deepStrictEqual(heading, { title: "Code" }, "源码行标题 Code，无摘要，无图标覆盖");
  assert.deepStrictEqual(extraHeading(toolWith(running), zh), { title: "代码" });

  // 官方 ProgramCallRow：程序行的标题是参数里的 description（首行），不是通用「代码」。
  const described = extraToolOf(
    facts("cua_run_code", { description: "Capture the window\nMore detail", code }, { settled: false }),
  );
  assert.ok(described && described.kind === "cua_run_code");
  assert.strictEqual(described.description, "Capture the window", "description 只取首行");
  assert.deepStrictEqual(extraHeading(toolWith(described, { status: "running" }), en), { title: "Capture the window" });
  assert.deepStrictEqual(extraHeading(toolWith(described), zh), { title: "Capture the window" });
  assert.strictEqual(extraHeading(toolWith(described), zh)?.detail, undefined, "成功 / 运行中的程序行不带摘要");

  const ok = extraToolOf(
    facts("cua_run_code", { code }, {
      output: "clicked\nnext",
      content: [{ type: "text", text: "clicked\nnext" }, { type: "image", attachment: { attachmentId: "sha256:i", name: "shot.png", width: 800, height: 600, bytes: 1234 } }],
    }),
  );
  assert.ok(ok && ok.kind === "cua_run_code");
  assert.strictEqual(ok.state, "ok");
  assert.strictEqual(ok.body, code);
  assert.strictEqual(ok.result.length, 2);
  assert.strictEqual(ok.result[1].type, "image");
  assert.strictEqual(extraHeading(toolWith(ok), en)?.detail, undefined);

  const failed = extraToolOf(
    facts("cua_run_code", { code }, {
      isError: true,
      output: "TypeError: bad\n    at line 2",
      content: [{ type: "text", text: "TypeError: bad\n    at line 2" }],
    }),
  );
  assert.ok(failed && failed.kind === "cua_run_code");
  assert.strictEqual(failed.state, "error");
  assert.strictEqual(extraHeading(toolWith(failed, { status: "error" }), en)?.detail, "TypeError: bad");
  const failedDescribed = extraToolOf(
    facts("cua_run_code", { description: "Capture the window", code }, {
      isError: true,
      output: "TypeError: bad\n    at line 2",
      content: [{ type: "text", text: "TypeError: bad\n    at line 2" }],
    }),
  );
  assert.ok(failedDescribed && failedDescribed.kind === "cua_run_code");
  assert.deepStrictEqual(extraHeading(toolWith(failedDescribed, { status: "error" }), en), {
    title: "Capture the window",
    detail: "TypeError: bad",
  });

  const stopped = extraToolOf(facts("cua_run_code", { code }, { interrupted: true }));
  assert.ok(stopped && stopped.kind === "cua_run_code");
  assert.strictEqual(stopped.state, "stopped");
  assert.strictEqual(extraHeading(toolWith(stopped, { status: "stopped" }), en)?.detail, undefined);

  // 没有 code 的参数 / 半截 JSON / 空参数。
  const noCode = extraToolOf(facts("cua_run_code", { description: "x" }));
  assert.ok(noCode && noCode.kind === "cua_run_code");
  assert.strictEqual(noCode.body, '{\n  "description": "x"\n}');
  assert.strictEqual(noCode.description, "x");
  const partial = extraToolOf(facts("cua_run_code", {}, { argsRaw: '{"code":"const x', settled: false }));
  assert.ok(partial && partial.kind === "cua_run_code");
  assert.strictEqual(partial.body, '{"code":"const x');
  const empty = extraToolOf(facts("cua_run_code", {}, { argsRaw: "", content: [] }));
  assert.ok(empty && empty.kind === "cua_run_code");
  assert.strictEqual(empty.body, undefined);
  assert.strictEqual(extraExpandable(empty), false);

  // 结果含图片：OUT 文本保留名称与尺寸；图库由 ExtraToolBody 追加（SSR 断言）。
  const withImage = extraToolOf(
    facts("cua_run_code", { code }, {
      content: [
        { type: "text", text: "Captured" },
        { type: "image", attachment: { attachmentId: "sha256:i", name: "shot.png", width: 800, height: 600, bytes: 1234 } },
      ],
    }),
  );
  assert.ok(withImage && withImage.kind === "cua_run_code");
  const tool = toolWith(withImage, { images: ["data:image/png;base64,AAA"] });
  const html = renderBody(withImage, tool, zh);
  assert.ok(html.includes("tool-section code-block"), "源码是统一外框内的一个分区");
  assert.ok(html.includes("源代码"), "源码段抬头直接显示「源代码」，不依赖额外点击");
  const headingAt = html.indexOf("源代码");
  const codeAt = html.indexOf("const app = await cua.getApp");
  const outAt = html.indexOf('class="tool-section io-section"');
  assert.ok(headingAt >= 0 && codeAt > headingAt && outAt > codeAt, "顺序为源码段抬头 → 源码 → 输出段");
  assert.ok(html.includes("tool-section-head") && html.includes("tool-section-body"), "源码段有固定抬头与独立滚动正文");
  assert.ok(html.includes('class="tool-section io-section"'), "输出段是同一外框里的相邻 section");
  assert.ok(html.includes("typescript"), "源码块语言为 typescript");
  assert.ok(html.includes("const app = await cua.getApp"), "代码正文保留");
  assert.ok(html.includes("shot.png (800x600px，1234 字节)"), "OUT 文本里图片显示名称与尺寸");
  assert.ok(html.includes('class="tool-section-body io-body is-media"'), "图文混合只让正文限高滚动");
  assert.ok(html.indexOf("Captured") >= 0 && html.indexOf("Captured") < html.indexOf("row-body-images"), "正文在图库前");
  assert.ok(html.includes("row-body-images") && html.includes("<img"), "结果图片仍由现有图库显示");
  assert.ok(html.includes("输出") && !html.includes(">输入<"), "源码行只显示 OUT，不重复显示 IN");
  console.log("extraTools: cua_run_code 源码 + OUT + 结果图库 ✓");
}

// ==================== 6. timeline_tasks 回执校验 ====================

const RECEIPT: TimelineTaskReceipt = {
  version: 1,
  tree: "tree-1",
  title: "Ship release",
  branch: "main",
  at: 1_700_000_000_000,
  previousAt: 1_700_000_000_000 - 2 * 60 * 60 * 1000 - 15 * 60 * 1000,
  before: 0.25,
  after: 0.75,
  total: 4,
  tasks: [
    { id: "task-1", title: "Write tests", note: "unit + DOM", status: "done", before: 0.5, after: 1 },
    { id: "task-2", title: "Wire rows", note: "", status: "active", before: 0, after: 0.5 },
    { id: "task-3", title: "Review", note: "blocked by CI", status: "blocked", before: 0.25, after: 0.25 },
  ],
};

{
  const view = extraToolOf(
    facts("timeline_tasks", {}, { meta: { timeline: RECEIPT }, output: "Updated" }),
  );
  assert.ok(view && view.kind === "timeline_tasks");
  assert.deepStrictEqual(view.receipt, RECEIPT);
  assert.strictEqual(extraExpandable(view), true);
  const heading = extraHeading(toolWith(view), zh);
  assert.deepStrictEqual(heading, { title: "更新任务进展", detail: "Ship release · 25.00% → 75.00%" });
  assert.strictEqual(extraHeading(toolWith(view), en)?.title, "Update task progress");
  assert.strictEqual(extraHeading(toolWith(view), en)?.detail, "Ship release · 25.00% → 75.00%");
  // 展开后行头只保留标题，不再重复任务名与百分比（官方 TaskCard 的展开态）。
  assert.deepStrictEqual(extraHeading(toolWith(view), zh, true), { title: "更新任务进展" });
  assert.strictEqual(extraHeading(toolWith(view), en, true)?.detail, undefined);
  assert.deepStrictEqual(extraHeading(toolWith(view), en, true), { title: "Update task progress" });

  // 相同显示精度只显示后值。
  const same = { ...RECEIPT, before: 0.50011, after: 0.50012 };
  const sameView = extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: same } }));
  assert.ok(sameView && sameView.kind === "timeline_tasks");
  assert.strictEqual(extraHeading(toolWith(sameView), zh)?.detail, "Ship release · 50.01%");
  assert.strictEqual(extraHeading(toolWith(sameView), zh, true)?.detail, undefined);

  // trim 后的 id 是解析值。
  const trimmed = extraToolOf(
    facts("timeline_tasks", {}, {
      meta: { timeline: { ...RECEIPT, tree: "  tree-1  ", tasks: [{ ...RECEIPT.tasks[0], id: " task-1 " }] } },
    }),
  );
  assert.ok(trimmed && trimmed.kind === "timeline_tasks");
  assert.strictEqual(trimmed.receipt.tree, "tree-1");
  assert.strictEqual(trimmed.receipt.tasks[0].id, "task-1");
  console.log("extraTools: timeline_tasks 合法回执折出任务卡与折叠摘要 ✓");
}

{
  // 启用条件：仅成功、未中断、带合法回执。
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT }, settled: false })), undefined);
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT }, isError: true })), undefined);
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT }, interrupted: true })), undefined);
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {})), undefined, "没有 meta 保持通用");
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: null })), undefined);
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: {} })), undefined, "缺 timeline 字段保持通用");
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: null } })), undefined, "null 回执保持通用");
  assert.strictEqual(extraToolOf(facts("timeline_tasks", {}, { meta: [] })), undefined);
  // 外层 meta 的未知字段被 zod 默认剥离，不影响启用。
  assert.ok(extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT, other: 1 } })));
  console.log("extraTools: timeline_tasks 仅成功且带合法回执才启用 ✓");
}

{
  // taskReceiptSchema 全量校验（strict、范围、refine、trim）。
  const valid = (patch: Record<string, unknown>) => timelineReceiptOf({ ...RECEIPT, ...patch });
  const validTask = (patch: Record<string, unknown>) =>
    timelineReceiptOf({ ...RECEIPT, tasks: [{ ...RECEIPT.tasks[0], ...patch }] });
  const cases: Array<[string, TimelineTaskReceipt | undefined]> = [
    ["原样合法", timelineReceiptOf(RECEIPT)],
    ["version 必须为 1", valid({ version: 2 })],
    ["version 字符串拒绝", valid({ version: "1" })],
    ["未知顶层字段拒绝", timelineReceiptOf({ ...RECEIPT, extra: true })],
    ["缺 previousAt 拒绝", timelineReceiptOf(Object.fromEntries(Object.entries(RECEIPT).filter(([key]) => key !== "previousAt")))],
    ["tree 空白拒绝", valid({ tree: "   " })],
    ["tree 超长拒绝", valid({ tree: "t".repeat(81) })],
    ["tree 非字符串拒绝", valid({ tree: 3 })],
    ["title 空串拒绝", valid({ title: "" })],
    ["title 超长拒绝", valid({ title: "t".repeat(121) })],
    ["branch null 合法", valid({ branch: null })],
    ["branch 空串合法", valid({ branch: "" })],
    ["branch 超长拒绝", valid({ branch: "b".repeat(121) })],
    ["at 负数拒绝", valid({ at: -1 })],
    ["at 非数字拒绝", valid({ at: "now" })],
    ["at 超时间戳上限拒绝", valid({ at: 8640000000000001 })],
    ["previousAt null 合法", valid({ previousAt: null })],
    ["previousAt 负数拒绝", valid({ previousAt: -1 })],
    ["before 负数拒绝", valid({ before: -0.1 })],
    ["after 大于 1 拒绝", valid({ after: 1.1 })],
    ["before NaN 拒绝", valid({ before: Number.NaN })],
    ["total 0 拒绝", valid({ total: 0 })],
    ["total 小数拒绝", valid({ total: 1.5 })],
    ["total 超 1000 拒绝", valid({ total: 1001 })],
    ["total 小于任务数拒绝", valid({ total: 2, tasks: RECEIPT.tasks })],
    ["tasks 空数组拒绝", valid({ tasks: [] })],
    ["tasks 超过 6 项拒绝", valid({ total: 10, tasks: Array.from({ length: 7 }, (_, i) => ({ ...RECEIPT.tasks[0], id: `t-${i}` })) })],
    ["tasks 非数组拒绝", valid({ tasks: {} })],
    ["任务未知字段拒绝", validTask({ extra: 1 })],
    ["任务缺 note 拒绝", validTask({ note: undefined })],
    ["任务 id 空白拒绝", validTask({ id: "  " })],
    ["任务 id 超长拒绝", validTask({ id: "x".repeat(81) })],
    ["任务 title 空串拒绝", validTask({ title: "" })],
    ["任务 title 超长拒绝", validTask({ title: "x".repeat(121) })],
    ["任务 note 超长拒绝", validTask({ note: "n".repeat(401) })],
    ["任务 note 空串合法", validTask({ note: "" })],
    ["任务状态非法拒绝", validTask({ status: "running" })],
    ["任务 before 越界拒绝", validTask({ before: 2 })],
    ["任务 after 负数拒绝", validTask({ after: -1 })],
  ];
  for (const [label, value] of cases) {
    if (label === "原样合法") assert.ok(value, label);
    else if (label === "branch null 合法" || label === "branch 空串合法" || label === "previousAt null 合法" || label === "任务 note 空串合法") assert.ok(value, label);
    else assert.strictEqual(value, undefined, label);
  }
  assert.strictEqual(timelineReceiptOf(null), undefined);
  assert.strictEqual(timelineReceiptOf(undefined), undefined);
  assert.strictEqual(timelineReceiptOf([]), undefined);
  console.log("extraTools: timeline_tasks 回执 strict / 范围 / refine 校验 ✓");
}

// ==================== 7. SSR 展开体 ====================

{
  const view = extraToolOf(
    facts("document_convert", { input: "/w/a.docx", format: "pdf" }, {
      output: "Converted",
      content: [{ type: "text", text: "Converted" }],
    }),
  );
  assert.ok(view && view.kind === "office");
  const html = renderBody(view, toolWith(view), zh);
  assert.ok(html.includes('class="tool-section io-section"') && html.includes('class="tool-section-head io-head"'));
  assert.ok(html.includes(">输出<"));
  assert.ok(html.includes("Converted"));
  assert.ok(!html.includes(">输入<"), "Office 行只显示 OUT");
  assert.ok(!html.includes("data-error"), "成功态不标红");
  assert.ok(!html.includes("<img"), "Office 行不渲染页面图片");

  const failedView = extraToolOf(
    facts("document_render", { input: "/w/a.docx" }, { isError: true, output: "broken" }),
  );
  assert.ok(failedView && failedView.kind === "office");
  const failedHtml = renderBody(failedView, toolWith(failedView, { status: "error" }), zh);
  assert.ok(failedHtml.includes("data-error"), "失败输出标红");

  const noOutput = extraToolOf(facts("document_render", { input: "/w/a.docx" }, { content: [] }));
  assert.ok(noOutput && noOutput.kind === "office");
  assert.strictEqual(renderBody(noOutput, toolWith(noOutput), zh), "");
  console.log("extraTools: Office 展开体 SSR（仅 OUT / 失败标红 / 无输出不渲染）✓");
}

{
  const view = extraToolOf(
    facts("cua", { method: "click", params: { target: "Save" } }, {
      output: "clicked\nsecond",
      content: [{ type: "text", text: "clicked" }, { type: "text", text: "second" }],
    }),
  );
  assert.ok(view && view.kind === "cua");
  const html = renderBody(view, toolWith(view), zh);
  assert.ok(html.includes('class="tool-section io-section"'));
  assert.ok(html.includes(">输入<") && html.includes(">输出<"), "CUA 展开体同时显示 IN/OUT");
  assert.ok(html.includes("&quot;method&quot;: &quot;click&quot;"), "参数 JSON 缩进后展示");
  assert.ok(html.includes("clicked\nsecond"), "结果文本按换行连接");
  assert.strictEqual((html.match(/<section class="tool-section io-section">/g) ?? []).length, 2, "输入与输出各是一个 section，靠相邻横线分隔");
  assert.ok(!html.includes("data-error"));
  console.log("extraTools: CUA 展开体 SSR（IN/OUT 卡）✓");
}

{
  // 成功截图：图片字节到齐后用现有图库替代 IN/OUT；未到齐时退回 IO 占位。
  const view = extraToolOf(
    facts("cua", { method: "screenshot", params: {} }, {
      content: [
        { type: "text", text: "Captured" },
        { type: "image", attachment: { attachmentId: "sha256:i", name: "shot.png", width: 800, height: 600, bytes: 1234 } },
      ],
    }),
  );
  assert.ok(view && view.kind === "cua");
  const ready = renderBody(view, toolWith(view, { images: ["data:image/png;base64,AAA"] }), zh);
  assert.ok(
    ready.includes('class="tool-section-body extra-cua-gallery is-media"'),
    "截图图库分区复用 is-media 解除限高，图片不裁切",
  );
  assert.ok(ready.includes("row-body-images") && ready.includes("<img"));
  assert.ok(!ready.includes("tool-section io-section"), "截图加载完成后不重复显示 IN/OUT");
  assert.ok(!ready.includes("&quot;method&quot;"), "图库替代参数文本");

  const loading = renderBody(view, toolWith(view, { images: [""] }), zh);
  assert.ok(loading.includes("tool-section io-section"), "图片字节未到齐时显示 IN/OUT 占位");
  assert.ok(loading.includes("shot.png (800x600px，1234 字节)"), "图片占位文字含名称与尺寸");
  assert.ok(!loading.includes("<img"), "空 data URL 不渲染碎图");
  assert.ok(!loading.includes("is-media"), "图片未加载时仍限制占位文字高度");

  const noImages = renderBody(view, toolWith(view), zh);
  assert.ok(noImages.includes("tool-section io-section") && noImages.includes("shot.png (800x600px，1234 字节)"));

  // 非 screenshot 动作即使带图也走 IO（图片按文字显示）。
  const clickWithImage = extraToolOf(
    facts("cua", { method: "click", params: {} }, {
      content: [{ type: "image", attachment: { attachmentId: "sha256:i", name: "shot.png", width: 800, height: 600, bytes: 1234 } }],
    }),
  );
  assert.ok(clickWithImage && clickWithImage.kind === "cua");
  const clickHtml = renderBody(clickWithImage, toolWith(clickWithImage, { images: ["data:image/png;base64,AAA"] }), zh);
  assert.ok(clickHtml.includes("tool-section io-section") && !clickHtml.includes("<img"));
  assert.ok(!clickHtml.includes("is-media"), "只显示图片说明时仍限制文字高度");

  // 失败的 screenshot 不显示图库，OUT 标红。
  const failedView = extraToolOf(
    facts("cua", { method: "screenshot", params: {} }, {
      isError: true,
      output: "denied",
      content: [{ type: "text", text: "denied" }],
    }),
  );
  assert.ok(failedView && failedView.kind === "cua");
  const failedHtml = renderBody(failedView, toolWith(failedView, { status: "error", images: ["data:image/png;base64,AAA"] }), zh);
  assert.ok(failedHtml.includes("tool-section io-section") && failedHtml.includes("data-error") && !failedHtml.includes("<img"));
  assert.ok(!failedHtml.includes("is-media"), "截图失败时仍限制错误文本高度");
  console.log("extraTools: CUA 展开体 SSR（截图图库 / 加载中回退 / 失败态）✓");
}

{
  // 纯图：只有图库、没有 OUT 正文，输出分区仍成立并解除限高。
  const imageOnly = extraToolOf(facts("cua_run_code", {}, { argsRaw: "", content: [] }));
  assert.ok(imageOnly && imageOnly.kind === "cua_run_code");
  const imageOnlyHtml = renderBody(imageOnly, toolWith(imageOnly, { images: ["data:image/png;base64,AAA"] }), zh);
  assert.ok(imageOnlyHtml.includes(">输出<"), "只有图库时仍给「输出」标题");
  assert.ok(
    imageOnlyHtml.includes('class="tool-section-body io-body is-media"'),
    "ExtraIoCard 的 IoSection 有 media 时正文挂 is-media",
  );
  assert.ok(imageOnlyHtml.includes("row-body-images") && imageOnlyHtml.includes("<img"), "纯图形态保留图库");
  assert.ok(!imageOnlyHtml.includes("io-text"), "没有 OUT 正文时不画文本占位");
}

{
  // cua_run_code：只有源码时无 OUT 卡；只有输出/图片时没有源码块。
  const codeOnly = extraToolOf(facts("cua_run_code", { code: "const a = 1" }, { settled: false }));
  assert.ok(codeOnly && codeOnly.kind === "cua_run_code");
  const codeOnlyHtml = renderBody(codeOnly, toolWith(codeOnly, { status: "running" }), en);
  assert.ok(codeOnlyHtml.includes("tool-section code-block") && codeOnlyHtml.includes("const a = 1"));
  assert.ok(!codeOnlyHtml.includes("tool-section io-section"), "运行中无输出时不画 OUT 段");

  const outputOnly = extraToolOf(
    facts("cua_run_code", {}, { argsRaw: "", output: "hello", content: [{ type: "text", text: "hello" }] }),
  );
  assert.ok(outputOnly && outputOnly.kind === "cua_run_code");
  const outputOnlyHtml = renderBody(outputOnly, toolWith(outputOnly), en);
  assert.ok(!outputOnlyHtml.includes("tool-section code-block"));
  assert.ok(!outputOnlyHtml.includes("is-media"), "纯文输出保持限高");
  assert.ok(outputOnlyHtml.includes("tool-section io-section") && outputOnlyHtml.includes("OUT") && outputOnlyHtml.includes("hello"));

  const failedCode = extraToolOf(
    facts("cua_run_code", { code: "throw new Error()" }, { isError: true, output: "boom" }),
  );
  assert.ok(failedCode && failedCode.kind === "cua_run_code");
  const failedCodeHtml = renderBody(failedCode, toolWith(failedCode, { status: "error" }), en);
  assert.ok(failedCodeHtml.includes("data-error") && failedCodeHtml.includes("boom"));
  console.log("extraTools: cua_run_code 展开体 SSR（仅源码 / 仅输出 / 失败标红）✓");
}

{
  // Timeline 任务卡：标题/进度/分支/时间/间隔/任务状态/更多更新；全部只读，没有按钮。
  const view = extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT } }));
  assert.ok(view && view.kind === "timeline_tasks");
  const html = renderBody(view, toolWith(view), zh);
  assert.ok(html.includes("extra-timeline-card"));
  assert.ok(html.includes('aria-label="Ship release"'));
  assert.ok(html.includes("Ship release"));
  assert.ok(html.includes("25.00%") && html.includes("75.00%"), "进度前后值");
  assert.ok(html.includes("main"), "分支");
  assert.ok(html.includes("<time "), "时间");
  assert.ok(html.includes("距离上次更新任务树 2 小时 15 分钟"), "距上次更新的间隔");
  assert.ok(html.includes("Write tests") && html.includes("unit + DOM"));
  assert.ok(html.includes("Wire rows"));
  assert.ok(html.includes("Review") && html.includes("blocked by CI"));
  assert.ok(html.includes("已完成") && html.includes("进行中") && html.includes("已阻塞"), "任务状态标签");
  assert.ok(html.includes("另有 1 项更新"), "total > tasks.length 给出静态补充说明");
  assert.ok(!html.includes("<button"), "Timeline 展开体没有无效按钮（任务行只读）");
  assert.ok(!html.includes("打开任务树"), "没有 Timeline 侧栏时不放打开任务树入口");
  assert.ok(html.includes('data-increased="true"'));
  assert.ok(html.includes('data-status="done"') && html.includes('data-status="active"') && html.includes('data-status="blocked"'));

  const enHtml = renderBody(view, toolWith(view), en);
  assert.ok(enHtml.includes("Update task progress") === false, "标题在行头，不在卡面里");
  assert.ok(enHtml.includes("2 hour 15 min since the last task tree update"), "英文单位与官方词典一致（hour / min）");
  assert.ok(enHtml.includes("Done") && enHtml.includes("Active") && enHtml.includes("Blocked"));
  assert.ok(enHtml.includes("1 more changes"));

  // total === tasks.length 时没有补充行；previousAt 为 null 时没有间隔。
  const compact = { ...RECEIPT, total: 3, previousAt: null, branch: null, before: 0.75, after: 0.75 };
  const compactView = extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: compact } }));
  assert.ok(compactView && compactView.kind === "timeline_tasks");
  const compactHtml = renderBody(compactView, toolWith(compactView), zh);
  assert.ok(!compactHtml.includes("extra-timeline-more"));
  assert.ok(!compactHtml.includes("距离上次更新任务树"));
  assert.ok(!compactHtml.includes("data-increased=\"true\""), "未增长不标 success 色");
  console.log("extraTools: timeline_tasks 展开体 SSR（进度卡 / 只读任务行 / 无无效按钮）✓");
}

// ==================== 8. 行头总表 ====================

{
  // 没有 extra 时 extraHeading 返回 undefined。
  assert.strictEqual(extraHeading({ id: "x", name: "read", title: "", status: "ok" }, zh), undefined);

  // Office / 源码 / Timeline 不返回 icon（由 shell 选各自图标）。
  const office = extraToolOf(facts("document_render", { input: "/w/a.docx" }, { output: "ok" }));
  assert.ok(office && office.kind === "office");
  const officeHeading = extraHeading(toolWith(office), zh);
  assert.strictEqual(officeHeading?.title, "渲染文档");
  assert.strictEqual(officeHeading?.detail, "/w/a.docx");
  assert.strictEqual(officeHeading?.icon, undefined);

  const failedOffice = extraToolOf(
    facts("document_render", { input: "/w/a.docx" }, { isError: true, output: "bad\nmore" }),
  );
  assert.ok(failedOffice && failedOffice.kind === "office");
  assert.deepStrictEqual(extraHeading(toolWith(failedOffice), zh), { title: "渲染文档", detail: "bad" });

  const code = extraToolOf(facts("cua_run_code", { code: "x" }));
  assert.ok(code && code.kind === "cua_run_code");
  assert.strictEqual(extraHeading(toolWith(code), zh)?.icon, undefined);

  const timeline = extraToolOf(facts("timeline_tasks", {}, { meta: { timeline: RECEIPT } }));
  assert.ok(timeline && timeline.kind === "timeline_tasks");
  assert.strictEqual(extraHeading(toolWith(timeline), zh)?.icon, undefined);
  console.log("extraTools: 行头总表（无 extra 返回 undefined；非 CUA 不覆盖图标）✓");
}

// ==================== 9. 样式不变量 ====================

{
  const css = readFileSync(join(process.cwd(), "src", "webview", "styles", "extraTools.css"), "utf8");
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!selectors.includes("row-body.tool-special"), "旧的不带框挂载位已经移除");
  assert.ok(!css.includes("--dsw-"), "只用扩展 tokens，不引用官方主题变量");
  // IN/OUT 与源码分区现在走 ToolLayout 的 `.tool-section`，这里不能再留旧的卡片 / 引导线规则。
  for (const legacy of [".extra-io-card", ".extra-io-section", ".extra-io-text", ".extra-code-scroll", ".extra-code-nested", ".extra-code-heading"]) {
    assert.ok(!selectors.includes(legacy), `专用样式不再保留旧结构 ${legacy}`);
  }
  const timelineCard = /\.extra-timeline-card\s*\{([^}]*)\}/s.exec(css)?.[1] ?? "";
  assert.ok(timelineCard !== "", "Timeline 卡样式仍存在");
  assert.ok(
    !/border:|border-radius:|background:|margin:/.test(timelineCard),
    `Timeline 卡不再自画第二圈外框 / 外边距（外框归 .row-body.tool-detail）：${timelineCard.trim()}`,
  );
  assert.ok(/\.extra-timeline-head\s*\{[^}]*display:\s*flex/s.test(css), "Timeline 抬头是固定 head");
  assert.ok(/\.extra-timeline-body\s*\{[^}]*padding:\s*0/s.test(css), "Timeline 正文滚动区由 section body 提供内边距");
  assert.ok(/\.extra-timeline-task\s*\{/.test(css) && !/\.extra-timeline-task\s*\{[^}]*cursor:\s*pointer/s.test(css), "只读任务行没有手型光标");
  assert.ok(!css.includes("timeline-card-open"), "不放打开任务树的按钮样式");
  assert.ok(!css.includes(".extra-timeline-task:hover"), "只读任务行没有悬停底色");
  assert.ok(css.includes("@container extra-timeline-card"), "窄侧栏容器查询");
  assert.ok(css.includes("@container extra-timeline-card (max-width: calc(360em / 13))"), "容器断点随字号联动");
  console.log("extraTools: extraTools.css 样式不变量（统一 section / 只读行 / 容器查询）✓");
}

console.log("extraTools: 全部断言通过 ✓");
