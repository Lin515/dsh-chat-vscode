import { useContext, useEffect, useRef, useState } from "react";
import type { TranslationPreferences } from "../shared/mediaFeatures";
import { ReasoningTranslation, type TranslationState } from "../vendor/media/reasoning-translation";
import { post, subscribe } from "./bridge";
import { MediaContext, nextMediaRequestId } from "./mediaContext";
import { textsLocale, useTexts } from "./texts";

function translateText(text: string, sessionId: string, locale: "zh" | "en", preferences: TranslationPreferences, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const id = nextMediaRequestId();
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

/** 官方控制器只管分段和调度；扩展根据当前视图和已确认的配置代理每次请求。 */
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
    const controller = new ReasoningTranslation({ provider, targetLanguage: targetLanguage === "auto" ? locale : targetLanguage }, limit,
      (request, signal) => translateText(request.text, sessionId, locale, { provider, targetLanguage }, signal),
      (state) => setResult({ ...state, key }));
    translation.current = controller;
    return () => { controller.dispose(); translation.current = undefined; };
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
