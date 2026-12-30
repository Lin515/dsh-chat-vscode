/**
 * 一个预设该显示成什么名字与描述，以及配置项按名字匹配时的候选名字。
 *
 * **新代（0.4.1-alpha.1 起）与官方同一套折叠**：`presetDisplayText` / `isBuiltInPreset`
 * 直接用[供应商副本](<../vendor/agent-preset-registry/display.ts>)（官方
 * `@deepseek-ai/dsh-agent-preset-registry/display`，逐字搬入）。随产品交付的预设不发布
 * `name`，展示名与描述由客户端词典按当前语言给；其余用作者发布的原文，没有就用 id。
 *
 * 旧服（≤ 0.4.0-rc.2）仍带内置 `cordis`，且 `standard` / `ptc` 还是改名前的语义，
 * 所以旧代 roster 另走一份**上一版官方词典**（`LEGACY_BUILT_IN`）。配置项匹配在两种
 * 代际都同时认新旧名字（见 `BUILT_IN_MATCH_NAMES`），旧配置不会因改名失效。
 *
 * 抽成纯函数是为了可断言：映射写错（把 ptc 的名字挂到 standard 上）不会报任何错，
 * 界面上只是安静地显示另一个模式的名字。
 */
import type { AgentPresetOptionView, AgentPresetsView } from "../shared/chat";
import type { PresetNameCandidate } from "../shared/presetMatch";
import {
  isBuiltInPreset,
  presetDisplayText as officialPresetDisplayText,
} from "../vendor/agent-preset-registry/display";
import { currentPreset, presetMetadata as officialPresetMetadata } from "../vendor/ui-agent-preset/settings-store";
import { MESSAGES } from "./messages";
import type { Texts } from "./texts";

/** 内置预设展示文案在 `Texts` 里的键（含旧服沿用的上一版文案）。 */
export type PresetCopyKey =
  | "presetStandardName"
  | "presetStandardDescription"
  | "presetStandardPreviousName"
  | "presetStandardPreviousDescription"
  | "presetChatName"
  | "presetChatDescription"
  | "presetAgentName"
  | "presetAgentDescription"
  | "presetPtcName"
  | "presetPtcDescription"
  | "presetMinimalName"
  | "presetMinimalDescription"
  | "presetCordisName"
  | "presetCordisDescription";

/** 旧服 roster 的内置 id → 上一版官方文案键。 */
const LEGACY_BUILT_IN: Readonly<Partial<Record<string, { name: PresetCopyKey; description: PresetCopyKey }>>> = {
  standard: { name: "presetStandardPreviousName", description: "presetStandardPreviousDescription" },
  chat: { name: "presetChatName", description: "presetChatDescription" },
  ptc: { name: "presetPtcName", description: "presetPtcDescription" },
  minimal: { name: "presetMinimalName", description: "presetMinimalDescription" },
  cordis: { name: "presetCordisName", description: "presetCordisDescription" },
};

/** 匹配配置项时，每个内置 id 认的全部名字（新名与上一版名都算）。 */
const BUILT_IN_MATCH_NAMES: Readonly<Partial<Record<string, readonly PresetCopyKey[]>>> = {
  standard: ["presetStandardName", "presetStandardPreviousName"],
  ptc: ["presetAgentName", "presetPtcName"],
  chat: ["presetChatName"],
  minimal: ["presetMinimalName"],
  cordis: ["presetCordisName"],
};

/** 解析结果（`description` 缺省 = 这个预设没有描述，界面上给替代文案）。 */
export interface PresetDisplayText {
  name: string;
  description?: string;
}

/**
 * 这一行是不是随产品交付的预设（文案由客户端词典给）。
 *
 * 新代判据就是官方 `display.ts` 的 `isBuiltInPreset`：不发布 `name` 且 id 在新代内置表里
 * （`cordis` 已移出，自定义同名声明因此拥有自己的文案）。旧代 roster 仍按上一版表判断
 * （含 `cordis`），避免旧服内置预设显示成裸 id。
 */
export function isBuiltInPresetOption(option: AgentPresetOptionView, legacy = false): boolean {
  if (legacy) return option.name === undefined && Object.hasOwn(LEGACY_BUILT_IN, option.id);
  return isBuiltInPreset(option);
}

/**
 * @param option roster 的一行（已滤掉坏预设）。
 * @param texts 当前语言的词典。
 * @param legacy 旧服 roster（展示上一版官方文案）。
 * @returns 该行在界面上显示的名字与描述。
 */
export function presetDisplayText(option: AgentPresetOptionView, texts: Texts, legacy = false): PresetDisplayText {
  if (legacy && isBuiltInPresetOption(option, true)) {
    const keys = LEGACY_BUILT_IN[option.id];
    if (keys !== undefined) return { name: texts[keys.name], description: texts[keys.description] };
  }
  if (!legacy) return officialPresetDisplayText(option, (key) => texts[key]);
  return {
    name: option.name ?? option.id,
    ...(option.description ? { description: option.description } : {}),
  };
}

function copyNames(keys: readonly PresetCopyKey[]): string[] {
  const names: string[] = [];
  for (const key of keys) {
    const entry = MESSAGES[key];
    for (const value of [entry.zh, entry.en]) {
      if (typeof value === "string" && value !== "" && !names.includes(value)) names.push(value);
    }
  }
  return names;
}

/**
 * 一个预设参与**按名字匹配**（配置项 `dshChat.agentPreset`）的候选名字。
 *
 * 内置预设同时给新旧两版中英名（改名前的「标准模式」「PTC 模式」仍能用）；自写预设只有
 * 作者发布的那一个名字（作者写下的字不翻译）；认不出是内置、自己又没发布名字的，
 * 没有名字可匹配——只能填 id。匹配规则与同名处置在 `shared/presetMatch.ts`。
 */
export function presetMatchNames(option: AgentPresetOptionView, legacy = false): string[] {
  if (!isBuiltInPresetOption(option, legacy)) return option.name ? [option.name] : [];
  return copyNames(BUILT_IN_MATCH_NAMES[option.id] ?? []);
}

/**
 * 一个已记录或可选预设的展示元数据：先在可选目录里找，再查 Host 为不可见声明返回的
 * `unavailable`（按会话记录的预设 id 为键，值可能指向别名后的实际声明）。
 */
export function presetMetadata(
  catalog: AgentPresetsView | undefined,
  id: string,
): AgentPresetOptionView | undefined {
  return catalog && officialPresetMetadata(catalog, id);
}

/** 当前预设的展示名：先查目录或 `unavailable`，都没有时按内置词典/原 id 回退。 */
export function presetLabel(catalog: AgentPresetsView | undefined, id: string, texts: Texts): string {
  const source = catalog ? currentPreset(catalog, id) : { id };
  return presetDisplayText(source, texts, catalog?.legacy === true).name;
}

/** 唯一可选项就是当前值时，官方选择器不渲染选择入口。 */
export function isCurrentPresetOnlyChoice(catalog: AgentPresetsView | undefined, current: string | undefined): boolean {
  return catalog !== undefined && catalog.options.length === 1 && catalog.options[0]?.id === current;
}

/**
 * 配置项匹配的候选表：可选目录 + `unavailable` 里的历史声明。
 * `unavailable` 的键是记录的 id，值可能指向别名后的声明（内置 `cordis` → `standard`）：
 * 该声明按指向的元数据匹配，原记录 id `cordis` 保留上一版的「创造模式 / Creator mode」
 * 旧名，最终 id 仍交给服务端按「自定义同名优先」解析。
 */
export function presetMatchCandidates(catalog: AgentPresetsView | undefined): PresetNameCandidate[] {
  const candidates: PresetNameCandidate[] = [];
  if (!catalog) return candidates;
  const legacy = catalog.legacy === true;
  const seen = new Set<string>();
  const add = (id: string, names: readonly string[]): void => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    candidates.push({ id, names });
  };
  for (const option of catalog.options) add(option.id, presetMatchNames(option, legacy));
  for (const [recordedId, metadata] of Object.entries(catalog.unavailable ?? {})) {
    if (metadata.id !== recordedId) {
      add(metadata.id, presetMatchNames(metadata, legacy));
      if (recordedId === "cordis") add(recordedId, copyNames(BUILT_IN_MATCH_NAMES.cordis ?? []));
    } else {
      add(recordedId, presetMatchNames(metadata, legacy));
    }
  }
  return candidates;
}
