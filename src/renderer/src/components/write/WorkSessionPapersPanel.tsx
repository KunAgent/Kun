import { useMemo, type ReactElement } from 'react'
import { Import, Search } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chat-store'
import { buildResearchPool } from '../../paper/paper-research-pool'
import { openPaperImport, startWorkPaperSearch } from '../../write/work-session-actions'
import { PaperResearchPool } from '../paper/research/PaperResearchPool'

const buttonClass = 'inline-flex min-h-[33px] min-w-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-[12.5px] font-medium shadow-sm'

export function WorkPaperActions({ inline = false }: { inline?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className={`flex shrink-0 flex-wrap justify-center gap-2 ${inline ? 'mt-[19px]' : 'border-t border-ds-border-muted p-3'}`}>
      <button type="button" className={`${buttonClass} border-accent bg-accent text-accent-foreground hover:brightness-95`}
        onClick={() => void startWorkPaperSearch()}>
        <Search size={15} aria-hidden className="shrink-0" />{t('workPaperSearchChip')}
      </button>
      <button type="button" className={`${buttonClass} border-ds-border bg-ds-main text-ds-ink hover:bg-ds-hover`}
        onClick={() => void openPaperImport()}>
        <Import size={15} aria-hidden className="shrink-0" />{t('writePaperImport')}
      </button>
    </div>
  )
}

function PaperEmptyState(): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="overflow-y-auto overscroll-contain px-3 pb-5 pt-[clamp(24px,10vh,73px)] text-center">
      <svg aria-hidden className="mx-auto text-accent" width="82" height="68" viewBox="0 0 82 68"
        fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="41" cy="59" rx="34" ry="4" className="fill-ds-subtle" stroke="none" />
        <rect transform="rotate(-12 39 36)" x="15" y="11" width="36" height="43" rx="5" className="fill-accent-soft" strokeOpacity="0.4" />
        <rect x="25" y="6" width="35" height="46" rx="5" className="fill-ds-main" strokeOpacity="0.5" />
        <path d="M33 24h19M33 30h19M33 36h10" strokeOpacity="0.3" />
        <path d="M33 17h11" />
        <circle cx="57" cy="45" r="13" className="fill-accent-soft" />
        <path d="m63 39-3.5 8.5L51 51l3.5-8.5Z" className="fill-ds-main" />
      </svg>
      <h3 className="mt-3 text-[15px] font-semibold text-ds-ink">{t('workPaperEmptyTitle')}</h3>
      <p className="mx-auto mt-1.5 max-w-[18rem] text-balance text-[12.5px] leading-[1.75] text-ds-muted">{t('workPaperEmptyHint')}</p>
      <WorkPaperActions inline />
    </div>
  )
}

/** Scroll the conversation to the tool block where a paper first appeared. */
function focusBlock(blockId: string): void {
  document.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

/**
 * 论文 rail panel: every paper this session's searches surfaced, deduplicated,
 * with the same selection, library state and import as a research run. Built
 * from the open thread's blocks, so it follows the session.
 */
export function WorkSessionPapersPanel({ onCollapse, hidden = false }: { onCollapse?: () => void; hidden?: boolean }): ReactElement | null {
  const { t } = useTranslation('common')
  const { blocks, busy, activeThreadId, title } = useChatStore(useShallow((state) => ({
    blocks: state.blocks,
    busy: state.busy,
    activeThreadId: state.activeThreadId,
    title: state.threads.find((thread) => thread.id === state.activeThreadId)?.title ?? ''
  })))
  const pool = useMemo(() => buildResearchPool(blocks), [blocks])
  // Keep the pool mounted across tab changes so its selection and filters survive.
  if (!pool.entries.length && hidden) return null
  return (
    <div hidden={hidden} data-work-session-papers
      className={`work-session-papers min-h-[250px] flex-1 flex-col overflow-y-auto ${hidden ? 'hidden' : 'flex'}`}>
      {!pool.entries.length ? <PaperEmptyState /> : (
        <>
          <div className="min-h-[250px] flex-1">
            <PaperResearchPool
              pool={pool}
              scope={activeThreadId ?? 'work-session'}
              topic={title || t('workSessionNew')}
              running={busy}
              onFocusBlock={focusBlock}
              onClose={onCollapse}
            />
          </div>
          {!hidden ? <WorkPaperActions /> : null}
        </>
      )}
    </div>
  )
}
