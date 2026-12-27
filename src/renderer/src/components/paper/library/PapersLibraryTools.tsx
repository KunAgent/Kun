import { useId, useRef, useState, type ReactElement } from 'react'
import { ArrowDownWideNarrow, FileText, Globe2, RefreshCw, Search, SlidersHorizontal, Star, Tag, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { PAPER_RESEARCH_VALUES } from '@shared/paper/paper-meta-v2'
import type { PaperLibrarySortKey } from '@shared/paper/paper-library-types'
import { selectTabByKey } from '../../../lib/tab-list-navigation'
import { usePaperSpaceStore } from '../../../paper/paper-space-store'
import { refreshPaperSpace } from '../../../paper/paper-space'
import { statusLabelKey } from './PaperLibraryTable'

const STATUSES = ['', 'unread', 'reading', 'read'] as const

type Props = {
  counts: Record<typeof STATUSES[number] | 'favorites', number>
  countKnown: boolean
  tags: string[]
  projects: Map<string, number>
  searchOnline: () => void
}

export function PapersLibraryTools({ counts, countKnown, tags, projects, searchOnline }: Props): ReactElement {
  const { t } = useTranslation('common')
  const { filter, setFilter, sort, setSort, loading } = usePaperSpaceStore()
  const input = useRef<HTMLInputElement>(null)
  const [showFilters, setShowFilters] = useState(false)
  const filterId = useId()
  const active = [filter.project, filter.researchValue, filter.tag, filter.pdf, filter.status, filter.recent].filter(Boolean).length
  const sortChoices = [
    ['importedAt:desc', t('paperSpaceRecentlyImported')], ['importedAt:asc', t('paperSpaceOldestImported')],
    ['lastOpenedAt:desc', t('paperSpaceRecentlyRead')], ['title:asc', `${t('writePaperColTitle')} A–Z`],
    ['title:desc', `${t('writePaperColTitle')} Z–A`], ['year:desc', t('writePaperColYear')],
    ['status:asc', `${t('writePaperColStatus')} ↑`], ['status:desc', `${t('writePaperColStatus')} ↓`]
  ]
  return (
    <>
      <div className="papers-search-line">
        <div className="papers-search">
          <Search size={17} strokeWidth={1.75} aria-hidden />
          <input type="search" ref={input} value={filter.query} onChange={(event) => setFilter({ query: event.target.value })}
            placeholder={t('writePaperSearchPlaceholder')} aria-label={t('writePaperSearchPlaceholder')} />
          {filter.query ? <button type="button" className="papers-icon-button" aria-label={t('paperClearSearch')}
            onClick={() => { setFilter({ query: '' }); input.current?.focus() }}><X size={15} /></button> : null}
          <button type="button" className="papers-search-online" onClick={searchOnline}>
            <Globe2 size={16} aria-hidden />{t('paperSearchOnline')}
          </button>
        </div>
        <button type="button" className="papers-filter papers-favorites" aria-pressed={Boolean(filter.favoritesOnly)}
          onClick={() => setFilter({ favoritesOnly: !filter.favoritesOnly })}>
          <Star size={15} fill={filter.favoritesOnly ? 'currentColor' : 'none'} />{t('paperFavorites')}
          <span className="papers-filter-count">{countKnown ? counts.favorites : '—'}</span>
        </button>
        <button type="button" className="papers-filter papers-tools-toggle" aria-controls={filterId}
          aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}>
          <SlidersHorizontal size={15} />{t('mobileWorkPaperFilterSort')}
          {active ? <span className="papers-filter-count">{active}</span> : null}
        </button>
        <button type="button" className="papers-icon-button" onClick={() => void refreshPaperSpace()} disabled={loading}
          title={t('writeRefreshWorkspace')} aria-label={t('writeRefreshWorkspace')}>
          <RefreshCw size={16} className={loading ? 'motion-safe:animate-spin' : ''} />
        </button>
      </div>
      <div id={filterId} className="papers-filters" data-open={showFilters}>
        <div className="papers-status-tabs" role="tablist" onKeyDown={selectTabByKey} aria-label={t('writePaperFilterStatus')}>
          {STATUSES.map((status) => (
            <button type="button" role="tab" key={status} aria-selected={!filter.recent && filter.status === status}
              tabIndex={(filter.recent ? !status : filter.status === status) ? 0 : -1} className="papers-filter"
              onClick={() => setFilter({ status, recent: false })}>
              {t(status ? statusLabelKey(status) : 'writePaperFilterAll')}
              <span className="papers-filter-count">{countKnown ? counts[status] : '—'}</span>
            </button>
          ))}
        </div>
        <div className="papers-refine">
          <label className="papers-select papers-sort"><ArrowDownWideNarrow size={16} aria-hidden />
            <select value={`${sort.key}:${sort.dir}`} aria-label={t('paperSpaceSort')} onChange={(event) => {
              const [key, dir] = event.target.value.split(':')
              setSort({ key: key as PaperLibrarySortKey, dir: dir as 'asc' | 'desc' })
            }}>
              {sortChoices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="papers-select" data-active={Boolean(filter.pdf)}><FileText size={15} aria-hidden />
            <select value={filter.pdf ?? ''} aria-label={t('paperFilterPdf')} onChange={(event) => setFilter({ pdf: event.target.value as 'ready' | 'missing' | '' })}>
              <option value="">{t('paperFilterPdf')}</option><option value="ready">{t('paperSpacePdfReady')}</option><option value="missing">{t('writePaperMissingPdf')}</option>
            </select>
          </label>
          {projects.size || filter.project ? <label className="papers-select" data-active={Boolean(filter.project)}>
            <select value={filter.project ?? ''} aria-label={t('paperProjects')} onChange={(event) => setFilter({ project: event.target.value })}>
              <option value="">{t('paperProjects')}</option>
              {filter.project && !projects.has(filter.project) && <option value={filter.project}>{filter.project} (0)</option>}
              {[...projects].map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
            </select>
          </label> : null}
          <label className="papers-select" data-active={Boolean(filter.researchValue)}>
            <select value={filter.researchValue ?? ''} aria-label={t('paperResearchValue')}
              onChange={(event) => setFilter({ researchValue: event.target.value as typeof filter.researchValue })}>
              <option value="">{t('paperResearchValue')}</option>
              {PAPER_RESEARCH_VALUES.map((value) => <option key={value} value={value}>{t(`paperValue_${value}`)}</option>)}
            </select>
          </label>
          {tags.length || filter.tag ? <label className="papers-select" data-active={Boolean(filter.tag)}><Tag size={15} aria-hidden />
            <select value={filter.tag} aria-label={t('writePaperFilterTag')} onChange={(event) => setFilter({ tag: event.target.value })}>
              <option value="">{t('writePaperFilterTagAll')}</option>
              {filter.tag && !tags.includes(filter.tag) ? <option value={filter.tag}>{filter.tag}</option> : null}
              {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
            </select>
          </label> : null}
        </div>
      </div>
    </>
  )
}
