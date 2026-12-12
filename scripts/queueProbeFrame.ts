import type { SessionControlFrame } from "../src/dsh/protocol";
import { queueItemsFromInbox } from "../src/dsh/queueView";

/** 两个队列探针共用。undefined 表示本帧未更新目标会话的 inbox，[] 表示明确清空。 */
export function queueIdsFromControlFrame(value: unknown, sessionId: string): string[] | undefined {
  const frame = value as SessionControlFrame | undefined;
  let inbox: unknown;
  if (frame?.type === "baseline") {
    const baseline = frame.value as { projections?: Record<string, { values?: { inbox?: unknown } }> } | undefined;
    inbox = baseline?.projections?.[sessionId]?.values?.inbox;
  } else if (frame?.type === "projection" && frame.sessionId === sessionId) {
    // 与宿主 ingestProjectionFrame 一致：新字段存在时，不用旧字段填补空批次或坏批次。
    if (frame.changes !== undefined) {
      if (!Array.isArray(frame.changes)) return undefined;
      inbox = frame.changes.find((item) => item?.key === "inbox" && "val" in item)?.val;
    } else if (frame.key === "inbox") {
      inbox = frame.value;
    }
  }
  return inbox === undefined ? undefined : queueItemsFromInbox(inbox).map((entry) => entry.view.id);
}
