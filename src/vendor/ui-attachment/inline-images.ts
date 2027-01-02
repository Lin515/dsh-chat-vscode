/** 来源：@deepseek-ai/dsh-client-ui-attachment dsh-v0.4.1-alpha.2 (361c7c02f1cdfd9afb63042cbbdf7f909d127754, MIT)。
 * 官方路径：packages/client/ui-attachment/src/InlineImages.tsx。
 * 本地适配：摘录图片身份、可见性钩子和行内展示常量，补充导出；仅声明身份所需的输入字段。
 */
import { useEffect, useState, type RefObject } from 'react'

type MessageImageSpec =
  | { attachment: { attachmentId: string } }
  | { preview: { url: string } }
  | { remote: { url: string } }

/** Thumbnails drawn before the rest become a count, so the row's own text keeps its width. */
export const VISIBLE_IMAGES = 3
/** Hover dwell before the magnified image opens: long enough to cross a thumbnail without one. */
export const MAGNIFY_DELAY_MS = 200

/**
 * Name what one gallery entry shows, so repeats of an image compare equal.
 * @param image - the entry.
 * @returns the attachment id, or the address the entry displays.
 */
export function imageKey(image: MessageImageSpec): string {
  if ('attachment' in image) return image.attachment.attachmentId
  return 'preview' in image ? image.preview.url : image.remote.url
}

/**
 * Whether the element has entered the viewport since it mounted. Folded rows stay mounted, so their
 * thumbnails read no image bytes until a reader reveals them.
 */
export function useSeen(target: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const element = target.current
    if (seen || element === null) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) setSeen(true)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [seen, target])
  return seen
}
