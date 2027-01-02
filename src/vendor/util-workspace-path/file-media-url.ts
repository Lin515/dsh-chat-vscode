/** 来源：@deepseek-ai/dsh-util-workspace-path dsh-v0.4.1-alpha.2 (361c7c02f1cdfd9afb63042cbbdf7f909d127754, MIT)。
 * 官方路径：packages/util/workspace-path/src/index.ts。
 * 本地适配：仅摘录文件媒体地址及其绝对路径判定，为 isWindowsStylePath 补充导出供共享路径层复用。
 */
/** Whether a path uses a Windows drive or UNC prefix. */
export function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/**
 * Whether a path is absolute in either spelling the Host accepts: POSIX (`/a/b`) or Windows drive or UNC.
 * @param path - the path to classify.
 * @returns `true` for an absolute path; `false` for a Workspace-relative one.
 */
export function isAbsoluteWorkspacePath(path: string): boolean {
  return path.startsWith('/') || isWindowsStylePath(path)
}

/** Session and execution-host coordinates for `/api/file`. */
export interface FileMediaTarget {
  /** Session authorizing the execution host. */
  readonly sessionId: string
  /** Non-local execution host identifier; omit for the local filesystem. */
  readonly hostId?: string | undefined
}

/**
 * Address a decoded absolute file path through the authenticated file route.
 * @param base - HTTP(S) application base, including its deployment prefix, or `dsh-app://app/`.
 * @param path - Native file path; URL escapes in authored Markdown must already be decoded.
 * @param target - Session and execution host; the URL names them only when `hostId` is set.
 * @returns File URL, or undefined for unsupported transports and non-absolute paths.
 */
export function fileMediaUrl(base: string, path: string, target?: FileMediaTarget): string | undefined {
  if ((!/^https?:/u.test(base) && !base.startsWith('dsh-app://app/')) || !isAbsoluteWorkspacePath(path)
    || /^[/\\]{2}/u.test(path) || /[\u0000-\u001f\u007f]/u.test(path)) return undefined
  const query = target?.hostId === undefined
    ? ''
    : `&sessionId=${encodeURIComponent(target.sessionId)}&host=${encodeURIComponent(target.hostId)}`
  return new URL(`api/file?path=${encodeURIComponent(path)}${query}`, base).href
}
