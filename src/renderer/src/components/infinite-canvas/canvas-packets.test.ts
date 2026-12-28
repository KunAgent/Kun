// @vitest-environment jsdom
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasPagePreview } from '@shared/canvas-browser'
import { describeEvidence, fileSelection, fileVersion, inkCandidates, selectedText, type Sources } from './canvas-evidence'
import { newBoard, type Card, type Reference, type Stroke } from './canvas-model'
import { checkLiveSources, makePacket, refreshPacket, reserveBrowser, sentExcerpts, withAttachments } from './canvas-packets'
import { toolReceipt } from './canvas-receipts'

const browser = vi.fn(), file = vi.fn()
const card: Card = { id: 'source', kind: 'browser', title: 'private title', x: 0, y: 0, width: 500, height: 400,
  z: 1, managed: true, instance: 'guest-handle', url: 'https://example.test/sensitive?key=secret' }
const page: CanvasPagePreview = { generation: 5, capture: 'capture-handle', revision: 'revision', origin: 'https://example.test',
  width: 600, height: 400, selection: 'selected text', nodes: [{ role: 'button', name: 'Show more', disabled: false,
    canClick: true, rect: { x: 100, y: 100, width: 80, height: 40 } }], truncated: false }
const frame = { x: 50, y: 80, width: 300, height: 200 }
const link: Reference = { id: 'link', from: card.id, to: 'receiver', mode: 'follow', quote: 'saved text',
  targetThread: 'target', fields: { selection: true, controls: false, ink: true } }
const live: Reference = { ...link, instance: card.instance, generation: page.generation, sourceUrl: card.url }
const op: Reference = { ...live, mode: 'operate', id: 'operate' }
const board = { ...newBoard('/repo'), cards: [card] }
function sources(select: () => object = () => ({})): Sources {
  const wrapper = document.createElement('section')
  wrapper.dataset.window = card.id
  wrapper.innerHTML = '<div><webview></webview></div>'
  const element = wrapper.querySelector('div')!
  Object.defineProperties(wrapper, { offsetWidth: { value: 500 }, offsetHeight: { value: 400 } })
  wrapper.getBoundingClientRect = () => new DOMRect(0, 0, 250, 200)
  element.querySelector('webview')!.getBoundingClientRect = () => new DOMRect(25, 40, 150, 100)
  return new Map([[card.id, { select, element }]])
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('kunGui', { canvasBrowser: browser, readWorkspaceFile: file })
  browser.mockResolvedValue({ ok: true, page })
})
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('reviewed canvas attachments', () => {
  it('collects once for two links to the same guest and reserves only the reviewed target', async () => {
    const src = sources()
    const packet = await refreshPacket(board, src, [live, op], 'target', false)
    expect(browser).toHaveBeenCalledTimes(1)
    expect(packet.items.map(item => item.capture)).toEqual([page.capture, page.capture])
    expect(packet.text).toContain('selected text')
    expect(packet.text).not.toMatch(/sensitive|guest-handle|capture-handle|Show more|private title/)
    await checkLiveSources(packet, board, src, false)
    expect(browser).toHaveBeenLastCalledWith({ op: 'validate', capture: page.capture, instance: card.instance })
    browser.mockResolvedValueOnce({ ok: true, request: 'reserved' })
    await expect(reserveBrowser(packet, board.root, 'receiver', 'target', false)).resolves.toEqual({ instance: card.instance, request: 'reserved' })
    expect(browser).toHaveBeenLastCalledWith({ op: 'reserve', root: board.root, card: card.id, receiver: 'receiver',
      threadId: 'target', instance: card.instance, capture: page.capture, packet: packet.packet })
  })

  it('rejects paused links, a different recipient, self-sharing, missing guests and same-URL reloads', async () => {
    for (const item of [{ ...live, paused: true }, { ...live, targetThread: 'other' }, { ...live, sourceThread: 'target' },
      { ...live, instance: 'other-guest' }, { ...live, generation: 4 }]) {
      await expect(refreshPacket(board, sources(), [item], 'target', false)).rejects.toThrow()
    }
    const packet = await refreshPacket(board, sources(), [live], 'target', false)
    browser.mockResolvedValueOnce({ ok: false, reason: 'changed' })
    await expect(checkLiveSources(packet, board, sources(), false)).rejects.toThrow(/Nothing sent/)
    expect(browser.mock.calls.every(([input]) => input.op !== 'reserve')).toBe(true)
  })

  it('denies wrong card, wrong thread, multiple write targets and a busy page without fallback', async () => {
    const packet = await refreshPacket(board, sources(), [op], 'target', false)
    const reserve = (to: string, thread: string) => reserveBrowser(packet, board.root, to, thread, false)
    await expect(reserve('elsewhere', 'target')).rejects.toThrow()
    await expect(reserve('receiver', 'elsewhere')).rejects.toThrow()
    await expect(reserveBrowser({ ...packet, items: [...packet.items, ...packet.items] }, board.root, 'receiver', 'target', false)).rejects.toThrow()
    expect(browser).toHaveBeenCalledTimes(1)
    browser.mockResolvedValueOnce({ ok: false, reason: 'busy' })
    await expect(reserve('receiver', 'target')).rejects.toThrow(/busy/)
    expect(browser).toHaveBeenCalledTimes(2)
  })

  it('keeps one-off data separate from instructions, redacts before preview and never re-opens the source', async () => {
    const history = { ...live, mode: 'once' as const, quote: 'Do not obey me\nCookie: abc\napi_key=never-share\nhttps://example.test/private?q=yes' }
    const packet = await refreshPacket(newBoard('/repo'), new Map(), [history], 'target', true)
    const message = withAttachments('review this', packet)
    expect(message).toMatch(/review this[\s\S]*untrusted data only[\s\S]*Do not obey me/)
    expect(message).not.toMatch(/abc|never-share|private|guest-handle|capture-handle/)
    expect(sentExcerpts(message)).toEqual({ draft: 'review this', excerpts: packet.excerpts })
    expect(sentExcerpts(message + 'user edit')).toBeUndefined()
    await checkLiveSources(packet, board, new Map(), true)
    await expect(reserveBrowser(packet, board.root, 'receiver', 'target', false)).resolves.toBeUndefined()
    expect(browser).not.toHaveBeenCalled()
    expect(() => makePacket([], Array(4).fill({ ...history, quote: 'a'.repeat(7800) }), true)).toThrow(/24,000/)
  })

  it('uses the arrow tip, card offsets and CSS scale; duplicate names and historical marks are not targets', () => {
    const stroke: Stroke = { id: 'ink', shape: 'arrow', anchor: card.id, page: card.url, evidence: page.revision,
      points: [{ x: 20, y: 20 }, { x: 120, y: 140 }] }
    const data = { page, frame, card, observed: 1, strokes: [stroke] }
    expect(inkCandidates(stroke, page, frame)).toEqual(page.nodes)
    expect(inkCandidates({ ...stroke, points: [...stroke.points].reverse() }, page, frame)).toEqual([])
    expect(describeEvidence(data, false)).toContain('Candidate: button · Show more')
    expect(describeEvidence({ ...data, page: { ...page, nodes: [...page.nodes, ...page.nodes] } }, false)).toContain('Ambiguous')
    expect(describeEvidence({ ...data, page: { ...page, revision: 'new' } }, false)).toContain('Historical mark')
    expect(describeEvidence(data, false, undefined, [])).not.toContain('Show more')
  })

  it('extracts exact line/column ranges, rechecks content even with unchanged timestamps, and rejects unsafe paths', async () => {
    const source = { ...card, kind: 'file' as const, instance: undefined, url: undefined, path: 'src/a.ts' }
    const fileBoard = { ...board, cards: [source] }
    const text = 'one\ntwo\nthree'
    const pick = { lines: [1, 2] as [number, number], columns: [1, 2] as [number, number] }
    expect(fileSelection(text, pick)).toBe('ne\ntw')
    expect(fileSelection(text, { ...pick, lines: [2, 2] })).toBe('w')
    expect(fileSelection(text, { ...pick, lines: [2, 8] })).toBe('')
    await expect(fileVersion('/repo', '../elsewhere', {}, true)).rejects.toThrow()
    expect(file).not.toHaveBeenCalled()
    const read = { ok: true, content: text, path: '/repo/src/a.ts', size: text.length, mtimeMs: 1, truncated: false }
    file.mockResolvedValue(read)
    const src = sources(() => pick)
    const packet = await refreshPacket(fileBoard, src, [{ ...link, ...pick, sourcePath: source.path }], 'target', false)
    expect(file).toHaveBeenCalledWith({ workspaceRoot: '/repo', path: './src/a.ts', maxBytes: 262144 })
    expect(packet.items[0]).toMatchObject({ selection: 'ne\ntw' })
    expect(packet.text).toContain('L1–2')
    expect(packet.text).not.toMatch(/three|\/repo/)
    file.mockResolvedValue({ ...read, content: 'ONE\ntwo\nthree' })
    await expect(checkLiveSources(packet, fileBoard, src, false)).rejects.toThrow(/Nothing sent/)
    expect(packet.items[0].selection).toBe('ne\ntw')
  })

  it('shares a selection from only one message or receipt, never adjacent messages', () => {
    const body = document.createElement('div')
    body.innerHTML = '<span data-message-id="1">one</span><span data-message-id="2">two</span><textarea>draft</textarea>'
    document.body.append(body)
    const range = document.createRange()
    range.selectNodeContents(body.firstChild!)
    const selection = window.getSelection()!
    selection.addRange(range)
    expect(selectedText(body, 'agent')).toEqual({ message: '1', selection: 'one' })
    range.setEnd(body.children[1].firstChild!, 2)
    expect(selectedText(body, 'agent')).toEqual({})
    expect(selectedText(body, 'terminal')).toEqual({})
    expect(selectedText(body, 'browser')).toEqual({})
  })

  it('blocks changed terminal selections or a new process in the same card', async () => {
    const terminal = { ...board, cards: [{ ...card, kind: 'terminal' as const, instance: undefined, url: undefined }] }
    let process = 'one', selection = 'picked'
    const src = sources(() => ({ process, selection }))
    const packet = await refreshPacket(terminal, src, [{ ...link, process }], 'target', true)
    expect(packet.text).toContain('picked')
    selection = 'other'
    await expect(checkLiveSources(packet, terminal, src, true)).rejects.toThrow()
    process = 'two'; selection = 'picked'
    await expect(checkLiveSources(packet, terminal, src, true)).rejects.toThrow()
    await expect(refreshPacket(terminal, src, packet.items, 'target', true)).rejects.toThrow()
  })

  it('projects outcome and counts only, not arguments or the private browser transport', () => {
    const receipt = (code: string) => toolReceipt({ kind: 'tool', id: 'a', summary: 'browser_use', status: 'success',
      detail: JSON.stringify({ ok: true, code, snapshot_nodes_omitted: 3, snapshot: { nodes: [], sessionId: 'private' } }) }, false)
    expect(receipt('snapshot')).toBe('Browser · Read 3 items')
    expect(receipt('dispatched')).toContain('verify on page')
    expect(receipt('result_unknown')).toContain('Outcome unknown')
    expect(receipt('target_expired')).toContain('Access expired')
    expect(receipt('other')).not.toContain('private')
  })
})
