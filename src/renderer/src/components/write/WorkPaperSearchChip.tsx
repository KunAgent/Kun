import { useEffect, useRef, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Compass, X } from 'lucide-react'
import { useWorkPaperSearchMode } from '../../write/work-paper-search-mode'

/** One search control, either a home shortcut or a chip above the conversation composer. */
export function WorkPaperSearchChip({ onHomeStart }: { onHomeStart?: () => Promise<void> } = {}): ReactElement {
  const { t } = useTranslation('common')
  const { enabled, depth, focusRequest, setEnabled, setDepth } = useWorkPaperSearchMode(useShallow((state) => ({
    enabled: state.enabled,
    depth: state.depth,
    focusRequest: state.focusRequest,
    setEnabled: state.setEnabled,
    setDepth: state.setDepth
  })))
  const rowRef = useRef<HTMLDivElement | null>(null)
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const restoreToggleFocus = useRef(false)

  useEffect(() => {
    if (!restoreToggleFocus.current) return
    restoreToggleFocus.current = false
    toggleRef.current?.focus()
  }, [enabled])

  const toggleFromChip = (next: boolean): void => {
    restoreToggleFocus.current = true
    setEnabled(next)
  }

  // The home quick action turns the chip on; the composer then takes focus.
  useEffect(() => {
    if (focusRequest === 0) return
    const footer = rowRef.current?.closest('.write-assistant-footer')
    footer?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
  }, [focusRequest])

  return (
    <div ref={rowRef} className={onHomeStart ? 'work-home-search' : 'work-paper-search-row'}
      data-work-paper-search={enabled ? depth : 'off'}>
      {enabled ? (
        <>
          <span className="work-paper-search-chip is-on">
            <Compass className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            {t('workPaperSearchChip')}
            <button ref={toggleRef} type="button" className="work-paper-search-remove" onClick={() => toggleFromChip(false)}
              aria-label={t('workPaperSearchOff')} title={t('workPaperSearchOff')}>
              <X className="h-3 w-3" strokeWidth={2.4} />
            </button>
          </span>
          <button type="button" className={`work-paper-search-chip${depth === 'deep' ? ' is-selected' : ''}`}
            aria-pressed={depth === 'deep'} title={t('workPaperSearchDeepHint')}
            onClick={() => setDepth(depth === 'deep' ? 'quick' : 'deep')}>
            {t('workPaperSearchDeep')}
          </button>
        </>
      ) : onHomeStart ? (
        <button ref={toggleRef} type="button" className="work-home-quick" data-work-home-action="search"
          title={t('workPaperSearchHint')} onClick={() => void onHomeStart()}>
          <Compass size={27} strokeWidth={1.55} aria-hidden />
          <span>{t('workPaperSearchChip')}</span>
          <ChevronRight size={14} aria-hidden />
        </button>
      ) : (
        <button ref={toggleRef} type="button" className="work-paper-search-chip" onClick={() => toggleFromChip(true)}
          title={t('workPaperSearchHint')}>
          <Compass className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
          {t('workPaperSearchChip')}
        </button>
      )}
    </div>
  )
}
