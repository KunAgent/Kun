import { describe, expect, it, vi } from 'vitest'
import { FileDispatchStore } from '../../ade/dispatch-store.js'
import { FileQuestionStore } from '../../ade/question-store.js'
import { FileTeamStore } from '../../ade/team-store.js'
import { FileWorkerNoticeStore } from '../../ade/worker-notice-store.js'
import { BackgroundShellRuntime } from '../../services/background-shell-runtime.js'
import { remoteFixture } from '../testing/runtime.test-support.js'
import { workboardSnapshot } from '../workboard/snapshot.js'
import { codeNotification } from './events.js'
import { CODE_COMPLETION_SETTLE_MS, RemoteNotificationFeed } from './feed.js'

async function fixture() {
  const f = await remoteFixture()
  const stores = {
    teams: new FileTeamStore(f.root), dispatches: new FileDispatchStore(f.root),
    questions: new FileQuestionStore(f.root), notices: new FileWorkerNoticeStore(f.root)
  }
  Object.assign(f.runtime, { ade: { stores }, agentDispatchService: { list: vi.fn(async () => []) } })
  const { id: threadId } = await f.code()
  const start = (worker = false) => f.h.turns.startTurn({ threadId, request: {
    prompt: 'work', ...(worker ? { messageSource: 'worker_update' as const } : {})
  } })
  const finish = async (turnId: string) => {
    await f.h.turns.finishTurn({ threadId, turnId, status: 'completed' })
    return { kind: 'turn_completed' as const, threadId, turnId, seq: 100, timestamp: new Date().toISOString() }
  }
  const board = async () => (await workboardSnapshot(f.runtime, Date.now(), { [threadId]: 'completed' }))
    .sessions.find(row => row.id === threadId)
  return { ...f, ...stores, threadId, start, finish, board }
}

describe('mobile Code completion belongs to the settled session, not each turn', () => {
  it('waits through dispatch, merge-window wake and repeated worker updates; emits only the final result', async () => {
    const f = await fixture()
    const feed = new RemoteNotificationFeed(f.runtime)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reader = feed.stream(new Request('http://runtime/notification-events')).body!.getReader()
    const settle = async () => {
      vi.advanceTimersByTime(CODE_COMPLETION_SETTLE_MS)
      await feed['work']
    }
    const teamId = f.threadId, at = new Date().toISOString()
    try {
      await reader.read()
      const { turnId } = await f.start()
      await f.teams.ensure(teamId)
      for (const workerId of ['one', 'two']) {
        await f.dispatches.create({ dispatchId: workerId, teamId, workerId, parentTurnId: turnId, title: 'work',
          task: 'private', mode: 'queue', state: 'accepted', createdAt: at, updatedAt: at })
      }
      const first = await f.finish(turnId)
      await settle()
      expect(feed['ring']).toHaveLength(0)
      expect(await codeNotification(f.runtime, first)).toBeNull()
      expect(await f.board()).toMatchObject({ phase: 'running' })
      await f.dispatches.update(teamId, 'one', { state: 'completed' })
      const interim = await f.finish((await f.start(true)).turnId)
      expect(await codeNotification(f.runtime, interim)).toBeNull()
      await f.dispatches.update(teamId, 'two', { state: 'completed' })
      const notice = { noticeId: 'wake', teamId, workerId: 'two', dispatchId: 'two',
        kind: 'dispatch_completed' as const, title: 'result', attempts: 0, createdAt: at }
      await f.notices.enqueue(notice)
      await settle()
      expect(feed['ring']).toHaveLength(0)
      expect(await codeNotification(f.runtime, interim)).toBeNull()
      expect(await f.board()).toMatchObject({ phase: 'running' })
      const resumed = await f.start(true)
      await f.notices.ack(teamId, [notice.noticeId])
      expect(await codeNotification(f.runtime, interim)).toBeNull()
      // A release is retained until the next message but does not itself wake the manager.
      await f.notices.enqueue({ ...notice, noticeId: 'quiet', kind: 'worker_released' })
      const final = await f.finish(resumed.turnId)
      expect(await codeNotification(f.runtime, first)).toBeNull()
      const intent = await codeNotification(f.runtime, final)
      expect(intent).toMatchObject({ resourceId: teamId, kind: 'completed' })
      expect(await f.board()).toMatchObject({ phase: 'completed', unread: true, runId: resumed.turnId })
      await settle()
      expect(feed['ring']).toHaveLength(1)
      const frame = new TextDecoder().decode((await reader.read()).value)
      expect(JSON.parse(frame.slice(6)).event).toEqual(intent)
      expect(feed['ring'].map(row => row.event)).toEqual([intent])
    } finally { vi.useRealTimers(); await feed.close(); await reader.cancel(); await f.close() }
  })

  it('cancels only the superseded turn, even during a slow read, without delaying failure', async () => {
    const f = await fixture(), feed = new RemoteNotificationFeed(f.runtime)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reader = feed.stream(new Request('http://runtime/notification-events')).body!.getReader()
    try {
      await reader.read()
      await f.finish((await f.start()).turnId)
      expect(feed['settling'].has(f.threadId)).toBe(true)
      const resumed = await f.start(true)
      expect(feed['settling'].has(f.threadId)).toBe(false)
      await f.finish(resumed.turnId)
      let unblock!: () => void, started!: () => void
      const read = new Promise<void>(resolve => { started = resolve })
      const hold = new Promise<void>(resolve => { unblock = resolve })
      vi.mocked(f.runtime.agentDispatchService!.list).mockImplementationOnce(async () => { started(); await hold; return [] })
      vi.advanceTimersByTime(CODE_COMPLETION_SETTLE_MS)
      await read
      try {
        const next = await f.start(true)
        await f.h.turns.finishTurn({ threadId: f.threadId, turnId: next.turnId, status: 'failed' })
      } finally { unblock() }
      await feed['work']
      expect(feed['ring'].map(row => row.event.kind)).toEqual(['failed'])
      await f.finish((await f.start()).turnId)
      await feed.close()
      expect(feed['settling'].size).toBe(0)
    } finally { vi.useRealTimers(); await feed.close(); await reader.cancel(); await f.close() }
  })

  it('recognizes a worker card before team creation and does not hide failures or another thread', async () => {
    const f = await fixture()
    try {
      const event = await f.finish((await f.start()).turnId)
      const card = { kind: 'worker', state: 'countdown', source: { threadId: f.threadId } }
      const list = vi.fn(async (id?: string) => !id || id === f.threadId ? [card] : [])
      Object.assign(f.runtime, { agentDispatchService: { list } })
      expect(await codeNotification(f.runtime, event)).toBeNull()
      const other = await f.code(), turn = await f.h.turns.startTurn({ threadId: other.id, request: { prompt: 'other' } })
      await f.h.turns.finishTurn({ threadId: other.id, turnId: turn.turnId, status: 'completed' })
      expect(await codeNotification(f.runtime, { ...event, threadId: other.id, turnId: turn.turnId })).toMatchObject({ kind: 'completed' })
      list.mockClear()
      const { sessions } = await workboardSnapshot(f.runtime)
      expect(list).toHaveBeenCalledOnce()
      expect(sessions.find(row => row.id === f.threadId)?.phase).toBe('running')
      expect(sessions.find(row => row.id === other.id)?.phase).toBe('completed')
      card.state = 'completed'
      expect(await f.board()).toMatchObject({ phase: 'completed' })
      card.state = 'awaiting_parent'
      expect(await codeNotification(f.runtime, event)).toBeNull()
      const failed = await f.start(true)
      await f.h.turns.finishTurn({ threadId: f.threadId, turnId: failed.turnId, status: 'failed' })
      expect(await codeNotification(f.runtime, { ...event, turnId: failed.turnId, kind: 'turn_failed' })).toMatchObject({ kind: 'failed' })
    } finally { await f.close() }
  })

  it('does not count foreground child lifecycle echoes, detached shells or immediate queued work as done', async () => {
    const f = await fixture()
    try {
      const event = await f.finish((await f.start()).turnId)
      const { threadId, turnId } = event
      expect(await codeNotification(f.runtime, { ...event, child: { parentThreadId: threadId, parentTurnId: turnId,
        childId: 'child', childStatus: 'completed', childSeq: 1 } })).toBeNull()
      const shells = f.runtime.backgroundShellRuntime = new BackgroundShellRuntime({ events: f.h.events,
        threadStore: f.h.threadStore, turns: f.h.turns, nowIso: () => new Date().toISOString() })
      const session = { threadId, turnId, id: 'shell', detached: true, status: 'running' as const, command: 'test',
        startedAt: event.timestamp, cwd: f.root, shell: '/bin/sh', output: '', exitCode: null }
      shells.upsertSession(session)
      expect(await codeNotification(f.runtime, event)).toBeNull()
      expect(await f.board()).toMatchObject({ phase: 'running' })
      shells.upsertSession({ ...session, status: 'completed', exitCode: 0 })
      expect(await codeNotification(f.runtime, event)).toMatchObject({ kind: 'completed' })
      const thread = (await f.h.threads.getMetadata(threadId))!
      const queued = { ...thread.turns[0], id: 'next', status: 'queued' as const, startedAt: undefined, finishedAt: undefined }
      await f.h.threadStore.upsert({ ...thread, turns: [...thread.turns, queued] })
      expect(await codeNotification(f.runtime, event)).toBeNull()
      const scheduledFor = new Date(Date.now() + 3600000).toISOString()
      await f.h.threadStore.upsert({ ...thread, turns: [...thread.turns, { ...queued, scheduledFor }] })
      expect(await codeNotification(f.runtime, event)).toMatchObject({ kind: 'completed' })
    } finally { await f.close() }
  })
})
