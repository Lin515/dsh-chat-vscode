/**
 * 文件打开入口的统一控制模块：每个入口拿到一个端口对象，点击动作与悬停标题由同一份
 * 单击策略、同一组判据一起产出。
 *
 * 端口按交互形态分为五类：
 * - 正文 Markdown（锚点、行内代码、已发出的 `@文件`）：两轴意图，含打开方式选择与
 *   系统默认程序；清单内与清单外、Alt 与 Ctrl/Cmd 的分派见 `FileOpenPolicy`。
 * - 辅助 Markdown（工具详情、计划、轨迹）：只跟随本机原件 / 只读档，不发送 `openWith`；
 *   Shift 不改变结果；悬停只留普通单击做不到的那一档。
 * - 直接打开文件的按钮（工具行摘要、工具文件列表、补丁文件卡、无坐标文件芯片）：
 *   只跟随本机原件 / 只读档，不发送 `openWith`，始终 `diff: false`；Ctrl/Cmd/Shift 是
 *   显式只读。所有直接入口共用同一种悬停组成。
 * - 带本轮改动坐标的入口（带坐标文件芯片、改动卡片）：普通单击看 diff，Alt 本机原件，
 *   其余修饰键只读；不跟随普通单击偏好，Ctrl/Cmd 与 Alt 两档提示始终保留。
 * - `apply_patch` 多文件目标（`patchTarget`）：有对应 diff 时普通单击跳转到该文件的
 *   diff 块（不发打开帧），Shift / Ctrl / Cmd 只读，Alt 本机原件；没有对应 diff 的
 *   目标（例如新增文件）保持原来的直接打开行为，仍由普通单击偏好决定。
 *
 * React 调用点经 `fileOpenPolicyContext.ts` 的 `useFileOpenPorts()` 取所需端口，不自行
 * 读取策略、词典或平台标签，也不自行拼装点击提示。
 */
import { offersOpenChoice, type OpenWith } from "../shared/fileOpen";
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
 *   （`"default"`）。直接打开入口与改动入口不发送这一轴。
 */
export interface FileOpenIntent {
  readonly real?: true;
  readonly openWith?: OpenWith;
}

/** 只读虚拟资源（正文以外的入口与草稿）。 */
export const READ_FILE_INTENT: FileOpenIntent = Object.freeze({});
/** 请求 VS Code 打开可编辑的本机原件。 */
export const REAL_FILE_INTENT: FileOpenIntent = Object.freeze({ real: true } as const);

/**
 * 文件打开入口的普通单击偏好（特殊配置「文件打开方式」的
 * `FileOpenPreference.openRealFileOnClick`）。
 *
 * 只作用于正文清单外文件、辅助 Markdown 与直接打开入口：关闭时普通单击只读，悬停
 * 省略 Ctrl/Cmd 只读提示、只留 Alt；开启后普通单击直接走本机原件，悬停省略 Alt、
 * 改留 Ctrl/Cmd 只读。正文清单内链接不受影响：普通 / Shift 单击固定发
 * `openWith: "choose"`（不带 `real`），Alt 只发 `real: true` 直接走 VS Code 本机
 * 原件（绕开记忆、询问与外部选择），Ctrl/Cmd（含与 Alt 组合）发
 * `openWith: "default"`，悬停固定给默认程序与 Alt 本机原件两行提示。清单外 Alt 同样
 * 只发 `real: true`，Ctrl/Cmd 只读，Ctrl/Cmd+Alt 本机原件。看改动、跳转 diff 与
 * 开合节点的入口不随它隐藏修饰键提示。
 */
export interface FileOpenPolicy {
  /** 正文清单外文件、辅助 Markdown 与直接入口：单击（无修饰键）直接打开可编辑的本机原件。 */
  readonly realFileOnClick: boolean;
  /**
   * 可提供打开方式选择的启用扩展名（特殊配置里的 `FileOpenPreference.extensions`）。
   * 缺省 = 内置默认清单；空数组 = 用户已删空，正文入口的 Ctrl/Cmd 与悬停都不再按清单处理。
   */
  readonly extensions?: readonly string[];
}

/** 缺省策略：单击只读副本。 */
export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = Object.freeze({ realFileOnClick: false });

/**
 * 宿主下发的普通单击偏好（缺省 / 坏值一律当关闭）与启用扩展名。
 *
 * `extensions` 缺省时沿用默认 22 种类型；显式传入（含空数组）时，正文入口的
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
  /** 按住 Alt 打开可编辑的本机原件（清单内正文链接与普通文件悬停共用）。 */
  readonly openRealFileHint: (alt: string) => string;
  /** 清单内正文入口：按住 Ctrl/Cmd 用系统默认程序打开本机原件。 */
  readonly openWithDefaultHint: (modifier: string) => string;
  /** 按住 Ctrl/Cmd 单击打开只读副本。 */
  readonly readonlyCopyHint: (modifier: string) => string;
  /** 改动入口：按住 Alt 打开可编辑的本机原件。 */
  readonly openChangesHint: (alt: string) => string;
  /** 多文件补丁目标：普通单击跳转到下方对应改动。 */
  readonly patchTargetJumpHint: string;
}

interface FileOpenOptions {
  readonly policy: FileOpenPolicy;
  readonly texts: FileOpenTexts;
  /** 缺省按当前 webview 的平台计算。 */
  readonly alt?: string;
  readonly modifier?: string;
}

/** 正文 Markdown 文件链接端口。 */
export interface MarkdownFileOpenPort {
  /** 点击这一下如何打开；`openWith` 由目标路径是否属于选择器清单决定。 */
  action(event: FileOpenModifiers, path: string): FileOpenIntent;
  /** 悬停标题：完整路径加该入口的快捷键提示。 */
  title(cwd: string | undefined, path: string): string;
}

/**
 * 辅助 Markdown 文件链接端口：只跟随本机原件 / 只读档。
 *
 * 与正文端口同形，渲染层可以只持有一个 `action(event, path)` / `title(cwd, path)`
 * 端口；辅助入口忽略 `path`，也不按目标是否在打开方式清单里分支。事件与路径可省
 * （键盘激活按普通单击处理）。
 */
export interface AuxiliaryMarkdownFileOpenPort extends MarkdownFileOpenPort {
  action(event?: FileOpenModifiers, path?: string): FileOpenIntent;
}

/** 直接打开文件的按钮端口；`title` 接受已经解析好的展示路径。 */
export interface DirectFileOpenPort<Diff extends boolean = boolean> {
  action(event?: FileOpenModifiers): { readonly diff: Diff; readonly real?: true };
  /** `details` 是路径之后、点击提示之前的附加说明（例如文件描述）。 */
  title(displayPath: string, details?: readonly string[]): string;
}

/** 多文件补丁目标普通单击的去向：跳到对应 diff，或按原有方式直接打开。 */
export type PatchTargetAction =
  | { readonly kind: "jump" }
  | { readonly kind: "open"; readonly diff: false; readonly real?: true };

/** 多文件补丁目标端口：有对应 diff 时跳转，否则回退到直接打开。 */
export interface PatchTargetFileOpenPort {
  /**
   * @param event 点击事件携带的修饰键。
   * @param jumpable 这个目标在下方是否有对应 diff 可跳。
   */
  action(event: FileOpenModifiers | undefined, jumpable: boolean): PatchTargetAction;
  /**
   * @param displayPath 已解析好的展示路径。
   * @param jumpable 这个目标在下方是否有对应 diff 可跳。
   */
  title(displayPath: string, jumpable: boolean): string;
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

function bodyIntent(
  event: FileOpenModifiers,
  path: string,
  policy: FileOpenPolicy,
): FileOpenIntent {
  const modifier = event.ctrlKey === true || event.metaKey === true;
  const special = offersOpenChoice(path, policy.extensions);
  if (modifier) {
    if (special) return { openWith: "default" };
    return event.altKey ? REAL_FILE_INTENT : READ_FILE_INTENT;
  }
  // Alt 一律只请求 VS Code 本机原件，不再让宿主按 openWith 走记忆、询问或外部选择。
  if (event.altKey) return REAL_FILE_INTENT;
  // 清单内普通单击固定进入打开方式选择（不带 real），不跟随普通单击偏好。
  if (special) return { openWith: "choose" };
  return policy.realFileOnClick ? { openWith: "choose", real: true } : { openWith: "choose" };
}

/** 同一份策略下的五个端口：正文、辅助 Markdown、直接打开、改动入口与多文件补丁目标；只有带坐标的入口可以请求对比。 */
export interface FileOpenPorts {
  readonly body: MarkdownFileOpenPort;
  readonly auxiliary: AuxiliaryMarkdownFileOpenPort;
  readonly direct: DirectFileOpenPort<false>;
  readonly changes: DirectFileOpenPort;
  readonly patchTarget: PatchTargetFileOpenPort;
}

/**
 * 由同一份策略、词典与平台标签构造五个端口。
 *
 * React 调用点经 `useFileOpenPorts()` 取用，不各自构造；这里保持纯函数，便于测试
 * 注入平台标签并核对各入口共用同一份规则。
 */
export function fileOpenPorts({
  policy, texts, alt = altLabel(), modifier = modifierLabel(),
}: FileOpenOptions): FileOpenPorts {
  const { realFileOnClick } = policy;
  const altHints = realFileOnClick ? [] : [texts.openRealFileHint(alt)];
  const copyHint = texts.readonlyCopyHint(modifier);
  // 普通单击与 Ctrl/Cmd 同为只读时不重复提示只读；配置开启后普通单击打开本机原件，
  // 才需要说明 Ctrl/Cmd 仍可打开只读副本。查看改动 / 跳转 diff 的入口另见下方。
  const directCopyHints = realFileOnClick ? [copyHint] : [];
  const directTitle = (path: string, details: readonly string[] = []) =>
    [path, ...details, ...directCopyHints, ...altHints].join("\n");

  return {
    body: {
      action: (event, path) => bodyIntent(event, path, policy),
      title(cwd, path) {
        const display = resolvedFilePath(cwd, path);
        if (!offersOpenChoice(path, policy.extensions)) {
          return [display, ...directCopyHints, ...altHints].join("\n");
        }
        // 清单内正文链接的悬停固定列出默认程序与本机原件两档，不随普通单击偏好隐藏。
        return [
          display,
          texts.openWithDefaultHint(modifier),
          texts.openRealFileHint(alt),
        ].join("\n");
      },
    },
    auxiliary: {
      // 辅助链接忽略 Shift；按钮则把 Shift 视为显式只读。
      action(event = PLAIN_CLICK) {
        return event.altKey || (realFileOnClick && !event.ctrlKey && !event.metaKey)
          ? REAL_FILE_INTENT : READ_FILE_INTENT;
      },
      title: (cwd, path) => directTitle(resolvedFilePath(cwd, path)),
    },
    direct: {
      action(event = PLAIN_CLICK) {
        return event.altKey || (realFileOnClick && plainButtonClick(event))
          ? { diff: false, real: true } : { diff: false };
      },
      title: directTitle,
    },
    changes: {
      action(event = PLAIN_CLICK) {
        return event.altKey ? { diff: false, real: true } : { diff: plainButtonClick(event) };
      },
      title: (path, details = []) =>
        [path, ...details, copyHint, texts.openChangesHint(alt)].join("\n"),
    },
    patchTarget: {
      action(event = PLAIN_CLICK, jumpable) {
        // Alt 优先于 Ctrl/Cmd 与 Shift，与其它直接入口一致。
        if (event.altKey) return { kind: "open", diff: false, real: true };
        if (event.ctrlKey === true || event.metaKey === true || event.shiftKey === true) {
          return { kind: "open", diff: false };
        }
        if (jumpable) return { kind: "jump" };
        // 没有对应 diff（例如新增文件）：保持原直接打开行为，配置仍决定普通单击。
        return realFileOnClick
          ? { kind: "open", diff: false, real: true }
          : { kind: "open", diff: false };
      },
      title(displayPath, jumpable) {
        if (!jumpable) return directTitle(displayPath);
        return [
          displayPath,
          texts.patchTargetJumpHint,
          copyHint,
          texts.openChangesHint(alt),
        ].join("\n");
      },
    },
  };
}

/**
 * 文件链接点击意图对应的唯一发帧构造（正文 Markdown 与已发出的 `@文件` 共用）。
 *
 * `openWith` 与 `real` 按各自的轴原样带上；没有浏览器专用帧。
 */
export function fileOpenFrame(
  path: string,
  line: number | undefined,
  intent: FileOpenIntent = READ_FILE_INTENT,
): Extract<WebviewToHost, { type: "openFile" }> {
  return {
    type: "openFile",
    path,
    line,
    link: true,
    ...(intent.real ? { real: true } : {}),
    ...(intent.openWith ? { openWith: intent.openWith } : {}),
  };
}
