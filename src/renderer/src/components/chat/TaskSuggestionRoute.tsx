import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import type { TaskSuggestionRoute as Route, TaskSuggestionTaskView } from '@shared/task-suggestions'
import { AgentDispatchRouteLabel, AgentDispatchRoutePicker } from './AgentDispatchRoutePicker'
import { sameAssignmentRoute } from './agent-dispatch-card-model'
import type { useTaskSuggestion } from './use-task-suggestion'

type Props = {
  tasks: TaskSuggestionTaskView[]
  workspace: string
  individual?: boolean
  editable: boolean
  busy: boolean
  editing: boolean
  onEdit: (open: boolean) => void
  act: ReturnType<typeof useTaskSuggestion>['act']
}

/** Only mount the catalog pickers on demand, not on every historical card. */
export function TaskSuggestionRoute(props: Props) {
  const { t } = useTranslation('common')
  const { tasks, individual, editable, busy, editing, onEdit } = props
  const routes = tasks.map(({ route }) => {
    if (individual) return route
    const { profileId: _role, ...engine } = route
    return engine
  })
  const route = routes[0]!
  const mixed = routes.some(other => !sameAssignmentRoute(other, route))
  if (editing && editable) return <RouteEditor {...props} initial={route} />
  const label = mixed ? t('taskSuggestion.meta.mixedRoutes') : <AgentDispatchRouteLabel route={route} />
  if (!editable) return <span className="ds-suggest-route">{label}</span>
  return <button type="button" className="ds-suggest-btn ds-suggest-route" disabled={busy}
    data-task-route={individual ? tasks[0]!.id : 'batch'} title={individual ? tasks[0]!.title : t('taskSuggestion.actions.changeRoute')}
    onClick={() => onEdit(true)}>{label}<ChevronDown size={13} aria-hidden /></button>
}

/** A mixed selection can explicitly adopt the first route even without a picker change. */
function RouteEditor({ initial, tasks, workspace, individual, busy, onEdit, act }: Props & { initial: Route }) {
  const { t } = useTranslation('common')
  const [route, setRoute] = useState(initial)
  const [pending, setPending] = useState(false)
  const apply = async () => {
    if (pending || busy) return
    const target = individual ? { taskId: tasks[0]!.id } : { taskIds: tasks.map(task => task.id) }
    if (await act('update', { ...target, changes: { route } })) onEdit(false)
  }
  return <div className="ds-suggest-route-editor" role="group" aria-label={individual ? tasks[0]!.title : t('taskSuggestion.actions.changeRoute')}>
    <AgentDispatchRoutePicker workspace={workspace} roleUse="session" hideRole={!individual} route={route}
      disabled={busy} onPendingChange={setPending} onChange={setRoute} />
    <div className="ds-suggest-tools">
      <button type="button" className="ds-suggest-btn" disabled={busy} onClick={() => onEdit(false)}>{t('taskSuggestion.brief.cancel')}</button>
      <button type="button" className="ds-suggest-btn ds-suggest-link" disabled={busy || pending} onClick={() => void apply()}>
        {t('taskSuggestion.actions.apply')}
      </button>
    </div>
  </div>
}
