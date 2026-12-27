import { setTimeout as delay } from "node:timers/promises";
import { DshApiError, endpointRemoved, type DshClient } from "./client";
import type { DshTarget } from "./connectTarget";
import type { MediaFeatures, MediaFrame, MediaRequest, VoiceSelection } from "../shared/mediaFeatures";
import { canRecord, selectedProvider } from "../vendor/media/guidance";
import type { ReadingPlan, ReadingTarget, SynthesisFailureCode } from "../vendor/media/reader";
import { MediaCapabilityFollow } from "./mediaCapabilityFollow";
import { MICROPHONE_PCM } from "./microphonePcm";
import { MicrophoneUnavailable, type NativeRecordingOptions } from "./nativeMicrophone";
import type { RpcError } from "./protocol";

type Client = Pick<DshClient, "openStream" | "request">;
type Job = { type: MediaRequest["type"]; abort: AbortController; stop?: AbortController };
type AuthorizedPlan = { target: ReadingTarget; plan: ReadingPlan; needsValidation: boolean };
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
  // 仅把官方判定用到的字段验形；服务端的选择与就绪语义由上游函数决定。
  const catalog = providers.flatMap((provider: unknown) => {
    const { id, location, preparation } = record(provider);
    if (!word(id)) return [];
    const { phase } = record(preparation);
    return [{ id, location, preparation: { phase: typeof phase === "string" ? phase : "" } }];
  });
  const selected = selectedProvider({ providers: catalog, selection: { providerId } });
  const location = selected?.location;
  if (!canRecord(selected) || (location !== "host-local" && location !== "cloud")) {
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

export function readingPlan(value: unknown): ReadingPlan | undefined {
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
  return { seq, sampleRate, voice, dispatchBelowMs, segments: ranges };
}

const SYNTHESIS_FAILURE_CODES: ReadonlySet<unknown> = new Set<SynthesisFailureCode>([
  "sign-in-required", "api-key-invalid", "rate-limited", "quota-exceeded",
  "service-unavailable", "text-rejected", "timeout", "service-error",
]);

function readingFailure(id: number, failure?: RpcError): Extract<MediaFrame, { type: "media/readFailed" }> {
  // 不向页面发服务端原始错误文本；载体中断以无业务错误的失败帧表达。
  if (!failure || !word(failure.code)) return { type: "media/readFailed", id };
  const { code } = failure;
  const synthesisCode = record(failure.details).code;
  return { type: "media/readFailed", id, error: SYNTHESIS_FAILURE_CODES.has(synthesisCode)
    ? { code, synthesisCode: synthesisCode as SynthesisFailureCode } : { code } };
}

const stalePlan = (id: number) => readingFailure(id, { code: "readAloud/stale-plan", message: "" });

function isPcmFrame(pcm: unknown): pcm is string {
  if (typeof pcm !== "string" || !pcm.length || pcm.length > 256 * 1024 || pcm.length % 4 !== 0) return false;
  const padding = pcm.endsWith("==") ? 2 : pcm.endsWith("=") ? 1 : 0;
  const samplesBytes = pcm.length / 4 * 3 - padding;
  return samplesBytes % 2 === 0 && !/[^A-Za-z0-9+/]/.test(padding ? pcm.slice(0, -padding) : pcm);
}

function isReadingJob(job: Job): boolean {
  return job.type === "media/readPlan" || job.type === "media/readSynthesize";
}

/** 复用当前认证连接；观察与请求都归属连接及发起视图，切换时集中撤回。 */
export class OfficialMedia {
  private client?: Client;
  private suspendedClient?: Client;
  private features: MediaFeatures = {};
  private capture?: Capture;
  private speech?: MediaCapabilityFollow;
  private reading?: MediaCapabilityFollow;
  private limits?: LimitsRefresh;
  private recording?: Job;
  private readonly jobs = new Map<string, Map<number, Job>>();
  // 每个视图只保留当前计划的授权；失败后可按官方 Reader 的游标重试同一段。
  private readonly plans = new Map<string, AuthorizedPlan>();

  constructor(
    private readonly port: Port,
    private readonly limitsRetryDelays: readonly number[] = [300, 1000],
    private readonly followRetryDelays?: readonly number[],
  ) {}

  snapshot(): MediaFeatures { return this.features; }

  connect(client: Client, voiceAllowed: boolean): void {
    if (client !== this.suspendedClient) this.close();
    this.suspendedClient = undefined;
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
      this.updateReading(status, status === undefined);
      return status !== undefined;
    }, (temporary) => this.updateReading(undefined, temporary), this.followRetryDelays);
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

  /** 仅供连接控制器确认同一个已认证客户端正在重连时调用。 */
  suspend(): void {
    if (!this.client) return;
    this.suspendedClient = this.client;
    this.resetConnection(true);
  }

  close(): void {
    this.resetConnection(false);
    this.suspendedClient = undefined;
  }

  private resetConnection(temporary: boolean): void {
    const retire = !temporary && (this.client !== undefined || this.suspendedClient !== undefined);
    this.client = undefined;
    this.speech?.close();
    this.reading?.close();
    this.speech = this.reading = undefined;
    this.limits?.abort.abort();
    this.limits = undefined;
    this.capture = undefined;
    this.updateReading(undefined, temporary, retire);
    // updateReading 已处理朗读；其他媒体请求不跨物理连接重放。
    for (const jobs of this.jobs.values()) for (const job of jobs.values()) job.abort.abort();
    this.update({ voice: undefined, translation: undefined });
  }

  release(view: string, notify = false): void {
    this.plans.delete(view);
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

  private updateReading(status: MediaFeatures["readAloud"], temporary = false, retire = false): void {
    let epoch = this.features.readAloudEpoch;
    if (status !== "ready") {
      if (temporary) {
        for (const authorized of this.plans.values()) authorized.needsValidation = true;
      } else {
        if (retire || this.plans.size || this.features.readAloud === "ready") epoch = (epoch ?? 0) + 1;
        this.plans.clear();
      }
      for (const [view, jobs] of this.jobs) {
        for (const [id, job] of jobs) {
          if (!isReadingJob(job)) continue;
          job.abort.abort();
          this.port.emit(view, temporary ? readingFailure(id) : { type: "media/cancelled", id });
        }
      }
    }
    this.update({ readAloud: status, readAloudEpoch: epoch });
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
      if (isReadingJob(job)) emit(readingFailure(id));
      if (request.type === "media/translate") emit({ type: "media/translated", id, text: null });
    };
    if (!client || jobs.size >= 64) { fail(); return; }
    if (request.type === "media/record" && this.recording) {
      emit({ type: "media/recorded", id, result: "busy" });
      return;
    }
    if (isReadingJob(job)) {
      // Reader 一次只请求一个计划或一段；关闭被取代的工作，避免迟到的流跨越新计划。
      for (const [previousId, previous] of jobs) {
        if (!isReadingJob(previous)) continue;
        previous.abort.abort();
        this.port.emit(view, { type: "media/cancelled", id: previousId });
      }
    } else if (request.type !== "media/translate") {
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
    } else if (request.type === "media/readPlan") {
      const { messageId } = request;
      void (async () => {
        if (this.features.readAloud !== "ready" || !session || session !== request.sessionId
          || !word(messageId) || !this.port.canRead(session, messageId)) { fail(); return; }
        this.plans.delete(view);
        const target = { sessionId: session, messageId };
        const plan = readingPlan(await client.request("readAloud/plan", { target }, 30_000, signal));
        if (signal.aborted) return;
        if (!plan || this.port.session(view) !== session || !this.port.canRead(session, messageId)) { fail(); return; }
        this.plans.set(view, { target, plan, needsValidation: false });
        emit({ type: "media/readPlan", id, plan });
      })().catch((error: unknown) => emit(readingFailure(id, error instanceof DshApiError ? error : undefined))).finally(remove);
    } else if (request.type === "media/readSynthesize") {
      const { sessionId, messageId, seq, voice, start, end } = record(request.request);
      const authorized = this.plans.get(view);
      if (this.features.readAloud !== "ready") { fail(); remove(); return; }
      if (!session || session !== sessionId || !word(messageId)
        || authorized?.target.sessionId !== session || authorized.target.messageId !== messageId
        || !this.port.canRead(session, messageId) || authorized.plan.seq !== seq || authorized.plan.voice !== voice
        || !integer(start, 0) || !integer(end, start + 1)
        || !authorized.plan.segments.some((segment) => segment.start === start && segment.end === end)) {
        // 丢失或过期的授权要让 Reader 丢弃旧计划；下一次点击才会重新计划。
        emit(stalePlan(id));
        remove();
        return;
      }
      const startStream = () => {
        let bytes = 0;
        let done = false;
        let stream: ReturnType<Client["openStream"]> | undefined;
        const finish = (cancel: boolean, frame?: MediaFrame) => {
          if (done) return;
          done = true;
          clearTimeout(timeout);
          signal.removeEventListener("abort", abortStream);
          if (cancel) stream?.cancel();
          remove();
          if (frame) emit(frame);
        };
        const abortStream = () => finish(true);
        const timeout = setTimeout(() => finish(true, readingFailure(id)), 180_000);
        signal.addEventListener("abort", abortStream, { once: true });
        try {
          stream = client.openStream("readAloud/synthesize", { request: { sessionId, messageId, seq, voice, start, end } }, {
            onItem: (value) => {
              if (done) return;
              const { pcm } = record(value);
              if (!isPcmFrame(pcm) || (bytes += pcm.length) > 192 * 1024 * 1024) {
                finish(true, readingFailure(id)); return;
              }
              emit({ type: "media/audio", id, pcm });
            },
            onEnd: () => finish(false, bytes ? { type: "media/readEnd", id } : readingFailure(id)),
            onError: (error, source) => finish(false, readingFailure(id, source === "transport" ? undefined : error)),
          });
          if (done) stream.cancel(); // 也允许适配器在 openStream 返回前同步结束。
        } catch { finish(true, readingFailure(id)); }
      };
      if (!authorized.needsValidation) { startStream(); return; }
      // 同一连接恢复后也要重新验证：另一进程可能在同地址启动，或者服务端配置、消息已变。
      void (async () => {
        const fresh = readingPlan(await client.request("readAloud/plan", { target: authorized.target }, 30_000, signal));
        if (signal.aborted) return;
        if (this.client !== client || this.plans.get(view) !== authorized || this.port.session(view) !== session
          || !this.port.canRead(session, messageId) || !fresh || JSON.stringify(fresh) !== JSON.stringify(authorized.plan)) {
          if (this.plans.get(view) === authorized) this.plans.delete(view);
          emit(stalePlan(id));
          remove();
          return;
        }
        authorized.needsValidation = false;
        startStream();
      })().catch((error: unknown) => {
        emit(readingFailure(id, error instanceof DshApiError ? error : undefined));
        remove();
      });
    }
  }
}
