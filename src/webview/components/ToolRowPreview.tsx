/**
 * 收起工具行尾部的缩略图汇总（官方 `InlineImages` 的落地）：
 * - 去重后最多画三张；容器窄到 460dp 时只留第一张与 `+N`；
 * - 网络图懒加载且不带 Referer，加载失败后从组里移除；本地结果图进入视口后才解码，
 *   失败给重试按钮；
 * - 悬停 200ms 或键盘聚焦显示放大预览（portal 到 body，不被行裁切）；
 * - 单击本地图打开原图浮层，单击网络图打开来源页（在新标签页）。
 *
 * 附件挂在行头切换按钮之外（`Row` 的 `headerAccessory`），因此这些点击不会触发行开合。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { openImagePreview } from "../imagePreview";
import { IconRefresh } from "../icons";
import { useTexts, type Texts } from "../texts";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { MAGNIFY_DELAY_MS, PREVIEW_VISIBLE_IMAGES, useSeen, type ToolRowPreviewImage } from "../toolRowPreview";

const VIEWPORT_MARGIN = 8;
const NONE_FAILED: ReadonlySet<string> = new Set();

interface TriggerProps {
  onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

/** 悬停 / 键盘聚焦的放大预览：固定定位的 portal 卡片，滚动或尺寸变化时关闭。 */
function MagnifyCard({
  anchorRef,
  src,
  name,
  remote,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  src: string;
  name: string;
  remote: boolean;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);
  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const card = cardRef.current;
    if (!anchor || !card || typeof window === "undefined") return;
    const anchorRect = anchor.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const width = cardRect.width || card.offsetWidth;
    const height = cardRect.height || card.offsetHeight;
    let left = anchorRect.left + anchorRect.width / 2 - width / 2;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, window.innerWidth - width - VIEWPORT_MARGIN));
    let top = anchorRect.top - height - VIEWPORT_MARGIN;
    if (top < VIEWPORT_MARGIN) top = anchorRect.bottom + VIEWPORT_MARGIN;
    setPlaced((previous) =>
      previous !== null && Math.abs(previous.left - left) < 0.5 && Math.abs(previous.top - top) < 0.5
        ? previous
        : { left, top },
    );
  }, [anchorRef]);
  useLayoutEffect(() => {
    place();
  }, [place, src, name]);
  return (
    <div
      ref={cardRef}
      className="trp-card"
      role="tooltip"
      style={placed === null ? { visibility: "hidden" } : { left: placed.left, top: placed.top }}
    >
      <img
        src={src}
        alt=""
        referrerPolicy={remote ? "no-referrer" : undefined}
        draggable={false}
        onLoad={place}
      />
      {name !== "" ? <span className="trp-caption">{name}</span> : null}
    </div>
  );
}

// 整个 webview 同时只允许一张放大图；键盘切换时也要撤销另一行尚未到期的悬停。
let dismissMagnify: (() => void) | undefined;

/** 一个缩略图的悬停 / 聚焦放大状态与触发属性。 */
function useMagnify(anchorRef: RefObject<HTMLElement | null>, src: string, name: string, remote: boolean) {
  const [phase, setPhase] = useState<"waiting" | "open" | null>(null);
  const close = useCallback(function dismiss() {
    if (dismissMagnify === dismiss) dismissMagnify = undefined;
    setPhase(null);
  }, []);
  const claim = useCallback((next: "waiting" | "open") => {
    if (dismissMagnify !== close) dismissMagnify?.();
    dismissMagnify = close;
    setPhase(current => current === "open" ? current : next);
  }, [close]);
  useEffect(() => () => {
    if (dismissMagnify === close) dismissMagnify = undefined;
  }, [close]);
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => {
      if (dismissMagnify === close) setPhase("open");
    }, MAGNIFY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [phase, close]);
  useEscapeLayer(ESC_LAYER.floating, phase === "open", close);
  useEffect(() => {
    if (phase === null) return;
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [phase, close]);
  const triggerProps = useMemo<TriggerProps>(() => ({
    onPointerEnter: (event) => {
      if (event.pointerType !== "touch") claim("waiting");
    },
    onPointerLeave: close,
    onFocus: () => claim("open"),
    onBlur: close,
  }), [claim, close]);
  const card = phase === "open" && typeof document !== "undefined"
    ? createPortal(<MagnifyCard anchorRef={anchorRef} src={src} name={name} remote={remote} />, document.body)
    : null;
  return { triggerProps, card, close };
}

/** 本地结果图（`data:`）：点开原图浮层；失败时给重试按钮。 */
function InlineLocalImage({ image, texts }: { image: ToolRowPreviewImage; texts: Texts }) {
  const ref = useRef<HTMLElement | null>(null);
  const seen = useSeen(ref);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const name = image.name !== "" ? image.name : texts.toolImageAlt;
  const { triggerProps, card, close } = useMagnify(ref, image.src, name, false);
  if (failed) {
    return (
      <button
        ref={ref as Ref<HTMLButtonElement>}
        type="button"
        className="trp-thumb"
        data-failed=""
        title={texts.imageLoadFailed}
        aria-label={texts.imageLoadFailed}
        onClick={() => {
          setFailed(false);
          setAttempt((count) => count + 1);
        }}
      >
        <IconRefresh size={12} />
      </button>
    );
  }
  if (!seen) {
    return (
      <span
        ref={ref as Ref<HTMLSpanElement>}
        className="trp-thumb"
        role="img"
        aria-label={texts.toolImageAlt}
        aria-busy={true}
      />
    );
  }
  return (
    <>
      <button
        ref={ref as Ref<HTMLButtonElement>}
        type="button"
        className="trp-thumb"
        aria-label={texts.imagePreview}
        onClick={() => {
          close();
          openImagePreview(image.src, name);
        }}
        {...triggerProps}
      >
        <img
          key={attempt}
          src={image.src}
          alt={name}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => {
            close();
            setFailed(true);
          }}
        />
      </button>
      {card}
    </>
  );
}

/** 网络图：点开来源页；悬停 / 聚焦放大原图（不带 Referer）。 */
function InlineRemoteImage({
  image,
  texts,
  onError,
}: {
  image: ToolRowPreviewImage;
  texts: Texts;
  onError: (url: string) => void;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const name = image.name !== "" ? image.name : texts.toolImageAlt;
  const { triggerProps, card, close } = useMagnify(ref, image.src, name, true);
  const picture = (
    <img
      src={image.src}
      alt={name}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => onError(image.src)}
    />
  );
  return (
    <>
      {image.href === undefined ? (
        <span
          ref={ref as Ref<HTMLSpanElement>}
          className="trp-thumb"
          data-remote="image"
          role="img"
          aria-label={name}
          tabIndex={0}
          {...triggerProps}
        >
          {picture}
        </span>
      ) : (
        <a
          ref={ref as Ref<HTMLAnchorElement>}
          className="trp-thumb"
          data-remote="link"
          href={image.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={close}
          {...triggerProps}
        >
          {picture}
        </a>
      )}
      {card}
    </>
  );
}

/**
 * 收起工具行尾部的去重缩略图汇总。
 * @param images - 按调用 / 结果顺序给出的已去重图片。
 * @returns 前几张缩略图与 `+N` 计数；没有可画的图时不占位。
 */
export function ToolRowPreview({ images: distinct }: { images: readonly ToolRowPreviewImage[] }) {
  const texts = useTexts();
  const [failed, setFailed] = useState<ReadonlySet<string>>(NONE_FAILED);
  const fail = useCallback((url: string) => {
    setFailed((previous) => new Set(previous).add(url));
  }, []);
  const drawn = distinct
    .slice(0, PREVIEW_VISIBLE_IMAGES)
    .flatMap((image, index) => (image.remote && failed.has(image.src) ? [] : [{ image, index }]));
  if (drawn.length === 0) return null;
  return (
    <span className="tool-row-preview" data-first-missing={drawn[0]?.index === 0 ? undefined : ""}>
      {drawn.map(({ image, index }) => (
        <span key={image.key} className="trp-item" data-rest={index === 0 ? undefined : ""}>
          {image.remote
            ? <InlineRemoteImage image={image} texts={texts} onError={fail} />
            : <InlineLocalImage image={image} texts={texts} />}
        </span>
      ))}
      {distinct.length > PREVIEW_VISIBLE_IMAGES ? (
        <span className="trp-more" data-layout="wide">{`+${distinct.length - PREVIEW_VISIBLE_IMAGES}`}</span>
      ) : null}
      {distinct.length > 1 ? (
        <span className="trp-more" data-layout="narrow">{`+${distinct.length - 1}`}</span>
      ) : null}
    </span>
  );
}
