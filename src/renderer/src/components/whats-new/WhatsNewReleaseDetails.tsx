import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReleaseNoteItem, ReleaseNotesSummary } from '@shared/release-notes-summary'
import type { WhatsNewContent } from './whats-new-content'
import { WhatsNewOlderVersions } from './WhatsNewOlderVersions'

type Props = {
  content: WhatsNewContent
  summary: ReleaseNotesSummary
  titleId: string
  backRef: Ref<HTMLButtonElement>
  highlights: readonly ReleaseNoteItem[]
  initialItem?: ReleaseNoteItem
  onHighlight: (index: number) => void
  onBack: () => void
  onClose: () => void
  onChangelog: () => void
}

type Category = 'features' | 'fixes'

/** Both tabs read the bundled release, not just the highlights selected for the deck. */
export function WhatsNewReleaseDetails({
  content, summary, titleId, backRef, highlights, initialItem, onHighlight, onBack, onClose, onChangelog
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const id = useId()
  const groups = (['features', 'fixes'] as const).filter(group => summary[group].length)
  const [category, setCategory] = useState<Category>(() =>
    initialItem && summary.fixes.includes(initialItem) ? 'fixes' : groups[0]
  )
  const [expanded, setExpanded] = useState<number | null>(() => initialItem ? summary[category].indexOf(initialItem) : 0)
  const tabs = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLDivElement>(null)
  const fixes = category === 'fixes'

  // A highlighted item need not be the first row (or even one of the first three).
  useLayoutEffect(() => {
    const row = target.current
    if (row?.parentElement) row.parentElement.scrollTop = row.offsetTop
  }, [])

  function select(group: Category): void {
    if (group !== category) {
      setCategory(group)
      setExpanded(0)
    }
  }

  function onTabKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (groups.length < 2 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : fixes ? 0 : 1
    select(groups[index])
    tabs.current?.querySelectorAll('button')[index]?.focus()
  }

  return (
    <div className="kun-wn-log">
      <div className="kun-wn-log-top">
        <button type="button" ref={backRef} className="kun-wn-return" onClick={onBack}>
          <ChevronLeft size={15} aria-hidden="true" /> {t('whatsNewDeckBack')}
        </button>
        <span><Check size={14} aria-hidden="true" />{t('whatsNewReady')}</span>
      </div>
      <div className="kun-wn-log-title">
        <h2 id={titleId}>{t('whatsNewDeckTitle', { version: content.version })}</h2>
        {content.previousVersion && (
          <span>{content.previousVersion}<ArrowRight size={14} aria-hidden="true" />{content.version}</span>
        )}
      </div>
      <div ref={tabs} className="kun-wn-log-tabs" role="tablist" aria-label={t('whatsNewDeckAll')} onKeyDown={onTabKey}>
        {groups.map(group => (
          <button
            key={group} type="button" role="tab" id={`${id}-${group}`} aria-selected={category === group}
            aria-controls={`${id}-list`} tabIndex={category === group ? 0 : -1} onClick={() => select(group)}
          >
            {t(group === 'features' ? 'whatsNewDeckFeatures' : 'whatsNewFixes')}
            <span>{summary[group].length}</span>
          </button>
        ))}
      </div>
      <div key={category} className="kun-wn-log-list" role="tabpanel" id={`${id}-list`} aria-labelledby={`${id}-${category}`}>
        {summary[category].map((item, index) => {
          const open = expanded === index
          const panel = `${id}-${category}-${index}`
          const page = highlights.indexOf(item)
          const hasContent = Boolean((item.title && item.body) || item.steps?.length || page >= 0)
          return (
            <div key={panel} className="kun-wn-log-item" ref={item === initialItem ? target : undefined}>
              <button
                type="button" disabled={!hasContent} aria-expanded={hasContent ? open : undefined}
                aria-controls={hasContent ? panel : undefined} onClick={() => setExpanded(open ? null : index)}
              >
                {fixes ? <Check className="kun-wn-fixed" size={16} aria-hidden="true" /> : (
                  <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                )}
                {item.title || item.body}
                {hasContent && <ChevronDown className="kun-wn-chevron" size={15} aria-hidden="true" />}
              </button>
              {hasContent && (
                <div className="kun-wn-log-description" id={panel} hidden={!open}>
                  {item.title && item.body}
                  {item.steps?.length ? (
                    <ol>
                      {item.steps.map(({ title, body }, step) => (
                        <li key={step}>{title && <strong>{title} </strong>}{body}</li>
                      ))}
                    </ol>
                  ) : null}
                  {page >= 0 && (
                    <button type="button" className="kun-wn-jump" onClick={() => onHighlight(page)}>
                      {t('whatsNewDeckShow')}<ChevronRight size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {content.older.length > 0 && <WhatsNewOlderVersions versions={content.older} />}
      </div>
      <footer className="kun-wn-log-footer">
        {content.changelogUrl && (
          <button type="button" className="kun-wn-full-log" onClick={onChangelog}>
            {t('whatsNewChangelog')} <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        )}
        <small>{t('whatsNewRevisit')}</small>
        <button type="button" className="kun-wn-finish" onClick={onClose}>{t('whatsNewStart')}</button>
      </footer>
    </div>
  )
}
