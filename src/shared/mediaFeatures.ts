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

/** 即时预览只留最近 200ms，避免批量到达时把波形拖成延迟回放。 */
export const VOICE_LEVEL_BATCH_LIMIT = 4;

export type MediaFrame =
  | { type: "media/cancelled"; id: number }
  | { type: "media/voiceStage"; id: number; stage: "recording" | "transcribing" }
  /** 只含每 50ms 的归一化音量，不含采样原文；同批从旧到新。 */
  | { type: "media/voiceLevels"; id: number; levels: readonly number[] }
  | { type: "media/recorded"; id: number; result: "ok" | "empty" | "capture-failed" | "local-unavailable" | "busy" | "failed" }
  | { type: "media/translated"; id: number; text: string | null }
  | { type: "media/audio"; id: number; pcm: string; sampleRate: number }
  | { type: "media/readSegment"; id: number; more: boolean; dispatchBelowMs: number }
  | { type: "media/readFailed"; id: number };
