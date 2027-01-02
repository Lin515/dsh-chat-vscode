/** 来源：@deepseek-ai/dsh-client-ui-tool dsh-v0.4.1-alpha.2 (361c7c02f1cdfd9afb63042cbbdf7f909d127754, MIT)。
 * 官方路径：packages/client/ui-tool/src/client/tool/models/tool-call-model.ts。
 * 本地适配：仅补来源头；摘录 `SearchImageSource` 与 `searchImageSource`，函数体与官方原文一致。
 */

/** The image a search call searches by: one on the web, named by its host, or one of the conversation. */
export type SearchImageSource =
  | { readonly kind: 'address'; readonly name: string }
  | { readonly kind: 'conversation' }

/**
 * Classify the `image.source` of a search call the way the tool does: whitespace around it is ignored, an
 * http(s) address is an image on the web, and any other text names an image of the conversation.
 * @param image - the call's `image` argument.
 * @returns the source, or undefined when the call names no image source.
 */
export function searchImageSource(image: unknown): SearchImageSource | undefined {
  if (typeof image !== 'object' || image === null) return undefined
  const { source } = image as Record<string, unknown>
  if (typeof source !== 'string') return undefined
  const text = source.trim()
  if (text === '') return undefined
  if (!/^https?:\/\//iu.test(text)) return { kind: 'conversation' }
  try {
    return { kind: 'address', name: new URL(text).hostname }
  } catch {
    // An address that does not parse names itself.
    return { kind: 'address', name: text }
  }
}
