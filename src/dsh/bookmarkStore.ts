/**
 * 回答收藏的持久化口径（`ExtensionContext.globalState`）。
 *
 * 一条收藏一把键：`bookmark:<会话 id>:<消息 id>`。与 `unreadStore.ts` 同一条理由——
 * Memento 按键写，窗口只动自己刚改的那一条，不会把别的窗口的收藏覆写掉；
 * 删除 = 写 `undefined`。每次都从 Memento 现读，不在内存里另留一份。
 *
 * 会话 id 在键里、会话标题在值里：要做跨对话的总列表时扫 `BOOKMARK_KEY_PREFIX`
 * 就够，不必改存储格式，已经收藏的也不会丢。
 *
 * 模块刻意不 import vscode，口径能在 `npm test` 里直接跑。
 */
import type { BookmarkView, MessageView } from "../shared/chat";
import type { UnreadStorage } from "./unreadStore";

export const BOOKMARK_KEY_PREFIX = "bookmark:";

/** 预览与标题的字符上限：列表只画两行，globalState 也不该存整篇回答。 */
const PREVIEW_LIMIT = 160;
const TITLE_LIMIT = 120;

/** 助手消息 id 的形状（`a:<轮>` / `a:<轮>:<段>`，见 `adapter.ts`）。 */
const MESSAGE_ID = /^a:(\d+)(?::(\d+))?$/;

/** 盘上的一条收藏。 */
export interface StoredBookmark {
  preview: string;
  /** 这条回答的时刻（完成时刻优先）。 */
  ts: number;
  /** 收藏的时刻。 */
  addedAt: number;
  /** 收藏那一刻的会话标题。 */
  title?: string;
}

const sessionPrefix = (sessionId: string): string => `${BOOKMARK_KEY_PREFIX}${sessionId}:`;

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/** 正文 → 一行预览：去掉最常见的 Markdown 记号并折叠空白。 */
export function bookmarkPreview(text: string): string {
  const plain = text
    .slice(0, PREVIEW_LIMIT * 4)
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/^\s*```.*$/gm, "")
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clip(plain, PREVIEW_LIMIT);
}

/** 这条消息能存成什么；不是已结束的助手回答、或没有正文时返回 `undefined`。 */
export function bookmarkOf(
  message: MessageView,
  title: string | undefined,
  now: number,
): StoredBookmark | undefined {
  if (message.role !== "assistant" || message.streaming || !MESSAGE_ID.test(message.id)) return undefined;
  const reply = message.segments.findLast((segment) => segment.kind === "text" && segment.text.trim() !== "");
  if (reply?.kind !== "text") return undefined;
  return {
    preview: bookmarkPreview(reply.text),
    ts: message.endedAt ?? message.ts,
    addedAt: now,
    ...(title ? { title: clip(title, TITLE_LIMIT) } : {}),
  };
}

/** 一条会话的收藏，按在对话里出现的先后排；形状不对的条目跳过。 */
export function loadBookmarks(storage: UnreadStorage, sessionId: string): BookmarkView[] {
  const prefix = sessionPrefix(sessionId);
  const found: { view: BookmarkView; turn: number; part: number }[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith(prefix)) continue;
    const messageId = key.slice(prefix.length);
    const id = MESSAGE_ID.exec(messageId);
    const value = storage.get<Partial<StoredBookmark> | null>(key);
    if (!id || typeof value?.preview !== "string" || !Number.isFinite(value.ts)) continue;
    found.push({
      view: { messageId, preview: value.preview, ts: value.ts as number },
      turn: Number(id[1]),
      part: Number(id[2] ?? 1),
    });
  }
  return found.sort((a, b) => a.turn - b.turn || a.part - b.part).map((entry) => entry.view);
}

/** 有收藏的会话 id：历史列表一次算全，不逐行扫键。 */
export function bookmarkedSessionIds(storage: UnreadStorage): Set<string> {
  const ids = new Set<string>();
  for (const key of storage.keys()) {
    const match = /^bookmark:(.+?):a:\d+(?::\d+)?$/.exec(key);
    if (match && storage.get(key)) ids.add(match[1]);
  }
  return ids;
}

/** 记 / 取消一条收藏（取消 = `undefined`）。 */
export function writeBookmark(
  storage: UnreadStorage,
  sessionId: string,
  messageId: string,
  bookmark: StoredBookmark | undefined,
): void {
  void storage.update(`${sessionPrefix(sessionId)}${messageId}`, bookmark);
}

/** 会话被删除时清掉它的全部收藏。 */
export function forgetBookmarks(storage: UnreadStorage, sessionId: string): void {
  const prefix = sessionPrefix(sessionId);
  for (const key of [...storage.keys()]) {
    if (key.startsWith(prefix)) void storage.update(key, undefined);
  }
}
