import { useTranslation } from 'react-i18next'
import { ArrowLeft, CheckCircle2, RefreshCw } from 'lucide-react'
import type { Room, WorkbenchLinkEntry } from '@shared/rooms-api'
import { RoomApprovalCard } from './RoomApprovalCard'
import { ProjectChoiceDiscussion } from './RoomProjectActions'
import { RoomChoiceCard } from './RoomChoiceCard'
import { RoomWorkbenchTaskCard } from './RoomWorkbenchTaskCard'
import { projectPath, type ProjectSelection } from './room-project-inbox'
import type { RoomTaskDetail } from './rooms-client'
import { useRoomMutation, useRoomResource } from './useRoomResource'
import { workbenchClient } from './workbench-client'

type Detail = Pick<RoomTaskDetail, 'approvals' | 'userInputs'> & {
  room: Pick<Room, 'id' | 'name' | 'privateExecutionPolicy'>
  link?: WorkbenchLinkEntry
}

export function RoomProjectDetail({ sourceId, selection, onBack, onUpdated, onJump }: {
  sourceId: string; selection: ProjectSelection; onBack: () => void; onUpdated: () => Promise<void>
  onJump: (id: string, messageId?: string) => void
}) {
  const { t } = useTranslation('common')
  const { roomId, linkId } = selection
  const path = `${projectPath(sourceId)}/${encodeURIComponent(roomId)}${linkId ? '?linkId=' + encodeURIComponent(linkId) : ''}`
  const { data, error, refresh } = useRoomResource<Detail>(roomId, path)
  const update = async () => { await Promise.all([refresh(), onUpdated()]) }
  const mutation = useRoomMutation(update)
  const link = data?.link
  const result = link?.result
  const ready = !error && data?.room.id === roomId && link?.id === linkId
  return <section className="room-project-detail">
    <div className="room-project-actions">
      <button onClick={onBack}><ArrowLeft size={14} />{t('roomsHandoffsTitle')}</button>
      <button onClick={() => void update()}><RefreshCw size={14} />{t('projectRecheck')}</button>
    </div>
    {!ready || !data ? <p role={error ? 'alert' : 'status'}>{error || t('roomsLoading')}</p> : <>
      <h3>{data.room.name}</h3>
      {link && <RoomWorkbenchTaskCard key={link.id} room={data.room} message={{ workbenchLinkId: link.id, body: link.request.title }}
        reviewLink={link} onReviewRefresh={update} />}
      {data.approvals?.map(approval => <RoomApprovalCard key={approval.id} approval={approval} onUpdated={update} />)}
      {data.userInputs?.map(input => <div key={input.id} className="room-project-decision">
        <RoomChoiceCard input={input} confirmSelection onUpdated={update} />
        <ProjectChoiceDiscussion sourceId={sourceId} selection={selection} inputId={input.id} />
      </div>)}
      {!link && !data.approvals?.length && !data.userInputs?.length && <p role="status">{t('projectDecisionDone')}</p>}
      {link && ['recovery_required', 'failed'].includes(link.status) && <p>{t('projectRecoveryHint')}</p>}
      {link && result && link.status === 'completed' && <div className="room-project-review">
        <h3>{t('projectResults')}</h3>
        {result.path && <code>{result.path}</code>}
        {link.acceptedAt ? <strong role="status"><CheckCircle2 size={15} /> {t('projectAccepted')} · {new Date(link.acceptedAt).toLocaleString()}</strong> : <>
          <p>{t('projectReviewHint')}</p>
          <div className="room-project-actions"><button className="is-primary" disabled={mutation.busy}
            onClick={() => void mutation.run(`${link.id}:${link.revision}`, id => workbenchClient.accept(link, id))}>{t('projectAccept')}</button></div>
        </>}
        {mutation.error && <p role="alert">{mutation.error}</p>}
      </div>}
      <div className="room-project-actions">
        {link && <button onClick={() => onJump(roomId, link.messageId)}>{t('projectOriginal')}</button>}
        {roomId !== sourceId && <button onClick={() => onJump(roomId)}>{t('projectTalk')}</button>}
        {!link && <button onClick={onBack}>{t('projectLater')}</button>}
      </div>
    </>}
  </section>
}
