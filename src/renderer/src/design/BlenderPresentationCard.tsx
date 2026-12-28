import { useEffect, useState, type ReactElement } from 'react'
import { Aperture, ArrowUpRight, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { BLENDER_DOWNLOAD, BLENDER_RECHECK_EVENT, type BlenderStatus } from '@shared/design-blender'

export function BlenderDownload(): ReactElement {
  const { t } = useTranslation('common')
  const [failed, setFailed] = useState(false)
  return failed ? <span className="select-text break-all">{BLENDER_DOWNLOAD}</span> : (
    <button type="button" className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
      title={BLENDER_DOWNLOAD} onClick={() => void window.kunGui.openExternal(BLENDER_DOWNLOAD).catch(() => setFailed(true))}>
      {t('blenderDownload')}<ArrowUpRight aria-hidden size={14} />
    </button>
  )
}

export function BlenderPresentationCard({ start, disabled }: { start: () => void; disabled: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const [status, setStatus] = useState<BlenderStatus>()
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    void (async () => {
      const engine = await window.kunGui.blenderStatus?.({ refresh: revision > 0 }).catch(() => null)
      if (!active) return
      setStatus(engine ?? null)
      if (engine && revision) window.dispatchEvent(new Event(BLENDER_RECHECK_EVENT))
    })()
    return () => { active = false }
  }, [revision])
  const checking = status === undefined
  return (
    <section className="flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-ds-border bg-ds-card p-4">
      <div className="min-w-0 flex-1 basis-60">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ds-ink">
          <Aperture className="shrink-0 text-accent" size={17} aria-hidden />{t('blenderNew')}
        </h3>
        <p className="mt-1 text-xs leading-5" role="status">
          {checking ? t('designCanvasLoading') : status ? t('blenderReady', status) : t('blenderMissing')}
        </p>
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-3 text-xs">
        {!status && !checking && <BlenderDownload />}
        <button type="button" disabled={checking} title={t('blenderRecheck')} aria-label={t('blenderRecheck')}
          className="grid h-8 w-8 place-items-center rounded-lg hover:bg-ds-hover hover:text-ds-ink"
          onClick={() => { setStatus(undefined); setRevision(value => value + 1) }}>
          <RefreshCw size={14} className={checking ? 'animate-spin' : ''} aria-hidden />
        </button>
        <button type="button" disabled={disabled} data-artifact-new="design-blender" onClick={start}
          className="min-h-9 rounded-xl bg-accent-soft px-3 py-1 font-semibold text-accent hover:underline disabled:opacity-50">
          {t('blenderTry')}
        </button>
      </div>
    </section>
  )
}
