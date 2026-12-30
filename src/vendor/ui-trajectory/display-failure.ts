/**
 * 来源：@deepseek-ai/dsh-client-ui-trajectory（MIT，Copyright (c) 2026 DeepSeek）
 * dsh-v0.4.1-alpha.1，commit c66d0951286d8351e85186dc50d660ae2703ba4c
 * packages/client/ui-trajectory/src/client/trajectory-event-projection.ts
 * 仅摘录 DisplayFailure 和 displayFailure，接口与函数体不改。
 */

/** Display-safe failure fields retained by Trajectory projections. */
export interface DisplayFailure {
  readonly code?: string
  readonly message: string
}

/**
 * Convert a durable failure to locale-independent fields safe for Trajectory.
 * @param failure - Failure preserved by a Session event.
 * @returns Sanitized message and optional stable provider code.
 */
export function displayFailure(failure: unknown): DisplayFailure {
  if (failure === null || typeof failure !== 'object') return { message: String(failure) }
  const record = failure as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : undefined
  // A provider's rejection of a credential may echo it masked or partially preserved.
  // Keep the raw diagnostic in the Session log, but never retain it in UI state.
  if (code === 'AUTH' || code === 'ACCOUNT_TOKEN_INVALID') return { code, message: '' }
  return {
    ...(code === undefined ? {} : { code }),
    message: typeof record.message === 'string' ? record.message : JSON.stringify(failure),
  }
}
