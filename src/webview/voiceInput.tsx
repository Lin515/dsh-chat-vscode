import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { VOICE_LEVEL_BATCH_LIMIT, type MediaFrame } from "../shared/mediaFeatures";
import { Waveform } from "../vendor/media/voice-waveform";
import { post, subscribe } from "./bridge";
import type { ComposerInsertionPort } from "./composerCompletion";
import type { DraftInsertion } from "./composerSessionDraft";
import { ESC_LAYER, useEscapeLayer } from "./escapeOwner";
import { IconClose, IconMicrophone, IconStop } from "./icons";
import { MediaContext, nextMediaRequestId } from "./mediaContext";
import { useTexts } from "./texts";

type VoiceStage = "starting" | "recording" | "transcribing";
type VoiceResult = Exclude<Extract<MediaFrame, { type: "media/recorded" }>["result"], "ok">;
type VoiceRun = { id: number; stage: VoiceStage; levels: number[]; anchor: DraftInsertion; cloud: boolean };

/** 在输入条只挂一份请求生命周期；测量层可以复用无状态按钮。 */
export function useVoiceInput(enabled: boolean, insertion: ComposerInsertionPort) {
  const { features, sessionId } = useContext(MediaContext);
  const voice = enabled ? features?.voice : undefined;
  const present = voice !== undefined;
  const texts = useTexts();
  const [stage, setStage] = useState<VoiceStage>();
  const [result, setResult] = useState<VoiceResult>();
  const [pending, setPending] = useState<string>();
  const active = useRef<VoiceRun>();
  // 官方绘制器轮询 amplitude()；宿主可能一次送来多个 50ms 样本，按顺序取出。
  const waveformSource = useMemo(() => ({
    amplitude() {
      const run = active.current;
      return run?.stage === "recording" ? run.levels.shift() ?? 0 : 0;
    },
  }), []);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useCallback(() => {
    if (document.activeElement === cancelButton.current || document.activeElement === stopButton.current) {
      insertion.focus();
    }
  }, [insertion]);
  const cancel = useCallback(() => {
    if (active.current) post({ type: "media/cancel", id: active.current.id });
    restoreFocus();
    active.current = undefined;
    setStage(undefined);
  }, [restoreFocus]);
  useEscapeLayer(ESC_LAYER.voice, enabled && stage !== undefined, cancel);
  const moveFocusFromStop = useCallback(() => {
    if (document.activeElement === stopButton.current) cancelButton.current?.focus();
  }, []);
  useEffect(() => {
    setStage(undefined);
    setResult(undefined);
    setPending(undefined);
    const unsubscribe = subscribe((frame) => {
      const run = active.current;
      if ((frame.type !== "media/voiceStage" && frame.type !== "media/voiceLevels"
        && frame.type !== "media/recorded" && frame.type !== "media/cancelled") || !run || frame.id !== run.id) return;
      if (frame.type === "media/voiceLevels") {
        if (run.stage !== "recording") return;
        run.levels = run.levels.concat(frame.levels).slice(-VOICE_LEVEL_BATCH_LIMIT);
        return;
      }
      if (frame.type === "media/voiceStage") {
        if (run.stage === "transcribing" && frame.stage === "recording") return;
        if (frame.stage === "transcribing") moveFocusFromStop();
        run.stage = frame.stage;
        setStage(frame.stage);
        return;
      }
      restoreFocus();
      active.current = undefined;
      setStage(undefined);
      if (frame.type === "media/recorded" && frame.result === "ok") {
        if (!insertion.insert(frame.text, run.anchor)) setPending(frame.text);
      } else {
        setResult(frame.type === "media/recorded" ? frame.result : undefined);
      }
    });
    return () => {
      unsubscribe();
      if (active.current) post({ type: "media/cancel", id: active.current.id });
      active.current = undefined;
    };
  }, [enabled, sessionId, insertion, restoreFocus, moveFocusFromStop]);
  useEffect(() => {
    if (!present && active.current) cancel();
  }, [present, cancel]);
  const selection = voice?.status === "ready" ? voice.selection : undefined;
  const start = () => {
    if (active.current || !selection) return;
    const anchor = insertion.capture();
    if (!anchor) return;
    active.current = { id: nextMediaRequestId(), stage: "starting", levels: [], anchor, cloud: selection.location === "cloud" };
    setResult(undefined);
    setPending(undefined);
    setStage("starting");
    post({ type: "media/record", id: active.current.id, selection });
  };
  const title = !selection ? texts.voiceUnavailable : selection.location === "cloud" ? texts.voiceInputCloud : texts.voiceInput;
  const feedback = pending ? texts.voiceDraftConflict : result === "empty" ? texts.voiceEmpty
    : result === "capture-failed" ? texts.voiceCaptureFailed : result === "local-unavailable" ? texts.voiceLocalUnavailable
    : result === "selection-changed" ? texts.voiceSelectionChanged
    : result === "busy" ? texts.voiceBusy : result === "failed" ? texts.voiceFailed : "";
  return {
    button: !present || stage ? null : (
      <span title={title}>
        <button type="button" className="icon-btn" aria-label={title} disabled={!selection}
          onMouseDown={(event) => event.preventDefault()} onClick={start}>
          <IconMicrophone size={14} />
        </button>
      </span>
    ),
    controls: stage && present ? (
      <>
        <button ref={cancelButton} autoFocus type="button" className="icon-btn voice-action"
          title={texts.voiceCancel} aria-label={texts.voiceCancel} onClick={cancel}>
          <IconClose size={14} />
        </button>
        {stage === "recording" ? (
          <Waveform recording={waveformSource} label={texts.voiceCapturing} />
        ) : (
          <span className="media-status voice-progress" role="status">
            {stage === "starting" ? texts.voiceStarting : active.current?.cloud ? texts.voiceWorkingCloud : texts.voiceWorking}
          </span>
        )}
        {stage === "recording" ? (
          <button ref={stopButton} type="button" className="icon-btn voice-action"
            title={texts.voiceStop} aria-label={texts.voiceStop} onClick={() => {
              const run = active.current;
              if (run?.stage !== "recording") return;
              moveFocusFromStop();
              run.stage = "transcribing";
              setStage("transcribing");
              post({ type: "media/stopRecording", id: run.id });
            }}>
            <IconStop size={12} />
          </button>
        ) : null}
      </>
    ) : null,
    feedback: enabled && feedback ? (
      <div className="composer-media-feedback">
        <span className="media-status" role="status" title={pending ?? feedback}>{feedback}</span>
        {pending ? <>
          <button type="button" className="btn voice-recovery" title={texts.voiceInsertResult} onClick={() => {
            if (insertion.insert(pending, insertion.capture(), true)) setPending(undefined);
          }}>{texts.voiceInsertResult}</button>
          <button type="button" className="icon-btn" title={texts.voiceDiscardResult} aria-label={texts.voiceDiscardResult}
            onClick={() => { insertion.focus(); setPending(undefined); }}><IconClose size={14} /></button>
        </> : null}
      </div>
    ) : null,
  };
}
