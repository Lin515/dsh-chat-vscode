import type { AudioFrame, ReadingPlan, ReadingTarget, SegmentRequest, SynthesisFailureCode } from "../vendor/media/reader";

/** 点击开录时界面所见的 DSH 选择；宿主核对后才开始，并固定到本次转写。 */
export interface VoiceSelection {
  providerId: string;
  language: string;
  location: "host-local" | "cloud";
}

export interface TranslationPreferences {
  provider: string;
  targetLanguage: string;
}

/** 当前 DSH 连接已确认的可选能力；缺项不代表另一条连接上的能力。 */
export interface MediaFeatures {
  voice?: { status: "ready"; selection: VoiceSelection } | { status: "unavailable" };
  readAloud?: "ready" | "unavailable";
  /** 只在授权永久撤回时变化；临时断流不清除 Reader 的续读落点。 */
  readAloudEpoch?: number;
  translation?: TranslationPreferences & { maxTextChars: number };
}

export type MediaRequest =
  | { type: "media/record"; id: number; selection: VoiceSelection }
  | { type: "media/stopRecording"; id: number }
  | ({ type: "media/readPlan"; id: number } & ReadingTarget)
  | { type: "media/readSynthesize"; id: number; request: SegmentRequest }
  | { type: "media/translate"; id: number; sessionId: string; text: string; locale: "zh" | "en"; preferences: TranslationPreferences }
  | { type: "media/cancel"; id: number };

/** 即时预览只留最近 200ms，避免批量到达时把波形拖成延迟回放。 */
export const VOICE_LEVEL_BATCH_LIMIT = 4;

export type MediaFrame =
  | { type: "media/cancelled"; id: number }
  | { type: "media/voiceStage"; id: number; stage: "recording" | "transcribing" }
  /** 只含每 50ms 的归一化音量，不含采样原文；同批从旧到新。 */
  | { type: "media/voiceLevels"; id: number; levels: readonly number[] }
  | { type: "media/recorded"; id: number; result: "ok"; text: string }
  | { type: "media/recorded"; id: number; result: "empty" | "capture-failed" | "local-unavailable" | "selection-changed" | "busy" | "failed" }
  | { type: "media/translated"; id: number; text: string | null }
  | { type: "media/readPlan"; id: number; plan: ReadingPlan }
  | ({ type: "media/audio"; id: number } & AudioFrame)
  | { type: "media/readEnd"; id: number }
  | { type: "media/readFailed"; id: number; error?: { code: string; synthesisCode?: SynthesisFailureCode } };
