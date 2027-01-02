/** 来源：@deepseek-ai/dsh-client-ui-tool dsh-v0.4.1-alpha.2 (361c7c02f1cdfd9afb63042cbbdf7f909d127754, MIT)。
 * 官方路径：packages/client/ui-tool/src/client/tool/models/web-card-model.ts。
 * 本地适配：摘录网页卡参数的纯校验与来源投影（isRecord / optionalString / nonBlank / validSearchArgs、WebSourceImage / WebSource / webSourceImage / webSources）；仅去掉跨包 import 与组件侧包装，函数体逐字相同。
 */

/** Narrow parsed JSON to an object with readable fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value is absent or a string. */
function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

/** Whether a value is a string with content besides whitespace. */
function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Whether `web_search` arguments are one of the forms the tool accepts: queries
 * alone, queries with a result `type`, or a query `image` with optional queries
 * and `region`.
 * @param args - the parsed call arguments.
 * @returns false for a missing or malformed declared argument.
 */
export function validSearchArgs(args: Record<string, unknown>): boolean {
  const { queries, type, image } = args
  if (type !== undefined && type !== 'web' && type !== 'image') return false
  if (queries !== undefined && !(Array.isArray(queries) && queries.every(nonBlank))) return false
  const queried = Array.isArray(queries) && queries.length > 0
  if (image === undefined) return queried
  if (!isRecord(image) || !nonBlank(image.source)) return false
  const { region } = image
  if (region === undefined) return true
  return isRecord(region)
    && [region.x_min, region.y_min, region.x_max, region.y_max].every(bound => bound === undefined || typeof bound === 'number')
}

export interface WebSourceImage {
  url: string
  thumbnailUrl?: string
  alt?: string
}

export interface WebSource {
  url: string
  title?: string
  snippet?: string
  publishedAt?: string
  image?: WebSourceImage
}

/**
 * Read the image of one persisted source. The origin address is validated and
 * left out: the card loads only the address the result names for display.
 * @param value - the source's `image` field.
 * @returns the image, undefined when the source has none, or null when it is malformed.
 */
export function webSourceImage(value: unknown): WebSourceImage | undefined | null {
  if (value === undefined) return undefined
  if (!isRecord(value)) return null
  const { url, thumbnailUrl, originUrl, alt } = value
  if (typeof url !== 'string') return null
  if (!optionalString(thumbnailUrl) || !optionalString(originUrl) || !optionalString(alt)) return null
  return {
    url,
    ...thumbnailUrl === undefined ? {} : { thumbnailUrl },
    ...alt === undefined ? {} : { alt },
  }
}

export function webSources(value: unknown): WebSource[] | null {
  if (!Array.isArray(value)) return null
  const sources: WebSource[] = []
  for (const source of value) {
    if (!isRecord(source)) return null
    const { url, title, snippet, publishedAt } = source
    if (typeof url !== 'string') return null
    if (!optionalString(title) || !optionalString(snippet) || !optionalString(publishedAt)) return null
    const image = webSourceImage(source.image)
    if (image === null) return null
    sources.push({
      url,
      ...title === undefined ? {} : { title },
      ...snippet === undefined ? {} : { snippet },
      ...publishedAt === undefined ? {} : { publishedAt },
      ...image === undefined ? {} : { image },
    })
  }
  return sources
}
