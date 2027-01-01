/**
 * 收藏按钮、收藏抽屉与「跳到某条回答」的 DOM 回归（独立 jsdom realm，不连接 DSH）：
 * 供 `scripts/bookmarks.test.ts` 打包执行。
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { BookmarkView, MessageView } from "../src/shared/chat";
import { BookmarksPanel } from "../src/webview/components/Bookmarks";
import { HistoryPanel } from "../src/webview/components/History";
import { Message } from "../src/webview/components/Message";
import type { ReadingPort, RowTarget } from "../src/webview/readingPlacement";
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import { useTurnRailItems, useTurnRailNav, type TurnRailNav } from "../src/webview/turnRailNav";

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function run(partial: MessageView[], full: MessageView[]): Promise<void> {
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
      id: "a:3", role: "assistant", ts: 1, segments: [{ id: "t", kind: "text", text: "答", readingMessageId: "reply-3" }],
    };
    const button = () => host.querySelector<HTMLButtonElement>(".msg-actions .bookmark-btn");
    show(<Message message={message} />);
    check(!button(), "未绑定会话时不提供收藏操作");
    show(<Message sessionId="s" message={message} />);
    check(button()?.title === texts.bookmarkAdd && button()?.getAttribute("aria-pressed") === "false", "未收藏态");
    button()!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "reply-3", on: true }), `收藏的帧：${last()}`);
    show(<Message sessionId="s" message={message} bookmarkedIds={new Set(["reply-3"])} />);
    check(button()?.title === texts.bookmarkRemove && button()?.classList.contains("is-bookmarked"), "已收藏态");
    button()!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "reply-3", on: false }), "再点一次是取消");
    show(<Message sessionId="s" message={{ ...message, streaming: true }} />);
    check(!button(), "生成中不显示");
    show(<Message sessionId="s" message={{ ...message, segments: [] }} />);
    check(!button(), "没有正文可收藏时不显示");

    show(<Message sessionId="s" message={{ ...message, segments: [
      ...message.segments, { kind: "text", id: "tail", text: "定格" },
    ] }} />);
    check(!button(), "没有持久 id 的尾部正文不能收藏");
    const marked = new Set(["reply:after"]);
    const renderRow = (row: MessageView) => show(<Message sessionId="s" message={row} bookmarkedIds={marked} />);
    renderRow(partial[0]);
    check(button()?.title === texts.bookmarkRemove, "插话后已收藏");
    renderRow(full[0]);
    check(button()?.title === texts.bookmarkAdd, "旧行号被插话前的回答复用，不应点亮");
    renderRow(full.at(-1)!);
    check(button()?.title === texts.bookmarkRemove, "补载后收藏跟随原始回答");

    // ---- 抽屉 ----
    const opened: string[] = [];
    let reachable = true;
    let closed = 0;
    const panel = (bookmarks: BookmarkView[]) => (
      <BookmarksPanel
        sessionId="s"
        bookmarks={bookmarks}
        onOpen={({ messageId, turn }) => {
          opened.push(`${turn}:${messageId}`);
          return reachable;
        }}
        onClose={() => {
          closed += 1;
        }}
      />
    );
    show(panel([]));
    check(host.querySelector(".popover-empty")?.textContent === texts.bookmarksEmpty, "空态说明怎么收藏");
    show(panel([{ messageId: "one", turn: 1, preview: "甲", ts: 1 }, { messageId: "two", turn: 2, preview: "乙", ts: 2 }]));
    const rows = () => [...host.querySelectorAll<HTMLElement>(".bookmark-item")];
    check(rows().map((row) => row.querySelector(".bookmark-preview")?.textContent).join() === "甲,乙", "逐条列出");
    flushSync(() => rows()[1].querySelector<HTMLButtonElement>(".bookmark-open")!.click());
    check(opened.join() === "2:two" && !host.querySelector(".bookmark-unreachable"), "点一条跳到它");
    reachable = false;
    flushSync(() => rows()[0].querySelector<HTMLButtonElement>(".bookmark-open")!.click());
    check(rows()[0].querySelector(".bookmark-unreachable")?.textContent === texts.bookmarkUnreachable, "到不了要说一声");
    rows()[0].querySelector<HTMLButtonElement>(".bookmark-btn")!.click();
    check(last() === JSON.stringify({ type: "setBookmark", sessionId: "s", messageId: "one", on: false }), "列表里可直接取消");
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
    const inDom = new Set(["a:1", "a:1:2"]);
    const landed: (string | null)[] = [];
    const fetched: number[] = [];
    let waiting: RowTarget | undefined;
    let tracking: RowTarget | undefined;
    let awaited = 0;
    const land = (target: RowTarget): boolean => {
      const id = target.resolve();
      if (id === null || !inDom.has(id)) return false;
      tracking = target;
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
        awaited += 1;
        waiting = target;
        fetch();
        return true;
      },
      awaitTop: () => true,
      commitRow: () => {
        if (!waiting || !land(waiting)) return false;
        waiting = undefined;
        return true;
      },
      settleHistory: () => undefined,
      revealMatch: () => false,
      cancel: () => undefined,
    };
    const outline = [{ turn: 1, seq: 0, prompt: "", response: "插话后" }];
    const before: BookmarkView = { messageId: "before", turn: 1, preview: "插话前", ts: 104 };
    const after: BookmarkView = { messageId: "reply:after", turn: 1, preview: "插话后", ts: 106 };
    let nav!: TurnRailNav;
    function Probe({ loading, messages, connected = true }: { loading: boolean; messages: MessageView[]; connected?: boolean }) {
      const items = useTurnRailItems(messages, outline, true);
      if (messages === partial) check(items[0]?.anchor.kind === "loaded", "同轮已有刻点，但前一段仍在窗口外");
      nav = useTurnRailNav({
        port, items, messages, outline, active: true, sessionId: "s", hasMoreHistory: true, historyLoading: loading, connected,
        loadThrough: (seq) => fetched.push(seq),
      });
      return null;
    }
    const root = createRoot(host);
    const show = (messages: MessageView[], loading = false, connected = true) =>
      flushSync(() => root.render(<Probe messages={messages} loading={loading} connected={connected} />));
    show([]);
    check(!nav.navigateToMessage({ ...after, turn: 9 }), "缺少轮次大纲时到不了");
    show([], true);
    check(!nav.navigateToMessage(after) && fetched.length === 0, "正在取历史时不重复取");
    show([]);
    flushSync(() => { check(nav.navigateToMessage(after), "未加载的先请求历史"); });
    check(fetched.join() === "0" && nav.busyTurn === 1, "按大纲取到轮首，允许 seq 为零");
    show(full);
    check(landed.join() === "a:1:2" && nav.activeTurn === 1, "取回后落到插话后的回答");
    show(partial);
    check(nav.navigateToMessage(after) && landed.at(-1) === "a:1", "只加载后半轮时直接定位");
    show(full);
    check(tracking?.resolve() === "a:1:2", "落位后补齐历史时跟踪新行号");
    show(partial);
    flushSync(() => { check(nav.navigateToMessage(before), "同轮已有刻点仍能补前文"); });
    check(fetched.join() === "0,0" && landed.length === 2, "不能误跳到占用旧行号的另一条回答");
    show(full);
    check(landed.join() === "a:1:2,a:1,a:1", "取回前文再落位");
    check(nav.navigateToMessage(after) && landed.at(-1) === "a:1:2", "补齐历史后跳转跟随原始消息而非行号");
    show([], false, false);
    const fetchedOffline = fetched.length;
    const awaitedOffline = awaited;
    check(
      !nav.navigateToMessage(after)
        && fetched.length === fetchedOffline
        && awaited === awaitedOffline
        && nav.busyTurn === null,
      "断连时未加载收藏不请求补载、不占用阅读端口",
    );
    show(partial, false, false);
    check(
      nav.navigateToMessage(after) && landed.at(-1) === "a:1" && fetched.length === fetchedOffline,
      "断连时已加载收藏仍可离线落位",
    );
    root.unmount();
  }
}
