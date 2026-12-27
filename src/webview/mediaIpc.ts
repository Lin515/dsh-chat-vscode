import type { HostToWebview } from "../shared/ipc";
import type { MediaFrame, MediaRequest } from "../shared/mediaFeatures";

type StartRequest = Exclude<MediaRequest, { type: "media/cancel" | "media/stopRecording" }>;
type RequestType = StartRequest["type"];
export type MediaStart = {
  [K in RequestType]: Omit<Extract<StartRequest, { type: K }>, "id">;
}[RequestType];

// 同名请求和回帧并非一一对应。例如合成不接受计划帧，计划也不接受音频或流结束。
const replies = {
  "media/record": ["media/voiceStage", "media/voiceLevels", "media/recorded"],
  "media/translate": ["media/translated"],
  "media/readPlan": ["media/readPlan", "media/readFailed"],
  "media/readSynthesize": ["media/audio", "media/readEnd", "media/readFailed"],
} as const satisfies Record<RequestType, readonly MediaFrame["type"][]>;

type Reply<K extends RequestType> = Extract<MediaFrame, { type: typeof replies[K][number] | "media/cancelled" }>;
type Transport = {
  send(request: MediaRequest): void;
  /** 仅注册后续回帧；send 可以同步回帧。 */
  listen(receive: (frame: HostToWebview) => void): () => void;
};
type Lifetime = { signal: AbortSignal; onCancel?(): void };

function isReply<K extends RequestType>(type: K, frame: HostToWebview): frame is Reply<K> {
  const allowed: readonly string[] = replies[type];
  return frame.type === "media/cancelled" || allowed.includes(frame.type);
}

/** 每个视图共用一个实例。直接订阅现有桥接，不引入第二条帧总线。 */
export function createMediaIpc(port: Transport) {
  let sequence = 0;
  return {
    start<R extends MediaStart>(request: R, receive: (frame: Reply<R["type"]>, terminal: boolean) => void, { signal, onCancel }: Lifetime) {
      signal.throwIfAborted();
      const id = ++sequence;
      let live = true;
      const finish = () => {
        if (!live) return false;
        live = false;
        unsubscribe();
        signal.removeEventListener("abort", cancel);
        return true;
      };
      const cancel = () => {
        if (!finish()) return;
        // 同步回包也看不到已结算的订阅；本地取消不需要宿主确认。
        onCancel?.();
        port.send({ type: "media/cancel", id });
      };
      const unsubscribe = port.listen((frame) => {
        if (!live || !isReply<R["type"]>(request.type, frame) || frame.id !== id) return;
        const terminal = frame.type !== "media/voiceStage" && frame.type !== "media/voiceLevels" && frame.type !== "media/audio";
        if (terminal) finish();
        receive(frame, terminal);
      });
      signal.addEventListener("abort", cancel, { once: true });
      try {
        signal.throwIfAborted();
        port.send({ ...request, id });
      } catch (error) {
        finish();
        throw error;
      }
      return {
        cancel,
        stopRecording() {
          // 停录只是要求宿主转写；同一订阅必须保留到转写结果或显式取消。
          if (live && request.type === "media/record") port.send({ type: "media/stopRecording", id });
        },
      };
    },
  };
}

export type MediaIpc = ReturnType<typeof createMediaIpc>;
