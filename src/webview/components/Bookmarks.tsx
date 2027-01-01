import { useState } from "react";
import type { BookmarkView } from "../../shared/chat";
import { post } from "../bridge";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { IconBookmark, IconClose } from "../icons";
import { useTexts } from "../texts";
import { formatClock } from "./primitives";

/** 轮尾与收藏抽屉共用的开关：实心 = 已收藏。状态以宿主回帧为准，界面不先改。 */
export function BookmarkButton({ sessionId, messageId, active }: {
  sessionId: string;
  messageId: string;
  active: boolean;
}) {
  const texts = useTexts();
  const label = active ? texts.bookmarkRemove : texts.bookmarkAdd;
  return (
    <button
      type="button"
      className={`icon-btn bookmark-btn${active ? " is-bookmarked" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={() => post({ type: "setBookmark", sessionId, messageId, on: !active })}
    >
      <IconBookmark size={14} filled={active} />
    </button>
  );
}

/** 收藏抽屉：列出当前会话收藏的回答，点一条跳回原文。 */
export function BookmarksPanel({
  sessionId,
  bookmarks,
  onOpen,
  onClose,
}: {
  sessionId: string | undefined;
  bookmarks: readonly BookmarkView[];
  /** 跳到那条回答；`false` = 此刻到不了。 */
  onOpen: (messageId: string) => boolean;
  onClose: () => void;
}) {
  const texts = useTexts();
  const [unreachable, setUnreachable] = useState<string>();
  useEscapeLayer(ESC_LAYER.drawer, true, onClose);
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <div className="drawer" role="dialog" aria-label={texts.bookmarks}>
        <div className="drawer-head">
          <span>{texts.bookmarks}</span>
          <span className="spacer" style={{ flex: 1 }} />
          <button className="icon-btn" title={texts.close} onClick={onClose}>
            <IconClose size={14} />
          </button>
        </div>
        <div className="drawer-body">
          {bookmarks.length === 0 ? (
            <div className="popover-empty">{texts.bookmarksEmpty}</div>
          ) : (
            bookmarks.map((bookmark) => (
              <div key={bookmark.messageId} className="bookmark-item">
                <button
                  type="button"
                  className="bookmark-open"
                  title={texts.bookmarkOpen}
                  onClick={() => setUnreachable(onOpen(bookmark.messageId) ? undefined : bookmark.messageId)}
                >
                  <span className="bookmark-preview">{bookmark.preview}</span>
                  <span className="bookmark-time">{formatClock(bookmark.ts)}</span>
                  {unreachable === bookmark.messageId ? (
                    <span className="bookmark-unreachable" role="status">{texts.bookmarkUnreachable}</span>
                  ) : null}
                </button>
                {sessionId ? (
                  <BookmarkButton sessionId={sessionId} messageId={bookmark.messageId} active />
                ) : null}
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
