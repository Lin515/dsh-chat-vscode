/**
 * 工作步骤展示（官方 `ui-chat.transcriptView`）的取值、归一化与展示策略。
 *
 * 取值与默认值照官方 `dsh-client-ui-chat` 的 `chat-settings.ts` / `transcript-view.ts`：
 * - 合法值：`compact` / `standard` / `detailed` / `verbose`；
 * - 旧值 `normal`、`expanded` 都按 `detailed` 展示，不改写磁盘上的值；
 * - 未配置、`null` 或无效值：Desktop 用 `standard`，非 Desktop Web 用 `detailed`。
 *
 * 展示策略照官方 `presentation-policy.ts`：四档只决定折叠能力；另两项独立设置
 * `collapseTiming`（完成时收起 / 下次输入时收起）与 `foldedReplies`（收起后显示
 * 全部回复 / 仅最终回答）叠加在四档之上。简洁与标准只差「运行中组标题的实时
 * 详情」和「已结算推理的首行预览」；标准与详细只差运行中轮次是否用过程组头；
 * 完全展开不折叠整轮、不分组，并让程序调用行始终展开。
 *
 * 宿主读设置并归一化后下发，界面只消费策略；本文件不引 React，断言见
 * `scripts/transcriptView.test.ts`。
 */

/** 工作步骤展示的四种模式（顺序与官方设置项一致）。 */
export const TRANSCRIPT_VIEW_MODES = ["compact", "standard", "detailed", "verbose"] as const;

export type TranscriptViewMode = (typeof TRANSCRIPT_VIEW_MODES)[number];

/** 宿主尚未给出偏好时的缺省：官方非 Desktop Web 的默认档。 */
export const DEFAULT_TRANSCRIPT_VIEW_MODE: TranscriptViewMode = "detailed";

/** 官方旧值到现行档位的映射（只影响展示，不回写磁盘）。 */
const LEGACY_TRANSCRIPT_VIEW_MODES: Readonly<Record<string, TranscriptViewMode>> = {
  normal: "detailed",
  expanded: "detailed",
};

/**
 * 官方 `transcriptView` 字段的归一化。
 *
 * @param value Host 设置里的原始值（可能缺失、为 null 或旧值）。
 * @returns 合法档位或旧值映射后的档位；无法识别时返回 undefined，由调用方决定默认。
 */
export function normalizeTranscriptView(value: unknown): TranscriptViewMode | undefined {
  if (typeof value !== "string") return undefined;
  if ((TRANSCRIPT_VIEW_MODES as readonly string[]).includes(value)) return value as TranscriptViewMode;
  // 只认自有键：`constructor` / `toString` / `__proto__` 等原型链名字不是旧档位。
  return Object.hasOwn(LEGACY_TRANSCRIPT_VIEW_MODES, value)
    ? LEGACY_TRANSCRIPT_VIEW_MODES[value]
    : undefined;
}

/**
 * 未保存偏好时的官方默认档。
 *
 * @param desktop 当前连接是否属于 Desktop（`ServerInfo.ownership === "desktop"`）。
 * @returns Desktop 为 `standard`，非 Desktop Web 为 `detailed`。
 */
export function defaultTranscriptView(desktop: boolean): TranscriptViewMode {
  return desktop ? "standard" : "detailed";
}

/**
 * 原始设置值 + 客户端形态 → 实际展示档位。
 *
 * @param value Host 设置里的原始值。
 * @param desktop 当前连接是否属于 Desktop。
 * @returns 归一化后的档位；无效/缺失时回退到官方默认档。
 */
export function resolveTranscriptView(value: unknown, desktop: boolean): TranscriptViewMode {
  return normalizeTranscriptView(value) ?? defaultTranscriptView(desktop);
}

/** 官方 `ui-chat.collapseTiming` 的合法取值（顺序与官方设置项一致）。 */
export const COLLAPSE_TIMINGS = ["completion", "next-input"] as const;

export type CollapseTiming = (typeof COLLAPSE_TIMINGS)[number];

/** 未保存收起时机偏好时的官方默认：完成时收起。 */
export const DEFAULT_COLLAPSE_TIMING: CollapseTiming = "completion";

/** 官方 `collapseTiming` 字段的归一化；无法识别时返回 undefined。 */
export function normalizeCollapseTiming(value: unknown): CollapseTiming | undefined {
  return typeof value === "string" && (COLLAPSE_TIMINGS as readonly string[]).includes(value)
    ? (value as CollapseTiming)
    : undefined;
}

/** 官方 `ui-chat.foldedReplies` 的合法取值。 */
export const FOLDED_REPLIES = ["all", "final"] as const;

export type FoldedReplies = (typeof FOLDED_REPLIES)[number];

/** 未保存收起后回复偏好时的官方默认：显示全部助手回复。 */
export const DEFAULT_FOLDED_REPLIES: FoldedReplies = "all";

/** 官方 `foldedReplies` 字段的归一化；无法识别时返回 undefined。 */
export function normalizeFoldedReplies(value: unknown): FoldedReplies | undefined {
  return typeof value === "string" && (FOLDED_REPLIES as readonly string[]).includes(value)
    ? (value as FoldedReplies)
    : undefined;
}

/** 一档展示策略启用的能力（与官方 `ChatPresentationPolicy` 同名同义）。 */
export interface ChatPresentationPolicy {
  readonly mode: TranscriptViewMode;
  /** 收起时机：完成时立即折叠，或最新交互段延后到下次输入。 */
  readonly collapseTiming: CollapseTiming;
  /** 收起后保留哪些助手回复：全部回复，或仅最终回答。 */
  readonly foldedReplies: FoldedReplies;
  /** 正常完成的轮次是否把过程折到整轮控件后面。 */
  readonly foldCompletedTurns: boolean;
  /** 可折叠的过程组头：所有轮次 / 仅历史轮次 / 不分组。 */
  readonly stepGrouping: "collapsed" | "history" | "none";
  /** 运行中的组标题是否追加当前命令、路径、查询或推理详情。 */
  readonly liveProcessDetail: boolean;
  /** 已结算的推理行是否在标题旁预览首行。 */
  readonly settledReasoningPreview: boolean;
  /** 程序调用行（`run_code`、`cua_run_code`）是否始终展开且不能收起。 */
  readonly programCallsOpen: boolean;
}

type BasePolicy = Omit<ChatPresentationPolicy, "collapseTiming" | "foldedReplies">;

const POLICIES: Readonly<Record<TranscriptViewMode, BasePolicy>> = {
  compact: {
    mode: "compact",
    foldCompletedTurns: true,
    stepGrouping: "collapsed",
    liveProcessDetail: false,
    settledReasoningPreview: false,
    programCallsOpen: false,
  },
  standard: {
    mode: "standard",
    foldCompletedTurns: true,
    stepGrouping: "collapsed",
    liveProcessDetail: true,
    settledReasoningPreview: true,
    programCallsOpen: false,
  },
  detailed: {
    mode: "detailed",
    foldCompletedTurns: true,
    stepGrouping: "history",
    liveProcessDetail: true,
    settledReasoningPreview: true,
    programCallsOpen: false,
  },
  verbose: {
    mode: "verbose",
    foldCompletedTurns: false,
    stepGrouping: "none",
    liveProcessDetail: false,
    settledReasoningPreview: true,
    programCallsOpen: true,
  },
};

function withSettings(
  collapseTiming: CollapseTiming,
  foldedReplies: FoldedReplies,
): Readonly<Record<TranscriptViewMode, ChatPresentationPolicy>> {
  const withPolicy = (mode: TranscriptViewMode): ChatPresentationPolicy => ({
    ...POLICIES[mode],
    collapseTiming,
    foldedReplies,
  });
  return {
    compact: withPolicy("compact"),
    standard: withPolicy("standard"),
    detailed: withPolicy("detailed"),
    verbose: withPolicy("verbose"),
  };
}

const SETTING_POLICIES = {
  completion: {
    all: withSettings("completion", "all"),
    final: withSettings("completion", "final"),
  },
  "next-input": {
    all: withSettings("next-input", "all"),
    final: withSettings("next-input", "final"),
  },
} as const;

/**
 * 读取一档展示策略（同一组取值返回同一对象，供 React 订阅与相等比较）。
 *
 * 与官方 `presentationPolicyFor(mode, collapseTiming, foldedReplies)` 同签名：
 * 后两项省略时沿用官方默认（完成时收起、全部回复）。
 */
export function presentationPolicyFor(
  mode: TranscriptViewMode,
  collapseTiming: CollapseTiming = DEFAULT_COLLAPSE_TIMING,
  foldedReplies: FoldedReplies = DEFAULT_FOLDED_REPLIES,
): ChatPresentationPolicy {
  const byReplies = SETTING_POLICIES[collapseTiming] ?? SETTING_POLICIES[DEFAULT_COLLAPSE_TIMING];
  const byMode = byReplies[foldedReplies] ?? byReplies[DEFAULT_FOLDED_REPLIES];
  return byMode[mode] ?? byMode[DEFAULT_TRANSCRIPT_VIEW_MODE];
}

/**
 * 这一轮的过程是否按「过程组头 + 组正文」呈现。
 *
 * 官方 `step-process.ts` 的 `stepRunsGrouped`：简洁/标准始终分组；详细只对已结束的
 * 轮次分组（运行中直接平铺）；完全展开从不分组。
 *
 * @param grouping 策略里的分组档位。
 * @param turnOpen 轮次是否仍在运行。
 * @param deferCollapse 是否处于「最新完成轮次延后到下次输入再收起」的例外。
 * @returns 是否用过程组头承载过程行。
 */
export function stepRunsGrouped(
  grouping: ChatPresentationPolicy["stepGrouping"],
  turnOpen: boolean,
  deferCollapse = false,
): boolean {
  return grouping === "collapsed" || (grouping === "history" && !turnOpen && !deferCollapse);
}
