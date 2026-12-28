/**
 * 文件链接悬停用的目标信息。
 *
 * 宿主按执行世界解析并 stat 后回传；`kind` 决定悬停走文件提示、目录提示还是只给
 * 路径，`inWorkspace` 只对目录有意义，供界面决定是否保留“在系统资源管理器中打开”
 * 这档修饰键提示（目录已在工作区外时普通单击就会直接打开系统资源管理器）。
 */
export type FileLinkTargetKind = "file" | "directory" | "missing" | "unavailable";

export interface FileLinkInfo {
  readonly kind: FileLinkTargetKind;
  readonly inWorkspace?: boolean;
  /** 目录型应用包仅定位，工作区内也不提示直接打开目录的快捷键。 */
  readonly bundle?: boolean;
}

const KINDS: ReadonlySet<unknown> = new Set<FileLinkTargetKind>([
  "file",
  "directory",
  "missing",
  "unavailable",
]);

/** 严格校验宿主回帧里的单条目标信息（外部帧不可信）。 */
export function isFileLinkInfo(value: unknown): value is FileLinkInfo {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as { kind?: unknown; inWorkspace?: unknown; bundle?: unknown };
  if (!KINDS.has(record.kind)) return false;
  if (record.bundle !== undefined && (record.kind !== "directory" || typeof record.bundle !== "boolean")) return false;
  return record.inWorkspace === undefined || typeof record.inWorkspace === "boolean";
}
