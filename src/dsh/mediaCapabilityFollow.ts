import { DshApiError, endpointRemoved, type DshClient, type StreamHandle } from "./client";

type Generation = { handle?: StreamHandle };
type Endpoint = "speech/follow" | "readAloud/follow";

/** 官方 readiness/status 的单流恢复语义，适配扩展由 DshClient 单独负责的 socket 生命周期。 */
export class MediaCapabilityFollow {
  private generation?: Generation;
  private timer?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private socketLost = false;
  private closed = false;

  constructor(
    private readonly client: Pick<DshClient, "openStream">,
    private readonly endpoint: Endpoint,
    private readonly accept: (value: unknown) => boolean,
    private readonly down: () => void,
    private readonly retryDelays: readonly number[] = [150, 300, 600, 1200, 2400],
  ) {}

  /** 配置变更可重新探测缺失的端点；不重复开启正在观察或退避中的流。 */
  refresh(): void {
    if (this.closed || this.socketLost || this.generation || this.timer !== undefined) return;
    this.attempts = 0;
    this.open();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    const generation = this.generation;
    this.generation = undefined;
    generation?.handle?.cancel();
  }

  private open(): void {
    const generation: Generation = {};
    this.generation = generation;
    const ended = (error?: unknown) => {
      if (this.generation !== generation) return;
      this.generation = undefined;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "stream/socket-closed") {
        // 等连接控制器在下一条 WebSocket 上重建观察；不抢开、不消费单流的重试次数。
        this.socketLost = true;
      } else if (typeof code !== "string" || !endpointRemoved(new DshApiError(code, ""))) {
        const backoff = this.retryDelays[this.attempts++];
        if (backoff !== undefined) {
          this.timer = setTimeout(() => {
            this.timer = undefined;
            if (!this.closed) this.open();
          }, backoff);
        }
      }
      this.down();
    };
    try {
      const handle = this.client.openStream(this.endpoint, {}, {
        onItem: (value) => {
          if (this.generation !== generation) return;
          if (this.accept(value) && this.generation === generation) this.attempts = 0;
        }, onEnd: ended, onError: ended,
      });
      // openStream 返回句柄前，同步事件也可能已经结束观察或触发上层 close。
      if (this.generation === generation) generation.handle = handle;
      else handle.cancel();
    } catch (error) {
      ended(error);
    }
  }
}
