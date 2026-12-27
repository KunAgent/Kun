import { afterEach, describe, expect, it, vi } from 'vitest'
import { DriveFrames, DriveMemory, lookBackSeconds, switchInstruction, taskCommand } from './drive-history'
import { FrameReview } from './frame-review'
import type { KundiveNative } from './protocol'
import { stableReading, updatedInstruction } from './drive-command'

afterEach(() => { vi.useRealTimers() })

describe('Drive continuity', () => {
  it('keeps corrections in the active task, bounded and reachable through successive switches', () => {
    const memory = new DriveMemory()
    for (const task of ['old', 'a', 'b', 'c', 'd', 'e', 'f']) memory.accept(task, false)
    memory.accept('fixed', true)
    memory.reply('ok')
    expect(memory.count).toBe(5)
    expect(memory.recap()).toContain('fixed → ok')
    expect(memory.recap()).not.toContain('old')
    expect([memory.back(), memory.back(), memory.back()]).toEqual(['e', 'd', 'c'])
    expect(taskCommand('切回上一个任务。')).toBe('back')
    expect(taskCommand('把标题改成切回上一个任务')).toBeUndefined()
    expect(switchInstruction('新任务：检查侧边栏')).toBe('检查侧边栏')
    expect(updatedInstruction('查找标题', '另外看看目录')).toBe('查找标题\n另外看看目录')
  })
  it('restores the receipts as of parking, without later actions or answers from a new task', () => {
    const memory = new DriveMemory()
    memory.accept('first', false)
    memory.verified.push('first write')
    memory.reply('first answer')
    memory.accept('follow-up', false)
    memory.verified.push('second write')
    memory.accept('different', false, true)
    expect(memory.verified).toEqual([])
    memory.reply('different answer')
    expect(memory.back()).toBe('follow-up')
    expect(memory.verified).toEqual(['first write', 'second write'])
    expect(memory.exchange).toBeUndefined()
    expect(memory.back()).toBe('first')
    expect(memory.verified).toEqual(['first write'])
    expect(memory.exchange).toEqual({ instruction: 'first', reply: 'first answer' })
  })
  it('does not speculate about mutable literals, partial revisions, or a partial English word', () => {
    expect(stableReading('Find the header on this page', 'Find the header on this page please')).toBe('Find the header on this page')
    expect(stableReading('Find the header on this page', 'Find the header on this paged list')).toBeUndefined()
    expect(stableReading('检查主页面上的工具栏', '检查主页面上的工具栏，不对')).toBeUndefined()
    expect(stableReading('把文档名称改为周报', '把文档名称改为周报草稿')).toBeUndefined()
    expect(stableReading('分析本月的财务数据', '分析上个月的数据')).toBeUndefined()
  })
  it.each([['回看两分钟前的截图', 120], ['看看 30 秒前的画面', 30], ['回看半分钟前的窗口', 30],
    ['show the screen 1 minute ago', 60], ['Review the screen 2 minutes ago', 120], ['输入回看两分钟前的截图', undefined]] as const)(
    'parses only explicit review: %s', (text, seconds) => expect(lookBackSeconds(text)).toBe(seconds))
  it('selects the nearest frame, coalesces bursts, and enforces time, byte and count limits', () => {
    vi.useFakeTimers()
    const now = Date.now(), frames = new DriveFrames()
    frames.keep('old', now - 121_000)
    frames.keep('new', now - 120_000)
    frames.keep('recent', now - 60_000)
    expect(frames.count).toBe(2)
    expect(frames.near(120)).toEqual({ image: 'new', ageSeconds: 120 })
    expect(frames.near(100)).toBeUndefined()
    expect(frames.near(310)).toBeUndefined()
    vi.advanceTimersByTime(241_000)
    expect(frames.count).toBe(0)
    for (let i = 0; i < 40; i++) frames.keep('a', now + 4000 * i)
    expect(frames.count).toBe(30)
    frames.clear()
    for (let i = 0; i < 20; i++) frames.keep('b'.repeat(1024 * 1024), now + 4000 * i)
    expect(frames.count).toBe(16)
  })
})

function fixture() {
  vi.useFakeTimers()
  const scope = { mode: 'operate' as const, windowId: 42, controls: true, image: true,
    revision: 3, selection: { providerId: 'p', accountId: 'a', model: 'vision' } }
  const request = vi.fn(async (op: string) => op === 'observe' ? { image: 'jpeg', token: 'private-window', controls: [] } : null)
  const ports = { native: { request, stop: vi.fn() } as unknown as KundiveNative, focused: vi.fn(() => true),
    validate: vi.fn(async () => {}), changed: vi.fn(), fail: vi.fn(), inspectImage: vi.fn(async () => {}),
    plan: vi.fn(async () => '{"kind":"done","message":"Note"}') }
  const frames = new FrameReview(scope, ports)
  frames.idle(true)
  return { frames, request, ports, scope }
}

describe('opt-in history', () => {
  it('samples only while idle, checks the image, and sends only the requested image on review', async () => {
    const { frames, ports, request } = fixture()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(request).toHaveBeenCalledWith('observe', { windowId: 42, controls: true, image: true, mode: 'guide' })
    expect(ports.inspectImage).toHaveBeenCalledOnce()
    expect(ports.plan).not.toHaveBeenCalled()
    frames.idle(true)
    frames.interrupt()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(frames.count).toBe(1)
    const frame = frames.near(120)!
    expect(await frames.review(frame, '回看两分钟前的截图')).toBe('Note')
    expect(JSON.stringify(ports.plan.mock.calls)).not.toMatch(/private-window|controls|windowId/)
    expect(request.mock.calls.map(([op]) => op)).toEqual(['observe', 'clear'])
    frames.dispose()
    expect(frames.count).toBe(0)
  })
  it('cannot execute a historical proposal or create desktop history', async () => {
    const { frames, ports, scope, request } = fixture()
    expect(() => new FrameReview({ ...scope, desktop: true }, ports)).toThrow('scope')
    expect(() => new FrameReview({ ...scope, image: false }, ports)).toThrow('scope')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(frames.near(15)).toBeUndefined() // A just-captured frame isn't history.
    await vi.advanceTimersByTimeAsync(15_000)
    const frame = frames.near(15)!
    expect(frame).toEqual({ image: 'jpeg', ageSeconds: 15 })
    ports.plan.mockResolvedValueOnce('{"kind":"press","ref":1,"desired":true,"message":"press"}')
    await expect(frames.review(frame, '回看十五秒前的画面')).rejects.toThrow()
    expect(ports.plan).toHaveBeenCalledOnce()
    expect(request.mock.calls.map(([op]) => op)).toEqual(['observe', 'clear'])
    frames.dispose()
  })
  it('does not cache an unsafe image or a late observation after interruption', async () => {
    const { frames, ports, request } = fixture()
    let done!: () => void
    request.mockImplementationOnce(() => new Promise(resolve => {
      done = () => resolve({ image: 'late', token: 'private', controls: [] })
    }))
    await vi.advanceTimersByTimeAsync(15_000)
    frames.interrupt()
    done()
    await vi.advanceTimersByTimeAsync(1)
    expect(ports.fail).not.toHaveBeenCalled()
    expect(request.mock.calls.map(([op]) => op)).toEqual(['observe', 'clear'])
    frames.idle(true)
    ports.inspectImage.mockRejectedValueOnce(new Error('unsafe'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(ports.fail).toHaveBeenCalledWith('unsafe')
    expect(frames.count).toBe(0)
    expect(ports.plan).not.toHaveBeenCalled()
    frames.dispose()
  })
})
