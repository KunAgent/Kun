import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, X } from 'lucide-react'
import { RoomModal } from './RoomModal'
import { roomRequestId, roomsRequest } from './rooms-client'
import './room-projects.css'

export function RoomProjectCreate({ initialGoal = '', onCreated, onClose }: {
  initialGoal?: string; onCreated: (roomId: string) => void; onClose: () => void
}) {
  const { t } = useTranslation('common')
  const [name, setName] = useState('')
  const [goal, setGoal] = useState(initialGoal)
  const [acceptance, setAcceptance] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [template, setTemplate] = useState('')
  const [priority, setPriority] = useState(2)
  const [budget, setBudget] = useState(2)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<{ key: string; id: string } | null>(null)
  const ready = Boolean(name.trim() && goal.trim() && goal.length <= 4000)
  const save = async () => {
    if (busy || !ready) return
    setBusy(true); setError('')
    const payload = { name: name.trim(), templateId: template || undefined, workspace: workspace || undefined,
      project: { goal: goal.trim(), acceptance: acceptance.trim(), priority }, maxActiveTasks: budget }
    const key = JSON.stringify(payload)
    if (request.current?.key !== key) request.current = { key, id: roomRequestId() }
    try {
      const { roomId } = await roomsRequest<{ roomId: string }>('/v1/agents/quick-create', 'POST', {
        clientRequestId: request.current.id, ...payload
      })
      onCreated(roomId)
    } catch (cause) { setError(String(cause)); setBusy(false) }
  }
  const pick = async () => {
    try {
      setBusy(true); setError('')
      const selected = await window.kunGui.pickWorkspaceDirectory()
      if (!selected.canceled && selected.path) setWorkspace(selected.path)
    } catch (cause) { setError(String(cause)) } finally { setBusy(false) }
  }
  return <RoomModal title={t('projectCreate')} onClose={onClose} busy={busy}>
    <form className="room-project-form is-create" onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={busy}>
        <label>{t('projectName')}<input required autoFocus value={name} maxLength={80} onChange={e => setName(e.target.value)} /></label>
        <label>{t('projectGoal')}<textarea required rows={3} maxLength={4000} value={goal} onChange={e => setGoal(e.target.value)} /></label>
        <label>{t('projectLead')}<select value={template} onChange={e => setTemplate(e.target.value)}>
          {['', 'coordinator', 'developer', 'researcher', 'designer'].map(id =>
            <option key={id} value={id}>{t(`projectLead_${id || 'auto'}`)}</option>)}
        </select></label>
        <div className="room-project-actions"><button type="button" onClick={() => void pick()}><FolderOpen size={15} />{workspace || t('projectLinkDirectory')}</button>
          {workspace && <button type="button" aria-label={t('projectUnlink')} onClick={() => setWorkspace('')}><X size={15} /></button>}</div>
        <details><summary>{t('projectAdvanced')}</summary>
          <label>{t('projectAcceptance')}<textarea rows={2} maxLength={2000} value={acceptance} onChange={e => setAcceptance(e.target.value)} /></label>
          <label>{t('projectPriority')}<select value={priority} onChange={e => setPriority(Number(e.target.value))}>
            {[1, 2, 3].map(n => <option key={n} value={n}>{t(`projectPriority_${n}`)}</option>)}
          </select></label>
          <label>{t('projectBudget')}<select value={budget} onChange={e => setBudget(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
          </select></label>
        </details>
        <p>{t('projectCreateHint')}</p>
        {error && <p role="alert">{error}</p>}
        <div className="room-project-actions is-end"><button type="button" onClick={onClose}>{t('roomsCancel')}</button>
          <button className="is-primary" type="submit" disabled={!ready}>{t(busy ? 'roomsLoading' : 'projectCreate')}</button></div>
      </fieldset>
    </form>
  </RoomModal>
}
