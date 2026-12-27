import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationCommand, DictationEvent, KundiveState } from '../../shared/kundive'
import {
  Window, Recognizer, fake, openPane, entry, selection, lease, provider, task, data, settings,
  owner, host, post, network, register, launch, power
} from './integration.test-support'
import { registerKundive } from './host'
import { catalogFromSnapshot, readCatalog } from './runtime'

describe('kundive model boundary', () => {
  it('filters missing credentials, non-chat, ambiguous and agent connections without merging names', () => {
    const cap = { id: 'writer', inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: false, messageParts: ['text', 'image_url'] }
    const result = catalogFromSnapshot({ ...data, providers: [provider,
      { ...provider, id: 'two', modelCapabilities: { writer: cap } },
      { ...provider, id: 'other', modelCapabilities: { writer: { ...cap, outputModalities: ['image'] } } },
      { ...provider, id: 'disabled', enabled: false }, { ...provider, id: 'sdk', kind: 'agent-sdk' },
      { ...provider, id: 'bad', credentialStatus: 'missing' }, { ...provider, id: 'dup' }, { ...provider, id: 'DUP' }
    ] })
    expect(result.models.map(m => [m.providerId, m.vision])).toEqual([['one', false], ['two', true]])
  })
  it('requires a bare loopback endpoint and a strict runtime credential', async () => {
    await expect(readCatalog({ baseUrl: lease.baseUrl } as typeof lease, new AbortController().signal)).rejects.toThrow()
    for (const bad of [{ runtimeToken: '' }, { runtimeToken: 'two tokens' }, { baseUrl: 'http://127.0.0.1:42@other.invalid' }, { baseUrl: 'http://remote:1234' }]) {
      await expect(readCatalog({ ...lease, ...bad }, new AbortController().signal)).rejects.toThrow()
    }
    expect(network).not.toHaveBeenCalled()
  })
  it('validates selection and saves only account-bound references', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await expect(panel.invoke('select', { ...selection, enabled: true })).rejects.toThrow()
    await expect(panel.invoke('select', { ...selection, accountId: '' })).rejects.toThrow()
    expect(host.save).not.toHaveBeenCalled()
    settings.agents.kun.lab.kundive = { enabled: true, providerId: '', accountId: '', model: '' }
    expect(await panel.invoke('select', selection)).toMatchObject({ selection })
    expect(host.save).toHaveBeenCalledWith(selection, expect.any(Function))
    expect(owner.webContents.send).toHaveBeenCalledWith('kundive:selection', selection)
    expect(settings.agents.kun.lab.kundive).toEqual({ ...selection, enabled: true })
  })
  it('rejects a queued panel selection if the lab was disabled before persistence', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    host.save = async (_selection, guard) => {
      const current = structuredClone(settings)
      current.agents.kun.lab.kundive.enabled = false
      guard(current)
      return current
    }
    await expect(panel.invoke('select', selection)).rejects.toThrow('kundive: unavailable')
    expect(owner.webContents.send).not.toHaveBeenCalledWith('kundive:selection', expect.anything())
  })
  it('binds an opaque window choice; only sends the requested summary to one authenticated local step', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    expect(await panel.invoke('windows')).toEqual([{ id: 1, title: 'Doc', app: 'Fixture' }])
    await expect(panel.invoke('start', { ...task, pid: 805 })).rejects.toThrow()
    await panel.invoke('start', task)
    expect(fake.native.request).toHaveBeenCalledWith('observe', { mode: 'guide', windowId: 805, image: false, controls: true })
    expect(post).toHaveBeenCalledOnce()
    expect(network).toHaveBeenCalledWith(lease.baseUrl + '/v1/internal/kundive-step', expect.objectContaining({
      method: 'POST', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fake-lease' })
    }))
    const payload = JSON.parse(post.mock.calls[0][0].body)
    expect(payload).toMatchObject({ ...selection, purpose: 'kundive-step', revision: 7, metadataRevision: 5 })
    expect(payload).not.toHaveProperty('image')
    expect(JSON.stringify(payload)).not.toMatch(/fake-handle|fake-lease|fake-secret/)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'done', visible: true })
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toContain('Found')
    await panel.invoke('start', task)
    expect(post).toHaveBeenCalledOnce()
  })
  it('shares only the last displayed answer with a newly selected window on opt-in, never with operate', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    await expect(panel.invoke('start', { ...task, includePrevious: true })).rejects.toThrow()
    await panel.invoke('start', task)
    expect(fake.native.stop).toHaveBeenCalled()
    const next = { ...task, instruction: 'Compare with this window', windowId: 2, includePrevious: true }
    const previousNative = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'windows') return [{ id: 912, app: 'Other', title: 'Notes' }]
      if (op === 'observe') return { token: 'new-handle', controls: [{ ref: 4, label: 'Topic', role: 'AXStaticText', enabled: true, actions: [] }] }
      return previousNative(op)
    })
    expect(await panel.invoke('windows')).toEqual([{ id: 2, app: 'Other', title: 'Notes' }])
    await expect(panel.invoke('start', { ...next, mode: 'operate' })).rejects.toThrow()
    await expect(panel.invoke('start', { ...next, previousReply: 'forged' })).rejects.toThrow()
    await expect(panel.invoke('start', { ...next, selection: { ...selection, accountId: 'different' } })).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
    post.mockResolvedValueOnce(Response.json({ ok: true, text: '{"kind":"done","message":"Different"}' }))
    await panel.invoke('start', next)
    expect(fake.native.request).toHaveBeenCalledWith('observe', expect.objectContaining({ windowId: 912, mode: 'guide' }))
    const read = (n: number) => JSON.parse(JSON.parse(post.mock.calls[n][0].body).messages[1].content)
    expect(read(0)).not.toHaveProperty('previousReply')
    expect(read(1)).toEqual({ instruction: next.instruction, mode: 'guide', previousReply: 'Found', verified: [],
      controls: [{ ref: 4, label: 'Topic', role: 'AXStaticText', enabled: true, actions: [] }] })
    await panel.invoke('windows')
    post.mockResolvedValueOnce(Response.json({ ok: true, text: '{"kind":"done","message":"New"}' }))
    await panel.invoke('start', { ...task, windowId: 3 })
    expect(read(2)).not.toHaveProperty('previousReply')
  })
  it('forgets a previous reply if catalog authority changed between turns', async () => {
    const { panel } = await launch()
    await panel.invoke('config'); await panel.invoke('windows'); await panel.invoke('start', task)
    data.metadataRevision++
    expect(await panel.invoke('config')).toMatchObject({ state: { phase: 'stopped' } })
    await panel.invoke('windows')
    await expect(panel.invoke('start', { ...task, windowId: 2, includePrevious: true })).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
  })
  it.each(['permission', 'revision', 'metadata', 'account', 'lease', 'image', 'operate', 'window'])('refuses stale or unapproved target before observation: %s', async condition => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const input = { ...task }
    if (condition === 'permission') fake.access.mockResolvedValue({ accessibility: 'denied' })
    if (condition === 'revision') data.revision++
    if (condition === 'metadata') data.metadataRevision++
    if (condition === 'account') data.providers[0].accountId = 'someone-else'
    if (condition === 'lease') host.acquire = async () => ({ ...lease, runtimeToken: 'replacement' })
    if (condition === 'image') input.image = true
    if (condition === 'operate') input.mode = 'operate'
    if (condition === 'window') input.windowId = 805
    await panel.invoke('start', input)
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
    expect(fake.native.stop).toHaveBeenCalled()
  })
  it('cancels a pending POST on sleep and ignores a late reply without fallback', async () => {
    const { panel } = await launch()
    await panel.invoke('config'); await panel.invoke('windows')
    let resolve!: (response: Response) => void
    post.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
    const pending = panel.invoke('start', task)
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    power('suspend')
    expect(post.mock.calls[0][0].signal.aborted).toBe(true)
    resolve(Response.json({ ok: true, text: '{"kind":"done","message":"late"}' }))
    await pending
    expect(post).toHaveBeenCalledOnce()
    expect(JSON.stringify(panel.webContents.send.mock.calls)).not.toContain('late')
  })
})

describe('kundive voice', () => {
  const audio = { mimeType: 'audio/wav', durationMs: 1, audioBase64: Buffer.from(
    '524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000', 'hex').toString('base64') }
  it('permits only main-frame audio after a valid configuration and never accepts settings from the panel', async () => {
    const { panel } = await launch()
    const request = fake.isolated.setPermissionRequestHandler.mock.calls[0][0]
    const details = { isMainFrame: true, requestingUrl: panel.webContents.getURL(), mediaTypes: ['audio'] }
    const allowed = (override = {}) => new Promise(resolve => request(panel.webContents, 'media', resolve, { ...details, ...override }))
    expect(await allowed()).toBe(false)
    await panel.invoke('config')
    expect(await allowed({ isMainFrame: false })).toBe(false)
    expect(await allowed({ mediaTypes: ['video', 'audio'] })).toBe(false)
    expect(await allowed({ requestingUrl: entry })).toBe(false)
    expect(await allowed()).toBe(true)
    await expect(panel.invoke('transcribe', { ...audio, speechToText: { baseUrl: 'https://wrong.invalid/' } })).rejects.toThrow()
    await expect(panel.invoke('transcribe', { ...audio, audioBase64: 'x'.repeat(64) })).rejects.toThrow()
    expect(fake.asr).not.toHaveBeenCalled()
    fake.asr.mockResolvedValue({ ok: false, message: 'fake-secret' })
    expect(await panel.invoke('transcribe', audio)).toEqual({ ok: false, message: 'unavailable' })
    expect(fake.asr).toHaveBeenCalledWith(settings, audio, expect.any(Object))
    settings.agents.kun.speechToText.baseUrl = 'https://wrong.invalid/'
    await expect(panel.invoke('transcribe', audio)).rejects.toThrow()
    expect(fake.asr).toHaveBeenCalledOnce()
  })
  it('cancels the in-flight speech job and rejects late transcripts', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    let finish!: () => void
    fake.asr.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, text: 'late' }) }))
    const pending = panel.invoke('transcribe', audio)
    await vi.waitFor(() => expect(fake.asr).toHaveBeenCalledOnce())
    await panel.invoke('stop')
    finish()
    await expect(pending).rejects.toThrow('kundive: unavailable')
  })
})

describe('macOS system dictation', () => {
  const dictate = (panel: Window, action: DictationCommand['action'], id = 1) =>
    panel.invoke('dictate', { action, id } satisfies DictationCommand)
  const events = (panel: Window): DictationEvent[] => panel.webContents.send.mock.calls
    .filter(([name]) => name === 'kundive:dictation').map(([, event]) => event)
  async function listen(panel: Window) {
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin')
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--dictate', 'zh'])
    expect(child.input).toBe('')
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    expect(events(panel)).toEqual([{ id: 1, type: 'ready' }])
    return child
  }

  it('dictates without a selected model or transcription service and keeps interim text in the isolated panel', async () => {
    settings.agents.kun.speechToText.enabled = false
    settings.agents.kun.lab.kundive = { enabled: true, providerId: '', accountId: '', model: '' }
    data.providers = []
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ speech: { system: true }, models: [] })
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
    const child = await listen(panel)
    child.send({ type: 'partial', text: '周' })
    expect(events(panel).at(-1)).toEqual({ id: 1, type: 'partial', text: '周' })
    await dictate(panel, 'finish')
    expect(child.input).toBe('start\nfinish\n')
    child.send({ type: 'final', text: '周报' })
    expect(events(panel).at(-1)).toEqual({ id: 1, type: 'final', text: '周报', finished: true })
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toContain('周')
    expect(fake.asr).not.toHaveBeenCalled()
    expect(fake.native.request).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps dictation and a validated language override usable while the model directory is offline', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    host.acquire = async () => { throw new Error('offline') }
    expect(await panel.invoke('config')).toMatchObject({
      catalogUnavailable: true, models: [], canOperate: false, speech: { system: true, ready: false }
    })
    await expect(panel.invoke('dictate', { action: 'begin', id: 1, language: '--invalid' })).rejects.toThrow()
    expect(fake.spawn).not.toHaveBeenCalled()
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('dictate', { action: 'begin', id: 2, language: 'ja' })
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--dictate', 'ja'])
    await dictate(panel, 'cancel', 2)
    await panel.invoke('start', task)
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
  })

  it('plans only the finished instruction and executes once after explicit approval in an accepted build', async () => {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ canOperate: true })
    await panel.invoke('windows')
    const child = await listen(panel)
    child.send({ type: 'partial', text: '改成日报' })
    await expect(panel.invoke('start', task)).rejects.toThrow()
    await dictate(panel, 'finish')
    child.send({ type: 'final', text: '把标题改为周报' })
    child.send({ type: 'final', text: '迟到结果' })
    const finals = events(panel).filter(event => event.type === 'final')
    expect(finals).toEqual([{ id: 1, type: 'final', text: '把标题改为周报', finished: true }])
    expect(post).not.toHaveBeenCalled()

    const prior = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'handle', controls: [
        { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'arm', 'disarm'].includes(op)) return null
      return prior(op)
    })
    post.mockResolvedValueOnce(Response.json({ ok: true, text: JSON.stringify({
      kind: 'setText', ref: 1, text: '周报', message: '修改标题'
    }) }))
    await panel.invoke('start', { ...task, mode: 'operate', instruction: finals[0].text })
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    const approval = state()
    expect(approval).toMatchObject({ phase: 'approval', action: { kind: 'setText', text: '周报', label: '标题' } })
    expect(post).toHaveBeenCalledOnce()
    const ops = () => fake.native.request.mock.calls.map(([op]) => op).filter(op => op !== 'permissions')
    expect(ops()).toEqual(['windows', 'observe', 'mark'])
    await expect(dictate(panel, 'begin', 2)).rejects.toThrow()
    expect(fake.spawn).toHaveBeenCalledOnce()
    await panel.invoke('approve', approval.approvalId)
    await expect(panel.invoke('approve', approval.approvalId)).rejects.toThrow()
    expect(state().phase).toBe('done')
    expect(ops()).toEqual(['windows', 'observe', 'mark', 'arm', 'execute', 'disarm', 'observe'])
    expect(fake.native.request).toHaveBeenCalledWith('execute', { token: 'handle', ref: 1, action: 'setText', text: '周报' })
    expect(post).toHaveBeenCalledTimes(2)
    for (const [{ body }] of post.mock.calls) {
      expect(JSON.parse(JSON.parse(body).messages[1].content)).toMatchObject({ mode: 'operate', instruction: '把标题改为周报' })
      expect(body).not.toMatch(/audio|fake-secret|日报|迟到结果/)
    }
    expect(fake.asr).not.toHaveBeenCalled()
  })

  it.each(['cancel', 'blur', 'hide', 'close', 'lock-screen'])('retires the recognizer on %s and discards late text', async reason => {
    const { panel } = await launch()
    await panel.invoke('config')
    const child = await listen(panel)
    if (reason === 'cancel') await dictate(panel, 'cancel')
    else if (reason === 'blur' || reason === 'hide') panel.emit(reason)
    else if (reason === 'close') await panel.invoke('close')
    else power(reason)
    child.send({ type: 'partial', text: 'late' })
    child.send({ type: 'final', text: 'late' })
    expect(child.kill).toHaveBeenCalledOnce()
    expect(events(panel).some(event => 'text' in event)).toBe(false)
    expect(post).not.toHaveBeenCalled()
  })

  it('opens a missing macOS pane once in foreground, never requesting native access automatically', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('permissions', 'setup')
    fake.access.mockResolvedValue({ accessibility: 'denied', screenRecording: 'granted' })
    panel.isFocused = () => false
    await panel.invoke('permissions', 'setup')
    expect(openPane).not.toHaveBeenCalled()
    panel.isFocused = () => true
    await panel.invoke('permissions', 'setup')
    await panel.invoke('permissions', 'setup')
    expect(openPane).toHaveBeenCalledExactlyOnceWith('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
    expect(fake.native.request.mock.calls.every(([op]) => op === 'permissions')).toBe(true)
  })
  it('refuses cross-frame, malformed and unfocused starts before asking for microphone access', async () => {
    const { panel } = await launch()
    await expect(dictate(panel, 'begin')).rejects.toThrow()
    await panel.invoke('config')
    const command: DictationCommand = { action: 'begin', id: 1 }
    const handler = panel.handlers.get('kundive:dictate')!
    await expect(handler(owner.event(), command)).rejects.toThrow()
    await expect(handler({ ...panel.event(), senderFrame: { ...panel.event().senderFrame } }, command)).rejects.toThrow()
    await expect(panel.invoke('dictate', { ...command, locale: 'en' })).rejects.toThrow()
    await expect(panel.invoke('dictate', { ...command, id: -1 })).rejects.toThrow()
    panel.isFocused = () => false
    await expect(dictate(panel, 'begin')).rejects.toThrow()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
    expect(fake.spawn).not.toHaveBeenCalled()
  })

  it('waits for the panel to regain focus after a system prompt and ignores stale control messages', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin', 2)
    panel.isFocused = () => false
    panel.emit('blur')
    child.send({ type: 'authorized' })
    expect(child.input).toBe('')
    panel.isFocused = () => true
    panel.emit('focus')
    child.send({ type: 'ready' })
    await dictate(panel, 'cancel', 1)
    await expect(dictate(panel, 'finish', 1)).rejects.toThrow()
    expect(child.input).toBe('start\n')
    child.send({ type: 'final', text: '草稿' })
    expect(events(panel)).toEqual([{ id: 2, type: 'ready' }, { id: 2, type: 'final', text: '草稿', finished: false }])
    expect(post).not.toHaveBeenCalled()
  })

  it('never starts the helper if a pending microphone grant arrives after cancellation', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    fake.mic.mockReturnValue('not-determined')
    let grant!: (ok: boolean) => void
    fake.ask.mockReturnValueOnce(new Promise<boolean>(resolve => { grant = resolve }))
    await dictate(panel, 'begin')
    expect(fake.ask).toHaveBeenCalledOnce()
    await dictate(panel, 'cancel')
    grant(true)
    await Promise.resolve()
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(events(panel)).toEqual([{ id: 1, type: 'error', code: 'cancelled' }])
  })

  it('does not record or fall back to configured ASR after microphone or speech authorization is denied', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    fake.mic.mockReturnValue('not-determined')
    fake.ask.mockResolvedValue(false)
    await dictate(panel, 'begin')
    expect(fake.ask).toHaveBeenCalledExactlyOnceWith('microphone')
    expect(events(panel)).toEqual([{ id: 1, type: 'error', code: 'microphone' }])
    expect(fake.spawn).not.toHaveBeenCalled()
    fake.mic.mockReturnValue('granted')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await dictate(panel, 'begin', 2)
    child.send({ type: 'error', code: 'permission' })
    expect(events(panel).at(-1)).toEqual({ id: 2, type: 'error', code: 'permission' })
    expect(child.input).not.toContain('start')
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('local browser launch', () => {
  const empty = { providerId: '', accountId: '', model: '' }
  const open = { ...task, instruction: '帮我打开浏览器', desktop: true, windowId: 0, mode: 'operate',
    selection: empty, revision: 0 }

  async function localPanel(binding = empty) {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    settings.agents.kun.lab.kundive = { enabled: true, ...binding }
    host.acquire = async () => { throw new Error('offline') }
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ canOperate: true, catalogUnavailable: true, revision: 0 })
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'permissions') return { accessibility: true, screen: false, input: true }
      if (op === 'browser') return { token: 'native-grant', label: 'Safari' }
      if (op === 'arm') return null
      if (op === 'openBrowser') {
        panel.emit('blur') // OS activation can precede its reply.
        return { opened: true }
      }
      throw new Error('unexpected native command')
    })
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    const ops = () => fake.native.request.mock.calls.map(([op]) => op)
    return { panel, state, ops }
  }

  it('resolves before routing, rechecks access, spends a single approval and ends on the OS receipt', async () => {
    const { panel, state, ops } = await localPanel()
    await panel.invoke('start', open)
    expect(ops()).toEqual(['permissions', 'browser'])
    expect(state()).toMatchObject({ phase: 'approval', action: { kind: 'openBrowser', label: 'Safari' } })
    expect(JSON.stringify(state())).not.toContain('native-grant')
    const id = state().approvalId
    await panel.invoke('approve', id)
    expect(state().phase).toBe('done')
    await expect(panel.invoke('approve', id)).rejects.toThrow()
    expect(ops()).toEqual(['permissions', 'browser', 'permissions', 'arm', 'openBrowser'])
    expect(fake.native.request).toHaveBeenLastCalledWith('openBrowser', { token: 'native-grant' })
    expect(post).not.toHaveBeenCalled()
  })

  it('allows an unfinished model selection only for the fixed local task', async () => {
    const binding = { ...selection, model: '' }
    const { panel, state, ops } = await localPanel(binding)
    await expect(panel.invoke('start', { ...open, selection: binding, instruction: '修改标题' })).rejects.toThrow()
    await panel.invoke('start', { ...open, selection: binding })
    expect(state().phase).toBe('approval')
    await panel.invoke('stop')
    expect(ops()).toEqual(['permissions', 'browser'])
  })

  it('rejects broader requests without a model and cancels on blur or permission revocation', async () => {
    const { panel, state, ops } = await localPanel()
    for (const bad of [{ mode: 'guide' }, { image: true }, { instruction: '不要打开浏览器' },
      { instruction: '帮我打开浏览器并访问 https://example.invalid' }, { path: 'other' }]) {
      await expect(panel.invoke('start', { ...open, ...bad })).rejects.toThrow()
    }
    expect(ops()).toEqual([])
    await panel.invoke('start', open)
    const id = state().approvalId
    panel.emit('blur')
    await expect(panel.invoke('approve', id)).rejects.toThrow()
    await panel.invoke('start', open)
    fake.access.mockResolvedValue({ accessibility: 'denied', screenRecording: 'denied' })
    await panel.invoke('approve', state().approvalId)
    expect(state()).toMatchObject({ phase: 'error', code: 'permissions' })
    expect(ops()).not.toContain('arm')
    expect(ops()).not.toContain('openBrowser')
    expect(post).not.toHaveBeenCalled()
  })
})

describe('kundive isolation and lifecycle', () => {
  it('registers nothing on other platforms', () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(registerKundive(host)).toBeUndefined()
    expect(fake.main.handle).not.toHaveBeenCalled()
  })
  it('rejects other senders, detached frames, wrong documents and disabled launches', async () => {
    const { open } = register()
    await expect(open({ ...owner.event(), senderFrame: { url: entry } })).rejects.toThrow()
    await expect(open({ ...owner.event(), sender: {} })).rejects.toThrow()
    owner.webContents.mainFrame.detached = true
    await expect(open(owner.event())).rejects.toThrow()
    owner.webContents.mainFrame.detached = false
    owner.webContents.mainFrame.url = 'https://example.invalid/'
    await expect(open(owner.event())).rejects.toThrow()
    owner.webContents.mainFrame.url = entry
    settings.agents.kun.lab.kundive.enabled = false
    await expect(open(owner.event())).rejects.toThrow()
    expect(Window.all).toHaveLength(1)
  })
  it.each<[string, number, number, number]>([
    ['compact', 440, 320, 88],
    ['voice', 410, 380, 252],
    ['drive', 380, 440, 438],
    ['expanded', 370, 460, 740],
    ['draft', 388, 424, 226],
    ['review', 388, 424, 410],
    ['progress', 388, 424, 130],
    ['result', 388, 424, 100]
  ])('centers %s at the top and follows the owner across displays', async (layout, x, width, height) => {
    const { panel } = await launch()
    await panel.invoke('layout', layout)
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: x - 1200, y: 26, width, height: Math.min(height, 710) }, false)
    owner.getBounds.mockReturnValue({ x: 0 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x, y: 26, width, height }, false)
    await panel.invoke('close')
    expect(owner.listenerCount('moved')).toBe(0)
  })

  it('rejects invalid layouts without changing the active layout and clips it to the work area', async () => {
    const { panel } = await launch()
    panel.setBounds.mockClear()
    await panel.invoke('layout', 'review')
    for (const value of ['unknown', '__proto__', 'constructor', ['draft'], { width: 999 }, null]) {
      await expect(panel.invoke('layout', value)).rejects.toThrow('kundive: unavailable')
    }
    await expect(panel.invoke('layout')).rejects.toThrow()
    await expect(panel.invoke('layout', 'result', 999)).rejects.toThrow()
    expect(panel.setBounds).toHaveBeenCalledTimes(1)
    owner.getBounds.mockReturnValue({ x: 1200 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 1200, y: 40, width: 360, height: 300 }, false)
    owner.getBounds.mockReturnValue({ x: 0 })
    owner.emit('moved')
    expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 388, y: 26, width: 424, height: 410 }, false)
  })

  it('waits for one authenticated first layout on concurrent opens and repositions on the next click', async () => {
    const { open } = register()
    const load = vi.spyOn(Window.prototype, 'loadURL').mockImplementationOnce(async function (this: Window, url) {
      this.webContents.mainFrame.url = url
    })
    try {
      const pending = Promise.all([open(owner.event()), open(owner.event())])
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
      const panel = Window.all[1]
      expect(panel.show).not.toHaveBeenCalled()
      await expect(panel.handlers.get('kundive:layout')!(owner.event(), 'compact')).rejects.toThrow()
      expect(panel.show).not.toHaveBeenCalled()
      await panel.invoke('layout', 'compact')
      await pending
      expect(panel.show).toHaveBeenCalledOnce()
      owner.getBounds.mockReturnValue({ x: 0 })
      await open(owner.event())
      expect(panel.setBounds).toHaveBeenLastCalledWith({ x: 440, y: 26, width: 320, height: 88 }, false)
      expect(load).toHaveBeenCalledOnce()
      await panel.invoke('close')
      expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'idle', visible: false })
    } finally { load.mockRestore() }
  })
  it('rejects and releases a transparent shell that never mounts, then allows retry', async () => {
    const { open } = register()
    const load = vi.spyOn(Window.prototype, 'loadURL').mockResolvedValueOnce(undefined)
    vi.useFakeTimers()
    try {
      const failed = expect(open(owner.event())).rejects.toThrow('kundive: unavailable')
      await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(10_000)
      await failed
      expect(Window.all[1].destroy).toHaveBeenCalledOnce()
      expect(Window.all[1].show).not.toHaveBeenCalled()
      await open(owner.event())
      expect(Window.all[2].show).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers(); load.mockRestore() }
  })
  it('opens once, scopes commands to the panel and never infers or observes on launch/config', async () => {
    const { panel, open } = await launch()
    await open(owner.event())
    expect(Window.all).toHaveLength(2)
    expect(panel.options).toMatchObject({ resizable: false,
      webPreferences: { preload: 'kundive.cjs', sandbox: true, contextIsolation: true, nodeIntegration: false } })
    expect(panel.webContents.getURL()).toBe('file:///fake/out/renderer/kundive.html')
    expect(panel.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    expect(panel.show).toHaveBeenCalledTimes(2)
    expect(panel.focus).toHaveBeenCalledTimes(2)
    expect(owner.webContents.send).toHaveBeenLastCalledWith('kundive:phase', { phase: 'idle', visible: true })
    expect(panel.options).toMatchObject({ x: -760, y: 26, width: 320, height: 88, transparent: true, frame: false })
    expect(fake.main.handle).toHaveBeenCalledTimes(1)
    await expect(panel.handlers.get('kundive:config')!(owner.event())).rejects.toThrow()
    await expect(panel.invoke('config', {})).rejects.toThrow()
    expect(network).not.toHaveBeenCalled()
    const config = await panel.invoke('config')
    expect(network).toHaveBeenCalledWith(lease.baseUrl + '/v1/model-connections', expect.objectContaining({
      method: 'GET', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fake-lease' })
    }))
    expect(config).toMatchObject({ revision: data.revision, canOperate: false, selection, speech: { ready: true }, models: [expect.objectContaining(selection)] })
    expect(JSON.stringify(config)).not.toMatch(/fake-secret|fake-lease/)
    expect(fake.native.request).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    await expect(panel.invoke('permissions', 'input')).rejects.toThrow()
    await expect(panel.invoke('open-settings', 'other')).rejects.toThrow()
    await panel.invoke('open-settings', 'providers')
    expect(owner.webContents.send).toHaveBeenCalledWith('kundive:settings', 'providers')
    panel.webContents.mainFrame.url += '?bad=1'
    await expect(panel.invoke('config')).rejects.toThrow()
  })
  it('does not resurrect a pending launch across lock/unlock', async () => {
    const { open } = register()
    const pending = open(owner.event())
    power('lock-screen'); power('unlock-screen')
    await expect(pending).rejects.toThrow()
    expect(Window.all).toHaveLength(1)
  })
  it.each(['lock-screen', 'suspend', 'user-did-resign-active', 'shutdown', 'before-quit', 'disabled', 'settings', 'crash'])('revokes synchronously: %s', async reason => {
    const { panel, revoke } = await launch()
    if (reason === 'disabled' || reason === 'settings') {
      const next = structuredClone(settings)
      if (reason === 'disabled') next.agents.kun.lab.kundive.enabled = false
      else next.agents.kun.speechToText.baseUrl = 'https://other.invalid'
      revoke(settings, next)
    } else if (reason === 'crash') panel.webContents.emit('render-process-gone')
    else if (reason === 'before-quit') fake.app.on.mock.calls.find(([name]) => name === reason)![1]()
    else power(reason)
    expect(fake.native.stop).toHaveBeenCalledOnce()
    expect(panel.destroy).toHaveBeenCalledOnce()
    await expect(panel.invoke('windows')).rejects.toThrow()
  })
})

describe('Windows system voice boundary', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    owner.webContents.mainFrame.url = 'file:///C:/Kun/resources/app.asar/out/renderer/index.html'
    host.entry = () => owner.webContents.getURL()
  })

  function inventory(languages: string[]) {
    fake.spawn.mockImplementationOnce((args: string[]) => {
      expect(args).toEqual(['--speech-status', 'zh'])
      const process = new Recognizer()
      setImmediate(() => {
        process.send({ supported: languages.includes('zh-CN'), locale: 'zh-CN', languages })
        process.emit('close', 0)
      })
      return process
    })
  }

  it('keeps typed use and provider setup available when no matching desktop recognizer is installed', async () => {
    inventory(['fr-FR'])
    const { panel } = await launch()
    expect(panel.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
    expect(await panel.invoke('config')).toMatchObject({
      platform: 'win32', speech: { system: false, ready: true, languages: [] }
    })
    await expect(panel.invoke('dictate', { id: 1, action: 'begin' })).rejects.toThrow()
    expect(fake.mic).not.toHaveBeenCalled()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.asr).not.toHaveBeenCalled()
    await panel.invoke('windows')
    await panel.invoke('start', task)
    expect(post).toHaveBeenCalledOnce()
  })

  it('restricts requests to installed languages and uses Windows microphone privacy without a macOS prompt', async () => {
    inventory(['en-US', 'en-GB', 'de-DE'])
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({
      platform: 'win32', speech: { system: true, languages: ['en'] }
    })
    await expect(panel.invoke('dictate', { id: 1, action: 'begin' })).rejects.toThrow()
    await expect(panel.invoke('dictate', { id: 1, action: 'begin', language: 'ja' })).rejects.toThrow()
    expect(fake.mic).not.toHaveBeenCalled()
    fake.mic.mockReturnValue('not-determined')
    await panel.invoke('dictate', { id: 1, action: 'begin', language: 'en' })
    expect(fake.ask).not.toHaveBeenCalled()
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:dictation', { id: 1, type: 'error', code: 'microphone' })
    expect(fake.spawn).toHaveBeenCalledOnce()
    fake.mic.mockReturnValue('granted')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('dictate', { id: 2, action: 'begin', language: 'en' })
    expect(fake.spawn).toHaveBeenLastCalledWith(['--dictate', 'en'])
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    child.send({ type: 'partial', text: 'find' })
    await panel.invoke('dictate', { id: 2, action: 'finish' })
    child.send({ type: 'final', text: 'find title' })
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:dictation', { id: 2, type: 'final', text: 'find title', finished: true })
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it('keeps Windows control opt-in independent of the Mac build flag', async () => {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    inventory(['zh-CN'])
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ platform: 'win32', canOperate: false, operationBlock: 'build' })
    await panel.invoke('windows')
    await panel.invoke('start', { ...task, mode: 'operate' })
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
    expect(post).not.toHaveBeenCalled()
  })

  it('distinguishes local policy from a disabled Windows binary without requesting access', async () => {
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', true)
    settings.agents.kun.sandboxMode = 'read-only'
    inventory(['zh-CN'])
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ canOperate: false, operationBlock: 'policy' })
    expect(fake.native.request).not.toHaveBeenCalled()
  })

  const desktop = { windowId: 0, desktop: true, selection, revision: 7, controls: true, image: false, mode: 'operate' }
  const notes = { app: 'Notepad', title: '草稿' }, browser = { app: 'Edge', title: '计划' }
  const result = (plan: object) => Response.json({ ok: true, text: JSON.stringify(plan) })
  const choose = (index: number) => result({ kind: 'window', index })
  const write = (text: string) => result({ kind: 'setText', text, ref: 1, message: '修改标题' })

  async function desktopPanel() {
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', true)
    inventory(['zh-CN'])
    const { panel } = await launch()
    await panel.invoke('config')
    const original = fake.native.request.getMockImplementation()!
    let generation = 0
    fake.native.request.mockImplementation(async (op: string, args?: { windowId: number }) => {
      if (op === 'windows') {
        generation += 100
        return [{ id: generation + 1, ...notes }, { id: generation + 2, app: 'Private', title: '验证码' },
          { id: generation + 3, ...browser }]
      }
      if (op === 'observe') return { token: `local-${args!.windowId}`, controls: [
        { ref: 1, label: '标题', role: 'ControlType.Edit', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'clear', 'arm', 'disarm'].includes(op)) return null
      return original(op)
    })
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    return { panel, state, calls: (operation: string) => fake.native.request.mock.calls.filter(([op]) => op === operation) }
  }

  it('routes each approved write from a new Windows list without sharing handles or another window’s controls', async () => {
    const { panel, state, calls } = await desktopPanel()
    post.mockResolvedValueOnce(choose(1)).mockResolvedValueOnce(write('周报'))
      .mockResolvedValueOnce(choose(2)).mockResolvedValueOnce(write('月报'))
      .mockResolvedValueOnce(result({ kind: 'done', message: 'unverified claim' }))
    await panel.invoke('start', { ...desktop, instruction: '把草稿标题改为周报，然后把计划标题改为月报' })
    expect(state()).toMatchObject({ phase: 'approval', desktopTarget: notes, step: 1 })
    const old = state().approvalId
    expect(calls('execute')).toHaveLength(0)
    await panel.invoke('approve', old)
    expect(state()).toMatchObject({ phase: 'approval', desktopTarget: browser, step: 2 })
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(calls('execute')).toHaveLength(1)
    await panel.invoke('approve', state().approvalId)
    expect(calls('execute')).toEqual([
      ['execute', { token: 'local-101', ref: 1, action: 'setText', text: '周报' }],
      ['execute', { token: 'local-203', ref: 1, action: 'setText', text: '月报' }]
    ])
    const inputs = post.mock.calls.map(([request]) => JSON.parse(JSON.parse(request.body).messages[1].content))
    expect(inputs[0].windows).toEqual([{ index: 1, ...notes }, { index: 2, ...browser }])
    expect(inputs[1]).toMatchObject({ target: notes, controls: [{ ref: 1 }] })
    expect(inputs[1]).not.toHaveProperty('windows')
    expect(inputs[2]).not.toHaveProperty('controls')
    expect(inputs[2].verified[0]).toContain('Notepad')
    expect(inputs[3].target).toEqual(browser)
    expect(JSON.stringify(inputs)).not.toMatch(/local-|验证码|Private/)
    expect(state()).toMatchObject({ phase: 'done', desktop: true, message: expect.stringContaining('2') })
    expect(state().message).not.toContain('unverified claim')
  })

  it('rejects mixed scope and checks the Windows policy before listing and again before executing', async () => {
    const { panel, state, calls } = await desktopPanel()
    const typed = { ...desktop, instruction: '标题改成周报' }
    for (const bad of [{ windowId: 1 }, { controls: false, image: true }, { includePrevious: true }, { desktop: undefined }]) {
      await expect(panel.invoke('start', { ...typed, ...bad })).rejects.toThrow()
    }
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', false)
    await panel.invoke('start', typed)
    expect(state().code).toBe('scope')
    expect(calls('windows')).toHaveLength(0)
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', true)
    post.mockResolvedValueOnce(choose(1)).mockResolvedValueOnce(write('周报'))
    await panel.invoke('start', typed)
    fake.access.mockResolvedValue({ accessibility: 'denied', screenRecording: 'granted' })
    await panel.invoke('approve', state().approvalId)
    expect(state().code).toBe('permissions')
    expect(calls('arm')).toHaveLength(0)
    expect(calls('execute')).toHaveLength(0)
  })

  it('drops a late selector response when the panel loses focus', async () => {
    const { panel, state, calls } = await desktopPanel()
    let finish!: (response: Response) => void
    post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = panel.invoke('start', { ...desktop, mode: 'guide', instruction: '查找草稿' })
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    panel.emit('blur')
    expect(post.mock.calls[0][0].signal.aborted).toBe(true)
    finish(choose(1))
    await pending
    expect(state().phase).toBe('stopped')
    expect(calls('observe')).toHaveLength(0)
  })

  it('waits for final speech, drops the old approval on an app correction and requires manual resume after takeover', async () => {
    const { panel, state, calls } = await desktopPanel()
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('drive-start', { ...desktop, language: 'zh' })
    child.send({ type: 'authorized' })
    child.send({ type: 'ready' })
    const say = (segment: number, text: string) => {
      child.send({ type: 'speaking', segment })
      child.send({ type: 'segment', segment, text })
    }
    child.send({ type: 'speaking', segment: 1 })
    child.send({ type: 'partial', segment: 1, text: '把草稿标题改成周报' })
    child.send({ type: 'partial', segment: 1, text: '把草稿标题改成周报。' })
    await new Promise(resolve => setImmediate(resolve))
    expect(calls('windows')).toHaveLength(0)
    post.mockResolvedValueOnce(choose(1)).mockResolvedValueOnce(write('周报'))
    child.send({ type: 'segment', segment: 1, text: '把草稿标题改成周报。' })
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    post.mockResolvedValueOnce(choose(2)).mockResolvedValueOnce(write('月报'))
    say(2, '不对，把计划标题改成月报')
    await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'approval', desktopTarget: browser }))
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    const interrupted = state().approvalId
    fake.nativeEvent('takeover')
    say(3, '继续')
    expect(state()).toMatchObject({ phase: 'paused', code: 'takeover' })
    expect(calls('windows')).toHaveLength(2)
    post.mockResolvedValueOnce(choose(2)).mockResolvedValueOnce(write('月报'))
    await panel.invoke('resume')
    expect(state().phase).toBe('approval')
    await expect(panel.invoke('approve', interrupted)).rejects.toThrow()
    say(4, '立即停止')
    expect(state().phase).toBe('stopped')
    expect(calls('execute')).toHaveLength(0)
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('reuses the Drive interruption and manual-approval path with UIA on an accepted Windows build', async () => {
    vi.stubGlobal('__KUNDIVE_WINDOWS_ACCEPTED__', true)
    inventory(['zh-CN', 'en-GB'])
    const { panel } = await launch()
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    expect(await panel.invoke('config')).toMatchObject({ canOperate: true, speech: { system: true, languages: ['en', 'zh'] } })
    const original = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'bound', controls: [
        { ref: 1, label: '标题', role: 'ControlType.Edit', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'clear', 'arm', 'disarm'].includes(op)) return null
      return original(op)
    })
    await panel.invoke('windows')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    await panel.invoke('drive-start', {
      windowId: 1, selection, revision: 7, mode: 'operate', controls: true, image: false, language: 'zh'
    })
    expect(fake.spawn).toHaveBeenLastCalledWith(['--drive', 'zh'])
    child.send({ type: 'authorized' })
    child.send({ type: 'ready' })
    const proposal = (text: string) => Response.json({ ok: true, text: JSON.stringify({
      kind: 'setText', text, ref: 1, message: '编辑标题'
    }) })
    post.mockResolvedValueOnce(proposal('周报')).mockResolvedValueOnce(proposal('月报'))
    child.send({ type: 'speaking', segment: 1 })
    child.send({ type: 'partial', segment: 1, text: '把标题改成周报' })
    child.send({ type: 'partial', segment: 1, text: '把标题改成周报。' })
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    child.send({ type: 'segment', segment: 1, text: '把标题改成周报。' })
    child.send({ type: 'speaking', segment: 2 })
    expect(state().phase).toBe('paused')
    child.send({ type: 'segment', segment: 2, text: '改成月报' })
    await vi.waitFor(() => expect(state().action?.text).toBe('月报'))
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    await panel.invoke('approve', state().approvalId)
    expect(fake.native.request.mock.calls.filter(([op]) => op === 'execute')).toEqual([
      ['execute', { token: 'bound', ref: 1, action: 'setText', text: '月报' }]
    ])
    expect(state().phase).toBe('listening')
    child.send({ type: 'speaking', segment: 3 })
    child.send({ type: 'segment', segment: 3, text: '停止' })
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(fake.ask).not.toHaveBeenCalled()
    expect(fake.asr).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledTimes(3)
  })
})
