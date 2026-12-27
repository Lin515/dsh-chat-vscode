/**
 * 【vendor】@deepseek-ai/dsh-experimental-client-ui-voice-input，dsh-v0.4.0-rc.1。
 * Copyright (c) 2026 DeepSeek，MIT。
 * 上游文件：packages/experimental/client-ui-voice-input/src/client/guidance.ts。
 * 摘录 selectedProvider 与 canRecord；SpeechCatalog / SpeechProviderView 就地声明为最小结构
 * （id 与 preparation.phase），selectedProvider 泛型保留传入 provider 的额外字段。函数体保持官方原文。
 */

/** 官方 SpeechProviderView 中录音判定需要的最小结构（字段由宿主逐字段校验）。 */
export interface SpeechProviderView {
  readonly id: string
  readonly preparation: { readonly phase: string }
}

/** 官方 SpeechCatalog 中录音判定需要的最小结构。 */
export interface SpeechCatalog<P extends SpeechProviderView = SpeechProviderView> {
  readonly providers: readonly P[]
  readonly selection: { readonly providerId: string }
}

/**
 * Find the provider the saved selection resolves to.
 * @param catalog - latest Host catalog.
 * @returns the provider a recording started now would use.
 */
export function selectedProvider<P extends SpeechProviderView>(catalog: SpeechCatalog<P> | null): P | undefined {
  return catalog?.providers.find(provider => provider.id === catalog.selection.providerId)
}

/**
 * Decide whether the microphone records on click.
 * @param provider - one provider view.
 * @returns whether a recording can start without preparation.
 */
export function canRecord(provider: SpeechProviderView | undefined): boolean {
  const phase = provider?.preparation.phase
  return phase === 'ready' || phase === 'standby' || phase === 'waking'
}
