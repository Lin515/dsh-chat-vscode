/** 官方可选能力的离线回归；录音用合成 PCM，不打开麦克风，不连接 DSH 或模型。 */
import assert from "node:assert/strict";
import { SessionAdapter } from "../src/dsh/adapter";
import { DshApiError, type DshClient } from "../src/dsh/client";
import { allowsVoiceInput, OfficialMedia, readingPlan, speechCatalog, translationLimits } from "../src/dsh/mediaFeatures";
import { captureMicrophoneProcess, createVoiceLevelMeter, encodeMicrophoneWave, MicrophoneUnavailable, type NativeRecordingOptions } from "../src/dsh/nativeMicrophone";
import { VOICE_LEVEL_BATCH_LIMIT, type MediaFrame } from "../src/shared/mediaFeatures";
import { readingTarget } from "../src/shared/readingTarget";
import { Reader, type ReaderState } from "../src/vendor/media/reader";
import { reasoningFragments, ReasoningTranslation, type TranslationState } from "../src/vendor/media/reasoning-translation";
import { readingIpc } from "../src/webview/readingIpc";

const speech = {
  maxAudioBytes: 4 * 1024 * 1024, maxDurationSeconds: 120,
  providers: [{ id: "local", location: "host-local", preparation: { phase: "standby" } }], selection: { providerId: "local", language: "auto" },
};
const cloudSpeech = {
  ...speech, selection: { providerId: "cloud", language: "zh" },
  providers: [...speech.providers, { id: "cloud", location: "cloud", preparation: { phase: "ready" } }],
};
const local = { ...speech.selection, location: "host-local" } as const;
const cloud = { ...cloudSpeech.selection, location: "cloud" } as const;
const limits = { maxTextChars: 2000, preferences: { provider: "bing", targetLanguage: "auto" }, availableProviders: ["bing"] };
const plan = { seq: 12, segments: [{ start: 0, end: 25 }, { start: 25, end: 50 }], dispatchBelowMs: 1500, sampleRate: 24000, voice: "voice" };
let currentPlan = plan;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

assert.deepEqual(speechCatalog(speech)?.voice, { status: "ready", selection: local });
for (const phase of ["ready", "standby", "waking", "preparing"]) {
  const catalog = { ...speech, providers: [{ ...speech.providers[0], preparation: { phase } }] };
  assert.equal(speechCatalog(catalog)?.voice.status, phase === "preparing" ? "unavailable" : "ready");
}
assert.equal(speechCatalog({ ...speech, providers: [] })?.voice.status, "unavailable");
assert.equal(speechCatalog({ ...speech, providers: [{ id: "local", preparation: { phase: "ready" } }] })?.voice.status, "unavailable");
assert.equal(speechCatalog({ ...speech, maxAudioBytes: -1 }), undefined);
assert.equal(speechCatalog({ ...speech, maxAudioBytes: 32044 })?.capture?.maxSeconds, 1);
assert.equal(translationLimits({ ...limits, maxTextChars: 0 }), undefined);
assert.equal(readingPlan({ ...plan, segments: [{ start: 3, end: 4 }, { start: 2, end: 9 }] }), undefined);
assert.deepEqual(readingPlan({ ...plan, segments: [] }), { ...plan, segments: [] });
assert.equal(allowsVoiceInput("internal", "http://127.0.0.1:6001"), true);
assert.equal(allowsVoiceInput("desktop", "https://127.0.0.1:6001"), true);
assert.equal(allowsVoiceInput("external", "https://127.0.0.1:6001"), true);
for (const url of ["http://localhost:6001", "http://127.0.0.2", "https://[::1]", "https://127.0.0.1.example.org", "https://127.0.0.1@192.168.0.1", "broken"]) {
  assert.equal(allowsVoiceInput("external", url), false, url);
}

const adapter = new SessionAdapter(() => {});
adapter.applyEvent({ type: "turn/start", data: { turn: 1 }, time: 1, seq: 1 });
adapter.applyEvent({ type: "assistant/message", data: { turn: 1, step: 1, message: {
  id: "durable-message", role: "assistant", content: [{ type: "text", text: "Reply" }],
} }, time: 2, seq: 2 });
adapter.applyEvent({ type: "assistant/message", data: { turn: 1, step: 2, message: {
  id: "no-reply", role: "assistant", content: [{ type: "reasoning", text: "Reasoning" }],
} }, time: 3, seq: 3 });
adapter.applyEvent({ type: "turn/end", data: { turn: 1, reason: { kind: "completed" } }, time: 4, seq: 4 });
const reply = adapter.snapshotMessages().find((message) => message.role === "assistant");
assert.ok(reply);
assert.equal(readingTarget(reply), "durable-message", "只有推理的后一步不抢朗读目标");
assert.notEqual(reply.id, readingTarget(reply));

type Callbacks = Parameters<DshClient["openStream"]>[2];
const frames: MediaFrame[] = [];
const hits: { endpoint: string; args: unknown; signal?: AbortSignal }[] = [];
const streams: { endpoint: string; callbacks: Callbacks; cancelled: boolean }[] = [];
let releasedTranslation: ((text: string) => void) | undefined;
let session: string | undefined = "session";
let supported = false;
const limitsResponses: (() => unknown)[] = [];
const recordings: NativeRecordingOptions[] = [];
const wave = encodeMicrophoneWave(Buffer.from([1, 2, 3, 4, 255]));
let releaseTranscript: ((text: string) => void) | undefined;
let observedMediaFrame: ((frame: MediaFrame) => void) | undefined;
const media = new OfficialMedia({
  publish: () => {}, emit: (_view, frame) => { frames.push(frame); observedMediaFrame?.(frame); }, session: () => session,
  canRead: (_session, id) => id === readingTarget(reply),
  record: (options) => {
    recordings.push(options);
    return new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      options.stop.addEventListener("abort", () => resolve(wave), { once: true });
      options.started();
    });
  },
}, [0, 0], [0]);
const client: Pick<DshClient, "openStream" | "request"> = {
  openStream(endpoint, args, callbacks) {
    const stream = { endpoint, callbacks, cancelled: false };
    streams.push(stream);
    hits.push({ endpoint, args });
    return { cancel: () => { stream.cancelled = true; } };
  },
  async request<T>(endpoint: string, args: Record<string, unknown>, _timeout?: number, signal?: AbortSignal) {
    hits.push({ endpoint, args, signal });
    if (endpoint === "cotTranslation/limits") {
      const respond = limitsResponses.shift();
      if (respond) return await respond() as T;
      if (supported) return limits as T;
    }
    if (endpoint === "readAloud/plan") return currentPlan as T;
    if (endpoint === "cotTranslation/translate") return await new Promise<string>((resolve) => { releasedTranslation = resolve; }) as T;
    if (endpoint === "speech/transcribe") return await new Promise<{ text: string }>((resolve) => {
      releaseTranscript = (text) => resolve({ text });
    }) as T;
    throw new DshApiError("gateway/endpoint-not-found", "absent");
  },
};
media.connect(client, true);
await settle();
for (const stream of streams) stream.callbacks.onError?.({ code: "gateway/endpoint-not-found", message: "absent" });
assert.deepEqual(JSON.parse(JSON.stringify(media.snapshot())), {});
media.handle("view", { type: "media/record", id: 1, selection: local });
await settle();
assert.equal(recordings.length, 0);

supported = true;
media.refresh();
await settle();
streams.findLast((stream) => stream.endpoint === "speech/follow")!.callbacks.onItem(speech);
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().readAloud, "ready");
assert.deepEqual(media.snapshot().voice, { status: "ready", selection: local });
assert.equal(media.snapshot().translation?.provider, "bing");

media.handle("view", { type: "media/record", id: 11, selection: local });
assert.equal(recordings[0].maxBytes, speech.maxAudioBytes);
assert.equal(recordings[0].maxSeconds, speech.maxDurationSeconds);
assert.deepEqual(frames.at(-1), { type: "media/voiceStage", id: 11, stage: "recording" });
recordings[0].levels([0, 0.125]);
assert.deepEqual(frames.at(-1), { type: "media/voiceLevels", id: 11, levels: [0, 0.125] });
assert.ok(!hits.some(({ endpoint }) => endpoint === "speech/transcribe"));
media.handle("other-view", { type: "media/record", id: 12, selection: local });
assert.deepEqual(frames.at(-1), { type: "media/recorded", id: 12, result: "busy" });
media.handle("other-view", { type: "media/stopRecording", id: 11 });
assert.equal(recordings[0].stop.aborted, false);
// 同限额下从本机自动切到云端，已开始的录音仍使用开录时的提供方和语言。
const speechStream = streams.findLast((stream) => stream.endpoint === "speech/follow")!;
speechStream.callbacks.onItem(cloudSpeech);
assert.deepEqual(media.snapshot().voice, { status: "ready", selection: cloud });
assert.equal(recordings[0].signal.aborted, false);
const beforeStop = frames.length;
media.handle("view", { type: "media/stopRecording", id: 11 });
recordings[0].levels([1]);
assert.equal(frames.length, beforeStop, "手动停止后不再发送收尾数据的音量");
await settle();
assert.deepEqual(frames.at(-1), { type: "media/voiceStage", id: 11, stage: "transcribing" });
assert.deepEqual(hits.at(-1)?.args, { request: { audioBase64: wave.toString("base64"), providerId: "local", language: "auto" } });
releaseTranscript?.(" draft only ");
await settle();
assert.deepEqual(frames.at(-1), { type: "media/recorded", id: 11, result: "ok", text: "draft only" });

// 点击时界面还显示本机，但宿主已经看到云端：不打开麦克风，也不私自改投。
media.handle("view", { type: "media/record", id: 16, selection: local });
assert.deepEqual(frames.at(-1), { type: "media/recorded", id: 16, result: "selection-changed" });
assert.equal(recordings.length, 1);

media.handle("view", { type: "media/record", id: 13, selection: cloud });
media.cancelRecording("view");
recordings[1].levels([1]);
await settle();
assert.equal(recordings[1].signal.aborted, true);
assert.equal(recordings[1].stop.aborted, false);
assert.equal(hits.filter(({ endpoint }) => endpoint === "speech/transcribe").length, 1);
assert.deepEqual(frames.at(-1), { type: "media/cancelled", id: 13 });

media.handle("view", { type: "media/record", id: 14, selection: cloud });
media.handle("view", { type: "media/stopRecording", id: 14 });
await settle();
assert.deepEqual(hits.at(-1)?.args, { request: { audioBase64: wave.toString("base64"), providerId: "cloud", language: "zh" } });
media.handle("view", { type: "media/cancel", id: 14 });
releaseTranscript?.("cancelled transcript");
await settle();
assert.equal(hits.at(-1)?.signal?.aborted, true);
assert.ok(!frames.some((frame) => frame.type === "media/recorded" && frame.id === 14));

media.handle("view", { type: "media/readPlan", id: 2, sessionId: "session", messageId: "virtual-turn" });
assert.equal(hits.some(({ endpoint }) => endpoint === "readAloud/plan"), false);
const target = { sessionId: "session", messageId: "durable-message" };
const segment = { ...target, seq: plan.seq, voice: plan.voice, ...plan.segments[0] };
const synth = (id: number, request = segment) => ({ type: "media/readSynthesize", id, request } as const);
const callsTo = (endpoint: string) => hits.filter((hit) => hit.endpoint === endpoint);
const synthCalls = () => callsTo("readAloud/synthesize");
media.handle("view", synth(3));
assert.equal(synthCalls().length, 0, "不能绕过计划直接向 DSH 合成");
media.handle("view", { type: "media/readPlan", id: 3, ...target });
await settle();
assert.deepEqual(hits.find(({ endpoint }) => endpoint === "readAloud/plan")?.args,
  { target });
assert.deepEqual(frames.at(-1), { type: "media/readPlan", id: 3, plan });
media.handle("other-view", synth(19));
media.handle("view", synth(19, { ...segment, sessionId: "another" }));
media.handle("view", synth(19, { ...segment, messageId: "virtual-turn" }));
media.handle("view", synth(19, { ...segment, start: 1 }));
media.handle("view", synth(19, { ...segment, seq: segment.seq + 1 }));
media.handle("view", synth(19, { ...segment, voice: "other-voice" }));
assert.equal(synthCalls().length, 0, "窗口、会话、消息、段范围、序号及语音都须与宿主授权一致");
media.handle("view", synth(20));
assert.deepEqual(hits.at(-1)?.args, { request: segment });
const first = streams.at(-1)!;
first.callbacks.onItem({ pcm: "AAA=" });
first.callbacks.onEnd?.();
assert.deepEqual(frames.slice(-2), [{ type: "media/audio", id: 20, pcm: "AAA=" }, { type: "media/readEnd", id: 20 }]);
assert.equal(synthCalls().length, 1, "宿主不会自行预取下一段");
media.handle("view", synth(21, { ...segment, ...plan.segments[1] }));
streams.at(-1)!.callbacks.onItem({ pcm: "AA==" }); // 只有半个 PCM16 样本。
assert.equal(streams.at(-1)!.cancelled, true);
assert.deepEqual(frames.at(-1), { type: "media/readFailed", id: 21 });
media.handle("view", synth(22, { ...segment, ...plan.segments[1] }));
const second = streams.at(-1)!;

const translationRequest = { type: "media/translate", sessionId: "session", text: "original", locale: "zh", preferences: limits.preferences } as const;
media.handle("view", { ...translationRequest, id: 4, sessionId: "another" });
assert.equal(hits.some(({ endpoint }) => endpoint === "cotTranslation/translate"), false);
media.handle("view", { ...translationRequest, id: 5 });
await settle();
assert.deepEqual(hits.at(-1)?.args, { request: { sessionId: "session", text: "original", provider: "bing", targetLanguage: "zh" } });
session = "another";
media.release("view", true);
assert.equal(second.cancelled, true);
assert.equal(hits.at(-1)?.signal?.aborted, true);
session = "session";
media.handle("view", synth(23));
assert.equal(synthCalls().length, 3, "离开会话即使切回也不能继续使用原视图的授权计划");
releasedTranslation?.("译文");
await settle();
assert.ok(!frames.some((frame) => frame.type === "media/translated" && frame.id === 5));
const closingEpoch = media.snapshot().readAloudEpoch ?? 0;
media.close();
assert.deepEqual(JSON.parse(JSON.stringify(media.snapshot())), { readAloudEpoch: closingEpoch + 1 });
const callsBeforeRemote = hits.length;
media.connect(client, allowsVoiceInput("external", "https://example.org"));
await settle();
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().voice, undefined);
assert.equal(media.snapshot().readAloud, "ready");
assert.equal(media.snapshot().translation?.provider, "bing");
media.handle("view", { type: "media/record", id: 15, selection: local });
await settle();
assert.ok(!hits.slice(callsBeforeRemote).some(({ endpoint }) => endpoint.startsWith("speech/")));
assert.equal(recordings.length, 3);

// 真正的 Reader 经 Webview IPC 适配向宿主取计划和片段；测试只代替 PCM 设备和 DSH。
let ipcId = 100;
const readers = new Set<(frame: MediaFrame) => void>();
observedMediaFrame = (frame) => { for (const notify of readers) notify(frame); };
const players: { seconds: number; closed: boolean; queued: number }[] = [];
const reader: Reader = new Reader({
  ...readingIpc({
    nextId: () => ++ipcId,
    send: (request) => media.handle("view", request),
    listen: (notify) => { readers.add(notify); return () => { readers.delete(notify); }; },
    cancelled: () => reader.leave(target.sessionId),
  }),
  sample: () => { throw new Error("unexpected sample"); },
  createPlayer: () => {
    const player = { seconds: 0, closed: false, queued: 0 };
    players.push(player);
    return {
      enqueue(pcm, sampleRate) {
        assert.deepEqual([...pcm], [0, 0]);
        assert.equal(sampleRate, plan.sampleRate);
        player.seconds = 0.06;
        player.queued++;
      },
      bufferedSeconds: () => player.seconds,
      close: () => { player.closed = true; },
    };
  },
});
function waitReader(predicate: (state: ReaderState) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!predicate(reader.state.getSnapshot())) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve();
    };
    const timeout = setTimeout(() => { unsubscribe(); reject(new Error("Reader state did not change")); }, 2000);
    const unsubscribe = reader.state.subscribe(check);
    check();
  });
}
const readPlanCount = callsTo("readAloud/plan").length;
const synthStart = synthCalls().length;
reader.toggle(target);
await settle();
assert.deepEqual(synthCalls().at(-1)?.args, { request: segment });
streams.at(-1)!.callbacks.onItem({ pcm: "AAA=" });
streams.at(-1)!.callbacks.onEnd?.();
await settle();
const laterSegment = { ...segment, ...plan.segments[1] };
assert.deepEqual(synthCalls().at(-1)?.args, { request: laterSegment });
assert.equal(reader.state.getSnapshot().reading?.phase, "playing");
streams.at(-1)!.callbacks.onError?.({ code: "readAloud/synthesis-failed", message: "provider detail", details: { code: "timeout" } });
await settle();
assert.equal(readers.size, 0);
assert.equal(players[0].closed, false, "后段失败时仍播完已排队的音频");
assert.equal(reader.state.getSnapshot().notice, null);
players[0].seconds = 0;
await waitReader((state) => state.notice?.kind === "timeout");
assert.equal(players[0].closed, true);
assert.equal(synthCalls().length, synthStart + 2, "瞬时失败不静默自动重试");

reader.toggle(target);
await settle();
assert.equal(callsTo("readAloud/plan").length, readPlanCount + 1, "重试沿用同一个已授权计划");
assert.deepEqual(synthCalls().slice(synthStart).map((hit) => hit.args), [segment, laterSegment, laterSegment].map((request) => ({ request })));
streams.at(-1)!.callbacks.onError?.({ code: "readAloud/stale-plan", message: "expired" });
await waitReader((state) => state.notice?.kind === "failed");
reader.toggle(target);
await settle();
assert.equal(callsTo("readAloud/plan").length, readPlanCount + 2, "确定失效时重新取计划而不是沿用旧游标");
assert.deepEqual(synthCalls().at(-1)?.args, { request: segment });
const pendingAudio = streams.at(-1)!;
reader.leave(target.sessionId);
assert.equal(pendingAudio.cancelled, true);
assert.equal(readers.size, 0);
pendingAudio.callbacks.onItem({ pcm: "AAA=" });
assert.equal(reader.state.getSnapshot().reading, null);
assert.equal(players.at(-1)?.queued, 0);

// 暂时断流不能打断缓冲；恢复时先核验计划，只重试未完整接收的段。
for (const breakCarrier of [false, true]) {
  reader.toggle(target);
  await settle();
  const buffered = players.at(-1)!;
  streams.at(-1)!.callbacks.onItem({ pcm: "AAA=" });
  streams.at(-1)!.callbacks.onEnd?.();
  await settle();
  const interrupted = streams.at(-1)!;
  assert.deepEqual(synthCalls().at(-1)?.args, { request: laterSegment });
  const follow = streams.findLast((stream) => stream.endpoint === "readAloud/follow")!;
  const epoch = media.snapshot().readAloudEpoch;
  if (breakCarrier) media.suspend();
  else follow.callbacks.onEnd?.();
  await settle();
  assert.equal(interrupted.cancelled, true, "断流须释放合成请求");
  assert.equal(media.snapshot().readAloudEpoch, epoch, "暂时断线不等于撤销续读资格");
  assert.equal(buffered.closed, false, "临时掉线应先播完缓冲，而不是退出会话");
  const synthBefore = synthCalls().length;
  buffered.seconds = 0;
  await waitReader((state) => state.notice?.kind === "failed");

  if (breakCarrier) media.connect(client, false);
  const recovered = streams.findLast((stream) => stream.endpoint === "readAloud/follow")!;
  assert.notEqual(recovered, follow);
  recovered.callbacks.onItem({ state: "ready" });
  assert.equal(synthCalls().length, synthBefore, "恢复连接不会自动合成");
  const planBefore = callsTo("readAloud/plan").length;
  reader.toggle(target);
  await settle();
  assert.equal(callsTo("readAloud/plan").length, planBefore + 1, "同一客户端恢复后必须重取权威计划");
  assert.deepEqual(synthCalls().slice(synthBefore).map((hit) => hit.args), [{ request: laterSegment }]);
  streams.at(-1)!.callbacks.onItem({ pcm: "AAA=" });
  streams.at(-1)!.callbacks.onEnd?.();
  await settle();
  players.at(-1)!.seconds = 0;
  await waitReader((state) => state.reading === null);
}

media.suspend();
media.connect(client, false);
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
currentPlan = { ...plan, sampleRate: 16000 };
const beforeChangedPlan = synthCalls().length;
media.handle("view", synth(90, laterSegment));
await settle();
assert.equal(synthCalls().length, beforeChangedPlan, "计划改变，不得把新 PCM 按旧计划播放");
assert.deepEqual(frames.at(-1), { type: "media/readFailed", id: 90, error: { code: "readAloud/stale-plan" } });
currentPlan = plan;

media.handle("view", { type: "media/readPlan", id: 91, ...target });
await settle();
media.suspend();
const previousOwner = media.snapshot().readAloudEpoch;
media.connect({ ...client }, false); // 即使地址不变，不同客户端也不继承旧计划。
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.notEqual(media.snapshot().readAloudEpoch, previousOwner);
media.handle("view", synth(92, laterSegment));
assert.equal(synthCalls().length, beforeChangedPlan);
assert.deepEqual(frames.at(-1), { type: "media/readFailed", id: 92, error: { code: "readAloud/stale-plan" } });
await settle();
observedMediaFrame = undefined;

const noLimits = () => { throw new Error("HTTP 503"); };
const googleLimits = { ...limits, preferences: { provider: "google", targetLanguage: "en" } };
let confirmLimits!: (value: typeof limits) => void;
let outdatedLimits!: (value: typeof limits) => void;
const translationCalls = () => hits.filter(({ endpoint }) => endpoint === "cotTranslation/translate").length;
const baselineCalls = translationCalls();
limitsResponses.push(noLimits, () => ({ ...limits, maxTextChars: 0 }), () => new Promise((resolve) => { outdatedLimits = resolve; }));
media.refresh();
await settle();
media.handle("view", { ...translationRequest, id: 17 });
assert.equal(media.snapshot().translation?.provider, "bing", "失败时保留已确认的入口");
assert.equal(translationCalls(), baselineCalls, "刷新悬而未决时不向提供方发送正文");

limitsResponses.push(() => new Promise((resolve) => { confirmLimits = resolve; }));
media.refresh();
outdatedLimits(limits);
await settle();
assert.equal(translationCalls(), baselineCalls, "上一代刷新迟到不能确认当前偏好");
confirmLimits(googleLimits);
await settle();
assert.equal(media.snapshot().translation?.provider, "google");
assert.equal(translationCalls(), baselineCalls, "旧界面的请求不能静默改投新提供方");
assert.deepEqual(frames.at(-1), { type: "media/translated", id: 17, text: null });

const googleRequest = { ...translationRequest, preferences: googleLimits.preferences };
limitsResponses.push(noLimits, noLimits, noLimits);
const attemptsBefore = hits.filter(({ endpoint }) => endpoint === "cotTranslation/limits").length;
media.refresh();
await settle();
assert.equal(hits.filter(({ endpoint }) => endpoint === "cotTranslation/limits").length, attemptsBefore + 3);
assert.equal(media.snapshot().translation?.provider, "google", "有限重试耗尽仍保留已确认的入口");
limitsResponses.push(noLimits, () => googleLimits);
media.handle("view", { ...googleRequest, id: 18 });
await settle();
assert.equal(translationCalls(), baselineCalls + 1, "确认配置恢复后才允许提交");
assert.deepEqual(hits.at(-1)?.args, { request: { sessionId: "session", text: "original", provider: "google", targetLanguage: "en" } });
releasedTranslation?.("translation");
await settle();
assert.deepEqual(frames.at(-1), { type: "media/translated", id: 18, text: "translation" });

limitsResponses.push(() => { throw new DshApiError("gateway/service-unavailable", "removed"); });
media.refresh();
await settle();
assert.equal(media.snapshot().translation, undefined, "只有端点确实撤下才移除入口");
media.close();

// 只把完整段落送翻译，保留分隔符与正在增长的末段；翻译失败时可显式重试。
const parts = reasoningFragments("😀😀\n\n尾段", true, 2);
assert.equal(parts.map(({ text, suffix }) => text + suffix).join(""), "😀😀\n\n尾段");
assert.ok(parts.every(({ text }) => text.length <= 2 && !/[\uD800-\uDBFF]$/.test(text)));
const translated: TranslationState[] = [];
const calls: string[] = [];
let shouldFail = false;
const translation = new ReasoningTranslation({ provider: "google", targetLanguage: "zh" }, 100, async ({ text, provider, targetLanguage }) => {
  assert.deepEqual({ provider, targetLanguage }, { provider: "google", targetLanguage: "zh" });
  calls.push(text);
  if (shouldFail) throw new Error("offline fixture");
  return `译:${text}`;
}, (state) => translated.push(state));
translation.update("first\r\n\r\nsecond", true);
await settle();
assert.deepEqual(calls, ["first"]);
assert.equal(translated.at(-1)?.text, "译:first\r\n\r\nsecond");
shouldFail = true;
translation.update("first\r\n\r\nsecond", false);
await settle();
assert.equal(translated.at(-1)?.failed, true);
shouldFail = false;
translation.retry();
await settle();
assert.equal(translated.at(-1)?.text, "译:first\r\n\r\n译:second");
translation.dispose();

// 真实无窗口子进程用合成 PCM 验证收尾、强制取消、上限和无设备错误。
assert.equal(wave.toString("ascii", 0, 4), "RIFF");
assert.equal(wave.readUInt32LE(4), 40);
assert.equal(wave.readUInt16LE(22), 1);
assert.equal(wave.readUInt32LE(24), 16000);
assert.equal(wave.readUInt16LE(34), 16);
assert.equal(wave.readUInt32LE(40), 4);
assert.deepEqual([...wave.subarray(44)], [1, 2, 3, 4]);
// 每秒 16k 样本、每点 800 个；分块恰好切开一笔带符号的 PCM16 样本。
const pcm = Buffer.concat([Buffer.alloc(1600), Buffer.alloc(1600, Buffer.from([1, 0xe0])), Buffer.alloc(1600, Buffer.from([0, 0x80]))]);
const measure = createVoiceLevelMeter();
assert.deepEqual(measure(pcm.subarray(0, 1599)), []);
assert.deepEqual(measure(pcm.subarray(1599, 1601)), [0]);
assert.deepEqual(measure(pcm.subarray(1601, 3201)), [8191 / 32768]);
assert.deepEqual(measure(pcm.subarray(3201)), [1]);
assert.equal(measure(Buffer.alloc(1600 * (VOICE_LEVEL_BATCH_LIMIT + 2))).length, VOICE_LEVEL_BATCH_LIMIT);
const startChild = "process.stdout.write(Buffer.from([1,2])); process.stdin.once('data', b => { if (String(b) === 'q') process.stdout.write(Buffer.from([3,4])); });";
const stop = new AbortController();
const abort = new AbortController();
const options = { maxBytes: 48, maxSeconds: 10, signal: abort.signal, stop: stop.signal, started: () => stop.abort(), levels: () => {} };
assert.deepEqual([...await captureMicrophoneProcess(process.execPath, ["-e", startChild], 4, options)], [1, 2, 3, 4]);
const live = { ...options, stop: new AbortController().signal, started: () => {} };
assert.deepEqual([...await captureMicrophoneProcess(process.execPath, ["-e", "process.stdout.write(Buffer.alloc(32, 1));"], 4, live)], [1, 1, 1, 1]);
const emittedLevels: number[] = [];
const fromProcess = await captureMicrophoneProcess(process.execPath, ["-e", "process.stdout.write(Buffer.alloc(3200, Buffer.from([0, 0x40])));"], 1600, {
  ...live, levels: (levels) => emittedLevels.push(...levels),
});
assert.equal(fromProcess.length, 1600);
assert.deepEqual(emittedLevels, [0.5], "波形只读取实际保留的 PCM，不越过录音上限");
await assert.rejects(captureMicrophoneProcess("dsh-chat-missing-microphone-fixture", [], 4, live), MicrophoneUnavailable);
await assert.rejects(captureMicrophoneProcess(process.execPath, ["-e", startChild], 4, { ...live, started: () => abort.abort() }), { name: "AbortError" });
console.log("官方语音与推理翻译：本机录音收尾、连接与会话隔离、后端选择、分段调度通过");
