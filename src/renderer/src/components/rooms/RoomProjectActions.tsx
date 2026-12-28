import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2 } from 'lucide-react'
import { RoomModal } from './RoomModal'
import { roomsRequest } from './rooms-client'
import { useRoomMutation } from './useRoomResource'
import { projectPath, type ProjectGroup, type ProjectSelection } from './room-project-inbox'
import './room-projects.css'

export type ProjectDraft = Pick<ProjectGroup, 'roomId' | 'name' | 'revision'> & { body: string }

// Only preselect unambiguous, explicitly named projects. This matcher can open
// an editable draft, never dispatch work. A clause never inherits another Lead.
export function projectHandoffDrafts(text: string, groups: ProjectGroup[] = []): ProjectDraft[] {
  if (text.length > 4000 || /[?？]/.test(text)) return []
  const projects = groups.filter(g => g.priority && g.name.trim().length >= 2)
  if (!projects.length) return []
  const clauses = text.trim().split(/(?:[；;\n]+|[。，,]\s*(?=(?:另外|同时|再请|再帮我|请让|交给|让|帮我))|\s+(?:and also|and|also)\s+(?=(?:please |ask |delegate |assign |have |send |tell )))/i).map(s => s.trim()).filter(Boolean)
  if (!clauses.length || clauses.length > 6) return []
  const drafts: ProjectDraft[] = []
  for (const body of clauses) {
    if (!/^(?:另外|同时|再)?(?:请|麻烦|帮我|交给|交办|安排|让|委托|推进|把|给|跟进|(?:please |also )?(?:ask|delegate|assign|have|send|tell)\b)/i.test(body)) return []
    const lower = body.toLowerCase()
    const matches = projects.filter(g => lower.includes(g.name.toLowerCase()))
    if (matches.length !== 1 || matches[0].paused) return []
    const { roomId, name, revision } = matches[0]
    drafts.push({ roomId, name, revision, body })
  }
  return drafts
}

const targetPath = (source: string, target: string) => `${projectPath(source)}/${encodeURIComponent(target)}`

export function RoomProjectHandoff({ sourceId, drafts, groups, onClose, onOpen, onUpdated }: {
  sourceId: string; drafts: ProjectDraft[]; groups?: ProjectGroup[]; onClose: (remaining: string) => void
  onOpen: (roomId: string, messageId: string) => void; onUpdated: () => Promise<void>
}) {
  const { t } = useTranslation('common')
  const [items, setItems] = useState(() => drafts.map(d => ({ ...d, messageId: '' })))
  const mutation = useRoomMutation(onUpdated)
  const done = items.every(item => item.messageId)
  const update = (index: number, patch: Partial<typeof items[number]>) =>
    setItems(current => current.map((item, i) => i === index ? { ...item, ...patch } : item))
  const close = () => onClose(items.filter(item => !item.messageId).map(item => item.body).join('\n'))
  return <RoomModal title={t('projectDelegate')} busy={mutation.busy} onClose={close}>
    <div className="room-project-form is-create">
      <p>{t('projectDelegateHint')}</p>
      {items.map((item, index) => {
        const group = groups?.find(g => g.roomId === item.roomId && g.priority && !g.paused)
        const stale = !group || group.revision !== item.revision || group.name !== item.name
        const body = item.body.trim()
        return <fieldset key={index} disabled={mutation.busy}>
          <legend>{item.name}</legend>
          {item.messageId ? <div className="room-project-actions"><CheckCircle2 size={16} /><span role="status">{t('projectSent')}</span>
            {done && group && <button onClick={() => onOpen(item.roomId, item.messageId)}>{t('projectOriginal')}</button>}
          </div> : <>
            <label>{t('projectGoal')}<textarea rows={3} maxLength={4000} value={item.body}
              onChange={e => update(index, { body: e.target.value })} /></label>
            {stale && <p role="alert">{t('projectConflict')}</p>}
            <div className="room-project-actions is-end">
              <button className="is-primary" disabled={stale || !body} onClick={() => void mutation.run(
                JSON.stringify([index, item.roomId, item.revision, body]), async clientRequestId => {
                  const receipt = await roomsRequest<{ messageId: string }>(`${targetPath(sourceId, item.roomId)}/handoff`, 'POST', {
                    body, expectedRevision: item.revision, clientRequestId
                  })
                  update(index, { messageId: receipt.messageId })
                })}>{t('projectSendTo', { name: item.name })}</button>
            </div>
          </>}
        </fieldset>
      })}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      <div className="room-project-actions"><button disabled={mutation.busy} onClick={close}>{t(done ? 'roomsClose' : 'roomsCancel')}</button></div>
    </div>
  </RoomModal>
}

export async function askProjectChoice(sourceId: string, target: ProjectSelection, inputId: string, question: string, signal?: AbortSignal) {
  const { answer } = await roomsRequest<{ answer: string }>(`${targetPath(sourceId, target.roomId)}/explain`, 'POST', {
    inputId, linkId: target.linkId, question: question.trim()
  }, signal)
  return answer
}

export function ProjectChoiceDiscussion({ sourceId, selection, inputId, inline = false }: {
  sourceId: string; selection: ProjectSelection; inputId: string; inline?: boolean
}) {
  const { t } = useTranslation('common')
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ question: string; answer: string }>()
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const ask = async () => {
    if (!question.trim() || controller.current) return
    const request = new AbortController()
    controller.current = request
    setBusy(true); setError('')
    try {
      const answer = await askProjectChoice(sourceId, selection, inputId, question, request.signal)
      if (!request.signal.aborted) { setResult({ question, answer }); setQuestion('') }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    } finally { controller.current = null; setBusy(false) }
  }
  const form = <>
    <p>{t('projectDiscussHint')}</p>
    {result && <div role="status" className="room-project-explanation"><strong>{result.question}</strong><p>{result.answer}</p></div>}
    <label>{t('projectQuestion')}<textarea value={question} rows={2} maxLength={2000} disabled={busy} onChange={e => setQuestion(e.target.value)} /></label>
    <div className="room-project-actions"><button disabled={busy || !question.trim()} onClick={() => void ask()}>{t(busy ? 'roomsLoading' : 'projectAsk')}</button></div>
    {error && <p role="alert">{error}</p>}
  </>
  return inline ? <div className="room-project-form">{form}</div> : <details className="room-project-form room-project-options">
    <summary>{t('projectDiscuss')}</summary>
    {form}
  </details>
}
