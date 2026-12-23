/**
 * 文件打开入口的统一控制模块：每个入口拿到一个端口对象，点击动作与悬停标题由同一份
 * 单击策略、同一组判据一起产出。
 *
 * 端口按交互形态分为四类：
 * - 正文 Markdown（锚点、行内代码、已发出的 `@文件`）：两轴意图，含打开方式选择与
 *   系统默认程序；悬停按最终目标类型说明这些档位。
 * - 辅助 Markdown（工具详情、计划、轨迹）：只跟随真实 / 只读档，不发送 `openWith`；
 *   Shift 不改变结果。
 * - 直接打开文件的按钮（工具行摘要、工具文件列表、补丁文件卡、无坐标文件芯片）：
 *   只跟随真实 / 只读档，不发送 `openWith`；Ctrl/Cmd/Shift 是显式只读。
 * - 带本轮改动坐标的入口（带坐标文件芯片、改动卡片）：普通单击看 diff，Alt 真实，
 *   其余修饰键只读；不跟随单击配置。
 *
 * `dshChat.openRealFileOnClick` 开启后，受它控制的入口普通单击请求真实文件，悬停
 * 同时省掉「按住 Alt 打开真实文件」的提示；关闭时普通单击只读，悬停保留该提示。
 * 调用点只使用端口的 `action` 与 `title`，不自行判断配置或拼装点击提示。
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
 * - `real`：在 VS Code 中打开可编辑的真实文件（缺省 = 只读虚拟资源）；
 * - `openWith`：向宿主请求打开方式选择（`"choose"`），或直接用系统默认程序打开
 *   （`"default"`）。直接打开入口与改动入口不发送这一轴。
 */
export interface FileOpenIntent {
  readonly real?: true;
  readonly openWith?: OpenWith;
}

/** 只读虚拟资源（正文以外的入口与草稿）。 */
export const READ_FILE_INTENT: FileOpenIntent = Object.freeze({});
/** 请求 VS Code 打开可编辑的真实文件。 */
export const REAL_FILE_INTENT: FileOpenIntent = Object.freeze({ real: true } as const);

/** 一次点击产生的完整帧字段：意图加上是否进入改动对比。 */
export interface FileOpenAction extends FileOpenIntent {
  readonly diff?: boolean;
}

/**
 * 文件打开入口的单击策略（`dshChat.openRealFileOnClick`）。
 *
 * 默认单击只读、Alt 真实文件；开启后普通单击直接走真实文件那一档。策略同时决定
 * 悬停是否保留 Alt 提示：普通单击已经是真实文件时省掉该提示（Alt 动作仍保留）。
 * 只决定 VS Code 档打开真实文件还是只读副本，不改变是否进入打开方式选择器、是否用
 * 系统默认程序打开，也不改变普通单击看改动 / 开合节点 / 展开目录的入口。
 */
export interface FileOpenPolicy {
  /** 单击（无修饰键）直接打开可编辑的真实文件。 */
  readonly realFileOnClick: boolean;
}

/** 缺省策略：单击只读副本。 */
export const DEFAULT_FILE_OPEN_POLICY: FileOpenPolicy = Object.freeze({ realFileOnClick: false });

/** 宿主下发的布尔（缺省 / 坏值一律当关闭）。 */
export function fileOpenPolicy(realFileOnClick: boolean | undefined): FileOpenPolicy {
  return realFileOnClick === true ? { realFileOnClick: true } : DEFAULT_FILE_OPEN_POLICY;
}

/** 入口端口需要的悬停文案；完整词典结构兼容此形状。 */
export interface FileOpenTexts {
  /** 非清单文件：Alt 打开可编辑的真实文件。 */
  readonly openRealFileHint: (alt: string) => string;
  /** 清单内文件正文入口：普通单击与 Alt 单击弹出打开方式选择。 */
  readonly openWithChoiceHint: string;
  /** 清单内文件正文入口：Ctrl/Cmd 直接用系统默认程序打开真实文件。 */
  readonly openWithDefaultHint: (modifier: string) => string;
  /** 清单内文件正文入口且设置关闭：Alt 让 VS Code 档打开真实文件。 */
  readonly openWithAltRealHint: (alt: string) => string;
  /** 清单内文件正文入口且设置打开：VS Code 档打开真实文件。 */
  readonly openWithSettingRealHint: string;
  /** 按住 Ctrl/Cmd 单击打开只读副本。 */
  readonly readonlyCopyHint: (modifier: string) => string;
  /** 工具入口：按住 Alt 单击打开可编辑的真实文件。 */
  readonly toolOpenFileHint: (alt: string) => string;
  /** 改动入口：按住 Alt 打开可编辑的真实文件。 */
  readonly openChangesHint: (alt: string) => string;
}

/** 平台修饰键标签；缺省按当前 webview 的平台计算。 */
export interface FileOpenLabels {
  readonly alt?: string;
  readonly modifier?: string;
}

/** 正文 Markdown 文件链接端口。 */
export interface MarkdownFileOpenPort {
  /** 点击这一下如何打开；`openWith` 由目标路径是否属于选择器清单决定。 */
  action(event: FileOpenModifiers, path: string): FileOpenAction;
  /** 完整路径 + 打开方式选择、Ctrl/Cmd 默认程序与 VS Code 档的提示。 */
  title(cwd: string | undefined, path: string): string;
}

/** 辅助 Markdown 文件链接端口：只跟随真实 / 只读档。 */
export interface AuxiliaryMarkdownFileOpenPort {
  action(event?: FileOpenModifiers): FileOpenAction;
  title(cwd: string | undefined, path: string): string;
}

/** 直接打开文件的按钮端口；`title` 接受已经解析好的展示路径。 */
export interface DirectFileOpenPort {
  action(event?: FileOpenModifiers): FileOpenAction;
  /** `details` 是路径之后、点击提示之前的附加说明（例如文件描述）。 */
  title(displayPath: string, details?: readonly string[]): string;
}

const PLAIN_CLICK: FileOpenModifiers = Object.freeze({
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
});

function showsAltHint(policy: FileOpenPolicy): boolean {
  return !policy.realFileOnClick;
}

function hasAnyModifier(event: FileOpenModifiers): boolean {
  return event.altKey || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true;
}

function buttonRealRequested(event: FileOpenModifiers, policy: FileOpenPolicy): boolean {
  if (event.altKey) return true;
  if (!policy.realFileOnClick) return false;
  return event.ctrlKey !== true && event.metaKey !== true && event.shiftKey !== true;
}

function bodyIntent(
  event: FileOpenModifiers,
  path: string,
  policy: FileOpenPolicy,
): FileOpenIntent {
  const modifier = event.ctrlKey === true || event.metaKey === true;
  if (modifier) {
    if (offersOpenChoice(path)) return { openWith: "default" };
    return event.altKey ? REAL_FILE_INTENT : READ_FILE_INTENT;
  }
  if (policy.realFileOnClick || event.altKey) return { openWith: "choose", real: true };
  return { openWith: "choose" };
}

function auxiliaryIntent(event: FileOpenModifiers, policy: FileOpenPolicy): FileOpenIntent {
  if (event.altKey) return REAL_FILE_INTENT;
  if (!policy.realFileOnClick) return READ_FILE_INTENT;
  return event.ctrlKey === true || event.metaKey === true ? READ_FILE_INTENT : REAL_FILE_INTENT;
}

function bodyTitle(
  cwd: string | undefined,
  path: string,
  texts: FileOpenTexts,
  policy: FileOpenPolicy,
  alt: string,
  modifier: string,
): string {
  const lines = [resolvedFilePath(cwd, path)];
  if (offersOpenChoice(path)) {
    lines.push(texts.openWithChoiceHint);
    lines.push(texts.openWithDefaultHint(modifier));
    lines.push(
      showsAltHint(policy)
        ? texts.openWithAltRealHint(alt)
        : texts.openWithSettingRealHint,
    );
    return lines.join("\n");
  }
  if (showsAltHint(policy)) lines.push(texts.openRealFileHint(alt));
  return lines.join("\n");
}

function auxiliaryTitle(
  cwd: string | undefined,
  path: string,
  texts: FileOpenTexts,
  policy: FileOpenPolicy,
  alt: string,
): string {
  const lines = [resolvedFilePath(cwd, path)];
  if (showsAltHint(policy)) lines.push(texts.openRealFileHint(alt));
  return lines.join("\n");
}

/**
 * 正文文件链接端口（正文锚点、行内代码、已发出的 `@文件`）。
 *
 * 未按 Ctrl/Cmd 时统一发 `openWith: "choose"`，由宿主按最终目标判定是否弹选择器；
 * `real` = 配置开启 || Alt。按 Ctrl/Cmd 时，命中选择器清单发 `openWith: "default"`
 * （含与 Alt 同按），清单外只读、Ctrl/Cmd+Alt 仍按 Alt 请求真实文件。Shift 不改变
 * 结果。悬停标题与同一份策略同步说明选择器、系统默认程序与 VS Code 档。
 */
export function markdownFileOpenPort(
  options: { readonly policy: FileOpenPolicy; readonly texts: FileOpenTexts } & FileOpenLabels,
): MarkdownFileOpenPort {
  const alt = options.alt ?? altLabel();
  const modifier = options.modifier ?? modifierLabel();
  return {
    action(event, path) {
      return bodyIntent(event, path, options.policy);
    },
    title(cwd, path) {
      return bodyTitle(cwd, path, options.texts, options.policy, alt, modifier);
    },
  };
}

/**
 * 辅助 Markdown 文件链接端口（工具详情、计划、轨迹）。
 *
 * 只应用 `realFileOnClick`：Alt 始终请求真实文件，Ctrl/Cmd 始终只读，Shift 不改变
 * 结果；不发送 `openWith`。悬停只给完整路径，配置关闭时补 Alt 提示，配置开启后省掉。
 */
export function auxiliaryMarkdownFileOpenPort(
  options: { readonly policy: FileOpenPolicy; readonly texts: FileOpenTexts } & FileOpenLabels,
): AuxiliaryMarkdownFileOpenPort {
  const alt = options.alt ?? altLabel();
  return {
    action(event = PLAIN_CLICK) {
      return auxiliaryIntent(event, options.policy);
    },
    title(cwd, path) {
      return auxiliaryTitle(cwd, path, options.texts, options.policy, alt);
    },
  };
}

/** 直接打开按钮的点击形态与悬停提示组成。 */
export interface DirectFileOpenPresentation {
  /** 普通单击是否带 `diff: true`（任何修饰键都改为直接打开）。 */
  readonly diff: "onPlainClick" | "never";
  /** 是否在悬停里说明 Ctrl/Cmd 打开只读副本。 */
  readonly readonlyCopy: boolean;
  /** 悬停里的 Alt 提示种类；`"none"` 不提示 Alt。 */
  readonly altHint: "real" | "tool" | "changes" | "none";
}

/**
 * 直接打开文件的按钮端口（工具行摘要、工具文件列表、补丁文件卡、无坐标文件芯片）。
 *
 * 配置开启后无 Ctrl/Cmd/Shift 的普通单击请求真实文件；Alt 始终真实，Ctrl/Cmd/Shift
 * 始终只读。不发送 `openWith`。悬停由同一份策略决定是否显示 Alt 提示，Ctrl/Cmd 只读
 * 提示由入口的展示形态决定。`action` 缺省事件表示键盘激活，等同普通单击。
 */
export function directFileOpenPort(
  options: {
    readonly policy: FileOpenPolicy;
    readonly texts: FileOpenTexts;
    readonly presentation: DirectFileOpenPresentation;
  } & FileOpenLabels,
): DirectFileOpenPort {
  const alt = options.alt ?? altLabel();
  const modifier = options.modifier ?? modifierLabel();
  const { diff, readonlyCopy, altHint } = options.presentation;
  return {
    action(event = PLAIN_CLICK) {
      const real = buttonRealRequested(event, options.policy);
      return {
        diff: diff === "onPlainClick" && !hasAnyModifier(event),
        ...(real ? { real: true } : {}),
      };
    },
    title(displayPath, details = []) {
      const lines = [displayPath, ...details];
      if (readonlyCopy) lines.push(options.texts.readonlyCopyHint(modifier));
      if (showsAltHint(options.policy)) {
        if (altHint === "real") lines.push(options.texts.openRealFileHint(alt));
        else if (altHint === "tool") lines.push(options.texts.toolOpenFileHint(alt));
        else if (altHint === "changes") lines.push(options.texts.openChangesHint(alt));
      }
      return lines.join("\n");
    },
  };
}

/**
 * 带本轮改动坐标的入口端口（带坐标文件芯片、改动卡片）。
 *
 * 不读取单击配置：普通单击看本轮改动，Alt 打开真实文件，Ctrl/Cmd/Shift 直接打开
 * 只读副本。悬停固定给出完整路径、只读副本与 Alt 真实文件提示。
 */
export function changesFileOpenPort(
  options: { readonly texts: FileOpenTexts } & FileOpenLabels,
): DirectFileOpenPort {
  const alt = options.alt ?? altLabel();
  const modifier = options.modifier ?? modifierLabel();
  return {
    action(event = PLAIN_CLICK) {
      if (event.altKey) return { diff: false, real: true };
      return { diff: !hasAnyModifier(event) };
    },
    title(displayPath, details = []) {
      return [
        displayPath,
        ...details,
        options.texts.readonlyCopyHint(modifier),
        options.texts.openChangesHint(alt),
      ].join("\n");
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
