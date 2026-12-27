import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { Check, Columns2, LayoutGrid, Search, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { designArtifactVersionLabel, type DesignDirectionStatus } from '../../../../design/design-types'
import { BoardPreview } from './BoardPreview'
import { decisionKeys, decisions, reviewStatuses, type Board, type BoardGroup } from './board-navigation'
import { sameRevision } from './board-revisions'
import './board-gallery.css'

type Props = {
  groups: BoardGroup[]
  workspaceRoot: string
  currentId?: string
  onClose: () => void
  onOpen: (board: Board, group: BoardGroup) => void
  onCompare: (a: Board, b: Board) => void
  onDecide: (board: Board, status: DesignDirectionStatus) => void
}

function versionLabel({ version, artifact }: Board): string {
  return version && artifact ? designArtifactVersionLabel(version, artifact.versions.length - artifact.versions.indexOf(version)) : ''
}

function device({ shape }: Board) {
  return shape.devicePreset ?? (shape.width <= 520 ? 'mobile' : shape.width < 1024 ? 'tablet' : 'desktop')
}

export function BoardGallery({ groups, workspaceRoot, currentId, onClose, onOpen, onCompare, onDecide }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<Board['status'] | 'all'>('all')
  const [group, setGroup] = useState('all')
  const [size, setSize] = useState('')
  const [version, setVersion] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [includeArchived, setIncludeArchived] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { input.current?.focus() }, [])
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0 }, [search, group, status, size, version])
  const name = (g: BoardGroup) => g.title || t(g.id === 'all' ? 'canvasNavAll' : g.id === 'loose' ? 'canvasNavLoose' : 'canvasSectionUntitled')
  const all = groups[0].boards
  const selected = picked.flatMap(id => all.filter(b => b.shape.id === id && !b.missing))
  const versions = [...new Set(all.map(versionLabel).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const query = search.trim().toLocaleLowerCase()
  const matched = (groups.length > 1 ? groups.slice(1) : groups).filter(g => group === 'all' || group === g.id)
    .map(g => ({ g, boards: g.boards.filter(b => (!size || device(b) === size) && (!version || versionLabel(b) === version) &&
      (!query || [b.title, b.artifact?.title, b.artifact?.direction?.name, name(g)].join(' ').toLocaleLowerCase().includes(query))) }))
  const found = matched.flatMap(g => g.boards)
  const archived = found.filter(b => b.status === 'archived').length
  const hide = status === 'all' && !includeArchived && !query && archived < found.length
  const visible = matched.map(({ g, boards }) => ({ g, boards: boards.filter(b => status === 'all' ? !hide || b.status !== 'archived' : b.status === status) }))
    .filter(g => g.boards.length)
  function toggle(b: Board) {
    const ids = selected.map(item => item.shape.id)
    setPicked(ids.includes(b.shape.id) ? ids.filter(id => id !== b.shape.id) : [...ids, b.shape.id].slice(0, 2))
  }
  function keyDown(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    if (e.key !== 'Tab') return
    const items = e.currentTarget.querySelectorAll<HTMLElement>('input,select:enabled,button:enabled')
    const start = items[0], end = items[items.length - 1]
    if (e.target === (e.shiftKey ? start : end)) {
      e.preventDefault(); (e.shiftKey ? end : start).focus()
    }
  }
  return <section className="bn-gallery" role="dialog" aria-modal="true" aria-label={t('canvasNavLibrary')}
    onKeyDown={keyDown} onWheel={e => e.stopPropagation()}>
    <header><LayoutGrid size={17} /><h2>{t('canvasNavLibrary')}</h2>
      <label><Search size={15} /><input ref={input} type="search" placeholder={t('canvasResourceSearch')}
        aria-label={t('canvasResourceSearch')} value={search} onChange={e => setSearch(e.target.value)} /></label>
      <button type="button" title={t('canvasFocusBack')} aria-label={t('canvasFocusBack')} onClick={onClose}><X size={18} /></button>
    </header>
    <div className="bg-controls">
      <div className="bg-tabs">
        {(['all', ...reviewStatuses] as const).map(s => <button key={s} type="button" data-filter={s} aria-pressed={s === status}
          onClick={() => setStatus(s)}>{s !== 'all' && <i data-status={s} />}{t(s === 'all' ? 'canvasNavAll' : decisionKeys[s])}
          <b>{s === 'all' ? found.length : found.filter(b => b.status === s).length}</b></button>)}
      </div>
      <div className="bg-filters">
        {groups.length > 1 && <select aria-label={t('canvasNavGroups')} value={group} onChange={e => setGroup(e.target.value)}>
          {groups.map(g => <option key={g.id} value={g.id}>{name(g)}</option>)}
        </select>}
        <select aria-label={t('canvasNavDevices')} value={size} onChange={e => setSize(e.target.value)}>
          <option value="">{t('canvasNavDevices')}</option>
          <option value="mobile">{t('canvasDeviceMobile')}</option><option value="tablet">{t('canvasDeviceTablet')}</option>
          <option value="desktop">{t('canvasDeviceDesktop')}</option>
        </select>
        {!!versions.length && <select aria-label={t('canvasNavVersions')} value={version} onChange={e => setVersion(e.target.value)}>
          <option value="">{t('canvasNavVersions')}</option>{versions.map(v => <option key={v}>{v}</option>)}
        </select>}
      </div>
    </div>
    <div ref={list} className="bg-list">
      {!visible.length && <button className="bg-reset" type="button" onClick={() => {
        setSize(''); setGroup('all'); setSearch(''); setVersion(''); setStatus('all'); input.current?.focus()
      }}>{t('canvasNavNoMatches')}</button>}
      {visible.map(({ g, boards }) => <section key={g.id}>
        <h3>{name(g)} <small>{boards.length}</small></h3>
        <div className="bg-cards">{boards.map(b => {
          const id = b.shape.id
          const index = selected.indexOf(b)
          const available = !b.missing && (index !== -1 || (selected.length < 2 && !selected.some(item => sameRevision(item, b))))
          const label = b.missing ? t('canvasNavCompareMissing') : t(decisionKeys[b.status])
          return <article key={id} data-selected={index !== -1} data-current={currentId === id}>
            <button type="button" className="bg-open" onClick={() => onOpen(b, g)} title={b.title}>
              <BoardPreview workspaceRoot={workspaceRoot} board={b} mode="list" />
              <strong>{b.title}</strong>
            </button>
            <button type="button" className="bg-pick" disabled={!available} title={t('canvasNavCompare')}
              aria-label={`${t('canvasNavCompare')} · ${b.title}`} aria-pressed={index !== -1} onClick={() => toggle(b)}>
              {index < 0 ? <Columns2 size={15} /> : <><Check size={13} />{index ? 'B' : 'A'}</>}
            </button>
            <div className="bg-meta">
              <label className="bn-decision">{!b.missing && <i data-status={b.status} />}<span>{label}</span>
                {!b.shape.locked && !b.missing && <select value={b.status} aria-label={`${b.title} · ${t('canvasNavStatus')}`}
                  onChange={e => { const next = decisions.find(s => s === e.target.value); if (next) onDecide(b, next) }}>
                  {b.status === 'direction' && <option value="direction" disabled>{t(decisionKeys.direction)}</option>}
                  {decisions.map(s => <option value={s} key={s}>{t(decisionKeys[s])}</option>)}
                </select>}
              </label>
              <small>{Math.round(b.shape.width)} × {Math.round(b.shape.height)}</small>
            </div>
          </article>
        })}</div>
      </section>)}
      {hide && archived > 0 && <button className="bg-reset" type="button" onClick={() => setIncludeArchived(true)}>
        {t('canvasNavArchived')} · +{archived}
      </button>}
    </div>
    <footer>{selected.map((b, i) => <button type="button" title={b.title} key={b.shape.id} onClick={() => toggle(b)}>
      {i ? 'B' : 'A'} <strong>{b.title}</strong><X size={13} />
    </button>)}
      <button type="button" className="bg-compare" disabled={selected.length !== 2} onClick={() => onCompare(selected[0], selected[1])}>
        <Columns2 size={16} />{t('canvasNavCompare')} · {selected.length}/2
      </button>
    </footer>
  </section>
}
