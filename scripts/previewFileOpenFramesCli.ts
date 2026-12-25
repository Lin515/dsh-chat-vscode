/**
 * 文件打开偏好预览夹具的显式生成入口（零 token、离线、不碰真实 DSH）。
 *
 * 只在显式调用时运行：把真实宿主判据生成的四份 `fileOpen/preference` 帧写到
 * `test/preview/file-open-preference-frames.json`。预览页与离线断言只读这份产物。
 *
 * 用法（仓库根目录，先构建脚本）：
 *   npm run build:scripts
 *   node build/preview-file-open-frames.mjs
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildPreviewFileOpenPreferenceFixture,
  renderPreviewFileOpenPreferenceFixture,
} from "./previewFileOpenFrames";

const outfile = resolve("test/preview/file-open-preference-frames.json");
writeFileSync(outfile, renderPreviewFileOpenPreferenceFixture(buildPreviewFileOpenPreferenceFixture()), "utf8");
console.log(`preview file-open preference frames written: ${outfile}`);
