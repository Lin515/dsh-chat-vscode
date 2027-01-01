import type { ChatState, ConversationMark, MessageView } from "../shared/chat";

type ModelMark = Extract<ConversationMark, { kind: "model" }>;

const sameModel = (left: { provider: string; model: string } | undefined, right: { provider: string; model: string }): boolean =>
  left?.provider === right.provider && left.model === right.model;

/** 这条助手消息还没产出任何内容（`turn/start` 刚建出来的空壳）。 */
const isIdleShell = (message: MessageView): boolean =>
  message.role === "assistant" && !message.segments.some((segment) => segment.kind !== "injected" && segment.kind !== "notice");

/**
 * 刚选了新模型、它还没真正用上时要画的那条分界（Claude Code 样式）。
 *
 * - 只认用户在本窗口的选择，且它仍是当前模型、与正在用的不同：连换几次只剩最后一条，
 *   换回原来的就没有了；还没发过请求的新会话没有「原来的」，不画；
 * - 平时画在对话末尾。带着这次选择的提问发出去以后挂到那条提问上（`messageId`），与
 *   请求真正换模型时宿主记下的 `MessageView.modelSwitch` 同一处，交接时不跳动。
 */
export function upcomingModelSwitch(
  { modelChoice: choice, modelInUse: inUse, model }: Pick<ChatState, "modelChoice" | "modelInUse" | "model">,
  messages: readonly MessageView[],
): { mark: ModelMark; messageId?: string } | undefined {
  if (!choice || !inUse || sameModel(inUse, choice) || !sameModel(model, choice)) return undefined;
  const mark: ModelMark = { kind: "model", provider: choice.provider, model: choice.model };
  const last = messages.at(-1);
  const prompt = last && isIdleShell(last) ? messages.at(-2) : last;
  if (prompt?.role !== "user" || !(choice.submitted || prompt.sendState === "sending")) return { mark };
  return sameModel(prompt.modelSwitch, choice) ? undefined : { mark, messageId: prompt.id };
}
