import { useContext, useState, useSyncExternalStore } from "react";
import { createPcmPlayer } from "../vendor/media/pcm-player";
import { Reader, type ReadingTarget } from "../vendor/media/reader";
import { post, subscribe } from "./bridge";
import { IconSpeaker, IconStop } from "./icons";
import { MediaContext, nextMediaRequestId } from "./mediaContext";
import { readingIpc } from "./readingIpc";
import { useTexts } from "./texts";

const reader: Reader = new Reader({
  ...readingIpc({
    nextId: nextMediaRequestId, send: post, listen: subscribe,
    cancelled: () => leaveReading(reader.state.getSnapshot().reading?.sessionId),
  }),
  createPlayer: () => createPcmPlayer(),
  sample: () => { throw new Error("Voice audition is not available in this view"); },
});

export function leaveReading(sessionId: string | undefined): void {
  if (sessionId !== undefined) reader.leave(sessionId);
}

export function ReadAloudButton({ messageId }: { messageId: string }) {
  const { features, sessionId } = useContext(MediaContext);
  const texts = useTexts();
  const [audioFailure, setAudioFailure] = useState<ReadingTarget>();
  const owns = (target: ReadingTarget | null | undefined) => target?.sessionId === sessionId && target?.messageId === messageId;
  const state = useSyncExternalStore(reader.state.subscribe, () => {
    const { reading, notice } = reader.state.getSnapshot();
    return owns(reading) ? "active" : owns(notice) ? "failed" : "idle";
  });
  if (!sessionId || (features?.readAloud === undefined && state !== "active")) return null;
  const failed = state === "failed" || owns(audioFailure);
  const unavailable = features?.readAloud !== "ready" && state !== "active";
  const title = state === "active" ? texts.readAloudStop : unavailable ? texts.readAloudUnavailable : texts.readAloud;
  return <>
    {failed ? <span className="media-status" role="status" title={texts.readAloudFailed}>{texts.readAloudFailed}</span> : null}
    <span title={title}>
      <button type="button" className={`icon-btn${state === "active" ? " is-active" : ""}`}
        aria-label={title} disabled={unavailable} onClick={() => {
          const target = { sessionId, messageId };
          try { reader.toggle(target); setAudioFailure(undefined); }
          catch { setAudioFailure(target); } // Webview 音频输出可能无法创建。
        }}>
        {state === "active" ? <IconStop size={14} /> : <IconSpeaker size={14} />}
      </button>
    </span>
  </>;
}
