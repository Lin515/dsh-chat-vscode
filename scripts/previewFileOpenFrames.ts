/**
 * 文件打开偏好预览帧的纯生成逻辑（真实宿主判据 → `test/preview/file-open-preference-frames.json`）。
 *
 * 预览页不手写扩展名清单、已记忆方式或可用方式：`available` 取自宿主
 * `fileOpenChoices`，其余字段取自宿主 `fileOpenPreferenceFromStored`，与
 * `ChatController.currentFileOpenPreference` 的组装同源。
 *
 * 录制非远端的 win32 / darwin / linux 与远端（Windows 宿主）四份：
 * - 非远端按平台带「系统默认程序」，Windows 另带「用其他程序打开」；
 * - 远端不提供系统程序；两种 VS Code 方式与 Host 文件管理器定位仍可选。
 *
 * 纯模块、无顶层副作用：CLI 入口是 [previewFileOpenFramesCli.ts](<previewFileOpenFramesCli.ts>)。
 */
import { fileOpenChoices } from "../src/dsh/externalOpen";
import { EMPTY_FILE_OPEN_PREFERENCE, fileOpenPreferenceFromStored } from "../src/dsh/fileOpenPreferences";
import type { FileOpenPreference } from "../src/shared/fileOpen";

/** 录制过的平台形态：`remote` 表示 Windows 宿主的远端窗口（远端结果与平台无关）。 */
export type PreviewFileOpenPlatform = "win32" | "darwin" | "linux" | "remote";

/** 录制过的平台顺序（即夹具里 `frames` 的键顺序）。 */
export const PREVIEW_FILE_OPEN_PLATFORMS: readonly PreviewFileOpenPlatform[] = Object.freeze([
  "win32",
  "darwin",
  "linux",
  "remote",
]);

/** 宿主实际下发的 `fileOpen/preference` 帧。 */
export interface PreviewFileOpenPreferenceFrame {
  readonly type: "fileOpen/preference";
  readonly preference: FileOpenPreference;
}

/** 预览夹具的完整形状。 */
export interface PreviewFileOpenPreferenceFixture {
  readonly generatedBy: "scripts/previewFileOpenFramesCli.ts";
  readonly view: "file-open-preference-frames";
  readonly frames: Readonly<Record<PreviewFileOpenPlatform, PreviewFileOpenPreferenceFrame>>;
}

/**
 * 按真实宿主逻辑生成四份默认偏好的 `fileOpen/preference` 帧。
 *
 * 输入只有「宿主平台 + 是否远端 + 默认存储值」：默认存储值是没有自定义增删、
 * 没有用户覆盖、`openRealFileOnClick` 为假；预览的 `?realClick=1` 只在消费端
 * 改这一位，不重新拼整份偏好。
 */
export function buildPreviewFileOpenPreferenceFixture(): PreviewFileOpenPreferenceFixture {
  const frame = (platform: NodeJS.Platform, remote: boolean): PreviewFileOpenPreferenceFrame => ({
    type: "fileOpen/preference",
    preference: fileOpenPreferenceFromStored(EMPTY_FILE_OPEN_PREFERENCE, fileOpenChoices(platform, remote)),
  });
  return {
    generatedBy: "scripts/previewFileOpenFramesCli.ts",
    view: "file-open-preference-frames",
    frames: {
      win32: frame("win32", false),
      darwin: frame("darwin", false),
      linux: frame("linux", false),
      remote: frame("win32", true),
    },
  };
}

/** 夹具的磁盘文本：生成器与离线断言共用同一份序列化，保证可逐字复现。 */
export function renderPreviewFileOpenPreferenceFixture(
  fixture: PreviewFileOpenPreferenceFixture = buildPreviewFileOpenPreferenceFixture(),
): string {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}
