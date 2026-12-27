import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { VOICE_LEVEL_BATCH_LIMIT, type MediaFeatures, type MediaFrame, type TranslationPreferences } from "../shared/mediaFeatures";
import { post, subscribe } from "./bridge";
import type { ComposerInsertionPort } from "./composerCompletion";
import type { DraftInsertion } from "./composerSessionDraft";
import { ESC_LAYER, useEscapeLayer } from "./escapeOwner";
import { IconClose, IconMicrophone, IconSpeaker, IconStop } from "./icons";
import { ReasoningTranslation, type TranslationState } from "./reasoningTranslation";
import { textsLocale, useTexts } from "./texts";
import { Waveform } from "./voiceWaveform";

let sequence = 0;
export const MediaContext = createContext<{ features?: MediaFeatures; sessionId?: string }>({});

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
    active.current = { id: ++sequence, stage: "starting", levels: [], anchor, cloud: selection.location === "cloud" };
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

type Playing = { id: number; key: string; context: AudioContext; end: number; timer?: ReturnType<typeof setTimeout>; unsubscribe: () => void };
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
    void current.context.close().catch(() => {});
  }
  notify();
}

function startReading(sessionId: string, messageId: string, key: string) {
  stopReading();
  const fail = () => { stopReading(); failedKey = key; notify(); };
  try {
    const context = new AudioContext();
    const id = ++sequence;
    const current: Playing = { id, key, context, end: 0, unsubscribe: () => {} };
    playing = current;
    current.unsubscribe = subscribe((frame) => {
      if (!("id" in frame) || frame.id !== id || playing !== current) return;
      if (frame.type === "media/audio") {
        try {
          const bytes = Uint8Array.from(atob(frame.pcm), (char) => char.charCodeAt(0));
          if (!bytes.length || bytes.length % 2) throw new Error("Invalid PCM frame");
          const samples = new DataView(bytes.buffer);
          const audio = context.createBuffer(1, bytes.length / 2, frame.sampleRate);
          const channel = audio.getChannelData(0);
          for (let at = 0; at < channel.length; at++) channel[at] = samples.getInt16(at * 2, true) / 32768;
          const node = context.createBufferSource();
          node.buffer = audio;
          node.connect(context.destination);
          node.onended = () => node.disconnect();
          const startAt = current.end > context.currentTime ? current.end : context.currentTime + 0.03;
          node.start(startAt);
          current.end = startAt + audio.duration;
        } catch { fail(); }
      } else if (frame.type === "media/readSegment") {
        const wait = () => {
          if (playing !== current) return;
          const delay = (current.end - context.currentTime) * 1000 - (frame.more ? frame.dispatchBelowMs : 0);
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

function translateText(text: string, sessionId: string, locale: "zh" | "en", preferences: TranslationPreferences, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const id = ++sequence;
    const unsubscribe = subscribe((frame) => {
      if ((frame.type !== "media/translated" && frame.type !== "media/cancelled") || frame.id !== id) return;
      unsubscribe();
      signal.removeEventListener("abort", cancel);
      if (frame.type === "media/translated" && frame.text !== null) resolve(frame.text);
      else reject(new Error("Reasoning translation failed"));
    });
    const cancel = () => {
      unsubscribe();
      post({ type: "media/cancel", id });
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    post({ type: "media/translate", id, sessionId, text, locale, preferences });
  });
}

export function useReasoningTranslation(source: string, running: boolean, open: boolean) {
  const { features, sessionId } = useContext(MediaContext);
  const texts = useTexts();
  const locale = textsLocale(texts);
  const prefs = features?.translation;
  const key = open && prefs && sessionId ? JSON.stringify([sessionId, prefs.provider, prefs.targetLanguage, prefs.maxTextChars, locale]) : undefined;
  const limit = prefs?.maxTextChars;
  const provider = prefs?.provider;
  const targetLanguage = prefs?.targetLanguage;
  const translation = useRef<ReasoningTranslation>();
  const [result, setResult] = useState<(TranslationState & { key: string })>();
  const [originalKey, setOriginalKey] = useState<string>();
  useEffect(() => {
    if (!key || !sessionId || limit === undefined || !provider || !targetLanguage) return;
    const controller = new ReasoningTranslation(limit, (text, signal) => translateText(text, sessionId, locale, { provider, targetLanguage }, signal),
      (state) => setResult({ ...state, key }));
    translation.current = controller;
    return () => { controller.close(); translation.current = undefined; };
  }, [key, sessionId, locale, limit, provider, targetLanguage]);
  useEffect(() => { translation.current?.update(source, running); }, [key, source, running]);
  const state = result?.key === key ? result : undefined;
  const original = key !== undefined && (originalKey === key || state?.failed);
  return {
    text: original ? source : state?.text ?? source,
    controls: key === undefined ? null : (
      <div className="reasoning-translation-tools">
        {state?.failed ? <>
          <span className="media-status" role="status" title={texts.reasoningTranslationFailed}>{texts.reasoningTranslationFailed}</span>
          <button type="button" className="btn" onClick={() => translation.current?.retry()}>{texts.reasoningTranslationRetry}</button>
        </> : <>
          <button type="button" className="btn" onClick={() => setOriginalKey(original ? undefined : key)}>
            {original ? texts.reasoningTranslation : texts.reasoningOriginal}
          </button>
          {state?.pending ? <span className="media-status" role="status">{texts.reasoningTranslating}</span> : null}
        </>}
      </div>
    ),
  };
}
