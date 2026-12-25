/**
 * 历史抽屉视图偏好（`src/webview/historyViewPreference.ts`）的离线断言。
 *
 * 契约：
 * - 没存过、值无法识别或存储不可用时都回到普通会话列表；
 * - 用户切到归档后，后续渲染（关闭抽屉 / 切换会话 / 重载界面）直接进入归档视图；
 * - 渲染不写偏好，只有归档切换按钮的接线写入；
 * - 切换始终在普通与归档之间往返。
 *
 * 运行：npm test（在 esbuild.scripts.mjs 的 entries 里登记）。
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionSummaryView } from "../src/shared/chat";

// `bridge.ts`（`History.tsx` 间接引入）在模块求值期挂 window 监听：无头环境先补最小 window。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
const { HistoryPanel } = await import("../src/webview/components/History");
const { TextsContext, dictionaryFor } = await import("../src/webview/texts");
const { nextHistoryView, readHistoryViewPreference, writeHistoryViewPreference } = await import(
  "../src/webview/historyViewPreference"
);

const KEY = "dsh.history.view";
const WIN = globalThis as unknown as { window: { localStorage: unknown } };

function installStorage(initial: Map<string, string>): () => void {
  WIN.window.localStorage = {
    getItem: (key: string) => (initial.has(key) ? (initial.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      initial.set(key, value);
    },
  };
  return () => {
    WIN.window.localStorage = undefined;
  };
}

function installBrokenStorage(): () => void {
  WIN.window.localStorage = {
    get getItem(): never {
      throw new Error("storage disabled");
    },
    get setItem(): never {
      throw new Error("storage disabled");
    },
  };
  return () => {
    WIN.window.localStorage = undefined;
  };
}

const now = Date.now();
const normal: SessionSummaryView = { id: "normal", title: "NORMAL", updatedAt: now, running: false };
const archived: SessionSummaryView = { id: "archived", title: "ARCHIVED", updatedAt: now, running: false };

function renderPanel(locale: "zh" | "en" = "en"): string {
  return renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(HistoryPanel, {
        sessions: [normal],
        archivedSessions: [archived],
        currentId: undefined,
        onClose: () => {},
      }),
    ),
  );
}

// ---------- 1. 默认普通列表；渲染不写偏好 ----------
{
  const store = new Map<string, string>();
  const restore = installStorage(store);
  let markup = "";
  try {
    assert.strictEqual(readHistoryViewPreference(), "sessions");
    markup = renderPanel();
  } finally {
    restore();
  }
  assert.ok(markup.includes("NORMAL"), "没存过偏好时渲染普通会话列表");
  assert.ok(!markup.includes("ARCHIVED"), "没存过偏好时不该渲染归档行");
  assert.ok(
    /<button[^>]*title="Archived sessions"[^>]*aria-pressed="false"/.test(markup),
    "归档切换按钮未选中时 aria-pressed=false",
  );
  assert.strictEqual(store.size, 0, "渲染本身不能写偏好");
}

// ---------- 2. 存过归档：重新渲染直接进入归档列表 ----------
{
  const store = new Map<string, string>([[KEY, "archived"]]);
  const restore = installStorage(store);
  let markup = "";
  try {
    assert.strictEqual(readHistoryViewPreference(), "archived");
    markup = renderPanel();
  } finally {
    restore();
  }
  assert.ok(markup.includes("ARCHIVED"), "存过归档偏好时渲染归档行");
  assert.ok(!markup.includes("NORMAL"), "归档视图不该混入普通会话");
  assert.ok(
    /<button[^>]*class="icon-btn is-active"[^>]*title="Archived sessions"[^>]*aria-pressed="true"/.test(markup),
    "归档切换按钮要显示按下态",
  );
  assert.deepStrictEqual([...store], [[KEY, "archived"]], "渲染不覆盖已存偏好");
}

// ---------- 3. 读写往返、双向切换与未知值回落 ----------
{
  const store = new Map<string, string>();
  const restore = installStorage(store);
  try {
    writeHistoryViewPreference("archived");
    assert.strictEqual(store.get(KEY), "archived");
    assert.strictEqual(readHistoryViewPreference(), "archived");
    writeHistoryViewPreference("sessions");
    assert.strictEqual(store.get(KEY), "sessions");
    assert.strictEqual(readHistoryViewPreference(), "sessions");
    store.set(KEY, "unknown");
    assert.strictEqual(readHistoryViewPreference(), "sessions", "无法识别的值退回普通列表");
  } finally {
    restore();
  }
  assert.strictEqual(nextHistoryView("sessions"), "archived");
  assert.strictEqual(nextHistoryView("archived"), "sessions");
}

// ---------- 4. 存储不可用：默认普通列表，写入失败不影响当前操作 ----------
{
  const restore = installBrokenStorage();
  let markup = "";
  try {
    assert.strictEqual(readHistoryViewPreference(), "sessions");
    assert.doesNotThrow(() => writeHistoryViewPreference("archived"));
    markup = renderPanel();
  } finally {
    restore();
  }
  assert.ok(markup.includes("NORMAL") && !markup.includes("ARCHIVED"));
}

// ---------- 5. 真实点击并卸载重开：归档选择被记住，再点一下回普通列表 ----------
{
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://history-view.test.invalid/",
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.Event = dom.window.Event;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.MessageEvent = dom.window.MessageEvent;
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const frames: { type?: string }[] = [];
  globals.acquireVsCodeApi = () => ({
    postMessage(frame: unknown) {
      frames.push(frame as { type?: string });
    },
    setState() {},
  });

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const texts = dictionaryFor("en");
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  let root = createRoot(container);
  const mount = (): void => {
    act(() => {
      root.render(
        createElement(
          TextsContext.Provider,
          { value: texts },
          createElement(HistoryPanel, {
            sessions: [normal],
            archivedSessions: [archived],
            currentId: undefined,
            onClose: () => {},
          }),
        ),
      );
    });
  };
  const toggle = (): HTMLButtonElement => {
    const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.title === texts.archiveList,
    );
    assert.ok(found, "找不到归档切换按钮");
    return found;
  };
  const reopen = (): void => {
    act(() => root.unmount());
    root = createRoot(container);
    mount();
  };
  try {
    mount();
    assert.ok(container.textContent?.includes("NORMAL"), "首次打开是普通列表");
    assert.strictEqual(toggle().getAttribute("aria-pressed"), "false");
    assert.strictEqual(dom.window.localStorage.getItem(KEY), null, "只渲染不写偏好");

    act(() => toggle().click());
    assert.ok(container.textContent?.includes("ARCHIVED"), "点击归档切换按钮后显示归档列表");
    assert.ok(!container.textContent?.includes("NORMAL"), "归档列表不混入普通会话");
    assert.strictEqual(dom.window.localStorage.getItem(KEY), "archived", "用户切换时写入偏好");
    assert.ok(
      frames.some((frame) => frame.type === "listSessions"),
      "切换归档仍照常请求刷新列表",
    );

    reopen();
    assert.ok(container.textContent?.includes("ARCHIVED"), "关闭抽屉再打开仍回到归档列表");
    assert.ok(!container.textContent?.includes("NORMAL"));
    assert.strictEqual(toggle().getAttribute("aria-pressed"), "true", "归档切换按钮保持按下态");

    act(() => toggle().click());
    assert.ok(container.textContent?.includes("NORMAL"), "再次点击切回普通列表");
    assert.strictEqual(dom.window.localStorage.getItem(KEY), "sessions");
    reopen();
    assert.ok(container.textContent?.includes("NORMAL"), "普通列表选择同样被记住");
    assert.strictEqual(toggle().getAttribute("aria-pressed"), "false");
  } finally {
    act(() => root.unmount());
    dom.window.close();
  }
}

console.log("historyViewPreference.test: ok");
