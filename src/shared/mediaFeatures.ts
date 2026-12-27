/** 当前 DSH 连接已确认的可选能力；缺项不代表另一条连接上的能力。 */
export interface MediaFeatures {
  voice?: "ready" | "unavailable";
  readAloud?: "ready" | "unavailable";
  translation?: { provider: string; targetLanguage: string; maxTextChars: number };
}

export type MediaRequest =
  | { type: "media/record"; id: number }
  | { type: "media/stopRecording"; id: number }
  | { type: "media/read"; id: number; messageId: string; sessionId: string }
  | { type: "media/readNext"; id: number }
  | { type: "media/translate"; id: number; sessionId: string; text: string; locale: "zh" | "en" }
  | { type: "media/cancel"; id: number };

export type MediaFrame =
  | { type: "media/cancelled"; id: number }
  | { type: "media/voiceStage"; id: number; stage: "recording" | "transcribing" }
  | { type: "media/recorded"; id: number; result: "ok" | "empty" | "capture-failed" | "local-unavailable" | "busy" | "failed" }
  | { type: "media/translated"; id: number; text: string | null }
  | { type: "media/audio"; id: number; pcm: string; sampleRate: number }
  | { type: "media/readSegment"; id: number; more: boolean; dispatchBelowMs: number }
  | { type: "media/readFailed"; id: number };
