/**
 * 「连着，但服务不回应」的判定（纯状态机，不碰网络、不碰 VS Code）。
 *
 * 服务进程卡死时 TCP 端口仍在监听、WebSocket 也不会断，于是连接状态一直是「已连接」，
 * 用户只看到发出去的消息石沉大海。心跳每拍的 HTTP 体检能看出这件事，但单次失败可能只是
 * 抖动，所以要**连续**多拍都没有回应才算数。
 *
 * - 按**拍数**而不是时长计：电脑睡眠期间没有心跳，唤醒后不会凭一段空白就判无响应。
 * - 账记在客户端对象上：换了连接就从头计，旧连接的结论不会带到新连接。
 * - 只产出「要不要提示」这一个结论。**不据此断开、重连或结束任何进程**——进程操作必须由
 *   用户点按钮发起。
 */

/** 连续多少拍没有回应才提示（心跳 5 秒一拍，约 30 秒）。 */
export const UNRESPONSIVE_AFTER_MISSES = 6;

export class ServerLiveness {
  private subject: object | undefined;
  private misses = 0;
  /** 最近一次入账的时刻：重叠的心跳里，早于它发起的那一拍不重复计。 */
  private recordedAt = Number.NEGATIVE_INFINITY;

  /** 当前是否应提示「没有响应」。 */
  get unresponsive(): boolean {
    return this.misses >= UNRESPONSIVE_AFTER_MISSES;
  }

  /**
   * 记一拍体检结果；返回 `unresponsive` 是否因此变化。
   *
   * @param subject 这一拍体检的是哪条连接（客户端对象）
   * @param startedAt 体检发起时刻
   * @param answered 期间是否拿到任何回应
   * @param now 体检结束时刻
   */
  record(subject: object, startedAt: number, answered: boolean, now: number): boolean {
    const before = this.unresponsive;
    if (this.subject !== subject) {
      this.reset();
      this.subject = subject;
    }
    if (answered) {
      this.misses = 0;
      this.recordedAt = now;
    } else if (startedAt >= this.recordedAt) {
      this.misses += 1;
      this.recordedAt = now;
    }
    return this.unresponsive !== before;
  }

  /** 连接断开、换目标或停止时清账。 */
  reset(): void {
    this.subject = undefined;
    this.misses = 0;
    this.recordedAt = Number.NEGATIVE_INFINITY;
  }
}
