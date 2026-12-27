import { createContext, useCallback, useContext, useState, type ReactElement, type ReactNode, type RefCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, CircleHelp } from 'lucide-react'

const PendingDecisionRef = createContext<RefCallback<HTMLDivElement> | undefined>(undefined)

export function usePendingDecisionRef(): RefCallback<HTMLDivElement> | undefined {
  return useContext(PendingDecisionRef)
}

/** Only actionable questions register, and only with their own timeline. */
export function TimelineDecisionScope({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation('common')
  const [outside, setOutside] = useState<HTMLDivElement[]>([])
  const observe = useCallback<RefCallback<HTMLDivElement>>((node) => {
    if (!node || typeof IntersectionObserver === 'undefined') return
    let active = true
    const update = (hidden: boolean): void => {
      setOutside((prev) => {
        if (prev.includes(node) === hidden) return prev
        return hidden ? [...prev, node] : prev.filter((item) => item !== node)
      })
    }
    // The scrollable timeline clips its descendants. No scroll listener or
    // repeated scan of the transcript is needed while a response streams.
    const observer = new IntersectionObserver((entries) => {
      if (active) update(!entries[entries.length - 1].isIntersecting)
    })
    observer.observe(node)
    return () => {
      active = false
      observer.disconnect()
      update(false)
    }
  }, [])

  return (
    <PendingDecisionRef.Provider value={observe}>
      {children}
      {outside.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center px-3" aria-live="polite">
          <button
            type="button"
            data-decision-reminder={outside.length}
            className="ds-no-drag pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border border-ds-border bg-ds-card px-3 py-1.5 text-xs text-ds-ink shadow-sm hover:bg-ds-hover focus-visible:outline-accent"
            onClick={() => {
              const question = outside[0]
              question.focus({ preventScroll: true })
              question.scrollIntoView({ block: 'center', behavior: 'auto' })
            }}
          >
            <CircleHelp size={14} className="shrink-0 text-accent" aria-hidden />
            <span className="truncate">{t('inlineDecisionPending', { count: outside.length })}</span>
            <span className="shrink-0 font-medium text-accent">{t('inlineDecisionLocateInChat')}</span>
            <ArrowRight size={13} className="shrink-0 text-accent" aria-hidden />
          </button>
        </div>
      ) : null}
    </PendingDecisionRef.Provider>
  )
}
