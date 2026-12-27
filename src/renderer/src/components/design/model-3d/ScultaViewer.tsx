import { confirmDialog } from '../../../lib/confirm-dialog'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Box, CheckCircle2, Download, Play, Printer, RotateCcw, SlidersHorizontal, X } from 'lucide-react'
import {
  checkScultaSource, SCULTA_FORMATS, SCULTA_MAX_CHARS, SCULTA_VERSION,
  type ScultaFormat, type ScultaPreview, type ScultaReport
} from '@shared/design-sculta'
import { withNativeDialog } from '../../../lib/native-dialog-activity'
import { saveDesignModelVersion } from '../../../design/design-model-save'
import { plateCheck } from '@shared/sculta-print-check'
import { ScultaPrintPanel } from './ScultaPrintPanel'
import { SCULTA_ENABLED_EVENT, mountingPlateParameters, scultaParameters } from '../../../design/sculta-parameters'
import DesignModelViewer, { type ModelViewerProps } from './DesignModelViewer'
import './sculta-viewer.css'

// A focus view and its thumbnail can mount together. Share only in-flight builds;
// do not retain sources or large buffers once the consumers are gone.
const building = new Map<string, Promise<ScultaPreview>>()
async function preview(source: string): Promise<ScultaPreview> {
  checkScultaSource(source)
  const pending = building.get(source)
  if (pending) return pending
  const job = window.kunGui.previewSculta!({ source }).finally(() => building.delete(source))
  building.set(source, job)
  return job
}

type Result = { source: string; bytes: ArrayBuffer; report: ScultaReport }

function Geometry({ report }: { report: ScultaReport }): ReactElement {
  const { t } = useTranslation('common')
  return <section aria-label={t('designModelEditParts')} className="grid min-w-0 gap-2">
    <div className="flex items-center justify-between font-medium">
      <span>{t('designModelEditParts')} · {report.parts.length}</span><span>XYZ · {report.unit}</span>
    </div>
    {report.parts.map((part, index) => <div key={index} className="min-w-0 rounded-lg border border-ds-border-muted p-2">
      <div className="flex flex-wrap items-center gap-1">
        <strong className="mr-auto truncate" title={part.name}>{part.name}</strong>
        <span className="flex items-center gap-1 text-[11px]">
          {part.watertight && <CheckCircle2 size={12} className="text-accent" />}
          {t(part.watertight ? 'scultaClosed' : 'scultaRepair')}
        </span>
      </div>
      <div className="mt-1 break-words tabular-nums">{part.size.map(n => Number(n.toPrecision(7))).join(' × ')} {report.unit}</div>
      <div className="text-[11px] text-ds-muted">{t('scultaMesh', { faces: part.triangles, genus: part.genus })}</div>
    </div>)}
    {report.warnings.map((warning, index) => <p key={index} className="break-words text-ds-muted">{warning}</p>)}
  </section>
}

function Parameters({ source, change }: { source: string; change: (value: string) => void }): ReactElement {
  const { t } = useTranslation('common')
  const fields = scultaParameters(source)
  const labels = mountingPlateParameters(source) && [t('scultaWidth'), t('scultaDepth'), t('scultaThickness'), t('scultaBore'), `${t('scultaBolt')} × 4`]
  return <div className="grid gap-2">
    {fields.length === 0 && <p className="text-ds-muted">{t('scultaParameterHint')}</p>}
    {fields.map(({ name, literal, offset }, i) => <div key={`${i}:${name}`}>
      {labels && (i === 0 || i === 3) && <h4 className="mb-2 mt-1 font-semibold">{t(i === 0 ? 'scultaDimensions' : 'scultaHoles')}</h4>}
      <label className="sculta-field">
      <span className="truncate" title={name}>{labels && labels[i]} <code className="text-[11px] text-ds-muted">{name}</code></span>
      <input type="number" step="any" defaultValue={literal} aria-label={name}
        onChange={e => {
          const { value, valueAsNumber } = e.currentTarget
          if (Number.isFinite(valueAsNumber)) change(source.slice(0, offset) + value + source.slice(offset + literal.length))
        }}
        onBlur={e => { e.currentTarget.value = literal }} />
      {labels && <span className="text-[11px] text-ds-muted">mm</span>}
    </label></div>)}
  </div>
}

export default function ScultaViewer({
  scene, workspaceRoot, title, editor, interactive = true, className, style, onThumbnail
}: ModelViewerProps): ReactElement {
  const { t } = useTranslation('common')
  const source = scene.sculta!
  const [draft, setDraft] = useState(source)
  const [request, setRequest] = useState({ source })
  const [result, setResult] = useState<Result>()
  const [failure, setFailure] = useState<Extract<ScultaPreview, { ok: false }>>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [format, setFormat] = useState<ScultaFormat>('glb')
  const [printing, setPrinting] = useState(false)
  const [expanded, setExpanded] = useState(!!editor)
  const [code, setCode] = useState(() => !scultaParameters(source).length)
  const [reset, setReset] = useState(0)
  const capture = useRef(onThumbnail)
  capture.current = onThumbnail
  const panel = interactive && expanded
  const dirty = draft !== source
  const current = result && result.source === draft && !failure && !loading
  const closed = !!result?.report.parts.length && result.report.parts.every(part => part.watertight && part.size.every(n => n > 0))
  const version = editor?.relativePath.match(/\/(v\d+)\.html$/i)?.[1].toUpperCase() ?? ''
  const issue = current && result ? plateCheck(draft, result.report)?.issue : null
  const revision = editor && { workspaceRoot, relativePath: editor.relativePath }
  const printable = !!current && !issue && closed && !dirty && !!editor && !!window.kunGui?.exportSculta
  const showPrint = printing && printable
  const original = scultaParameters(source)
  const changed = dirty && scultaParameters(draft).find((field, i) => field.name === original[i]?.name && field.literal !== original[i].literal)
  const previous = changed && original.find(field => field.name === changed.name)
  const missing = failure?.code === 'missing'
  const onEditPending = editor?.onEditPending
  useLayoutEffect(() => {
    onEditPending?.(dirty || busy)
    return () => onEditPending?.(false)
  }, [onEditPending, dirty, busy])
  const canLeave = editor?.canLeave
  const desktop = !!window.kunGui?.previewSculta
  const name = title || 'Sculta'
  const locked = busy || loading

  useLayoutEffect(() => {
    if (!canLeave) return
    const check = async (): Promise<boolean> => {
      if (busy) return false
      if (!dirty) return true
      const accepted = await confirmDialog(t('designModelEditDiscard'), undefined, t('changesDiscard'))
      return accepted && canLeave.current === check
    }
    canLeave.current = check
    return () => { canLeave.current = null }
  }, [canLeave, busy, dirty, draft, t])

  useEffect(() => {
    let live = true
    setLoading(true)
    setFailure(undefined)
    void Promise.resolve().then(async () => {
      if (!live) return
      let response: ScultaPreview
      try {
        response = desktop ? await preview(request.source) : { ok: false, code: 'failed', message: '' }
      } catch (reason) {
        response = { ok: false, code: 'failed', message: reason instanceof Error ? reason.message : '' }
      }
      if (!live) return
      if (response.ok) setResult({ ...response, source: request.source })
      else {
        setFailure(response)
        if (request.source === source) capture.current?.(null)
      }
      setLoading(false)
    })
    return () => { live = false }
  }, [desktop, request, source])

  // Rebuild the other visible source-only boards after explicit enablement.
  // Keep their current draft intact, even when another viewer initiated it.
  useEffect(() => {
    if (!missing) return
    const retry = () => setRequest(previous => ({ ...previous }))
    window.addEventListener(SCULTA_ENABLED_EVENT, retry)
    return () => window.removeEventListener(SCULTA_ENABLED_EVENT, retry)
  }, [missing])

  function change(value: string) {
    setDraft(value)
    setNotice('')
    setError('')
  }
  function rebuild(value: string) {
    change(value)
    setRequest({ source: value })
  }
  async function action(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await run() } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('scultaFailed'))
    } finally { setBusy(false) }
  }
  async function restore() {
    if (await canLeave?.current?.() === false) return
    // Number fields are uncontrolled to allow transient inputs (e.g. "-").
    // Recreate them on explicit reset, not while typing or rebuilding.
    setReset(n => n + 1)
    rebuild(source)
  }
  const enable = () => action(async () => {
    const saved = await withNativeDialog(() => window.kunGui.enableSculta!())
    if (saved.ok) {
      window.dispatchEvent(new Event(SCULTA_ENABLED_EVENT))
      rebuild(draft)
    } else if (!saved.canceled) setError(saved.message || t('scultaFailed'))
  })
  const save = () => action(async () => {
    if (!editor || !current || !dirty) return
    await saveDesignModelVersion(workspaceRoot, editor.relativePath, { sculta: draft }, name, editor.onSaved)
    setNotice(t('designModelEditSaved'))
  })
  const exportModel = () => action(async () => {
    checkScultaSource(draft)
    const filename = Array.from(name.replace(/[/\\:\p{Cc}\p{Cf}]+/gu, '-').trim()).slice(0, 60).join('') || 'model'
    const print = format === '3mf' || format === 'stl'
    const saved = await withNativeDialog(() => window.kunGui.exportSculta!({
      source: draft, filename, format, ...(print && revision ? { revision } : {})
    }))
    if (saved.ok) setNotice(t('scultaExported', { format: format.toUpperCase() }))
    else if (!saved.canceled) setError(saved.message || t('scultaFailed'))
  })
  const canExport = format === 'sculta' ? !!draft.trim() : current && (format === 'glb' || closed) &&
    (!(format === '3mf' || format === 'stl') || (!dirty && !issue))
  const diagnostic = !desktop ? t('scultaDesktop') : missing ? t('scultaMissing')
    : failure ? failure.message || t('scultaFailed') : t('scultaBuilding')
  const stop = interactive ? (e: { stopPropagation(): void }) => e.stopPropagation() : undefined
  return <div data-sculta-viewer="" data-panel={panel} className={className}
    style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', pointerEvents: interactive ? 'auto' : 'none', ...style }}
    onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop} onWheel={stop}
    onKeyDown={e => {
      if (!interactive) return
      if (showPrint) {
        if (e.key === 'Escape') { e.preventDefault(); if (!busy) setPrinting(false) }
        e.stopPropagation()
        return
      }
      if (e.key === 'Escape') return
      e.stopPropagation()
      if (editor && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && !locked && desktop && !missing) {
        e.preventDefault()
        rebuild(draft)
      }
    }}>
    <div className="sculta-stage">
      {result ? <DesignModelViewer scene={scene} workspaceRoot={workspaceRoot} title={name} interactive={interactive}
        dimensions={result.report.parts.length === 1 && current ? result.report : undefined} previewBytes={result.bytes} onThumbnail={result.source === source ? onThumbnail : undefined} />
        : <div role="status" className="flex h-full flex-col items-center justify-center gap-2 overflow-auto bg-ds-card p-4 text-center text-xs text-ds-muted">
          <Box size={28} strokeWidth={1.4} /><strong className="text-sm text-ds-ink">Sculta · {SCULTA_VERSION}</strong>
          <p className="max-w-sm break-words">{!interactive && missing ? t('scultaOpen') : diagnostic}</p>
          {interactive && missing && window.kunGui.enableSculta && <button type="button" disabled={busy} className="rounded-lg bg-accent px-3 py-2 text-white" onClick={enable}>{t('scultaEnable')}</button>}
          {!panel && error && <p role="alert">{error}</p>}
        </div>}
      {result && !current && <span role="status" className="absolute left-2 top-12 rounded-md bg-ds-card px-2 py-1 text-xs text-ds-ink shadow-sm">
        {t(loading ? 'scultaBuilding' : 'scultaStale')}
      </span>}
      {interactive && !panel && <button type="button" onClick={() => setExpanded(true)} className="absolute bottom-10 left-2 flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 py-1.5 text-xs font-medium text-ds-ink">
        <SlidersHorizontal size={14} />{editor ? t('scultaParameters') : 'Sculta'}
      </button>}
    </div>
    {panel && showPrint && result && revision && <ScultaPrintPanel revision={revision} title={name} source={source} version={version} report={result.report}
      run={action} busy={busy} error={error} close={() => { setPrinting(false); setError('') }} />}
    {panel && !showPrint && <aside className="model-inspector flex min-h-0 flex-col border-l border-ds-border bg-ds-card text-xs text-ds-ink" aria-label="Sculta">
      <header className="flex flex-wrap items-center gap-1 border-b border-ds-border-muted p-2">
        <strong className="mr-auto pl-1">Sculta <span className="text-[10px] font-normal text-ds-muted">{SCULTA_VERSION}</span></strong>
        {dirty && <span className="text-[10px] text-ds-muted">{t('designModelEditDirty')}</span>}
        {editor && <button type="button" disabled={locked || !dirty} title={t('scultaReset')} aria-label={t('scultaReset')}
          onClick={restore}><RotateCcw size={14} /></button>}
        <button type="button" aria-label={t('close')} onClick={() => setExpanded(false)}><X size={16} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        <div className="mb-3 flex flex-wrap gap-1">
          <button type="button" aria-pressed={!code} onClick={() => setCode(false)}>{t('scultaParameters')}</button>
          <button type="button" aria-pressed={code} onClick={() => setCode(true)}>{t('scultaSource')}</button>
        </div>
        <fieldset disabled={busy || !editor} className="mb-3">
          {code ? <textarea aria-label={t('scultaSource')} spellCheck={false} wrap="off" maxLength={SCULTA_MAX_CHARS}
            className="min-h-36 resize-y font-mono leading-relaxed" rows={12} value={draft} onChange={e => change(e.target.value)} />
            : <Parameters key={reset} source={draft} change={change} />}
        </fieldset>
        {failure && result && <p role="alert" className="mb-3 whitespace-pre-wrap break-words">{diagnostic}</p>}
        {dirty && <p className="mb-3 rounded-lg bg-accent-soft p-2 leading-relaxed text-ds-ink" role="status">
          {previous && changed && <strong className="block break-words">{changed.name} · {previous.literal} → {changed.literal}</strong>}
          {t(current ? 'scultaSaveFirst' : 'scultaBuildFirst')}
        </p>}
        {issue && <p role="alert" className="mb-2 text-amber-700 dark:text-amber-300">{t(issue)}</p>}
        {result && <Geometry report={result.report} />}
      </div>
      <footer className="grid gap-1.5 border-t border-ds-border-muted p-2">
        {error && <p role="alert" className="max-h-20 overflow-auto break-words">{error}</p>}
        {(busy || notice) && <p role="status" className="text-ds-muted">{busy ? t('designModelEditSaving') : notice}</p>}
        {desktop && <div className="flex flex-wrap gap-1">
          {missing && result && window.kunGui.enableSculta ? <button type="button" className="primary" disabled={busy} onClick={enable}>{t('scultaEnable')}</button>
            : !missing && <button type="button" className="grow border border-ds-border" onClick={() => rebuild(draft)} disabled={locked || !draft.trim()}>
              <Play size={13} />{t(loading ? 'scultaBuilding' : 'scultaBuild')}
            </button>}
          {editor && <button type="button" className="grow border border-ds-border" disabled={!current || !dirty || busy} onClick={save}>{t('designModelEditSave')}</button>}
        </div>}
        {editor && window.kunGui?.exportSculta && <button type="button" className="primary" disabled={busy || !printable}
          onClick={() => { setError(''); setNotice(''); setPrinting(true) }}><Printer size={14} />{t('scultaPrepare')}</button>}
        {window.kunGui?.exportSculta && <div className="flex gap-1.5">
          <select aria-label={t('scultaFormat')} disabled={busy} value={format} onChange={e => setFormat(e.target.value as ScultaFormat)}>
            {SCULTA_FORMATS.map(id => <option key={id} value={id}>{id === 'sculta' ? '.sculta' : id.toUpperCase()}</option>)}
          </select>
          <button type="button" className="shrink-0 border border-ds-border" disabled={busy || !canExport} onClick={exportModel}>
            <Download size={14} />{t('canvasMenuExport')}
          </button>
        </div>}
      </footer>
    </aside>}
  </div>
}
