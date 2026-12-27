import { describe, expect, it, vi } from 'vitest'
import { BROWSER_USE_BRIDGE_CONTRACT_VERSION, BrowserUseActionInput, BrowserUseBridgeRequest } from '../contracts/browser-use.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import type { BrowserController } from '../ports/browser-controller.js'
import { bindCanvasBrowser, canvasBrowserTurn } from './canvas-browser-turn.js'

const clientRequestId = 'canvas-browser:52eb2321-d579-46b4-ad25-44b862f86dc4'
const thread = { id: 'thread', workspace: '/repo', mode: 'agent', sandboxMode: 'workspace-write' } as ThreadRecord
const turn = { id: 'turn', threadId: thread.id, clientRequestId, clientSurface: 'gui', agentSurface: 'code',
  orchestration: 'direct' } as Turn
const route = { clientRequestId, workspace: thread.workspace }
const result = (code: string) => ({ ok: code === 'bound', code, message: code })
function host(available = true) {
  return { readiness: () => ({ available }), execute: vi.fn<BrowserController['execute']>().mockResolvedValue(result('bound')) }
}
const bind = (controller: BrowserController, overrides: Partial<Turn> = {}, harness = 'kun', signal = new AbortController().signal) =>
  bindCanvasBrowser(controller, thread, { ...turn, ...overrides }, harness, signal)

describe('canvas browser turn authority', () => {
  it('binds the actual runtime thread and turn and releases exactly once even on cancellation', async () => {
    const controller = host(), abort = new AbortController()
    const release = await bind(controller, {}, 'kun', abort.signal)
    expect(controller.execute).toHaveBeenCalledWith(expect.objectContaining({ threadId: thread.id, turnId: turn.id,
      canvas: { ...route, phase: 'bind' }, action: { action: 'snapshot' } }))
    abort.abort()
    await release()
    await release()
    expect(controller.execute).toHaveBeenCalledTimes(2)
    const [request] = controller.execute.mock.calls[1]!
    expect(request.canvas).toEqual({ ...route, phase: 'release' })
    expect(request.signal.aborted).toBe(false)
  })

  it('never interprets a normal snapshot, missing grant, cancellation or transport failure as a binding', async () => {
    const controller = host()
    controller.execute.mockResolvedValueOnce({ ok: true, code: 'snapshot', message: 'Not a binding' })
    await expect(bind(controller)).rejects.toThrow(/expired/)
    controller.execute.mockRejectedValueOnce(new Error('disconnected'))
    await expect(bind(controller)).rejects.toThrow('disconnected')
    const abort = new AbortController()
    controller.execute.mockImplementationOnce(async () => { abort.abort(); return result('bound') })
    await expect(bind(controller, {}, 'kun', abort.signal)).rejects.toThrow()
    expect(controller.execute.mock.calls.map(([input]) => input.canvas?.phase)).toEqual(['bind', 'release', 'bind', 'release', 'bind', 'release'])
  })

  it('refuses a different owner, plan, read-only, external harness or unavailable bridge before calling the host', async () => {
    const controller = host()
    for (const overrides of [{ threadId: 'elsewhere' }, { mode: 'plan' }, { sandboxMode: 'read-only' },
      { clientRequestId: 'ordinary-turn' }, { clientRequestId: undefined }] as Partial<Turn>[]) {
      await expect(bind(controller, overrides)).rejects.toThrow(/desktop Kun Code/)
    }
    await expect(bind(controller, {}, 'external')).rejects.toThrow(/desktop Kun Code/)
    await expect(bindCanvasBrowser(controller, { ...thread, workspaceMode: 'ade' }, turn, 'kun', new AbortController().signal)).rejects.toThrow()
    expect(controller.execute).not.toHaveBeenCalled()
    const offline = host(false)
    await expect(bind(offline)).rejects.toThrow(/desktop Kun Code/)
    expect(offline.execute).not.toHaveBeenCalled()
    expect(canvasBrowserTurn('user text: ' + clientRequestId)).toBe(false)
    expect(canvasBrowserTurn('canvas-browser:malformed')).toBe(true) // fail closed, never default to a different browser
  })

  it('keeps the binding outside model arguments and validates each transport phase separately', () => {
    const envelope = { contractVersion: BROWSER_USE_BRIDGE_CONTRACT_VERSION, requestId: '46fd2321-d579-46b4-ad25-44b862f86dc4',
      threadId: thread.id, turnId: turn.id, action: { action: 'snapshot' } }
    const ok = (extra: object, action = envelope.action) => BrowserUseBridgeRequest.safeParse({ ...envelope, action,
      canvas: { ...route, ...extra } }).success
    expect(BrowserUseActionInput.safeParse({ action: 'snapshot', canvas: { ...route, phase: 'bind' } }).success).toBe(false)
    expect(ok({ phase: 'bind' })).toBe(true)
    expect(ok({ phase: 'release' })).toBe(true)
    expect(ok({ phase: 'action', callId: 'call-1' })).toBe(true)
    expect(ok({ phase: 'action' })).toBe(false)
    expect(ok({ phase: 'action', callId: 'call-1' }, { action: 'screenshot' })).toBe(false)
    expect(ok({ phase: 'release', callId: 'call-1' })).toBe(false)
    expect(ok({ phase: 'bind', clientRequestId: 'canvas-browser:malformed' })).toBe(false)
    expect(ok({ phase: 'bind', guest: 7 })).toBe(false)
  })
})
