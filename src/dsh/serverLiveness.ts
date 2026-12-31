/**
 * 每次进入已连接状态都使用独立的计数器。只提示，不断开、重连或操作进程。
 * 按拍数而非经过时间计数，睡眠和系统时钟调整不会改变结论。
 */
export const UNRESPONSIVE_AFTER_MISSES = 6;

export class ServerLiveness {
  private misses = 0;
  private revision = 0;

  constructor(private readonly onChange: (unresponsive: boolean) => void) {}

  get unresponsive(): boolean {
    return this.misses >= UNRESPONSIVE_AFTER_MISSES;
  }

  /** WebSocket 活动或 HTTP 应答立即清账，并作废所有在途探测的失败结果。 */
  respond(): void {
    this.revision++;
    const wasUnresponsive = this.unresponsive;
    this.misses = 0;
    if (wasUnresponsive) this.onChange(false);
  }

  /** 重叠的探测只记一次失败；任何一次成功都算回应。 */
  beginProbe(): (answered: boolean) => void {
    const revision = this.revision;
    return (answered) => {
      if (answered) return this.respond();
      if (revision !== this.revision) return;
      this.revision++;
      if (++this.misses === UNRESPONSIVE_AFTER_MISSES) this.onChange(true);
    };
  }
}
