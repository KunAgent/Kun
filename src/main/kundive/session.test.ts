import { describe, expect, it, vi } from 'vitest'
import { KundiveSession } from './session'
import type { KundiveNative, NativeCommands, Observation } from './protocol'
import type { KundivePorts } from './ports'
import type { KundiveTask } from '../../shared/kundive'
import { desktopInputArbiter } from '../remote-desktop/input-arbiter'

const task: KundiveTask = { instruction: '把标题改为周报', windowId: 15, mode: 'operate', image: false, controls: true,
  revision: 7, selection: { providerId: 'p', accountId: 'a', model: 'm' } }
const change = JSON.stringify({ kind: 'setText', ref: 1, text: '周报', message: '修改标题' })
const observation: Observation = { token: 'local-only', controls: [
  { ref: 1, role: 'AXTextField', enabled: true, actions: ['setText'], label: '标题' }
] }
function setup() {
  const calls: string[] = []
  const native = { request: vi.fn(async (op: keyof NativeCommands, _data?: unknown) => {
    calls.push(op)
    if (op === 'observe') return structuredClone(observation)
    if (op === 'execute') return { verified: true }
    return {}
  }), stop: vi.fn() }
  const validate = vi.fn<KundivePorts['validate']>(async () => {})
  const plan = vi.fn<KundivePorts['plan']>(async () => change)
  const session = new KundiveSession({ native: native as unknown as KundiveNative, validate, plan, publish: vi.fn() })
  return { session, calls, plan, validate, native }
}

describe('kundive action boundary', () => {
  it('binds a one-shot approval to the original observation, verifies and observes again', async () => {
    const { session, calls, plan, native } = setup()
    await session.start(task)
    expect(calls).toEqual(['observe', 'mark'])
    expect(native.request).toHaveBeenCalledWith('observe', { windowId: task.windowId, image: false, controls: true, mode: 'operate' })
    expect(session.state.phase).toBe('approval')
    const id = session.state.approvalId!
    await expect(session.approve('wrong')).rejects.toThrow('stale')
    plan.mockResolvedValueOnce('{"kind":"done","message":"已完成"}')
    const pending = session.approve(id)
    await expect(session.approve(id)).rejects.toThrow('stale')
    await pending
    expect(calls).toEqual(['observe', 'mark', 'arm', 'execute', 'disarm', 'observe'])
    expect(native.request).toHaveBeenCalledWith('execute', { token: 'local-only', ref: 1, action: 'setText', text: '周报' })
    expect(session.state.phase).toBe('done')
    expect(plan.mock.calls[0][0]).not.toHaveProperty('image')
    expect(JSON.stringify(plan.mock.calls)).not.toContain('local-only')
  })
  it.each(['guide', 'rehearse'] as const)('%s never arms or writes', async mode => {
    const { session, calls, native } = setup()
    await session.start({ ...task, mode })
    expect(native.request).toHaveBeenCalledWith('observe', expect.objectContaining({ mode }))
    expect(session.state.phase).toBe(mode === 'guide' ? 'error' : 'guiding')
    expect(calls).not.toContain('arm')
    expect(calls).not.toContain('execute')
    session.stop()
  })
  it.each(['[]', change.replace('周报', 'secret'), change.replace('"ref":1', '"ref":88'), change.replace('"ref":1', '"approved":true,"ref":1'),
    '{"kind":"highlight","rect":[0.9,0,0.6,1],"message":"unsafe"}'])('rejects malformed or unbound suggestions: %s', async text => {
    const { session, calls, plan } = setup()
    plan.mockResolvedValueOnce(text)
    await session.start(task)
    expect(session.state.phase).toBe('error')
    expect(calls).toEqual(['observe'])
  })
  it('discards a late model response and aborts the provider', async () => {
    const { session, plan, calls } = setup()
    let resolve!: (text: string) => void
    plan.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const pending = session.start(task)
    await vi.waitFor(() => expect(session.state.phase).toBe('planning'))
    session.stop()
    expect(plan.mock.calls[0][1].aborted).toBe(true)
    resolve(change); await pending
    expect(session.state.phase).toBe('stopped')
    expect(calls).toEqual(['observe'])
  })
  it('never proceeds after a config change while awaiting approval', async () => {
    const { session, calls, validate } = setup()
    await session.start(task)
    validate.mockRejectedValueOnce(new Error('changed'))
    await session.approve(session.state.approvalId!)
    expect(session.state.code).toBe('changed')
    expect(calls).not.toContain('execute')
  })
  it('refuses conflicting control', async () => {
    const { session, calls } = setup()
    await session.start(task)
    const end = desktopInputArbiter.beginAi()
    try { await session.approve(session.state.approvalId!) } finally { end() }
    expect(session.state.code).toBe('DESKTOP_BUSY')
    expect(calls).not.toContain('arm')
  })
  it.each(['human', 'chat'])('invalidates approval even after %s relinquishes the desktop', async actor => {
    const { session, calls } = setup()
    await session.start(task)
    if (actor === 'human') {
      desktopInputArbiter.acquire('remote')
      desktopInputArbiter.release('remote')
    } else desktopInputArbiter.beginAi()()
    await session.approve(session.state.approvalId!)
    expect(session.state.code).toBe('stale')
    expect(calls).toEqual(['observe', 'mark'])
  })
  it('does not present an approval if another controller wrote during planning', async () => {
    const { session, plan, calls } = setup()
    plan.mockImplementationOnce(async () => { desktopInputArbiter.beginAi()(); return change })
    await session.start(task)
    expect(session.state).toMatchObject({ phase: 'error', code: 'stale' })
    expect(session.state.approvalId).toBeUndefined()
    expect(calls).not.toContain('arm')
  })
  it.each(['observe', 'plan', 'mark', 'arm'])('rejects a stop between the validation and %s continuations', async target => {
    const { session, calls, validate, plan } = setup()
    const stages = ['observe', 'plan', 'mark', 'arm']
    validate.mockImplementation(() => {
      const checked = Promise.resolve()
      // Queue a stop after validate() has checked its run but before its caller resumes.
      if (stages[validate.mock.calls.length - 1] === target) void checked.then(() => queueMicrotask(() => session.stop()))
      return checked
    })
    await session.start(task)
    if (target === 'arm') await session.approve(session.state.approvalId!)
    expect(session.state.phase).toBe('stopped')
    if (target === 'plan') expect(plan).not.toHaveBeenCalled()
    expect(calls).not.toContain(target)
    expect(calls).not.toContain('execute')
    expect(() => desktopInputArbiter.idleGeneration()).not.toThrow()
  })
  it('stops after arming without sending the write or leaking the desktop lease', async () => {
    const { session, native, calls } = setup()
    await session.start(task)
    native.request.mockImplementationOnce(async () => {
      expect(() => desktopInputArbiter.beginAi()).toThrow('DESKTOP_BUSY')
      session.stop()
      return {}
    })
    await session.approve(session.state.approvalId!)
    expect(session.state.phase).toBe('stopped')
    expect(calls).not.toContain('execute')
    expect(() => desktopInputArbiter.idleGeneration()).not.toThrow()
  })
  it('pause invalidates the old approval; double Escape stops', async () => {
    const { session, calls } = setup()
    await session.start(task)
    const id = session.state.approvalId!
    session.onNativeEvent('takeover')
    expect(session.state.phase).toBe('paused')
    await expect(session.approve(id)).rejects.toThrow('stale')
    session.onNativeEvent('stop')
    expect(session.state.phase).toBe('stopped')
    expect(calls).not.toContain('execute')
  })
  it('does not retry when a receipt is lost', async () => {
    const { session, native } = setup()
    await session.start(task)
    native.request.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('lost'))
    await session.approve(session.state.approvalId!)
    expect(session.state.code).toBe('unverified')
    expect(native.request.mock.calls.filter(([op]) => op === 'execute')).toHaveLength(1)
  })
})

describe('Drive interruption and steering', () => {
  const drive = { drive: true } as const
  const month = '把标题改为月报'
  const monthly = change.replace('周报', '月报')
  const done = '{"kind":"done","message":"已完成"}'

  function holdRequest(native: ReturnType<typeof setup>['native'], op: keyof NativeCommands) {
    const previous = native.request.getMockImplementation()!
    let unblock!: () => void
    const blocked = new Promise<void>(resolve => { unblock = resolve })
    native.request.mockImplementation(async (name, arg) => {
      const result = await previous(name, arg)
      if (name === op) await blocked
      return result
    })
    return unblock
  }

  it('keeps a one-shot task isolated from Drive controls', async () => {
    const { session, calls } = setup()
    await session.start(task)
    const approval = session.state
    session.pauseDrive()
    await expect(session.steer(month)).rejects.toThrow('stale')
    expect(session.state).toBe(approval)
    expect(calls).toEqual(['observe', 'mark'])
    session.stop()
  })

  it('revokes a slow plan on speech onset and accepts only the newest revision on the pinned window and model', async () => {
    const { session, calls, plan, validate } = setup()
    let late!: (value: string) => void
    plan.mockReturnValueOnce(new Promise(resolve => { late = resolve })).mockResolvedValueOnce(monthly)
    const original = structuredClone(task)
    const first = session.start(original, drive)
    await vi.waitFor(() => expect(plan).toHaveBeenCalledOnce())
    original.selection.model = 'other'
    original.selection.accountId = 'other'
    original.windowId++
    original.image = true
    original.mode = 'guide'
    session.pauseDrive()
    expect(plan.mock.calls[0][1].aborted).toBe(true)
    expect(session.state).toEqual({ phase: 'paused', step: 1 })
    await Promise.all([session.steer('临时指令'), session.steer(month)])
    const approval = session.state
    expect(approval).toMatchObject({ phase: 'approval', step: 1, action: { text: '月报' } })
    expect(plan).toHaveBeenCalledTimes(2)
    const input = plan.mock.calls[1][0]
    expect(input).toMatchObject({ ...task.selection, revision: task.revision })
    expect(JSON.parse(input.messages[1].content)).toMatchObject({ instruction: month, instructionVersion: 3 })
    expect(JSON.stringify(input)).not.toMatch(/临时指令|周报|local-only/)
    expect(validate.mock.calls.at(-1)?.[0]).toEqual({ ...task, instruction: month })
    late(change)
    await first
    expect(session.state).toBe(approval)
    expect(calls.filter(op => op === 'mark')).toHaveLength(1)
    expect(calls).not.toContain('execute')
    session.stop()
  })

  it.each(['observe', 'mark'] as const)('ignores a late %s, clears native state and rechecks on resume', async blocked => {
    const { session, native, calls } = setup()
    const unblock = holdRequest(native, blocked)
    const first = session.start(task, drive)
    await vi.waitFor(() => expect(calls).toContain(blocked))
    session.pauseDrive()
    unblock()
    await first
    expect(session.state).toEqual({ phase: 'paused', step: 1 })
    expect(calls.at(-1)).toBe('clear')
    await session.resume()
    expect(calls.slice(-3)).toEqual(['disarm', 'observe', 'mark'])
    expect(session.state).toMatchObject({ phase: 'approval', step: 2 })
    expect(calls).not.toContain('execute')
    session.stop()
  })

  it('invalidates approval immediately, including the expiration timer, and never accepts it after replanning', async () => {
    vi.useFakeTimers()
    const { session, plan, calls } = setup()
    try {
      await session.start(task, drive)
      const old = session.state.approvalId!
      session.pauseDrive()
      session.pauseDrive()
      await vi.advanceTimersByTimeAsync(31_000)
      expect(session.state).toEqual({ phase: 'paused', step: 1 })
      plan.mockResolvedValueOnce(monthly)
      await session.steer(month)
      expect(session.state.phase).toBe('approval')
      expect(session.state.approvalId).not.toBe(old)
      await expect(session.approve(old)).rejects.toThrow('stale')
      expect(calls.filter(op => op === 'clear')).toHaveLength(1)
      expect(calls).not.toContain('arm')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(session.state.code).toBe('expired')
    } finally { session.stop(); vi.useRealTimers() }
  })

  it('waits out an interrupted arm without dispatching a stale write or racing the input lease', async () => {
    const { session, plan, native, calls } = setup()
    const unblock = holdRequest(native, 'arm')
    await session.start(task, drive)
    const old = session.approve(session.state.approvalId!)
    await vi.waitFor(() => expect(calls).toContain('arm'))
    try {
      session.pauseDrive()
      plan.mockResolvedValueOnce(monthly)
      const replacement = session.steer(month)
      await Promise.resolve()
      expect(() => desktopInputArbiter.idleGeneration()).toThrow('DESKTOP_BUSY')
      expect(plan).toHaveBeenCalledOnce()
      unblock()
      await Promise.all([old, replacement])
      expect(session.state).toMatchObject({ phase: 'approval', action: { text: '月报' } })
      expect(calls).not.toContain('execute')
      expect(() => desktopInputArbiter.idleGeneration()).not.toThrow()
    } finally { unblock(); session.stop() }
  })

  it.each(['pause', 'steer', 'microphone failure'])('fails closed on %s after AX submission even if success arrives later', async interrupt => {
    const { session, plan, native, calls } = setup()
    const unblock = holdRequest(native, 'execute')
    await session.start(task, drive)
    const receipt = session.approve(session.state.approvalId!)
    try {
      await vi.waitFor(() => expect(calls).toContain('execute'))
      if (interrupt === 'pause') session.pauseDrive()
      else if (interrupt === 'microphone failure') session.stop('speech-unavailable')
      else await session.steer(month)
      expect(session.state).toEqual({ phase: 'error', code: 'unverified', step: 1 })
      expect(native.stop).toHaveBeenCalledOnce()
      unblock()
      await receipt
      await expect(session.steer(month)).rejects.toThrow('stale')
      expect(plan).toHaveBeenCalledOnce()
      expect(() => desktopInputArbiter.idleGeneration()).not.toThrow()
    } finally { unblock(); session.stop() }
  })

  it('preserves verified actions across turns, accepts a corrected literal and refuses to repeat the same write', async () => {
    const { session, plan, native, calls } = setup()
    await session.start(task, drive)
    plan.mockResolvedValueOnce(done)
    await session.approve(session.state.approvalId!)
    expect(session.state).toEqual({ phase: 'listening', message: '已完成', step: 2 })
    expect(native.stop).not.toHaveBeenCalled()
    session.pauseDrive()
    await expect(session.resume()).rejects.toThrow('stale')
    plan.mockResolvedValueOnce(monthly).mockResolvedValueOnce(done)
    await session.steer(month)
    const payload = JSON.parse(plan.mock.calls[2][0].messages[1].content)
    expect(payload).toMatchObject({ instruction: month, verified: ['[1] setText 标题'], instructionVersion: 2 })
    expect(JSON.stringify(payload)).not.toContain('周报')
    expect(session.state).toMatchObject({ phase: 'approval', action: { text: '月报' } })
    await session.approve(session.state.approvalId!)
    plan.mockResolvedValueOnce(monthly)
    await session.steer(month)
    expect(session.state).toMatchObject({ phase: 'error', code: 'no-progress' })
    expect(calls.filter(op => op === 'execute')).toHaveLength(2)
  })

  it.each(['guide', 'rehearse'] as const)('keeps listening after %s annotations and clears marks without a write or stale timer', async mode => {
    vi.useFakeTimers()
    const { session, plan, native, calls } = setup()
    try {
      plan.mockResolvedValue(mode === 'guide' ? '{"kind":"point","message":"看这里","ref":1}' : change)
      await session.start({ ...task, mode }, drive)
      expect(session.state.phase).toBe('listening')
      await vi.advanceTimersByTimeAsync(6000)
      await session.steer(task.instruction)
      await vi.advanceTimersByTimeAsync(6000)
      expect(calls).toEqual(['observe', 'mark', 'disarm', 'observe', 'mark'])
      await vi.advanceTimersByTimeAsync(6000)
      expect(calls.at(-1)).toBe('clear')
      expect(native.stop).not.toHaveBeenCalled()
      plan.mockResolvedValueOnce('{"kind":"ask","message":"哪个标题？"}')
      await session.steer('还有标题')
      expect(session.state).toMatchObject({ phase: 'listening', message: '哪个标题？' })
      expect(calls).not.toContain('arm')
    } finally { session.stop(); vi.useRealTimers() }
  })
})

describe('local window-image inspection', () => {
  it('rejects a sensitive frame before invoking a planner or marking a target', async () => {
    const { native, plan, validate } = setup()
    native.request.mockResolvedValueOnce({ token: 'visible', controls: [], image: 'frame' })
    const inspectImage = vi.fn(async () => { throw new Error('unsafe') })
    const session = new KundiveSession({
      native: native as unknown as KundiveNative, plan, publish: vi.fn(), validate, inspectImage
    })
    await session.start({ ...task, controls: false, image: true, mode: 'guide' })
    expect(inspectImage).toHaveBeenCalledWith('frame', expect.any(AbortSignal))
    expect(plan).not.toHaveBeenCalled()
    expect(session.state.code).toBe('unsafe')
    expect(native.request).toHaveBeenCalledOnce()
  })

  it('cancels local inspection on an interruption without forwarding a late image', async () => {
    const { native, plan, validate } = setup()
    native.request.mockResolvedValueOnce({ token: 'visible', controls: [], image: 'frame' })
    let finish!: () => void
    const inspectImage = vi.fn((_jpeg: string, _signal: AbortSignal) => new Promise<void>(resolve => { finish = resolve }))
    const session = new KundiveSession({
      native: native as unknown as KundiveNative, plan, publish: vi.fn(), validate, inspectImage
    })
    const observing = session.start({ ...task, controls: false, image: true, mode: 'guide' }, { drive: true })
    await vi.waitFor(() => expect(inspectImage).toHaveBeenCalledOnce())
    session.pauseDrive()
    expect(inspectImage.mock.calls[0][1].aborted).toBe(true)
    finish()
    await observing
    expect(plan).not.toHaveBeenCalled()
    expect(session.state.phase).toBe('paused')
    session.stop()
  })
})
