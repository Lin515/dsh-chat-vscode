import { setTimeout as delay } from "node:timers/promises";
import { endpointRemoved, type DshClient } from "./client";
import type { DshTarget } from "./connectTarget";
import type { MediaFeatures, MediaFrame, MediaRequest, VoiceSelection } from "../shared/mediaFeatures";
import { MediaCapabilityFollow } from "./mediaCapabilityFollow";
import { MICROPHONE_PCM } from "./microphonePcm";
import { MicrophoneUnavailable, type NativeRecordingOptions } from "./nativeMicrophone";

type Client = Pick<DshClient, "openStream" | "request">;
type Job = { type: MediaRequest["type"]; abort: AbortController; next?: () => void; stop?: AbortController };
type Capture = { selection: VoiceSelection; maxBytes: number; maxSeconds: number };
type LimitsRefresh = { abort: AbortController; done: Promise<void>; status: "pending" | "ready" | "absent" | "failed" };
type Port = {
  publish: (features: MediaFeatures) => void;
  emit: (view: string, frame: MediaFrame) => void;
  session: (view: string) => string | undefined;
  canRead: (session: string, id: string) => boolean;
  record: (options: NativeRecordingOptions) => Promise<Buffer>;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};
const integer = (n: unknown, min: number, max = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
const word = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 256;
const language = (s: unknown): s is string => typeof s === "string" && /^[a-z]{2,8}(?:-[a-z\d]{1,8})*$/i.test(s);

/** 外部模式仅允许明确指定 IPv4 本机回环的连接；不靠 DNS 或其它文件能力的判据放行。 */
export function allowsVoiceInput(target: DshTarget | undefined, baseUrl: string): boolean {
  if (target === "internal" || target === "desktop") return true;
  if (target !== "external") return false;
  try {
    const { protocol, hostname } = new URL(baseUrl);
    return (protocol === "http:" || protocol === "https:") && hostname === "127.0.0.1";
  } catch { return false; }
}

export function speechCatalog(value: unknown): { voice: NonNullable<MediaFeatures["voice"]>; capture?: Capture } | undefined {
  const { providers, selection: selectedPreference, maxAudioBytes, maxDurationSeconds } = record(value);
  const { wavHeaderBytes, frameBytes, bytesPerSecond } = MICROPHONE_PCM;
  if (!Array.isArray(providers) || !integer(maxAudioBytes, wavHeaderBytes + frameBytes) || typeof maxDurationSeconds !== "number"
    || !Number.isFinite(maxDurationSeconds) || maxDurationSeconds < 1) return;
  const { providerId, language: hint } = record(selectedPreference);
  if (!word(providerId) || !word(hint)) return;
  const selected = record(providers.find((provider: unknown) => record(provider).id === providerId));
  const phase = record(selected.preparation).phase;
  const { location } = selected;
  if ((location !== "host-local" && location !== "cloud") || (phase !== "ready" && phase !== "standby" && phase !== "waking")) {
    return { voice: { status: "unavailable" } };
  }
  // 对来路不可信的上限保留内存与帧大小保护；实际录音始终同时服从后端两项上限。
  const maxBytes = Math.min(maxAudioBytes, 16 * 1024 * 1024);
  const maxSeconds = Math.min(maxDurationSeconds, (maxBytes - wavHeaderBytes) / bytesPerSecond);
  const selection: VoiceSelection = { providerId, language: hint, location };
  return { voice: { status: "ready", selection }, capture: { selection, maxBytes, maxSeconds } };
}

export function translationLimits(value: unknown): MediaFeatures["translation"] {
  const { maxTextChars, preferences } = record(value);
  const { provider, targetLanguage } = record(preferences);
  if (integer(maxTextChars, 2) && word(provider) && language(targetLanguage)) {
    return { maxTextChars, provider, targetLanguage };
  }
}

export function readingPlan(value: unknown) {
  const { seq, segments, dispatchBelowMs, sampleRate, voice } = record(value);
  if (!integer(seq, 0) || !integer(sampleRate, 3000, 192000) || !word(voice)
    || typeof dispatchBelowMs !== "number" || !Number.isFinite(dispatchBelowMs) || dispatchBelowMs <= 0 || dispatchBelowMs > 300_000
    || !Array.isArray(segments) || segments.length > 65536) return;
  const ranges: { start: number; end: number }[] = [];
  let lastEnd = 0;
  for (const raw of segments) {
    const { start, end } = record(raw);
    if (!integer(start, lastEnd) || !integer(end, start + 1)) return;
    ranges.push({ start, end });
    lastEnd = end;
  }
  return { seq, sampleRate, voice, dispatchBelowMs, ranges };
}

/** 复用当前认证连接；观察与请求都归属连接及发起视图，切换时集中撤回。 */
export class OfficialMedia {
  private client?: Client;
  private features: MediaFeatures = {};
  private capture?: Capture;
  private speech?: MediaCapabilityFollow;
  private reading?: MediaCapabilityFollow;
  private limits?: LimitsRefresh;
  private recording?: Job;
  private readonly jobs = new Map<string, Map<number, Job>>();

  constructor(
    private readonly port: Port,
    private readonly limitsRetryDelays: readonly number[] = [300, 1000],
    private readonly followRetryDelays?: readonly number[],
  ) {}

  snapshot(): MediaFeatures { return this.features; }

  connect(client: Client, voiceAllowed: boolean): void {
    this.close();
    this.client = client;
    if (voiceAllowed) {
      this.speech = new MediaCapabilityFollow(client, "speech/follow", (value) => {
        const speech = speechCatalog(value);
        this.capture = speech?.capture;
        // 新目录只影响下一次开录；正在进行的录音仍使用开录时的选择和限额。
        this.update({ voice: speech?.voice });
        return speech !== undefined;
      }, () => {
        this.capture = undefined;
        this.cancelRecordings();
        this.update({ voice: undefined });
      }, this.followRetryDelays);
    }
    this.reading = new MediaCapabilityFollow(client, "readAloud/follow", (value) => {
      const { state } = record(value);
      const status = state === "ready" ? "ready" : state === "unavailable" || state === "sign-in-required" ? "unavailable" : undefined;
      this.update({ readAloud: status });
      return status !== undefined;
    }, () => this.update({ readAloud: undefined }), this.followRetryDelays);
    this.refresh();
  }

  refresh(): void {
    const client = this.client;
    if (!client) return;
    this.speech?.refresh();
    this.reading?.refresh();
    this.refreshTranslationLimits(client);
  }

  private refreshTranslationLimits(client: Client): void {
    this.limits?.abort.abort();
    const abort = new AbortController();
    const { signal } = abort;
    const limits: LimitsRefresh = { abort, done: Promise.resolve(), status: "pending" };
    this.limits = limits;
    limits.done = (async () => {
      for (const backoff of [0, ...this.limitsRetryDelays]) {
        if (backoff > 0) await delay(backoff, undefined, { signal }).catch(() => undefined);
        if (signal.aborted) return;
        try {
          const prefs = translationLimits(await client.request("cotTranslation/limits", {}, 10_000, signal));
          if (signal.aborted) return;
          if (!prefs) continue;
          limits.status = "ready";
          this.update({ translation: prefs });
          return;
        } catch (error) {
          if (signal.aborted) return;
          if (!endpointRemoved(error)) continue;
          limits.status = "absent";
          this.update({ translation: undefined });
          return;
        }
      }
      // 临时故障保留上次确认的界面，但不能据此发送新文本。
      limits.status = "failed";
    })();
  }

  private async confirmedTranslation(client: Client, signal: AbortSignal) {
    if (this.limits?.status === "failed" && this.features.translation) this.refreshTranslationLimits(client);
    while (!signal.aborted && this.client === client) {
      const limits = this.limits;
      if (!limits) return;
      await limits.done;
      if (signal.aborted || this.client !== client) return;
      if (limits === this.limits) return limits.status === "ready" ? this.features.translation : undefined;
    }
  }

  close(): void {
    this.client = undefined;
    this.speech?.close();
    this.reading?.close();
    this.speech = this.reading = undefined;
    this.limits?.abort.abort();
    this.limits = undefined;
    this.capture = undefined;
    for (const view of this.jobs.keys()) this.release(view);
    this.update({ voice: undefined, readAloud: undefined, translation: undefined });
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
    if (request.type === "media/readNext") { existing?.next?.(); return; }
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
      if (request.type === "media/read") emit({ type: "media/readFailed", id });
      if (request.type === "media/translate") emit({ type: "media/translated", id, text: null });
    };
    if (!client || jobs.size >= 64) { fail(); return; }
    if (request.type === "media/record" && this.recording) {
      emit({ type: "media/recorded", id, result: "busy" });
      return;
    }
    if (request.type !== "media/translate") {
      for (const previous of jobs.values()) if (previous.type === request.type) previous.abort.abort();
    }
    jobs.set(id, job);
    this.jobs.set(view, jobs);
    signal.addEventListener("abort", remove, { once: true });

    if (request.type === "media/record") {
      const capture = this.capture;
      void (async () => {
        if (!capture) { fail(); return; }
        const expected = record(request.selection);
        const { providerId, language, location } = capture.selection;
        if (expected.providerId !== providerId || expected.language !== language || expected.location !== location) {
          emit({ type: "media/recorded", id, result: "selection-changed" });
          return;
        }
        const stop = job.stop = new AbortController();
        this.recording = job;
        let audio: Buffer;
        try {
          audio = await this.port.record({ maxBytes: capture.maxBytes, maxSeconds: capture.maxSeconds, signal, stop: stop.signal,
            started: () => { if (!stop.signal.aborted) emit({ type: "media/voiceStage", id, stage: "recording" }); },
            levels: (levels) => {
              if (job.stop === stop && !stop.signal.aborted) emit({ type: "media/voiceLevels", id, levels });
            },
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
        // 明确传开录时的提供方与语言；提供方下线时由 DSH 拒绝，不按最新偏好回退。
        const text = record(await client.request("speech/transcribe", {
          request: { audioBase64: audio.toString("base64"), providerId, language },
        }, 120_000, signal)).text;
        if (typeof text !== "string") { fail(); return; }
        const transcript = text.trim();
        if (this.port.session(view) !== session) return;
        emit(transcript ? { type: "media/recorded", id, result: "ok", text: transcript }
          : { type: "media/recorded", id, result: "empty" });
      })().catch(fail).finally(() => job.abort.abort());
    } else if (request.type === "media/translate") {
      void (async () => {
        if (!this.features.translation || !session || session !== request.sessionId || typeof request.text !== "string"
          || !request.text.trim()
          || (request.locale !== "zh" && request.locale !== "en")) { fail(); return; }
        const prefs = await this.confirmedTranslation(client, signal);
        const expected = record(request.preferences);
        if (signal.aborted) return;
        if (!prefs || this.limits?.status !== "ready" || prefs !== this.features.translation
          || this.port.session(view) !== session || request.text.length > prefs.maxTextChars
          || prefs.provider !== expected.provider || prefs.targetLanguage !== expected.targetLanguage) { fail(); return; }
        const text = await client.request<unknown>("cotTranslation/translate", { request: {
          sessionId: session, text: request.text, provider: prefs.provider,
          targetLanguage: prefs.targetLanguage === "auto" ? request.locale : prefs.targetLanguage,
        } }, 120_000, signal);
        emit({ type: "media/translated", id, text: typeof text === "string" ? text : null });
      })().catch(fail).finally(remove);
    } else {
      const { messageId } = request;
      void (async () => {
        if (this.features.readAloud !== "ready" || !session || session !== request.sessionId
          || !word(messageId) || !this.port.canRead(session, messageId)) { fail(); remove(); return; }
        const target = { sessionId: session, messageId };
        const plan = readingPlan(await client.request("readAloud/plan", { target }, 30_000, signal));
        if (signal.aborted) return;
        if (!plan || !plan.ranges.length) { fail(); remove(); return; }
        let index = 0;
        const next = () => {
          job.next = undefined;
          const range = plan.ranges[index++];
          let bytes = 0;
          const endStream = () => { clearTimeout(timeout); signal.removeEventListener("abort", cancel); };
          const cancel = () => { endStream(); stream.cancel(); };
          const failed = () => { cancel(); fail(); remove(); };
          const stream = client.openStream("readAloud/synthesize", { request: { ...target, ...range, seq: plan.seq, voice: plan.voice } }, {
            onItem: (value) => {
              const { pcm } = record(value);
              if (typeof pcm !== "string" || !pcm.length || pcm.length > 256 * 1024 || (bytes += pcm.length) > 192 * 1024 * 1024) {
                failed(); return;
              }
              emit({ type: "media/audio", id, pcm, sampleRate: plan.sampleRate });
            },
            onEnd: () => {
              endStream();
              if (!bytes) { fail(); remove(); return; }
              const more = index < plan.ranges.length;
              if (more) job.next = next;
              else remove();
              emit({ type: "media/readSegment", id, more, dispatchBelowMs: plan.dispatchBelowMs });
            }, onError: failed,
          });
          const timeout = setTimeout(failed, 180_000);
          signal.addEventListener("abort", cancel, { once: true });
        };
        next();
      })().catch(() => { fail(); remove(); });
    }
  }
}
