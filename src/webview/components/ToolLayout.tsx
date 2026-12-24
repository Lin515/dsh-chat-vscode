/**
 * 工具展开体的统一布局：一个 `.row-body.tool-detail` 外框，框内按 `.tool-section` 分区。
 *
 * - 每个 section 的抬头（`.tool-section-head`）在滚动区之外，正文（`.tool-section-body`）
 *   自己限高滚动；长内容不会把标题卷走，也不会把整块外框撑成一个滚动区。
 * - 相邻 section 的横线、外框宽度与内边距全部由 `styles/app.css` 的 `.tool-detail`
 *   与 `.tool-section` 规则负责，组件只产出结构。
 * - 每个 section 的正文 ref 由本组件持有并交给 `useStickyBody`：运行中的段贴底，
 *   已结束的段置顶，用户上滑后不再抢滚动位置；调用方需要选区冻结时可传 `bodyRef`。
 */
import { useRef, type ReactNode, type RefObject } from "react";
import { useStickyBody } from "./primitives";
import { CopyButton } from "./CopyButton";

export function ToolSection({
  className,
  headClassName,
  head,
  title,
  titleClassName,
  actions,
  actionsClassName,
  children,
  footer,
  bodyClassName,
  bodyRef,
  rootRef,
  active = false,
  openedWhileActive = false,
}: {
  className?: string;
  headClassName?: string;
  /** 自定义完整抬头；给出时忽略 title / actions。 */
  head?: ReactNode;
  title?: ReactNode;
  titleClassName?: string;
  actions?: ReactNode;
  actionsClassName?: string;
  children?: ReactNode;
  /** 滚动区之后的固定动作（例如代码块的折展按钮），不随正文滚动。 */
  footer?: ReactNode;
  bodyClassName?: string;
  bodyRef?: RefObject<HTMLDivElement>;
  /** 整个分区的根元素 ref（宽度观察等）。 */
  rootRef?: RefObject<HTMLElement>;
  /** 这一段是否仍在增长（运行中）。 */
  active?: boolean;
  /** 用户点开节点时它是否还在跑：决定新出现的段贴底还是置顶。 */
  openedWhileActive?: boolean;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = bodyRef ?? ownRef;
  useStickyBody(ref, true, active, openedWhileActive);
  const hasHead = head !== undefined || title !== undefined || (actions !== undefined && actions !== null);
  return (
    <section ref={rootRef} className={`tool-section${className ? ` ${className}` : ""}`}>
      {hasHead ? (
        <div className={`tool-section-head${headClassName ? ` ${headClassName}` : ""}`}>
          {head !== undefined ? (
            head
          ) : (
            <>
              {title !== undefined ? (
                <span className={`tool-section-title${titleClassName ? ` ${titleClassName}` : ""}`}>{title}</span>
              ) : null}
              {actions !== undefined && actions !== null ? (
                <div className={`tool-section-actions${actionsClassName ? ` ${actionsClassName}` : ""}`}>
                  {actions}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      <div ref={ref} className={`tool-section-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>
        {children}
      </div>
      {footer}
    </section>
  );
}

/**
 * 通用输入 / 输出段：抬头是 `.io-head` + `.io-label`，正文是 `.io-body`。
 * 复制按钮只属于这一段的抬头；`copyText` 为空或未给时整枚不渲染。
 */
export function IoSection({
  label,
  copyText,
  copyTitle,
  className,
  bodyClassName,
  bodyRef,
  active,
  openedWhileActive,
  children,
}: {
  label: string;
  copyText?: string;
  copyTitle?: string;
  className?: string;
  bodyClassName?: string;
  bodyRef?: RefObject<HTMLDivElement>;
  active?: boolean;
  openedWhileActive?: boolean;
  children: ReactNode;
}) {
  const actions =
    copyText !== undefined && copyText !== "" ? (
      <CopyButton text={copyText} title={copyTitle} />
    ) : undefined;
  return (
    <ToolSection
      className={`io-section${className ? ` ${className}` : ""}`}
      headClassName="io-head"
      titleClassName="io-label"
      title={label}
      actions={actions}
      bodyClassName={`io-body${bodyClassName ? ` ${bodyClassName}` : ""}`}
      bodyRef={bodyRef}
      active={active}
      openedWhileActive={openedWhileActive}
    >
      {children}
    </ToolSection>
  );
}
