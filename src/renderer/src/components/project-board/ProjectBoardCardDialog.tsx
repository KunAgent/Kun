import { useEffect, useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useDialogFocus } from '../use-dialog-focus'
import {
  PROJECT_BOARD_CATEGORIES,
  type ProjectBoardCard,
  type ProjectBoardCategory,
  type ProjectBoardPriority,
  type ProjectBoardStatus
} from '../../project-board/project-board-types'

export type ProjectBoardCardDraft = {
  title: string
  description: string
  status: ProjectBoardStatus
  category: ProjectBoardCategory | null
  priority: ProjectBoardPriority
}

type Props = {
  card?: ProjectBoardCard | null
  initialStatus: ProjectBoardStatus
  busy: boolean
  saveError?: string | null
  onClose: () => void
  onSubmit: (draft: ProjectBoardCardDraft) => Promise<void>
}

export function ProjectBoardCardDialog(props: Props): ReactElement {
  const { t } = useTranslation('common')
  const [draft, setDraft] = useState<ProjectBoardCardDraft>(() => draftFor(props.card, props.initialStatus))
  const [error, setError] = useState('')
  const focus = useDialogFocus<HTMLFormElement>(props.onClose)
  useEffect(() => setDraft(draftFor(props.card, props.initialStatus)), [props.card, props.initialStatus])
  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault()
    if (props.busy) return
    if (!draft.title.trim() && props.card?.kind !== 'thread_todo') {
      setError(t('projectBoardTitleRequired'))
      return
    }
    setError('')
    await props.onSubmit({ ...draft, title: draft.title.trim() })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>): void => {
    focus.onKeyDown(event)
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      void submit()
    }
  }
  const isPlan = props.card?.kind === 'thread_todo'
  const title = t(props.card ? 'projectBoardEditTask' : 'projectBoardNewTask')
  return (
    <div className="ds-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4">
      <form {...focus} onKeyDown={onKeyDown} role="dialog" aria-modal="true" aria-label={title}
        onSubmit={submit} className="max-h-full w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl border border-ds-border-muted bg-ds-card p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ds-ink">
            {title}
          </h2>
          <button type="button" onClick={props.onClose} aria-label={t('close')} className="rounded-lg p-1.5 text-ds-muted hover:bg-ds-main">
            <X className="h-4 w-4" />
          </button>
        </div>
        <label className="mt-4 block text-xs font-medium text-ds-muted">
          {t('projectBoardTaskTitle')}
          <input
            data-dialog-initial={!isPlan || undefined}
            aria-invalid={Boolean(error)}
            disabled={isPlan}
            value={draft.title}
            maxLength={300}
            onChange={(event) => {
              const title = event.target.value
              if (title.trim()) setError('')
              setDraft({ ...draft, title })
            }}
            className="mt-1.5 h-10 w-full rounded-xl border border-ds-border-muted bg-ds-main px-3 text-sm text-ds-ink outline-none focus:border-accent disabled:opacity-60"
          />
          {isPlan ? <span className="mt-1 block font-normal text-ds-faint">{t('projectBoardPlanTitleReadOnly')}</span> : null}
        </label>
        <label className="mt-3 block text-xs font-medium text-ds-muted">
          {t('projectBoardDescription')}
          <textarea
            data-dialog-initial={isPlan || undefined}
            value={draft.description}
            maxLength={2000}
            rows={4}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            className="mt-1.5 w-full resize-none rounded-xl border border-ds-border-muted bg-ds-main px-3 py-2 text-sm text-ds-ink outline-none focus:border-accent"
          />
        </label>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Select label={t('projectBoardStatus')} value={draft.status} disabled={isPlan} onChange={(value) => setDraft({ ...draft, status: value as ProjectBoardStatus })}>
            <option value="pending">{t('projectBoardPending')}</option>
            <option value="in_progress">{t('projectBoardInProgress')}</option>
            <option value="completed">{t('projectBoardCompleted')}</option>
          </Select>
          <Select label={t('projectBoardCategory')} value={draft.category ?? ''} onChange={(value) => setDraft({ ...draft, category: value ? value as ProjectBoardCategory : null })}>
            <option value="">{isPlan ? t('projectBoardPlan') : t('projectBoardNone')}</option>
            {PROJECT_BOARD_CATEGORIES.map((category) => <option key={category} value={category}>{t(`projectBoardCategory_${category}`)}</option>)}
          </Select>
          <Select label={t('projectBoardPriority')} value={draft.priority ?? ''} onChange={(value) => setDraft({ ...draft, priority: value ? value as ProjectBoardPriority : null })}>
            <option value="">{t('projectBoardNone')}</option>
            <option value="P0">P0</option><option value="P1">P1</option><option value="P2">P2</option>
          </Select>
        </div>
        {error || props.saveError ? <p role="alert" className="mt-3 text-[13px] text-red-700 dark:text-red-300">{error || props.saveError}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={props.onClose} className="rounded-xl border border-ds-border-muted px-4 py-2 text-sm text-ds-muted hover:bg-ds-main">
            {t('projectBoardCancel')}
          </button>
          <button type="submit" disabled={props.busy} className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {props.busy ? t('projectBoardSaving') : t('projectBoardSave')}
          </button>
        </div>
      </form>
    </div>
  )
}

function Select(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
  children: ReactNode
}): ReactElement {
  return (
    <label className="text-xs font-medium text-ds-muted">
      {props.label}
      <select disabled={props.disabled} value={props.value} onChange={(event) => props.onChange(event.target.value)} className="mt-1.5 h-9 w-full rounded-xl border border-ds-border-muted bg-ds-main px-2 text-xs text-ds-ink outline-none focus:border-accent disabled:opacity-60">
        {props.children}
      </select>
    </label>
  )
}

function draftFor(card: ProjectBoardCard | null | undefined, status: ProjectBoardStatus): ProjectBoardCardDraft {
  return card ? {
    title: card.title,
    description: card.description,
    status: card.status,
    category: card.category === 'plan' ? null : card.category,
    priority: card.priority
  } : { title: '', description: '', status, category: 'other', priority: null }
}
