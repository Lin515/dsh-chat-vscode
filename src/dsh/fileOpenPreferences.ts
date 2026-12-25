/**
 * 文件打开偏好的宿主侧纯判据与存储形状。
 *
 * 新偏好只存在扩展 globalState 的 {@link FILE_OPEN_PREFERENCE_KEY} 里，形状是相对默认
 * 22 种类型的增删差量（`added` / `removed`）加上已记住的打开方式（`choices`）。
 * 旧 `dshChat.fileOpenChoices` 设置只读 `inspect().globalValue` 迁移有效项，不读工作区
 * 合并值；新键一旦存在（包括恢复默认后写回的默认对象）就永不重复迁移。
 *
 * 这里不读写文件系统、不弹提示：`normalize*` / `apply*` 等纯函数可直接离线断言，
 * `legacyGlobalFileOpenChoices` 是唯一读 VS Code 配置的地方（inspect 缺失也不抛）。
 */
import * as vscode from "vscode";
import { isRecord } from "../shared/jsonValue";
import {
  FILE_OPEN_EXTENSIONS,
  isDefaultFileOpenExtension,
  isFileOpenChoice,
  normalizeFileExtension,
  type FileOpenChoice,
  type FileOpenPreference,
} from "../shared/fileOpen";

/** globalState 里文件打开偏好的键；也是「旧配置已迁移」的标记（键存在即不再迁移）。 */
export const FILE_OPEN_PREFERENCE_KEY = "fileOpenPreference";

/** 旧版设置键：已从清单删除，只在迁移时读 global 层的 `globalValue`。 */
export const LEGACY_FILE_OPEN_CHOICES_KEY = "fileOpenChoices";

/**
 * 相对默认清单的差量与已记住方式（globalState 里的实际形状）。
 *
 * - `added`：非默认的自定义扩展名（规范带点小写，按添加顺序）；
 * - `removed`：默认 22 项里被删除的扩展名（规范带点小写）；
 * - `choices`：只含已启用类型的记忆；值可以包含当前平台不支持的方式（保留不丢）。
 */
export interface StoredFileOpenPreference {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly choices: Readonly<Record<string, FileOpenChoice>>;
}

/** 默认偏好（无增删、无记忆）。 */
export const EMPTY_FILE_OPEN_PREFERENCE: StoredFileOpenPreference = Object.freeze({
  added: Object.freeze([]),
  removed: Object.freeze([]),
  choices: Object.freeze({}),
});

/**
 * 收窄任意 globalState 值：逐项规范扩展名、去重、剔除非法值与不在启用清单里的记忆。
 * 未知形状退回默认；平台不支持的 choice 值仍保留。
 */
export function normalizeStoredFileOpenPreference(value: unknown): StoredFileOpenPreference {
  if (!isRecord(value)) return EMPTY_FILE_OPEN_PREFERENCE;
  const removed: string[] = [];
  if (Array.isArray(value.removed)) {
    for (const raw of value.removed) {
      const extension = normalizeFileExtension(raw);
      if (extension !== undefined && isDefaultFileOpenExtension(extension) && !removed.includes(extension)) {
        removed.push(extension);
      }
    }
  }
  const added: string[] = [];
  if (Array.isArray(value.added)) {
    for (const raw of value.added) {
      const extension = normalizeFileExtension(raw);
      if (
        extension !== undefined &&
        !isDefaultFileOpenExtension(extension) &&
        !removed.includes(extension) &&
        !added.includes(extension)
      ) {
        added.push(extension);
      }
    }
  }
  const enabled = new Set<string>([
    ...FILE_OPEN_EXTENSIONS.filter((extension) => !removed.includes(extension)),
    ...added,
  ]);
  const choices: Record<string, FileOpenChoice> = {};
  if (isRecord(value.choices)) {
    for (const [rawKey, rawChoice] of Object.entries(value.choices)) {
      const extension = normalizeFileExtension(rawKey);
      if (extension === undefined || !enabled.has(extension) || !isFileOpenChoice(rawChoice)) continue;
      choices[extension] = rawChoice;
    }
  }
  if (added.length === 0 && removed.length === 0 && Object.keys(choices).length === 0) {
    return EMPTY_FILE_OPEN_PREFERENCE;
  }
  return { added, removed, choices };
}

/** 当前启用的完整扩展名清单：默认 22 项保持原顺序，自定义新增项按添加顺序追加。 */
export function enabledFileOpenExtensions(stored: StoredFileOpenPreference): string[] {
  return [
    ...FILE_OPEN_EXTENSIONS.filter((extension) => !stored.removed.includes(extension)),
    ...stored.added,
  ];
}

/** 组装下发给界面的权威偏好（`available` 由调用方按当前平台 / 远端现算）。 */
export function fileOpenPreferenceFromStored(
  stored: StoredFileOpenPreference,
  available: readonly FileOpenChoice[],
): FileOpenPreference {
  return {
    extensions: enabledFileOpenExtensions(stored),
    choices: { ...stored.choices },
    available: [...available],
  };
}

/**
 * 这个类型当前有效的记忆方式：必须已启用、已记住且在当前环境可用；否则 undefined
 * （按未记忆 / 每次询问处理）。不可用但已记住的值不删除。
 */
export function effectiveFileOpenChoice(
  preference: FileOpenPreference,
  extension: string,
): FileOpenChoice | undefined {
  if (!preference.extensions.includes(extension)) return undefined;
  const choice = preference.choices[extension];
  if (choice === undefined || !preference.available.includes(choice)) return undefined;
  return choice;
}

/** 两份已规范化的存储值是否完全一致（数组顺序与 choices 键值都比）。 */
export function sameStoredFileOpenPreference(
  left: StoredFileOpenPreference,
  right: StoredFileOpenPreference,
): boolean {
  if (left.added.length !== right.added.length || left.removed.length !== right.removed.length) return false;
  if (left.added.some((item, index) => item !== right.added[index])) return false;
  if (left.removed.some((item, index) => item !== right.removed[index])) return false;
  const leftKeys = Object.keys(left.choices);
  const rightKeys = Object.keys(right.choices);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => right.choices[key] === left.choices[key]);
}

/**
 * 对当前权威存储值应用一次来自界面的动作；无变化时返回原引用（调用方据此不落盘）。
 *
 * 动作逐字段验形状：非法类型、非法扩展名、非法 choice、对未启用类型 `set`、对已启用
 * 类型 `add` / 对未启用类型 `remove` 都返回原值。`remove` 同时清掉该类型的记忆；
 * `set` 的 `"ask"` 只删该记忆；`reset` 恢复默认 22 项并清空全部记忆。
 */
export function applyFileOpenPreferenceAction(
  current: StoredFileOpenPreference,
  action: unknown,
): StoredFileOpenPreference {
  if (!isRecord(action)) return current;
  if (action.type === "reset") {
    return current.added.length === 0 &&
      current.removed.length === 0 &&
      Object.keys(current.choices).length === 0
      ? current
      : EMPTY_FILE_OPEN_PREFERENCE;
  }
  if (action.type !== "add" && action.type !== "remove" && action.type !== "set") return current;
  const extension = normalizeFileExtension(action.extension);
  if (extension === undefined) return current;
  const isDefault = isDefaultFileOpenExtension(extension);
  const enabled = isDefault ? !current.removed.includes(extension) : current.added.includes(extension);
  if (action.type === "add") {
    if (enabled) return current;
    return isDefault
      ? { added: current.added, removed: current.removed.filter((item) => item !== extension), choices: current.choices }
      : { added: [...current.added, extension], removed: current.removed, choices: current.choices };
  }
  if (action.type === "remove") {
    if (!enabled) return current;
    const choices = { ...current.choices };
    delete choices[extension];
    return isDefault
      ? { added: current.added, removed: [...current.removed, extension], choices }
      : { added: current.added.filter((item) => item !== extension), removed: current.removed, choices };
  }
  if (!enabled) return current;
  if (action.choice !== "ask" && !isFileOpenChoice(action.choice)) return current;
  if (action.choice === "ask") {
    if (!(extension in current.choices)) return current;
    const choices = { ...current.choices };
    delete choices[extension];
    return { added: current.added, removed: current.removed, choices };
  }
  if (current.choices[extension] === action.choice) return current;
  return {
    added: current.added,
    removed: current.removed,
    choices: { ...current.choices, [extension]: action.choice },
  };
}

/**
 * 把旧 `dshChat.fileOpenChoices` 的值收窄成可迁移的 choices。
 *
 * 只收：键经 {@link normalizeFileExtension} 规范化后属于默认 22 项、值严格是三种合法
 * 方式之一。未知 / 非法后缀、坏值丢弃；当前平台不支持的方式（如非 Windows 的
 * `externalOther`）照样保留，使用中按未记忆处理。
 */
export function migrateLegacyFileOpenChoices(value: unknown): Readonly<Record<string, FileOpenChoice>> {
  if (!isRecord(value)) return {};
  const choices: Record<string, FileOpenChoice> = {};
  for (const [rawKey, rawChoice] of Object.entries(value)) {
    const extension = normalizeFileExtension(rawKey);
    if (extension === undefined || !isDefaultFileOpenExtension(extension)) continue;
    if (!isFileOpenChoice(rawChoice)) continue;
    choices[extension] = rawChoice;
  }
  return choices;
}

/**
 * 旧设置只读 global 层：`inspect(key)?.globalValue`，绝不使用合并后的 `get`。
 *
 * 离线夹具 / 旧宿主可能没有 `inspect`（或 `getConfiguration` 本身），一律按无旧值处理，
 * 不让缺少设置 API 的环境在控制器构造期抛错。
 */
export function legacyGlobalFileOpenChoices(): unknown {
  try {
    return vscode.workspace
      .getConfiguration("dshChat")
      .inspect<unknown>(LEGACY_FILE_OPEN_CHOICES_KEY)?.globalValue;
  } catch {
    // 离线夹具 / 旧宿主可能没有 getConfiguration 或 inspect：按无旧值处理，不抛。
    return undefined;
  }
}
