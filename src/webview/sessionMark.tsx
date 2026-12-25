import type { ChatState } from "../shared/chat";
import { dpLength } from "./uiScale";

/** 标题最左侧的会话类型标识：主会话沿用品牌气泡，子代理用前后相叠的两个气泡。 */
export type SessionMarkKind = "main" | "subagent";

/**
 * 只认窗口绑定的子代理上下文，不从标题、树节点或会话 id 猜：
 * 普通会话与子代理会话可能共用同一套标题，身份由 `state.subagent` 明说。
 */
export function sessionMarkKind(state: Pick<ChatState, "subagent">): SessionMarkKind {
  return state.subagent ? "subagent" : "main";
}

/**
 * 会话类型标识。
 *
 * 主会话保留原来的「对话气泡 + 星芒」；子代理改成两个相叠的对话气泡——它仍是
 * 对话，但已是主会话分出的另一条，轮廓一眼可分。两者共用 24 视窗、14dp 尺寸与
 * 圆角描边与标题栏的中性色，只靠轮廓区分。无障碍名称由调用方给出。
 */
export function SessionMark({ kind }: { kind: SessionMarkKind }) {
  return (
    <svg
      data-session-mark={kind}
      style={{ width: dpLength(14), height: dpLength(14) }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {kind === "subagent" ? (
        <>
          <path d="M14.5 8V6.5A2.5 2.5 0 0 0 12 4H6A2.5 2.5 0 0 0 3.5 6.5v4A2.5 2.5 0 0 0 6 13h.7v2.8L10 13h2" />
          <path d="M10.5 12.5H17a2.5 2.5 0 0 1 2.5 2.5v3.5A2.5 2.5 0 0 1 17 21h-1.2L12.8 23v-2h-2.3A2.5 2.5 0 0 1 8 18.5V15a2.5 2.5 0 0 1 2.5-2.5Z" />
          <path
            d="M14.7 14.4l.62 1.5 1.5.62-1.5.62-.62 1.5-.62-1.5-1.5-.62 1.5-.62.62-1.5Z"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.4A.6.6 0 0 1 5 18.9V16h-.5A.5.5 0 0 1 4 15.5v-10Z" />
          <path
            d="M12 6.2l1.05 2.35L15.4 9.6l-2.35 1.05L12 13l-1.05-2.35L8.6 9.6l2.35-1.05L12 6.2Z"
            fill="currentColor"
            stroke="none"
          />
        </>
      )}
    </svg>
  );
}
