import { ArrowUpLeft, Box, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export type AssistantSubject = 'new' | 'board' | 'brief' | 'plate' | 'part'

const suggestions: Record<AssistantSubject, string[]> = {
  new: ['designAskLayout', 'designAskStates'],
  board: ['designAskContrast', 'designAskStates'],
  brief: ['print3dDraft'],
  plate: ['designAskAdjust', 'designAskHoles'],
  part: ['designAskSize']
}

export const assistantHeading = {
  new: 'designAskNew', board: 'designAskCurrent', brief: 'designAskBrief',
  plate: 'designAskModel', part: 'designAskModel'
} as const

export function appendSuggestion(text: string, suggestion: string): string {
  if (!text.trim()) return suggestion
  return text.trimEnd().endsWith(suggestion.trimEnd()) ? text : `${text}\n${suggestion}`
}

export function DesignAssistantStart({ subject, disabled, draft, onChange }: {
  subject: AssistantSubject
  disabled: boolean
  draft: string
  onChange: (value: string) => void
}) {
  const { t } = useTranslation('common')
  const Icon = subject === 'board' || subject === 'new' ? Sparkles : Box
  return <div className="mx-auto flex min-h-full max-w-[390px] flex-col justify-center gap-2 px-5 py-5" data-assistant-start={subject}>
    <Icon size={21} className="mb-1 text-accent" aria-hidden />
    <h3 className="text-[15px] font-semibold text-ds-ink">{t(assistantHeading[subject])}</h3>
    <p className="mb-2 text-xs leading-5 text-ds-muted">{t('designAskNote')}</p>
    {suggestions[subject].map(key => <button key={key} type="button" disabled={disabled}
      className="flex w-full items-start gap-2 rounded-xl border border-ds-border-muted bg-ds-card px-3 py-2.5 text-left text-[13px] leading-5 text-ds-ink transition hover:border-accent-tint/40 hover:bg-accent-soft disabled:opacity-50"
      onClick={event => {
        onChange(appendSuggestion(draft, t(key)))
        event.currentTarget.closest('[data-assistant-body]')?.querySelector<HTMLTextAreaElement>('[data-design-rail-composer] textarea')?.focus()
      }}>
      <span className="min-w-0 flex-1 break-words">{t(key)}</span>
      <ArrowUpLeft className="mt-1 shrink-0 text-ds-faint" size={14} aria-hidden />
    </button>)}
  </div>
}
