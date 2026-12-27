/**
 * 文件类工具节点的专用视图（官方 rc.4 的 `ReadImageRow` / `FileMutationRow` /
 * `PresentRow` 在本扩展的落地）：
 *
 * - `ImageToolCard`：`read_image` 的图库 + 解析路径 + 每张图的权威尺寸（被缩小过时
 *   同时给出原始尺寸）+ 信封之外的额外文本（官方 `imageCardModel`）；
 * - `PatchTargets`：`apply_patch` 展开体里的逐文件目标。多文件 / 移动的摘要在
 *   折叠行上保持纯文本（扩展的行头本身是一个按钮，不能再嵌套按钮），展开后逐个
 *   列出可打开的目标；删除与移动的源路径只显示文字。普通单击把下方 diff 正文滚到
 *   该文件的第一条 hunk，其余修饰键档按文件链接分派打开文件；没有对应 diff 的目标
 *   （例如新增文件）普通单击也按文件链接分派打开。图标按普通单击去向区分：可跳转
 *   的目标用向下跳转图标，直接打开的目标保持外链图标；
 * - `PresentBody`：`present` 展开后的原始结果正文（官方 `PresentRow` 的 `<pre>`）。
 *
 * 样式在独立的 `styles/tool-files.css`（由入口统一导入）。
 */
import { type CSSProperties } from "react";
import type { ToolCardView, ToolFileTargetView } from "../../shared/chat";
import { PATCH_TARGET_MOVE } from "../../shared/toolPath";
import { post } from "../bridge";
import { useFileOpenPorts } from "../fileOpenPolicyContext";
import { fileOpenFrame } from "../fileOpenPort";
import { IconExternal, IconJumpToDiff } from "../icons";
import type { PatchDiffJumpPort } from "../patchDiffJump";
import { useTexts } from "../texts";
import { ImageGallery } from "./Images";
import { CopyButton } from "./CopyButton";

/**
 * 官方单图展示框（`singleFit`）：长边 240dp，渲染宽高比钳到 [0.25, 4]（超出部分
 * 由 `object-fit: cover` 裁掉），不把原图放大到超过固有尺寸；裁切锚点保住高图顶部、
 * 宽图左侧。多图仍走官方固定 64dp 方图。
 */
function singleFit(
  dimensions: { width: number; height: number } | undefined,
): { width: number; height: number; objectPosition: string } {
  if (dimensions === undefined || !(dimensions.width > 0) || !(dimensions.height > 0)) {
    return { width: 240, height: 240, objectPosition: "center" };
  }
  const natural = dimensions.width / dimensions.height;
  const ratio = Math.min(4, Math.max(0.25, natural));
  const box = ratio >= 1 ? { width: 240, height: 240 / ratio } : { width: 240 * ratio, height: 240 };
  const scale = Math.min(1, dimensions.width / box.width, dimensions.height / box.height);
  return {
    width: Math.max(1, Math.round(box.width * scale)),
    height: Math.max(1, Math.round(box.height * scale)),
    objectPosition: natural < 0.25 ? "center top" : natural > 4 ? "left center" : "center",
  };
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
  const shown = (images ?? [])
    .map((src, index) => ({ src, ref: card.images[index] }))
    .filter((entry) => entry.src !== "");
  const single = shown.length === 1 ? singleFit(shown[0].ref) : undefined;
  const fitStyle = single === undefined
    ? undefined
    : ({
        "--tool-image-fit-width": `calc(${single.width} * var(--dp))`,
        "--tool-image-fit-height": `calc(${single.height} * var(--dp))`,
        "--tool-image-fit-position": single.objectPosition,
      } as CSSProperties);
  const sources = shown.map(({ src, ref }) => ({
    src,
    ...(ref === undefined ? {} : { width: ref.width, height: ref.height }),
  }));
  return (
    <section className="tool-section tool-card is-image">
      {card.extraText !== undefined && card.extraText !== "" ? (
        <div className="tool-section-head">
          <div className="tool-section-actions">
            <CopyButton text={card.extraText} />
          </div>
        </div>
      ) : null}
      <div className="tool-section-body tool-image-body is-media" style={fitStyle}>
        {shown.length > 0 ? <ImageGallery alt={texts.toolImageAlt} sources={sources} /> : null}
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
    </section>
  );
}

/** `apply_patch` 展开体里的文件目标列表。 */
export function PatchTargets({
  targets,
  jump,
}: {
  targets: readonly ToolFileTargetView[];
  /** 同一个工具行里的 diff 导航端口；缺席时按无对应 diff 的直接打开处理。 */
  jump?: PatchDiffJumpPort;
}) {
  const { patchTarget: fileOpen } = useFileOpenPorts();
  return (
    <div className="tool-patch-targets">
      {targets.map((target) => {
        if (target.filePath === undefined) {
          return (
            <span className="tool-patch-target" key={target.id}>
              {target.from === undefined ? null : (
                <>
                  <span className="tool-patch-from">{target.from}</span>
                  {PATCH_TARGET_MOVE}
                </>
              )}
              <span className="tool-patch-static">{target.label}</span>
            </span>
          );
        }
        const filePath = target.filePath;
        const jumpable = jump?.canJump(target) === true;
        return (
          <span className="tool-patch-target" key={target.id}>
            {target.from === undefined ? null : (
              <>
                <span className="tool-patch-from">{target.from}</span>
                {PATCH_TARGET_MOVE}
              </>
            )}
            <button
              type="button"
              className="lump-btn tool-patch-link"
              title={fileOpen.title(filePath, jumpable, filePath)}
              onClick={(event) => {
                const action = fileOpen.action(event, jumpable, filePath);
                if (action.kind === "jump") {
                  jump?.jump(target);
                  return;
                }
                post(fileOpenFrame(
                  filePath,
                  undefined,
                  action.intent,
                  { diff: false },
                ));
              }}
            >
              {jumpable
                ? <IconJumpToDiff size={12} data-icon="jump-to-diff" />
                : <IconExternal size={12} data-icon="open-file" />}
              {target.label}
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** `present` 展开后的原始结果正文（官方 `PresentRow` 的 `<pre>`）。 */
export function PresentBody({ details }: { details: string }) {
  return <pre className="tool-present-output mono">{details}</pre>;
}
