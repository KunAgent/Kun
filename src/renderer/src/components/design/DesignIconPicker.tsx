import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Copy, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  DesignGlyph, exportDesignGlyph, iconLibraries, loadIconLibrary,
  type Collection, type IconStyle, type LibraryIcon
} from '../../design/design-icon-library'
import { kubaiIcons, searchDesignIcons } from '../../design/design-icon-catalog'
import { copyTextWithFeedback } from '../../lib/copy-text-with-feedback'

const pageSize = 60
const button = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 hover:bg-ds-hover disabled:opacity-40'
const field = 'h-8 rounded-lg border border-ds-border bg-transparent px-2 text-ds-ink'
const initialStyle: IconStyle = { size: 16, stroke: 1.8, variant: 'solid-tint', color: '' }

type Props = {
  label: string
  onClose: () => void
  onAsk?: (seed: string) => void
  target?: 'selection' | 'canvas'
  onApply: (svg: string, id: string, size: number) => Promise<boolean>
}

export default function DesignIconPicker({ label, onClose, onAsk, onApply, target = 'selection' }: Props): React.JSX.Element {
  const { t } = useTranslation('common')
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const [collection, setCollection] = useState<Collection>('kubai-line')
  const [entries, setEntries] = useState<LibraryIcon[]>(kubaiIcons)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState('')
  const [style, setStyle] = useState(initialStyle)
  const [status, setStatus] = useState<'ready' | 'loading' | 'failed' | 'saving' | 'blocked'>('ready')
  const results = useMemo(() => searchDesignIcons(entries, query), [entries, query])
  const visible = results.slice(page * pageSize, (page + 1) * pageSize)
  const icon = visible.find(item => item.id === selected) ?? visible[0]
  const saving = status === 'saving'
  const kubai = collection === 'kubai-line'

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    let active = true
    setStatus('loading')
    setEntries([])
    void loadIconLibrary(collection).then(items => {
      if (active) { setEntries(items); setStatus('ready') }
    }, () => { if (active) setStatus('failed') })
    return () => { active = false }
  }, [collection])

  const getSvg = (): string => exportDesignGlyph(preview.current!.querySelector('svg')!)
  const apply = async (): Promise<void> => {
    if (!icon || saving) return
    setStatus('saving')
    try {
      if (await onApply(getSvg(), icon.id, style.size)) { onClose(); return }
    } catch { /* The selection may have expired while the dialog was open. */ }
    setStatus('blocked')
  }
  return createPortal(
    <dialog ref={dialog} data-design-icons="" aria-label={t('designIcons')}
      className="pointer-events-auto m-auto max-h-[90vh] w-[620px] max-w-[94vw] overflow-auto rounded-2xl border border-ds-border bg-ds-elevated p-4 text-xs text-ds-ink shadow-2xl backdrop:bg-black/25"
      onCancel={event => { event.preventDefault(); if (!saving) onClose() }}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{t('designIcons')}</h2>
        <span className="min-w-0 flex-1 truncate text-ds-muted">/ {label}</span>
        <button type="button" className={button} disabled={saving} onClick={onClose} aria-label={t('close')}><X size={16} /></button>
      </header>
      {target === 'canvas' && <p className="mb-3 leading-5 text-ds-muted">{t('canvasIconHint')}</p>}
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <div className="flex gap-2">
          <select className={field} value={collection} aria-label={t('designIcons')} onChange={e => {
            setCollection(e.target.value as Collection); setPage(0); setSelected('')
            setQuery(current => current.replace(/^[a-z-]+[:：]/i, ''))
          }}>
            {Object.entries(iconLibraries).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
          </select>
          <label className={`${field} flex min-w-0 flex-1 items-center gap-2 focus-within:border-accent`}>
            <Search size={15} className="shrink-0 text-ds-muted" />
            <input autoFocus type="search" className="min-w-0 flex-1 bg-transparent outline-none" placeholder={t('designIconSearch')}
              aria-label={t('designIconSearch')} value={query} onChange={e => {
                const value = e.target.value
                const prefix = /^([a-z-]+):/.exec(value.normalize('NFKC').trim().toLowerCase())?.[1]
                if (prefix && Object.hasOwn(iconLibraries, prefix)) setCollection(prefix as Collection)
                setQuery(value); setPage(0); setSelected('')
              }} />
          </label>
        </div>
        <div className="grid h-[240px] grid-cols-6 content-start gap-1 overflow-auto sm:grid-cols-10" key={`${collection}-${page}-${query}`}>
          {visible.map(item => <button type="button" key={item.id} aria-label={item.id} title={item.id} aria-pressed={icon === item}
            className={`flex h-9 items-center justify-center rounded-lg ${icon === item ? 'bg-accent-soft text-accent ring-1 ring-inset ring-accent' : 'hover:bg-ds-hover'}`}
            onClick={() => setSelected(item.id)}>
            <DesignGlyph icon={item} style={{ ...style, size: 20, color: '' }} />
          </button>)}
          {!icon && <p className="col-span-full mt-20 text-center text-ds-muted" role="status">
            {status === 'loading' ? '…' : t(status === 'failed' ? 'designIconFailed' : 'designIconEmpty')}
          </p>}
        </div>
        <div className="flex items-center gap-1 text-ds-muted">
          <span className="mr-auto">{iconLibraries[collection]} · {collection === 'lucide' ? 'ISC / MIT' : 'MIT'} · {results.length}</span>
          <button type="button" className={button} disabled={!page} onClick={() => setPage(page - 1)} aria-label={t('designIconPrev')}><ChevronLeft size={14} /></button>
          <span>{results.length ? page + 1 : 0} / {Math.ceil(results.length / pageSize)}</span>
          <button type="button" className={button} disabled={(page + 1) * pageSize >= results.length} onClick={() => setPage(page + 1)} aria-label={t('designIconNext')}><ChevronRight size={14} /></button>
        </div>
        {icon && <>
          <div className="flex items-center gap-3 border-t border-ds-border pt-3">
            <div ref={preview} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-ds-hover"><DesignGlyph icon={icon} style={style} /></div>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="truncate font-mono" title={icon.id}>{icon.id}</div>
              <div className="flex flex-wrap items-center gap-2">
                <select className={field} aria-label={t('designIconSize')} value={style.size} onChange={e => setStyle({ ...style, size: +e.target.value })}>
                  {[12, 14, 15, 16, 18, 20, 24, 32, 48].map(n => <option value={n} key={n}>{n}px</option>)}
                </select>
                {kubai && <select className={field} aria-label={t('designIconStyle')} value={style.variant} onChange={e => setStyle({ ...style, variant: e.target.value as IconStyle['variant'] })}>
                  {['solid-tint', 'outline', 'line-duo', 'fill'].map(name => <option key={name}>{name}</option>)}
                </select>}
                {(kubai || collection === 'lucide') && <select className={field} aria-label={t('designIconStroke')} value={style.stroke} onChange={e => setStyle({ ...style, stroke: +e.target.value })}>
                  {[1.5, 1.8, 2, 2.5].map(n => <option value={n} key={n}>{n}</option>)}
                </select>}
                <input type="color" className="h-7 w-7 cursor-pointer bg-transparent" aria-label={t('designIconColor')} value={style.color || '#64748b'} onChange={e => setStyle({ ...style, color: e.target.value })} />
                <button type="button" className={`${button} ${!style.color ? 'text-accent' : ''}`} aria-pressed={!style.color} onClick={() => setStyle({ ...style, color: '' })}>currentColor</button>
              </div>
            </div>
          </div>
          {status === 'blocked' && <div role="alert" className="text-ds-muted">{target === 'canvas' ? t('canvasToolUploadFailed') : t('designIconBlocked')}</div>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" className={`${button} mr-auto border border-ds-border`} onClick={() => void copyTextWithFeedback(getSvg(), t)}><Copy size={14} />{t('designIconCopy')}</button>
            {onAsk && <button type="button" className={`${button} border border-ds-border`} onClick={() => {
              const seed = `${t('designIconSeed')}\n${getSvg()}`
              onClose(); onAsk(seed)
            }}>{t('canvasElementAskKun')}</button>}
            <button type="button" className="h-8 rounded-lg bg-accent px-3 font-medium text-white" onClick={() => void apply()}>{saving ? '…' : target === 'canvas' ? t('canvasInsertIcon') : t('designIconApply')}</button>
          </div>
        </>}
      </fieldset>
    </dialog>, document.body
  )
}
