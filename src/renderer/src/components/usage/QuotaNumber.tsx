import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ProviderQuotaEntry, ProviderQuotaMetric } from '@shared/provider-quota'
import { formatPercent, formatQuotaAmount, quotaAccountLabel, type QuotaDisplayMode } from './quota-view-model'

// A provider slot can be reused after switching subscription accounts.
export function quotaEntryKey(entry: ProviderQuotaEntry): string {
  return JSON.stringify([entry.providerId, entry.presetId, entry.accountId ?? quotaAccountLabel(entry.summary)])
}

type Figure = { value: number; text: string; format: string }
type Motion = { kind: 'up' | 'down'; from: string } | { kind: 'fade' }
const BURST_MS = 240
const integer = /\p{Nd}+/u

// Ignore integer width, but not a change of notation, precision, sign or unit.
function pattern(text: string): string {
  return text.replace(integer, '#').replace(/\p{Nd}/gu, '0')
}

function rollingText(from: string, text: string): ReactNode {
  // Align places across carries. A disappearing leading digit rolls into a figure space.
  const width = Math.max(from.length, text.length)
  const align = (s: string): string => s.replace(integer, n => '\u2007'.repeat(width - s.length) + n)
  const previous = Array.from(align(from))
  return Array.from(align(text), (char, index) => {
    const old = previous[index]
    if (old === char) return char
    return (
      <span className="kq-digit" key={index}>
        <span data-from={old}>{char}</span>
      </span>
    )
  })
}

function QuotaNumber({ value, text, format }: Figure): ReactNode {
  const previous = useRef({ value, text, format, at: -Infinity })
  const [motion, setMotion] = useState<Motion | null>(null)

  useLayoutEffect(() => {
    const last = previous.current
    if (last.text === text && last.format === format) return
    const at = performance.now()
    previous.current = { value, text, format, at }
    // A burst settles immediately on its latest value, without queuing frames.
    if (last.text === text || at - last.at < BURST_MS || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMotion(null)
    } else if (format !== last.format || pattern(text) !== pattern(last.text) || value === last.value) {
      setMotion({ kind: 'fade' })
    } else {
      setMotion({ kind: value > last.value ? 'up' : 'down', from: last.text })
    }
  }, [format, text, value])

  if (!motion) return text
  return (
    <span key={text} className="kq-number" data-motion={motion.kind} onAnimationEnd={() => setMotion(null)}>
      {motion.kind === 'fade' ? text : (
        <>
          <span className="kq-number-label">{text}</span>
          <span className="kq-number-roll" aria-hidden="true">{rollingText(motion.from, text)}</span>
        </>
      )}
    </span>
  )
}

function figure(metric: ProviderQuotaMetric, value: number, text: string, format: string): ReactNode {
  if (typeof window === 'undefined' || !window.matchMedia || !Number.isFinite(value)) return text
  return <QuotaNumber key={metric.id} value={value} text={text} format={`${metric.unit}:${format}`} />
}

export function quotaPercentFigure(
  metric: ProviderQuotaMetric, mode: QuotaDisplayMode, fill: number, text = formatPercent(fill)
): ReactNode {
  return figure(metric, fill, text, mode)
}

export function quotaBalanceFigure(metric: ProviderQuotaMetric, locale?: string): ReactNode {
  if (metric.remaining === undefined) return '—'
  return figure(metric, metric.remaining, formatQuotaAmount(metric.remaining, metric.unit, locale), locale ?? '')
}
