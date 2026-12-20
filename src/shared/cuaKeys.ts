/**
 * CUA 按键记法（官方 `cua/src/client/actions/key-notation.ts` 的等价物）。
 *
 * 模型写的是按键名（`pressKey` 的 `key` / `modifiers`，或点击、拖动时按住的
 * 修饰键），界面要按**被控电脑**的键盘印字来写：macOS 用 `⇧⌘S`，Windows 用
 * `Ctrl+Shift+S`。只认名字本身能证明的系统（`command` / `cmd` / `option` / `fn`
 * 只属于 macOS，`win` 只属于 Windows）；证明不了时由调用方给默认系统（官方取已
 * 启用原生 provider 的系统，扩展没有该观察，回退 Windows 的普通键名）。
 *
 * 纯函数、浏览器安全；断言见 `scripts/extraTools.test.ts`。
 */

/** 使用哪套键盘记法的系统。 */
export type CuaKeyPlatform = "macos" | "windows";

type Modifier = "fn" | "win" | "control" | "option" | "shift" | "command";

/** provider 接受的每一种修饰键拼写。 */
const MODIFIERS: Readonly<Record<string, Modifier>> = {
  fn: "fn",
  win: "win",
  control: "control",
  ctrl: "control",
  option: "option",
  alt: "option",
  shift: "shift",
  command: "command",
  cmd: "command",
};

/** 只有一家 provider 接受的拼写——它们本身就能指认系统。 */
const PLATFORM_SPELLINGS: Readonly<Record<string, CuaKeyPlatform>> = {
  command: "macos",
  cmd: "macos",
  option: "macos",
  fn: "macos",
  win: "windows",
};

/** Apple 的修饰键符号与 Microsoft 的键名。 */
const MODIFIER_NAMES: Readonly<Record<CuaKeyPlatform, Readonly<Record<Modifier, string>>>> = {
  macos: { fn: "Fn", control: "⌃", option: "⌥", shift: "⇧", command: "⌘", win: "Win" },
  windows: { fn: "Fn", win: "Win", control: "Ctrl", option: "Alt", shift: "Shift", command: "Cmd" },
};

/** 两套系统各自习惯的按住修饰键顺序。 */
const MODIFIER_ORDER: Readonly<Record<CuaKeyPlatform, readonly Modifier[]>> = {
  macos: ["fn", "control", "option", "shift", "command", "win"],
  windows: ["fn", "win", "control", "option", "shift", "command"],
};

/** 两套键盘印字相同的键（provider 接受的每一种拼写）。 */
const SHARED_KEYS: Readonly<Record<string, string>> = {
  tab: "Tab",
  space: "Space",
  escape: "Esc",
  esc: "Esc",
  capslock: "Caps Lock",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  insert: "Insert",
  numlock: "Num Lock",
  scrolllock: "Scroll Lock",
  printscreen: "Print Screen",
  plus: "+",
  left: "←",
  left_arrow: "←",
  arrowleft: "←",
  right: "→",
  right_arrow: "→",
  arrowright: "→",
  up: "↑",
  up_arrow: "↑",
  arrowup: "↑",
  down: "↓",
  down_arrow: "↓",
  arrowdown: "↓",
};

/**
 * 两套键盘印字不同的键。Mac 的主回车键叫 Return、退格键叫 Delete，
 * 它的 provider 把 `delete` 读成退格；Windows 把 `delete` 读成正向删除。
 */
const PLATFORM_KEYS: Readonly<Record<CuaKeyPlatform, Readonly<Record<string, string>>>> = {
  macos: {
    return: "Return",
    enter: "Return",
    delete: "Delete",
    backspace: "Delete",
    del: "Forward Delete",
    forward_delete: "Forward Delete",
  },
  windows: {
    return: "Enter",
    enter: "Enter",
    delete: "Delete",
    forwarddelete: "Delete",
    backspace: "Backspace",
  },
};

/** 小键盘键名跟在这个词之后，以区别同名的主键盘键。 */
const KEYPAD = "Numpad";

const KEYPAD_KEYS: Readonly<Record<string, string>> = {
  enter: "Enter",
  add: "+",
  plus: "+",
  subtract: "-",
  minus: "-",
  multiply: "*",
  divide: "/",
  decimal: ".",
  period: ".",
  separator: ",",
  equal: "=",
  clear: "Clear",
};

/** 首字母大写，除非大写形态更长（如 `ß`）。 */
function capitalize(name: string): string {
  const [first = ""] = name;
  const capital = first.toUpperCase();
  return capital.length === first.length ? capital + name.slice(first.length) : name;
}

/**
 * 从只有一家 provider 接受的拼写指认系统。
 * @param names - 模型写的修饰键或按键名。
 * @returns 所属系统；所有名字都通用时返回 undefined。
 */
export function keyPlatformOf(names: readonly string[]): CuaKeyPlatform | undefined {
  for (const name of names) {
    const platform = PLATFORM_SPELLINGS[name.toLowerCase()];
    if (platform !== undefined) return platform;
  }
  return undefined;
}

/**
 * 按键盘印字命名一个键。按键名在每种显示语言里都保持英文。
 * @param name - 模型写的按键或修饰键名。
 * @param platform - 适用的键盘系统。
 * @returns 大写字母、约定的键名，或原样首字母大写。
 */
export function keyName(name: string, platform: CuaKeyPlatform): string {
  const key = name.toLowerCase();
  const modifier = MODIFIERS[key];
  if (modifier !== undefined) return MODIFIER_NAMES[platform][modifier];
  if (/^f\d{1,2}$/u.test(key)) return key.toUpperCase();
  if (key.startsWith("kp_")) {
    const keypad = key.slice("kp_".length);
    return `${KEYPAD} ${KEYPAD_KEYS[keypad] ?? capitalize(keypad)}`;
  }
  return PLATFORM_KEYS[platform][key] ?? SHARED_KEYS[key] ?? capitalize(name);
}

/** 按系统习惯顺序排列按住的修饰键；重复与别名合并，未知名字按原样跟随。 */
function modifierParts(modifiers: readonly string[], platform: CuaKeyPlatform): string[] {
  const held = new Set(modifiers.map((name) => MODIFIERS[name.toLowerCase()]));
  const known = MODIFIER_ORDER[platform]
    .filter((modifier) => held.has(modifier))
    .map((modifier) => MODIFIER_NAMES[platform][modifier]);
  const unknown = modifiers
    .filter((name) => MODIFIERS[name.toLowerCase()] === undefined)
    .map(capitalize);
  return [...new Set([...known, ...unknown])];
}

/** Windows 用加号连接所有部分；macOS 直接连写符号，并在 Fn 这类词后留一个空格。 */
function join(parts: readonly string[], platform: CuaKeyPlatform): string {
  if (platform === "windows") return parts.join("+");
  return parts
    .map((part, index) =>
      index < parts.length - 1 && /^[\p{L}\p{N}]/u.test(part) ? `${part} ` : part,
    )
    .join("");
}

/**
 * 写一次按键：macOS 是 `⇧⌘S`，Windows 是 `Ctrl+Shift+S`。
 * @param modifiers - 模型写的修饰键名。
 * @param key - 模型写的按键名。
 * @param platform - 适用的键盘系统。
 * @returns 修饰键之后跟按键名。
 */
export function keyChord(
  modifiers: readonly string[],
  key: string,
  platform: CuaKeyPlatform,
): string {
  return join([...modifierParts(modifiers, platform), keyName(key, platform)], platform);
}

/**
 * 在动作标签前缀上动作期间按住的修饰键：macOS `⌘ Click`，Windows `Ctrl+Click`。
 * @param modifiers - 模型写的修饰键名。
 * @param label - 已本地化的动作标签。
 * @param platform - 适用的键盘系统。
 * @returns 没有按住修饰键时只有标签。
 */
export function modifiedLabel(
  modifiers: readonly string[],
  label: string,
  platform: CuaKeyPlatform,
): string {
  const parts = modifierParts(modifiers, platform);
  if (parts.length === 0) return label;
  return platform === "windows" ? join([...parts, label], platform) : `${join(parts, platform)} ${label}`;
}
