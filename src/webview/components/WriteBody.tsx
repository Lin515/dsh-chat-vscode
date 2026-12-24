import { useRef } from "react";
import type { DiffHunkView, DiffLayout } from "../../shared/chat";
import { languageForPath } from "../markdown/highlight";
import type { WritePreview } from "../writePreview";
import { useTexts } from "../texts";
import { DiffView } from "./Diff";
import { CodeText } from "./HighlightedText";
import { CopyButton } from "./CopyButton";
import { useSelectionFreeze } from "./primitives";
import { ToolSection } from "./ToolLayout";

/**
 * write 原文与既有 diff 共用外层的唯一 `.row-body.tool-detail`，各自是其中一个
 * `.tool-section`；`ref` 始终挂在真正滚动的 `.tool-section-body` 上，划选期间
 * 连同呈现方式一并冻结，运行中由该段的 `useStickyBody` 贴底。
 */
export function WriteBody({ preview, diff, layout, active, openedWhileActive, path }: {
  preview?: WritePreview;
  diff?: DiffHunkView[];
  layout?: DiffLayout;
  /** 工具还在运行：预览保持纯文，diff 也不着色。 */
  active: boolean;
  openedWhileActive: boolean;
  /** 参数里的目标文件路径：只在 hunk 没有 path 时作为语言回退。 */
  path?: string;
}) {
  const texts = useTexts();
  const ref = useRef<HTMLDivElement>(null);
  const shown = useSelectionFreeze(ref, { preview, diff, layout });
  const hasDiff = Boolean(shown.diff?.length);
  const lang = languageForPath(path);
  if (hasDiff && shown.diff) {
    return (
      <DiffView
        hunks={shown.diff}
        layout={shown.layout}
        unified
        phase={active ? "streaming" : "settled"}
        {...(lang === undefined ? {} : { fallbackLang: lang })}
        bodyRef={ref}
        active={active}
        openedWhileActive={openedWhileActive}
      />
    );
  }
  return (
    <ToolSection
      className="io-section write-preview"
      headClassName="io-head"
      titleClassName="io-label"
      title={texts.toolWritePreview}
      actions={
        (shown.preview?.text ?? "") !== "" ? (
          <CopyButton text={shown.preview?.text ?? ""} />
        ) : undefined
      }
      bodyClassName="io-body"
      bodyRef={ref}
      active={active}
      openedWhileActive={openedWhileActive}
    >
      <span className="row-running-hint">
        {shown.preview?.complete ? texts.toolWritePreviewHint : texts.toolWritePreviewPartialHint}
      </span>
      <CodeText
        className="io-text mono"
        text={shown.preview?.text ?? ""}
        active={!active}
        {...(lang === undefined ? {} : { lang })}
      />
    </ToolSection>
  );
}
