/**
 * 【vendor】@deepseek-ai/dsh-experimental-client-ui-voice-input，dsh-v0.4.0-rc.1。
 * Copyright (c) 2026 DeepSeek，MIT。
 * 上游文件：packages/experimental/client-ui-voice-input/src/client/Waveform.tsx。
 * Recording 仅保留绘制器实际消费的 amplitude()；CSS module 类名换成扩展样式类。
 */
import { useEffect, useRef } from 'react'

type Recording = { amplitude(): number }

/** Render recent measured microphone levels; silent audio remains a dotted baseline. */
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
