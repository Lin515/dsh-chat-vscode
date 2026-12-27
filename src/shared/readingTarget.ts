import type { MessageView } from "./chat";

/** 先找尾部有正文的回复，再判断它能否朗读。冻结的流式文本没有 durable ID，不能倒退到前一条。 */
export function readingTarget(message: MessageView): string | undefined {
  if (message.role !== "assistant" || message.streaming) return undefined;
  for (let index = message.segments.length - 1; index >= 0; index--) {
    const segment = message.segments[index];
    if (segment.kind === "text" && segment.text.trim() !== "") {
      return segment.streaming ? undefined : segment.readingMessageId;
    }
  }
}
