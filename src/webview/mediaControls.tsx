import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { MediaFeatures, MediaFrame } from "../shared/mediaFeatures";
import { post, subscribe } from "./bridge";
import { IconMicrophone, IconStop } from "./icons";
import { useTexts } from "./texts";

let sequence = 0;
export const MediaContext = createContext<{ features?: MediaFeatures; sessionId?: string }>({});

type VoiceStage = "starting" | "recording" | "transcribing";
type VoiceResult = Extract<MediaFrame, { type: "media/recorded" }>["result"];

/** 在输入条只挂一份请求生命周期；测量层可以复用无状态按钮。 */
export function useVoiceInput(enabled: boolean) {
  const { features, sessionId } = useContext(MediaContext);
  const voice = enabled ? features?.voice : undefined;
  const present = voice !== undefined;
  const texts = useTexts();
  const [stage, setStage] = useState<VoiceStage>();
  const [result, setResult] = useState<VoiceResult>();
  const active = useRef<{ id: number; stage: VoiceStage }>();
  const cancel = () => {
    if (active.current) post({ type: "media/cancel", id: active.current.id });
    active.current = undefined;
    setStage(undefined);
  };
  useEffect(() => {
    setStage(undefined);
    setResult(undefined);
    const unsubscribe = subscribe((frame) => {
      if ((frame.type !== "media/voiceStage" && frame.type !== "media/recorded" && frame.type !== "media/cancelled")
        || !active.current || frame.id !== active.current.id) return;
      if (frame.type === "media/voiceStage") {
        active.current.stage = frame.stage;
        setStage(frame.stage);
        return;
      }
      active.current = undefined;
      setStage(undefined);
      setResult(frame.type === "media/recorded" ? frame.result : undefined);
    });
    return () => {
      unsubscribe();
      if (active.current) post({ type: "media/cancel", id: active.current.id });
      active.current = undefined;
    };
  }, [present, sessionId]);
  const title = stage === "recording" ? texts.voiceStop : stage ? texts.voiceCancel
    : voice === "ready" ? texts.voiceInput : texts.voiceUnavailable;
  const feedback = stage === "starting" ? texts.voiceStarting : stage === "recording" ? texts.voiceCapturing
    : stage === "transcribing" ? texts.voiceWorking : result === "empty" ? texts.voiceEmpty
    : result === "capture-failed" ? texts.voiceCaptureFailed : result === "local-unavailable" ? texts.voiceLocalUnavailable
    : result === "busy" ? texts.voiceBusy : result === "failed" ? texts.voiceFailed : "";
  return {
    button: voice === undefined ? null : (
      <span title={title}>
        <button type="button" className={`icon-btn${stage ? " is-active" : ""}`} aria-label={title}
          disabled={voice !== "ready" && !stage} onClick={() => {
            if (active.current?.stage === "recording") {
              active.current.stage = "transcribing";
              setStage("transcribing");
              post({ type: "media/stopRecording", id: active.current.id });
            } else if (active.current) {
              cancel();
            } else if (voice === "ready") {
              active.current = { id: ++sequence, stage: "starting" };
              setResult(undefined);
              setStage("starting");
              post({ type: "media/record", id: active.current.id });
            }
          }}>
          {stage ? <IconStop size={14} /> : <IconMicrophone size={14} />}
        </button>
      </span>
    ),
    feedback: feedback ? (
      <div className="composer-media-feedback">
        <span className="media-status" role="status" title={feedback}>{feedback}</span>
        {stage === "recording" ? <button type="button" className="btn btn-ghost" onClick={cancel} title={texts.voiceCancel}>{texts.cancel}</button> : null}
      </div>
    ) : null,
  };
}
