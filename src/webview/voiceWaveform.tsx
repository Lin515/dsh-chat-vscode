/**
 * 同步自 DSH dsh-v0.4.0-rc.1 的 packages/experimental/client-ui-voice-input/src/client/Waveform.tsx。
 * Copyright (c) 2026 DeepSeek，MIT。仅将录音器类型缩到 amplitude()，样式接入扩展主题。
 */
import { useEffect, useRef } from 'react'

type Recording = { amplitude(): number }

/** 实时音量历史：静音显示为点线。 */
export function Waveform({ recording, label }: { readonly recording: Recording | undefined; readonly label: string }) {
  const svg = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const bars = Array.from((svg.current as SVGSVGElement).querySelectorAll('line')).reverse()
      .map(element => ({ element, level: 0 }))
    let frame: number, previous = -Infinity
    const draw = (now: number): void => {
      if (now - previous >= 50) {
        previous = now
        let next = recording?.amplitude() ?? 0
        for (const bar of bars) {
          const previousLevel = bar.level
          bar.level = next; next = previousLevel
          const height = 1 + Math.min(1, bar.level * 5) * 17
          bar.element.setAttribute('y1', String(20 - height)); bar.element.setAttribute('y2', String(20 + height))
        }
      }
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => { cancelAnimationFrame(frame) }
  }, [recording])
  return <svg ref={svg} className="voice-waveform" viewBox="0 0 640 40" preserveAspectRatio="none" role="img" aria-label={label}>
    {Array.from({ length: 80 }, (_, index) => <line key={index} x1={index * 8 + 4} x2={index * 8 + 4}
      y1="19" y2="21" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity={0.25 + index / 120} />)}
  </svg>
}
