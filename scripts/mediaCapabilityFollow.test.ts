/** 能力流恢复回归：模拟现有 DSH mux 的端点回调，不启动 DSH 或真实麦克风。 */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { DshApiError, type DshClient } from "../src/dsh/client";
import { MediaCapabilityFollow } from "../src/dsh/mediaCapabilityFollow";
import { OfficialMedia } from "../src/dsh/mediaFeatures";
import type { MediaFrame, VoiceSelection } from "../src/shared/mediaFeatures";

type Stream = { endpoint: string; callbacks: Parameters<DshClient["openStream"]>[2]; cancelled: boolean };
function mux() {
  const streams: Stream[] = [];
  const requests: string[] = [];
  let opening: ((stream: Stream) => void) | undefined;
  const client: Pick<DshClient, "openStream" | "request"> = {
    openStream(endpoint, _args, callbacks) {
      const stream = { endpoint, callbacks, cancelled: false };
      streams.push(stream);
      opening?.(stream);
      return { cancel: () => { stream.cancelled = true; } };
    },
    async request<T>(endpoint: string): Promise<T> {
      requests.push(endpoint);
      throw new DshApiError("gateway/invocation-unavailable", "not installed");
    },
  };
  return { client, streams, requests, onOpen(callback?: typeof opening) { opening = callback; } };
}

const selection: VoiceSelection = { providerId: "local", language: "auto", location: "host-local" };
const catalog = {
  providers: [{ id: selection.providerId, location: selection.location, preparation: { phase: "ready" } }],
  maxDurationSeconds: 10, maxAudioBytes: 1024 * 1024, selection,
};
const frames: MediaFrame[] = [];
let recording: AbortSignal | undefined;
const fake = mux();
const media = new OfficialMedia({
  publish: () => {}, emit: (_view, frame) => frames.push(frame), session: () => "session", canRead: () => false,
  record: ({ signal }) => {
    recording = signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  },
}, [], [0]);

media.connect(fake.client, true);
const [voice1, read1] = fake.streams;
assert.deepEqual(fake.streams.map(({ endpoint }) => endpoint), ["speech/follow", "readAloud/follow"]);
voice1.callbacks.onItem(catalog);
read1.callbacks.onItem({ state: "ready" });
media.handle("view", { type: "media/record", id: 1, selection });
assert.equal(recording?.aborted, false);

read1.callbacks.onEnd?.();
assert.equal(media.snapshot().readAloud, undefined);
assert.equal(media.snapshot().voice?.status, "ready", "朗读流结束不影响语音输入");
assert.equal(recording?.aborted, false);
read1.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().readAloud, undefined, "已结束流的迟到状态不再采纳");
await delay(0);
const read2 = fake.streams.at(-1)!;
assert.equal(read2.endpoint, "readAloud/follow");
assert.notEqual(read2, read1, "同一 socket 上正常结束也重开朗读流");
read2.callbacks.onItem({ state: "ready" });
assert.equal(media.snapshot().readAloud, "ready");
assert.deepEqual(fake.requests, ["cotTranslation/limits"], "恢复单条流不会刷新其他能力");

voice1.callbacks.onEnd?.();
assert.equal(recording?.aborted, true, "失去语音能力即撤回在途录音");
assert.deepEqual(frames.at(-1), { type: "media/cancelled", id: 1 });
assert.equal(media.snapshot().voice, undefined);
await delay(0);
const voice2 = fake.streams.at(-1)!;
assert.equal(voice2.endpoint, "speech/follow");
voice2.callbacks.onItem(catalog);
assert.equal(media.snapshot().voice?.status, "ready");
voice2.callbacks.onError?.({ code: "gateway/invocation-unavailable", message: "plugin not installed" });
await delay(0);
assert.equal(fake.streams.at(-1), voice2, "端点明确不存在时不自动重试");
media.refresh();
const voice3 = fake.streams.at(-1)!;
assert.equal(voice3.endpoint, "speech/follow");
assert.notEqual(voice3, voice2, "配置变化后可重新探测缺失端点");

voice3.callbacks.onError?.({ code: "gateway/internal", message: "remote procedure failed" });
await delay(0);
assert.equal(fake.streams.at(-1), voice3, "服务端错误不会被当成本地载体故障重试");
media.refresh();
const voice4 = fake.streams.at(-1)!;
assert.notEqual(voice4, voice3);
voice4.callbacks.onError?.({ code: "stream/socket-closed", message: "同名远端错误仍属远端错误" });
await delay(0);
assert.equal(fake.streams.at(-1), voice4);
media.refresh();
const voice5 = fake.streams.at(-1)!;
assert.notEqual(voice5, voice4, "服务端错误码不能把逻辑流锁在物理断线态");
voice5.callbacks.onError?.({ code: "stream/socket-closed", message: "disconnected" }, "transport");
media.refresh();
assert.equal(fake.streams.at(-1), voice5, "socket 断线不抢先重开");
read2.callbacks.onEnd?.(); // 留下一个应该被重连撤销的定时器。
media.connect(fake.client, true);
const reopenCount = fake.streams.length;
fake.streams.at(-1)!.callbacks.onItem({ state: "ready" });
read2.callbacks.onError?.({ code: "gateway/internal", message: "late" });
voice3.callbacks.onItem(catalog);
await delay(0);
assert.equal(fake.streams.length, reopenCount, "重连取消上一代的定时器和迟到回调");
assert.equal(media.snapshot().voice, undefined);
assert.equal(media.snapshot().readAloud, "ready");
media.close();
assert.ok(fake.streams.slice(-2).every(({ cancelled }) => cancelled));

const sync = mux();
sync.onOpen(({ callbacks }) => { callbacks.onItem("malformed"); callbacks.onEnd?.(); });
const follow = new MediaCapabilityFollow(sync.client, "readAloud/follow", (item) => item === "valid", () => {}, [0, 0]);
follow.refresh();
follow.refresh();
for (let turn = 0; turn < 4; turn++) await delay(0);
assert.equal(sync.streams.length, 3, "无有效基线的同步失败有限重试，不复叠流");
assert.ok(sync.streams.every(({ cancelled }) => cancelled), "同步结束后仍收回返回的旧句柄");
sync.onOpen();
follow.refresh();
assert.equal(sync.streams.length, 4, "用完自动重试后仍可因配置变更再探测");
for (let failures = 0; failures < 2; failures++) {
  sync.streams.at(-1)!.callbacks.onEnd?.();
  await delay(0);
}
assert.equal(sync.streams.length, 6);
sync.streams.at(-1)!.callbacks.onItem("valid");
sync.streams.at(-1)!.callbacks.onEnd?.();
await delay(0);
assert.equal(sync.streams.length, 7, "收到有效基线后新一次失败有自己的重试预算");
follow.close();

console.log("官方可选能力流恢复：正常结束、暂时失败、端点缺失、WS 重连、有限重试通过");
