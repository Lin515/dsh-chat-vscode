import type { DshClient, StreamHandle } from "./client";
import type { DshTarget } from "./connectTarget";
import type { MediaFeatures, MediaFrame, MediaRequest } from "../shared/mediaFeatures";
import { MicrophoneUnavailable, type NativeRecordingOptions } from "./nativeMicrophone";

type Client = Pick<DshClient, "openStream" | "request">;
type Job = { type: MediaRequest["type"]; abort: AbortController; stop?: AbortController };
type Capture = { maxBytes: number; maxSeconds: number };
type Port = {
  publish: (features: MediaFeatures) => void;
  emit: (view: string, frame: MediaFrame) => void;
  session: (view: string) => string | undefined;
  insert: (view: string, text: string) => void;
  record: (options: NativeRecordingOptions) => Promise<Buffer>;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};
const integer = (n: unknown, min: number, max = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
const word = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 256;

/** 外部模式仅允许明确指定 IPv4 本机回环的连接；不靠 DNS 或其它文件能力的判据放行。 */
export function allowsVoiceInput(target: DshTarget | undefined, baseUrl: string): boolean {
  if (target === "internal" || target === "desktop") return true;
  if (target !== "external") return false;
  try {
    const { protocol, hostname } = new URL(baseUrl);
    return (protocol === "http:" || protocol === "https:") && hostname === "127.0.0.1";
  } catch { return false; }
}

export function speechCatalog(value: unknown): { status: NonNullable<MediaFeatures["voice"]>; capture?: Capture } | undefined {
  const { providers, selection, maxAudioBytes, maxDurationSeconds } = record(value);
  if (!Array.isArray(providers) || !integer(maxAudioBytes, 46) || typeof maxDurationSeconds !== "number"
    || !Number.isFinite(maxDurationSeconds) || maxDurationSeconds < 1) return;
  const { providerId, language: hint } = record(selection);
  if (!word(providerId) || !word(hint)) return;
  const selected = providers.find((provider: unknown) => record(provider).id === providerId);
  const phase = record(record(selected).preparation).phase;
  if (phase !== "ready" && phase !== "standby" && phase !== "waking") return { status: "unavailable" };
  // 对来路不可信的上限保留内存与帧大小保护；实际录音始终同时服从后端两项上限。
  const maxBytes = Math.min(maxAudioBytes, 16 * 1024 * 1024);
  const maxSeconds = Math.min(maxDurationSeconds, (maxBytes - 44) / 32000);
  return { status: "ready", capture: { maxBytes, maxSeconds } };
}

/** 复用当前认证连接；观察与请求都归属连接及发起视图，切换时集中撤回。 */
export class OfficialMedia {
  private client?: Client;
  private features: MediaFeatures = {};
  private voiceAllowed = false;
  private capture?: Capture;
  private speech?: StreamHandle;
  private recording?: Job;
  private readonly jobs = new Map<string, Map<number, Job>>();

  constructor(private readonly port: Port) {}

  snapshot(): MediaFeatures { return this.features; }

  connect(client: Client, voiceAllowed: boolean): void {
    this.close();
    this.client = client;
    this.voiceAllowed = voiceAllowed;
    this.refresh();
  }

  refresh(): void {
    const client = this.client;
    if (!client) return;
    if (this.voiceAllowed && !this.speech) {
      const end = () => {
        if (this.client !== client) return;
        this.speech = undefined;
        this.capture = undefined;
        this.cancelRecordings();
        this.update({ voice: undefined });
      };
      this.speech = client.openStream("speech/follow", {}, {
        onItem: (value) => {
          if (this.client !== client || !this.voiceAllowed) return;
          const speech = speechCatalog(value);
          const previous = this.capture;
          this.capture = speech?.capture;
          if (!this.capture || (previous && (this.capture.maxBytes < previous.maxBytes || this.capture.maxSeconds < previous.maxSeconds))) {
            this.cancelRecordings();
          }
          this.update({ voice: speech?.status });
        }, onEnd: end, onError: end,
      });
    }
  }

  close(): void {
    this.client = undefined;
    this.voiceAllowed = false;
    this.speech?.cancel();
    this.speech = undefined;
    this.capture = undefined;
    for (const view of this.jobs.keys()) this.release(view);
    this.update({ voice: undefined });
  }

  release(view: string, notify = false): void {
    const jobs = this.jobs.get(view);
    this.jobs.delete(view);
    for (const [id, job] of jobs ?? []) {
      job.abort.abort();
      if (notify) this.port.emit(view, { type: "media/cancelled", id });
    }
  }

  cancelRecording(view: string): void {
    for (const [id, job] of this.jobs.get(view) ?? []) {
      if (job.type !== "media/record") continue;
      job.abort.abort();
      this.port.emit(view, { type: "media/cancelled", id });
    }
  }

  private cancelRecordings(): void {
    for (const view of this.jobs.keys()) this.cancelRecording(view);
  }

  private update(patch: Partial<MediaFeatures>): void {
    const next = { ...this.features, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.features)) return;
    this.features = next;
    this.port.publish(next);
  }

  handle(view: string, request: MediaRequest): void {
    const { id } = request;
    if (!integer(id, 1)) return;
    const jobs = this.jobs.get(view) ?? new Map<number, Job>();
    const existing = jobs.get(id);
    if (request.type === "media/cancel") { existing?.abort.abort(); return; }
    if (request.type === "media/stopRecording") { existing?.stop?.abort(); return; }
    if (existing) return;
    const client = this.client;
    const session = this.port.session(view);
    const job: Job = { abort: new AbortController(), type: request.type };
    const { signal } = job.abort;
    const remove = () => {
      if (jobs.get(id) !== job) return;
      jobs.delete(id);
      if (!jobs.size && this.jobs.get(view) === jobs) this.jobs.delete(view);
    };
    const emit = (frame: MediaFrame) => { if (!signal.aborted) this.port.emit(view, frame); };
    const fail = () => {
      if (request.type === "media/record") emit({ type: "media/recorded", id, result: "failed" });
    };
    if (!client || jobs.size >= 64) { fail(); return; }
    if (request.type === "media/record" && this.recording) {
      emit({ type: "media/recorded", id, result: "busy" });
      return;
    }
    for (const previous of jobs.values()) if (previous.type === request.type) previous.abort.abort();
    jobs.set(id, job);
    this.jobs.set(view, jobs);
    signal.addEventListener("abort", remove, { once: true });

    if (request.type === "media/record") {
      const capture = this.capture;
      void (async () => {
        if (!capture) { fail(); return; }
        const stop = job.stop = new AbortController();
        this.recording = job;
        let audio: Buffer;
        try {
          audio = await this.port.record({ maxBytes: capture.maxBytes, maxSeconds: capture.maxSeconds, signal, stop: stop.signal,
            started: () => { if (!stop.signal.aborted) emit({ type: "media/voiceStage", id, stage: "recording" }); },
          });
        } catch (error) {
          emit({ type: "media/recorded", id, result: error instanceof MicrophoneUnavailable ? "local-unavailable" : "capture-failed" });
          return;
        } finally {
          job.stop = undefined;
          this.recording = undefined;
        }
        if (signal.aborted || this.port.session(view) !== session) return;
        if (!audio.length) { emit({ type: "media/recorded", id, result: "empty" }); return; }
        emit({ type: "media/voiceStage", id, stage: "transcribing" });
        // 不传覆盖项，由 DSH 在识别时解析当前保存的提供方和语言。
        const text = record(await client.request("speech/transcribe", {
          request: { audioBase64: audio.toString("base64") },
        }, 120_000, signal)).text;
        if (typeof text !== "string") { fail(); return; }
        const transcript = text.trim();
        if (transcript && !signal.aborted && this.port.session(view) === session) this.port.insert(view, transcript);
        emit({ type: "media/recorded", id, result: transcript ? "ok" : "empty" });
      })().catch(fail).finally(() => job.abort.abort());
    }
  }
}
