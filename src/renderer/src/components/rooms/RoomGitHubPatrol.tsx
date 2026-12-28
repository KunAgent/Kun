import { useEffect, useState } from 'react'
import type { Room, RoomMessage } from '@shared/rooms-api'
import { KUN_PATROL_AGENT, patrolMinutes, PatrolConfig, type PatrolEntry, type PatrolEvent, type PatrolSchedule } from '@shared/github-patrol'
import { roomPath, roomsRequest } from './rooms-client'
import { useAgentResource } from './agent-client'
import { subscribeRoomEvents } from './room-event-listeners'

const endpoint = (roomId: string) => `${roomPath(roomId)}/github-patrols`
const frequency = { day: '每日', weekday: '每个工作日', week: '每周', quarterHour: '每 15 分钟', halfHour: '每 30 分钟', hour: '每小时' }
const weekdays = ['日', '一', '二', '三', '四', '五', '六']
const checkLabel = { issues: '新增 Issue', ci: 'GitHub Actions 失败' }
const statuses = { proposed: '待确认', dismissed: '未启用', active: '已启用', paused: '已暂停' }
const lastStatus = { quiet: '无变化', new: '有新事件', permission: '权限不足或已撤销', connection: 'GitHub 未连接', network: '网络失败', query: '查询失败' }
export function isPatrolRoom(room: Room) {
  const member = room.members.find(member => member.id === room.defaultMemberId)
  return room.conversationKind === 'user_agent' && !room.archivedAt && !room.deletedAt &&
    member?.participantAgentId === KUN_PATROL_AGENT && member.enabled && !member.removedAt
}
export const proposePatrol = (roomId: string, clientRequestId: string, config: PatrolConfig) =>
  roomsRequest<PatrolEntry>(endpoint(roomId), 'POST', { clientRequestId, config })

function usePatrolResource<T>(roomId: string, suffix: string) {
  const resource = useAgentResource<T>(endpoint(roomId) + suffix)
  const refresh = resource.refresh
  useEffect(() => subscribeRoomEvents(event => {
    if (event.roomId === roomId && event.kind === 'github.patrol.updated') refresh()
  }), [roomId, refresh])
  return resource
}

export function PatrolScheduleFields({ value, change }: { value: PatrolSchedule; change: (value: PatrolSchedule) => void }) {
  return <div className="flex flex-wrap gap-2">
    <label>频率 <select value={value.every} onChange={e => {
      const every = e.target.value as PatrolSchedule['every']
      change({ ...value, every, weekday: every === 'week' ? 1 : undefined })
    }}>{Object.entries(frequency).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    {value.every === 'week' ? <label>星期 <select value={value.weekday ?? 1} onChange={e => change({ ...value, weekday: Number(e.target.value) })}>
      {weekdays.map((label, day) => <option key={label} value={day}>{label}</option>)}
    </select></label> : null}
    {!patrolMinutes(value.every) && <label>时间 <input type="time" value={value.time} onChange={e => change({ ...value, time: e.target.value })} required /></label>}
    <label>时区 <input value={value.timeZone} placeholder="Asia/Shanghai" onChange={e => change({ ...value, timeZone: e.target.value })} required /></label>
  </div>
}

export function PatrolDraft({ initial, onPropose, onCancel }: { initial: PatrolConfig; onPropose: (config: PatrolConfig) => Promise<unknown>; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <form className="rooms-workbench-card" onSubmit={e => {
    e.preventDefault()
    const parsed = PatrolConfig.safeParse(draft)
    if (!parsed.success) { setError('请检查仓库（owner/repo）、频率、时间和 IANA 时区'); return }
    setBusy(true); setError('')
    void onPropose(parsed.data).catch(err => setError(String(err))).finally(() => setBusy(false))
  }}>
    <strong>补充 GitHub 巡检提议</strong>
    <label>已授权仓库 <input placeholder="owner/repo" value={draft.repository} onChange={e => setDraft({ ...draft, repository: e.target.value })} required /></label>
    <label>检查项 <select value={draft.check} onChange={e => setDraft({ ...draft, check: e.target.value as PatrolConfig['check'] })}>
      <option value="issues">新增 Issue</option><option value="ci">GitHub Actions 失败</option>
    </select></label>
    <PatrolScheduleFields value={draft.schedule} change={schedule => setDraft({ ...draft, schedule })} />
    {error ? <p role="alert">{error}</p> : null}
    <div className="rooms-workbench-actions"><button disabled={busy}>生成确认卡</button><button type="button" onClick={onCancel}>取消</button></div>
  </form>
}

function PatrolCard({ patrol, refresh, manage }: { patrol: PatrolEntry; refresh: () => unknown; manage?: boolean }) {
  const [edit, setEdit] = useState<PatrolSchedule>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const act = (action: string) => {
    setBusy(true); setError('')
    void roomsRequest(`${endpoint(patrol.roomId)}/${patrol.id}`, 'POST', { action, revision: patrol.revision, schedule: action === 'edit' ? edit : undefined })
      .then(() => { setEdit(undefined); refresh() }).catch(err => { setError(String(err)); refresh() }).finally(() => setBusy(false))
  }
  const { schedule } = patrol
  const at = (time: string) => new Date(time).toLocaleString(undefined, { timeZone: schedule.timeZone, timeZoneName: 'short' })
  return <section className="rooms-workbench-card" aria-label="GitHub 定时巡检">
    <strong>{patrol.repository} · {checkLabel[patrol.check]}</strong>
    <p>{frequency[schedule.every]}{schedule.weekday === undefined ? '' : weekdays[schedule.weekday]} {!patrolMinutes(schedule.every) && schedule.time} · {schedule.timeZone} · {statuses[patrol.status]}</p>
    <p>仅通知新事件、检查故障与恢复。首次确认后开始计算。</p>
    {patrol.check === 'ci' && (patrol.status === 'proposed' || patrol.last?.status === 'permission') && <p>私有仓库需要 GitHub App 的 Actions: read 权限。</p>}
    {manage && patrol.history?.length ? <details><summary>最近检查记录</summary>{patrol.history.map(item => <p key={item.at}>{at(item.at)} · {lastStatus[item.status]}{item.count ? ` (${item.count})` : ''}</p>)}</details> : null}
    {manage ? <><p>上次检查：{patrol.last ? `${lastStatus[patrol.last.status]} · ${at(patrol.last.at)}` : '尚未检查'}</p>
      <p>下次检查：{patrol.nextAt ? at(patrol.nextAt) : '—'}</p></> : null}
    {edit ? <PatrolScheduleFields value={edit} change={setEdit} /> : null}
    {error ? <p role="alert">{error}</p> : null}
    <div className="rooms-workbench-actions">
      {patrol.status === 'proposed' ? <><button type="button" disabled={busy} onClick={() => act('confirm')}>确认启用</button>
        <button type="button" disabled={busy} onClick={() => act('dismiss')}>不启用</button></> : null}
      {manage && (patrol.status === 'active' || patrol.status === 'paused') ? <>
        <button type="button" disabled={busy} onClick={() => act(patrol.status === 'active' ? 'pause' : 'resume')}>{patrol.status === 'active' ? '暂停' : '恢复'}</button>
        <button type="button" disabled={busy} onClick={() => edit ? act('edit') : setEdit(schedule)}>{edit ? '保存频率' : '修改频率'}</button>
        {edit ? <button type="button" onClick={() => setEdit(undefined)}>取消修改</button> : null}
      </> : null}
    </div>
  </section>
}

export function RoomPatrolList({ roomId }: { roomId: string }) {
  const state = usePatrolResource<PatrolEntry[]>(roomId, '')
  return state.error ? <p role="alert">{state.error}</p> : state.data?.length ? <>{state.data.map(patrol =>
    <PatrolCard key={patrol.id} manage patrol={patrol} refresh={state.refresh} />)}</> : <p>在私聊输入 /巡检，或描述检查时间和 GitHub 检查项。</p>
}

export function RoomPatrolProposal({ message }: { message: RoomMessage }) {
  const state = usePatrolResource<PatrolEntry>(message.roomId, `/${message.id}`)
  return state.data ? <PatrolCard patrol={state.data} refresh={state.refresh} /> : <p role="status">{state.error ?? '正在加载巡检提议…'}</p>
}

export function RoomPatrolEvent({ room, message }: { room: Room; message: RoomMessage }) {
  const state = usePatrolResource<PatrolEvent>(room.id, `/events/${message.id}`)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const event = state.data
  if (!event) return <p role="status">{state.error ?? '正在加载 GitHub 事件…'}</p>
  const act = (action: 'ignore' | 'handoff') => {
    setBusy(true); setError('')
    void roomsRequest(`${endpoint(room.id)}/events/${message.id}`, 'POST', { action })
      .then(() => state.refresh()).catch(err => setError(String(err))).finally(() => setBusy(false))
  }
  return <section className="rooms-workbench-card" aria-label={checkLabel[event.check]}>
    <strong>{event.repository} · {checkLabel[event.check]} #{event.number}</strong>
    <p>{event.title}</p>
    <a href={event.url} target="_blank" rel="noreferrer" onClick={click => {
      click.preventDefault()
      void window.kunGui.openExternal(event.url)
    }}>在 GitHub 查看原始事件 ↗</a>
    {event.status === 'new' ? <div className="rooms-workbench-actions">
      <button type="button" disabled={busy} onClick={() => act('handoff')}>交给 Code 排查</button>
      <button type="button" disabled={busy} onClick={() => act('ignore')}>忽略这次</button>
    </div> : event.status === 'ignored' ? <p>已忽略</p> : <p>已生成 Code 确认卡，请在私聊中查看审批与结果。</p>}
    {error ? <p role="alert">{error}</p> : null}
  </section>
}
