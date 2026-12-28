import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pencil } from 'lucide-react'
import type { TaskSuggestionActionInput, TaskSuggestionTaskView } from '@shared/task-suggestions'
import { briefFromDraft } from './task-suggestion-card-model'
import { TaskSuggestionRoute } from './TaskSuggestionRoute'
import type { useTaskSuggestion } from './use-task-suggestion'

function Switch({ checked, disabled, label, onChange }: {
  checked: boolean; disabled: boolean; label: string; onChange: (value: boolean) => void
}) {
  return <label className="ds-suggest-switch">
    <input type="checkbox" role="switch" checked={checked} disabled={disabled}
      onChange={event => onChange(event.currentTarget.checked)} />{label}
  </label>
}

/** Read or edit the first message of the new session without leaving the answer. */
export function TaskSuggestionRowDetail({ task, workspace, editable, busy, editing, onEdit, act }: {
  task: TaskSuggestionTaskView
  workspace: string
  editable: boolean
  busy: boolean
  editing: boolean
  onEdit: (open: boolean) => void
  act: ReturnType<typeof useTaskSuggestion>['act']
}) {
  const { t } = useTranslation('common')
  const [draft, setDraft] = useState<{ goal: string; scope: string; done: string }>()
  const update = (changes: TaskSuggestionActionInput['changes']) => act('update', { taskId: task.id, changes })
  const cancel = () => { setDraft(undefined); onEdit(false) }
  const save = async () => {
    const brief = draft && briefFromDraft(draft)
    if (brief && await update({ brief })) cancel()
  }
  const fields = ['goal', 'scope', 'done'] as const
  return <div className="ds-suggest-detail" data-task-suggestion-detail={task.id}>
    <div className="ds-suggest-bar">
      <h5 className="font-semibold">{t('taskSuggestion.brief.title')}</h5>
      {editable && <div className="ds-suggest-tools">
        {draft ? <>
          <button type="button" disabled={busy} onClick={cancel} className="ds-suggest-btn">{t('taskSuggestion.brief.cancel')}</button>
          <button type="button" disabled={busy || !draft.goal.trim()} onClick={() => void save()} className="ds-suggest-btn ds-suggest-link">
            {t('taskSuggestion.brief.save')}</button>
        </> : <button type="button" disabled={busy || editing} data-task-brief-edit className="ds-suggest-btn ds-suggest-link"
          onClick={() => {
            setDraft({ goal: task.brief.goal, scope: task.brief.scope.join('\n'), done: task.brief.done.join('\n') })
            onEdit(true)
          }}><Pencil size={14} aria-hidden />{t('taskSuggestion.brief.edit')}</button>}
      </div>}
    </div>
    {draft && editable ? <div className="my-3 grid gap-2">
      {fields.map(key => <label key={key} className="text-ds-muted">{t(`taskSuggestion.brief.${key}`)}
        <textarea rows={3} value={draft[key]} disabled={busy} placeholder={key === 'goal' ? undefined : t('taskSuggestion.brief.listHint')}
          className="mt-1 block w-full rounded-lg border border-ds-border bg-ds-card px-2.5 py-2 text-ds-ink"
          onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
      </label>)}
    </div> : <dl>
      <dt>{t('taskSuggestion.brief.goal')}</dt><dd className="whitespace-pre-wrap">{task.brief.goal}</dd>
      {task.brief.scope.length > 0 && <><dt>{t('taskSuggestion.brief.scope')}</dt><dd>{task.brief.scope.map((entry, i) => <p key={i}>{entry}</p>)}</dd></>}
      {task.brief.done.length > 0 && <><dt>{t('taskSuggestion.brief.done')}</dt><dd>{task.brief.done.map((entry, i) => <p key={i}>{entry}</p>)}</dd></>}
    </dl>}
    <div className="ds-suggest-prefs">
      <TaskSuggestionRoute individual tasks={[task]} workspace={workspace} editable={editable} act={act}
        busy={busy || !!draft} editing={editing && !draft} onEdit={onEdit} />
      <Switch checked={task.worktree} disabled={!editable || busy || editing} label={t('taskSuggestion.options.worktree')}
        onChange={worktree => void update({ worktree })} />
      <Switch checked={task.inheritContext} disabled={!editable || busy || editing} label={t('taskSuggestion.options.inheritContext')}
        onChange={inheritContext => void update({ inheritContext })} />
    </div>
  </div>
}
