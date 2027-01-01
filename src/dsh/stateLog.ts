/**
 * 状态变化日志：周期性探测、连接重试每一拍都会重新得出同一个结论时，只在状态变化时写一行。
 *
 * 每个键记住上一次写出的状态文案；相同文案不再写，文案变化（包括错误详情变了）才写。
 * 调用方在状态恢复或进入新一轮生命周期时调用 `clear`，让下一次出现即使文案相同也能重新记录。
 * 这里只负责比较与写入，不关心输出去向，也不做脱敏。
 */
export class StateLog {
  private readonly last = new Map<string, string>();

  constructor(private readonly write: (line: string) => void) {}

  /** 同一键下文案不变返回 false 且不写；变化或首次出现写一行并返回 true。 */
  report(key: string, line: string): boolean {
    if (this.last.get(key) === line) return false;
    this.last.set(key, line);
    this.write(line);
    return true;
  }

  /** 该状态恢复或结束：下一次相同文案也要重新写。 */
  clear(key: string): void {
    this.last.delete(key);
  }

  /** 清空全部记录（例如配置换代或组件销毁时）。 */
  reset(): void {
    this.last.clear();
  }
}
