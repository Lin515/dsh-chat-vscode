/**
 * 正文里引用的**执行世界图片**：经 DSH 的认证读取通道换成 data URL。
 *
 * 路径是模型可控的外部输入，但它属于 DSH 执行世界，不是扩展宿主本机：
 * - 相对路径由调用方按当前执行目录（缺失时用创建目录）解析，再交给执行世界；
 *   两者都缺失时没有绝对目标，`HostFileAccess` 在发 RPC 前拒绝，不回退 VS Code
 *   工作区或 Host 的默认根。
 * - 绝对路径不重新拼目录；根外能否读取由 provider 的访问策略裁决，**创建目录
 *   不是媒体白名单**，扩展名也不是授权条件。
 * - 客户端只拒绝 UNC、控制字符与盘符相对这类无法安全/无歧义表达的媒体路径。
 *   本机目标由 Host 的 `/api/file` 部署限额裁决；远端主机沿用同一 `hostId` 走
 *   `workspaceFiles.readBytes`（该媒体路由没有主机参数），客户端都不另造图片字节门。
 * - 媒体类型同样以 Host 报出的结论为准：报了非 `image/*` 就按非图片失败，只有
 *   Host 没报时才用扩展名兜底，扩展名不能推翻 Host 的判断。
 *
 * 张数也不截断：一段正文里几百个引用时，全部都要尝试，只把并发压在一个有界
 * 窗口里——截断会让第 25 张永久看不见，而这从来不是读取权限问题。
 *
 * 读取失败按引用原文记一条失败原因（诊断日志用），不进 data URL 表；界面那条图
 * 落到既有「加载失败」降级。回帧之前浏览器那次失败仍由 webview 的
 * `MarkdownImage` 叶节点处理（不在本模块）。
 */

import { localImageMediaType, localImagePath } from "../shared/imageRef";
import {
  HostFileError,
  describeHostFileError,
  unsupportedMediaPath,
  type HostFileAccess,
} from "./remoteFiles";

/**
 * 同时进行中的图片读取数。
 *
 * 路径全由模型输出决定，几百个引用不该同时打满 Host，也不该因噎废食丢掉后面的
 * 图片：这是**并发窗口**，不是条目上限。
 */
export const LOCAL_IMAGE_CONCURRENCY = 8;

/** 一批引用的解析结果：成功表 + 失败原因表（键都是引用原文）。 */
export interface HostImageResult {
  /** 引用原文 → data URL。读不到的不进这张表。 */
  readonly urls: Record<string, string>;
  /** 引用原文 → 失败原因（只进日志，不改写正文）。 */
  readonly failures: Record<string, string>;
}

/**
 * 决定写进 data URL 的媒体类型。
 *
 * Host 报出的媒体类型就是权威结论：只有它是 `image/*` 才可用，否则这张引用按
 * 「不是图片」失败——扩展名不能推翻 Host 的判断，否则会把非图片字节包装成
 * `data:image/*`。只有 Host 没有报媒体类型时，才按扩展名给一个候选。
 */
function displayMediaType(path: string, reported: string | undefined): string | undefined {
  if (reported !== undefined) return reported.startsWith("image/") ? reported : undefined;
  return localImageMediaType(path);
}

function toDataUrl(bytes: Uint8Array, mediaType: string): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/** 读一张引用；失败写进 `failures`，不抛（一批里一张失败不影响其余）。 */
async function readOne(
  access: HostFileAccess,
  sessionId: string,
  ref: string,
  urls: Record<string, string>,
  failures: Record<string, string>,
  resolvePath: (path: string) => string,
  hostId: string | undefined,
): Promise<void> {
  const path = localImagePath(ref);
  if (!path) {
    failures[ref] = "unsupported reference";
    return;
  }
  const unsupported = unsupportedMediaPath(path);
  if (unsupported) {
    failures[ref] = unsupported;
    return;
  }
  try {
    const location = {
      path: resolvePath(path),
      ...(hostId === undefined ? {} : { hostId }),
    };
    const stat = await access.stat(sessionId, location);
    let data: Uint8Array;
    let mediaType: string | undefined;
    if (hostId === undefined) {
      // 字节预算交给 Host 的媒体路由：这里不按 stat.bytes 预拒绝，也不传客户端
      // maxBytes —— 那等于把本地常量冒充部署限额。
      const file = await access.readBytesAt(stat, path);
      data = file.data;
      mediaType = file.mediaType;
    } else {
      // `/api/file` 没有主机参数，固定读 Host 本机；远端只能沿用刚才授权的同一主机与
      // 规范化路径走 readBytes。RPC 只返字节、不带媒体类型，因此扩展名仅是展示线索。
      const file = await access.readBytes(sessionId, { hostId, path: stat.absolutePath });
      data = file.data;
    }
    if (data.byteLength === 0) {
      failures[ref] = "empty file";
      return;
    }
    const type = displayMediaType(path, mediaType);
    if (!type) {
      failures[ref] = "no image media type";
      return;
    }
    urls[ref] = toDataUrl(data, type);
  } catch (error) {
    failures[ref] = error instanceof HostFileError ? error.reason : describeHostFileError(error);
  }
}

/**
 * 读一批引用 → data URL 表。
 *
 * 键保持**引用原文**（界面拿它匹配 `<img src>`，不能改写过的路径）。全部引用
 * 都会处理，只限制同时进行的条数。
 */
export async function readHostImages(
  access: HostFileAccess,
  sessionId: string,
  refs: readonly string[],
  resolvePath: (path: string) => string = (path) => path,
  hostId?: string,
): Promise<HostImageResult> {
  const urls: Record<string, string> = {};
  const failures: Record<string, string> = {};
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor;
      cursor += 1;
      const ref = refs[index];
      if (ref === undefined) return;
      await readOne(access, sessionId, ref, urls, failures, resolvePath, hostId);
    }
  };
  const workers = Math.min(LOCAL_IMAGE_CONCURRENCY, refs.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { urls, failures };
}
