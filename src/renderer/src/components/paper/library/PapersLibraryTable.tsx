import { ArrowDown, ArrowUp, FileCheck2, FileText, MoreHorizontal, NotebookPen } from 'lucide-react'
import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { PaperLibrarySort, PaperLibrarySortKey } from '@shared/paper/paper-library-types'
import type { PaperSpaceItem } from '../../../paper/paper-space-store'
import { PaperTitleText } from '../PaperTitleText'
import { PaperQuickActions } from '../PaperQuickActions'
import '../../sidebar/list-exit-motion.css'
import type { ListExitEntry } from '../../sidebar/use-list-exit-motion'
import { paperByline, statusLabelKey } from './PaperLibraryTable'

type Props = {
  items: PaperSpaceItem[]
  itemEntries?: ListExitEntry<PaperSpaceItem>[]
  selection: ReadonlySet<string>
  sort: PaperLibrarySort
  onToggle: (key: string) => void
  onToggleAll: () => void
  onSort: (key: PaperLibrarySortKey) => void
  onOpen: (item: PaperSpaceItem) => void
  onMenu: (item: PaperSpaceItem, x: number, y: number) => void
}

export function PapersLibraryTable({ items, itemEntries, selection, sort, onToggle, onToggleAll, onSort, onOpen, onMenu }: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const allSelected = items.length > 0 && items.every((item) => selection.has(item.key))
  const someSelected = !allSelected && items.some((item) => selection.has(item.key))
  const renderedItems: ListExitEntry<PaperSpaceItem>[] = itemEntries ?? items.map((item) => ({ item, exiting: false }))
  const SortIcon = sort.dir === 'asc' ? ArrowUp : ArrowDown
  const header = (label: string, key: PaperLibrarySortKey, className: string): ReactElement => (
    <th className={className} scope="col" aria-sort={sort.key === key ? sort.dir === 'asc' ? 'ascending' : 'descending' : undefined}>
      <button type="button" className="papers-table-sort" onClick={() => onSort(key)}>
        {label}{sort.key === key ? <SortIcon size={13} aria-hidden /> : null}
      </button>
    </th>
  )
  const formatter = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' })
  return (
    <table className="papers-library-table" aria-label={t('workSidebarLibrary')}>
      <thead>
        <tr>
          <th className="papers-check-cell" scope="col">
            <label className="papers-check-hit">
              <input type="checkbox" checked={allSelected} onChange={onToggleAll} aria-label={t('writePaperSelectAll')}
                ref={(node) => { if (node) node.indeterminate = someSelected }} />
            </label>
          </th>
          {header(t('writePaperColTitle'), 'title', 'papers-main-cell')}
          {header(t('writePaperColStatus'), 'status', 'papers-status-cell')}
          {header(t('writePaperColAdded'), 'importedAt', 'papers-date-cell')}
          <th className="papers-menu-cell" scope="col"><span className="sr-only">{t('paperSpaceActions')}</span></th>
        </tr>
      </thead>
      <tbody>
        {renderedItems.map(({ item, exiting }) => {
          const { entry } = item
          const status = entry.meta.status ?? 'unread'
          const byline = paperByline(entry.meta)
          const tags = entry.meta.tags ?? []
          const time = Date.parse(entry.meta.importedAt)
          const PdfIcon = entry.hasPdf ? FileCheck2 : FileText
          return (
            <tr key={item.key} className={exiting ? 'kun-list-exit-table-row' : undefined}
              data-exiting={exiting ? 'true' : undefined} aria-hidden={exiting || undefined}
              data-paper-source={item.libraryRoot} data-paper-unit={entry.unitDir}
              data-selected={!exiting && selection.has(item.key) || undefined}
              onContextMenu={exiting ? undefined : (event) => { event.preventDefault(); onMenu(item, event.clientX, event.clientY) }}>
              <td className="papers-check-cell">
                <label className="papers-check-hit">
                  <input type="checkbox" disabled={exiting} checked={selection.has(item.key)} onChange={() => onToggle(item.key)} aria-label={entry.meta.title} />
                </label>
              </td>
              <td className="papers-main-cell">
                <button type="button" className="papers-title-button" disabled={exiting} onClick={() => onOpen(item)}>
                  <PaperTitleText title={entry.meta.title} />
                </button>
                {byline ? <div className="papers-paper-byline" title={byline}>{byline}</div> : null}
                <div className="papers-paper-meta">
                  <span><PdfIcon size={14} aria-hidden />{t(entry.hasPdf ? 'paperSpacePdfReady' : 'writePaperMissingPdf')}</span>
                  {entry.hasPdf && entry.lastPage ? <span>{t('paperSpaceSelectionPage', { page: entry.lastPage })}{entry.pageCount ? ` / ${entry.pageCount}` : ''}</span> : null}
                  {entry.hasNotes ? <span><NotebookPen size={13} aria-hidden />{t('paperSpaceNotesReady')}</span> : null}
                  {entry.meta.researchValue && <span className="papers-tag">{t(`paperValue_${entry.meta.researchValue}`)}</span>}
                  {entry.meta.usedInWriting && <span>{t('paperUsedInWriting')}</span>}
                  {entry.meta.projects?.length ? <span className="papers-tag" title={entry.meta.projects.join(' · ')}>
                    {entry.meta.projects[0]}{entry.meta.projects.length > 1 ? ` +${entry.meta.projects.length - 1}` : ''}
                  </span> : null}
                  {tags.slice(0, 2).map((tag) => <span className="papers-tag" key={tag} title={tag}>{tag}</span>)}
                  {tags.length > 2 ? <span className="papers-tag" title={tags.slice(2).join(', ')}>+{tags.length - 2}</span> : null}
                </div>
                {entry.meta.researchNote && <div className="papers-paper-byline" title={entry.meta.researchNote}>{t('paperResearchNote')} · {entry.meta.researchNote}</div>}
              </td>
              <td className="papers-status-cell"><span className={`papers-status is-${status}`}><span aria-hidden />{t(statusLabelKey(status))}</span></td>
              <td className="papers-date-cell" title={entry.meta.importedAt}>{Number.isNaN(time) ? '—' : formatter.format(time)}</td>
              <td className="papers-menu-cell">
                <div className="papers-row-actions">
                  <PaperQuickActions target={item} placement="library" disabled={exiting} />
                  <button type="button" className="papers-icon-button" disabled={exiting} aria-label={t('paperSpaceMoreFor', { title: entry.meta.title })}
                    onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); onMenu(item, box.right, box.bottom) }}>
                    <MoreHorizontal size={18} strokeWidth={1.75} />
                  </button>
                </div>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
