import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { SubagentIcon } from './SubagentIcon'
import { SubagentRoleTile } from './SubagentRoleTile'

export function ConversationSubagentEmpty({ onRoles }: { onRoles: () => void }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 text-center">
      <div className="my-auto py-6">
        <div aria-hidden="true" className="mx-auto flex w-40 flex-col items-center">
          <span className="rounded-xl border border-ds-border bg-ds-card p-2 text-ds-ink shadow-sm"><SubagentIcon size={24} /></span>
          <svg viewBox="0 0 160 32" width="160" height="32" className="text-ds-faint" fill="none" stroke="currentColor">
            <path d="M80 0V32M16 32V24Q16 16 24 16H136Q144 16 144 24V32" />
          </svg>
          <div className="flex w-full justify-between">
            {['explore', 'general', 'design-reviewer'].map((profileId) => <SubagentRoleTile key={profileId} profileId={profileId} size={32} />)}
          </div>
        </div>
        <h3 className="mt-6 text-[15px] font-semibold text-ds-ink">{t('conversationRunsEmpty')}</h3>
        <p className="mx-auto mt-1.5 max-w-64 text-[12.5px] leading-5 text-ds-muted">{t('conversationRunsHint')}</p>
        <button type="button" onClick={onRoles} className="mt-4 inline-flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-3 py-1.5 text-[12.5px] font-medium text-ds-ink hover:bg-ds-hover focus-visible:ring-2 focus-visible:ring-accent">
          {t('conversationRunsRoles')}<ArrowRight size={14} aria-hidden="true" />
        </button>
        <p className="mx-auto mt-6 max-w-72 rounded-xl bg-ds-card-muted p-3 text-left text-[12px] leading-5 text-ds-muted">{t('conversationRunsExample')}</p>
      </div>
    </div>
  )
}

// Match the runtime's maxParallel fallback and settings IPC bounds.
export function ConversationQueue({ limit = 256, onSave }: {
  limit?: number
  onSave: (limit: number) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [draft, setDraft] = useState<string | null>(null)
  const value = Number(draft)
  const valid = Number.isInteger(value) && value >= 1 && value <= 256
  return (
    <details className="group shrink-0 border-t border-ds-border-muted px-4 py-2 text-[12px] text-ds-muted">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded py-1 hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-accent">
        <SlidersHorizontal size={14} aria-hidden="true" />{t('conversationRunsQueue')}<ChevronDown size={14} aria-hidden="true" className="ml-auto group-open:rotate-180" />
      </summary>
      <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault()
        if (!valid || value === limit) return
        onSave(value)
        setDraft(null)
      }}>
        <label className="flex flex-wrap items-center gap-2">
          {t('conversationRunsLimit')}
          <input type="number" min={1} max={256} required value={draft ?? limit} onChange={(event) => setDraft(event.target.value)}
            className="w-20 rounded-md border border-ds-border bg-ds-card px-2 py-1 tabular-nums text-ds-ink" />
        </label>
        <button type="submit" disabled={!valid || value === limit} className="rounded-md border border-ds-border bg-ds-card px-2 py-1 text-ds-ink hover:bg-ds-hover disabled:opacity-50">{t('agentsSave')}</button>
        <p className="basis-full pb-1 text-[11.5px] leading-5">{t('conversationRunsQueueHint')}</p>
      </form>
    </details>
  )
}
