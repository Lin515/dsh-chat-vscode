/**
 * 【vendor】@deepseek-ai/dsh-client-ui-chat，dsh-v0.4.1-alpha.1，commit c66d0951286d8351e85186dc50d660ae2703ba4c。
 * Copyright (c) 2026 DeepSeek，MIT；许可、来源锁与升级流程见 ../README.md 与 ../../../THIRD-PARTY-NOTICES.md。
 * 上游文件：packages/client/ui-chat/src/client/conversation-nodes/tool.ts 的 MAX_DEPTH 与 acceptsEdge 摘录。
 * 不要手改：MAX_DEPTH 与 acceptsEdge 函数体逐字相同。
 * 允许适配：导出 MAX_DEPTH / acceptsEdge；就地声明 ToolState 的最小结构（calls.parents / calls.children），
 * 不依赖官方装配层，也不搬其余分发逻辑。
 */
interface ToolState {
  calls: {
    parents: ReadonlyMap<string, string>
    children: ReadonlyMap<string, ReadonlyMap<string, { callId: string }>>
  }
}

export const MAX_DEPTH = 256

export function acceptsEdge(state: ToolState, parent: string, child: string): boolean {
  if (parent === child || state.calls.parents.has(child)) return false
  let cursor: string | undefined = parent
  let parentDepth = 0
  const ancestors = new Set<string>()
  while (cursor !== undefined) {
    if (cursor === child || ancestors.has(cursor)) return false
    ancestors.add(cursor)
    parentDepth++
    cursor = state.calls.parents.get(cursor)
  }
  const pending = [{ callId: child, depth: 1 }]
  const descendants = new Set<string>()
  let subtreeDepth = 0
  for (const candidate of pending) {
    if (descendants.has(candidate.callId)) return false
    descendants.add(candidate.callId)
    subtreeDepth = Math.max(subtreeDepth, candidate.depth)
    for (const nested of state.calls.children.get(candidate.callId)?.values() ?? []) {
      pending.push({ callId: nested.callId, depth: candidate.depth + 1 })
    }
  }
  return parentDepth + subtreeDepth <= MAX_DEPTH
}
