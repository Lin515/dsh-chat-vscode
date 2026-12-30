/**
 * 来源：@deepseek-ai/dsh-client-ui-agent-preset（MIT，Copyright (c) 2026 DeepSeek）
 * dsh-v0.4.1-alpha.1，commit c66d0951286d8351e85186dc50d660ae2703ba4c
 * packages/client/ui-agent-preset/src/client/settings-store.ts
 * 摘录 visibleModes、预设展示类型、presetMetadata、currentPreset 与 presetOptions。
 * 本地适配：改用同版 isBuiltInPreset 副本，就地声明所用类型；visibleModes 直接接收
 * 设置快照而非从 Cordis 上下文读取，不改变可见性和可写性判据。
 */
import { isBuiltInPreset } from '../agent-preset-registry/display'

interface AgentPresetRoster {
  presets: readonly (AgentPresetOption & { isDefault: boolean; broken?: string })[]
  unavailable?: Readonly<Record<string, AgentPresetOption>>
}

interface ChatSettingsSnapshot {
  value?: { chatEnabled?: boolean | undefined }
  status: string
  writable: boolean
}

/** Limit the Chat preference to new choices. Existing sessions retain their labels.
 * @param settings Chat preference snapshot.
 * @param presets Host selection roster.
 * @returns The rows to display and the state of the optional Chat switch.
 */
export function visibleModes(settings: ChatSettingsSnapshot, presets: AgentPresetRoster['presets']): {
  rows: AgentPresetRoster['presets']
  chatEnabled: boolean | undefined
  chatWritable: boolean
} {
  const chat = presets.find(row => row.id === 'chat' && isBuiltInPreset(row))
  if (!chat) return { rows: presets, chatEnabled: undefined, chatWritable: false }
  const chatEnabled = chat.isDefault || settings.value?.chatEnabled === true
  return {
    rows: chatEnabled ? presets : presets.filter(row => row !== chat),
    chatEnabled,
    chatWritable: settings.status === 'ready' && settings.writable,
  }
}

/** One selectable preset. */
export interface AgentPresetOption {
  /** Preset id, written to Settings and the label's fallback. */
  id: string
  /** Display name the preset published, absent when it published none. */
  name?: string
  /** One sentence on what the preset is for. */
  description?: string
}

/** Choice metadata for the menus and the labels of existing Sessions. */
export interface PresetDisplayRoster {
  /** The only presets offered in the picker. */
  options: readonly AgentPresetOption[]
  /** Label metadata for presets the Host does not offer to new Sessions. */
  unavailable?: AgentPresetRoster['unavailable']
}

/** Look up the Host's display metadata for an offered or recorded selection.
 * @param roster Available and historical display metadata from the Host.
 * @param id Recorded preset id.
 * @returns The declared metadata, or undefined when the roster does not know the id.
 */
export function presetMetadata(roster: PresetDisplayRoster, id: string): AgentPresetOption | undefined {
  const { options, unavailable } = roster
  return options.find(option => option.id === id)
    ?? (unavailable !== undefined && Object.hasOwn(unavailable, id) ? unavailable[id] : undefined)
}

/** Name the current selection without adding it to the menu.
 * @param roster Host metadata for this picker.
 * @param id Recorded or staged id.
 * @returns Available metadata or the id itself.
 */
export function currentPreset(roster: PresetDisplayRoster, id: string): AgentPresetOption {
  return presetMetadata(roster, id) ?? { id }
}

/**
 * The roster entries as the pickers render them: healthy presets only.
 *
 * The chip exists to choose the NEXT session's composition, and a broken
 * preset cannot compose one — offering it would defer the discovery of that
 * fact to a failed session start. The management section renders the full
 * roster (broken rows included) from its own store instead.
 *
 * The chip, the header label, and the management section all show the same
 * facts, and `exactOptionalPropertyTypes` makes "absent" and "present as
 * undefined" different shapes — so the spread dance belongs in one place rather than
 * once per store.
 * @param presets - the roster the host answered with.
 * @returns one option per selectable preset, in roster order.
 */
export function presetOptions(
  presets: readonly { id: string; name?: string; description?: string; broken?: string }[],
): AgentPresetOption[] {
  return presets.filter(preset => preset.broken === undefined).map(preset => ({
    id: preset.id,
    ...preset.name === undefined ? {} : { name: preset.name },
    ...preset.description === undefined ? {} : { description: preset.description },
  }))
}
