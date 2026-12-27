import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Box, CheckCircle2, CircleAlert, Download, ExternalLink, FileBox, FolderOpen, Printer, X } from 'lucide-react'
import type { ScultaPrintRequest, ScultaPrintStatus, ScultaReport, ScultaRevision } from '@shared/design-sculta'
import { withNativeDialog } from '../../../lib/native-dialog-activity'
import { plateCheck } from '@shared/sculta-print-check'

const STUDIO_URL = 'https://bambulab.com/en/download/studio'
type Saved = { path: string; printToken?: string }
type Props = {
  revision: ScultaRevision
  title: string
  version: string
  source: string
  report: ScultaReport
  busy: boolean
  run: (operation: () => Promise<void>) => Promise<void>
  error: string
  close: () => void
}

export function ScultaPrintPanel({ revision, title, version, source, report, busy, run, error, close }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [format, setFormat] = useState<'3mf' | 'stl'>('3mf')
  const [saved, setSaved] = useState<Saved>()
  const [status, setStatus] = useState<ScultaPrintStatus>()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const check = plateCheck(source, report)
  const plate = check?.plate
  const missing = status === 'missing' || status === 'failed'
  const changed = status === 'changed'
  const canOpen = !!window.kunGui.handoffSculta
  const handoff = async (file: Saved, action: ScultaPrintRequest['action']) => {
    const api = window.kunGui.handoffSculta
    const { printToken } = file
    if (!api || !printToken || !live.current) return
    try {
      const next = await withNativeDialog(() => api({ printToken, action }))
      if (next !== 'canceled' && next !== 'revealed') setStatus(next)
    } catch { setStatus('failed') }
  }
  const save = (open: boolean) => run(async () => {
    const stem = Array.from(title.replace(/[/\\:\p{Cc}\p{Cf}]+/gu, '-').trim()).slice(0, 48).join('') || 'model'
    const filename = version ? `${stem}-${version}` : stem
    const result = await withNativeDialog(() => window.kunGui.exportSculta!({ filename, source, format, revision }))
    if (!result.ok) {
      if (!result.canceled) throw new Error(result.message || t('scultaFailed'))
      return
    }
    setSaved(result)
    if (open) await handoff(result, 'open')
  })
  const fileName = saved?.path.split(/[\\/]/).pop() || ''
  const ready = canOpen && !!saved?.printToken && !changed
  return <aside aria-label={t('scultaPrepare')} className="model-inspector sculta-print flex min-h-0 flex-col border-l border-ds-border bg-ds-card text-xs text-ds-ink">
    <header className="flex items-center gap-2 border-b border-ds-border-muted px-3 py-2">
      <Printer size={16} /><strong className="mr-auto text-[13px]">{t('scultaPrepare')}</strong>
      <button type="button" disabled={busy} onClick={close} aria-label={t('close')}><X size={16} /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4" key={saved ? 'saved' : 'check'}>
      {!saved ? <>
        <div className="flex items-center gap-2.5"><Box size={20} className="shrink-0 text-accent" />
          <div className="min-w-0"><h3 className="truncate text-sm font-semibold" title={title}>{title}</h3>
            <p className="text-ds-muted">{version && `${version} · `}{t('designModelEditParts')} · {report.parts.length}</p></div>
        </div>
        <section>
          <h4>{t('scultaDimensions')} · XYZ</h4>
          {report.parts.map((part, i) => <div key={i} className="print-line"><span className="truncate" title={part.name}>{part.name}</span>
            <b>{part.size.map(n => Number(n.toPrecision(7))).join(' × ')} {report.unit}</b></div>)}
          {plate && <><div className="print-line"><span>{t('scultaBore')}</span><b>Ø {plate.bore} mm</b></div>
            <div className="print-line"><span>{t('scultaBolt')}</span><b>4 × Ø {plate.bolt} mm</b></div></>}
        </section>
        <section>
          <h4>{t('scultaChecks')}</h4>
          <div className="print-line"><span>{t('scultaPreview')}</span><b><CheckCircle2 size={14} />{t('scultaMatched', { version })}</b></div>
          <div className="print-line"><span>{t('scultaClosed')}</span><b><CheckCircle2 size={14} />{report.parts.length} / {report.parts.length}</b></div>
          {check ? <div className="print-line"><span>{t('scultaClearance')}</span>
            <b>{Number(Math.min(check.edge, check.gap).toPrecision(4))} mm</b></div>
            : <p className="text-ds-muted">{t('scultaUnchecked')}</p>}
          {report.warnings.map((warning, i) => <p className="break-words text-amber-700 dark:text-amber-300" key={i}>{warning}</p>)}
        </section>
        <section role="group" aria-label={t('scultaFormat')}>
          <h4>{t('scultaFormat')}</h4>
          {(['3mf', 'stl'] as const).map(id => <button type="button" key={id} className="print-format" disabled={busy}
            aria-pressed={format === id} onClick={() => setFormat(id)}>
            <span className="min-w-0"><strong>{id.toUpperCase()}</strong>{id === '3mf' && <small className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-accent">{t('scultaRecommended')}</small>}
              <span className="mt-1 block text-ds-muted">{t(id === '3mf' ? 'sculta3mfHint' : 'scultaStlHint')}</span></span>
            {id === format && <CheckCircle2 size={16} className="shrink-0" />}
          </button>)}
        </section>
        <section><h4>Bambu Studio</h4><p className="text-ds-muted">{t('scultaStudioHint')}</p></section>
      </> : <>
        <div role="status" className="space-y-2">
          {missing || changed ? <CircleAlert className="text-amber-600" /> : <CheckCircle2 className="text-accent" />}
          <h3 className="text-sm font-semibold">{t(status === 'missing' ? 'scultaStudioMissing' : status === 'failed' ? 'scultaStudioFailed' : changed ? 'scultaFileChanged' : 'scultaPrintSaved')}</h3>
          <p className="text-ds-muted">{t(changed ? 'scultaChangedHint' : missing ? 'scultaMissingHint' : status === 'requested' ? 'scultaRequested' : 'scultaLocalOnly')}</p>
        </div>
        <div className="mt-4 rounded-xl border border-ds-border p-3">
          <div className="flex items-center gap-2"><FileBox size={16} className="shrink-0" /><strong className="select-text break-all">{fileName}</strong></div>
          <p className="my-1 select-text break-all text-ds-muted">{saved.path.slice(0, -fileName.length)}</p>
          {ready && <button type="button" className="text-accent" disabled={busy} onClick={() => run(() => handoff(saved, 'reveal'))}><FolderOpen size={14} />{t('scultaReveal')}</button>}
        </div>
        {missing ? <section><h4>{t('scultaGetStudio')}</h4><p className="text-ds-muted">{t('scultaInstallHint')}</p>
          <button type="button" className="mt-2 text-accent" disabled={busy} onClick={() => run(() => window.kunGui.openExternal(STUDIO_URL))}>{t('scultaOfficial')}<ExternalLink size={13} /></button>
        </section> : !changed && <section>
          <h4>{t('scultaInStudio')}</h4>
          <ol className="space-y-3">{(['scultaProfile', 'scultaSlice', 'scultaConfirm'] as const).map((key, i) => <li key={key} className="flex gap-2"><span className="grid size-5 shrink-0 place-items-center rounded-full bg-ds-hover font-medium">{i+1}</span><span>{t(key)}</span></li>)}</ol>
          <p className="mt-4 rounded-lg bg-ds-hover p-3 text-ds-muted">{t('scultaIterate')}</p>
        </section>}
      </>}
    </div>
    <footer className="grid gap-1.5 border-t border-ds-border-muted p-3">
      {error && <p role="alert" className="max-h-20 overflow-auto break-words">{error}</p>}
      {busy && <p role="status" className="text-ds-muted">{t('scultaWorking')}</p>}
      {!saved ? <>
        <p className="mb-1 text-center text-[11px] text-ds-muted">{t('scultaNoPrint')}</p>
        {canOpen && <button type="button" className="primary" disabled={busy} onClick={() => save(true)}><ExternalLink size={14} />{t('scultaOpenStudio')}</button>}
        <button type="button" disabled={busy} className="border border-ds-border" onClick={() => save(false)}><Download size={14} />{t('scultaExportOnly')}</button>
      </> : <>
        {missing && ready && <button type="button" className="primary" disabled={busy} onClick={() => run(() => handoff(saved, 'choose'))}>{t('scultaChooseStudio')}</button>}
        {ready && <button type="button" className="border border-ds-border" disabled={busy} onClick={() => run(() => handoff(saved, 'open'))}>{t(status === 'requested' ? 'scultaReopen' : missing ? 'scultaRetry' : 'scultaOpenStudio')}</button>}
        <button type="button" className={missing ? '' : 'primary'} disabled={busy} onClick={close}><ArrowLeft size={14} />{t('scultaBack')}</button>
      </>}
    </footer>
  </aside>
}
