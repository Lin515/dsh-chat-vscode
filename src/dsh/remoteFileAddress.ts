/**
 * 执行世界只读文件资源的 URI 身份：**连接 + 会话 + 路径**。
 *
 * 只读副本不能直接用 `vscode.Uri.file`：那会打开原件，且失去原连接与会话的身份约束。
 * 这里把三元组编码进自定义 scheme 的 query，让 VS Code 的文档/编辑器容器只承担
 * 展示，内容始终回问原连接。行号不是身份的一部分（导航参数另传）。
 *
 * `hostId` 只为识别并拒绝旧版执行主机地址而保留：新版只支持扩展宿主与 DSH 共用的
 * 执行环境，携带旧主机字段的地址解码时直接失效，绝不剥掉主机后按本机路径读取。
 *
 * 纯字符串模块，不 import `vscode`：URI 形态本身可离线断言。
 */

import { isRecord } from "../shared/jsonValue";
import { basenameWorkspacePath } from "../shared/workspacePath";

/** 一份执行世界文件资源的身份。 */
export interface RemoteFileAddress {
  /** 产生这条路径的 DSH 连接身份；连接关闭后这个地址不再解析。 */
  readonly connectionId: string;
  /** 路径所属会话；资源路径是 `workspaceFiles.stat` 返回的执行世界绝对路径。 */
  readonly sessionId: string;
  /** 旧版执行主机字段，仅用于校验并拒绝旧地址；新地址不得携带。 */
  readonly hostId?: string;
  /**
   * `workspaceFiles.stat` 返回的**执行世界绝对路径**。
   *
   * 资源地址不放原始相对拼写，避免同一资源因不同写法拿到不同身份。
   */
  readonly path: string;
}

/** 把资源身份编码成 URL-safe 的 query 片段。 */
export function encodeRemoteFileAddress(address: RemoteFileAddress): string {
  // 旧版带执行主机的输入不签发新地址；历史 token 由解码端按 `h` 字段拒绝。
  if (address.hostId !== undefined) {
    throw new Error("remote file addresses cannot include an execution host");
  }
  return Buffer.from(
    JSON.stringify({
      c: address.connectionId,
      s: address.sessionId,
      p: address.path,
    }),
    "utf8",
  ).toString("base64url");
}

/** 解码 query；形状不完整或不是合法 base64url 时返回 undefined。 */
export function decodeRemoteFileAddress(token: string): RemoteFileAddress | undefined {
  if (!/^[A-Za-z0-9_-]+$/u.test(token)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const { c, s, p, h } = parsed;
  if (typeof c !== "string" || c.length === 0) return undefined;
  if (typeof s !== "string" || s.length === 0) return undefined;
  if (typeof p !== "string" || p.length === 0) return undefined;
  // 旧版带执行主机的地址一律失效；空串、坏值或不认识的主机都不得降级成本机地址。
  if (h !== undefined) return undefined;
  return { connectionId: c, sessionId: s, path: p };
}

/**
 * URI 末段（展示用 basename）。
 *
 * 同时认 `/` 与 `\`：路径可能来自 POSIX 或 Windows 执行世界，不能按扩展宿主平台
 * 取 basename。判据与 `shared/workspacePath` 共用；空名回退成占位文件名。
 */
export function remoteFileBasename(path: string): string {
  return basenameWorkspacePath(path) || "file";
}
