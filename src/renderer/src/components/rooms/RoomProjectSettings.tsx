import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Settings2 } from 'lucide-react'
import type { AgentIdentity, Room } from '@shared/rooms-api'
import { roomsClient } from './rooms-client'
import { useRoomMutation } from './useRoomResource'

type Project = NonNullable<Room['project']>
export function RoomProjectSettings({ room, agent, memory, onProfile, onWorkspace, onUpdated, onStart }: {
  room: Room; agent?: AgentIdentity; memory: boolean; onProfile: () => void; onWorkspace: () => void
  onUpdated: () => Promise<void>; onStart: (body: string) => void
}) {
  const { t } = useTranslation('common')
  // An edit keeps the revision the user saw; never send old fields with a fresher revision.
  const [edit, setEdit] = useState<{ original: Room; draft: Project }>()
  const [saved, setSaved] = useState(false)
  const mutation = useRoomMutation(onUpdated)
  const project = room.project!
  const draft = edit?.draft ?? project
  const stale = edit && edit.original.revision !== room.revision
  const change = (values: Partial<Project>) => {
    setSaved(false)
    setEdit({ original: edit?.original ?? room, draft: { ...draft, ...values } })
  }
  const save = async () => {
    if (!edit || stale || !draft.goal.trim()) return
    const ok = await mutation.run(JSON.stringify([edit.original.revision, draft]), requestId =>
      roomsClient.update(edit.original, { project: draft }, requestId))
    if (ok) { setSaved(true); setEdit(undefined) }
  }
  return <form className="room-project-form" onSubmit={event => { event.preventDefault(); void save() }}>
    <fieldset disabled={mutation.busy}>
      {memory ? <>
        <label>{t('projectMemory')}<textarea rows={10} maxLength={8000} value={draft.memory} onChange={e => change({ memory: e.target.value })} /></label>
        <p>{t('projectMemoryHint')}</p>
      </> : <>
        <label>{t('projectGoal')}<textarea rows={3} maxLength={4000} required value={draft.goal} onChange={e => change({ goal: e.target.value })} /></label>
        <label>{t('projectAcceptance')}<textarea rows={2} maxLength={2000} value={draft.acceptance} onChange={e => change({ acceptance: e.target.value })} /></label>
        <label>{t('projectPriority')}<select value={draft.priority} onChange={e => change({ priority: Number(e.target.value) as Project['priority'] })}>
          {[1, 2, 3].map(n => <option key={n} value={n}>{t(`projectPriority_${n}`)}</option>)}
        </select></label>
        <label className="is-check"><input type="checkbox" checked={draft.paused} onChange={e => change({ paused: e.target.checked })} />{t('projectPause')}</label>
        <p>{t('projectPauseHint')}</p>
        <div className="room-project-options">
          <label className="is-check"><input type="checkbox" checked={draft.shareWithKun} onChange={e => change(e.target.checked
            ? { shareWithKun: true } : { shareWithKun: false, dailyBrief: false, notifyIm: false })} />{t('projectShare')}</label>
          <p>{t('projectShareHint')}</p>
          {draft.shareWithKun && <>
            <label className="is-check"><input type="checkbox" checked={draft.dailyBrief} onChange={e => change({ dailyBrief: e.target.checked })} />{t('projectBrief')}</label>
            <label className="is-check"><input type="checkbox" checked={draft.notifyIm} onChange={e => change({ notifyIm: e.target.checked })} />{t('projectIm')}</label>
            <p>{t('projectImHint')}</p>
          </>}
        </div>
      </>}
      {stale && <p role="alert">{t('projectConflict')}</p>}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {saved && !edit && <p role="status">{t('projectSaved')}</p>}
      <div className="room-project-actions">
        {edit && <button type="button" onClick={() => setEdit(undefined)}>{t('roomsCancel')}</button>}
        <button type="submit" className="is-primary" disabled={!edit || stale || !draft.goal.trim()}>{t('roomsSave')}</button>
      </div>
      {!memory && <>
        <h3>{t('projectLead')} · {agent?.name ?? room.name}</h3>
        {agent?.workbench && <p>{t('projectBudget')} · {agent.workbench.maxActiveTasks}</p>}
        <div className="room-project-actions">
          <button type="button" onClick={onProfile}><Settings2 size={14} />{t('projectPermissions')}</button>
          <button type="button" onClick={onWorkspace}><FolderOpen size={14} />{room.privateWorkspace || t('projectLinkDirectory')}</button>
          <button type="button" disabled={!!edit || project.paused} onClick={() => onStart(t('projectPlan', { goal: project.goal }))}>{t('projectPlanDraft')}</button>
        </div>
      </>}
    </fieldset>
  </form>
}
