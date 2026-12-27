import { describe, expect, it, vi } from 'vitest'
import type { KundiveState } from '../../shared/kundive'
import { Recognizer, data, fake, launch, owner, post, power, selection, task } from './integration.test-support'

describe('continuous voice Drive', () => {
  const destination = { windowId: 1, selection, revision: 7, mode: 'operate', image: false, controls: true }
  const command = (text: string) => Response.json({ ok: true, text: JSON.stringify({
    kind: 'setText', ref: 1, text, message: '修改标题'
  }) })
  const read = (n: number) => JSON.parse(JSON.parse(post.mock.calls[n][0].body).messages[1].content)
  const writes = () => fake.native.request.mock.calls.filter(([op]) => op === 'execute')
  async function openDrive(mode = 'operate', desktop = false, rememberFrames = false, asrSpeak?: boolean,
    options: { keepListening?: true; wakeWord?: true } = {}) {
    if (rememberFrames) Object.assign(data.providers[0], { modelCapabilities: { writer: {
      id: 'writer', inputModalities: ['text', 'image'], outputModalities: ['text'], supportsToolCalling: false, messageParts: ['text', 'image_url']
    } } })
    if (mode === 'operate') vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    const { panel } = await launch()
    await panel.invoke('config')
    if (!desktop) await panel.invoke('windows')
    const original = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: 'current-target', ...(rememberFrames && { image: 'fake-private-jpeg' }), controls: [
        { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] }
      ] }
      if (op === 'execute') return { verified: true }
      if (['mark', 'clear', 'arm', 'disarm'].includes(op)) return null
      return original(op)
    })
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    const state = (): KundiveState => panel.webContents.send.mock.calls.filter(([name]) => name === 'kundive:state').at(-1)![1]
    await panel.invoke('drive-start', { ...destination, mode, ...options, ...(desktop && { desktop, windowId: 0 }),
      ...(rememberFrames && { rememberFrames, image: true }),
      ...(asrSpeak !== undefined && { language: 'zh', asrLive: { microphone: true, speak: asrSpeak } }) })
    expect(state()).toMatchObject({ phase: 'listening', drive: { ready: false } })
    expect(fake.spawn).toHaveBeenCalledExactlyOnceWith(['--drive', 'zh'])
    child.send({ type: 'authorized' })
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    expect(state()).toMatchObject({ phase: 'listening', drive: { ready: true } })
    const speak = (segment: number) => child.send({ type: 'speaking', segment })
    const partial = (segment: number, text: string) => child.send({ type: 'partial', segment, text })
    const finish = (segment: number, text: string) => child.send({ type: 'segment', segment, text })
    const say = (id: number, text: string) => { speak(id); finish(id, text) }
    return { panel, child, state, speak, partial, finish, say }
  }

  const result = (plan: object) => Response.json({ ok: true, text: JSON.stringify(plan) })
  const calls = (name: string) => fake.native.request.mock.calls.filter(([op]) => op === name)

  it('gates local commands, partial reads and resume, but never requires a wake word to stop', async () => {
    const { panel, say, speak, partial, finish, state } = await openDrive('guide', false, false, false, { wakeWord: true })
    speak(1)
    partial(1, '把标题改成周报，')
    partial(1, '把标题改成周报，然后')
    finish(1, '把标题改成周报')
    say(2, '画一个圆')
    expect(calls('observe')).toHaveLength(0)
    expect(fake.overlay.show).not.toHaveBeenCalled()
    say(3, '小鲲，画一个圆')
    expect(fake.overlay.show).toHaveBeenCalledWith({ shape: 'circle' })
    expect(post).not.toHaveBeenCalled()
    say(4, '暂停')
    say(5, '继续')
    expect(state().phase).toBe('paused')
    say(6, 'KunDive, resume')
    say(7, '小鲲，你看到什么？')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('你看到什么？')
    expect(state().drive).toMatchObject({ wakeWord: true, latency: { samples: 1, meanMs: expect.any(Number) } })
    say(8, '停止')
    expect(state().phase).toBe('stopped')
    await panel.invoke('stop')
  })

  it('recognizes common asides before planning and accepts an explicitly addressed request', async () => {
    const { say, state, panel } = await openDrive('guide')
    say(1, '大家好，今天开会')
    say(2, '感谢观看')
    say(3, '嗯')
    expect(calls('observe')).toHaveLength(0)
    say(4, '小鲲，大家好这三个字在哪里？')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('大家好这三个字在哪里？')
    await panel.invoke('stop')
  })

  it('keeps an opted-in pinned ASR call live after blur and stops it with the owned key', async () => {
    const { panel, child, state, say } = await openDrive('guide', false, false, false, { keepListening: true })
    const [key, emergency] = fake.shortcut.register.mock.calls[0]
    expect(key).toBe('CommandOrControl+Shift+F8')
    panel.isFocused = () => false
    panel.emit('blur')
    say(1, '屏幕上有什么？')
    await vi.waitFor(() => expect(state()).toMatchObject({ keepListening: true, message: 'Found' }))
    expect(child.kill).not.toHaveBeenCalled()
    emergency()
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(fake.shortcut.unregister).toHaveBeenCalledExactlyOnceWith(key)
    emergency()
    expect(fake.shortcut.unregister).toHaveBeenCalledOnce()
  })

  it('retires an existing proposal on blur, even with background consent', async () => {
    const { panel, say, state } = await openDrive('operate', false, false, false, { keepListening: true })
    post.mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const approval = state().approvalId
    panel.isFocused = () => false
    panel.emit('blur')
    expect(state()).toMatchObject({ phase: 'paused', keepListening: true })
    await expect(panel.invoke('approve', approval)).rejects.toThrow()
    panel.isFocused = () => true
    panel.emit('focus')
    await expect(panel.invoke('approve', approval)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    panel.emit('minimize')
    expect(state().phase).toBe('stopped')
    expect(fake.shortcut.unregister).toHaveBeenCalledOnce()
  })

  it('refuses an occupied shortcut before speech startup and never unregisters another owner', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    fake.shortcut.isRegistered.mockReturnValue(true)
    await expect(panel.invoke('drive-start', { ...destination, mode: 'guide', keepListening: true })).rejects.toThrow()
    expect(panel.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ phase: 'error', code: 'shortcut' })
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(fake.shortcut.unregister).not.toHaveBeenCalled()
    expect(fake.shortcut.register).not.toHaveBeenCalled()
  })

  describe('ASR Live without a realtime account', () => {
    it('requires a fresh single-window grant before opening the microphone', async () => {
      const { panel } = await launch()
      await panel.invoke('config')
      await panel.invoke('windows')
      const grant = { ...destination, mode: 'guide', language: 'zh', asrLive: { microphone: true, speak: true } }
      for (const invalid of [
        { asrLive: { microphone: false, speak: true } }, { asrLive: { ...grant.asrLive, previous: 'injected' } },
        { language: undefined }, { desktop: true, windowId: 0 }, { image: true, rememberFrames: true },
        { mode: 'rehearse', image: true, controls: false }
      ]) await expect(panel.invoke('drive-start', { ...grant, ...invalid })).rejects.toThrow()
      expect(fake.spawn).not.toHaveBeenCalled()
      expect(calls('observe')).toHaveLength(0)
      expect(post).not.toHaveBeenCalled()
    })

    it('speaks only a confirmed answer, interrupts on onset, and ignores echo and late speaker events', async () => {
      const { state, panel, speak, partial, finish, say, child } = await openDrive('guide', false, false, true)
      const first = new Recognizer(), second = new Recognizer()
      fake.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second)
      post.mockResolvedValueOnce(result({ kind: 'done', message: '标题在这里。' }))
        .mockResolvedValueOnce(result({ kind: 'done', message: '第二行。' }))
      expect(state()).toMatchObject({ live: true, asrLive: 'idle' })
      speak(1)
      partial(1, '标题在哪里')
      partial(1, '标题在哪里。')
      await vi.waitFor(() => expect(state().message).toBe('标题在这里。'))
      expect(fake.spawn).toHaveBeenCalledOnce()
      finish(1, '标题在哪里')
      expect(fake.spawn).toHaveBeenLastCalledWith(['--speak', 'zh'])
      expect(first.input).toBe('标题在这里。\n')
      expect(state().asrLive).toBe('playing')
      speak(2)
      expect(first.kill).toHaveBeenCalledOnce()
      expect(state().asrLive).toBe('idle')
      partial(2, '标题在这里')
      partial(2, '标题在这里。')
      finish(2, '标题在这里')
      expect(post).toHaveBeenCalledOnce()
      expect(read(0).previousTurn).toBeUndefined()
      say(3, '具体在哪行')
      await vi.waitFor(() => expect(state().asrLive).toBe('playing'))
      expect(read(1)).toMatchObject({ instruction: '具体在哪行', previousTurn: { instruction: '标题在哪里', reply: '标题在这里。' } })
      expect(JSON.stringify(post.mock.calls)).not.toMatch(/audioBase64|fake-secret|current-target/)
      first.emit('close', 1)
      expect(state().asrLive).toBe('playing')
      await panel.invoke('drive-pause')
      expect(second.kill).toHaveBeenCalledOnce()
      expect(state()).toMatchObject({ asrLive: 'idle', phase: 'listening', drive: { ready: true } })
      expect(child.kill).not.toHaveBeenCalled()
      expect(fake.spawn).toHaveBeenCalledTimes(3)
      expect(fake.asr).not.toHaveBeenCalled()
      await panel.invoke('stop')
    })

    it('keeps an overlapping short answer to a spoken choice, but drops a repeated question', async () => {
      const { panel, say, state } = await openDrive('guide', false, false, true)
      const question = '你想用周报还是月报？'
      fake.spawn.mockReturnValueOnce(new Recognizer()).mockReturnValueOnce(new Recognizer())
      post.mockResolvedValueOnce(result({ kind: 'ask', message: question }))
      say(1, '请选择报表')
      await vi.waitFor(() => expect(state().asrLive).toBe('playing'))
      say(2, question)
      expect(post).toHaveBeenCalledOnce()
      say(3, '月报。')
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
      expect(read(1)).toMatchObject({ instruction: '月报。', clarification: { question, instruction: '请选择报表' } })
      await panel.invoke('stop')
    })

    it('restores only the selected task’s last exchange, even in captions-only mode', async () => {
      const { panel, say, state } = await openDrive('guide', false, false, false)
      const first = '第一行的日期是什么', second = '解释右下角的按钮'
      post.mockResolvedValueOnce(result({ kind: 'done', message: '十二月一日。' }))
        .mockResolvedValueOnce(result({ kind: 'done', message: '它是预览按钮。' }))
      say(1, first)
      await vi.waitFor(() => expect(state().message).toBe('十二月一日。'))
      say(2, `新任务，${second}`)
      await vi.waitFor(() => expect(state().message).toBe('它是预览按钮。'))
      expect(read(1).previousTurn).toBeUndefined()
      say(3, '切回上一个任务')
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3))
      expect(read(2)).toMatchObject({ instruction: first, previousTurn: { instruction: first, reply: '十二月一日。' } })
      expect(JSON.stringify(read(2))).not.toContain('按钮')
      await panel.invoke('stop')
    })

    it('ends recognition and playback on blur instead of resuming the grant', async () => {
      const { state, panel, child, say } = await openDrive('guide', false, false, true)
      const speaker = new Recognizer()
      fake.spawn.mockReturnValueOnce(speaker)
      say(1, '请说明这个窗口')
      await vi.waitFor(() => expect(state().asrLive).toBe('playing'))
      panel.emit('blur')
      expect(child.kill).toHaveBeenCalledOnce()
      expect(speaker.kill).toHaveBeenCalledOnce()
      speaker.emit('close', 0)
      expect(state().phase).toBe('stopped')
      expect(state().drive).toBeUndefined()
      expect(state().asrLive).toBeUndefined()
      await expect(panel.invoke('resume')).rejects.toThrow()
    })

    it('retains captions after a local speech failure without retrying or switching providers', async () => {
      const { panel, say, state } = await openDrive('guide', false, false, true)
      const speaker = new Recognizer()
      fake.spawn.mockReturnValueOnce(speaker)
      say(1, '这个窗口是什么')
      await vi.waitFor(() => expect(state().asrLive).toBe('playing'))
      speaker.emit('error', new Error('unavailable'))
      expect(state()).toMatchObject({ asrLive: 'unavailable', message: 'Found' })
      say(2, '还有什么')
      await vi.waitFor(() => expect(state()).toMatchObject({ asrLive: 'unavailable', message: 'Found', drive: { revision: 2 } }))
      expect(fake.spawn).toHaveBeenCalledTimes(2)
      expect(fake.asr).not.toHaveBeenCalled()
      await panel.invoke('stop')
    })

    it('keeps approvals single-use, excludes chat history and supports captions-only control', async () => {
      const { panel, say, state } = await openDrive('operate', false, false, false)
      post.mockResolvedValueOnce(command('周报'))
      say(1, '把标题改成周报')
      await vi.waitFor(() => expect(state().phase).toBe('approval'))
      const id = state().approvalId
      expect(writes()).toHaveLength(0)
      await panel.invoke('approve', id)
      await expect(panel.invoke('approve', id)).rejects.toThrow()
      expect(writes()).toHaveLength(1)
      expect(state()).toMatchObject({ live: true, asrLive: 'captions', verifiedCount: 1 })
      say(2, '现在是什么')
      await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3))
      expect(read(2).previousTurn).toBeUndefined()
      expect(fake.spawn).toHaveBeenCalledOnce()
      await panel.invoke('stop')
    })
  })

  it.each(['finish', 'interrupt', 'in flight'])('keeps an act script bound to final speech and each approval: %s', async scenario => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    const original = fake.native.request.getMockImplementation()!
    let release!: () => void
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'observe') return { token: `local-${calls('observe').length}`, controls: [
        { ref: 1, label: '标题', role: 'AXTextField', enabled: true, actions: ['setText'] },
        { ref: 2, label: '预览', role: 'AXCheckBox', enabled: true, actions: ['press'], toggle: false }
      ] }
      if (op === 'execute' && scenario === 'in flight') await new Promise<void>(resolve => { release = resolve })
      return original(op)
    })
    post.mockResolvedValueOnce(result({ kind: 'act', steps: [
      { kind: 'setText', ref: 1, text: '周报', message: '修改标题' },
      { kind: 'press', ref: 2, desired: true, message: '开启预览' }
    ] })).mockResolvedValueOnce(command('月报'))
    const instruction = '把标题改成周报并开启预览'
    speak(1)
    partial(1, instruction)
    partial(1, instruction + '。')
    await vi.waitFor(() => expect(state().script).toEqual({ position: 1, total: 2 }))
    const first = state().approvalId
    await expect(panel.invoke('approve', first)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    finish(1, instruction)
    const approved = panel.invoke('approve', first)
    if (scenario === 'in flight') {
      await vi.waitFor(() => expect(writes()).toHaveLength(1))
      say(2, '不对，把标题改成月报')
      expect(state().phase).toBe('executing')
      release()
    }
    await approved
    if (scenario !== 'in flight') {
      expect(state()).toMatchObject({ phase: 'approval', script: { position: 2, total: 2 }, action: { desired: true } })
      expect(post).toHaveBeenCalledOnce()
      const second = state().approvalId
      await expect(panel.invoke('approve', first)).rejects.toThrow()
      if (scenario === 'finish') {
        await panel.invoke('approve', second)
        expect(state()).toMatchObject({ phase: 'listening', verifiedCount: 2, drive: { ready: true } })
        expect(writes()).toEqual([
          ['execute', { token: 'local-1', ref: 1, action: 'setText', text: '周报' }],
          ['execute', { token: 'local-2', ref: 2, action: 'press' }]
        ])
        expect(post).toHaveBeenCalledOnce()
        await panel.invoke('stop')
        return
      }
      speak(2)
      await expect(panel.invoke('approve', second)).rejects.toThrow()
      finish(2, '不对，把标题改成月报')
    }
    await vi.waitFor(() => expect(state().action?.text).toBe('月报'))
    expect(state().script).toBeUndefined()
    expect(read(1).verified).toEqual(['[1] setText 标题'])
    expect(calls('mark').some(([, data]) => data.ref === 2)).toBe(scenario === 'interrupt')
    expect(writes()).toHaveLength(1)
    await panel.invoke('stop')
  })

  it('can point before an unpunctuated sentence ends, then re-observes under the original grant', async () => {
    const { panel, state, speak, partial, finish } = await openDrive()
    post.mockResolvedValueOnce(result({ kind: 'point', ref: 1, message: '这里是标题' })).mockResolvedValueOnce(command('周报'))
    speak(1)
    partial(1, '帮我找一下当前页面的标题')
    partial(1, '帮我找一下当前页面的标题位置')
    await vi.waitFor(() => expect(calls('mark')).toHaveLength(1))
    expect(read(0).mode).toBe('guide')
    expect(state()).toMatchObject({ drive: { speaking: true, tentative: true } })
    partial(1, '帮我找一下当前页面的标题位置再改成')
    expect(post).toHaveBeenCalledOnce()
    finish(1, '帮我找一下当前页面的标题位置再改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).mode).toBe('operate')
    expect(calls('observe')).toHaveLength(2)
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('remembers an appended task, answers a recap locally and never resurrects the prior grant', async () => {
    const { panel, state, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('周报'))
      .mockResolvedValueOnce(result({ kind: 'ask', message: '哪一页？' })).mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    say(2, '另外检查日期')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    expect(read(1).instruction).toBe('把标题改成周报\n另外检查日期')
    say(3, '新任务：检查目录')
    await vi.waitFor(() => expect(state().awaitingAnswer).toBe(true))
    expect(read(2).instruction).toBe('检查目录')
    say(4, '刚才做了什么？')
    expect(state().message).toContain('把标题改成周报')
    expect(state().message).toContain('哪一页')
    expect(post).toHaveBeenCalledTimes(3)
    say(5, '切回上一个任务')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(3).instruction).toBe(read(1).instruction)
    expect(read(3).clarification).toBeUndefined()
    expect(state().approvalId).not.toBe(old)
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('previews a long spoken addition without writing or dropping the original request', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(result({ kind: 'point', ref: 1, message: '这里' }))
      .mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    speak(2)
    partial(2, '另外检查页面上方的日期')
    partial(2, '另外检查页面上方的日期格式')
    await vi.waitFor(() => expect(state().message).toBe('这里'))
    expect(read(1).mode).toBe('guide')
    expect(state().drive).toMatchObject({ tentative: true, speaking: true })
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    finish(2, '另外检查页面上方的日期格式')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(2).instruction).toBe('把标题改成周报\n另外检查页面上方的日期格式')
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('continues a paused task after a local recap, but never reuses the previous approval', async () => {
    const { panel, state, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    say(2, '刚才做了什么')
    expect(state().message).toContain('把标题改成周报')
    expect(state().approvalId).toBeUndefined()
    expect(post).toHaveBeenCalledOnce()
    say(3, '继续')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(calls('observe')).toHaveLength(2)
    expect(read(1).instruction).toBe('把标题改成周报')
    expect(state().approvalId).not.toBe(old)
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('retains a clarification through a local aside and restores only the user’s words after switching', async () => {
    const { panel, state, say } = await openDrive()
    const question = '新标题是什么？'
    post.mockResolvedValueOnce(result({ kind: 'ask', message: question })).mockResolvedValueOnce(command('季报'))
      .mockResolvedValueOnce(result({ kind: 'done', message: 'OK' })).mockResolvedValueOnce(command('季报'))
    say(1, '修改文档标题')
    await vi.waitFor(() => expect(state().awaitingAnswer).toBe(true))
    say(2, '屏幕标注：先看这里')
    say(3, '季报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).clarification).toEqual({ instruction: '修改文档标题', question })
    say(4, '新任务：查看目录')
    await vi.waitFor(() => expect(state().verifiedCount).toBe(0))
    say(5, '切回上一个任务')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(3).instruction).toBe('修改文档标题\n季报')
    expect(JSON.stringify(read(3))).not.toMatch(/新标题是什么|先看这里/)
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('discards an unfinished write and its context before an explicit new task, even with overlapping speech', async () => {
    const { panel, say, speak, finish, state } = await openDrive('guide', false, false, false, { wakeWord: true })
    say(1, '小鲲，第一行是什么')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    say(2, '小鲲，把标题改成')
    say(3, '小鲲，新任务，解释预览按钮')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(read(1).instruction).toBe('解释预览按钮')
    expect(read(1).previousTurn).toBeUndefined()
    speak(4); speak(5)
    finish(4, '小鲲，把标题改成')
    finish(5, '小鲲，新任务，解释目录')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    expect(read(2).instruction).toBe('解释目录')
    expect(read(2).previousTurn).toBeUndefined()
    say(6, '小鲲，切回上一个任务')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(4))
    expect(read(3).instruction).toBe('解释预览按钮')
    await panel.invoke('stop')
  })

  it('does not turn a new task into the literal of an interrupted proposal', async () => {
    const { panel, say, state } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(result({ kind: 'done', message: 'OK' }))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    say(2, '把标题改成')
    say(3, '新任务')
    say(4, '解释预览按钮')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(read(1).instruction).toBe('解释预览按钮')
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('keeps a bounded, ordered clarification history separate from the latest user literal', async () => {
    const { panel, say, state } = await openDrive('guide', false, false, false)
    const questions = ['周报还是月报？', '哪一年？', '哪个月？', '哪天？', '什么时间？', '在哪里？']
    const answers = ['月报', '去年', '二月', '三号', '上午', '首页']
    for (const question of questions) post.mockResolvedValueOnce(result({ kind: 'ask', message: question }))
    say(1, '帮我查报表')
    for (const [i, answer] of answers.entries()) {
      await vi.waitFor(() => expect(state().message).toBe(questions[i]))
      say(i + 2, answer)
    }
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(2)).toMatchObject({ instruction: '去年', clarification: { instruction: '帮我查报表',
      question: questions[1], history: [{ question: questions[0], answer: '月报' }] } })
    expect(read(6).clarification.history).toEqual(answers.slice(1, 5).map((answer, i) => ({ answer, question: questions[i + 1] })))
    say(8, '新任务，解释图标')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(8))
    expect(read(7).clarification).toBeUndefined()
    expect(JSON.stringify(read(7))).not.toContain('月报')
    await panel.invoke('stop')
  })

  it.each(['打开', '打开。', '关闭', 'Open.'])('submits the complete option %s without swallowing the next instruction', async answer => {
    const { panel, say, state } = await openDrive('guide', false, false, false)
    const question = answer === 'Open.' ? 'Open or close?' : '预览要打开还是关闭？'
    post.mockResolvedValueOnce(result({ kind: 'ask', message: question }))
    say(1, '设置预览')
    await vi.waitFor(() => expect(state().awaitingAnswer).toBe(true))
    say(2, answer)
    expect(state().drive?.partial).toBe('')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(1)).toMatchObject({ instruction: answer, clarification: { question } })
    say(3, '解释页面上的图标')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    expect(read(2).instruction).toBe('解释页面上的图标')
    await panel.invoke('stop')
  })

  it('keeps overlapping local commands out of pending literals and live observations', async () => {
    const { panel, speak, say, finish } = await openDrive('guide')
    say(1, '把标题改成')
    say(2, '屏幕标注：不要上传')
    speak(3)
    speak(4)
    finish(3, '回看三分钟前的截图')
    finish(4, '刚才做了什么')
    expect(calls('observe')).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
    await panel.invoke('stop')
  })

  it('keeps a caption local and clears it upon interruption without losing the current task', async () => {
    const { panel, state, say, speak, partial, finish } = await openDrive('guide')
    say(1, '查找顶部栏')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    speak(2)
    partial(2, '屏幕标注：这里')
    partial(2, '屏幕标注：这里，稍后')
    finish(2, '屏幕标注：这里，稍后')
    expect(fake.overlay.show).toHaveBeenCalledWith({ shape: 'text', text: '这里，稍后' })
    expect(state().drive?.instruction).toBe('查找顶部栏')
    fake.overlay.clear.mockClear()
    speak(3)
    expect(fake.overlay.clear).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledOnce()
    await panel.invoke('stop')
  })

  it.each(['verified', 'unknown', 'stop'])('holds a new utterance at native write receipt: %s', async result => {
    const { state, say, panel } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    const original = fake.native.request.getMockImplementation()!
    let release!: () => void
    fake.native.request.mockImplementation((op: string) => op !== 'execute' ? original(op)
      : new Promise(resolve => { release = () => resolve({ verified: result === 'verified' }) }))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const approved = panel.invoke('approve', state().approvalId)
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    say(2, result === 'stop' ? '停止' : '不对，改成月报')
    expect(post).toHaveBeenCalledOnce()
    expect(state().phase).toBe(result === 'stop' ? 'stopped' : 'executing')
    release()
    await approved
    if (result === 'verified') {
      await vi.waitFor(() => expect(state().action?.text).toBe('月报'))
      expect(read(1)).toMatchObject({ instruction: '把标题改成月报', verified: ['[1] setText 标题'] })
      expect(post).toHaveBeenCalledTimes(2)
    } else {
      expect(state().code).toBe('unverified')
      expect(post).toHaveBeenCalledOnce()
    }
    expect(writes()).toHaveLength(1)
    await panel.invoke('stop')
  })

  it('reserves invalid, overlong and task-prefixed captions before speculative or final planning', async () => {
    const { panel, say, speak, partial, finish, state } = await openDrive('operate', false, true)
    const caption = '示'.repeat(160)
    say(1, `新任务，屏幕标注：${caption}`)
    expect(fake.overlay.show).toHaveBeenCalledExactlyOnceWith({ shape: 'text', text: caption })
    const invalid = [`屏幕标注：${caption}例`, '新任务，屏幕标注：', '屏幕标注：a\u202Eb', '屏幕标注：a\nb',
      `Screen caption: ${caption}X`, 'New task, annotate screen:', `新任务、屏幕标注：${caption}例`]
    for (const [i, text] of invalid.entries()) {
      speak(i + 2)
      partial(i + 2, text)
      partial(i + 2, text + ', then')
      finish(i + 2, text)
      expect(state().message).toContain('160')
    }
    expect(fake.overlay.show).toHaveBeenCalledOnce()
    expect(calls('observe')).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('never plans a write or a current observation for malformed or unavailable history, even in Operate', async () => {
    const { panel, speak, partial, finish, state } = await openDrive()
    const requests = ['回看十五秒前的截图，把标题改成月报', '新任务，回看15秒前的截图', '回看刚才的截图',
      '看看几分钟前的画面', '回看半小时前的截图', 'Review the screen fifteen seconds ago', 'look back at the screen from earlier']
    for (const [i, text] of requests.entries()) {
      speak(i + 1)
      partial(i + 1, text)
      partial(i + 1, text + ', then click')
      finish(i + 1, text)
      expect(state()).toMatchObject({ phase: 'listening', step: 0, message: expect.any(String) })
    }
    expect(calls('observe')).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('keeps a mixed history/write request in the read-only channel even with saved frames and write access', async () => {
    vi.useFakeTimers()
    try {
      const { panel, child, speak, partial, finish, say, state } = await openDrive('operate', false, true)
      for (let i = 0; i < 10; i++) {
        child.send({ type: 'level', level: .1 })
        await vi.advanceTimersByTimeAsync(3000)
      }
      expect(state().drive?.frameCount).toBe(2)
      speak(1)
      partial(1, '看看一百二十五秒之前')
      partial(1, '看看一百二十五秒之前的')
      await vi.advanceTimersByTimeAsync(1)
      finish(1, '看看一百二十五秒之前的截图')
      expect(post).not.toHaveBeenCalled()
      post.mockResolvedValueOnce(result({ kind: 'done', message: '旧标题' }))
      say(2, '新任务；回看十五秒前的截图，把标题改成月报')
      await vi.advanceTimersByTimeAsync(1)
      expect(post).toHaveBeenCalledOnce()
      expect(read(0)).toEqual({ instruction: '回看十五秒前的截图，把标题改成月报', ageSeconds: 15 })
      expect(calls('observe')).toHaveLength(2)
      expect(state()).toMatchObject({ phase: 'listening', message: '约 15 秒前 · 旧标题' })
      expect(state().approvalId).toBeUndefined()
      expect(writes()).toHaveLength(0)
      await panel.invoke('stop')
    } finally { vi.useRealTimers() }
  })

  it('never sends history requests to the normal planner or substitutes a current screen', async () => {
    const { panel, say, state } = await openDrive('guide')
    say(1, '回看两分钟前的截图')
    expect(state().message).toContain('没有可回看')
    expect(calls('observe')).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
    await panel.invoke('stop')
  })

  it.each([true, false])('delivers a reviewed frame once, without replacing the active ASR task (speech: %s)', async speakReplies => {
    vi.useFakeTimers()
    try {
      const { panel, say, state, child } = await openDrive('guide', false, true, speakReplies)
      const speaker = new Recognizer()
      fake.spawn.mockReturnValueOnce(speaker)
      const tick = async () => {
        child.send({ type: 'level', level: .1 })
        await vi.advanceTimersByTimeAsync(3000)
      }
      for (let i = 0; i < 10; i++) await tick()
      post.mockResolvedValueOnce(result({ kind: 'done', message: '标题是月报。' }))
      say(1, speakReplies ? '新任务，回看15秒前的截图' : '回看十五秒前的截图')
      await vi.advanceTimersByTimeAsync(1)
      expect(read(0)).toEqual({ instruction: speakReplies ? '回看15秒前的截图' : '回看十五秒前的截图', ageSeconds: 15 })
      expect(state()).toMatchObject({ phase: 'listening', step: 0, message: '约 15 秒前 · 标题是月报。',
        asrLive: speakReplies ? 'playing' : 'captions', drive: { instruction: '', latency: { samples: 1 } } })
      expect(speaker.input).toBe(speakReplies ? '标题是月报。\n' : '')
      for (let i = 0; i < 5; i++) await tick()
      expect(state().asrLive).toBe(speakReplies ? 'playing' : 'captions')
      say(2, '刚才做了什么')
      expect(speaker.kill).toHaveBeenCalledTimes(speakReplies ? 1 : 0)
      expect(fake.spawn).toHaveBeenCalledTimes(speakReplies ? 2 : 1)
      expect(state().message).toContain('没有更早的任务')
      expect(post).toHaveBeenCalledOnce()
      expect(writes()).toHaveLength(0)
      await panel.invoke('stop')
    } finally { vi.useRealTimers() }
  })

  it.each([undefined, false, true])('uses opt-in idle samples and cancels a stale history answer (ASR speak: %s)', async speakReplies => {
    vi.useFakeTimers()
    try {
      const { panel, say, state, child, speak } = await openDrive('guide', false, true, speakReplies)
      const tick = async () => {
        child.send({ type: 'level', level: .1 })
        await vi.advanceTimersByTimeAsync(3000)
      }
      for (let i = 0; i < 25; i++) await tick()
      expect(state().drive?.frameCount).toBe(5)
      expect(post).not.toHaveBeenCalled()
      let done!: (response: Response) => void
      post.mockImplementationOnce(() => new Promise<Response>(resolve => { done = resolve }))
      say(1, '回看一分钟前的截图')
      await vi.advanceTimersByTimeAsync(1)
      expect(read(0)).toEqual({ instruction: '回看一分钟前的截图', ageSeconds: 60 })
      expect(JSON.parse(post.mock.calls[0][0].body).image.data).toBe('fake-private-jpeg')
      speak(2)
      expect(post.mock.calls[0][0].signal.aborted).toBe(true)
      done(result({ kind: 'done', message: 'too late' }))
      await panel.invoke('drive-pause')
      for (let i = 0; i < 6; i++) await tick()
      expect(calls('observe')).toHaveLength(5)
      expect(JSON.stringify(panel.webContents.send.mock.calls)).not.toMatch(/fake-private-jpeg|too late/)
      expect(fake.spawn).toHaveBeenCalledOnce()
      await panel.invoke('stop')
    } finally { vi.useRealTimers() }
  })

  it('blocks actual operation before recording when a packaged macOS helper is read-only', async () => {
    vi.stubGlobal('__KUNDIVE_M3_ACCEPTED__', true)
    fake.native.canOperate.mockResolvedValue(false)
    const { panel } = await launch()
    expect(await panel.invoke('config')).toMatchObject({ canOperate: false, operationBlock: 'helper' })
    await panel.invoke('windows')
    await panel.invoke('drive-start', destination)
    expect(panel.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ phase: 'error', code: 'scope' })
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(calls('observe')).toHaveLength(0)
  })

  it('waits through first-use permission sheets but never starts Drive in the background', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const child = new Recognizer()
    fake.spawn.mockReturnValueOnce(child)
    fake.mic.mockReturnValue('not-determined')
    let grant!: (ok: boolean) => void
    fake.ask.mockReturnValueOnce(new Promise<boolean>(resolve => { grant = resolve }))
    await panel.invoke('drive-start', { ...destination, mode: 'guide' })
    panel.isFocused = () => false
    panel.emit('blur')
    grant(true)
    await vi.waitFor(() => expect(fake.spawn).toHaveBeenCalledOnce())
    panel.emit('blur')
    child.send({ type: 'authorized' })
    expect(child.input).toBe('')
    expect(child.kill).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    panel.isFocused = () => true
    panel.emit('focus')
    expect(child.input).toBe('start\n')
    child.send({ type: 'ready' })
    await panel.invoke('stop')
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('retires the microphone and approval on blur, revalidates a pinned window only after a manual restart', async () => {
    const { panel, state, say, child } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    panel.isFocused = () => false
    panel.emit('blur')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(state()).toMatchObject({ phase: 'paused', drive: { suspended: true, ready: false } })
    expect(state().approvalId).toBeUndefined()
    await expect(panel.invoke('resume')).rejects.toThrow()
    panel.isFocused = () => true
    panel.emit('focus')
    expect(fake.spawn).toHaveBeenCalledOnce()
    const next = new Recognizer()
    fake.spawn.mockReturnValueOnce(next)
    await panel.invoke('resume')
    expect(post).toHaveBeenCalledOnce()
    next.send({ type: 'authorized' })
    next.send({ type: 'ready' })
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(calls('observe').map(([, arg]) => arg.windowId)).toEqual([805, 805])
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    next.send({ type: 'speaking', segment: 1 })
    expect(state().phase).toBe('paused')
    next.send({ type: 'segment', segment: 1, text: '不对，改成月报' })
    await vi.waitFor(() => expect(state().action?.text).toBe('月报'))
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
    expect(next.kill).toHaveBeenCalledOnce()
  })

  it('rechecks catalog authority before reopening a suspended mic', async () => {
    const { panel, state } = await openDrive()
    panel.emit('blur')
    data.metadataRevision++
    await panel.invoke('resume')
    expect(state()).toMatchObject({ phase: 'error', code: 'changed' })
    expect(fake.spawn).toHaveBeenCalledOnce()
    expect(post).not.toHaveBeenCalled()
  })

  it('expires a suspended session after 30 seconds even if the panel regains focus', async () => {
    const { panel, state } = await openDrive('guide')
    vi.useFakeTimers()
    try {
      panel.emit('blur')
      panel.emit('focus')
      vi.advanceTimersByTime(30_000)
      expect(state().phase).toBe('stopped')
      await expect(panel.invoke('resume')).rejects.toThrow()
      expect(fake.spawn).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('never suspends a desktop-wide grant on blur', async () => {
    const { panel, state, child } = await openDrive('operate', true)
    panel.emit('blur')
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    await expect(panel.invoke('resume')).rejects.toThrow()
  })

  it('checks the native capability again at approval, not just when opening Drive', async () => {
    const { panel, state, say, child } = await openDrive()
    post.mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    fake.native.canOperate.mockRejectedValueOnce(new Error('offline'))
    await panel.invoke('approve', state().approvalId)
    expect(state()).toMatchObject({ phase: 'error', code: 'scope' })
    expect(child.kill).toHaveBeenCalledOnce()
    expect(calls('arm')).toHaveLength(0)
    expect(writes()).toHaveLength(0)
  })

  it('only proposes a local browser launch on direct final speech, revokes on interruption and retires audio on handoff', async () => {
    const { panel, state, child, speak, partial, finish } = await openDrive('operate', true)
    const original = fake.native.request.getMockImplementation()!
    fake.native.request.mockImplementation(async (op: string) => {
      if (op === 'browser') return { token: 'local-grant', label: 'Safari' }
      if (op === 'openBrowser') {
        panel.emit('blur')
        expect(child.kill).toHaveBeenCalledOnce()
        return { opened: true }
      }
      return original(op)
    })
    speak(1)
    partial(1, '打开浏览器')
    partial(1, '打开浏览器。')
    expect(calls('browser')).toHaveLength(0)
    finish(1, '打开浏览器。')
    await vi.waitFor(() => expect(state().action).toEqual({ kind: 'openBrowser', label: 'Safari' }))
    const old = state().approvalId
    speak(2)
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(calls('openBrowser')).toHaveLength(0)
    finish(2, '请打开默认浏览器')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(state().approvalId).not.toBe(old)
    await panel.invoke('approve', state().approvalId)
    expect(calls('openBrowser')).toEqual([['openBrowser', { token: 'local-grant' }]])
    expect(state()).toMatchObject({ phase: 'done', desktop: true, message: expect.stringContaining('系统已接受') })
    expect(state().drive).toBeUndefined()
    expect(calls('windows')).toHaveLength(0)
    expect(calls('observe')).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
  })

  it('uses the same desktop target for a clarification, re-observes and never treats a model question as authority', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive('operate', true)
    const instruction = '帮我修改草稿的标题', question = '新标题是什么？'
    post.mockResolvedValueOnce(result({ kind: 'window', index: 1 }))
      .mockResolvedValueOnce(result({ kind: 'ask', message: question }))
      .mockResolvedValueOnce(command('月报'))
      .mockResolvedValueOnce(result({ kind: 'done', message: '已提交表单' }))
    say(1, instruction)
    await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'listening', awaitingAnswer: true,
      desktopTarget: { app: 'Fixture', title: 'Doc' }, message: question }))
    speak(2)
    partial(2, '改为周报')
    partial(2, '改为周报。')
    expect(post).toHaveBeenCalledTimes(2)
    finish(2, '月报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(2)).toMatchObject({ instruction: '月报', clarification: { instruction, question },
      instructionVersion: 2, target: { app: 'Fixture', title: 'Doc' } })
    expect(calls('windows')).toHaveLength(1)
    expect(calls('observe').map(([, arg]) => arg.windowId)).toEqual([805, 805])
    expect(writes()).toHaveLength(0)
    await panel.invoke('approve', state().approvalId)
    expect(writes()).toEqual([['execute', { token: 'current-target', ref: 1, action: 'setText', text: '月报' }]])
    expect(state()).toMatchObject({ phase: 'listening', verifiedCount: 1 })
    expect(state().message).not.toContain('已提交表单')
    expect(JSON.stringify(read(2))).not.toContain('current-target')
    say(3, '停止')
  })

  it('never dispatches a local launch from an answer, an assembled phrase or a correction', async () => {
    const { state, say } = await openDrive('operate', true)
    post.mockResolvedValueOnce(result({ kind: 'ask', message: '要做什么？' }))
    say(1, '找一下我的草稿')
    await vi.waitFor(() => expect(state().awaitingAnswer).toBe(true))
    for (const [id, text] of [[2, '打开浏览器'], [3, '不对，打开浏览器'], [5, '浏览器']] as const) {
      if (id === 5) say(4, '打开')
      post.mockResolvedValueOnce(result({ kind: 'done', message: '已打开' }))
      say(id, text)
      await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'listening', verifiedCount: 0,
        drive: { revision: id === 5 ? 4 : id } }))
      expect(state().message).not.toContain('已打开')
    }
    expect(read(1).clarification).toEqual({ instruction: '找一下我的草稿', question: '要做什么？' })
    expect(read(2).clarification).toBeUndefined()
    expect(calls('browser')).toHaveLength(0)
    expect(calls('openBrowser')).toHaveLength(0)
    say(6, '停止')
  })

  it('plans a stable clause before final, suspends on speech, and only applies the corrected, approved text once', async () => {
    const { panel, state, speak, partial, finish, say, child } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    speak(1)
    partial(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    partial(1, '把标题改成周报，')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    expect(state().drive).toMatchObject({ tentative: true, speaking: true, revision: 1 })
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    finish(1, '把标题改成周报')
    expect(state().drive).toMatchObject({ tentative: false, speaking: false, revision: 1 })
    expect(post).toHaveBeenCalledOnce()
    speak(2)
    expect(state().phase).toBe('paused')
    expect(state().approvalId).toBeUndefined()
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    await expect(panel.invoke('resume')).rejects.toThrow()
    partial(2, '不对')
    finish(2, '不对，改成月报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(state().approvalId).not.toBe(old)
    expect(read(1)).toMatchObject({ instruction: '把标题改成月报', instructionVersion: 2 })
    expect(JSON.stringify(read(1))).not.toContain('周报')
    expect(writes()).toHaveLength(0)
    await panel.invoke('approve', state().approvalId)
    expect(writes()).toEqual([['execute', { token: 'current-target', ref: 1, action: 'setText', text: '月报' }]])
    expect(state()).toMatchObject({ phase: 'listening', verifiedCount: 1, drive: { ready: true, revision: 2 } })
    expect(child.kill).not.toHaveBeenCalled()
    expect(read(2).verified).toHaveLength(1)
    expect(fake.native.request.mock.calls.filter(([op]) => op === 'observe').every(([, arg]) => arg.windowId === 805)).toBe(true)
    say(3, '停止！')
    expect(state().phase).toBe('stopped')
    expect(child.kill).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledTimes(3)
    expect(fake.asr).not.toHaveBeenCalled()
    expect(JSON.stringify(owner.webContents.send.mock.calls)).not.toMatch(/周报|月报|不对/)
    expect(JSON.stringify(post.mock.calls)).not.toMatch(/audioBase64|fake-secret|current-target/)
  })

  it('aborts on speech onset, drops a late model answer, and rechecks on local resume with no voice approval', async () => {
    const { panel, state, speak, finish, say } = await openDrive()
    let late!: (response: Response) => void
    post.mockImplementationOnce(() => new Promise<Response>(done => { late = done })).mockResolvedValueOnce(command('周报'))
    say(1, '把标题改成周报')
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
    speak(2)
    expect(post.mock.calls[0][0].signal.aborted).toBe(true)
    expect(state().phase).toBe('paused')
    finish(2, '等一下')
    late(command('周报'))
    await new Promise(resolve => setImmediate(resolve))
    expect(state().phase).toBe('paused')
    expect(state().approvalId).toBeUndefined()
    say(3, '继续')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).instruction).toBe('把标题改成周报')
    expect(post).toHaveBeenCalledTimes(2)
    expect(writes()).toHaveLength(0)
    fake.nativeEvent('takeover')
    expect(state()).toMatchObject({ phase: 'paused', code: 'takeover' })
    say(4, '继续')
    say(5, '改成月报')
    expect(state().phase).toBe('paused')
    expect(post).toHaveBeenCalledTimes(2)
    expect(writes()).toHaveLength(0)
    await panel.invoke('resume')
    await vi.waitFor(() => expect(state().phase).toBe('listening'))
    expect(read(2).instruction).toBe('把标题改成周报')
    await panel.invoke('stop')
  })

  it('captures overlapping utterances without dispatching superseded text or duplicate final events', async () => {
    const { state, speak, finish, say } = await openDrive('guide')
    speak(1)
    speak(2)
    finish(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    expect(state().drive?.speaking).toBe(true)
    finish(2, '换成月报')
    finish(2, '重复的迟到结果')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('把标题换成月报')
    expect(post).toHaveBeenCalledOnce()
    say(3, '暂停')
    expect(state().phase).toBe('paused')
    say(4, '继续')
    expect(state().phase).toBe('listening')
    expect(post).toHaveBeenCalledOnce()
    speak(5)
    speak(6)
    finish(5, '停')
    finish(6, '继续')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledOnce()
  })

  it('cancels a speculative plan when corrected in the same breath and never revives an unconfirmed approval', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报')).mockResolvedValueOnce(command('月报'))
    speak(1)
    partial(1, '把标题改成周报')
    partial(1, '把标题改成周报，然后')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    const old = state().approvalId
    partial(1, '把标题改成周报，不对，换成月报')
    expect(state().phase).toBe('paused')
    finish(1, '把标题改成周报，不对，换成月报')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    expect(read(1).instruction).toBe('把标题换成月报')
    expect(state().action?.text).toBe('月报')
    await expect(panel.invoke('approve', old)).rejects.toThrow()
    expect(writes()).toHaveLength(0)
    say(2, '先别操作')
    expect(state().phase).toBe('paused')
    say(3, '停')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('discards microphone hypotheses and late approval receipts while the user pauses mid-speech', async () => {
    const { panel, state, speak, partial, finish, say } = await openDrive()
    post.mockResolvedValueOnce(command('周报'))
    speak(1)
    partial(1, '把标题改成周报')
    partial(1, '把标题改成周报。')
    await vi.waitFor(() => expect(state().phase).toBe('approval'))
    await panel.invoke('drive-pause')
    finish(1, '把标题改成周报。')
    expect(state().drive).toMatchObject({ tentative: false, instruction: '' })
    expect(state().phase).toBe('paused')
    say(2, '继续')
    expect(state().phase).toBe('listening')
    expect(post).toHaveBeenCalledOnce()
    expect(writes()).toHaveLength(0)
    await panel.invoke('stop')
  })

  it('never sends audio or a second request when the final transcript only adds a full stop', async () => {
    const { panel, state, speak, partial, finish } = await openDrive('guide')
    speak(1)
    partial(1, '帮我找到标题')
    partial(1, '帮我找到标题。')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    finish(1, '帮我找到标题。')
    expect(state().drive).toMatchObject({ instruction: '帮我找到标题。', speaking: false, tentative: false })
    expect(post).toHaveBeenCalledOnce()
    expect(fake.asr).not.toHaveBeenCalled()
    await panel.invoke('stop')
  })

  it('holds incomplete literals across a natural pause and keeps stop phrases local', async () => {
    const { state, say } = await openDrive('guide')
    say(1, '把标题改成。')
    expect(state().drive?.partial).toBe('把标题改成。')
    expect(post).not.toHaveBeenCalled()
    say(2, '月报')
    await vi.waitFor(() => expect(state().message).toBe('Found'))
    expect(read(0).instruction).toBe('把标题改成月报')
    say(3, '改成周报，等一下。')
    expect(state().phase).toBe('paused')
    say(4, '停止')
    expect(state().phase).toBe('stopped')
    expect(post).toHaveBeenCalledOnce()
  })

  it('pauses and resumes an empty conversation, keeps existing panel commands isolated and blocks stale windows', async () => {
    const { panel, state, say } = await openDrive('rehearse')
    await panel.invoke('drive-pause')
    expect(state().phase).toBe('paused')
    say(1, '把标题改成周报')
    expect(post).not.toHaveBeenCalled()
    await panel.invoke('resume')
    expect(state().phase).toBe('listening')
    for (const [op, args] of [['dictate', [{ id: 1, action: 'begin' }]], ['start', [task]], ['drive-start', [destination]],
      ['windows', []], ['config', []], ['select', [selection]]] as const) {
      await expect(panel.invoke(op, ...args)).rejects.toThrow()
    }
    data.metadataRevision++
    say(2, '标题在哪里')
    await vi.waitFor(() => expect(state().phase).toBe('error'))
    expect(post).not.toHaveBeenCalled()
    expect(fake.native.request.mock.calls.map(([op]) => op)).not.toContain('observe')
  })

  it('rejects arbitrary text, unapproved scopes, other frames and ordinary-build operation before recording', async () => {
    const { panel } = await launch()
    await panel.invoke('config')
    await panel.invoke('windows')
    const input = { ...destination, mode: 'guide' }
    await expect(panel.handlers.get('kundive:drive-start')!(owner.event(), input)).rejects.toThrow()
    for (const patch of [{ controls: false }, { windowId: 805 }, { instruction: 'do anything' }, { includePrevious: true },
      { language: 'unknown' }, { revision: -1 }, { rememberFrames: true },
      { desktop: true, image: true, windowId: 0, rememberFrames: true }]) {
      await expect(panel.invoke('drive-start', { ...input, ...patch })).rejects.toThrow()
    }
    await panel.invoke('drive-start', destination)
    expect(panel.webContents.send).toHaveBeenCalledWith('kundive:state', expect.objectContaining({ phase: 'error', code: 'scope' }))
    expect(fake.spawn).not.toHaveBeenCalled()
    expect(fake.mic).not.toHaveBeenCalled()
  })

  it.each(['stop', 'hide', 'blur', 'lock-screen', 'permission', 'timeout', 'malformed', 'closed'])(
    'revokes both speech and a pending model round on %s', async cause => {
      const { panel, child, state, say } = await openDrive('guide')
      let done!: (response: Response) => void
      post.mockImplementationOnce(() => new Promise<Response>(resolve => { done = resolve }))
      say(1, '找标题')
      await vi.waitFor(() => expect(post).toHaveBeenCalledOnce())
      if (cause === 'stop') await panel.invoke('stop')
      else if (cause === 'hide' || cause === 'blur') panel.emit(cause)
      else if (cause === 'lock-screen') power(cause)
      else if (cause === 'malformed') child.send({ type: 'partial', text: 'bad' })
      else if (cause === 'closed') child.emit('close')
      else child.send({ type: 'error', code: cause })
      expect(post.mock.calls[0][0].signal.aborted).toBe(true)
      expect(child.kill).toHaveBeenCalledOnce()
      if (cause === 'permission') expect(state().code).toBe('permission')
      if (cause === 'timeout') expect(state().code).toBe('speech-timeout')
      done(Response.json({ ok: true, text: '{"kind":"done","message":"too late"}' }))
      say(2, '迟到结果')
      await new Promise(resolve => setImmediate(resolve))
      expect(post).toHaveBeenCalledOnce()
      expect(JSON.stringify(panel.webContents.send.mock.calls)).not.toContain('too late')
    })
})
