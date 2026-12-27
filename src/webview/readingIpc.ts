import type { MediaFrame } from "../shared/mediaFeatures";
import type { ReaderPorts, ReaderRemoteError } from "../vendor/media/reader";
import type { MediaIpc, MediaStart } from "./mediaIpc";

type ReadRequest = Extract<MediaStart, { type: "media/readPlan" | "media/readSynthesize" }>;
type ReadFrame = Extract<MediaFrame, { type: "media/audio" | "media/readPlan" | "media/readEnd" | "media/readFailed" | "media/cancelled" }>;

/** 把按请求号送达的 IPC 帧变回 Reader 所需的 Promise/AsyncIterable；不决定段顺序或重试。 */
export function readingIpc(media: MediaIpc, cancelled: () => void): Pick<ReaderPorts, "plan" | "synthesize"> {
  async function* exchange(request: ReadRequest, signal: AbortSignal): AsyncGenerator<ReadFrame> {
    if (signal.aborted) return;
    const pending: ReadFrame[] = [];
    let ended = false;
    let wake: (() => void) | undefined;
    const run = media.start(request, (frame) => {
      ended = frame.type !== "media/audio";
      pending.push(frame);
      if (frame.type === "media/cancelled") cancelled();
      wake?.();
    }, { signal, onCancel: () => wake?.() });
    try {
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
      run.cancel();
    }
  }

  return {
    async plan(target, signal) {
      for await (const frame of exchange({ type: "media/readPlan", ...target }, signal)) {
        if (frame.type === "media/readPlan") return frame.plan;
      }
      throw signal.reason ?? new Error("No reading plan received");
    },
    async *synthesize(request, signal) {
      for await (const frame of exchange({ type: "media/readSynthesize", request }, signal)) {
        if (frame.type === "media/audio") yield frame;
      }
    },
  };
}
