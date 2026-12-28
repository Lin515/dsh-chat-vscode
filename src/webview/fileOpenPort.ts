/**
 * 文件打开入口的统一控制模块：每个入口拿到一个端口对象，点击动作与悬停标题由同一份
 * 单击策略、同一组判据一起产出。
 *
 * 所有按目标路径打开文件的入口共用同一份**文件链接分派**（{@link fileOpenIntent}）：
 * - 正文 Markdown（锚点、行内代码、已发出的 `@文件`）与辅助 Markdown（工具详情、计划、
 *   轨迹）使用 `body` 端口；
 * - 直接打开文件的按钮（工具行摘要、工具文件列表、无坐标文件芯片、无对应 diff 的
 *   补丁目标）同样使用 `body` 端口的动作与标题，只把帧标成 `diff: false`；
 * - 带本轮改动坐标的入口（带坐标文件芯片、改动卡片）与 `apply_patch` 多文件目标的
 *   普通单击仍是看改动 / 跳转到对应 diff 块；这些入口里**真正打开文件**的修饰键档
 *   （Shift、Alt、Ctrl/Cmd 及其组合）同样走文件链接分派；
 * - 只挂修饰键动作的入口（读 / 写 / 编辑 / 技能节点行头、`apply_patch` 行头目标、
 *   草稿引用）在打开文件时也使用同一份分派，只是普通单击保持开合节点或定位光标。
 *
 * 分派规则：目标在启用清单内时，普通单击（含 Shift）发 `openWith: "choose"` 且不带
 * `real`，由宿主按该类型记忆的方式或询问处理；Alt 只发 `real: true`；Ctrl/Cmd（含与
 * Alt 组合）对允许交给外部应用的类型发 `openWith: "default"`，对受保护类型仍发 `choose`。
 * 清单外普通单击按普通单击偏好请求只读副本或本机
 * 原件（`openWith: "choose"` 由宿主复核后不使用选择器），Alt 只请求本机原件，Ctrl/Cmd
 * 只读，Ctrl/Cmd+Alt 请求本机原件。
 *
 * React 调用点经 `fileOpenPolicyContext.ts` 的 `useFileOpenPorts()` 取所需端口，不自行
 * 读取策略、词典或平台标签，也不自行拼装点击提示。
 */
import { allowsExternalFileApplication, fileOpenExtension, type OpenWith } from "../shared/fileOpen";
import type { FileLinkInfo } from "../shared/fileLinkInfo";
import type { WebviewToHost } from "../shared/ipc";
import { resolvedFilePath } from "./linkHovers";
import { altLabel, modifierLabel } from "./modifierLabel";

/** 文件打开点击所读取的修饰键。 */
export interface FileOpenModifiers {
  readonly altKey: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

/**
 * 文件链接这一下点击的意图：两条独立轴，不把组合展开成枚举。
 *
 * - `real`：在 VS Code 中打开可编辑的本机原件（缺省 = 只读虚拟资源）；
 * - `openWith`：向宿主请求打开方式选择（`"choose"`），或直接用系统默认程序打开
 *   （`"default"`）。
 * - `openDirectoryInOS`：目标最终被宿主识别为目录时，直接以系统资源管理器打开
 *   （按住 Ctrl/Cmd 或 Alt）。对普通文件没有作用。
 */
export interface FileOpenIntent {
  readonly real?: true;
  readonly openWith?: OpenWith;
  readonly openDirectoryInOS?: true;
}

/** 只读虚拟资源（正文以外的入口与草稿）。 */
export const READ_FILE_INTENT: FileOpenIntent = Object.freeze({});
/** 请求 VS Code 打开可编辑的本机原件。 */
export const REAL_FILE_INTENT: FileOpenIntent = Object.freeze({ real: true } as const);

/**
 * 文件打开入口的普通单击偏好（特殊配置「文件打开方式」的
 * `FileOpenPreference.openRealFileOnClick`）。
 *
 * 作用于所有文件打开入口的普通单击：清单外文件、辅助 Markdown 与直接打开按钮在关闭时
 * 只读、开启时请求本机原件。清单内特殊类型不受影响：普通 / Shift 单击固定发
 * `openWith: "choose"`（不带 `real`），Alt 只发 `real: true` 直接走 VS Code 本机
 * 原件（绕开记忆、询问与外部选择），Ctrl/Cmd（含与 Alt 组合）发
 * `openWith: "default"`（受保护的类型仍走 `choose`）。看改动、跳转 diff、开合节点与草稿定位的普通单击不随它变化。
 */
export interface FileOpenPolicy {
  /** 清单外文件与直接入口：单击（无修饰键）直接打开可编辑的本机原件。 */
  readonly realFileOnClick: boolean;
  /**
   * 可提供打开方式选择的启用扩展名（特殊配置里的 `FileOpenPreference.extensions`）。
   * 缺省 = 内置默认清单；空数组 = 用户已删空，入口不再按特殊类型处理。
   */
  readonly extensions?: readonly string[];
}

/** 缺省策略：单击只读副本。 */
export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = Object.freeze({ realFileOnClick: false });

/**
 * 宿主下发的普通单击偏好（缺省 / 坏值一律当关闭）与启用扩展名。
 *
 * `extensions` 缺省时沿用默认类型；显式传入（含空数组）时，所有文件打开入口的
 * 单击动作与悬停按这份清单判定。清单内普通单击固定发 `choose`，由宿主按最终 stat 的
 * 路径与权威偏好裁决，界面不在这里拦截。
 */
export function fileOpenPolicy(
  realFileOnClick: boolean | undefined,
  extensions?: readonly string[],
): FileOpenPolicy {
  const real = realFileOnClick === true;
  if (!real && extensions === undefined) return DEFAULT_FILE_OPEN_POLICY;
  return { realFileOnClick: real, ...(extensions === undefined ? {} : { extensions }) };
}

/** 入口端口需要的悬停文案；完整词典结构兼容此形状。 */
export interface FileOpenTexts {
  /** 按住 Alt 打开可编辑的本机原件（特殊类型与普通文件悬停共用）。 */
  readonly openRealFileHint: (alt: string) => string;
  /** 清单内文件：按住 Ctrl/Cmd 用系统默认程序打开本机原件。 */
  readonly openWithDefaultHint: (modifier: string) => string;
  readonly openWithConfiguredHint: (modifier: string) => string;
  /** 按住 Ctrl/Cmd 单击打开只读副本。 */
  readonly readonlyCopyHint: (modifier: string) => string;
  /** 改动入口：按住 Alt 打开可编辑的本机原件。 */
  readonly openChangesHint: (alt: string) => string;
  /** 多文件补丁目标：普通单击跳转到下方对应改动。 */
  readonly patchTargetJumpHint: string;
  /** 工作区内目录的悬停说明：按住 Ctrl/Cmd 或 Alt 直接打开系统资源管理器。 */
  readonly folderSystemHint: (modifier: string, alt: string) => string;
}

interface FileOpenOptions {
  readonly policy: FileOpenPolicy;
  readonly texts: FileOpenTexts;
  /** 缺省按当前 webview 的平台计算。 */
  readonly alt?: string;
  readonly modifier?: string;
  /** 当前范围已解析出的链接目标信息；缺省时按未解析处理（普通文件提示）。 */
  readonly linkInfo?: (path: string) => FileLinkInfo | undefined;
}

/** 按目标路径打开文件的端口：正文、辅助 Markdown 与所有直接打开按钮共用。 */
export interface MarkdownFileOpenPort {
  /** 点击这一下如何打开；`openWith` 由目标路径是否属于选择器清单决定。 */
  action(event: FileOpenModifiers | undefined, path: string): FileOpenIntent;
  /** 悬停标题：完整路径、附加说明与快捷键提示。 */
  title(cwd: string | undefined, path: string, details?: readonly string[]): string;
  /** 已确认的目录目标：完整路径与目录打开提示。 */
  directoryTitle(cwd: string | undefined, path: string): string;
  /**
   * 只挂修饰键动作的入口（行头、草稿等）使用的两行提示：不含展示路径。
   * `altHint` 可替换 Alt 一档的文案（例如技能节点的 `SKILL.md`）。
   */
  modifierHints(path: string, altHint?: string): string;
  /**
   * 只挂修饰键动作的入口（草稿引用）的完整悬停标题：第一行是完整路径，随后是
   * 两档修饰键提示。文件按目标类型给 Ctrl/Cmd 默认程序或只读提示 + Alt 本机原件
   * 提示，两档始终保留且不随普通单击偏好变化；目录给修饰键直接打开系统资源管理器
   * 的提示。这里只读路径与策略，不查询目标类型，不会触发宿主 stat。
   */
  modifierTitle(cwd: string | undefined, path: string, kind?: "file" | "directory"): string;
}

/** 带本轮改动坐标的入口：普通单击看改动，其余打开动作与文件链接一致。 */
export interface ChangesFileOpenPort {
  action(
    event: FileOpenModifiers | undefined,
    path: string,
  ): { readonly diff: true } | { readonly diff: false; readonly intent: FileOpenIntent };
  /** `details` 是路径之后、点击提示之前的附加说明；`path` 缺省取展示路径。 */
  title(displayPath: string, details?: readonly string[], path?: string): string;
}

/** 多文件补丁目标普通单击的去向：跳到对应 diff，或与文件链接一致地直接打开。 */
export type PatchTargetAction =
  | { readonly kind: "jump" }
  | { readonly kind: "open"; readonly diff: false; readonly intent: FileOpenIntent };

/** 多文件补丁目标端口：有对应 diff 时普通单击跳转，其余档位按文件链接打开。 */
export interface PatchTargetFileOpenPort {
  /**
   * @param event 点击事件携带的修饰键。
   * @param jumpable 这个目标在下方是否有对应 diff 可跳。
   * @param path 目标路径；`openWith` 由它是否属于选择器清单决定。
   */
  action(event: FileOpenModifiers | undefined, jumpable: boolean, path: string): PatchTargetAction;
  /**
   * @param displayPath 已解析好的展示路径。
   * @param jumpable 这个目标在下方是否有对应 diff 可跳。
   * @param path 目标路径；缺省取展示路径。
   */
  title(displayPath: string, jumpable: boolean, path?: string): string;
}

/** 同一份策略下的三个端口：正文（含所有直接打开入口）、改动入口与多文件补丁目标。 */
export interface FileOpenPorts {
  readonly body: MarkdownFileOpenPort;
  readonly changes: ChangesFileOpenPort;
  readonly patchTarget: PatchTargetFileOpenPort;
}

const PLAIN_CLICK: FileOpenModifiers = Object.freeze({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
});

function plainButtonClick(event: FileOpenModifiers): boolean {
  return !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

/**
 * 文件链接的唯一点击分派：所有入口在真正打开文件时都使用这一份规则。
 *
 * Shift 不改变结果；Alt 请求 VS Code 本机原件，Ctrl/Cmd 命中特殊类型时优先处理该类型。
 */
function fileOpenIntent(
  event: FileOpenModifiers,
  path: string,
  policy: FileOpenPolicy,
): FileOpenIntent {
  const modifier = event.ctrlKey === true || event.metaKey === true;
  const extension = fileOpenExtension(path, policy.extensions);
  let intent: FileOpenIntent;
  if (modifier) {
    intent = extension !== undefined
      ? { openWith: allowsExternalFileApplication(extension) ? "default" : "choose" }
      : event.altKey ? REAL_FILE_INTENT : READ_FILE_INTENT;
  } else if (event.altKey) {
    // Alt 一律只请求 VS Code 本机原件，不再让宿主按 openWith 走记忆、询问或外部选择。
    intent = REAL_FILE_INTENT;
  } else if (extension !== undefined) {
    // 清单内普通单击固定进入打开方式选择（不带 real），不跟随普通单击偏好。
    intent = { openWith: "choose" };
  } else {
    intent = policy.realFileOnClick ? { openWith: "choose", real: true } : { openWith: "choose" };
  }
  return modifier || event.altKey ? { ...intent, openDirectoryInOS: true } : intent;
}

/**
 * 由同一份策略、词典与平台标签构造正文 / 改动 / 补丁目标端口。
 *
 * React 调用点经 `useFileOpenPorts()` 取用，不各自构造；这里保持纯函数，便于测试
 * 注入平台标签并核对各入口共用同一份规则。
 */
export function fileOpenPorts({
  policy, texts, alt = altLabel(), modifier = modifierLabel(), linkInfo,
}: FileOpenOptions): FileOpenPorts {
  const { realFileOnClick } = policy;
  const copyHint = texts.readonlyCopyHint(modifier);
  const altHint = texts.openRealFileHint(alt);
  const defaultHint = texts.openWithDefaultHint(modifier);
  const configuredHint = texts.openWithConfiguredHint(modifier);
  const folderHint = texts.folderSystemHint(modifier, alt);
  const modifierFileHint = (path: string): string => {
    const extension = fileOpenExtension(path, policy.extensions);
    return extension === undefined ? copyHint : allowsExternalFileApplication(extension) ? defaultHint : configuredHint;
  };
  const modifierHintsOf = (path: string, customAltHint?: string): string => {
    return [modifierFileHint(path), customAltHint ?? altHint].join("\n");
  };
  const fileHints = (path: string): string[] => {
    const extension = fileOpenExtension(path, policy.extensions);
    if (extension !== undefined) {
      // 受保护的列内文件：普通单击和 Ctrl/Cmd 都按类型配置打开，不重复提示。
      return allowsExternalFileApplication(extension) ? [defaultHint, altHint] : [altHint];
    }
    // 普通单击与 Ctrl/Cmd 同为只读时不重复提示只读；配置开启后普通单击打开本机原件，
    // 才需要说明 Ctrl/Cmd 仍可打开只读副本。
    return realFileOnClick ? [copyHint] : [altHint];
  };
  const titleParts = (
    display: string,
    details: readonly string[],
    path: string,
    info: FileLinkInfo | undefined,
    knownDirectory: boolean,
  ): string[] => {
    if (info?.kind === "directory") {
      return [display, ...details, ...(info.inWorkspace === true ? [folderHint] : [])];
    }
    if (info?.kind === "missing" || info?.kind === "unavailable") return [display, ...details];
    // 已知目录形式（结尾分隔符 / `@目录`）在探测回来前只显示路径，避免先亮出普通文件提示。
    // 探测结果是文件时也走这里：目录引用不会打开文件，不挂文件快捷键提示。
    if (knownDirectory) return [display, ...details];
    return [display, ...details, ...fileHints(path)];
  };

  const body: MarkdownFileOpenPort = {
    action: (event = PLAIN_CLICK, path) => fileOpenIntent(event, path, policy),
    title(cwd, path, details = []) {
      const display = resolvedFilePath(cwd, path);
      return titleParts(
        display,
        details,
        path,
        linkInfo?.(path),
        /[\\/]$/u.test(path),
      ).join("\n");
    },
    directoryTitle(cwd, path) {
      return titleParts(resolvedFilePath(cwd, path), [], path, linkInfo?.(path), true).join("\n");
    },
    modifierHints: modifierHintsOf,
    modifierTitle(cwd, path, kind = "file") {
      const display = resolvedFilePath(cwd, path);
      return kind === "directory"
        ? [display, folderHint].join("\n")
        : [display, modifierHintsOf(path)].join("\n");
    },
  };

  return {
    body,
    changes: {
      action(event = PLAIN_CLICK, path) {
        if (plainButtonClick(event)) return { diff: true };
        return { diff: false, intent: fileOpenIntent(event, path, policy) };
      },
      title: (displayPath, details = [], path = displayPath) => [
        displayPath,
        ...details,
        modifierFileHint(path),
        texts.openChangesHint(alt),
      ].join("\n"),
    },
    patchTarget: {
      action(event = PLAIN_CLICK, jumpable, path) {
        if (jumpable && plainButtonClick(event)) return { kind: "jump" };
        return { kind: "open", diff: false, intent: fileOpenIntent(event, path, policy) };
      },
      title(displayPath, jumpable, path = displayPath) {
        if (!jumpable) {
          return titleParts(displayPath, [], path, linkInfo?.(path), false).join("\n");
        }
        return [
          displayPath,
          texts.patchTargetJumpHint,
          modifierFileHint(path),
          texts.openChangesHint(alt),
        ].join("\n");
      },
    },
  };
}

type OpenFileFrame = Extract<WebviewToHost, { type: "openFile" }>;

/** 直接打开、改动与补丁目标帧附带的定位信息：是否看改动 / 本轮改动坐标。 */
export interface FileOpenFrameExtras {
  readonly diff?: boolean;
  readonly changes?: OpenFileFrame["changes"];
}

/**
 * 文件打开帧的唯一构造：正文链接、辅助 Markdown、直接按钮、改动入口与补丁目标共用。
 *
 * `openWith` 与 `real` 按各自的轴原样带上；直接入口附带 `diff: false`，改动入口附带
 * `diff` 与清单坐标。所有帧都带 `link: true`，由宿主按同一份文件链接契约处理相对
 * 路径、错误措辞与打开方式选择。
 */
export function fileOpenFrame(
  path: string,
  line: number | undefined,
  intent: FileOpenIntent = READ_FILE_INTENT,
  extras: FileOpenFrameExtras = {},
): OpenFileFrame {
  return {
    type: "openFile",
    path,
    line,
    link: true,
    ...(extras.diff === undefined ? {} : { diff: extras.diff }),
    ...(extras.changes === undefined ? {} : { changes: extras.changes }),
    ...(intent.real ? { real: true } : {}),
    ...(intent.openWith ? { openWith: intent.openWith } : {}),
    ...(intent.openDirectoryInOS ? { openDirectoryInOS: true } : {}),
  };
}
