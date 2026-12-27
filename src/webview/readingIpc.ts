import type { HostToWebview } from "../shared/ipc";
import type { MediaFrame, MediaRequest } from "../shared/mediaFeatures";
import type { ReaderPorts, ReaderRemoteError } from "../vendor/media/reader";

type ReadRequest = Extract<MediaRequest, { type: "media/readPlan" | "media/readSynthesize" }>;
type ReadFrame = Extract<MediaFrame, { type: "media/audio" | "media/readPlan" | "media/readEnd" | "media/readFailed" | "media/cancelled" }>;

type ReadingIpc = {
  nextId(): number;
  send(request: MediaRequest): void;
  listen(listener: (frame: HostToWebview) => void): () => void;
  cancelled(): void;
};

/** 把按请求号送达的 IPC 帧变回 Reader 所需的 Promise/AsyncIterable；不决定段顺序或重试。 */
export function readingIpc(port: ReadingIpc): Pick<ReaderPorts, "plan" | "synthesize"> {
  async function* exchange(request: ReadRequest, signal: AbortSignal): AsyncGenerator<ReadFrame> {
    if (signal.aborted) return;
    const pending: ReadFrame[] = [];
    let ended = false;
    let wake: (() => void) | undefined;
    const unsubscribe = port.listen((frame) => {
      switch (frame.type) {
        case "media/audio": case "media/readPlan": case "media/readEnd": case "media/readFailed": case "media/cancelled": break;
        default: return;
      }
      if (ended || frame.id !== request.id) return;
      ended = frame.type !== "media/audio";
      pending.push(frame);
      if (frame.type === "media/cancelled") port.cancelled();
      wake?.();
    });
    const abort = () => {
      unsubscribe();
      const shouldCancel = !ended;
      ended = true;
      wake?.();
      if (shouldCancel) port.send({ type: "media/cancel", id: request.id });
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      port.send(request);
      while (!signal.aborted) {
        if (!pending.length) {
          if (ended) return;
          await new Promise<void>((resolve) => { wake = resolve; });
          wake = undefined;
          continue;
        }
        for (const frame of pending.splice(0)) {
          if (signal.aborted) return;
          if (frame.type === "media/readFailed") {
            if (!frame.error) throw new Error("Reading request failed");
            throw {
              isDSHRemoteError: true, code: frame.error.code, details: { code: frame.error.synthesisCode },
            } satisfies ReaderRemoteError;
          }
          if (frame.type !== "media/cancelled") yield frame;
        }
      }
    } finally {
      signal.removeEventListener("abort", abort);
      abort();
    }
  }

  return {
    async plan(target, signal) {
      for await (const frame of exchange({ type: "media/readPlan", id: port.nextId(), ...target }, signal)) {
        if (frame.type === "media/readPlan") return frame.plan;
      }
      throw signal.reason ?? new Error("No reading plan received");
    },
    async *synthesize(request, signal) {
      for await (const frame of exchange({ type: "media/readSynthesize", id: port.nextId(), request }, signal)) {
        if (frame.type === "media/audio") yield frame;
      }
    },
  };
}
