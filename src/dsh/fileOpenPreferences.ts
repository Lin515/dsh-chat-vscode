/**
 * 文件打开偏好的宿主侧纯判据与存储形状。
 *
 * 新偏好只存在扩展 globalState 的 {@link FILE_OPEN_PREFERENCE_KEY} 里，形状是相对默认
 * 类型的增删差量（`added` / `removed`）、打开方式覆盖值（`choices`）与普通单击
 * 是否默认打开本机原件（`openRealFileOnClick`，默认 false）。
 *
 * 旧 `dshChat.fileOpenChoices` 设置只读 `inspect().globalValue` 迁移有效项，不读工作区
 * 合并值；旧 `dshChat.openRealFileOnClick` 同样只读 `inspect().globalValue`。旧存储对象
 * 缺 `openRealFileOnClick` 字段时也按缺字段迁移一次该旧值；字段一旦写入（含恢复默认后
 * 写回的显式 false）就永不重复迁移。
 *
 * 这里不读写文件系统、不弹提示：`normalize*` / `apply*` 等纯函数可直接离线断言；
 * `initialFileOpenPreference` 是构造期唯一读 VS Code 配置的地方（经
 * `legacyGlobalDshChatSetting`，inspect 缺失也不抛）。
 */
import * as vscode from "vscode";
import { isRecord } from "../shared/jsonValue";
import {
  DEFAULT_FILE_OPEN_CHOICES,
  FILE_OPEN_EXTENSIONS,
  isDefaultFileOpenExtension,
  isFileOpenChoice,
  isFileOpenChoiceAllowed,
  normalizeFileExtension,
  type FileOpenChoice,
  type FileOpenPreference,
} from "../shared/fileOpen";

/** globalState 里文件打开偏好的键；对象带显式 `openRealFileOnClick` 字段后不再迁移旧值。 */
export const FILE_OPEN_PREFERENCE_KEY = "fileOpenPreference";

/** 旧版文件类型设置键：已从清单删除，只在迁移时读 global 层的 `globalValue`。 */
export const LEGACY_FILE_OPEN_CHOICES_KEY = "fileOpenChoices";

/** 旧版单击打开本机原件设置键：已从清单删除，只在迁移时读 global 层的 `globalValue`。 */
export const LEGACY_OPEN_REAL_FILE_ON_CLICK_KEY = "openRealFileOnClick";

/**
 * 相对默认清单的差量与已记住方式（globalState 里的实际形状）。
 *
 * - `added`：非默认的自定义扩展名（规范带点小写，按添加顺序）；
 * - `removed`：默认清单里被删除的类型；空串表示无后缀；
 * - `choices`：只含已启用类型对默认方式的覆盖；`ask` 用于覆盖内置默认方式。
 * - `openRealFileOnClick`：普通单击能直接打开文件的入口是否默认打开本机原件；显式 false
 *   同时是「旧设置已迁移」的标记。
 */
export interface StoredFileOpenPreference {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly choices: Readonly<Partial<Record<string, FileOpenChoice | "ask">>>;
  readonly openRealFileOnClick: boolean;
}

/** 默认偏好（无增删、无记忆、单击打开只读副本）。 */
export const EMPTY_FILE_OPEN_PREFERENCE: StoredFileOpenPreference = Object.freeze({
  added: Object.freeze([]),
  removed: Object.freeze([]),
  choices: Object.freeze({}),
  openRealFileOnClick: false,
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
  const choices: Record<string, FileOpenChoice | "ask"> = {};
  if (isRecord(value.choices)) {
    for (const [rawKey, rawChoice] of Object.entries(value.choices)) {
      const extension = normalizeFileExtension(rawKey);
      if (extension === undefined || !enabled.has(extension)) continue;
      const choice = storedChoiceOverride(extension, rawChoice);
      if (choice !== undefined) choices[extension] = choice;
    }
  }
  const openRealFileOnClick = value.openRealFileOnClick === true;
  if (added.length === 0 && removed.length === 0 && Object.keys(choices).length === 0 && !openRealFileOnClick) {
    return EMPTY_FILE_OPEN_PREFERENCE;
  }
  return { added, removed, choices, openRealFileOnClick };
}

/** 当前启用的完整类型清单：默认项保持原顺序，自定义新增项按添加顺序追加。 */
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
  const extensions = enabledFileOpenExtensions(stored);
  const choices: Record<string, FileOpenChoice> = {};
  for (const extension of extensions) {
    const saved = stored.choices[extension];
    const choice = saved === "ask" ? undefined : saved ?? DEFAULT_FILE_OPEN_CHOICES[extension];
    if (choice !== undefined && isFileOpenChoiceAllowed(extension, choice)) choices[extension] = choice;
  }
  return {
    extensions,
    choices,
    available: [...available],
    openRealFileOnClick: stored.openRealFileOnClick,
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
  if (choice === undefined || !isFileOpenChoiceAllowed(extension, choice) || !preference.available.includes(choice)) {
    return undefined;
  }
  return choice;
}

/** 只存偏离默认方式的合法值；没有默认方式时无需持久化「询问」。 */
function storedChoiceOverride(extension: string, choice: unknown): FileOpenChoice | "ask" | undefined {
  const defaultChoice = DEFAULT_FILE_OPEN_CHOICES[extension];
  if (choice === "ask") return defaultChoice === undefined ? undefined : choice;
  return isFileOpenChoice(choice) && choice !== defaultChoice && isFileOpenChoiceAllowed(extension, choice)
    ? choice
    : undefined;
}

/** 两份已规范化的存储值是否完全一致（数组顺序与 choices 键值都比）。 */
export function sameStoredFileOpenPreference(
  left: StoredFileOpenPreference,
  right: StoredFileOpenPreference,
): boolean {
  if (left.added.length !== right.added.length || left.removed.length !== right.removed.length) return false;
  if (left.added.some((item, index) => item !== right.added[index])) return false;
  if (left.removed.some((item, index) => item !== right.removed[index])) return false;
  if (left.openRealFileOnClick !== right.openRealFileOnClick) return false;
  const leftKeys = Object.keys(left.choices);
  const rightKeys = Object.keys(right.choices);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => right.choices[key] === left.choices[key]);
}

/**
 * 对当前权威存储值应用一次来自界面的动作；无变化时返回原引用（调用方据此不落盘）。
 *
 * 动作逐字段验形状：非法类型、非法扩展名、非法 choice、对未启用类型 `set`、对已启用
 * 类型 `add` / 对未启用类型 `remove`、非布尔的 `setOpenRealFileOnClick` 都返回原值。
 * `remove` 同时清掉该类型的覆盖；`setOpenRealFileOnClick` 只改这一布尔；
 * `reset` 恢复默认清单和默认方式，并把该布尔重置为 false。
 */
export function applyFileOpenPreferenceAction(
  current: StoredFileOpenPreference,
  action: unknown,
): StoredFileOpenPreference {
  if (!isRecord(action)) return current;
  if (action.type === "reset") {
    return current.added.length === 0 &&
      current.removed.length === 0 &&
      Object.keys(current.choices).length === 0 &&
      !current.openRealFileOnClick
      ? current
      : EMPTY_FILE_OPEN_PREFERENCE;
  }
  if (action.type === "setOpenRealFileOnClick") {
    if (typeof action.value !== "boolean") return current;
    if (action.value === current.openRealFileOnClick) return current;
    return { ...current, openRealFileOnClick: action.value };
  }
  if (action.type !== "add" && action.type !== "remove" && action.type !== "set") return current;
  const extension = normalizeFileExtension(action.extension);
  if (extension === undefined) return current;
  const isDefault = isDefaultFileOpenExtension(extension);
  const enabled = isDefault ? !current.removed.includes(extension) : current.added.includes(extension);
  if (action.type === "add") {
    if (enabled) return current;
    return isDefault
      ? { ...current, removed: current.removed.filter((item) => item !== extension) }
      : { ...current, added: [...current.added, extension] };
  }
  if (action.type === "remove") {
    if (!enabled) return current;
    const choices = { ...current.choices };
    delete choices[extension];
    return isDefault
      ? { ...current, removed: [...current.removed, extension], choices }
      : { ...current, added: current.added.filter((item) => item !== extension), choices };
  }
  if (!enabled) return current;
  if (action.choice !== "ask" && (!isFileOpenChoice(action.choice) || !isFileOpenChoiceAllowed(extension, action.choice))) {
    return current;
  }
  const choice = storedChoiceOverride(extension, action.choice);
  if (current.choices[extension] === choice) return current;
  const choices = { ...current.choices };
  if (choice === undefined) delete choices[extension];
  else choices[extension] = choice;
  return { ...current, choices };
}

/**
 * 把旧 `dshChat.fileOpenChoices` 的值收窄成可迁移的 choices。
 *
 * 只收：键经 {@link normalizeFileExtension} 规范化后属于默认清单、值严格是
 * {@link isFileOpenChoice} 认可的合法方式之一。未知 / 非法后缀、坏值丢弃；当前平台
 * 不支持的方式（如非 Windows 的 `externalOther`）照样保留，使用中按未记忆处理。
 */
export function migrateLegacyFileOpenChoices(value: unknown): Readonly<Record<string, FileOpenChoice>> {
  if (!isRecord(value)) return {};
  const choices: Record<string, FileOpenChoice> = {};
  for (const [rawKey, rawChoice] of Object.entries(value)) {
    const extension = normalizeFileExtension(rawKey);
    if (extension === undefined || !isDefaultFileOpenExtension(extension)) continue;
    const choice = storedChoiceOverride(extension, rawChoice);
    if (choice !== undefined && choice !== "ask") choices[extension] = choice;
  }
  return choices;
}

/**
 * 只读旧 `dshChat.*` 设置的 global 层：`inspect(key)?.globalValue`，绝不使用合并后的
 * `get`，也不读工作区值。离线夹具 / 旧宿主可能没有 `getConfiguration` 或 `inspect`：
 * 按无旧值处理，不抛。
 */
function legacyGlobalDshChatSetting(key: string): unknown {
  try {
    return vscode.workspace.getConfiguration("dshChat").inspect<unknown>(key)?.globalValue;
  } catch {
    return undefined;
  }
}

/** 构造期算出的文件打开偏好与是否需要立即写回一次。 */
export interface InitialFileOpenPreference {
  readonly value: StoredFileOpenPreference;
  readonly migrated: boolean;
}

/**
 * 从 globalState 里的值算出构造期的文件打开偏好。
 *
 * - 存储里已有新对象：只认它。旧版对象（`{ added, removed, choices }`）缺
 *   `openRealFileOnClick` 字段时再读一次旧 `dshChat.openRealFileOnClick` 的显式全局布尔
 *   （true / false 都算显式），并入后写回；字段已存在（哪怕是坏值）不再读旧项，坏值由
 *   {@link normalizeStoredFileOpenPreference} 归一成 false。
 * - 存储里没有新键：从旧 `dshChat.fileOpenChoices` 与旧 `dshChat.openRealFileOnClick`
 *   迁移；两者都没有可迁移内容时不写盘，直接用默认值（false）。
 *
 * 只有确实迁移了内容才标记 `migrated`；写回后的显式 false 或恢复默认写回的默认对象都会
 * 挡住以后的重复迁移。
 */
export function initialFileOpenPreference(stored: unknown): InitialFileOpenPreference {
  if (stored !== undefined) {
    const value = normalizeStoredFileOpenPreference(stored);
    if (!isRecord(stored) || "openRealFileOnClick" in stored) return { value, migrated: false };
    const legacy = legacyGlobalDshChatSetting(LEGACY_OPEN_REAL_FILE_ON_CLICK_KEY);
    if (typeof legacy !== "boolean") return { value, migrated: false };
    return { value: { ...value, openRealFileOnClick: legacy }, migrated: true };
  }
  const choices = migrateLegacyFileOpenChoices(legacyGlobalDshChatSetting(LEGACY_FILE_OPEN_CHOICES_KEY));
  const legacy = legacyGlobalDshChatSetting(LEGACY_OPEN_REAL_FILE_ON_CLICK_KEY);
  if (Object.keys(choices).length === 0 && typeof legacy !== "boolean") {
    return { value: EMPTY_FILE_OPEN_PREFERENCE, migrated: false };
  }
  return {
    value: normalizeStoredFileOpenPreference({ choices, openRealFileOnClick: legacy === true }),
    migrated: true,
  };
}
