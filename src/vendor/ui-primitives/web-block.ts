/** 来源：@deepseek-ai/dsh-client-ui-primitives dsh-v0.4.1-alpha.2 (361c7c02f1cdfd9afb63042cbbdf7f909d127754, MIT)。
 * 官方路径：packages/client/ui-primitives/src/client/WebBlock.tsx。
 * 本地适配：摘录图片来源类型、预览与链接函数；仅为 safeHref、linkLabel、tileSource 新增 export。
 */

/** The image an image-search source was found for. */
export interface WebSourceImageView {
  /** Address of the image; loaded when it is http(s) and no http(s) thumbnail is given. */
  url: string
  /** Address of a reduced copy; loaded in place of `url` when it is http(s). */
  thumbnailUrl?: string | undefined
  /** Text alternative of the image. */
  alt?: string | undefined
}

/**
 * One citeable source drawn in a search card: the projection of the contract's
 * `WebSource`, with the optional fields kept optional so a provider that
 * returned only a URL still renders (its hostname becomes the label).
 */
export interface WebSourceView {
  /** The source URL; becomes a safe external link when it is http(s). */
  url: string
  /** The source title; when absent the URL's hostname labels the link. */
  title?: string | undefined
  /** A short excerpt or summary shown under the link. */
  snippet?: string | undefined
  /** Publication/crawl timestamp, a provider-supplied string shown under the link. */
  publishedAt?: string | undefined
  /** The image this source was found for; the source then draws as a thumbnail tile instead of a list row. */
  image?: WebSourceImageView | undefined
}

/**
 * The URL to link to, or undefined when the URL must render as plain text. Only
 * http(s) becomes a navigable external anchor, so a `javascript:`/`data:`/`file:`
 * URL or an unparseable string never reaches the DOM as an href. This is the
 * http(s) subset of the allowlist MarkdownText applies to untrusted links —
 * MarkdownText also permits `mailto:`, deliberately excluded here since a
 * retrieval URL is never a mail address.
 * @param url - the source or fetch URL, from tool result content.
 * @returns the href to use, or undefined for plain text.
 */
export function safeHref(url: string): string | undefined {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

/**
 * The link's visible label: the title when the provider gave one, otherwise the
 * URL's hostname, falling back to the raw URL when it does not parse OR parses
 * to an empty hostname (a `file:`/`data:`/`javascript:` URL), so a label is
 * never blank.
 * @param url - the source URL.
 * @param title - the provider title, if any.
 * @returns the label text.
 */
export function linkLabel(url: string, title: string | undefined): string {
  if (title !== undefined && title !== '') return title
  try {
    const { hostname } = new URL(url)
    return hostname === '' ? url : hostname
  } catch {
    return url
  }
}

/**
 * The address a tile loads: the thumbnail when it is http(s), otherwise the
 * image itself when that is.
 * @param image - the source's image.
 * @returns the address, or undefined when neither is http(s).
 */
export function tileSource(image: WebSourceImageView): string | undefined {
  const thumbnail = image.thumbnailUrl === undefined ? undefined : safeHref(image.thumbnailUrl)
  return thumbnail ?? safeHref(image.url)
}

/** One image of a search card, as a preview outside the card draws it. */
export interface WebImagePreview {
  /** The http(s) address the image's tile loads. */
  url: string
  /** The tile's caption: the source title, or its hostname without one. */
  name: string
  /** The source page; absent when the source URL is not http(s). */
  href?: string
}

/**
 * List the images a search card loads in its tiles, for a preview outside the card.
 * @param sources - the card's sources, in provider order.
 * @returns one entry, in source order, per source whose image has an http(s) address.
 */
export function webImagePreviews(sources: readonly WebSourceView[]): WebImagePreview[] {
  const previews: WebImagePreview[] = []
  for (const source of sources) {
    const url = source.image === undefined ? undefined : tileSource(source.image)
    if (url === undefined) continue
    const href = safeHref(source.url)
    previews.push({ url, name: linkLabel(source.url, source.title), ...href === undefined ? {} : { href } })
  }
  return previews
}
