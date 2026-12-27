/** 给离线预览录制真实宿主帧。输入是固定会话事件、模拟 DSH 响应与合成 PCM。 */
import assert from "node:assert/strict";
import { SessionAdapter } from "../src/dsh/adapter";
import type { DshClient } from "../src/dsh/client";
import { OfficialMedia } from "../src/dsh/mediaFeatures";
import { createVoiceLevelMeter, encodeMicrophoneWave, type NativeRecordingOptions } from "../src/dsh/nativeMicrophone";
import type { SessionWireEvent } from "../src/dsh/protocol";
import type { HostToWebview } from "../src/shared/ipc";
import type { MediaFrame, TranslationPreferences, VoiceSelection } from "../src/shared/mediaFeatures";
import { readingTarget } from "../src/shared/readingTarget";
import { jsonSafeFrame } from "../src/shared/wire";

const sessionId = "preview-media-session";
const messageId = "preview-media-reply";
const time = 1_790_000_000_000;
const selection = { providerId: "preview-local", language: "auto", location: "host-local" } satisfies VoiceSelection;
const preferences = { provider: "preview-translator", targetLanguage: "auto" } satisfies TranslationPreferences;
const reasoning = ["Primero compruebo las tres funciones.", "Luego verifico el ancho de 320 píxeles."];
const localized = {
  en: {
    title: "Offline media preview",
    prompt: "Check the media controls in the sidebar.",
    reply: ["This reply can be read aloud.", "The preview plays a test tone, not synthesized speech."],
    draft: "Start replace end",
    transcript: "offline voice preview",
    translated: ["First I check the three features.", "Then I verify the 320-pixel width."],
  },
  zh: {
    title: "离线媒体预览",
    prompt: "检查侧栏里的媒体控件。",
    reply: ["这条回复可以朗读。", "预览播放的是测试音，不是合成语音。"],
    draft: "前缀 待替换 后缀",
    transcript: "离线语音预览",
    translated: ["先检查三个功能。", "再验证 320 像素的宽度。"],
  },
};

type Language = keyof typeof localized;
type Callbacks = Parameters<DshClient["openStream"]>[2];
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function conversation(lang: Language) {
  const { prompt, reply } = localized[lang];
  const frames: Extract<HostToWebview, { type: "messages/reset" }>[] = [];
  const adapter = new SessionAdapter((frame) => {
    if (frame.type === "messages/reset") frames.push(frame);
  });
  const events: SessionWireEvent[] = [
    { type: "turn/start", seq: 1, time, data: { turn: 1 } },
    { type: "user/message", seq: 2, time: time + 5, data: {
      id: "preview-media-prompt", role: "user", source: { kind: "user" }, content: [{ type: "text", text: prompt }],
    } },
    { type: "assistant/message", seq: 3, time: time + 1200, data: { turn: 1, step: 1, message: {
      id: messageId, role: "assistant", content: [
        { type: "reasoning", text: reasoning.join("\n\n") },
        ...reply.map((text) => ({ type: "text", text })),
      ],
    } } },
    { type: "turn/end", seq: 4, time: time + 1300, data: { turn: 1, reason: { kind: "done" } } },
  ];
  adapter.applyFrame({
    type: "snapshot", header: { version: 4, id: sessionId, createdAt: time }, cursor: 4, hasMore: false,
    projections: { asOfSeq: 4, values: {} }, records: events.map((event) => ({ type: "event", event })),
  });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].messages.length, 2);
  return frames[0];
}

/** 50ms 一点，真的经过宿主 RMS；波形可重复且没有任何真实录音。 */
function voicePcm() {
  const levels = [1600, 3200, 6000, 9800, 4500, 900, 1400, 3200, 8000, 5200, 2600, 700];
  return levels.map((amplitude) => {
    const pcm = Buffer.alloc(1600);
    for (let sample = 0; sample < 800; sample++) pcm.writeInt16LE(sample % 2 === 0 ? amplitude : -amplitude, sample * 2);
    return pcm;
  });
}

/** 短促测试音只用于验证在线播放与停止，不是语音或音乐。 */
function testTone() {
  const pcm = Buffer.alloc(2 * 1800);
  for (let sample = 0; sample < 1800; sample++) {
    const fade = Math.min(1, sample / 60, (1799 - sample) / 60);
    pcm.writeInt16LE(Math.round(fade * 2400 * Math.sin(2 * Math.PI * sample / 8)), sample * 2);
  }
  return pcm.toString("base64");
}

export async function buildPreviewMediaFixture() {
  let lang: Language = "en";
  const conversations = { en: conversation("en"), zh: conversation("zh") };
  const mediaFrames: MediaFrame[] = [];
  const capabilities: HostToWebview[] = [];
  const streams = new Map<string, Callbacks>();
  const pcm = voicePcm();
  const wave = encodeMicrophoneWave(Buffer.concat(pcm));
  const reading = {
    seq: 3,
    voice: "preview-voice",
    ranges: [{ start: 0, end: 10 }, { start: 10, end: 20 }],
  };
  const plan = {
    seq: reading.seq,
    segments: reading.ranges,
    dispatchBelowMs: 250,
    sampleRate: 3000,
    voice: reading.voice,
  };
  let recording: NativeRecordingOptions | undefined;
  const media = new OfficialMedia({
    publish: (mediaFeatures) => capabilities.push(jsonSafeFrame({ type: "patch", patch: { mediaFeatures } })),
    emit: (_view, frame) => mediaFrames.push(frame),
    session: () => sessionId,
    canRead: (session, id) => session === sessionId && conversations[lang].messages.some((message) => readingTarget(message) === id),
    record: (options) => new Promise((resolve, reject) => {
      recording = options;
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      options.stop.addEventListener("abort", () => resolve(wave), { once: true });
      options.started();
    }),
  });
  const client: Pick<DshClient, "openStream" | "request"> = {
    openStream(endpoint, args, callbacks) {
      if (endpoint === "readAloud/synthesize") {
        // 生成器走的是真实宿主：它按授权计划逐段发往 DSH，这里核对段与 range 没有漂移。
        const request = (args as { request?: Record<string, unknown> }).request;
        assert.equal(request?.sessionId, sessionId);
        assert.equal(request?.messageId, messageId);
        assert.equal(request?.seq, reading.seq);
        assert.equal(request?.voice, reading.voice);
        assert.ok(reading.ranges.some((range) => range.start === request?.start && range.end === request?.end));
      }
      streams.set(endpoint, callbacks);
      return { cancel: () => { if (streams.get(endpoint) === callbacks) streams.delete(endpoint); } };
    },
    async request<T>(endpoint: string, args: Record<string, unknown>): Promise<T> {
      if (endpoint === "cotTranslation/limits") return { maxTextChars: 2000, preferences } as T;
      if (endpoint === "speech/transcribe") return { text: localized[lang].transcript } as T;
      if (endpoint === "readAloud/plan") return plan as T;
      if (endpoint === "cotTranslation/translate") {
        const request = args.request as { text: string; targetLanguage: Language };
        const index = reasoning.indexOf(request.text);
        assert.ok(index >= 0);
        assert.equal(request.targetLanguage, lang);
        return localized[lang].translated[index] as T;
      }
      throw new Error(`Unexpected preview endpoint: ${endpoint}`);
    },
  };
  const drain = () => mediaFrames.splice(0);
  const view = "preview";
  media.connect(client, true);
  try {
    streams.get("speech/follow")?.onItem({ maxAudioBytes: 1_000_000, maxDurationSeconds: 20,
      providers: [{ id: selection.providerId, location: selection.location, preparation: { phase: "ready" } }], selection });
    streams.get("readAloud/follow")?.onItem({ state: "ready" });
    await settle();
    const capabilityFrame = capabilities.at(-1);
    assert.ok(capabilityFrame?.type === "patch" && capabilityFrame.patch.mediaFeatures?.translation);
    media.handle(view, { type: "media/record", id: 1, selection });
    const started = drain();
    assert.ok(recording);
    const measure = createVoiceLevelMeter();
    for (const chunk of pcm) recording.levels(measure(chunk));
    const levels = drain();
    assert.equal(levels.length, pcm.length);
    media.handle(view, { type: "media/stopRecording", id: 1 });
    await settle();
    const enStopped = drain();
    lang = "zh";
    media.handle(view, { type: "media/record", id: 1, selection });
    drain();
    media.handle(view, { type: "media/stopRecording", id: 1 });
    await settle();
    const zhStopped = drain();

    const tone = testTone();
    function finishSynthesis() {
      const stream = streams.get("readAloud/synthesize");
      assert.ok(stream);
      streams.delete("readAloud/synthesize");
      stream.onItem({ pcm: tone });
      stream.onEnd?.();
      return drain();
    }
    const requestFor = (range: { start: number; end: number }) => ({
      sessionId, messageId, seq: reading.seq, voice: reading.voice, ...range,
    });
    media.handle(view, { type: "media/readPlan", id: 2, sessionId, messageId });
    await settle();
    const [planFrame] = drain();
    assert.ok(planFrame?.type === "media/readPlan");
    media.handle(view, { type: "media/readSynthesize", id: 3, request: requestFor(reading.ranges[0]) });
    await settle();
    const first = finishSynthesis();
    assert.ok(first.some((frame) => frame.type === "media/audio"));
    assert.ok(first.some((frame) => frame.type === "media/readEnd"));
    media.handle(view, { type: "media/readSynthesize", id: 4, request: requestFor(reading.ranges[1]) });
    await settle();
    const failing = streams.get("readAloud/synthesize");
    assert.ok(failing);
    streams.delete("readAloud/synthesize");
    failing.onError?.({ code: "readAloud/synthesis-failed", message: "fixture", details: { code: "timeout" } });
    const failure = drain();
    assert.ok(failure.some((frame) => frame.type === "media/readFailed"));
    media.handle(view, { type: "media/readSynthesize", id: 5, request: requestFor(reading.ranges[1]) });
    await settle();
    const second = finishSynthesis();
    assert.ok(second.some((frame) => frame.type === "media/audio"));
    assert.ok(second.some((frame) => frame.type === "media/readEnd"));

    async function scenario(locale: Language, stopped: MediaFrame[]) {
      lang = locale;
      const { title, draft } = localized[locale];
      const translations: { text: string; frames: MediaFrame[] }[] = [];
      for (const text of reasoning) {
        media.handle(view, { type: "media/translate", id: 3, sessionId, text, locale, preferences });
        await settle();
        translations.push({ text, frames: drain() });
      }
      return { title, draft, conversation: conversations[locale], stopped, translations };
    }
    return {
      generatedBy: "scripts/previewMediaFramesCli.ts",
      sessionId,
      messageId,
      capabilityFrame,
      voice: { started, levels },
      reading: {
        plan: planFrame,
        segments: [
          { request: requestFor(reading.ranges[0]), frames: first },
          { request: requestFor(reading.ranges[1]), frames: second },
        ],
        failure: { request: requestFor(reading.ranges[1]), frames: failure },
      },
      scenarios: { en: await scenario("en", enStopped), zh: await scenario("zh", zhStopped) },
    };
  } finally {
    media.close();
  }
}

export function renderPreviewMediaFixture(fixture: Awaited<ReturnType<typeof buildPreviewMediaFixture>>): string {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}
