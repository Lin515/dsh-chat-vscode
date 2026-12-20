/**
 * 文件类工具节点的专用视图（官方 rc.4 的 `ReadImageRow` / `FileMutationRow` /
 * `PresentRow` 在本扩展的落地）：
 *
 * - `ImageToolCard`：`read_image` 的图库 + 解析路径 + 每张图的权威尺寸（被缩小过时
 *   同时给出原始尺寸）+ 信封之外的额外文本（官方 `imageCardModel`）；
 * - `PatchTargets`：`apply_patch` 展开体里的逐文件目标。多文件 / 移动的摘要在
 *   折叠行上保持纯文本（扩展的行头本身是一个按钮，不能再嵌套按钮），展开后逐个
 *   列出可打开的目标；删除与移动的源路径只显示文字；
 * - `PresentBody`：`present` 展开后的原始结果正文（官方 `PresentRow` 的 `<pre>`）。
 *
 * 样式在独立的 `styles/tool-files.css`（由入口统一导入）。
 */
import { Fragment, type MouseEvent } from "react";
import type { ToolCardView, ToolFileTargetView } from "../../shared/chat";
import { PATCH_TARGET_MOVE } from "../../shared/toolPath";
import { post } from "../bridge";
import { realFileRequested } from "../fileLinks";
import { IconExternal } from "../icons";
import { altLabel, modifierLabel } from "../modifierLabel";
import { useTexts } from "../texts";
import { ImageGallery } from "./Images";

/** 与 Rows.tsx 里现有文件芯片同口径：默认看改动，Ctrl/Cmd/Shift 直接只读打开，Alt 打开真实文件。 */
function wantsChanges(event: MouseEvent<HTMLButtonElement>): boolean {
  return !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);
}

/** `read_image` 的图片卡（官方 `ReadImageRow` 的卡体）。 */
export function ImageToolCard({
  card,
  images,
}: {
  card: Extract<ToolCardView, { kind: "image" }>;
  images: string[] | undefined;
}) {
  const texts = useTexts();
  const sources = (images ?? []).map((src, index) => ({
    src,
    ...(card.images[index] === undefined ? {} : { width: card.images[index].width, height: card.images[index].height }),
  }));
  const hasImage = sources.some((source) => source.src !== "");
  return (
    <div className="tool-card is-image">
      <div className="tool-image-body">
        {hasImage ? <ImageGallery alt={texts.toolImageAlt} sources={sources} /> : null}
        <div className="tool-image-meta">
          <div className="tool-image-path">{card.path}</div>
          {card.images.map((image, index) => (
            <div className="tool-image-size" key={index}>
              {image.originalDimensions === undefined
                ? texts.toolImageSize(image.width, image.height, image.bytes)
                : texts.toolImageSizeDownscaled(
                    image.width,
                    image.height,
                    image.originalDimensions.width,
                    image.originalDimensions.height,
                    image.bytes,
                  )}
            </div>
          ))}
        </div>
        {card.extraText !== undefined ? <div className="tool-image-extra">{card.extraText}</div> : null}
      </div>
    </div>
  );
}

/** `apply_patch` 展开体里的文件目标列表。 */
export function PatchTargets({ targets }: { targets: readonly ToolFileTargetView[] }) {
  const texts = useTexts();
  const readonlyHint = texts.readonlyCopyHint(modifierLabel());
  const realHint = texts.toolOpenFileHint(altLabel());
  const open = (event: MouseEvent<HTMLButtonElement>, path: string) => {
    post({
      type: "openFile",
      path,
      diff: wantsChanges(event),
      ...(realFileRequested(event) ? { real: true } : {}),
    });
  };
  return (
    <div className="tool-patch-targets">
      {targets.map((target, index) => (
        <Fragment key={target.id}>
          {index > 0 ? <span className="tool-patch-separator">,</span> : null}
          <span className="tool-patch-target">
            {target.from === undefined ? null : (
              <>
                <span className="tool-patch-from">{target.from}</span>
                {PATCH_TARGET_MOVE}
              </>
            )}
            {target.filePath === undefined ? (
              <span className="tool-patch-static">{target.label}</span>
            ) : (
              <button
                type="button"
                className="lump-btn tool-patch-link"
                title={`${target.filePath}\n${readonlyHint}\n${realHint}`}
                onClick={(event) => open(event, target.filePath as string)}
              >
                <IconExternal size={12} />
                {target.label}
              </button>
            )}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

/** `present` 展开后的原始结果正文（官方 `PresentRow` 的 `<pre>`）。 */
export function PresentBody({ details }: { details: string }) {
  return <pre className="tool-present-output mono">{details}</pre>;
}
