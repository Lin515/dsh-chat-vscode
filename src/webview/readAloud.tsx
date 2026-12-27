import { useContext, useSyncExternalStore } from "react";
import { createPcmPlayer } from "../vendor/media/pcm-player";
import { post, subscribe } from "./bridge";
import { IconSpeaker, IconStop } from "./icons";
import { MediaContext, nextMediaRequestId } from "./mediaContext";
import { useTexts } from "./texts";

type Playing = {
  id: number;
  key: string;
  player: ReturnType<typeof createPcmPlayer>;
  timer?: ReturnType<typeof setTimeout>;
  unsubscribe: () => void;
};
let playing: Playing | undefined;
let failedKey: string | undefined;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };
const subscribePlayer = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** 一个面板仅播放一条回复；停止时音频队列、段定时器和服务端流同时释放。 */
export function stopReading(): void {
  const current = playing;
  playing = undefined;
  failedKey = undefined;
  if (current) {
    current.unsubscribe();
    clearTimeout(current.timer);
    post({ type: "media/cancel", id: current.id });
    current.player.close();
  }
  notify();
}

function startReading(sessionId: string, messageId: string, key: string) {
  stopReading();
  const fail = () => { stopReading(); failedKey = key; notify(); };
  try {
    const context = new AudioContext();
    const id = nextMediaRequestId();
    const current: Playing = { id, key, player: createPcmPlayer(context), unsubscribe: () => {} };
    playing = current;
    current.unsubscribe = subscribe((frame) => {
      if (!("id" in frame) || frame.id !== id || playing !== current) return;
      if (frame.type === "media/audio") {
        try {
          const bytes = Uint8Array.from(atob(frame.pcm), (char) => char.charCodeAt(0));
          if (!bytes.length || bytes.length % 2) throw new Error("Invalid PCM frame");
          current.player.enqueue(bytes, frame.sampleRate);
        } catch { fail(); }
      } else if (frame.type === "media/readSegment") {
        const wait = () => {
          if (playing !== current) return;
          const delay = current.player.bufferedSeconds() * 1000 - (frame.more ? frame.dispatchBelowMs : 0);
          if (delay > 0) current.timer = setTimeout(wait, Math.max(20, delay));
          else if (frame.more) post({ type: "media/readNext", id });
          else stopReading();
        };
        wait();
      } else if (frame.type === "media/readFailed") fail();
      else if (frame.type === "media/cancelled") stopReading();
    });
    notify();
    void context.resume().then(() => {
      if (playing === current) post({ type: "media/read", id, sessionId, messageId });
    }, () => { if (playing === current) fail(); });
  } catch { fail(); }
}

export function ReadAloudButton({ messageId }: { messageId: string }) {
  const { features, sessionId } = useContext(MediaContext);
  const texts = useTexts();
  const key = JSON.stringify([sessionId, messageId]);
  const state = useSyncExternalStore(subscribePlayer, () => playing?.key === key ? "playing" : failedKey === key ? "failed" : "idle");
  if (!sessionId || (features?.readAloud === undefined && state !== "playing")) return null;
  const unavailable = features?.readAloud !== "ready" && state !== "playing";
  const title = state === "playing" ? texts.readAloudStop : unavailable ? texts.readAloudUnavailable : texts.readAloud;
  return <>
    {state === "failed" ? <span className="media-status" role="status" title={texts.readAloudFailed}>{texts.readAloudFailed}</span> : null}
    <span title={title}>
      <button type="button" className={`icon-btn${state === "playing" ? " is-active" : ""}`}
        aria-label={title} disabled={unavailable} onClick={() => state === "playing" ? stopReading() : startReading(sessionId, messageId, key)}>
        {state === "playing" ? <IconStop size={14} /> : <IconSpeaker size={14} />}
      </button>
    </span>
  </>;
}
