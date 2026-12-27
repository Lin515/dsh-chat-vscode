/** 当前 DSH 连接已确认的可选能力；缺项不代表另一条连接上的能力。 */
export interface MediaFeatures {
  voice?: "ready" | "unavailable";
}

export type MediaRequest =
  | { type: "media/record"; id: number }
  | { type: "media/stopRecording"; id: number }
  | { type: "media/cancel"; id: number };

export type MediaFrame =
  | { type: "media/cancelled"; id: number }
  | { type: "media/voiceStage"; id: number; stage: "recording" | "transcribing" }
  | { type: "media/recorded"; id: number; result: "ok" | "empty" | "capture-failed" | "local-unavailable" | "busy" | "failed" };
