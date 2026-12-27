/** 官方可选能力的离线回归；录音用合成 PCM，不打开麦克风，不连接 DSH 或模型。 */
import assert from "node:assert/strict";
import { SessionAdapter } from "../src/dsh/adapter";
import type { DshClient } from "../src/dsh/client";
import { allowsVoiceInput, OfficialMedia, readingPlan, speechCatalog, translationLimits } from "../src/dsh/mediaFeatures";
import { captureMicrophoneProcess, createVoiceLevelMeter, encodeMicrophoneWave, MicrophoneUnavailable, type NativeRecordingOptions } from "../src/dsh/nativeMicrophone";
import { VOICE_LEVEL_BATCH_LIMIT, type MediaFrame } from "../src/shared/mediaFeatures";
import { reasoningFragments, ReasoningTranslation, type TranslationState } from "../src/webview/reasoningTranslation";

const speech = {
  maxAudioBytes: 4 * 1024 * 1024, maxDurationSeconds: 120,
  providers: [{ id: "local", preparation: { phase: "standby" } }], selection: { providerId: "local", language: "auto" },
};
const limits = { maxTextChars: 2000, preferences: { provider: "bing", targetLanguage: "auto" }, availableProviders: ["bing"] };
const plan = { seq: 12, segments: [{ start: 0, end: 25 }, { start: 25, end: 50 }], dispatchBelowMs: 1500, sampleRate: 24000, voice: "voice" };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

assert.equal(speechCatalog(speech)?.status, "ready");
assert.equal(speechCatalog({ ...speech, providers: [] })?.status, "unavailable");
assert.equal(speechCatalog({ ...speech, maxAudioBytes: -1 }), undefined);
assert.equal(speechCatalog({ ...speech, maxAudioBytes: 32044 })?.capture?.maxSeconds, 1);
assert.equal(translationLimits({ ...limits, maxTextChars: 0 }), undefined);
assert.equal(readingPlan({ ...plan, segments: [{ start: 3, end: 4 }, { start: 2, end: 9 }] }), undefined);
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
const reply = adapter.snapshotMessages().find((message) => message.role === "assistant");
assert.equal(reply?.readingMessageId, "durable-message");
assert.notEqual(reply?.id, reply?.readingMessageId);

type Callbacks = Parameters<DshClient["openStream"]>[2];
const frames: MediaFrame[] = [];
const hits: { endpoint: string; args: unknown; signal?: AbortSignal }[] = [];
const streams: { endpoint: string; callbacks: Callbacks; cancelled: boolean }[] = [];
let releasedTranslation: ((text: string) => void) | undefined;
let session: string | undefined = "session";
let supported = false;
const inserts: { view: string; text: string }[] = [];
const recordings: NativeRecordingOptions[] = [];
const wave = encodeMicrophoneWave(Buffer.from([1, 2, 3, 4, 255]));
let releaseTranscript: ((text: string) => void) | undefined;
const media = new OfficialMedia({
  publish: () => {}, emit: (_view, frame) => frames.push(frame), session: () => session,
  canRead: (_session, id) => id === "durable-message", insert: (view, text) => { inserts.push({ view, text }); },
  record: (options) => {
    recordings.push(options);
    return new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      options.stop.addEventListener("abort", () => resolve(wave), { once: true });
      options.started();
    });
  },
});
const client: Pick<DshClient, "openStream" | "request"> = {
  openStream(endpoint, args, callbacks) {
    const stream = { endpoint, callbacks, cancelled: false };
    streams.push(stream);
    hits.push({ endpoint, args });
    return { cancel: () => { stream.cancelled = true; } };
  },
  async request<T>(endpoint: string, args: Record<string, unknown>, _timeout?: number, signal?: AbortSignal) {
    hits.push({ endpoint, args, signal });
    if (endpoint === "cotTranslation/limits" && supported) return limits as T;
    if (endpoint === "readAloud/plan") return plan as T;
    if (endpoint === "cotTranslation/translate") return await new Promise<string>((resolve) => { releasedTranslation = resolve; }) as T;
    if (endpoint === "speech/transcribe") return await new Promise<{ text: string }>((resolve) => {
      releaseTranscript = (text) => resolve({ text });
    }) as T;
    throw new Error("gateway/endpoint-not-found");
  },
};
media.connect(client, true);
await settle();
for (const stream of streams) stream.callbacks.onError?.({ code: "gateway/endpoint-not-found", message: "absent" });
assert.deepEqual(JSON.parse(JSON.stringify(media.snapshot())), {});
media.handle("view", { type: "media/record", id: 1 });
await settle();
assert.equal(recordings.length, 0);

supported = true;
media.refresh();
await settle();
streams.findLast((stream) => stream.endpoint === "speech/follow")!.callbacks.onItem(speech);
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().readAloud, "ready");
assert.equal(media.snapshot().voice, "ready");
assert.equal(media.snapshot().translation?.provider, "bing");

media.handle("view", { type: "media/record", id: 11 });
assert.equal(recordings[0].maxBytes, speech.maxAudioBytes);
assert.equal(recordings[0].maxSeconds, speech.maxDurationSeconds);
assert.deepEqual(frames.at(-1), { type: "media/voiceStage", id: 11, stage: "recording" });
recordings[0].levels([0, 0.125]);
assert.deepEqual(frames.at(-1), { type: "media/voiceLevels", id: 11, levels: [0, 0.125] });
assert.ok(!hits.some(({ endpoint }) => endpoint === "speech/transcribe"));
media.handle("other-view", { type: "media/record", id: 12 });
assert.deepEqual(frames.at(-1), { type: "media/recorded", id: 12, result: "busy" });
media.handle("other-view", { type: "media/stopRecording", id: 11 });
assert.equal(recordings[0].stop.aborted, false);
// 录音中修改 DSH 偏好，识别请求仍由 DSH 解析当前提供方和语言。
const speechStream = streams.findLast((stream) => stream.endpoint === "speech/follow")!;
speechStream.callbacks.onItem({ ...speech, selection: { providerId: "local", language: "zh" } });
const beforeStop = frames.length;
media.handle("view", { type: "media/stopRecording", id: 11 });
recordings[0].levels([1]);
assert.equal(frames.length, beforeStop, "手动停止后不再发送收尾数据的音量");
await settle();
assert.deepEqual(frames.at(-1), { type: "media/voiceStage", id: 11, stage: "transcribing" });
assert.deepEqual(hits.at(-1)?.args, { request: { audioBase64: wave.toString("base64") } });
releaseTranscript?.(" draft only ");
await settle();
assert.deepEqual(inserts, [{ view: "view", text: "draft only" }]);

media.handle("view", { type: "media/record", id: 13 });
media.cancelRecording("view");
recordings[1].levels([1]);
await settle();
assert.equal(recordings[1].signal.aborted, true);
assert.equal(recordings[1].stop.aborted, false);
assert.equal(hits.filter(({ endpoint }) => endpoint === "speech/transcribe").length, 1);
assert.deepEqual(frames.at(-1), { type: "media/cancelled", id: 13 });

media.handle("view", { type: "media/record", id: 14 });
media.handle("view", { type: "media/stopRecording", id: 14 });
await settle();
media.handle("view", { type: "media/cancel", id: 14 });
releaseTranscript?.("cancelled transcript");
await settle();
assert.equal(hits.at(-1)?.signal?.aborted, true);
assert.equal(inserts.length, 1);

media.handle("view", { type: "media/read", id: 2, sessionId: "session", messageId: "virtual-turn" });
assert.equal(hits.some(({ endpoint }) => endpoint === "readAloud/plan"), false);
media.handle("view", { type: "media/read", id: 3, sessionId: "session", messageId: "durable-message" });
await settle();
assert.deepEqual(hits.find(({ endpoint }) => endpoint === "readAloud/plan")?.args,
  { target: { sessionId: "session", messageId: "durable-message" } });
assert.deepEqual(hits.at(-1)?.args, { request: { sessionId: "session", messageId: "durable-message", seq: 12, voice: "voice", start: 0, end: 25 } });
const first = streams.at(-1)!;
first.callbacks.onItem({ pcm: "AAA=" });
first.callbacks.onEnd?.();
assert.deepEqual(frames.at(-1), { type: "media/readSegment", id: 3, more: true, dispatchBelowMs: 1500 });
assert.equal(hits.filter(({ endpoint }) => endpoint === "readAloud/synthesize").length, 1);
media.handle("view", { type: "media/readNext", id: 3 });
assert.equal(hits.filter(({ endpoint }) => endpoint === "readAloud/synthesize").length, 2);
const second = streams.at(-1)!;

media.handle("view", { type: "media/translate", id: 4, sessionId: "another", text: "original", locale: "zh" });
assert.equal(hits.some(({ endpoint }) => endpoint === "cotTranslation/translate"), false);
media.handle("view", { type: "media/translate", id: 5, sessionId: "session", text: "original", locale: "zh" });
assert.deepEqual(hits.at(-1)?.args, { request: { sessionId: "session", text: "original", provider: "bing", targetLanguage: "zh" } });
session = "another";
media.release("view", true);
assert.equal(second.cancelled, true);
assert.equal(hits.at(-1)?.signal?.aborted, true);
releasedTranslation?.("译文");
await settle();
assert.ok(!frames.some((frame) => frame.type === "media/translated" && frame.id === 5));
media.close();
assert.deepEqual(JSON.parse(JSON.stringify(media.snapshot())), {});
const callsBeforeRemote = hits.length;
media.connect(client, allowsVoiceInput("external", "https://example.org"));
await settle();
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().voice, undefined);
assert.equal(media.snapshot().readAloud, "ready");
assert.equal(media.snapshot().translation?.provider, "bing");
media.handle("view", { type: "media/record", id: 15 });
await settle();
assert.ok(!hits.slice(callsBeforeRemote).some(({ endpoint }) => endpoint.startsWith("speech/")));
assert.equal(recordings.length, 3);
media.close();

// 只把完整段落送翻译，保留分隔符与正在增长的末段；翻译失败时可显式重试。
const parts = reasoningFragments("😀😀\n\n尾段", true, 2);
assert.equal(parts.map(({ text, separator }) => text + separator).join(""), "😀😀\n\n尾段");
assert.ok(parts.every(({ text }) => text.length <= 2 && !/[\uD800-\uDBFF]$/.test(text)));
const translated: TranslationState[] = [];
const calls: string[] = [];
let shouldFail = false;
const translation = new ReasoningTranslation(100, async (text) => {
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
translation.close();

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
