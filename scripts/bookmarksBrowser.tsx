/**
 * 收藏按钮、收藏抽屉与「跳到某条回答」的 DOM 回归（独立 jsdom realm，不连接 DSH）：
 * 供 `scripts/bookmarks.test.ts` 打包执行。
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { MessageView } from "../src/shared/chat";
import { BookmarksPanel } from "../src/webview/components/Bookmarks";
import { HistoryPanel } from "../src/webview/components/History";
import { Message } from "../src/webview/components/Message";
import type { ReadingPort, RowTarget } from "../src/webview/readingPlacement";
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import type { TurnRailItem } from "../src/webview/turnRail";
import { useTurnRailNav, type TurnRailNav } from "../src/webview/turnRailNav";

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function run(): Promise<void> {
  const posted = (globalThis as unknown as { __posted: unknown[] }).__posted;
  const last = () => JSON.stringify(posted.at(-1));
  const host = document.createElement("div");
  document.body.append(host);

  for (const locale of ["zh", "en"] as const) {
    const texts = dictionaryFor(locale);
    const root = createRoot(host);
    const show = (node: React.ReactNode) =>
      flushSync(() => root.render(<TextsContext.Provider value={texts}>{node}</TextsContext.Provider>));

    // ---- 轮尾按钮 ----
    const message: MessageView = {
      id: "a:3", role: "assistant", ts: 1, segments: [{ id: "t", kind: "text", text: "答" }],
    };
    const button = () => host.querySelector<HTMLButtonElement>(".msg-actions .bookmark-btn");
    show(<Message message={message} />);
    check(!button(), "未绑定会话时不提供收藏操作");
    show(<Message sessionId="s" message={message} />);
    check(button()?.title === texts.bookmarkAdd && button()?.getAttribute("aria-pressed") === "false", "未收藏态");
    button()!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "a:3", on: true }), `收藏的帧：${last()}`);
    show(<Message sessionId="s" message={message} bookmarked />);
    check(button()?.title === texts.bookmarkRemove && button()?.classList.contains("is-bookmarked"), "已收藏态");
    button()!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "a:3", on: false }), "再点一次是取消");
    show(<Message sessionId="s" message={{ ...message, streaming: true }} />);
    check(!button(), "生成中不显示");
    show(<Message sessionId="s" message={{ ...message, segments: [] }} />);
    check(!button(), "没有正文可收藏时不显示");

    // ---- 抽屉 ----
    const opened: string[] = [];
    let reachable = true;
    let closed = 0;
    const panel = (bookmarks: { messageId: string; preview: string; ts: number }[]) => (
      <BookmarksPanel
        sessionId="s"
        bookmarks={bookmarks}
        onOpen={(id) => {
          opened.push(id);
          return reachable;
        }}
        onClose={() => {
          closed += 1;
        }}
      />
    );
    show(panel([]));
    check(host.querySelector(".popover-empty")?.textContent === texts.bookmarksEmpty, "空态说明怎么收藏");
    show(panel([{ messageId: "a:1", preview: "甲", ts: 1 }, { messageId: "a:2", preview: "乙", ts: 2 }]));
    const rows = () => [...host.querySelectorAll<HTMLElement>(".bookmark-item")];
    check(rows().map((row) => row.querySelector(".bookmark-preview")?.textContent).join() === "甲,乙", "逐条列出");
    flushSync(() => rows()[1].querySelector<HTMLButtonElement>(".bookmark-open")!.click());
    check(opened.join() === "a:2" && !host.querySelector(".bookmark-unreachable"), "点一条跳到它");
    reachable = false;
    flushSync(() => rows()[0].querySelector<HTMLButtonElement>(".bookmark-open")!.click());
    check(rows()[0].querySelector(".bookmark-unreachable")?.textContent === texts.bookmarkUnreachable, "到不了要说一声");
    rows()[0].querySelector<HTMLButtonElement>(".bookmark-btn")!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "a:1", on: false }), "列表里可直接取消");
    host.querySelector<HTMLElement>(".drawer-backdrop")!.click();
    check(closed === 1, "点遮罩关闭");
    // ---- 历史列表的小标记 ----
    const session = (id: string, bookmarked: boolean) => ({ id, title: id, updatedAt: 1, running: false, bookmarked });
    show(<HistoryPanel sessions={[session("甲", true), session("乙", false)]} archivedSessions={[]} connected onClose={() => undefined} />);
    const marks = [...host.querySelectorAll<HTMLElement>(".session-item-bookmark")];
    check(
      marks.length === 1 && marks[0].title === texts.sessionBookmarked
        && marks[0].closest(".session-item")?.querySelector(".session-item-title")?.textContent === "甲",
      "只有有收藏的对话带标记",
    );
    flushSync(() => root.unmount());
  }

  // ---- 跳转：在窗口里直接落位；不在就按那一轮的 seq 取历史，取回后落到这条消息 ----
  {
    const inDom = new Set(["a:5"]);
    const landed: (string | null)[] = [];
    const fetched: number[] = [];
    let waiting: RowTarget | undefined;
    const land = (target: RowTarget): boolean => {
      const id = target.resolve();
      if (id === null || !inDom.has(id)) return false;
      landed.push(id);
      target.placed?.();
      return true;
    };
    const port: ReadingPort = {
      scrollEl: { current: null },
      contentEl: { current: null },
      toTop: () => true,
      landRow: land,
      awaitRow: (target, fetch) => {
        waiting = target;
        fetch();
        return true;
      },
      awaitTop: () => true,
      commitRow: () => waiting !== undefined && land(waiting),
      settleHistory: () => undefined,
      revealMatch: () => false,
      cancel: () => undefined,
    };
    const items: TurnRailItem[] = [
      { turn: 1, prompt: "", response: "", anchor: { kind: "unloaded", seq: 11 } },
      { turn: 5, prompt: "", response: "", anchor: { kind: "loaded", messageId: "u:50" } },
    ];
    let nav!: TurnRailNav;
    function Probe({ loading }: { loading: boolean }) {
      nav = useTurnRailNav({
        port, items, active: true, sessionId: "s", hasMoreHistory: true, historyLoading: loading,
        loadThrough: (seq) => fetched.push(seq),
      });
      return null;
    }
    const root = createRoot(host);
    const show = (loading: boolean) => flushSync(() => root.render(<Probe loading={loading} />));
    show(false);
    check(nav.navigateToMessage("a:5") && landed.join() === "a:5", "已加载的落到回答本身，不是提问");
    check(!nav.navigateToMessage("a:9") && !nav.navigateToMessage("u:50"), "大纲里没有 / 不是回答：到不了");
    show(true);
    check(!nav.navigateToMessage("a:1") && fetched.length === 0, "正在取历史时不重复取");
    show(false);
    let started = false;
    flushSync(() => {
      started = nav.navigateToMessage("a:1:2");
    });
    check(started && fetched.join() === "11" && nav.busyTurn === 1, "未加载的先取到那一轮");
    inDom.add("a:1:2");
    show(false);
    check(landed.at(-1) === "a:1:2" && nav.activeTurn === 1, "取回后落到收藏的那一段");
    root.unmount();
  }
}
