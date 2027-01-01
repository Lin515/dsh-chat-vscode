/**
 * 控制面板预览夹具的显式生成入口（离线、不启动真实 DSH）。
 *
 * 把真实宿主 `buildControlPanelViewState` 生成的双语状态写到
 * `test/preview/control-panel-frames.json`。预览页与离线断言只读这份产物。
 *
 * 用法（仓库根目录，先构建脚本）：
 *   npm run build:scripts
 *   node build/preview-control-panel-frames.mjs
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildPreviewControlPanelFrames,
  renderPreviewControlPanelFrames,
} from "./previewControlPanelFrames";

const outfile = resolve("test/preview/control-panel-frames.json");
writeFileSync(outfile, renderPreviewControlPanelFrames(buildPreviewControlPanelFrames()), "utf8");
console.log(`preview control-panel frames written: ${outfile}`);
