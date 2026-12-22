/**
 * 正文里的**文件链接**：哪些文字点得开、点了打开哪个文件。
 *
 * 两条来源**逐字对齐官方**（本扩展是 `dsh web` 的自绘前端，能力与语义必须一致）：
 *
 * 1. **markdown 链接目标**（`[看这里](src/webview/App.tsx#L12)`）——官方
 *    `dsh-client-ui-primitives` 的 `parseFileLink`：目标解码后像**本地路径**就是文件，
 *    带 `#L12` / `#L12-L40` 这种 GitHub 锚点时连行号一起给；
 * 2. **行内代码 token**（`` `App.tsx` ``）——官方 `dsh-client-ui-deliverables` 的
 *    `producedFileMentions`：只有 token 能对上**本轮写过或申报交付的文件**时可点。
 *
 * 第二条刻意不做「看起来像路径就做成链接」的猜测：正文里的 `` `2/3` ``、`` `a/b` ``
 * 这类普通代码会被猜成一堆假链接，而真正的路径本来就来自本轮的工具调用——那正是
 * 词表里有的东西。对不上（或同名文件不止一个）就保持惰性。
 *
 * 点开分三档（`fileOpenIntent`）：普通单击只读、Alt 打开可编辑真实文件、
 * Ctrl/Cmd + HTML 家族交系统浏览器（原有动作）。配了 `dshChat.openRealFileOnClick`
 * 时普通单击改走 Alt 那一档（真实文件不可达由宿主回退只读并提示），Alt 本身不变。
 * 正文入口显式传入 `policy`（包括配置关闭）：普通只读单击是 `plainRead`，发帧带
 * `plainClick` 供宿主区分；未传 `policy` 的辅助 Markdown 入口仍是 `read`，不带标记。
 * Ctrl/Cmd 下的只读档也不是普通单击，同走 `read`。文件芯片 / 改动卡片不走这一档——
 * 它们的普通单击已经是「看改动」，Alt 直接打开真实文件，其余修饰键保持原只读打开。
 *
 * 纯函数、不碰 DOM 也不引 React：断言见 `scripts/fileLinks.test.ts`。DOM 那一步
 * （把命中的行内代码换成按钮）在 `webview/markdown/render.tsx`。
 */
import { basenameWorkspacePath } from "../shared/workspacePath";
import { isBrowserOpenableFile } from "../shared/webFile";
import type { WebviewToHost } from "../shared/ipc";

/** 一个本地文件链接的目标：路径 + 可选起始行（1 基）。 */
export interface FileLinkTarget {
  /** 原文解码后的路径；相对于会话工作目录时由宿主解析。 */
  path: string;
  /** 1 基起始行；缺省表示文件开头。 */
  line?: number;
}

/** 显式文件路径先于 URL 解释，包含 UNC 与盘符路径。 */
export function isExplicitFilePath(value: string): boolean {
  return /^(?:[\\/]|\.{1,2}[\\/]|[a-z]:[\\/])/i.test(value);
}

/**
 * 正文链接目标：支持行片段、行范围与行列后缀；无效定位只取消选行。
 * 文件名中的问号、井号和数字冒号后缀须百分号编码。
 */
export function parseFileLink(value: string): FileLinkTarget | undefined {
  const hash = value.indexOf("#");
  const destination = hash < 0 ? value : value.slice(0, hash);
  if (destination.includes("?")) return undefined;
  let path: string;
  try { path = decodeURIComponent(destination); } catch { return undefined; }
  if (path.length === 0 || /[\u0000-\u001f\u007f]/u.test(path)) return undefined;
  const suffix = hash < 0 ? /:(\d+)(?::\d+|-(\d+))?$/.exec(destination) : null;
  if (suffix !== null) path = path.slice(0, -suffix[0].length);
  if (path.length === 0) return undefined;
  // 先剥离原文的定位后缀，避免把 README.md:12 误当协议；编码过的冒号仍是文件名。
  if (!isExplicitFilePath(path) && URL.canParse(path)) return undefined;
  const match = suffix ?? (hash < 0 ? null : /^L(\d+)(?:-L(\d+))?$/.exec(value.slice(hash + 1)));
  if (match === null) return { path };
  const line = Number(match[1]);
  const end = match[2] === undefined ? line : Number(match[2]);
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(end) || line < 1 || end < line) return { path };
  return { path, line };
}

/**
 * 路径的最后一段（官方 `basename`：只按分隔符切，不做别的归一化）。
 *
 * 判据与宿主共用 `shared/workspacePath`，两边的「唯一 basename 匹配」不能各写一份。
 */
export function basename(path: string): string {
  return basenameWorkspacePath(path);
}

/**
 * 一份产物操作的两个拼写：记录目标与（发生覆盖时的）参数别名。
 *
 * 与 `MessageView.produced` 的条目同构；别名答案只在**唯一**指向一个目标时才采用。
 */
export interface FileMentionOperation {
  readonly path: string;
  readonly argumentPath?: string;
}

/**
 * 官方 `producedFileMentions.resolve` 的集合唯一匹配。
 *
 * 三路证据并入**同一个集合**，最后只有一个目标才算命中：
 * 1. 本轮 produced / presented 路径里的精确匹配；
 * 2. 这些路径里的唯一 basename 匹配；
 * 3. 成功变更操作里 `argumentPath` 与 token 精确相等的记录目标。
 *
 * 不是「先匹配到的优先」，也不跨轮次借别名：同一别名对应两个目标时保持不可点击。
 */
export function resolveFileMention(
  paths: readonly string[],
  operations: readonly FileMentionOperation[],
  token: string,
): string | undefined {
  if (!token) return undefined;
  const matches = new Set<string>();
  for (const path of paths) {
    if (path === token || basename(path) === token) matches.add(path);
  }
  for (const operation of operations) {
    if (operation.argumentPath === token) matches.add(operation.path);
  }
  return matches.size === 1 ? matches.values().next().value : undefined;
}

/**
 * 外链目标：交给系统浏览器的那些 scheme（官方 `sanitizeUrl` 的三档）。
 *
 * 白名单而不是黑名单：模型输出不可信，多认一个 scheme 就等于多开一条宿主动作。
 *
 * @param value markdown 链接目标。
 * @returns 可打开的绝对地址；不是这三档时 undefined。
 */
export function externalLinkUrl(value: string): string | undefined {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:" ? value : undefined;
  } catch {
    // 相对地址（`./doc`）在这里就失败——那是文件链接那条路的事
    return undefined;
  }
}

/**
 * 文件类链接这一下点击要做什么。
 *
 * - `read`：只读虚拟资源且不带普通单击标记（Ctrl/Cmd 下的只读档、草稿引用，
 *   以及未传 `policy` 的非正文 Markdown）；
 * - `plainRead`：正文文件链接的普通只读单击（忽略 Shift）；`openFile` 帧带
 *   `plainClick: true`，供宿主识别可提供打开方式选择的正文入口；
 * - `real`：按住 Alt，在本机打开可编辑的真实文件（见宿主 `controller.openFile`
 *   的 `real` 分支；远端 / WSL / 容器会回退只读并提示）；
 * - `browser`：按住 Ctrl/Cmd 且目标是浏览器能直接打开的本地 web 文件，交给 Host
 *   原生打开（原有动作）。
 *
 * `plainRead` 只由正文入口显式传入 `policy` 的普通只读档产生：配置关闭与未传
 * `policy` 是两回事，后者（工具详情、轨迹、计划等辅助 Markdown）不能借普通只读
 * 单击拿到打开方式选择。
 */
export type FileOpenIntent = "read" | "plainRead" | "real" | "browser";

/**
 * 文件链接的单击策略（`dshChat.openRealFileOnClick`）。
 *
 * 默认单击只读、Alt 真实文件；开关打开后单击直接走真实文件那一档。之所以做成
 * **一个策略对象**而不是让每个入口各读一次配置：点击判据与悬停说明必须同步——
 * 单击已经是真实文件时，悬停里「按住 Alt 打开真实文件」那一行就是多余的
 * （动作仍保留，见 {@link showsAltFileHint}）。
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

/** 普通单击是否走真实文件那一档。 */
export function plainClickOpensRealFile(policy: FileOpenPolicy = DEFAULT_FILE_OPEN_POLICY): boolean {
  return policy.realFileOnClick;
}

/**
 * 悬停是否还要给「按住 Alt 打开真实文件」提示。
 *
 * 单击已经是真实文件时不再给（用户 2026-11-26 口径）；Alt 的行为本身仍保留，
 * 只是不必再提示。
 */
export function showsAltFileHint(policy: FileOpenPolicy = DEFAULT_FILE_OPEN_POLICY): boolean {
  return !policy.realFileOnClick;
}

/** 按住 Alt：打开真实文件这一档（与单击策略无关，始终成立）。 */
export function realFileRequested(event: { readonly altKey: boolean }): boolean {
  return event.altKey;
}

/**
 * 这一下点击要不要把本地 web 文件交给系统浏览器。
 *
 * 三处入口（正文锚点、行内代码链接、用户消息里的 `@` 引用）共用这一条判据，
 * 语义才不会各走各的：**只有按住 Ctrl/Cmd、且目标是浏览器能直接打开的本地 web
 * 文件**才换路（原有动作）。Alt 被真实文件档占用，不参与浏览器分流；普通文件
 * 按住 Ctrl/Cmd 仍是只读预览。文件芯片 / 改动卡片不在此列：那里 Alt 表示
 * “打开真实文件”，Ctrl/Cmd 等其它修饰键仍是原来的“直接打开只读文件、不要 diff”。
 * 文件链接单击档（`openRealFileOnClick`）也不影响这里：它只改普通单击的档位
 * （Alt 始终是真实文件），Ctrl/Cmd 的浏览器分流照旧。
 *
 * @param event 只读键盘修饰键的鼠标事件。
 * @param path 链接目标里的本地路径。
 */
export function browserOpenRequested(
  event: { readonly ctrlKey: boolean; readonly metaKey: boolean },
  path: string,
): boolean {
  return (event.ctrlKey || event.metaKey) && isBrowserOpenableFile(path);
}

/**
 * 文件链接点击意图的唯一判据（正文锚点、行内代码、已发出的 `@文件` 共用）。
 *
 * 优先序：
 * 1. 按住 Alt → `real`；
 * 2. 配置打开且**没有**按 Ctrl/Cmd → `real`（普通单击复刻 Alt 链路，含行号、
 *    真实文件校验与失败回退提示）；
 * 3. 按住 Ctrl/Cmd 且目标是浏览器可打开的文件 → `browser`；
 * 4. 显式传入 `policy`、没有按 Ctrl/Cmd 且求值为 `read` → `plainRead`；
 * 5. 其余 → `read`。
 *
 * Alt 优先于 Ctrl/Cmd：同时按住两键时按真实文件处理。单击档刻意不越过 Ctrl/Cmd：
 * 那是用户显式按住的另一条修饰键动作，HTML 的浏览器入口不该被配置项抢走。
 * Shift 不参与判据：它跟随普通单击（配置关闭时也是 `plainRead`，配置打开时走
 * `real`；与 Ctrl/Cmd 同按时仍按 Ctrl/Cmd 的原档）。`policy` 未传表示不参与正文
 * 普通单击：即使配置缺省为关闭也返回不带标记的 `read`；`fileOpenPolicy(false)`
 * 或 `fileOpenPolicy(undefined)` 传进来时则仍是显式的正文策略。
 * 文件芯片 / 改动卡片的“Alt 真实文件、其余修饰键只读直接打开”不走这里，它们自己判。
 */
export function fileOpenIntent(
  event: {
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
  },
  path: string,
  policy?: FileOpenPolicy,
): FileOpenIntent {
  if (realFileRequested(event)) return "real";
  const modifier = event.ctrlKey || event.metaKey;
  if (plainClickOpensRealFile(policy) && !modifier) return "real";
  if (browserOpenRequested(event, path)) return "browser";
  return policy !== undefined && !modifier ? "plainRead" : "read";
}

/**
 * 文件链接点击意图对应的唯一发帧构造（正文 Markdown 与已发出的 `@文件` 共用）。
 *
 * `plainClick` 只从 `plainRead` 产生，入口不需要各自记标记；浏览器档与只读 / 真实
 * 文件帧的互斥也在这一处收口。
 */
export function fileOpenFrame(
  path: string,
  line: number | undefined,
  intent: FileOpenIntent,
): Extract<WebviewToHost, { type: "openFile" | "openFileInBrowser" }> {
  if (intent === "browser") return { type: "openFileInBrowser", path };
  return {
    type: "openFile",
    path,
    line,
    link: true,
    ...(intent === "real" ? { real: true } : {}),
    ...(intent === "plainRead" ? { plainClick: true } : {}),
  };
}

/**
 * 正文里文件链接词表的载体：**渲染与点击共用一份**（一条交互链路一个端口对象）。
 *
 * `paths` 为空时行内代码保持惰性，但 markdown 链接照旧可点——后者自带完整路径，
 * 不需要词表。
 *
 * **流式期间也生效**（用户 2026-09-26 报「生成中点了没反应」后的口径，刻意偏离官方
 * `renderAnchor` 的 streaming 分支——官方在流式期间不解析文件链接）：生成中点开
 * 已经写出的文件恰恰是高频动作。两条路在流式期间都不引入新的猜测——markdown
 * 链接要等目标在语法上写完整才会渲染成锚点；行内代码仍只认**词表里已有**的文件，
 * 词表随轮次增长，匹配永远是肯定证据。
 */
export interface FileLinkPort {
  /** 本轮写过或申报交付的文件（行内代码只有能对上它们时才可点）。 */
  readonly paths: readonly string[];
  /**
   * 行内代码 token → 唯一目标（官方 `producedFileMentions.resolve`）。
   *
   * 悬停与点击必须共用它的结果，不能各自按路径 / 别名重新推导：否则同一个 token
   * 可能悬停显示一个文件、点开另一个。
   */
  resolve(token: string): string | undefined;
}

/**
 * 组装一份词表：produced 操作（保留参数别名）+ 交付路径。
 *
 * `paths` 是展示与精确 / basename 匹配用的去重路径（保持遇见顺序）；别名匹配另走
 * `operations`，所以同一 canonical 多次不同参数写法的记录不会被展示去重吞掉。
 *
 * @param produced 本轮产物操作（对象带 path/argumentPath，或旧的裸路径字符串）。
 * @param presented `present` 申报的交付路径（同样进入匹配集合）。
 */
export function fileLinkPort(
  produced: readonly (string | FileMentionOperation | undefined)[] = [],
  presented: readonly string[] = [],
): FileLinkPort {
  const unique: string[] = [];
  const operations: FileMentionOperation[] = [];
  for (const entry of produced) {
    if (entry === undefined) continue;
    const path = typeof entry === "string" ? entry : entry.path;
    if (!path) continue;
    if (!unique.includes(path)) unique.push(path);
    if (typeof entry !== "string" && entry.argumentPath !== undefined) {
      operations.push({ path: entry.path, argumentPath: entry.argumentPath });
    }
  }
  for (const path of presented) {
    if (path && !unique.includes(path)) unique.push(path);
  }
  return {
    paths: unique,
    resolve: (token) => resolveFileMention(unique, operations, token),
  };
}
