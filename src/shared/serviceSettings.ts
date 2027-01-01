/** 空闲阈值的允许范围（秒）：下限 5 是因为窗口重载的空档实测就有 2~5 秒。 */
export const IDLE_SEC_MIN = 5;
export const IDLE_SEC_MAX = 600;

/** 单行输入框会静默移除回车和换行，须在交给输入框前判断。 */
export function isMultiline(value: string): boolean {
  return /[\r\n]/.test(value);
}
