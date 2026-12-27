/** 生成媒体离线预览产物：npm run build:scripts && node build/preview-media-frames.mjs。 */
import { writeFileSync } from "node:fs";
import { buildPreviewMediaFixture, renderPreviewMediaFixture } from "./previewMediaFrames";

const outfile = "test/preview/media-frames.json";
writeFileSync(outfile, renderPreviewMediaFixture(await buildPreviewMediaFixture()), "utf8");
console.log(`媒体预览帧已写入 ${outfile}`);
