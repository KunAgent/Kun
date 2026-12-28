import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { plateCheck } from '@shared/sculta-print-check'
import type { ScultaReport } from '@shared/design-sculta'

/** An inspection never enters the composer, version reservation or write path. */
export function BoardModelCheck({ source }: { source: string }) {
  const { t } = useTranslation('common')
  const [result, setResult] = useState<ScultaReport | string>()
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const inspect = async () => {
    if (busy) return
    setBusy(true)
    setResult(undefined)
    try {
      const preview = await window.kunGui?.previewSculta?.({ source })
      if (alive.current) setResult(preview?.ok ? preview.report : preview?.message || t('scultaDesktop'))
    } catch {
      if (alive.current) setResult(t('scultaFailed'))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const report = typeof result === 'object' ? result : null
  const check = report && plateCheck(source, report)
  return <div className="max-h-48 shrink-0 overflow-auto px-4 py-2 text-xs leading-5">
    <button type="button" className="text-accent disabled:opacity-50" disabled={busy} onClick={inspect}>
      {t(busy ? 'scultaBuilding' : 'designAskCheck')}
    </button>
    <div role="status" className="break-words text-ds-muted">
      {typeof result === 'string' && result}
      {report?.parts.map((p, i) => <div key={i}>{p.name} · {p.size.join(' × ')} {report.unit} · {t(p.watertight ? 'scultaClosed' : 'scultaRepair')}</div>)}
      {check && (check.issue ? <p>{t(check.issue)}</p> : <>
        <p>{t('scultaBore')} Ø{check.plate.bore} · {t('scultaBolt')} 4 × Ø{check.plate.bolt} mm</p>
        <p>{t('scultaClearance')} · {Number(Math.min(check.edge, check.gap).toPrecision(4))} mm</p>
      </>)}
      {report && !check && <p>{t('scultaUnchecked')}</p>}
      {report?.warnings.map((w, i) => <p key={i}>{w}</p>)}
      {report && <p>{t('scultaStudioHint')}</p>}
    </div>
  </div>
}
