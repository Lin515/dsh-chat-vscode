import type { MessageView } from "./chat";

/** 朗读和收藏只认最后一段非空正文。流式定格没有持久 id，不能倒退到前一条。 */
export function durableReply(message: MessageView) {
  if (message.role !== "assistant" || message.streaming) return undefined;
  for (let index = message.segments.length - 1; index >= 0; index--) {
    const segment = message.segments[index];
    if (segment.kind === "text" && segment.text.trim() !== "") {
      return !segment.streaming && segment.readingMessageId?.trim() ? segment : undefined;
    }
  }
}

export function readingTarget(message: MessageView): string | undefined {
  return durableReply(message)?.readingMessageId;
}
