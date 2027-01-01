/**
 * 回答收藏的持久化口径（`ExtensionContext.globalState`）。
 *
 * 一条收藏一把键：`bookmark:<转义后的会话 id>:<原始消息 id>`。与 `unreadStore.ts` 同一条理由——
 * Memento 按键写，窗口只动自己刚改的那一条，不会把别的窗口的收藏覆写掉；
 * 删除 = 写 `undefined`。每次都从 Memento 现读，不在内存里另留一份。
 *
 * 会话 id 在键里、会话标题在值里：要做跨对话的总列表时扫 `BOOKMARK_KEY_PREFIX`
 * 就够，不必改存储格式，已经收藏的也不会丢。
 *
 * 模块刻意不 import vscode，口径能在 `npm test` 里直接跑。
 */
import { assistantTurnPart, type BookmarkView, type MessageView } from "../shared/chat";
import { durableReply } from "../shared/readingTarget";
import type { UnreadStorage } from "./unreadStore";

export const BOOKMARK_KEY_PREFIX = "bookmark:";

/** 预览与标题的字符上限：列表只画两行，globalState 也不该存整篇回答。 */
const PREVIEW_LIMIT = 160;
const TITLE_LIMIT = 120;

/** 服务端消息 id 为不透明字符串，不假设它符合界面编号规则。 */
export function isBookmarkMessageId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** 盘上的一条收藏。 */
export interface StoredBookmark {
  turn: number;
  preview: string;
  /** 这条回答的时刻（完成时刻优先）。 */
  ts: number;
  /** 收藏的时刻。 */
  addedAt: number;
  /** 收藏那一刻的会话标题。 */
  title?: string;
}

// 只转义会话一侧；分隔符之后完整保留原始消息 id（可含冒号）。
const sessionPrefix = (sessionId: string): string => `${BOOKMARK_KEY_PREFIX}${encodeURIComponent(sessionId)}:`;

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
  const reply = durableReply(message);
  const turn = assistantTurnPart(message.id)?.turn;
  if (!reply || turn === undefined || !Number.isSafeInteger(turn)) return undefined;
  return {
    turn,
    preview: bookmarkPreview(reply.text),
    ts: message.endedAt ?? message.ts,
    addedAt: now,
    ...(title ? { title: clip(title, TITLE_LIMIT) } : {}),
  };
}

/** 两处入口只认同一批可展示的收藏，历史列表一次扫描即可。 */
function* validBookmarks(storage: UnreadStorage, sessionId?: string) {
  const prefix = sessionId === undefined ? BOOKMARK_KEY_PREFIX : sessionPrefix(sessionId);
  for (const key of storage.keys()) {
    if (!key.startsWith(prefix)) continue;
    const split = key.indexOf(":", BOOKMARK_KEY_PREFIX.length);
    if (split <= BOOKMARK_KEY_PREFIX.length) continue;
    const messageId = key.slice(split + 1);
    if (!isBookmarkMessageId(messageId)) continue;
    const value = storage.get<Partial<StoredBookmark> | null>(key);
    if (typeof value?.preview !== "string" || typeof value.ts !== "number" || !Number.isFinite(value.ts)) continue;
    // 旧的界面行号无法可靠还原成持久 id，不能凭段号猜测。
    if (typeof value.turn !== "number" || !Number.isSafeInteger(value.turn) || value.turn < 0) continue;
    let id: string;
    try {
      id = decodeURIComponent(key.slice(BOOKMARK_KEY_PREFIX.length, split));
      if (!key.startsWith(sessionPrefix(id))) continue;
    } catch {
      continue;
    }
    yield { sessionId: id, view: { messageId, turn: value.turn, preview: value.preview, ts: value.ts } };
  }
}

/** 一条会话的收藏，按在对话里出现的先后排。 */
export function loadBookmarks(storage: UnreadStorage, sessionId: string): BookmarkView[] {
  return [...validBookmarks(storage, sessionId)]
    .map((entry) => entry.view)
    .sort((a, b) => a.turn - b.turn || a.ts - b.ts);
}

export function bookmarkedSessionIds(storage: UnreadStorage): Set<string> {
  const ids = new Set<string>();
  for (const entry of validBookmarks(storage)) ids.add(entry.sessionId);
  return ids;
}

/** 记 / 取消一条收藏（取消 = `undefined`）。 */
export async function writeBookmark(
  storage: UnreadStorage,
  sessionId: string,
  messageId: string,
  bookmark: StoredBookmark | undefined,
): Promise<void> {
  await storage.update(`${sessionPrefix(sessionId)}${messageId}`, bookmark);
}

/** 同批提交所有删除；任一写入失败由宿主统一提示一次。 */
export async function forgetBookmarks(storage: UnreadStorage, sessionId: string): Promise<void> {
  const prefix = sessionPrefix(sessionId);
  const keys = storage.keys().filter((key) => key.startsWith(prefix));
  await Promise.all(keys.map(async (key) => storage.update(key, undefined)));
}
