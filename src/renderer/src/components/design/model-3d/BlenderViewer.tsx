import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Aperture, Box, Download, Loader2, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { BLENDER_RECHECK_EVENT, type BlenderPreview } from '@shared/design-blender'
import { BlenderDownload } from '../../../design/BlenderPresentationCard'
import { withNativeDialog } from '../../../lib/native-dialog-activity'
import DesignModelViewer, { type ModelViewerProps } from './DesignModelViewer'
import { captureThumbnail } from './model-viewer'

const button = 'inline-flex min-h-8 items-center justify-center gap-1 rounded-lg px-2 font-medium hover:bg-accent-soft hover:text-accent disabled:opacity-50'

/** Mount only for a validated presentation. The parent keys this viewer by the
 * full scene, so pending responses cannot overwrite another board or revision. */
export default function BlenderViewer({ scene, workspaceRoot, interactive = true, title, className, style, onThumbnail }: ModelViewerProps): ReactElement {
  const { t } = useTranslation('common')
  const [result, setResult] = useState<BlenderPreview>()
  const [orbit, setOrbit] = useState(false)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const fallback = useRef<string | null | undefined>(undefined)
  const thumbnail = useRef(onThumbnail)
  thumbnail.current = onThumbnail
  const sceneKey = JSON.stringify(scene)
  const desktop = !!window.kunGui?.previewBlender
  const missing = result?.ok === false && result.code === 'missing'
  const label = title || t('blenderNew')

  useEffect(() => {
    let active = true
    const run = async () => {
      try {
        const next = await window.kunGui?.previewBlender?.({ scene: JSON.parse(sceneKey) })
        if (active) setResult(next ?? { ok: false, code: 'missing' })
      } catch {
        if (active) setResult({ ok: false, code: 'failed' })
      }
    }
    // Coalesce transient mounts while navigating or panning the canvas.
    const timer = setTimeout(() => void run(), 100)
    return () => { active = false; clearTimeout(timer) }
  }, [sceneKey])

  // WebGL can finish before the native probe. Only publish those pixels on
  // failure: otherwise the canvas would unmount us before Cycles returns.
  useEffect(() => {
    if (result && !result.ok && fallback.current !== undefined) thumbnail.current?.(fallback.current)
    if (result) fallback.current = undefined
  }, [result])

  async function retry(): Promise<void> {
    setChecking(true)
    try {
      const status = await window.kunGui?.blenderStatus?.({ refresh: true })
      if (status) window.dispatchEvent(new Event(BLENDER_RECHECK_EVENT))
      else setResult({ ok: false, code: 'missing' })
    } catch { setResult({ ok: false, code: 'failed' }) } finally { setChecking(false) }
  }

  async function save(format: 'blend' | 'png'): Promise<void> {
    if (!result?.ok || saving || !window.kunGui?.exportBlender) return
    setSaving(true)
    setNotice('')
    try {
      const filename = Array.from(label.replace(/[/\\:\p{Cc}\p{Cf}]+/gu, '-').trim()).slice(0, 60).join('') || 'scene'
      const saved = await withNativeDialog(() => window.kunGui.exportBlender!({ scene, filename, format }))
      if (saved.ok) setNotice(t('scultaExported', { format: format.toUpperCase() }))
      else if (!saved.canceled) setNotice(saved.message || t('blenderExportError'))
    } catch { setNotice(t('blenderExportError')) } finally { setSaving(false) }
  }

  const live = !result?.ok || (interactive && orbit)
  return (
    <div className={className} style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden',
      background: scene.background, pointerEvents: interactive ? 'auto' : 'none', ...style }}
      data-blender={result?.ok ? 'ready' : result?.code ?? 'rendering'} aria-busy={!result || saving || checking}>
      {live && (interactive || result) && <DesignModelViewer scene={scene} workspaceRoot={workspaceRoot}
        title={label} interactive={interactive} onThumbnail={!result ? url => { fallback.current = url } : !result.ok ? onThumbnail : undefined} />}
      {result?.ok && <img alt={label} src={result.image} draggable={false} hidden={live}
        className="h-full w-full object-contain" onLoad={e => thumbnail.current?.(captureThumbnail(e.currentTarget))}
        onError={() => setResult({ ok: false, code: 'failed' })} />}
      {(interactive || !result) && (
        <div className="absolute inset-x-0 bottom-0 flex max-h-full justify-center overflow-auto p-2"
          onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key !== 'Escape') e.stopPropagation() }}>
          <div className="flex min-w-0 flex-wrap items-center justify-center gap-1 rounded-xl border border-ds-border-muted bg-ds-card/95 p-1 text-xs text-ds-ink shadow-sm">
            {!result ? <span role="status" className="flex items-center gap-2 p-2"><Loader2 className="animate-spin" size={14} />{t('blenderRendering')}</span>
              : !result.ok ? <>
                <span role="status" className="px-2 py-1">{t(missing ? 'blenderMissing' : result.code === 'busy' ? 'blenderBusy' : 'blenderFailed')}</span>
                {desktop && missing && <BlenderDownload />}
                {desktop && <button type="button" className={button} disabled={checking} onClick={() => void retry()}><RefreshCw size={13} />{t('blenderRecheck')}</button>}
              </> : <>
                <button type="button" className={`${button} bg-accent-soft text-accent`} onClick={() => setOrbit(value => !value)}>
                  {orbit ? <Aperture size={14} /> : <Box size={14} />}{orbit ? t('blenderRender') : t('designModelView')}
                </button>
                {window.kunGui?.exportBlender && (['png', 'blend'] as const).map(format => (
                  <button key={format} type="button" data-blender-save={format} className={button} disabled={saving}
                    aria-label={`${t('canvasMenuExport')} .${format}`} onClick={() => void save(format)}>
                    <Download size={13} />{format === 'blend' ? '.blend' : 'PNG'}
                  </button>
                ))}
                {notice && <span className="break-words px-2" role="status">{notice}</span>}
              </>}
          </div>
        </div>
      )}
    </div>
  )
}
