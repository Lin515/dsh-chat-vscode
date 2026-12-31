import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import { post } from "../bridge";
import { useReasoningTranslation } from "../reasoningTranslation";
import { useCommandLinks } from "../commandLinks";
import { consumeEscape } from "../escapeOwner";
import type {
  ApprovalView,
  ChangedFileView,
  CommandRunView,
  ConversationMark,
  DiffLayout,
  FileChangeKind,
  InjectedSourceView,
  InjectedView,
  QuestionItemView,
  QuestionView,
  ToolCallView,
  TurnStatsView,
} from "../../shared/chat";
import { classifyTool, toolTitleKey } from "../../shared/toolMeta";
import { completeToolArgs } from "../../shared/toolCard";
import { isCompleteJsonObject } from "../../shared/toolPath";
import { skillInstructions } from "../../shared/skill";
import { isInspectJsonOutput, workflowScriptOf } from "../../shared/toolSource";
import { MAX_CATALOG_ENTRIES } from "../../shared/injectedSource";
import {
  formatDuration,
  Popover,
  Row,
  type RowDetailAction,
  type RowModifierAction,
  useElapsed,
  useSelectionFreeze,
  useStickyBody,
} from "./primitives";
import {
  canSubmit,
  isAnswered,
  questionMode,
  questionReplyText,
} from "../questionFlow";
import { customAnswerSize } from "../questionInput";
import { useUiScale } from "../uiScale";
import {
  clearQuestionDraft,
  questionDraftKey,
  readQuestionDraft,
  writeQuestionDraft,
} from "../questionDraft";
import { planReviewAnswer, planReviewOf, type PlanReviewView } from "../planReview";
import { DiffView } from "./Diff";
import { WriteBody } from "./WriteBody";
import { WritePreviewReader } from "../writePreview";
import { languageForPath } from "../markdown/highlight";
import { CodeBlock } from "./CodeBlock";
import { CodeText } from "./HighlightedText";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import { ImageGallery } from "./Images";
import { ToolCardBody } from "./ToolCards";
import { TodoChanges, todoChangesSummary } from "./TodoChanges";
import { ImageToolCard, PatchTargets, PresentBody } from "./ToolFileViews";
import { ToolDetails, detailsHeading } from "./ToolDetails";
import { ExtraToolBody, extraHeading } from "./ExtraTools";
import { IoSection, ToolSection } from "./ToolLayout";
import { extraExpandable } from "../../shared/extraTools";
import { fill, useLocale, useTexts, resolveText } from "../texts";
import { pickLocalizedText } from "../../shared/localizedText";
import { resolvedFilePath } from "../linkHovers";
import { useFileOpenPorts } from "../fileOpenPolicyContext";
import { fileOpenFrame } from "../fileOpenPort";
import { usePatchDiffPort } from "../patchDiffJump";
import { altLabel } from "../modifierLabel";
import { basenameChangePath, changeIndexForPath, resolveChangePath } from "../../shared/changesSummary";
import { basenameWorkspacePath } from "../../shared/workspacePath";
import type { NodeOpenPort } from "../nodeOpen";
import {
  IconAlert,
  IconChevronDown,
  IconClock,
  IconClose,
  IconDsh,
  IconExternal,
  IconFile,
  IconPencil,
  IconPlug,
  IconQuestion,
  IconSlash,
  IconTrajectory,
  toolRowIcon,
} from "../icons";

type CompleteJsonValue = { ok: true; value: unknown } | { ok: false };

/** 完整 JSON 值（对象 / 数组 / 标量）才解析；半截参数不做全文 JSON.parse。 */
function completeJsonValue(raw: string): CompleteJsonValue {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false };
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (first === "{") {
    const args = completeToolArgs(raw);
    return args ? { ok: true, value: args } : { ok: false };
  }
  if (first === "[") {
    if (last !== "]") return { ok: false };
  } else if (first === '"') {
    if (last !== '"') return { ok: false };
  } else if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(trimmed)) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

/**
 * 工具名 → 图标与标题。
 *
 * 分类走**官方的精确名表**（`shared/toolMeta`），不再用子串启发：
 * `includes("web")` 会把任何名字里带 web 的自定义工具误判成网页工具。
 * 变体决定图标，`TOOL_TITLE_KEYS` 里列出的工具用自己的标题（`pwsh`→「Pwsh」、
 * `read_image`→「读取图片」），与官方 `toolRowModel` 的 titleKey 选择一致。
 */
function useDescribeTool(): (name: string) => { icon: JSX.Element; iconClass: string; verb: string } {
  const texts = useTexts();
  return (name: string) => {
    const variant = classifyTool(name);
    const titleKey = toolTitleKey(name);
    // 工具自有标题优先（官方 TOOL_TITLE_KEYS → VARIANT_TITLE_KEYS 的回退顺序）
    const verb = titleKey
      ? (texts as unknown as Record<string, string>)[titleKey] ?? name
      : variant === "search"
        ? texts.toolSearch
        : variant === "read"
          ? texts.toolRead
          : variant === "bash"
            ? texts.toolRun
            : variant === "write"
              ? texts.toolWrite
              : variant === "edit"
                ? texts.toolEdit
                : variant === "code"
                  ? texts.toolCode
                  : name || texts.toolGeneric;
    // 行首图形统一走官方 SVG（`toolRowIcon`，16px 视窗、1px 描边）。
    const icon = toolRowIcon(name);
    // 变体 → 专属节点色（.node-*，tokens.css 的 --node-*）：完成态静态彩色，
    // 运行中由 .icon-glow 以同色呼吸发光
    return { icon, iconClass: toolIconClass(name, variant), verb };
  };
}

/** 原有 12 项（加 read_image）：沿用各自变体的节点色。 */
const EXISTING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "bash",
  "pwsh",
  "read",
  "read_image",
  "write",
  "edit",
  "grep",
  "glob",
  "web_search",
  "web_fetch",
  "run_code",
  "skill",
  "ask_user_question",
]);

/**
 * 节点色：原有 12 项沿用各自的变体色；新接入的 43 项里，文件 / 编辑 / 代码族
 * 跟同族保持同色，其余 Details / 待办 / 交付 / 时间线用中性色（官方工具图标本身
 * 是单色，`.node-detail` 取主题的次要文字色，亮暗主题都可读）。
 */
function toolIconClass(name: string, variant: ReturnType<typeof classifyTool>): string {
  if (name === "apply_patch") return "node-edit";
  if (name === "cua_run_code") return "node-code";
  if (name.startsWith("document_") || name.startsWith("office_")) return "node-read";
  return EXISTING_TOOL_NAMES.has(name) ? `node-${variant}` : "node-detail";
}

/**
 * 按住 Ctrl/Cmd 单击这一行要打开什么：可打开的文件路径，读取节点再带上起始行。
 *
 * - 技能节点只用服务端 `skills/list` 给的 `SKILL.md` 路径（`skillPath`），
 *   没有就是 undefined——绝不按技能名拼本机路径；
 * - 其它节点用 `tool.filePath`（路径为 `undefined` 时同样没有打开目标）；
 * - 只有读取节点在本次读取带了行号区间（`tool.readLines`，1 基）时才带上
 *   `line: start`。编辑节点的调用与结果里都没有行号，**不猜**行号：只打开文件。
 */
export function modifierTargetOf(
  tool: ToolCallView,
  skillPath?: string,
): { path: string; line?: number } | undefined {
  if (tool.name === "skill") {
    return skillPath ? { path: skillPath } : undefined;
  }
  if (tool.extra?.kind === "office") {
    return tool.extra.filePath ? { path: tool.extra.filePath } : undefined;
  }
  if (!tool.filePath) return undefined;
  const line =
    classifyTool(tool.name) === "read" && tool.readLines ? tool.readLines.start : undefined;
  return line === undefined ? { path: tool.filePath } : { path: tool.filePath, line };
}

export function ToolRow({
  tool,
  diffLayout,
  patchRoot,
  node,
  forceOpen = false,
  skillPath,
  onInspectCall,
}: {
  tool: ToolCallView;
  diffLayout?: DiffLayout;
  /**
   * 该轮改动清单记录的解析根（`Message` 的 `changesTurnRoot`；旧 Host 清单缺 `cwd`
   * 时回退会话创建目录）。只用于把 `apply_patch` 相对目标对到历史 hunk 路径；缺省
   * 时只用整行目标的精确与唯一后缀证据，不读最新 `workingDirectory`。
   */
  patchRoot?: string;
  /**
   * 强制展开且不能收起（官方「完全展开」档的程序调用行：`run_code`、`cua_run_code`）。
   * 只影响显示，不改写节点自己的开合状态；离开该档后恢复用户原来的选择。
   */
  forceOpen?: boolean;
  /**
   * 技能节点的 `SKILL.md` 路径，来自服务端 `skills/list` 的 `path`（当前会话的
   * 命令目录）。缺席 = 服务端没给路径（或目录还没到）：不挂 Ctrl/Cmd 单击动作，
   * 也不按名字拼本机路径。
   */
  skillPath?: string;
  /**
   * 展开态与展开意图（由 `Message` 持有，见 `../nodeOpen.ts`）：**不在行里自持**，
   * 否则过程折叠把这一段卸载后状态就丢了。
   */
  node: NodeOpenPort;
  /**
   * 「在轨迹里查看这次调用」（官方 `inspectCall`）。
   *
   * 缺席 = 不渲染那颗按钮——宿主没接这条链路时（例如界面嵌在别处）宁可没有，
   * 也不要给一颗点了没反应的按钮。
   */
  onInspectCall?: (callId: string) => void;
}) {
  // 工具调用默认收起（不自动展开），用户手动开合优先；完全展开档的程序调用行强制展开。
  const open = forceOpen || (node.open ?? false);
  const describeTool = useDescribeTool();
  const texts = useTexts();
  const { body: fileOpen } = useFileOpenPorts();
  const altKeyLabel = altLabel();
  const { icon: defaultIcon, iconClass, verb } = describeTool(tool.name);
  const outputRef = useRef<HTMLDivElement>(null);
  const running = tool.status === "running" || tool.status === "pending";
  const stopped = tool.status === "stopped";
  // 运行中：每秒跳一次的实时耗时（协议没有工具进度事件，这是「还在跑」的唯一活证据）
  const elapsed = useElapsed(tool.startedAt ?? tool.endedAt, running);
  const { extra, details } = tool;
  const extraHead = extra && extraHeading(tool, texts, open);
  const icon = extraHead?.icon ?? defaultIcon;
  // 不能直接把 detail 当程序标题：缺 description 时通用摘要可能是源码首行。
  const programTitle = useMemo(() => {
    if (tool.name !== "run_code") return undefined;
    const description = completeToolArgs(tool.input ?? "")?.description;
    return typeof description === "string" ? description.split(/\r?\n/, 1)[0].trim() : undefined;
  }, [tool.name, tool.input]);
  const heading = extraHead ?? detailsHeading(tool, texts, open) ?? (programTitle ? { title: programTitle, detail: undefined } : undefined);
  const specialized = Boolean(extra || details);
  // 编辑类工具：结构化 diff（结果里的 hunk，或结果未回时参数推导的预览）
  const diff = useMemo(
    () => (specialized ? undefined : tool.diff?.filter((hunk) => hunk.lines.length > 0)),
    [specialized, tool.diff],
  );
  const hasDiff = Boolean(diff?.length);
  const patchDiff = usePatchDiffPort(diff, tool.fileTargets, patchRoot);
  const writeReader = useRef<WritePreviewReader | null>(null);
  writeReader.current ??= new WritePreviewReader();
  const writePreview = writeReader.current.update(tool.id, tool.name, tool.input);
  // workflow 的脚本字段：真实现行 schema 是 `script`，旧包 `code` 兜底。只在参数
  // 是**完整 JSON** 时取；半截参数保持原样（参数原文仍由下面的 inputText 透出）。
  const workflow = useMemo(() => {
    if (tool.name !== "workflow") return undefined;
    if (!isCompleteJsonObject(tool.input ?? "")) return undefined;
    return workflowScriptOf(tool.name, tool.input ?? "");
  }, [tool.name, tool.input]);
  const workflowScript = workflow?.code;
  // 只认精确 write；原始参数仍在视图模型里，轨迹与其它工具不变。
  const showWriteBody = tool.name === "write" && (writePreview !== undefined || hasDiff);
  /**
   * 工具卡（官方 `ToolRow` 的 card 槽位）：读取 / 搜索 / 终端 / 网页。
   *
   * **有卡片就不再渲染 IN/OUT**——官方同一条规则（`card !== null` 时 `bodyText` 为
   * null），参数 JSON 因此不会出现在展开区（用户 2026-09-16 口径）。
   * 运行中仍用本扩展自己的「运行中 + 实时耗时 + 完整命令」那一段：官方在跑的时候
   * 只有命令，而长任务里那个计时是「还活着」的唯一证据。
   *
   * `run_code` 的代码卡**不在**这条规则里：官方对 code 变体把正文（代码）交给
   * CodeBlock、同时保留 OUT 段（`cardBody = variant === "code" ? null : bodyText`
   * ——IN 段不渲染，OUT 照常）。跑一段代码最该看的就是它的输出。
   */
  const card = running || specialized ? undefined : tool.card;
  const codeCard = card?.kind === "code" ? card : undefined;
  const presentCard = card?.kind === "present" ? card : undefined;
  const imageCard = card?.kind === "image" ? card : undefined;
  const isPresent = tool.name === "present";
  const isReadImage = tool.name === "read_image";
  const isApplyPatch = tool.name === "apply_patch";
  const hasCard = Boolean(card) && codeCard === undefined && presentCard === undefined && imageCard === undefined;
  const hasImageCard = imageCard !== undefined;
  const hasPresentCard = isPresent && presentCard !== undefined && presentCard.details !== "";
  const openableTargets =
    isApplyPatch && tool.status === "ok" && tool.fileTargets?.some((target) => target.filePath !== undefined) === true
      ? tool.fileTargets
      : undefined;
  /**
   * 展开体底部的「在轨迹里查看这次调用」：只有同时拿到调用 id 与落点回调才是
   * 有效动作。它本身没有别的正文，必须无条件算进 `hasBody`（专用体没有可展示
   * 内容时也一样），否则只有轨迹入口的工具行会丢掉开合入口。
   */
  const hasInspectAction = Boolean(tool.id && onInspectCall);
  /**
   * `todo_write` 成功结算后的历史差异卡（官方 `TodoRow` 的 `details` 槽）。
   * 有它时展开区画差异卡、不再画通用 IN/OUT；运行中 / 失败 / 中断 / 坏参数时
   * 适配器不给这个字段，照旧走原来的通用展开体。
   */
  const todoChanges = tool.todoChanges;
  const hasTodoChanges = todoChanges !== undefined;
  /**
   * 有语言的源码正文：`run_code`（TypeScript，官方 code 分支）与 workflow 的
   * `script`（JavaScript）。workflow 的其它参数仍走 IN 段，只把脚本字段拿出来，
   * 避免同一段脚本在代码块与 JSON 里重复出现。
   */
  const codeSource = codeCard !== undefined
    ? { lang: "typescript", code: codeCard.code }
    : workflowScript !== undefined
      ? { lang: "javascript", code: workflowScript }
      : undefined;
  // 出错时结果文本（失败原因）比 diff 更有用，两者都显示。成功且有 diff 时由 diff
  // 承担正文，不再重复通用输入输出；无 diff 的编辑 / 补丁保留输入输出，否则展开后
  // 只剩下轨迹入口。
  const showOutput =
    Boolean(tool.output) && !hasTodoChanges && (!hasDiff || tool.status === "error");
  /**
   * 结果里**真的拿到了字节**的图（`read_image`、截图等工具的 image 内容块）。
   * 字节到达前数组里是空串（`ImageGallery` 自己会滤掉并返回 null），按长度算会先
   * 闪一个空框。
   *
   * 图是**输出的一部分**，不是另一段内容：有 IN/OUT 卡时接在「输出」正文下方、
   * 共用同一个阅读框（用户 2026-11-02 口径）；只有走卡片 / diff / 代码这些形态时
   * 才退回独立的图库块。
   */
  const hasImages = (tool.images ?? []).some((src) => src !== "");
  /**
   * 技能节点（`skill` 工具）的正文**只有 SKILL 内容**：不渲染输入参数，也不给
   * 「输出」标题。`skillInstructions` 去掉模型侧的信封，只留 `<skill_instructions>`
   * 里的正文；出错 / 旧结果没有信封时原样显示。
   */
  const isSkill = tool.name === "skill";
  const skillText = isSkill ? skillInstructions(tool.output ?? "") : "";
  const showSkill = skillText !== "";
  // 运行中还没有结果，但展开区仍有东西可看：实时耗时 +（认得出的话）完整命令。
  // 一律可展开——任何正在跑的节点都该能点开确认「它还活着」，这正是长任务的需要。
  const runningBody = running && !extra;
  // 结果行仍可能被后续更新刷新；用户在其中划选时冻结渲染，保住选区
  const shownOutput = useSelectionFreeze(outputRef, tool.output ?? "");
  /**
   * inspect 类工具的 OUT 只有**成功且整段可解析成 JSON** 时才按 JSON 着色；
   * 显示与复制仍是完整原字符串（不拆字段树）。错误 / 半截 / 其它工具一律纯文。
   * `session_event_read` 的「标题 + 围栏」文本解析失败，自然走纯文。
   */
  const jsonOutput = tool.status === "ok" && showOutput && isInspectJsonOutput(tool.name, shownOutput);

  // 官方 `leadingFor`：**只有** error 与 stopped 画状态点，running/ok 显示工具图标。
  // 此前只要传了 tone 就画点，于是所有工具图标都不可见（docs/design-messages.md）。
  // 运行中不画小圆点而是让图标本身呼吸（与思考鲸鱼同一组关键帧）：build/命令行
  // 这类长任务里 7px 的圆点太不显眼，图标级发光才是一眼可见的「还在跑」。
  const tone = tool.status === "error" ? "error" : stopped ? "stopped" : undefined;

  // 退出状态：非零退出码 / 被信号杀死要看得出来（bash/pwsh 不把非零退出当 isError，
  // 不自己判的话 `exit 1` 和 `exit 0` 长得一样）
  const exitMeta =
    tool.signal !== undefined
      ? texts.toolSignal(tool.signal)
      : tool.exitCode !== undefined && tool.exitCode !== 0
        ? tool.exitCode === null ? texts.toolNoExitCode : texts.toolExitCode(tool.exitCode)
        : undefined;

  const meta =
    tool.endedAt && tool.startedAt
      ? formatDuration(tool.endedAt - tool.startedAt)
      : running && tool.startedAt
        ? formatDuration(elapsed)
        : undefined;

  // 改动统计（官方 `diffTotals`）：折叠行右侧的 `+N -M`
  const diffStat = hasDiff && diff
    ? diff.reduce(
        (total, hunk) => ({
          added: total.added + (hunk.added ?? hunk.lines.filter((l) => l.kind === "add").length),
          removed: total.removed + (hunk.removed ?? hunk.lines.filter((l) => l.kind === "del").length),
        }),
        { added: 0, removed: 0 },
      )
    : undefined;
  /**
   * 「输入」段的内容与 JSON 着色资格：模型实际传的参数（官方 `cardBody`）。
   *
   * 官方这里给的是**解析后的卡片体**，所以我们把线格式的 JSON 缩进后显示；
   * 解析不了（半截 JSON、非 JSON 参数）就原样透出；精确 write 的原文预览另走 WriteBody。
   * `json` 只对完整解析成对象 / 数组的参数为真：半截 JSON 与标量参数仍是纯文，
   * 不猜日志、不拆字段。运行中即使参数已完整也先不着色（`active` 见渲染处）。
   */
  // 只有通用 IN/OUT 回退会显示输入；卡片、diff、源码、专用体与 write 预览都不显示，
  // 这些分支无论开合都不为隐藏输入做 JSON.parse。
  const canShowInput =
    !showWriteBody &&
    !specialized &&
    !isSkill &&
    !isPresent &&
    !isReadImage &&
    !hasImageCard &&
    !hasDiff &&
    !hasCard &&
    !hasTodoChanges &&
    !codeCard;
  const input = useMemo(() => {
    // 输入不参与渲染时直接跳过 JSON.parse，折叠态与展开态都不为隐藏输入多解析一次。
    if (!tool.input || !canShowInput) return undefined;
    // workflow：脚本已经交给代码块，IN 只放其余参数；空对象不画一条无信息的 "{}"。
    if (workflow !== undefined) {
      return Object.keys(workflow.rest).length === 0
        ? undefined
        : { text: JSON.stringify(workflow.rest, null, 2), json: true };
    }
    const parsed = completeJsonValue(tool.input);
    if (!parsed.ok) return { text: tool.input, json: false };
    return {
      text: JSON.stringify(parsed.value, null, 2),
      json: parsed.value !== null && typeof parsed.value === "object",
    };
  }, [tool.input, canShowInput, workflow]);
  const inputText = input?.text;
  /**
   * IN 的 JSON 着色只在结算后启用：运行中参数可能还在变，先保持纯文；
   * `CodeText` 宿主从第一帧起就存在（标量 / 半截 / JSON 都走同一个根 span），
   * 这里只改 `lang` / `active`，不按资格切换组件，选区不会因宿主卸载丢失。
   */
  const jsonInput = input?.json === true && !running;
  /**
   * IN / OUT 卡的渲染判据，**只有这一份**：同一个式子既决定它渲不渲染，也决定要不要
   * 给它做滚动定位——两处各写一份必然漂移（改了渲染忘了定位，那条滚动条就永远停在
   * 顶部，用户 2026-09-21 报的正是这个形态）。
   *
   * 它同时是**运行中工具行的主滚动盒子**：卡片在跑的时候不渲染
   * （`card = running ? undefined : tool.card`），跑 `run_code` / 长命令这类调用时，
   * 展开区里唯一能撑出滚动条的就是这段 IN（参数 JSON）。
   */
  // 官方 `ReadImageRow` 不渲染参数体（路径摘要就是唯一的参数交互）；`PresentRow`
  // 也只有可展开的原始结果。两者都不再落进通用 IN/OUT。
  const showInput = Boolean(inputText) && !codeCard && !isReadImage && !isPresent;
  const showIoCard =
    !specialized && !isSkill && !isPresent && !hasImageCard && !hasDiff && !hasCard && !hasTodoChanges &&
    (showInput || showOutput || hasImages);
  // 每个分区（`.tool-section-body`）自己持有滚动 ref 与贴底规则，见 ToolLayout.tsx。
  // 展开区只显示「解析后的有价值信息」：编辑类给 diff，其余给 IN/OUT 两段
  // （读取出的文本 / 运行输出 / 搜索结果等）。
  // 运行中也要可展开：长任务（构建）要能看见完整命令与「还在跑」的计时。
  //
  // **图片是展开体的成员**（用户 2026-09-21 口径）：结果里的图跟着展开态走——
  // 折叠态一张都不渲染，展开才画（见下面 children 里的图库）。
  // 所以它必须算进 `hasBody`：否则「只有图、没有别的正文」的调用会变成一行**点不开**
  // 的节点，那条路正好把图片彻底锁死（比难看严重得多）。
  const hasBody =
    hasInspectAction ||
    (extra
      ? extraExpandable(extra)
      : Boolean(details) ||
        showWriteBody ||
        hasDiff ||
        hasCard ||
        hasTodoChanges ||
        hasImageCard ||
        hasPresentCard ||
        Boolean(codeSource) ||
        showSkill ||
        showIoCard ||
        runningBody ||
        Boolean(exitMeta) ||
        hasImages ||
        openableTargets !== undefined ||
        (tool.files?.length ?? 0) > 0);

  // `todo_write`：官方 `TodoRow` 的标题与进度摘要（`{done}/{total} 已完成 · 正在做 X`），
  // 行尾不可压缩的 suffix 先放历史差异摘要（新增/更新/移除，或「清单没有变化」），
  // 再放其余进行中条目的 `+N`。成功且有差异卡时展开区由 `TodoChanges` 接管；
  // 其余状态（运行中 / 失败 / 中断 / 坏参数）照旧退回 IN/OUT。
  const todo = tool.todo;
  // 标题只认工具名：`todo_write` 即使参数坏到折不出进度，官方 `TodoRow` 仍显示
  // 节点名「更新任务清单」，不会退回原始工具 id。
  // 官方通用行将工具名放在摘要开头；保留显式标题与专用行，不把工具 id 当文件链接。
  const generic = !heading && !tool.title && tool.name !== "todo_write" &&
    classifyTool(tool.name) === "others" && !toolTitleKey(tool.name);
  const rowTitle = heading?.title ?? (tool.name === "todo_write" ? texts.toolTodoTitle : generic ? texts.toolGeneric : tool.title || verb);
  const rowDetail = heading ? heading.detail : todo
    ? [texts.toolTodoProgress(todo.done, todo.total), todo.active].filter(Boolean).join(" · ")
    : generic ? [tool.name, tool.detail].filter(Boolean).join(" · ") : tool.detail;
  const todoSuffix = todo && todoChanges
    ? [todoChangesSummary(todoChanges, texts), todo.extra ? `+${todo.extra}` : undefined]
        .filter((part): part is string => Boolean(part))
        .join(" · ")
    : "";
  const presentStatus = isPresent
    ? tool.status === "running" || tool.status === "pending"
      ? texts.toolPresentDelivering
      : tool.status === "stopped"
        ? texts.toolPresentInterrupted
        : tool.status === "error"
          ? texts.toolPresentFailed
          : texts.toolPresentDelivered
    : undefined;
  // 官方 FileMutationRow 的 KB 是解码后的字符数，不是参数 JSON 或磁盘字节数。
  // 写入沿用增量读取器；编辑只统计完整参数，补丁的 input 不算入这三项。
  const mutationSize = useMemo(() => {
    if (tool.name === "write") return writePreview?.text.length;
    if (tool.name !== "edit") return undefined;
    const args = completeToolArgs(tool.input ?? "");
    if (!args) return undefined;
    const fields = [args.content, args.old_string, args.new_string].filter((v): v is string => typeof v === "string");
    return fields.length ? fields.reduce((size, value) => size + value.length, 0) : undefined;
  }, [tool.name, tool.input, writePreview?.text.length]);
  const rowDetailSuffix = todo
    ? todoSuffix ? `\u00a0${todoSuffix}` : todo.extra ? `+${todo.extra}` : undefined
    : tool.readLines ? `:${tool.readLines.start}-${tool.readLines.end}`
    : rowDetail && mutationSize !== undefined ? `\u00a0${texts.toolContentSize(Math.ceil(mutationSize / 1024))}` : undefined;

  /**
   * 行头的修饰键文件动作：与文件链接共用同一份分派。文件类节点用参数里的路径，
   * 技能节点用服务端 `skills/list` 给的 `SKILL.md` 路径；读取节点在本次读取带
   * 行号区间时打开到起始行（编辑节点没有行号数据，只打开文件，见
   * `modifierTargetOf`）。没有可打开目标就不构造端口对象——行头既没有修饰键动作，
   * 也没有悬停说明（见 `RowModifierAction`）。普通单击只开合节点，两档提示不随
   * 单击配置隐藏。
   */
  const openTarget = modifierTargetOf(tool, skillPath);
  const modifier: RowModifierAction | undefined = openTarget
    ? {
        activate: (event) => {
          post(fileOpenFrame(
            openTarget.path,
            openTarget.line,
            fileOpen.action(event, openTarget.path),
            { diff: false },
          ));
        },
        hint: fileOpen.modifierHints(
          openTarget.path,
          isSkill ? texts.toolOpenSkillHint(altKeyLabel) : texts.toolOpenFileHint(altKeyLabel),
        ),
      }
    : undefined;
  const detailPath =
    !heading && !generic && !todo && !isPresent && !isApplyPatch && tool.detail && !tool.command && !modifier
      ? tool.detail
      : undefined;
  const detailAction: RowDetailAction | undefined = detailPath === undefined
    ? undefined
    : {
        title: fileOpen.title(undefined, detailPath),
        activate: (event) => post(fileOpenFrame(
          detailPath,
          undefined,
          fileOpen.action(event, detailPath),
          { diff: false },
        )),
      };

  const row = (
    <Row
      // 运行中的节点：行首图标呼吸发光（.icon-glow，与思考鲸鱼同节奏），
      // 光色跟随节点自己的颜色（.node-*）；结束保持静态彩色图标
      // （不落回 .row-icon 的灰），与鲸鱼「结束仍是品牌蓝」同一条语言。
      // 两态都带 .node-icon：它提供 inline-flex 布局，盒子在运行/完成时**完全一致**
      // ——否则完成的一瞬间图标会跳 1.5px（用户 2026-09-12 报的「小挪动」）
      icon={
        <span className={`node-icon ${iconClass}${running ? " icon-glow" : ""}`}>{icon}</span>
      }
      tone={tone}
      // 节点名（动词）完整显示，路径/命令/查询等次要标题进 detail 列，
      // 过长时由 CSS 省略——思考/工具/用量行同一布局
      title={rowTitle}
      detailPrefix={presentStatus}
      fileTargets={openableTargets}
      plainDetail={Boolean(todo || generic || details || isPresent || isApplyPatch)}
      detail={rowDetail}
      // 只读了一段时把行号缀在文件名后；待办行则是「其余 N 条进行中」。该片段
      // 不可压缩，窄侧栏也看得见
      detailSuffix={rowDetailSuffix}
      diffStat={diffStat}
      // detail 是文件路径时可点：官方把摘要做成 `fileLink`，点了用侧栏预览打开。
      // 这里只在路径确实存在（不是命令行/查询串）时才挂动作与标题——`tool.command`
      // 类的 detail 点了会去打开一个不存在的文件。
      detailAction={detailAction}
      {...(modifier === undefined ? {} : { modifier })}
      meta={meta}
      open={open}
      expandable={hasBody && !forceOpen}
      onToggle={() => {
        if (hasBody && !forceOpen) node.setOpen(!open, running);
      }}
    >
      {hasBody ? (
        <div className="row-body tool-detail">
          {extra ? (
            <ExtraToolBody view={extra} tool={tool} openedWhileActive={node.openedWhileActive} />
          ) : details ? (
            <ToolDetails view={details} />
          ) : null}
          {runningBody ? (
            <ToolSection
              className="row-running-section"
              headClassName="row-running-head"
              head={
                <>
                  {/* 与思考节点同一个发光标记：一眼看出「还在跑」
                      （.icon-brand 提供鲸鱼的独属蓝，.icon-glow 只负责呼吸） */}
                  <span className="icon-glow icon-brand" aria-hidden>
                    <IconDsh size={11} />
                  </span>
                  <span>{fill(texts.toolRunning, { duration: formatDuration(elapsed) })}</span>
                </>
              }
              bodyClassName="row-running-body"
              active={running}
              openedWhileActive={node.openedWhileActive}
            >
              {tool.command ? <div className="row-running-command">{tool.command}</div> : null}
              <div className="row-running-hint">{texts.toolRunningHint}</div>
            </ToolSection>
          ) : null}
          {showWriteBody ? (
            <WriteBody key={`${tool.id}:${tool.name}`} preview={writePreview} diff={hasDiff ? diff : undefined}
              layout={diffLayout} active={running} openedWhileActive={node.openedWhileActive} path={tool.filePath} />
          ) : null}
          {hasTodoChanges && todoChanges ? <TodoChanges changes={todoChanges} /> : null}
          {/* 文件目标列表属于节点导航，先于 diff / IN-OUT 阅读内容；官方把它放在行头摘要，
              本扩展在展开体里保留同一份可键盘访问的列表。 */}
          {openableTargets ? (
            <ToolSection className="patch-targets-section" bodyClassName="tool-patch-targets-body">
              <PatchTargets targets={openableTargets} jump={patchDiff} />
            </ToolSection>
          ) : null}
          {hasDiff && diff && !showWriteBody ? (
            /* 写入节点固化单栏：整篇新建，双栏会有一整列是空的（用户 2026-09-16 口径） */
            <DiffView
              hunks={diff}
              layout={diffLayout}
              unified={classifyTool(tool.name) === "write"}
              phase={running ? "streaming" : "settled"}
              fallbackLang={languageForPath(tool.filePath)}
              sectionRef={patchDiff.sectionRef}
              active={running}
              openedWhileActive={node.openedWhileActive}
            />
          ) : null}
          {/* 工具卡（官方 `ToolRow` 的 card 槽）：读取 / 搜索 / 终端 / 网页。
              有卡片时**不渲染 IN/OUT**——参数 JSON 就此不再出现在展开区，这与用户
              2026-09-16 的口径一致（工具的展开区重在与可读性 + 输出内容）。 */}
          {hasCard && card ? <ToolCardBody card={card} openedWhileActive={node.openedWhileActive} /> : null}
          {hasImageCard && imageCard ? <ImageToolCard card={imageCard} images={tool.images} /> : null}
          {hasPresentCard && presentCard ? (
            <ToolSection
              className="present-section"
              actions={<CopyButton text={presentCard.details} title={texts.toolCopyOutput} />}
              bodyClassName="present-body"
              active={running}
              openedWhileActive={node.openedWhileActive}
            >
              <PresentBody details={presentCard.details} />
            </ToolSection>
          ) : null}
          {/* `run_code` 与 workflow：正文是代码块；`run_code` 下面照旧给 OUT
              （官方对 code 变体只省掉 IN），workflow 的其余参数仍走 IN。 */}
          {codeSource ? (
            <CodeBlock
              toolSection
              title={texts.toolSourceCode}
              lang={codeSource.lang}
              code={codeSource.code}
              active={running}
              openedWhileActive={node.openedWhileActive}
            />
          ) : null}
          {/* 技能节点：只要 SKILL 正文——不渲染参数（IN），也不给「输出」标题。
              与官方 `SkillRow` 的「说明」区同义，但用户口径是**直接给内容**。 */}
          {showSkill ? (
            <ToolSection
              className="skill-section"
              actions={skillText.trim() !== "" ? <CopyButton text={skillText} /> : undefined}
              bodyClassName="skill-body"
              active={running}
              openedWhileActive={node.openedWhileActive}
            >
              <span className={`io-text${tool.status === "error" ? " is-error" : ""}`}>{skillText}</span>
            </ToolSection>
          ) : null}
          {/* 通用工具（官方 GenericToolCard）的展开体按 IN/OUT 两段呈现：
              「输入」= 模型实际传的参数（缩进后的 JSON，官方 `formatToolBody` 同义），
              「输出」= 工具返回的正文（出错时整段染红）。
              官方对 diff 类工具直接给 DiffBlock、对上面那些给了卡片的工具也给各自的卡，
              所以这里只在**两者都没有**时渲染——否则同一份内容会出现两次；
              `run_code` 例外：它的输入已经是上面的代码块（官方同样不再渲染 IN）。 */}
          {showIoCard ? (
            <>
              {showInput && inputText ? (
                <IoSection
                  label={texts.toolInput}
                  copyText={inputText}
                  copyTitle={texts.toolCopyInput}
                  active={running}
                  openedWhileActive={node.openedWhileActive}
                >
                  {/* 复制的是原文——即便 OUT 被着色成 JSON，也不从 token 反向拼。 */}
                  <CodeText
                    className="io-text mono"
                    text={inputText}
                    lang={jsonInput ? "json" : undefined}
                    active={jsonInput}
                  />
                </IoSection>
              ) : null}
              {showOutput || hasImages ? (
                <IoSection
                  label={texts.toolOutput}
                  /* 只有真的输出了正文才给复制：纯图片的 OUT 没有可复制的文本 */
                  copyText={showOutput ? shownOutput : undefined}
                  copyTitle={texts.toolCopyOutput}
                  bodyRef={outputRef}
                  bodyClassName={hasImages ? "is-media" : undefined}
                  active={running}
                  openedWhileActive={node.openedWhileActive}
                >
                  {showOutput ? (
                    <CodeText
                      className={`io-text mono${tool.status === "error" ? " is-error" : ""}`}
                      text={shownOutput}
                      lang={jsonOutput ? "json" : undefined}
                      active={jsonOutput}
                    />
                  ) : null}
                  {/* 图直接接在输出正文下方，**同一条**阅读框里（用户 2026-11-02 口径：
                      不要再为图片单独开一个块） */}
                  {hasImages ? (
                    <ImageGallery
                      alt={texts.toolImageAlt}
                      sources={(tool.images ?? []).map((src) => ({ src }))}
                    />
                  ) : null}
                </IoSection>
              ) : null}
            </>
          ) : null}
          {hasDiff && showOutput ? (
            <IoSection
              label={texts.toolOutput}
              copyText={shownOutput}
              copyTitle={texts.toolCopyOutput}
              bodyRef={outputRef}
              active={running}
              openedWhileActive={node.openedWhileActive}
            >
              <CodeText
                className={`io-text mono${tool.status === "error" ? " is-error" : ""}`}
                text={shownOutput}
                active={false}
              />
            </IoSection>
          ) : null}
          {/* 退出状态单独一行：只有非零退出码 / 信号才出现，正常退出不占位置。
              终端卡自己带状态胶囊（官方 `TerminalBlock` 的 status pill），
              所以有卡时不再重复画这一行。 */}
          {exitMeta && card?.kind !== "terminal" ? (
            <div className={`tool-detail-exit${tool.status === "error" ? " is-error" : ""}`}>{exitMeta}</div>
          ) : null}
          {/* 结果里的图：**只在展开态渲染**（用户 2026-09-21 口径）。
              这里挂的是 `Row` 的 children，`Row` 只在展开时渲染 children，所以「收起不渲染」
              是结构本身保证的，不靠额外的条件判断——也正因为如此，收起态连 `<img>` 都不存在，
              不会替一个看不见的盒子解码图片（`read_image` 多的会话里这是几十张图）。
              来源含 `read_image`、截图等任何工具回带的 image 块（`tool.images`）。

              **有 IN/OUT 卡时图已经接在上面「输出」正文下方**（同一条阅读框）：这段只在
              卡片 / diff / 代码 / 技能正文这些非 IN/OUT 形态里兜底（实际只有卡片类工具
              回带 image 块才走得到）。`.is-media` 只解除图片所在分区的限高，图文混合
              时正文自己限高滚动，图片不裁切。 */}
          {hasImages && !showIoCard && !hasImageCard && !extra ? (
            <ToolSection bodyClassName="is-media">
              <ImageGallery alt={texts.toolImageAlt} sources={(tool.images ?? []).map((src) => ({ src }))} />
            </ToolSection>
          ) : null}
          {tool.files?.length ? (
            <ToolSection bodyClassName="tool-files-body">
              {tool.files.map((file) => (
                <button
                  key={file.path}
                  className="lump-btn"
                  title={fileOpen.title(undefined, file.path)}
                  onClick={(event) => post(fileOpenFrame(
                    file.path,
                    undefined,
                    fileOpen.action(event, file.path),
                    { diff: false },
                  ))}
                >
                  <IconExternal size={12} />
                  {file.path}
                </button>
              ))}
            </ToolSection>
          ) : null}
          {/*
            跨视图跳转：在轨迹里查看**这次调用**（官方 `row.inspect`「查看 / Inspect」）。

            判据是「这一行的 `callId` 解得出轨迹记录」——不是所有行都有：调用在窗口之外、
            只有结果那种补出来的行没有 `callId`，没有它就无从定位，所以那时**不给按钮**
            （官方 `inspectCall` 在没有检查型视图时也是 `undefined`，按钮整颗不渲染；
            这里是「宿主没给 id」这一半，另一半是 `onInspectCall` 没传）。

            挂在展开体底部而不是收起态：官方那颗按钮就长在展开区底部，收起态的行整行可点，
            再塞一颗按钮进去会让「点行展开」与「点按钮跳转」两个动作挤在同一小片区域上。
          */}
          {tool.id && onInspectCall ? (
            <div className="tool-detail-footer">
              <button
                type="button"
                className="btn btn-ghost row-inspect"
                title={texts.toolInspectCallTitle}
                onClick={() => onInspectCall(tool.id)}
              >
                <IconTrajectory size={12} />
                {texts.toolInspectCall}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Row>
  );

  // 图片已在展开体里（上面的 children）。历史沿革：2026-09-18 用户报「agent 发来的图
  // 看不到」（`read_image` / 截图这类调用的 tool/result 块就是 `["text","image"]`），
  // 当时把图挪到行**下方**、不经展开态就能看见；2026-09-21 用户改口径为**折叠态不渲染**，
  // 于是挪回展开体——两条口径的差别只在「折叠时渲不渲染」，展开态都要画。
  return row;
}

export function ThinkingRow({
  text,
  streaming,
  durationMs,
  settledPreview = true,
  node,
}: {
  text: string;
  streaming?: boolean;
  durationMs?: number;
  /**
   * 已结算（`streaming !== true`）时折叠行是否预览首行。
   *
   * 官方「简洁」隐藏已结算预览，标准 / 详细 / 完全展开显示首行；流式输出期间四档
   * 都显示预览（官方 `running || policy.settledReasoningPreview`）。
   */
  settledPreview?: boolean;
  /** 展开态与展开意图（由 `Message` 持有，见 `../nodeOpen.ts`）。 */
  node: NodeOpenPort;
}) {
  const texts = useTexts();
  // **恒默认折叠**（官方 `ReasoningRow` 就是 `useState(false)`，运行中也不展开）：
  // 长思考会把正文顶出屏幕，而思考本身只要一行摘要就够——要看全文点开。
  const open = node.open ?? false;
  const bodyRef = useRef<HTMLDivElement>(null);
  // 思考是**流式增长**的：还在流就贴底跟着长（那正是「最新的一句」所在），
  // 流完就不再动位置（见 useStickyBody 的文件头）
  useStickyBody(bodyRef, open, streaming === true, node.openedWhileActive);
  // 流式期间用户划选正文时冻结渲染，否则每来一个 token 选区就没了
  const translation = useReasoningTranslation(text, streaming === true, open);
  const shownText = useSelectionFreeze(bodyRef, translation.text);
  /**
   * 折叠摘要与官方逐字同口径（`ReasoningRow` 里的 `summary`）：
   * - **流式中取最后一行**（`latestLine`：先去尾部空白，再取最后一个换行之后）——
   *   正在写的思考，最新的一句才是有信息量的那半；
   * - **结束后取第一行**（`firstLine`）；
   * - 两者都**去掉 `**` 标记**（推理里常带 markdown 强调，摘要里露出来很脏）。
   */
  const summary = (streaming ? latestLine(text) : firstLine(text)).replaceAll("**", "");
  // 简洁档隐藏已结算预览；运行中的流式预览四档都保留。
  const preview = summary !== "" && (streaming === true || settledPreview);

  return (
    <Row
      // 鲸鱼恒为品牌蓝（.icon-brand，独属色）：思考中叠 .icon-glow 呼吸发光
      // （光同为蓝），结束后保持蓝色静置——不回落成 .row-icon 的灰色，
      // 裸 .icon-glow 也不行（它已不自带颜色）
      icon={
        <span className={streaming ? "icon-glow icon-brand" : "icon-brand"}>
          <IconDsh size={14} />
        </span>
      }
      title={texts.thinking}
      detail={preview ? summary : undefined}
      meta={durationMs ? formatDuration(durationMs) : undefined}
      open={open}
      onToggle={() => node.setOpen(!open, streaming === true)}
    >
      <div ref={bodyRef} className="row-body">
        {translation.controls}
        {/* 复制的是**当前显示的这份思考**（`shownText` 是划选冻结后的快照）：
            流式中途复制不会因为随后的 token 到达而变，与屏幕上看到的一致。
            空内容（还没吐出正文）不出按钮。 */}
        {shownText.trim() !== "" ? (
          <div className="node-copy-actions">
            <CopyButton text={shownText} />
          </div>
        ) : null}
        {shownText}
      </div>
    </Row>
  );
}

/** 首行（官方 `firstLine`）：第一个换行之前。 */
function firstLine(text: string): string {
  const newline = text.indexOf("\n");
  return newline === -1 ? text : text.slice(0, newline);
}

/** 最后一行（官方 `latestLine`）：先去尾部空白，再取最后一个换行之后。 */
function latestLine(text: string): string {
  const visible = text.trimEnd();
  const newline = visible.lastIndexOf("\n");
  return newline === -1 ? visible : visible.slice(newline + 1);
}

/**
 * 自动载入节点的标签。
 *
 * **标题用官方词汇**（`dsh-client-ui-chat` 的 `ContextInjectionRow`）：系统提示词那条
 * 叫「系统提示词」（`message.systemPrompt`），跨会话召回叫「跨会话召回」
 * （`message.contextRecall`），**其余注入统一叫「上下文注入」**
 * （`message.contextInjection`，用户 2026-09-14 要求与 Web 一致的正是这一条——
 * 我们此前叫「插件上下文」）。
 *
 * 我们比官方多给一层**副标题**：官方在标题右侧只放 source（插件名），我们把
 * 「项目指令 / 技能目录 / 运行时上下文」这类具体来源也写进去——标题一致、信息不减。
 */
function useDescribeInjected(): (injected: InjectedView) => { label: string; detail?: string } {
  const texts = useTexts();
  return (injected) => {
    const plugin = injected.plugin;
    const form = injected.form;
    const kind = injected.sourceKind;

    // 来源是**生产者自有**的 kind（旧的通用 `plugin` 成员已从契约删除）：
    // 系统提示词是 `system-prompt`，沙箱/审批那类运行时上下文是 `runtime-context`。
    if (kind === "system-prompt") {
      return { label: texts.injectedSystemPrompt, detail: plugin };
    }
    // 官方把跨会话召回单独起名（`provenance.role === "recall"`）
    const label = form === "recall" ? texts.injectedRecall : texts.injectedContext;
    if (kind === "runtime-context") {
      return { label, detail: texts.injectedRuntimeContext };
    }
    if (kind === "agent-instructions") {
      return { label, detail: texts.injectedAgentInstructions };
    }
    if (kind === "skill-catalog") {
      return { label, detail: texts.injectedSkillCatalog };
    }
    // 其余（插件注入等）：副标题给来源插件名，与官方那个 source 位一致；
    // `plugin:<包名>` 的包名已在适配器里取出来（见 `adapter.pushInjected`）
    return { label, detail: plugin ?? kind };
  };
}

/**
 * 注入条目有没有可画的结构化正文。
 *
 * 判据只放这一份：`InjectedFormBody` 用它决定画不画、`InjectedRow` 用它决定
 * 复制按钮落在结构化正文还是原文正文的开头——两处各写一份必然漂移。
 */
function hasInjectedStructure(source?: InjectedSourceView): boolean {
  return Boolean(
    source &&
      ((source.changes?.length ?? 0) > 0 ||
        (source.entries?.length ?? 0) > 0 ||
        (source.sections?.length ?? 0) > 0 ||
        source.senderSessionId ||
        (source.references?.length ?? 0) > 0),
  );
}

/** `injectedCopyText` 需要的界面标签（纯函数不引 React / 词典）。 */
export interface InjectedCopyLabels {
  instructions: string;
  added: string;
  updated: string;
  removed: string;
  catalog: string;
  supersedes: string;
  relay: (session: string) => string;
  recallCounts: (retained: number, omitted: number) => string;
  recallTruncated: string;
}

/**
 * 注入节点的剪贴板载荷：**结构化字段在前、正文原文在后**，与展开区自上而下的
 * 阅读顺序一致。
 *
 * 结构化字段只取 `InjectedSourceView` 里真实存在的值，并按界面已有的词典标签
 * 逐条写出（不补协议字段、不把「没有」写成「空」）。原文正文由调用方传入
 * **当前显示的那份**（`shownText` 是划选冻结后的快照）。没有结构化字段时就只有
 * 原文，不额外加标题。
 */
export function injectedCopyText(
  injected: Pick<InjectedView, "source">,
  text: string,
  labels: InjectedCopyLabels,
): string {
  const source = injected.source;
  const blocks: string[] = [];

  if (source?.changes?.length) {
    const actionOf = (action: "set" | "replace" | "remove") =>
      action === "remove" ? labels.removed : action === "set" ? labels.added : labels.updated;
    blocks.push(
      [labels.instructions, ...source.changes.map((change) => `${actionOf(change.action)}: ${change.path}`)].join(
        "\n",
      ),
    );
  }

  if (source?.entries?.length) {
    blocks.push(
      [
        labels.catalog,
        ...source.entries.map((entry) =>
          entry.description === "" ? entry.name : `${entry.name}: ${entry.description}`,
        ),
      ].join("\n"),
    );
  }

  if (source?.sections?.length) {
    blocks.push(
      [
        labels.supersedes,
        ...source.sections.map((section) => `${section.name}\n${section.text}`),
      ].join("\n\n"),
    );
  }

  if (source?.senderSessionId) {
    blocks.push(labels.relay(source.senderSessionId));
  }

  if (source?.references?.length) {
    blocks.push(
      source.references
        .map((reference) => {
          const counts = labels.recallCounts(
            reference.retainedMessages,
            reference.omittedMessages,
          );
          return `${reference.label}: ${counts}${
            reference.truncated ? ` · ${labels.recallTruncated}` : ""
          }`;
        })
        .join("\n"),
    );
  }

  if (text !== "") blocks.push(text);
  return blocks.join("\n\n");
}

/**
 * 自动载入的提示词节点（系统提示词 / 插件注入 / 项目指令 / 技能目录…）。
 *
 * 默认收起：这些内容动辄数千字符（技能目录实测 6.9K），展开全部会把对话淹没。
 * 收起时给出标签 + 字数 + 首行摘要，既能一眼看出「这轮被喂了什么」，
 * 又需要点开才占用注意力。
 */
export function InjectedRow({ injected, node }: { injected: InjectedView; node: NodeOpenPort }) {
  const open = node.open ?? false;
  const texts = useTexts();
  const describe = useDescribeInjected();
  const { label, detail } = describe(injected);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 注入节点永远不会「进行中」（它是轮次开始时一次性到达的），所以没有第 4 个参数：
  // 打开即置顶
  useStickyBody(bodyRef, open);
  const shownText = useSelectionFreeze(bodyRef, injected.text);
  const firstLine = injected.text.split("\n").find((line) => line.trim())?.trim() ?? "";
  /**
   * 复制载荷：结构化字段（若有）按展开区顺序写在前面，正文用当前显示的原文。
   * 按钮落在**展开体最上面那一段**的右上角：有结构化正文时由 `InjectedFormBody`
   * 收下，否则放进原文阅读框。
   */
  const copyText = injectedCopyText(injected, shownText, {
    instructions: texts.contextInstructions,
    added: texts.contextAdded,
    updated: texts.contextUpdated,
    removed: texts.contextRemoved,
    catalog: texts.contextCatalogReplaced,
    supersedes: texts.contextSnapshotSupersedes,
    relay: texts.contextRelayFrom,
    recallCounts: texts.contextRecallCounts,
    recallTruncated: texts.contextRecallTruncated,
  });
  const copyAction = copyText.trim() === "" ? null : <CopyButton text={copyText} />;
  const structured = hasInjectedStructure(injected.source);

  return (
    <Row
      icon={
        <span className="node-injected">
          <IconPlug size={13} />
        </span>
      }
      title={label}
      detail={detail ?? firstLine}
      meta={texts.injectedChars(formatChars(injected.text.length))}
      open={open}
      onToggle={() => node.setOpen(!open)}
    >
      {/* 按 form 分派的**结构化正文**（官方 `ContextBody` 的 switch (form)）：
          指令逐条列「文件 + 已新增/已更新/已移除」，目录列条目，快照列分节，
          回忆给「保留 N 条 · 省略 M 条」。形状认不出时这些块不渲染，
          下面的正文原样兜底——不显示半截列表。 */}
      {structured || shownText !== "" ? (
        <div className="row-body tool-detail">
          <InjectedFormBody
            source={injected.source}
            action={structured ? copyAction : undefined}
          />
          {shownText !== "" ? (
            <section className="tool-section injected-text-section">
              {structured || copyAction === null ? null : (
                <div className="tool-section-head">
                  <div className="tool-section-actions">{copyAction}</div>
                </div>
              )}
              <div ref={bodyRef} className="tool-section-body mono row-injected">{shownText}</div>
            </section>
          ) : null}
        </div>
      ) : null}
    </Row>
  );
}

/**
 * 上下文条目的 per-form 正文（官方 `ContextBody` 的对应部分）。
 *
 * 复制入口落在**首个分段抬头那一行的右端**：有抬头就与它同一行，不另起一行；
 * 没有抬头的形态（回忆条目直接给列表）才退回正文上方的一条工具行。
 */
function InjectedFormBody({
  source,
  action,
}: {
  source?: InjectedSourceView;
  /** 整份注入的复制动作（有结构化正文时归这里，见 `InjectedRow`）。 */
  action?: ReactNode;
}) {
  const texts = useTexts();
  if (!hasInjectedStructure(source)) return null;

  let title: ReactNode = undefined;
  let body: ReactNode = null;
  if (source?.changes?.length) {
    title = texts.contextInstructions;
    body = (
      <ul className="ctx-list">
        {source.changes.map((change) => (
          <li key={change.path}>
            <span className="ctx-state">
              {change.action === "remove"
                ? texts.contextRemoved
                : change.action === "set"
                  ? texts.contextAdded
                  : texts.contextUpdated}
            </span>
            <span className="ctx-value">{change.path}</span>
          </li>
        ))}
      </ul>
    );
  } else if (source?.entries?.length) {
    title = texts.contextCatalogReplaced;
    const shown = source.entries.slice(0, MAX_CATALOG_ENTRIES);
    body = (
      <>
        <ul className="ctx-list">
          {shown.map((entry) => (
            <li key={entry.name}>
              <span className="ctx-value">{entry.name}</span>
              <span className="ctx-desc">{entry.description}</span>
            </li>
          ))}
        </ul>
        {shown.length < source.entries.length ? (
          <div className="ctx-more">
            {texts.contextCatalogMore(source.entries.length - shown.length)}
          </div>
        ) : null}
      </>
    );
  } else if (source?.sections?.length) {
    title = texts.contextSnapshotSupersedes;
    body = (
      <>
        {source.sections.map((section) => (
          <div className="ctx-section" key={section.name}>
            <div className="ctx-sub">{section.name}</div>
            <div className="ctx-desc">{section.text}</div>
          </div>
        ))}
      </>
    );
  } else if (source?.senderSessionId) {
    title = texts.contextRelayFrom(source.senderSessionId);
  } else if (source?.references?.length) {
    body = (
      <ul className="ctx-list">
        {source.references.map((reference) => (
          <li key={reference.label}>
            <span className="ctx-value">{reference.label}</span>
            <span className="ctx-desc">
              {texts.contextRecallCounts(reference.retainedMessages, reference.omittedMessages)}
              {reference.truncated ? ` · ${texts.contextRecallTruncated}` : ""}
            </span>
          </li>
        ))}
      </ul>
    );
  }

  if (title === undefined && body === null) return null;
  return (
    <section className="tool-section ctx-body">
      {title !== undefined || action ? (
        <div className="tool-section-head ctx-head">
          {title !== undefined ? <span className="tool-section-title ctx-title">{title}</span> : null}
          {action ? <div className="tool-section-actions card-copy-actions">{action}</div> : null}
        </div>
      ) : null}
      {body !== null ? <div className="tool-section-body ctx-content">{body}</div> : null}
    </section>
  );
}

/** 字数：上千用 K，与 token 的展示口径分开（这是字符数，不是 token）。 */
function formatChars(chars: number): string {
  if (chars >= 10_000) return `${Math.round(chars / 1000)}K`;
  if (chars >= 1000) return `${(chars / 1000).toFixed(1)}K`;
  return String(chars);
}

/**
 * 审批卡的剪贴板载荷：**工具名、理由、详情**按屏幕上的顺序各占一行。
 *
 * 三份都是展示层已经解析过的文本（工具名与详情走 `resolveText`，理由已按当前
 * 语言选过 `displayReason`）。缺哪一项就跳过哪一行，不留空行——「没有理由」与
 * 「理由为空串」在剪贴板里没有区别，也不需要编一个占位词。
 *
 * 纯函数、不引 React：断言见 `scripts/nodeCopyBrowser.tsx`。
 */
export function approvalCopyText(toolName: string, reason: string, detail: string): string {
  return [toolName, reason, detail].filter((part) => part.trim() !== "").join("\n");
}

/**
 * 一张**还在等用户回答**的审批卡。
 *
 * 只有这一种形态：答完（允许 / 拒绝）或撤回之后，宿主把这一段整个摘掉
 * （`SessionAdapter.dropApprovalCard`），与官方 `ApprovalPanel`「答完整个面板就不见了」
 * 一致——所以这里没有终态标题、也没有「已答过」的分支。
 */
export function ApprovalCard({ approval }: { approval: ApprovalView }) {
  const texts = useTexts();
  // 服务端给了本地化展示文案就用它（0.1.7-rc.2 起），否则退回审计用的原文——
  // 与官方 `ApprovalPanel` 同口径；语言在渲染时取，切语言即时生效
  const reason = pickLocalizedText(approval.displayReason, useLocale()) ?? approval.reason;
  const toolName = resolveText(approval.toolName, texts);
  const detail = approval.detail ? resolveText(approval.detail, texts) : "";
  const copyText = approvalCopyText(toolName, reason ?? "", detail);

  return (
    <div className="approval">
      <div className="approval-title">
        <IconAlert size={14} />
        <b>{texts.approvalTitle}</b>
        <span className="row-detail">{toolName}</span>
        {/* 卡头动作靠右（`.card-copy-actions` 由样式统一给 `margin-left: auto`）；
            行头不是按钮，这里可以安全地放按钮。 */}
        {copyText.trim() !== "" ? (
          <span className="card-copy-actions">
            <CopyButton text={copyText} />
          </span>
        ) : null}
      </div>
      {reason ? <div className="approval-detail">{reason}</div> : null}
      {approval.detail ? (
        <div className="approval-detail">{resolveText(approval.detail, texts)}</div>
      ) : null}
      <div className="approval-actions">
        <button
          className="btn btn-primary"
          onClick={() => post({ type: "answerApproval", requestId: approval.requestId, approved: true })}
        >
          {texts.allow}
        </button>
        {approval.allowAlways ? (
          <button
            className="btn"
            onClick={() =>
              post({ type: "answerApproval", requestId: approval.requestId, approved: true, always: true })
            }
          >
            {texts.allowAlways}
          </button>
        ) : null}
        <button
          className="btn btn-ghost"
          onClick={() => post({ type: "answerApproval", requestId: approval.requestId, approved: false })}
        >
          {texts.reject}
        </button>
      </div>
    </div>
  );
}

/**
 * 计划审阅**记录**的剪贴板载荷：计划原文在前，当时的决定在后。
 *
 * 记录卡原来的复制只有 `questionReplyText`（每题「题头 + 回答」），对计划审阅
 * 来说就只剩「回答：确认执行」——计划本身反而丢了。这里保留回答，同时把计划
 * 正文原文补在前面；任一方为空就只给另一方，不留下分隔空行。
 *
 * 纯函数、不引 React：断言见 `scripts/nodeCopyBrowser.tsx`。
 */
export function planReviewRecordCopyText(plan: string, reply: string): string {
  if (plan.trim() === "") return reply;
  if (reply === "") return plan;
  return `${plan}\n\n${reply}`;
}

/**
 * 计划审阅卡（`exit_plan_mode`）。
 *
 * 模型在计划模式里把整份计划交上来请你放行，服务端把它变成一次普通提问
 * （`user-questions/request` + `intent.kind === "plan-review"`、计划正文在
 * `detail` 里，见 `webview/planReview.ts`）。官方给它一套**专属布局**
 * （`dsh-client-ui-user-questions` 的 `PlanReviewPanel`）：
 *
 * - 顶部一条 warn 色**条带**（「计划待审」），
 * - 中间是**可滚动的计划正文**（markdown，与助手正文同一个渲染器），
 * - 底部一行决定：`去聊天里说` / `拒绝` / `确认执行`。
 *
 * 两条与官方逐字对齐、且**不能想当然**的口径：
 *
 * 1. **按钮上显示的是界面语言，发出去的是提问方的 label**。官方三个按钮的
 *    文案全部走 locale（`plan.approve` / `plan.decline` / `plan.discuss`），
 *    而 `onClick` 提交的是 `review.approve.label` / `review.decline.label`——
 *    判定在 `dsh-plan-mode` 那边是「逐字等于意图点名的 label」的严格比较，
 *    把界面语言当答案发回去，模型只会收到「用户选择继续规划」。
 * 2. **「去聊天里说」不是答案，是撤回**：发 `ASK_CANCELLED` 的 `rejected`，
 *    让等待方带着「用户想直接说话」的语义收场（编辑器归位）。
 *
 * 条带与底部决定行**不参与滚动**，中间正文自己滚（外层输入区的限高对这张卡
 * 让位，见 `Composer.tsx` 的 `is-plan-review`）：计划动辄几百行，决定按钮
 * 绝不能被滚走。
 */
export function PlanReviewCard({
  question,
  review,
}: {
  question: QuestionView;
  review: PlanReviewView;
}) {
  const texts = useTexts();
  const decide = (label: string) =>
    post({
      type: "answerQuestion",
      requestId: question.requestId,
      answers: [planReviewAnswer(review, label)],
    });
  // 提到局部变量里：`review.decline` 在 JSX 的条件分支里 TS 收不窄，
  // 直接写 `review.decline.label` 得挂个 `!`（官方那边也是先取出来）
  const decline = review.decline;
  return (
    <section className="plan-review" aria-label={review.question}>
      <div className="plan-review-strip">
        <span className="plan-review-dot" aria-hidden />
        {texts.planReviewHeader}
        {/* 计划原文就是这张卡的主体；条带不参与滚动，复制入口始终可见。 */}
        {review.plan.trim() !== "" ? (
          <span className="card-copy-actions">
            <CopyButton text={review.plan} />
          </span>
        ) : null}
      </div>
      <div className="plan-review-body">
        <Markdown text={review.plan} />
      </div>
      <div className="plan-review-footer">
        <button
          className="btn btn-ghost plan-review-discuss"
          onClick={() => post({ type: "cancelQuestion", requestId: question.requestId })}
        >
          <IconPencil size={14} />
          {texts.planReviewDiscuss}
        </button>
        <div className="plan-review-actions">
          {decline ? (
            <button className="btn" title={decline.description} onClick={() => decide(decline.label)}>
              {texts.planReviewDecline}
            </button>
          ) : null}
          <button
            className="btn btn-primary"
            title={review.approve.description}
            onClick={() => decide(review.approve.label)}
          >
            {texts.planReviewApprove}
          </button>
        </div>
      </div>
    </section>
  );
}

/** 自定义回答输入框的基准行数（`rows`）：空输入框保持两行高，也是量高的起点。 */
const CUSTOM_ANSWER_ROWS = 2;

/**
 * 自定义回答的输入框：**跟着内容自动长高，最多 5 行**，再长就在框内滚动。
 *
 * 高度必须量出来（行高 + 内外边距叠加），不能只靠 CSS：`scrollHeight` 是内容高度，
 * 上限按 `customAnswerSize` 算；`rows` 同时给了两行的下限，所以只有一两个字时不会
 * 缩成一行。宽度变化（拖侧栏）会改变折行位置，`ResizeObserver` 只盯宽度、重新量一次；
 * 自己改高度引起的尺寸回调直接跳过，免得来回震荡。
 *
 * 右下角的拖拽把手由浏览器原生提供（`resize: vertical`）：自动长高是默认行为，用户一旦
 * 从把手手动拖过高度，就以他定的高度为准、不再自动改高——否则下一次输入会把拖拽结果
 * 弹回去，把手等于白拖。手动定高后放开滚动条，内容超出时仍能滚动查看。
 */
function CustomAnswerInput(props: {
  value: string;
  ariaLabel: string;
  placeholder: string;
  onChange: (value: string) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const uiScale = useUiScale();
  /** 用户是否已经从右下角手动拖过高度（此后自动增高让位）。 */
  const manual = useRef(false);
  /** 在右下角把手按下时记下的起始高度：高度真的变了才算手动拖拽，避免误触。 */
  const gripStart = useRef<number | null>(null);
  /**
   * 量一次并写回高度。
   *
   * 先塌回 `auto` 再量：文本域当前高度就是上一次量出来的，不塌回只会越量越高。
   * 塌回的一瞬可视高度变矮，若原本贴底（光标在末尾、刚敲字），滚动位置要重新钉底，
   * 否则超过 5 行后每输入一次光标就往下掉一行；其余情况恢复原滚动位置。
   */
  const grow = useCallback(() => {
    const el = ref.current;
    if (!el || manual.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    const previousTop = el.scrollTop;
    // 先撤掉旧滚动条再量：滚动条占宽会多折一行，导致删回五行后仍被判为溢出。
    el.style.overflowY = "hidden";
    el.style.height = "auto";
    const style = getComputedStyle(el);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const size = customAnswerSize({
      scrollHeight: el.scrollHeight,
      // CSS 给了确定的 `line-height`（见 app.css），算不出像素时按 1.5 倍字号兜底
      lineHeight: px(style.lineHeight) || px(style.fontSize) * 1.5,
      paddingTop: px(style.paddingTop),
      paddingBottom: px(style.paddingBottom),
      borderTopWidth: px(style.borderTopWidth),
      borderBottomWidth: px(style.borderBottomWidth),
    });
    el.style.height = `${size.height}px`;
    el.style.overflowY = size.scroll ? "auto" : "hidden";
    el.scrollTop = atBottom ? el.scrollHeight : previousTop;
  }, []);
  /**
   * 结束一次把手拖拽：高度真的离开按下时的起点，才交出高度控制权。
   *
   * 指针抬起时补做一次判断：极快的拖动可能整个发生在一次 `ResizeObserver` 回调之前，
   * 只靠观察器会漏掉，下一次输入就把用户拖好的高度弹回去。
   */
  const finishGrip = () => {
    const el = ref.current;
    const start = gripStart.current;
    gripStart.current = null;
    if (!el || start === null) return;
    if (Math.abs(el.getBoundingClientRect().height - start) <= 1) return;
    manual.current = true;
    el.style.overflowY = "auto";
  };
  // 绘制前定高，避免先按两行画出来再跳高；字号倍率变了行高也变，必须重量
  useLayoutEffect(() => {
    grow();
  }, [grow, props.value, uiScale]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const current = ref.current;
      if (!current) return;
      const rect = current.getBoundingClientRect();
      // 右下角把手拖过：高度偏离按下时的起点，就交出高度控制权
      const startHeight = gripStart.current;
      if (startHeight !== null && Math.abs(rect.height - startHeight) > 1) {
        manual.current = true;
        gripStart.current = null;
        // 手动改矮后内容可能装不下：放开滚动条，别让文字被裁掉又滚不到
        current.style.overflowY = "auto";
      }
      if (Math.abs(rect.width - width) < 0.5) return;
      width = rect.width;
      grow();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [grow]);
  return (
    <div className="question-input-wrap">
      <textarea
        ref={ref}
        className="question-input"
        rows={CUSTOM_ANSWER_ROWS}
        aria-label={props.ariaLabel}
        placeholder={props.placeholder}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        onFocus={props.onFocus}
        // 原生 resize 只能从右下角把手开始：记下按下时的起始高度，交给
        // ResizeObserver 判断这次是不是真的拖动了。只点一下把手不会关掉自动增高。
        onPointerDown={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.right - 20 || event.clientY < rect.bottom - 20) return;
          gripStart.current = rect.height;
        }}
        onPointerUp={finishGrip}
        onPointerCancel={finishGrip}
        onKeyDown={props.onKeyDown}
      />
      {/* 原生 resizer 自带一圈边框，改边框会连它的双斜线图形一起抹掉，所以把原生
          图形整个隐藏，改用这颗 SVG 把手。`resize` 仍是 vertical，原生拖拽区域还在；
          SVG 只负责外观（pointer-events: none，指针事件穿透给底下的原生 resizer）。 */}
      <svg
        className="question-input-grip"
        viewBox="0 0 12 12"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M11 4 5 10M11 8 9 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

/**
 * 待答问卷的剪贴板载荷：**整组题目 + 选项 / 说明 + 当前已填的选择**。
 *
 * 这里复制的是「填写草稿」而不是回答，所以刻意不复用 `questionReplyText` 的
 * 「回答：… / 已跳过」措辞：未提交的选择与已提交的答案在文字上不能长得一样。
 * 选项前的 `[x]` / `[ ]` 是语言无关的勾选标记，只表示屏幕上当前选中了什么；
 * 自定义回答沿用界面已有标题「自定义回答」，并且**只有真的选中且写了内容**才出现
 * （未选中的输入框文字不算答案，与 `QuestionCard` 的 `effectiveCustom` 同口径）。
 *
 * `items` 传**全部题目**而不是当前分页的那一道：依次问答时复制的是整份问卷。
 * 纯函数、不引 React：断言见 `scripts/nodeCopyBrowser.tsx`。
 */
export function pendingQuestionCopyText(
  items: readonly QuestionItemView[],
  selected: Record<string, string[]>,
  custom: Record<string, string>,
  labels: { custom: string },
): string {
  return items
    .map((item) => {
      const heading =
        item.header !== undefined && item.header !== "" && item.header !== item.question
          ? `${item.header} — ${item.question}`
          : item.question;
      const lines = [heading];
      if (item.detail) lines.push(item.detail);
      const chosen = selected[item.id] ?? [];
      for (const option of item.options) {
        const mark = chosen.includes(option.label) ? "[x]" : "[ ]";
        lines.push(
          option.description ? `${mark} ${option.label} — ${option.description}` : `${mark} ${option.label}`,
        );
      }
      const typed = custom[item.id] ?? "";
      if (typed.trim() !== "") lines.push(`[x] ${labels.custom}: ${typed}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * 问卷卡片（`ask_user_question`）。
 *
 * **记录形态现在挂在工具节点上**（用户 2026-09-24 口径：答案与问卷合并成一个节点）：
 * 适配器从调用参数取题目、从工具结果取答案，折进 `tool.question`，由 `Message` 直接
 * 用这个组件把那个 `ask_user_question` 节点画成记录卡（见 `Message.renderSegment`）。
 * 组件本身不区分「谁来渲染」——独立那条 `question` 段现在只剩两种用途：**等待回答**
 * 时由输入区接管的那张交互卡，以及计划审阅（`exit_plan_mode`）的记录（它的题目只在
 * waterfall 里，durable 参数里没有，所以不参与合并）。
 *
 * 四种形态：
 * 1. **待回答 · 一次展开**（题目数不超过 `dshChat.questionBatch`）：与原来一样，
 *    所有题目一起铺开，全部作答后才能提交；
 * 2. **待回答 · 依次问答**（题目数更多）：一次一道，带「第 N / M 题」与上一题 /
 *    下一题；单选点一下就前进（官方 `choose` 同口径），最后一题变成提交；
 * 3. **已答完**：默认收缩成一行（`已作答 N 题`），与题数、展示阈值无关。
 *    点行头手动展开后，正文按阈值显示全部题目或逐题复看。复看页码与填写页码独立，
 *    不受「必须答完才能下一题」限制。答案取自 `question.answers`（宿主写进卡片的数据），
 *    不是组件自己的 state：换会话回来、另一个窗口答的、页面重载之后，本地 state
 *    都是空的（用户 2026-09-15 报的「展开后没有显示用户的回答」就是这个）；
 * 4. **已撤回**（`cancelled`，没人回答过）：默认收缩成一行（`已取消 N 题`）；
 *    计划审阅的记录同样默认收缩（展开体里是整份计划，体积与题数无关）。
 *
 * 待答卡的**半填状态**（选项 / 自定义文本 / 自定义回答选中态 / 依次问答停在第几题）
 * 会写进 `../questionDraft` 的**内存表**，切走会话再回来时恢复；不落盘（DSH 重启后
 * 问卷本来就要重新发起）。已收场的卡只读 `question.answers`，不用草稿冒充当时的回答。
 *
 * 自定义回答是一个**组合组件**（用户 2026-09-15 口径）：一行两件东西——标题
 * 「自定义回答」+ 一个**可多行**的输入框。整行**是一个整体**，与普通选项同权：
 * - 它是选项列表的最后一行（同一个 `.question-option` 外观）；
 * - 点它（标题或行的空白处）= 选中它，**再点一下 = 取消选中**；单选时选中它会取消
 *   已选选项（互斥），多选时与其它已选项并存；
 * - 在输入框里打字同样算选中它（官方 `draftCustom` 同口径）；
 * - **选中别的选项不会清空输入框里的内容**：只取消它的选中态，文字留着，想换回来
 *   再点它一下即可（与官方 `choose` / `draftCustom` 的刻意差异——官方是互相清空的，
 *   用户明确要保留内容）；
 * - 输入框里 Enter 是换行（多行输入需要它），**Ctrl/Cmd+Enter** 才是「答完前进 / 提交」。
 *
 * `batch` 由宿主下发（webview 读不到 VS Code 配置），缺省用默认阈值。
 */
export function QuestionCard(props: {
  question: QuestionView;
  batch?: number;
  /**
   * 卡片所属会话（草稿表按会话 + 问卷 id 归档）。
   *
   * 记录卡不传也可以：它只读 `question.answers`，草稿键会落到 `null` 会话分组，
   * 不会串到真实会话的待答卡上。
   */
  sessionId?: string;
}) {
  // 按**问卷 id** 换 key：同一个宿主位置上的卡片可能从一张问卷换成另一张（切换会话、
  // 宿主替换待处理交互），不换实例就会把上一张的本地填写状态带过来。key 不拼会话 id：
  // 会话 id 晚一帧到达时只该迁移草稿键，不该把用户已经填好的内容重新挂载丢掉。
  return <QuestionCardState key={props.question.requestId} {...props} />;
}

function QuestionCardState({
  question,
  batch,
  sessionId,
}: {
  question: QuestionView;
  batch?: number;
  sessionId?: string;
}) {
  const texts = useTexts();
  const draftKey = questionDraftKey(sessionId, question.requestId);
  /**
   * 挂载时读回这份问卷的填写草稿（切会话后回到这张卡就是靠这一步）。
   *
   * 只读一次：卡片按问卷 id 换 key，换问卷必然重新挂载；同一张问卷的后续更新
   * 继续用本地 state，不会把用户正在改的内容冲掉。
   */
  const [restored] = useState(() => readQuestionDraft(draftKey));
  const [selected, setSelected] = useState<Record<string, string[]>>(() => restored?.selected ?? {});
  const [custom, setCustom] = useState<Record<string, string>>(() => restored?.custom ?? {});
  /**
   * 自定义回答**这个组合组件被选中了没有**。
   *
   * 它与「输入框里有没有字」是两件事（用户 2026-09-15 口径）：选中别的选项只取消
   * 它的选中态、**不清空**输入框，所以光看文字判断「选没选它」是不对的。
   */
  const [customChosen, setCustomChosen] = useState<Record<string, boolean>>(
    () => restored?.customChosen ?? {},
  );
  const [index, setIndex] = useState(restored?.index ?? 0);
  // 复看从第一题开始，不继承待答卡提交时停留的最后一题，也不写回填写草稿。
  const [recordIndex, setRecordIndex] = useState(0);
  /**
   * 「放弃整组问题」已点下（官方 `cancelFlow` 的 busy='cancel' 同一刻）：
   * 收场 patch 回来之前先把提交 / 放弃两个按钮按住，免得这段窗口里重复发帧、
   * 或「放弃」之后又补了一刀提交。宿主侧对这条链路是无条件收场（见 controller
   * 的 `cancelQuestion`：`settle` 命中就 `cancelEvent`），所以不做失败恢复——
   * 万一收场真的没来，切走再切回来（组件重挂载）这个状态就重置了。
   */
  const [closing, setClosing] = useState(false);
  const waiting = question.state === "waiting";
  const cancelled = question.state === "cancelled";
  const items = question.items;
  const review = planReviewOf(items);
  // 记录节点始终默认收起；仅手动操作改变开合，展示阈值只控制正文分页。
  const [expanded, setExpanded] = useState(false);
  const mode = questionMode(items.length, batch);
  const interactive = waiting;
  const stepped = mode === "stepped";
  // 待答与复看共用展示规则，只有页码归属不同；题数变短时夹住下标。
  const pageIndex = waiting ? index : recordIndex;
  const setPageIndex = waiting ? setIndex : setRecordIndex;
  const current = stepped ? Math.min(pageIndex, Math.max(0, items.length - 1)) : 0;
  const shown = stepped ? items.slice(current, current + 1) : items;

  /**
   * 把当前填写状态写回内存表。
   *
   * 每次选择 / 输入 / 翻页都写，而不是等卸载时收尾：切会话时组件直接卸载，
   * 没有可靠的收尾时机；这里让表始终停在最新一次渲染的状态。问卷一收场就删掉，
   * 免得已作答的内容留在表里被后来的同 id 问卷误用。
   */
  useEffect(() => {
    if (!waiting) {
      clearQuestionDraft(draftKey);
      return;
    }
    writeQuestionDraft(draftKey, { selected, custom, customChosen, index });
  }, [draftKey, waiting, selected, custom, customChosen, index]);

  /**
   * 收场后的答案**以宿主写进卡片的那份为准**。
   *
   * 本地 state 只在「本窗口刚提交、工具结果还没回来」的窗口里有意义；一旦
   * `question.answers` 到了（本窗口提交时宿主立刻回填，或会话监听从工具结果里
   * 取到），它就是权威值。
   */
  const selectedOf = (itemId: string): string[] =>
    question.answers?.[itemId]?.selected ?? selected[itemId] ?? [];
  const customOf = (itemId: string): string =>
    question.answers?.[itemId]?.custom ?? custom[itemId] ?? "";

  /**
   * 自定义回答这一行**选中了没有**。
   *
   * 宿主已有答案时以答案为准：答案里那串自定义文本非空就说明当时选的就是它
   * （本地 state 在重挂载 / 另一个窗口答的情况下是空的，只能靠 answers）。
   */
  const customChosenOf = (itemId: string): boolean => {
    const answered = question.answers?.[itemId];
    if (answered) return (answered.custom ?? "").trim() !== "";
    return customChosen[itemId] === true;
  };

  // 折成两个「按题目 id 归档」的表再交给 `questionFlow` 那几个纯函数：
  // 判据（选了没选、能不能提交）只有一份，断言也钉在那边。
  // 依赖就是这三样——`selectedOf` / `customOf` 是每次渲染重建的闭包，
  // 把它们列进依赖等于每帧重算，所以按「数据源」列。
  const effectiveSelected = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const item of items) map[item.id] = selectedOf(item.id);
    return map;
  }, [items, question.answers, selected]);
  const effectiveCustom = useMemo(() => {
    const map: Record<string, string> = {};
    // 只有**选中了**它，输入框里的字才算这一题的答案：取消选中之后文字还在，
    // 但它已经不是用户选的答法了（见 `customChosen` 的注释）
    for (const item of items) map[item.id] = customChosenOf(item.id) ? customOf(item.id) : "";
    return map;
  }, [items, question.answers, custom, customChosen]);
  /**
   * 待答问卷的复制载荷：整组题目与当前**填写状态**（不是「回答」）。
   *
   * 刻意只读本地草稿（`selected` / `customChosen` / `custom`），不走 `selectedOf` /
   * `customChosenOf` 那条「优先宿主 answers」的回退：这张卡还在等回答，本地状态才是
   * 用户此刻填的东西；复制里也不能用「回答」措辞把未提交的选择说成已提交。
   */
  const draftSelected: Record<string, string[]> = {};
  const draftCustom: Record<string, string> = {};
  for (const item of items) {
    draftSelected[item.id] = selected[item.id] ?? [];
    draftCustom[item.id] = customChosen[item.id] === true ? (custom[item.id] ?? "") : "";
  }
  const draftCopyText = pendingQuestionCopyText(items, draftSelected, draftCustom, {
    custom: texts.questionCustomTitle,
  });
  // 与记录卡同一处落点：第一题题头行右端（见 `renderItem`）。依次问答时它跟着
  // 当前题走，视觉位置始终在卡片顶端那一行。
  const pendingCopy =
    items.length > 0 && draftCopyText.trim() !== "" ? (
      <CopyButton text={draftCopyText} />
    ) : undefined;

  const toggle = (itemId: string, label: string, multi?: boolean) => {
    setSelected((prev) => {
      const active = prev[itemId] ?? [];
      const next = multi
        ? active.includes(label)
          ? active.filter((v) => v !== label)
          : [...active, label]
        : [label];
      return { ...prev, [itemId]: next };
    });
    // 单选：选了普通选项 = 自定义回答不再是这一题的答案 → 只取消它的**选中态**。
    // **不清空输入框**（用户 2026-09-15 口径）：文字留着，想换回来再点它一下
    if (!multi) setCustomChosen((prev) => ({ ...prev, [itemId]: false }));
    // 单选：选中即前进（官方 `choose` 对非多选项就是 index + 1），
    // 最后一题不动——它下面是提交按钮
    if (stepped && !multi && current < items.length - 1) setIndex(current + 1);
  };

  /**
   * 自定义回答那一行的「选中 / 取消选中」。
   *
   * 与普通选项同一套语义：单选选中它会取消已选选项（互斥），多选与其它选项并存；
   * 再次点它是取消选中（用户 2026-09-15 明确要「可以被选中和被取消选中」）。
   * 取消选中**不动输入框里的文字**。
   */
  const toggleCustom = (itemId: string, multi?: boolean) => {
    const next = !customChosenOf(itemId);
    setCustomChosen((prev) => ({ ...prev, [itemId]: next }));
    if (next && !multi) setSelected((prev) => ({ ...prev, [itemId]: [] }));
  };

  /**
   * 「去写自定义回答」那条路：**只补上选中，绝不取消**（用户 2026-09-19 口径）。
   *
   * 点（或 Tab 进）编辑区是去写回答，不是去取消；已经在选中态时什么都不做。
   * 用**函数式更新**读最新值：Focus 与 MouseDown 可能前后脚到，读渲染闭包里的
   * 旧值会把「刚选中」又翻回去（与 `toggleCustom` 的切换语义不同，这里只置真）。
   */
  const chooseCustom = (itemId: string, multi?: boolean) => {
    setCustomChosen((prev) => (prev[itemId] === true ? prev : { ...prev, [itemId]: true }));
    if (!multi) {
      setSelected((prev) => ((prev[itemId]?.length ?? 0) === 0 ? prev : { ...prev, [itemId]: [] }));
    }
  };

  /** 写自定义回答：**打字即选中它**（官方 `draftCustom` 同口径）。 */
  const writeCustom = (itemId: string, value: string, multi?: boolean) => {
    setCustom((prev) => ({ ...prev, [itemId]: value }));
    setCustomChosen((prev) => ({ ...prev, [itemId]: true }));
    if (!multi) setSelected((prev) => ({ ...prev, [itemId]: [] }));
  };

  const submit = () => {
    post({
      type: "answerQuestion",
      requestId: question.requestId,
      answers: items.map((item) => {
        const custom = effectiveCustom[item.id]?.trim() ?? "";
        return {
          id: item.id,
          // 单选 + 自定义文本 ⇒ custom 覆盖、selected 为空（官方口径）
          selected: custom === "" || item.multiSelect === true ? (effectiveSelected[item.id] ?? []) : [],
          custom: custom || undefined,
        };
      }),
    });
  };

  /**
   * 主动放弃整份问卷（官方 `QuestionComposer` 头部的 ✕ / `nav.cancel`，2026-09-21
   * 用户要求与 web 端同步）。**不是回答**：宿主照官方客户端的形状回
   * `rejected` + `UserQuestionError`/`ASK_CANCELLED`（见 controller 的
   * `cancelQuestion`——计划审阅卡的「去聊天里说」走的就是同一条结算），
   * 等待方带着「用户放弃了」收场，卡片经 `cancelEvent` 落成「已取消 N 题」的记录行。
   */
  const dismiss = () => {
    setClosing(true);
    post({ type: "cancelQuestion", requestId: question.requestId });
  };

  /**
   * 自定义回答的编辑框里按 **Ctrl/Cmd+Enter**：依次问答时「答完就前进 / 最后一题提交」
   * （官方 `continueFromCustom` → `continueFlow` 的同一条语义）。
   *
   * 与官方的差异只有快捷键：官方的编辑框是**自增高但仍单行语义**的（Enter 直接提交），
   * 而这里的输入框要支持多行，Enter 必须留给换行。
   *
   * 一次展开的模式下什么都不做——那时提交按钮就在下面，快捷键不该有隐藏语义。
   */
  const continueFromCustom = (itemId: string) => {
    if (!stepped) return;
    if (!isAnswered(effectiveSelected[itemId], effectiveCustom[itemId])) return;
    if (current < items.length - 1) setIndex(current + 1);
    else if (canSubmit(items, effectiveSelected, effectiveCustom)) submit();
  };

  /**
   * 题目正文（两种形态共用）。
   *
   * `action` 是**整张卡**的复制入口，只交给第一题（两处调用见下）：它落在题头行的
   * 右端，与「本轮目标」这类抬头共用一行，而不是自己占掉一行高度。题头是普通
   * `div`（不是开合按钮），按钮放在里面不会嵌套。
   */
  const renderItem = (item: QuestionView["items"][number], action?: ReactNode) => {
    const customValue = customOf(item.id);
    const customSelected = customChosenOf(item.id);
    return (
      <div className="question-item" key={item.id}>
        <div className="question-head">
          <span className="question-head-label">
            <IconQuestion size={11} /> {item.header ?? texts.questionHead}
          </span>
          {action ? <span className="card-copy-actions">{action}</span> : null}
        </div>
        <div className="question-text">{item.question}</div>
        {/* 题目的补充正文（`detail`）：官方把它排在选项**上方**、用与助手正文同一个
            markdown 渲染器（`QuestionComposer` 的 `.detail`）。计划审阅的计划正文
            就走这里；此前适配器把这个字段整个丢了，界面上只剩一句问句。 */}
        {item.detail ? (
          <div className="question-detail">
            <Markdown text={item.detail} />
          </div>
        ) : null}
        <div className="question-options">
          {item.options.map((option) => {
            const isSelected = selectedOf(item.id).includes(option.label);
            return (
              <button
                key={option.label}
                className={`question-option${isSelected ? " is-selected" : ""}`}
                disabled={!interactive}
                onClick={() => toggle(item.id, option.label, item.multiSelect)}
              >
                <span className="question-option-label">{option.label}</span>
                {option.description ? (
                  <span className="question-option-desc">{option.description}</span>
                ) : null}
              </button>
            );
          })}
          {/* 自定义回答：列表里的最后一行（官方把 `customRow` 放在选项之后、
              同一个容器里）。它是一个**组合组件**——标题 + 多行输入框，整行一起
              被选中 / 取消选中（见组件头的注释）。记录态只在**当时真选了它**时才
              补这一行（没选过的空编辑框在记录里只是噪音）。 */}
          {waiting ? (
            interactive ? (
              <div
                className={`question-option question-custom${customSelected ? " is-selected" : ""}`}
              // 点这一行的**输入框之外**部分 = 选中 / 取消选中它；点输入框是去编辑。
              // 编辑区那条路**也要选中它**（用户 2026-09-19 口径）：以前这里直接放行，
              // 于是「点进编辑区」不会选中该自定义回答（只有打字才选中，见 writeCustom），
              // 单选时它看着像没被选上。现在点进去先补上选中，再放行给输入框
              // （放行 = 不 preventDefault，光标才会落到点击处）。
              onMouseDown={(event) => {
                if ((event.target as Element).closest(".question-input")) {
                  chooseCustom(item.id, item.multiSelect);
                  return;
                }
                event.preventDefault();
                const next = !customSelected;
                toggleCustom(item.id, item.multiSelect);
                // 选中之后把光标送进输入框：这一步的目的就是去写回答
                if (next) {
                  event.currentTarget.querySelector<HTMLTextAreaElement>(".question-input")?.focus();
                }
              }}
            >
              <span
                className="question-custom-title"
                role="button"
                tabIndex={0}
                aria-pressed={customSelected}
                onKeyDown={(event) => {
                  // 键盘上同一件事：Enter / 空格 = 选中或取消选中
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  toggleCustom(item.id, item.multiSelect);
                }}
              >
                {texts.questionCustomTitle}
              </span>
              <CustomAnswerInput
                value={customValue}
                ariaLabel={texts.questionCustomAria}
                placeholder={texts.questionPlaceholder}
                onChange={(value) => writeCustom(item.id, value, item.multiSelect)}
                // 焦点进到编辑区同样算「选了它」（键盘 Tab、程序性 focus 都走这里）。
                // 只置真不切换，见 `chooseCustom`。
                onFocus={() => chooseCustom(item.id, item.multiSelect)}
                onKeyDown={(event) => {
                  // 输入法组字中的 Enter 是在选字，不是快捷键
                  if (event.nativeEvent.isComposing) return;
                  // ESC：**先归问卷管**。它是「取消这次自定义回答」，不是「停止生成」——
                  // 不消费的话归属链的兜底会把正在跑的这一轮直接中止，用户正在写的
                  // 半截答案连同卡片一起被结算掉。文字按既有口径保留（与再点一下取消选中
                  // 同一条规则：只取消选中，不清空内容）。
                  if (event.key === "Escape") {
                    consumeEscape(event);
                    if (customSelected) toggleCustom(item.id, item.multiSelect);
                    return;
                  }
                  // 多行输入：Enter（含 Shift+Enter）留给换行，Ctrl/Cmd+Enter 才继续
                  if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
                  event.preventDefault();
                  continueFromCustom(item.id);
                }}
              />
              </div>
            ) : customSelected ? (
              // 只读：不给输入框，但**真选过**的自定义回答照旧当记录显示
              <div className="question-option question-custom is-selected">
                <span className="question-custom-title">{texts.questionCustomTitle}</span>
                <span className="question-option-label">{customValue}</span>
              </div>
            ) : null
          ) : customSelected ? (
            <div className="question-option question-custom is-selected">
              <span className="question-custom-title">{texts.questionCustomTitle}</span>
              <span className="question-option-label">{customValue}</span>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const currentAnswered = isAnswered(
    effectiveSelected[items[current]?.id ?? ""],
    effectiveCustom[items[current]?.id ?? ""],
  );
  // 只读记录也可自由前后复看，包括当时跳过的题；不能沿用待答卡的作答门槛。
  const pager = stepped ? (
    <div className="question-pager">
      <span className="question-step">{texts.questionStep(current + 1, items.length)}</span>
      <button
        className="btn btn-ghost"
        disabled={current === 0}
        onClick={() => setPageIndex(Math.max(0, current - 1))}
      >
        {texts.questionPrev}
      </button>
      {/* 待答卡最后一题由提交接棒；记录卡保留禁用的下一题，明确复看边界。 */}
      {!waiting || current < items.length - 1 ? (
        <button
          className="btn"
          disabled={current === items.length - 1 || (waiting && !currentAnswered)}
          onClick={() => setPageIndex(Math.min(items.length - 1, current + 1))}
        >
          {texts.questionNext}
        </button>
      ) : null}
    </div>
  ) : null;

  // 已答完 / 已撤回：默认收起，行头可手动点开复看题目与当时的回答。
  // 用与工具行同一套 `Row`，视觉语言不分家：这同样是「对话里发生过的一件事」。
  // 展开体（`.question.is-record`）走与其它展开体**同一张节点框**（缩进 + 边框 +
  // 底色，见 app.css 的 `.row-body` 那一组选择器）：它此前刻意不带框，展开后整段
  // 题目与选项和助手正文同级，看不出属于上面那个提问节点（用户 2026-10-02 口径）。
  // 计划审阅的记录换个标题：它那次不是「提问」而是「把计划交给人放行」，
  // 展开体里除了选项还有整份计划（`detail`）。
  //
  // 记录态的复制载荷（每题「题头 + 当时选了什么」）口径照官方 `QuestionReplyView`
  // 的 `replyClipboardText`（见 `questionFlow.questionReplyText`）：复制的是**整份
  // 记录**，与展开与否无关；计划审阅卡的「回答」就是批准 / 拒绝的选项值。
  const replyText = questionReplyText(items, question.answers, {
    answer: texts.questionAnswerLabel,
    skipped: texts.questionAnswerSkipped,
  });
  // 计划审阅的记录除了「批准 / 拒绝」还要能带走计划正文本身：只回 `replyText`
  // 的话，整份计划在剪贴板里就消失了（记录卡展开体里明明有 `detail`）。
  const recordCopyText = review ? planReviewRecordCopyText(review.plan, replyText) : replyText;
  // 记录卡与待答卡共用同一处复制入口：第一题的题头行右端（见 `renderItem`）。
  // 有题目就给按钮，这条判据与旧版一致。
  const recordCopy = items.length > 0 ? <CopyButton text={recordCopyText} /> : undefined;
  if (!waiting) {
    // 记录可能含跳过的题目。只统计已保存的答案，不把尚未提交的草稿算进去。
    const answered = question.answers ? items.filter(({ id }) => {
      const answer = question.answers?.[id];
      return isAnswered(answer?.selected, answer?.custom);
    }).length : items.length;
    return (
      <Row
        icon={
          <span className="node-icon node-others">
            {toolRowIcon("ask_user_question")}
          </span>
        }
        title={review ? texts.planReviewHeader : texts.questionHead}
        plainDetail
        detail={
          cancelled && !question.answers
            ? texts.questionCancelled(items.length)
            : answered < items.length ? texts.questionPartial(answered, items.length) : texts.questionAnswered(items.length)
        }
        open={expanded}
        onToggle={() => setExpanded(!expanded)}
      >
        <div className="question is-record">
          {/* 复制按钮落在**当前首个可见题头行的右端**，载荷始终为完整问卷：
              行头（`Row` 那一行）整体是开合按钮，
              不能嵌按钮；题头行是普通元素，可以安全地放在同一行的行尾——不再另起
              一行让一枚图标白占高度。 */}
          {shown.map((item, index) =>
            renderItem(item, index === 0 ? recordCopy : undefined),
          )}
          {pager ? <div className="question-footer">{pager}</div> : null}
        </div>
      </Row>
    );
  }

  const ready = canSubmit(items, effectiveSelected, effectiveCustom);

  return (
    <div className="question">
      {/* 复制入口与**第一题题头**同一行（题头行右端）：待答卡没有卡头，旧版把它放在
          题面上方单独一行，一枚图标就占掉一整行高度（2026-11-05 口径）。载荷是整组
          题目与当前填写状态——不含「回答」措辞，避免把未提交的选择说成已提交。 */}
      {shown.map((item, index) => renderItem(item, index === 0 ? pendingCopy : undefined))}
      {/* 只读（子代理记录）：不画提交行——那份记录属于另一个会话 */}
      {interactive ? (
        <div className="question-footer">
          {/* 放弃整组问题（官方卡头 ✕ 的同一条结算，放这里是因为收场语义对**整份**
              问卷生效——放在题头旁边会被误读成「只关这一题」）。点下后输入区让位、
              卡片落成「已取消 N 题」的记录行。 */}
          <button
            type="button"
            className="btn btn-ghost question-dismiss"
            title={texts.questionDismissAll}
            aria-label={texts.questionDismissAll}
            disabled={closing}
            onClick={dismiss}
          >
            <IconClose size={12} />
            {texts.questionDismissAll}
          </button>
          {pager}
          <span className="spacer" />
          <button className="btn btn-primary" disabled={!ready || closing} onClick={submit}>
            {texts.submit}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 助手消息里的图片块（模型输出 / 工具回带的图）。
 *
 * 与工具结果的图库同一种呈现（共用 `ImageGallery`），但它是**消息正文的一部分**，
 * 不是某个工具行的展开体，所以单独一个行组件。加载中 `images` 全是空串 →
 * 组件自己返回 null，避免先闪一个 `src=""` 的碎图图标。
 */
export function MessageImages({ images }: { images: string[] }) {
  const texts = useTexts();
  return <ImageGallery alt={texts.messageImageAlt} sources={images.map((src) => ({ src }))} />;
}

/**
 * 轮尾「用时 X」胶囊 + 点开的明细（官方 `TurnTimePanel`）。
 *
 * 官方把它放在轮尾操作条的 `usageAction` 槽里（不算独立一行）：最新一轮常显、
 * 其余轮悬停出现。点开是一张明细卡：**本轮总用时 / 输出速度（TPS）/ 首 token 用时**，
 * 三行都按官方 `message.turnTime.*` 的文案。
 *
 * 为什么不做成时时跳动的秒表：工具行本来就各自显示实时耗时（那是本扩展的信息增量），
 * 轮次总用时只在**轮次结束时**才有意义——进行中算不出总数，跳动的数字也只是噪音。
 */
export function TurnStatsButton({
  stats,
  summary,
}: {
  stats: TurnStatsView;
  /** 整句小结（Claude Code 样式）：给了就代替「用时 X」胶囊的图标与文字，明细不变。 */
  summary?: string;
}) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const speed =
    stats.tokensPerSecond !== undefined ? formatTps(stats.tokensPerSecond) : undefined;
  const duration = texts.turnClock(stats.ranForMs);
  return (
    <span className={`turn-stats${summary === undefined ? "" : " is-summary"}`}>
      <button
        type="button"
        className="turn-stats-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={summary ?? texts.turnTimeTitle}
        onClick={() => setOpen(!open)}
      >
        {summary === undefined ? <IconClock size={12} /> : null}
        <span className="turn-stats-label">{summary ?? texts.turnRanFor(duration)}</span>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} align="right">
        <div className="turn-stats-panel" role="dialog" aria-label={texts.turnTimeTitle}>
          <div className="turn-stats-title">{texts.turnTimeTitle}</div>
          <dl className="turn-stats-rows">
            <dt>{texts.turnTimeDuration}</dt>
            <dd>{duration}</dd>
            {speed !== undefined ? (
              <>
                <dt>{texts.turnTimeSpeed}</dt>
                <dd>{texts.tokensPerSecond(speed)}</dd>
              </>
            ) : null}
            {stats.ttftMs !== undefined ? (
              <>
                <dt>{texts.turnTimeTtft}</dt>
                <dd>{texts.turnLatency(stats.ttftMs)}</dd>
              </>
            ) : null}
          </dl>
        </div>
      </Popover>
    </span>
  );
}

/** 输出速度的数值：官方 `formatTokensPerSecond` 的口径（一位小数）。 */
export function formatTps(value: number): string {
  return value >= 100 ? String(Math.round(value)) : value.toFixed(1);
}

/**
 * 整轮过程控件（官方 `TurnProcessNodeView`）：显示这一轮已完成 / 用时 / 停止 / 失败，
 * 可折叠时点击收起或展开整轮的过程范围。
 *
 * 不可折叠时（完全展开档、进行中、已停止 / 失败，或没有过程内容）仍保留抬头，
 * 但不给 chevron、不能点（`disabled`），与官方一致。文案由 `Message` 按官方
 * `message.turnProcess.*` 口径算好传入。
 */
export function TurnProcessRow({
  label,
  outcome,
  open,
  foldable = true,
  onToggle,
}: {
  label: string;
  /** 收场性质：只供 Claude Code 样式给行首圆点选色（文案已由 `label` 说清）。 */
  outcome?: "completed" | "stopped" | "failed";
  open: boolean;
  /** 这一轮的过程是否可以整轮折叠（官方 `canCollapse`）。 */
  foldable?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="turn-process"
      data-outcome={outcome}
      aria-expanded={foldable ? open : undefined}
      disabled={!foldable}
      onClick={() => {
        if (foldable) onToggle();
      }}
    >
      <span className="turn-process-label" title={label}>{label}</span>
      {foldable ? <IconChevronDown size={14} className="turn-process-chevron" /> : null}
    </button>
  );
}

/**
 * 过程组头（官方 `ProcessGroupHeader`）：显示这一组做了什么，点击展开组正文。
 *
 * 组头文案（类别摘要 / 运行中活动 + 实时详情）由 `../turnProcess.ts` 的
 * `processGroupTitle` 统一计算；组开合由 Message 结合手动选择和成员展开态决定，
 * 整轮折叠时整组隐藏。
 */
export function ProcessGroupHeader({
  label,
  status,
  open,
  onToggle,
}: {
  label: string;
  /** 组内工具的合并状态：只供 Claude Code 样式给行首圆点选色，见 `processGroupStatus`。 */
  status?: "running" | "ok";
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="process-group-head" data-status={status} aria-expanded={open} onClick={onToggle}>
      <span className="process-group-label">{label}</span>
      <IconChevronDown size={14} className="process-group-chevron" />
    </button>
  );
}

/**
 * 认不出的内容块（官方渲染链 default 分支的 `JsonBlock`）。
 *
 * 标签是「未知内容块」（官方 `message.unknownBlock` 逐字），detail 给出块类型，
 * 展开后是内容本身。默认收起——正常轮次里它不该出现，出现了就该是一条**看得见的
 * 记录**而不是消失在界面上。
 */
export function UnknownBlockRow({
  block,
  node,
}: {
  block: { type: string; json: string };
  /** 展开态与展开意图（由 `Message` 持有，见 `../nodeOpen.ts`）。 */
  node: NodeOpenPort;
}) {
  const texts = useTexts();
  const open = node.open ?? false;
  return (
    <Row
      icon={
        <span className="node-icon node-others">
          <IconQuestion size={14} />
        </span>
      }
      title={texts.unknownBlock}
      detail={block.type}
      open={open}
      onToggle={() => node.setOpen(!open)}
    >
      <div className="row-body mono">
        {block.json.trim() !== "" ? (
          <div className="node-copy-actions">
            <CopyButton text={block.json} />
          </div>
        ) : null}
        {block.json}
      </div>
    </Row>
  );
}

/**
 * 轮级提示（`message/notice` 与消息尾部的 `message.error`）。
 *
 * 复制的是 `resolveText` 之后的**显示内容**（`@key` 标记已经翻成当前语言），
 * 与屏幕上完全一致；正文为空时不画按钮。
 */
export function NoticeRow({ level, text }: { level: "info" | "warn" | "error"; text: string }) {
  const texts = useTexts();
  const cls = level === "error" ? "notice notice-error" : level === "warn" ? "notice notice-warn" : "notice";
  const content = resolveText(text, texts);
  return (
    <div className={cls}>
      <span className="notice-content">{content}</span>
      {content.trim() !== "" ? (
        <span className="notice-copy">
          <CopyButton text={content} />
        </span>
      ) : null}
    </div>
  );
}

/**
 * 会话里的分界线（Claude Code 样式）：两侧波浪线夹一句话。
 *
 * 切换模型只有这一句；压缩带着摘要时整句可点，展开看摘要正文。
 */
export function ConversationMarkRow({ mark, modelName }: {
  mark: ConversationMark;
  /** 模型的显示名（`服务商/模型`）；缺省直接写标识。 */
  modelName?: (provider: string, model: string) => string;
}) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const summary = mark.kind === "compacted" ? mark.summary : undefined;
  const label = mark.kind === "compacted"
    ? texts.compacted
    : texts.modelSwitched(modelName?.(mark.provider, mark.model) ?? `${mark.provider}/${mark.model}`);
  return (
    <div className="conversation-mark" data-mark={mark.kind}>
      <div className="conversation-mark-line">
        <span className="conversation-mark-wave" aria-hidden="true" />
        {summary === undefined ? (
          <span className="conversation-mark-label" title={label}>{label}</span>
        ) : (
          <button
            type="button"
            className="conversation-mark-label"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {label}
            <IconChevronDown size={12} className="conversation-mark-chevron" />
          </button>
        )}
        <span className="conversation-mark-wave" aria-hidden="true" />
      </div>
      {open && summary !== undefined ? (
        <div className="conversation-mark-body">
          <Markdown text={summary} phase="settled" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * 斜杠命令记录的剪贴板载荷：**命令行 + 参数 + 结果**。
 *
 * 命令行与展开区第一行同一拼法（`/name` 后接参数）；结果只在处理器给了正文时
 * 才另起一段（空一行），没有结果就不留空行。`name` 为空时由调用方传入界面用的
 * 「命令」兜底标签，保证复制出来的仍是屏幕上那条 `/…`。
 *
 * 纯函数、不引 React：断言见 `scripts/nodeCopyBrowser.tsx`。
 */
export function commandCopyText(
  command: Pick<CommandRunView, "name" | "args" | "text">,
): string {
  const line = `/${command.name}${command.args ? ` ${command.args}` : ""}`;
  return command.text ? `${line}\n\n${command.text}` : line;
}

/**
 * 斜杠命令节点（`command/run` ↔ `command/done`）。
 *
 * 用与工具行同一套 `Row`：命令和工具一样是「做了一件事」，视觉语言不该分家。
 * 图标复用 `IconSlash`；结果文案来自处理器（服务端给的英文原文），出错时染红。
 */
export function CommandRow({ command, node }: { command: CommandRunView; node: NodeOpenPort }) {
  const texts = useTexts();
  const commandLinks = useCommandLinks();
  const commandLink = (
    <span className="mention-link" role="link" tabIndex={0} title={texts.commandOpenMenu}
      onClick={(event) => { event.stopPropagation(); commandLinks.openMenu(command.name); }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          commandLinks.openMenu(command.name);
        }
      }}
    >{`/${command.name || texts.commands}`}</span>
  );
  const open = node.open ?? false;
  const failed = command.state === "error";
  const bodyRef = useRef<HTMLDivElement>(null);
  // 命令与工具同口径：还在跑就贴底（结果一行行在写），跑完回到顶部
  useStickyBody(bodyRef, open, command.state === "running", node.openedWhileActive);
  return (
    <Row
      // 运行中的命令与工具行同等待遇：行首图标呼吸发光（同节点色），
      // 而不是 7px 小圆点；结束保持静态彩色。同样恒带 .node-icon，
      // 免得完成时行首图标跳一下（与 ToolRow 同一个坑）
      icon={
        <span className={`node-icon node-command${command.state === "running" ? " icon-glow" : ""}`}>
          <IconSlash size={13} />
        </span>
      }
      tone={failed ? "error" : undefined}
      title={commandLink}
      detail={command.args}
      meta={failed ? texts.commandFailed : command.state === "running" ? texts.commandRunning : undefined}
      open={open}
      onToggle={() => node.setOpen(!open, command.state === "running")}
    >
      <div className="row-body tool-detail mono row-command">
        <section className="tool-section row-command-section">
          {/* 复制按钮与命令行**同一行**：展开体的第一行就是这条命令行，另起一行会让
              一枚图标白占一行的位置。命令本身既是正文也是这一段的抬头，按钮顶到行尾，
              命令行折行时仍从第一行开始（2026-11-05 口径）。 */}
          <div className="tool-section-head row-command-head">
            <div className="row-command-line">{commandLink}{command.args ? ` ${command.args}` : ""}</div>
            <div className="tool-section-actions card-copy-actions">
              <CopyButton
                text={commandCopyText({
                  name: command.name || texts.commands,
                  args: command.args,
                  text: command.text,
                })}
              />
            </div>
          </div>
          {command.text ? (
            <div ref={bodyRef} className="tool-section-body row-command-result">{command.text}</div>
          ) : null}
        </section>
      </div>
    </Row>
  );
}

/**
 * 轮尾的文件芯片行：本轮改动过的文件（`produced`）与显式申报的交付文件
 * （`deliverables/presented`）。
 *
 * 两者分开成两行、各有标签，因为来源不同：前者从成功的写类调用推导，后者是
 * `present` 工具的申报。默认只铺到上限（与官方 ProducedFiles 相同），多余的收成
 * 末尾一条 `+ N 文件`；点它展开全部文件，再点一次「收起」恢复（官方 produced 行
 * 只有静态计数，展开/收起是扩展自己的便利能力，交互形态与官方交付行的
 * 展开/收起按钮一致）。
 *
 * 芯片带清单坐标时**普通点击是看改动**（`diff`：宿主打开本轮快照对比；没有可用
 * 对比时由宿主按执行世界的文件三态决定怎么开，界面不假定本机 Git）；没有坐标时
 * 普通单击直接打开文件。两种情况下真正打开文件的点击（普通直接打开、Shift、Alt、
 * Ctrl/Cmd 及其组合）都执行同一份文件链接分派：特殊类型进入打开方式选择 / 记忆 /
 * 系统默认程序，其余文件按普通单击偏好打开只读副本或本机原件。
 * 产物和交付使用同一套点击语义，由是否命中本轮改动清单决定。
 */
export function FileChips({
  label,
  paths,
  kinds,
  root,
  executionCwd,
  changes,
}: {
  label: string;
  paths: { path: string; description?: string }[];
  /** 芯片路径 → 删除标记（Host 明确 not-found 才有）；查不到 = 还没分类完/不确定，不标记号。 */
  kinds?: Record<string, FileChangeKind>;
  /**
   * 本行路径在改动清单里的**解析根**：该轮开始的目录（Host 清单的 `cwd`），没有清单的
   * 轮次是会话创建目录（见 `shared/changesSummary.ts` 的 `changesTurnRoot`）。
   *
   * 只用于对上清单里的路径，以及有坐标时按清单行展示完整路径；历史轮次不能用
   * 当前执行目录回填。无坐标芯片的展示与宿主解析同口径，见 `executionCwd`。
   */
  root?: string;
  /**
   * 当前有效执行目录（宿主按它解析普通文件引用）：无坐标芯片的相对路径据此展示，
   * 探测与点击仍只传原始 `file.path`，不用归一后的展示路径当身份。
   *
   * 缺省（含显式远端执行主机没有目录）不回退创建目录，与宿主的当前执行目录一致。
   */
  executionCwd?: string;
  /**
   * 本轮改动清单（`message.changes` 的坐标 + 已取到的 `files`）。
   *
   * 有它时，芯片会带上文件在清单里的下标，宿主据此打开**本轮快照**的对比，而不是
   * 工作区对比——后者在提交之后什么都看不到。清单里没有这个文件（申报的交付
   * 文件不一定是本轮改的）就不带坐标，行为与从前一致。
   */
  changes?: { seq: number; turn: number; files: readonly ChangedFileView[] };
}) {
  const texts = useTexts();
  const ports = useFileOpenPorts();
  // 每行独立记忆展开态；消息重渲染（新 segment 追加）不重置
  const [expanded, setExpanded] = useState(false);
  // 收起按钮的显隐只看「有没有被藏过的文件」：展开后 shown 就是全部，
  // 若按 remainder 判断，展开态会把「收起」也一起藏掉（只能展开不能收缩）
  const hasMore = paths.length > SHOWN_FILES;
  const shown = expanded ? paths : paths.slice(0, SHOWN_FILES);
  const remainder = paths.length - SHOWN_FILES;
  return (
    <div className="file-chips">
      <span className="file-chips-label">{label}</span>
      {shown.map((file) => {
        const kind = kinds?.[file.path];
        const deleted = kind === "deleted";
        const coordinates = changeCoordinates(changes, root, file.path);
        const listed = coordinates && changes?.files[coordinates.index];
        // 清单行按历史根展示；其余芯片沿用普通引用规则，不拿展示路径探测或发帧。
        const fullPath = listed
          ? resolveChangePath(root, listed.path) ?? listed.path
          : resolvedFilePath(executionCwd, file.path);
        const details = file.description ? [file.description] : [];
        return (
          <button
            key={file.path}
            className={`file-chip${deleted ? " is-deleted" : ""}`}
            title={
              deleted
                ? // 已删除的文件没有「只读副本」可开（磁盘上已经没有了），只说明事实
                  `${fullPath}\n${texts.fileDeletedHint}`
                : coordinates === undefined
                  ? ports.body.title(executionCwd, file.path, details)
                  : ports.changes.title(fullPath, details, listed?.path ?? file.path)
            }
            aria-label={
              deleted ? texts.deletedFileAria(file.path)
                : coordinates ? texts.openChangesAria(file.path) : texts.openFileAria(file.path)
            }
            onClick={(event) => {
              if (coordinates === undefined) {
                post(fileOpenFrame(
                  file.path,
                  undefined,
                  ports.body.action(event, file.path),
                  { diff: false },
                ));
                return;
              }
              const action = ports.changes.action(event, listed?.path ?? file.path);
              post(action.diff
                ? fileOpenFrame(file.path, undefined, {}, { diff: true, changes: coordinates })
                : fileOpenFrame(file.path, undefined, action.intent, { diff: false, changes: coordinates }));
            }}
          >
            <IconFile size={12} />
            {/* 窄侧栏里要一眼认出是哪个文件（官方 `presented.basename` 等价物） */}
            <span className="file-chip-name">{listed ? basenameChangePath(fullPath) : basenameWorkspacePath(file.path)}</span>
          </button>
        );
      })}
      {hasMore ? (
        <button
          className="file-chips-more"
          aria-expanded={expanded}
          aria-label={expanded ? texts.filesCollapseAria : texts.filesExpandAria(paths.length)}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? texts.filesCollapse : texts.producedMore(remainder)}
        </button>
      ) : null}
    </div>
  );
}

/** 与官方 `ProducedFiles` 相同的展示上限（多余的只报数量，不铺满侧栏）。 */
const SHOWN_FILES = 6;

/**
 * 芯片路径 → 本轮改动清单里的下标。
 *
 * 两边可能是「相对 / 绝对」的不同拼写（清单来自 Host：根内相对、根外绝对；芯片来自
 * 产物记录值或 `present` 申报），所以由 `changeIndexForPath` 用**该轮记录的根**
 * （`root`：清单 `cwd`，旧 Host 缺字段时是创建目录）做纯字符串比较。**不**转小写、
 * **不**消点、不用 basename：证明不了同一目标就不挂坐标，绝不让一个芯片打开另一行的
 * 快照。真正打开只用清单自己的 `seq` / `index`。
 */
function changeCoordinates(
  changes: { seq: number; turn: number; files: readonly ChangedFileView[] } | undefined,
  root: string | undefined,
  path: string,
): { seq: number; turn: number; index: number } | undefined {
  if (!changes) return undefined;
  const index = changeIndexForPath(changes.files, root, path);
  return index === undefined ? undefined : { seq: changes.seq, turn: changes.turn, index };
}
