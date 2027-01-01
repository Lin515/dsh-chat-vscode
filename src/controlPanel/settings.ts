/**
 * 控制面板编辑的「共享设置」：读取判据、逐字段校验与写回作用域（纯函数，不依赖 vscode）。
 *
 * 面板改的是**同一份原生设置**（`dshChat.*`）：这里不另存偏好、不维护第二份值。
 * 设置形状、键清单与作用域直接复用面板契约 `src/shared/controlPanel.ts` 的那一份。
 * 宿主每次写回都按本文件重新校验 —— webview 发来的字段一律当作外部输入。
 *
 * 作用域是安全边界（见 AGENTS.md 的「安全」）：
 * - 决定命令执行、凭据去向与 TLS 信任的设置是 `machine`，只能写用户级（Global）；
 * - `autoConnect` 是 `window`，保留已有的工作区覆盖：显式写过工作区就继续写工作区，
 *   否则写用户级，不把用户的工作区覆盖悄悄盖掉或绕过。
 */
import { isAbsolute } from "node:path";
import { IDLE_SEC_DEFAULT, IDLE_SEC_MAX, IDLE_SEC_MIN } from "../dsh/supervisorProtocol";
import { isMultiline } from "../shared/serviceSettings";
import type { ServiceSettings } from "../dsh/supervisorManager";
import {
  CONTROL_PANEL_SETTING_KEYS,
  CONTROL_PANEL_SETTING_SCOPES,
  type ControlPanelSettingKey,
  type ControlPanelSettings,
} from "../shared/controlPanel";

export { CONTROL_PANEL_SETTING_KEYS };
export type { ControlPanelSettingKey, ControlPanelSettings };

export type ControlPanelSettingValue = ControlPanelSettings[ControlPanelSettingKey];

/**
 * 配置读取器：只需要 `WorkspaceConfiguration.get` 这一面。
 * 单独定义是为了让校验与写回判据可以脱离 vscode 离线断言。
 */
export interface SettingsReader {
  get<T>(key: string): T | undefined;
}

/**
 * 从原生配置读出面板展示的当前值。
 *
 * `get<T>` 只是类型断言，**不做运行时校验**：用户在 settings.json 里把布尔写成字符串
 * 是合法的 JSON 编辑。这里逐项按运行时类型取值，错类型回落到清单默认值，避免一个坏
 * 配置把控制面板或配置监听打断（旧值由管理器按自己的口径处理，不在展示层抛异常）。
 */
export function readControlPanelSettings(reader: SettingsReader): ControlPanelSettings {
  const bool = (key: string, fallback: boolean): boolean => {
    const value = reader.get<unknown>(key);
    return typeof value === "boolean" ? value : fallback;
  };
  const text = (key: string): string => {
    const value = reader.get<unknown>(key);
    return typeof value === "string" ? value : "";
  };
  const idle = reader.get<unknown>("supervisorIdleSec");
  return {
    autoConnect: bool("autoConnect", true),
    command: text("command"),
    url: text("url"),
    desktopExecutable: text("desktopExecutable"),
    supervisorIdleSec: typeof idle === "number" && Number.isFinite(idle) ? idle : IDLE_SEC_DEFAULT,
    internalCaFile: text("internalCaFile"),
    externalCaFile: text("externalCaFile"),
    trustSystemCertificates: bool("trustSystemCertificates", true),
  };
}

/**
 * 读出一份完整的服务设置：配置事件与面板写入后都用它交给 `server.updateServiceSettings`。
 * `group` 由调用方按「只按 command 算」的分组键给出，不在这里重算第二套。
 */
export function readServiceSettings(reader: SettingsReader, group: string): ServiceSettings {
  const settings = readControlPanelSettings(reader);
  return {
    command: settings.command,
    url: settings.url,
    desktopExecutable: settings.desktopExecutable,
    internalCaFile: settings.internalCaFile,
    externalCaFile: settings.externalCaFile,
    trustSystemCertificates: settings.trustSystemCertificates,
    idleSec: settings.supervisorIdleSec,
    group,
  };
}

export function isControlPanelSettingKey(value: unknown): value is ControlPanelSettingKey {
  return (
    typeof value === "string" &&
    (CONTROL_PANEL_SETTING_KEYS as readonly string[]).includes(value)
  );
}

/** 面板一次只提交一项设置；这是它的值被拒绝的原因（宿主归并成契约里的 code 回传）。 */
export type SettingRejectionCode =
  | "unknownSetting"
  | "invalidType"
  | "tooLong"
  | "controlCharacter"
  | "invalidUrl"
  | "invalidPath"
  | "outOfRange";

export type SettingValidation =
  | { ok: true; value: ControlPanelSettingValue }
  | { ok: false; code: SettingRejectionCode };

const MAX_URL_LENGTH = 2048;
const MAX_PATH_LENGTH = 4096;
const MAX_COMMAND_LENGTH = 8192;
/** 地址和路径拒绝所有控制字符；启动命令允许行内制表符。 */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** 校验面板提交的一项设置，文本去掉首尾空白后写回。 */
export function validateControlPanelSetting(key: unknown, value: unknown): SettingValidation {
  if (!isControlPanelSettingKey(key)) return { ok: false, code: "unknownSetting" };
  switch (key) {
    case "autoConnect":
    case "trustSystemCertificates":
      return typeof value === "boolean"
        ? { ok: true, value }
        : { ok: false, code: "invalidType" };
    case "supervisorIdleSec":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, code: "invalidType" };
      }
      if (!Number.isInteger(value) || value < IDLE_SEC_MIN || value > IDLE_SEC_MAX) {
        return { ok: false, code: "outOfRange" };
      }
      return { ok: true, value };
    case "command": {
      if (typeof value !== "string") return { ok: false, code: "invalidType" };
      if (value.length > MAX_COMMAND_LENGTH) return { ok: false, code: "tooLong" };
      if (isMultiline(value) || value.includes("\u0000")) return { ok: false, code: "controlCharacter" };
      return { ok: true, value: value.trim() };
    }
    case "url": {
      if (typeof value !== "string") return { ok: false, code: "invalidType" };
      const url = value.trim();
      if (url.length === 0) return { ok: true, value: "" };
      if (url.length > MAX_URL_LENGTH) return { ok: false, code: "tooLong" };
      if (CONTROL_CHARACTERS.test(url)) return { ok: false, code: "controlCharacter" };
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return { ok: false, code: "invalidUrl" };
      }
      // 只接受 HTTP(S) 根地址：不带用户信息、查询串或片段（令牌与登录链接不能写进设置）。
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, code: "invalidUrl" };
      }
      if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
        return { ok: false, code: "invalidUrl" };
      }
      return { ok: true, value: url };
    }
    case "desktopExecutable": {
      if (typeof value !== "string") return { ok: false, code: "invalidType" };
      const path = value.trim();
      if (path.length > MAX_PATH_LENGTH) return { ok: false, code: "tooLong" };
      if (CONTROL_CHARACTERS.test(path)) return { ok: false, code: "controlCharacter" };
      return { ok: true, value: path };
    }
    case "internalCaFile":
    case "externalCaFile": {
      if (typeof value !== "string") return { ok: false, code: "invalidType" };
      const path = value.trim();
      if (path.length === 0) return { ok: true, value: "" };
      if (path.length > MAX_PATH_LENGTH) return { ok: false, code: "tooLong" };
      if (CONTROL_CHARACTERS.test(path)) return { ok: false, code: "controlCharacter" };
      // 相对路径按扩展宿主进程的 cwd 解析，换一个宿主目录就指向别处；只收绝对路径。
      if (!isAbsolute(path)) return { ok: false, code: "invalidPath" };
      return { ok: true, value: path };
    }
  }
}

/** 一项配置在各作用域里显式写下的值（VS Code `WorkspaceConfiguration.inspect` 的形状子集）。 */
export interface SettingInspection {
  globalValue?: unknown;
  workspaceValue?: unknown;
}

export type SettingWriteScope = "global" | "workspace";

/**
 * `autoConnect` 该写回哪一层（`window` 作用域，保留已有工作区覆盖选择）。
 *
 * VS Code 的 `window` 设置只有「工作区 > 用户」两层可写（多根文件夹不覆盖 window 级
 * 配置）：只改 Global 会被已有工作区覆盖压住，面板上看起来「改了没生效」；为了让它
 * 生效去写工作区又会把覆盖位置挪走。所以写回**当前最具体的那一层显式值**；
 * 哪一层都没写过才落到用户级。
 */
export function autoConnectWriteScope(inspected: SettingInspection | undefined): SettingWriteScope {
  if (inspected?.workspaceValue !== undefined) return "workspace";
  return "global";
}

/** 哪些设置走管理器热更新（除自动连接许可外的七项）；作用域由契约的 `CONTROL_PANEL_SETTING_SCOPES` 给出。 */
export function isServiceSettingKey(key: ControlPanelSettingKey): boolean {
  return key !== "autoConnect";
}

/** 写回目标层是否合法：machine 级设置只许写用户级；window 级才可按 `autoConnectWriteScope` 选层。 */
export function writeScopeFor(
  key: ControlPanelSettingKey,
  inspected: SettingInspection | undefined,
): SettingWriteScope {
  return CONTROL_PANEL_SETTING_SCOPES[key] === "window" ? autoConnectWriteScope(inspected) : "global";
}
