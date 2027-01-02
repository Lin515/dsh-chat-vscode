/** 官方可选能力的离线回归；录音用合成 PCM，不打开麦克风，不连接 DSH 或模型。 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionAdapter } from "../src/dsh/adapter";
import { DshApiError, type DshClient } from "../src/dsh/client";
import { OfficialMedia, readingPlan, speechCatalog, translationLimits } from "../src/dsh/mediaFeatures";
import { captureMicrophoneProcess, createVoiceLevelMeter, encodeMicrophoneWave, MicrophoneUnavailable, type NativeRecordingOptions } from "../src/dsh/nativeMicrophone";
import { VOICE_LEVEL_BATCH_LIMIT, type MediaFrame, type MediaRequest } from "../src/shared/mediaFeatures";
import { readingTarget } from "../src/shared/readingTarget";
import { Reader, type ReaderState } from "../src/vendor/media/reader";
import { reasoningFragments, ReasoningTranslation, type TranslationState } from "../src/vendor/media/reasoning-translation";
import { createMediaIpc } from "../src/webview/mediaIpc";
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
// 录音许可由控制器按非远程窗口、受支持平台与服务给来；这里只认它，不解析连接 URL。
const speechStreamsBeforeDenied = streams.filter((stream) => stream.endpoint === "speech/follow").length;
const callsBeforeDenied = hits.length;
media.connect(client, false);
await settle();
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().voice, undefined, "未给录音许可时不跟随语音目录");
assert.equal(media.snapshot().readAloud, "ready", "朗读不依赖录音许可");
assert.equal(media.snapshot().translation?.provider, "bing");
media.handle("view", { type: "media/record", id: 15, selection: local });
await settle();
assert.deepEqual(frames.at(-1), { type: "media/recorded", id: 15, result: "failed" }, "未给许可时不启动录音");
assert.ok(!hits.slice(callsBeforeDenied).some(({ endpoint }) => endpoint.startsWith("speech/")));
assert.equal(streams.filter((stream) => stream.endpoint === "speech/follow").length, speechStreamsBeforeDenied, "未给许可时不建立语音观察流");
assert.equal(recordings.length, 3);
// 非回环地址同样可以录音：许可已经由控制器给出，连接 URL 不参与判定。
const remoteClient = { ...client, baseUrl: "https://remote.example" };
const streamsBeforeAllowed = streams.length;
media.connect(remoteClient, true);
await settle();
const allowedSpeech = streams.slice(streamsBeforeAllowed).find((stream) => stream.endpoint === "speech/follow");
assert.ok(allowedSpeech, "给出许可后即使是非回环地址也建立语音观察流");
allowedSpeech.callbacks.onItem(speech);
assert.deepEqual(media.snapshot().voice, { status: "ready", selection: local }, "服务目录就绪后才可录音");
media.handle("view", { type: "media/record", id: 16, selection: local });
assert.equal(recordings.length, 4, "非回环地址同样打开本机录音");
assert.deepEqual(frames.at(-1), { type: "media/voiceStage", id: 16, stage: "recording" });
media.cancelRecording("view");
assert.equal(recordings[3].signal.aborted, true, "取消沿用本次录音的作废句柄");
await settle();
assert.deepEqual(frames.at(-1), { type: "media/cancelled", id: 16 });
media.connect(client, false);
await settle();
streams.findLast((stream) => stream.endpoint === "readAloud/follow")!.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().voice, undefined);
assert.equal(media.snapshot().readAloud, "ready");

// 控制器的录音开关：只看非远程窗口与受支持平台，连接目标与 URL 不参与；服务就绪由 OfficialMedia 判定。
{
  const { ChatController } = await import("../src/dsh/controller");
  const vscode = await import("vscode");
  const originalRemoteName = vscode.env.remoteName;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const seen: { voice: boolean; baseUrl: string | undefined; target: unknown }[] = [];
  const run = async (remoteName: string | undefined, platform: string, baseUrl: string, target: unknown) => {
    Object.assign(vscode.env, { remoteName });
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
    const client = { baseUrl };
    const controller = Object.create(ChatController.prototype) as Record<string, unknown>;
    Object.assign(controller, {
      client, target,
      media: { connect(connected: { baseUrl?: string }, voice: boolean) { seen.push({ voice, baseUrl: connected.baseUrl, target }); } },
      trajectoryResults: { resume() {} },
      followRetryTimers: new Map(), followRetries: new Map(), scopes: new Map(), jobWatches: new Map(),
      restoreHints: new Map(), readyViews: new Set(),
      invalidateSubagentCatalogs() {}, openScopeFollow() {}, openScopeJobs() {}, closeFollowRetry() {},
      closeJobWatch() {}, openJobWatch() {}, replayHeldToScope() {}, activeCatalogs: () => [],
      readGoalActivation() {}, openControlStream() {}, openEventsStream() {}, openWorkspaceStream() {},
      loadAgentPresets: async () => {}, loadPermissionCatalog: async () => {}, refreshWorkspace() {},
      refreshSessions: async () => {}, adoptBlankForUnboundViews: async () => {},
    });
    await (ChatController.prototype as unknown as { onConnected(): Promise<void> }).onConnected.call(controller);
    return seen.at(-1);
  };
  try {
    for (const [remoteName, platform, expected] of [
      [undefined, "win32", true], [undefined, "darwin", true], [undefined, "linux", true],
      ["ssh-remote", "win32", false], ["wsl", "linux", false], [undefined, "aix", false],
    ] as const) {
      const result = await run(remoteName, platform, "https://remote.example", { kind: "external" });
      assert.equal(result?.voice, expected, `${remoteName ?? "本地窗口"}/${platform} 的录音许可`);
      assert.equal(result?.baseUrl, "https://remote.example", "非回环地址同样进入媒体连接，不按 URL 拒绝");
    }
    for (const target of [{ kind: "internal" }, { kind: "desktop" }]) {
      assert.equal((await run(undefined, "win32", "https://remote.example", target))?.voice, true);
    }
  } finally {
    Object.assign(vscode.env, { remoteName: originalRemoteName });
    Object.defineProperty(process, "platform", originalPlatform);
  }
}

// 真正的 Reader 经 Webview IPC 适配向宿主取计划和片段；测试只代替 PCM 设备和 DSH。
const readers = new Set<(frame: MediaFrame) => void>();
observedMediaFrame = (frame) => { for (const notify of readers) notify(frame); };
const players: { seconds: number; closed: boolean; queued: number }[] = [];
const reader: Reader = new Reader({
  ...readingIpc(createMediaIpc({
    send: (request) => media.handle("view", request),
    listen: (notify) => { readers.add(notify); return () => { readers.delete(notify); }; },
  }), () => reader.leave(target.sessionId)),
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

reader.toggle(target);
await settle();
const revoked = streams.at(-1)!;
revoked.callbacks.onItem({ pcm: "AAA=" });
await settle();
const revokedPlayer = players.at(-1)!;
assert.equal(revokedPlayer.queued, 1);
media.release("view", true);
assert.equal(revoked.cancelled, true);
assert.equal(readers.size, 0);
assert.equal(revokedPlayer.closed, true, "明确撤销与暂时断流不同，不继续播放缓冲");
revoked.callbacks.onItem({ pcm: "AAA=" });
assert.equal(revokedPlayer.queued, 1, "授权撤销后的迟到音频不能入队");
assert.equal(reader.state.getSnapshot().reading, null);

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

// 计划和合成接收不同的帧；同号异类、异号同类和重复终态都不能污染请求。
{
  const receivers = new Set<(frame: MediaFrame) => void>();
  const issued: MediaRequest[] = [];
  let reply: (request: MediaRequest) => void;
  const deliver = (frame: MediaFrame) => { for (const receive of receivers) receive(frame); };
  const mediaIpc = createMediaIpc({
    send: (request) => { issued.push(request); reply(request); },
    listen: (receive) => { receivers.add(receive); return () => { receivers.delete(receive); }; },
  });
  const ipc = readingIpc(mediaIpc, () => assert.fail("迟到的取消帧不能撤销已完成的朗读"));
  const signal = new AbortController().signal;
  reply = ({ id }) => {
    deliver({ type: "media/readPlan", id: id + 1, plan: { ...plan, seq: 99 } });
    deliver({ type: "media/readEnd", id });
    deliver({ type: "media/readPlan", id, plan });
    deliver({ type: "media/readFailed", id });
    deliver({ type: "media/cancelled", id });
    assert.equal(receivers.size, 0, "同步终态在后续帧到达前解除订阅");
  };
  assert.deepEqual(await ipc.plan(target, signal), plan);
  reply = ({ id }) => {
    deliver({ type: "media/audio", id: id + 1, pcm: "AAAA" });
    deliver({ type: "media/audio", id, pcm: "AAA=" });
    deliver({ type: "media/readPlan", id, plan });
    deliver({ type: "media/audio", id, pcm: "AgA=" });
    deliver({ type: "media/readEnd", id });
    deliver({ type: "media/audio", id, pcm: "AwA=" });
    deliver({ type: "media/cancelled", id });
  };
  const audio: string[] = [];
  for await (const frame of ipc.synthesize(segment, signal)) audio.push(frame.pcm);
  assert.deepEqual(audio, ["AAA=", "AgA="], "已接收的音频按序消费，终态后的音频丢弃");
  assert.equal(receivers.size, 0);
  assert.deepEqual(issued.map(({ type }) => type), ["media/readPlan", "media/readSynthesize"]);

  const abort = new AbortController();
  reply = (request) => {
    if (request.type !== "media/cancel") return;
    assert.equal(receivers.size, 0, "本地取消先解绑，再发 IPC");
    deliver({ type: "media/audio", id: request.id, pcm: "AAA=" });
    deliver({ type: "media/cancelled", id: request.id });
  };
  const stream = ipc.synthesize(segment, abort.signal)[Symbol.asyncIterator]();
  const pendingFrame = stream.next();
  abort.abort();
  assert.equal((await pendingFrame).done, true, "等待中的合成被立即唤醒");
  assert.deepEqual(issued.slice(-2).map(({ type, id }) => [type, id]), [["media/readSynthesize", 3], ["media/cancel", 3]]);
  await assert.rejects(ipc.plan(target, abort.signal), { name: "AbortError" });
  assert.equal(issued.length, 4, "已取消的请求不发起，也不重复通知宿主");

  const failure = new Error("offline transport send failed");
  reply = () => { throw failure; };
  const afterFailure = new AbortController();
  await assert.rejects(ipc.plan(target, afterFailure.signal), (error) => error === failure);
  assert.equal(receivers.size, 0, "发送同步抛错时不能留下请求订阅");
  afterFailure.abort();
  assert.deepEqual(issued.slice(4).map(({ type }) => type), ["media/readPlan"], "发送失败后取消不能再次发帧");

  reply = ({ id }) => {
    deliver({ type: "media/audio", id, pcm: "AAA=" });
    deliver({ type: "media/readFailed", id, error: { code: "readAloud/synthesis-failed", synthesisCode: "timeout" } });
    deliver({ type: "media/audio", id, pcm: "AgA=" });
  };
  const failedStream = ipc.synthesize(segment, signal)[Symbol.asyncIterator]();
  assert.deepEqual((await failedStream.next()).value, { type: "media/audio", id: issued.at(-1)?.id, pcm: "AAA=" });
  await assert.rejects(failedStream.next(), {
    isDSHRemoteError: true, code: "readAloud/synthesis-failed", details: { code: "timeout" },
  });
  assert.equal(receivers.size, 0, "同步失败解绑且排在已接收音频之后");
  assert.equal(issued.at(-1)?.type, "media/readSynthesize", "消费终态不额外发起取消");

  const recordingFrames: [type: MediaFrame["type"], terminal: boolean, subscriptions: number][] = [];
  reply = ({ type, id }) => {
    if (type === "media/record") {
      deliver({ type: "media/voiceStage", id, stage: "recording" });
      deliver({ type: "media/voiceLevels", id, levels: [0.25] });
    } else if (type === "media/stopRecording") {
      deliver({ type: "media/voiceStage", id, stage: "transcribing" });
      deliver({ type: "media/recorded", id, result: "ok", text: "test" });
      deliver({ type: "media/cancelled", id });
    }
  };
  const recording = mediaIpc.start({ type: "media/record", selection: local }, (frame, terminal) => {
    recordingFrames.push([frame.type, terminal, receivers.size]);
  }, { signal });
  recording.stopRecording();
  recording.cancel();
  assert.deepEqual(recordingFrames, [
    ["media/voiceStage", false, 1], ["media/voiceLevels", false, 1],
    ["media/voiceStage", false, 1], ["media/recorded", true, 0],
  ], "IPC 直报是否终态；中间帧保持订阅，终态在回调前解绑");
  assert.deepEqual(issued.slice(-2).map(({ type }) => type), ["media/record", "media/stopRecording"]);
}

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

// 生产录音与翻译 hook 共用真实 bridge；jsdom 只代替设备、VS Code IPC 和草稿落点。
{
  const { JSDOM } = createRequire(import.meta.url)("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><div id='media'></div>");
  const requests: MediaRequest[] = [];
  const inserted: string[] = [];
  const emit = (frame: MediaFrame) => dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data: frame }));
  const channels: MessageChannel[] = [];
  const overrides = {
    window: dom.window, document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    // ESM 产物中的 React act 用 MessageChannel 调度；收回夹具创建的端口，避免保持 Node 进程存活。
    MessageChannel: class extends MessageChannel {
      constructor() { super(); channels.push(this); }
    },
    acquireVsCodeApi: () => ({
      postMessage(request: MediaRequest) {
        requests.push(request);
        const { id } = request;
        if (request.type === "media/record") emit({ type: "media/voiceStage", id, stage: "recording" });
        if (request.type === "media/stopRecording") {
          emit({ type: "media/voiceStage", id, stage: "recording" }); // 迟到的开录确认不能把界面拉回录音。
          emit({ type: "media/recorded", id, result: "ok", text: "transcript" });
          emit({ type: "media/recorded", id, result: "ok", text: "duplicate" });
        }
        if (request.type === "media/cancel") {
          emit({ type: "media/recorded", id, result: "ok", text: "lost cancellation race" });
          emit({ type: "media/translated", id, text: "old translation" });
          emit({ type: "media/cancelled", id });
        }
      },
    }),
  };
  const globals = globalThis as unknown as Record<string, unknown>;
  const previous = Object.keys(overrides).map((key) => [key, Object.getOwnPropertyDescriptor(globals, key)] as const);
  Object.assign(globals, overrides);
  const { act, createElement, Fragment } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { onHostFrame } = await import("../src/webview/bridge");
  const { ComposerSessionDraft } = await import("../src/webview/composerSessionDraft");
  const { MediaContext } = await import("../src/webview/mediaContext");
  const { useReasoningTranslation } = await import("../src/webview/reasoningTranslation");
  const { useVoiceInput } = await import("../src/webview/voiceInput");
  const container = dom.window.document.querySelector("#media")!;
  const root = createRoot(container);
  const anchor = new ComposerSessionDraft().captureInsertion(0, 0);
  const insertion = { capture: () => anchor, focus() {}, insert(text: string, actual: unknown) {
    assert.equal(actual, anchor);
    inserted.push(text);
    return true;
  } };
  const features = { voice: { status: "ready", selection: local }, translation: { ...limits.preferences, maxTextChars: 100 } } as const;
  let renders = 0;
  let contentFrames = 0;
  const unobserve = onHostFrame(() => { contentFrames++; });
  function MediaFixture({ open }: { open: boolean }) {
    renders++;
    const voice = useVoiceInput(true, insertion);
    const translated = useReasoningTranslation("original", false, open);
    return createElement(Fragment, {}, voice.button, voice.controls, voice.feedback, translated.text);
  }
  const mount = (open: boolean) => act(() => root.render(createElement(MediaContext.Provider,
    { value: { features, sessionId: "session" } }, createElement(MediaFixture, { open }))));
  const click = (label: string) => act(() => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(button, label);
    button.click();
  });
  try {
    mount(true);
    const translate = requests.find(({ type }) => type === "media/translate")!;
    assert.ok(translate);
    click("Start recording");
    const record = requests.at(-1)!;
    assert.equal(record.type, "media/record");
    assert.notEqual(record.id, translate.id, "同视图的录音和翻译不能共用请求号");
    const beforeLevel = [renders, contentFrames];
    act(() => { emit({ type: "media/voiceLevels", id: record.id, levels: [0.5] }); });
    assert.deepEqual([renders, contentFrames], beforeLevel, "音量只进波形，不触发全局帧或 React 渲染");
    await act(async () => {
      emit({ type: "media/translated", id: record.id, text: "foreign" });
      emit({ type: "media/recorded", id: translate.id, result: "ok", text: "foreign" });
      emit({ type: "media/translated", id: translate.id, text: "translation" });
      emit({ type: "media/cancelled", id: translate.id });
    });
    assert.equal(container.textContent, "translation");
    click("Stop and transcribe");
    assert.deepEqual(requests.at(-1), { type: "media/stopRecording", id: record.id });
    assert.deepEqual(inserted, ["transcript"], "停录保留原请求，转写回填恰好一次");
    click("Start recording");
    const cancelledRecord = requests.at(-1)!;
    click("Cancel voice input");
    assert.deepEqual(requests.at(-1), { type: "media/cancel", id: cancelledRecord.id });
    assert.deepEqual(inserted, ["transcript"], "主动取消须先停止接收，即使桥接同步送来转写");
    mount(false);
    mount(true);
    const cancelledTranslation = requests.at(-1)!;
    assert.equal(cancelledTranslation.type, "media/translate");
    mount(false);
    assert.deepEqual(requests.at(-1), { type: "media/cancel", id: cancelledTranslation.id });
    assert.equal(container.textContent, "original");
  } finally {
    act(() => root.unmount());
    unobserve();
    dom.window.close();
    for (const { port1, port2 } of channels) { port1.close(); port2.close(); }
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globals, key, descriptor);
      else delete globals[key];
    }
  }
}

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
