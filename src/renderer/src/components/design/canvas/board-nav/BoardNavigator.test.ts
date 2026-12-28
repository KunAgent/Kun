// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultShape, createEmptyDocument, createHtmlFrameShape, type CanvasShape } from '../../../../design/canvas/canvas-types'
import { useCanvasShapeStore as shapes } from '../../../../design/canvas/canvas-shape-store'
import { useCanvasViewportStore as view } from '../../../../design/canvas/canvas-viewport-store'
import { useCanvasSelectionStore as selection } from '../../../../design/canvas/canvas-selection-store'
import { useCanvasInspectorStore as inspector } from '../../../../design/canvas/canvas-inspector-store'
import { handleCanvasKeyDown } from '../../../../design/canvas/canvas-shortcuts'
import { parseCanvasDocument, serializeCanvasDocument } from '../../../../design/canvas/canvas-persistence'
import { useDesignWorkspaceStore as workspace } from '../../../../design/design-workspace-store'
import { CanvasWorkspaceContext } from '../../../../design/canvas/canvas-workspace-context'
import { BoardNavigator } from './BoardNavigator'
import { boardGroups, boardViewBox, flyToBoards } from './board-navigation'

function fixture() {
  const doc = createEmptyDocument()
  function add(shape: CanvasShape, id: string) {
    doc.objects[id] = { ...shape, name: id, id, parentId: doc.rootId }
    doc.objects[doc.rootId].children.push(id)
  }
  for (const [i, id] of ['A', 'B', 'C', 'D'].entries()) add(createDefaultShape('frame', i * 320, 30), id)
  doc.sections = [{ id: 'one', title: 'First', memberIds: ['A', 'B', 'C'] }]
  return { doc, add }
}

describe('board index', () => {
  it('respects visibility and manual sections before metadata; resolves pinned versions', () => {
    const { doc, add } = fixture()
    const html = createHtmlFrameShape('Design', 0, 0, 'screen', 'mobile', 'v1')
    add(html, 'E')
    add({ ...html, reviewStatus: 'accepted' }, 'F')
    add({ ...html, visible: false }, 'hidden')
    add({ ...html, pageId: 'other' }, 'elsewhere')
    add(createDefaultShape('rect', 0, 0), 'rect')
    add(createDefaultShape('image', 0, 0), 'empty')
    add({ ...createDefaultShape('image', 0, 0), imageUrl: 'image.png' }, 'image')
    doc.activePageId = 'main'
    doc.sections![0].memberIds.push('E')
    doc.sections!.push({ id: 'two', title: 'Hidden', memberIds: ['D'], collapsed: true })
    const groups = boardGroups(doc, [{
      id: 'screen', title: 'Design', kind: 'html', relativePath: 'screen/v2.html', createdAt: '', updatedAt: '',
      versions: [{ id: 'v1', relativePath: 'screen/v1.html', createdAt: '', summary: '' }],
      boardSection: 'Checkout', direction: { id: 'test', name: 'Test', status: 'archived' }
    }])
    expect(groups.map(g => [g.id, g.boards.map(b => b.shape.id).join('')])).toEqual([
      ['all', 'ABCEFimage'], ['section:one', 'ABCE'], ['row:Checkout', 'F'], ['loose', 'image']
    ])
    expect(groups[1].boards[3]).toMatchObject({ path: 'screen/v1.html', status: 'archived' })
    expect(groups[2].boards[0].status).toBe('accepted')
    expect(boardGroups(createEmptyDocument(), [])).toEqual([])
  })

  it('keeps wide, tall and tiny boards within the area between the controls', () => {
    for (const [w, h] of [[280, 330], [375, 640], [500, 400], [760, 539], [820, 540], [1024, 768], [1480, 920]]) {
      for (const [width, height] of [[390, 844], [1280, 800], [100, 20]]) {
        const b = { x: -508, y: 862, width, height }
        const v = boardViewBox(b, w, h, h < 540, w < 430)
        const zoom = w / v.width
        expect(h / v.height).toBeCloseTo(zoom)
        expect((b.x - v.x) * zoom).toBeGreaterThan(h < 540 ? 118 : 82)
        expect((b.y - v.y) * zoom).toBeGreaterThan(w < 430 ? 120 : 90)
        expect((b.x + width - v.x) * zoom).toBeLessThan(w - 19)
        expect((b.y + height - v.y) * zoom).toBeLessThan(h - 81)
      }
    }
  })
})

let root: Root
let host: HTMLDivElement
const find = (selector: string) => host.querySelector<HTMLElement>(selector)!
const click = (selector: string) => act(() => find(selector).click())
const ids = () => Array.from(selection.getState().selectedIds)
function key(target: Element, key: string, shiftKey = false) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, shiftKey })) })
}
const modify = vi.fn()
function Mounted() {
  const doc = shapes(s => s.document)
  const groups = boardGroups(doc, workspace(s => s.artifacts))
  return groups.length ? createElement(BoardNavigator, {
    groups, onModify: modify, wideTools: false, stacked: false, topSpace: 600, bottomInset: 0, viewport: { current: host }
  }) : null
}
const editor = (event: KeyboardEvent) => { handleCanvasKeyDown(event) }

describe('board navigation with the canvas stores', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    host = document.createElement('div')
    host.tabIndex = -1
    document.body.append(host)
    root = createRoot(host)
    selection.getState().clearSelection()
    shapes.getState().loadDocument(fixture().doc)
    view.setState(view.getInitialState())
    window.addEventListener('keydown', editor)
    act(() => root.render(createElement(Mounted)))
  })
  afterEach(() => {
    window.removeEventListener('keydown', editor)
    act(() => root.unmount())
    host.remove()
    selection.getState().clearSelection()
    inspector.getState().focusBoard(null)
    shapes.getState().resetDocument()
    view.setState(view.getInitialState())
    workspace.setState(workspace.getInitialState())
    modify.mockClear()
    vi.unstubAllGlobals()
  })

  it('switches groups, previews without moving, then focuses only on release', () => {
    click('.bn-path')
    click('.bn-groups button:nth-child(2)')
    const marks = find('.bn-marks')
    expect(marks.children).toHaveLength(3)
    const before = view.getState().vbox
    marks.getBoundingClientRect = () => new DOMRect(0, 0, 300, 42)
    marks.setPointerCapture = vi.fn()
    function pointer(type: string, x: number) {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10, button: 0 })
      act(() => { marks.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: 'mouse' })) })
    }
    pointer('pointerdown', 5)
    pointer('pointermove', 255)
    expect(find('.bn-peek strong').textContent).toBe('C')
    expect(view.getState().vbox).toBe(before)
    expect(ids()).toEqual([])
    pointer('pointerup', 155)
    expect(ids()).toEqual(['B'])
    expect(view.getState().vbox).not.toBe(before)
    expect(find('.bn-peek')).toBeNull()
    key(find('.bn-surface'), 'Escape')
    expect(view.getState().vbox).toEqual(before)
    expect(ids()).toEqual([])
  })

  it('skips the pinned board on wrap and leaves both artwork and selection untouched during comparison', () => {
    const original = shapes.getState().document
    key(host, 'ArrowRight')
    const nav = find('.bn-surface')
    key(nav, 'c')
    const titles = () => Array.from(host.querySelectorAll('.bn-caption strong'), el => el.textContent)
    expect(titles()).toEqual(['A', 'B'])
    key(nav, 'ArrowLeft')
    expect(titles()).toEqual(['A', 'D'])
    key(nav, 'Delete')
    expect(ids()).toEqual(['A'])
    expect(shapes.getState().document).toBe(original)
    key(nav, 'Escape')
    expect(ids()).toEqual(['D'])
    expect(titles()).toEqual([])
  })

  it('pins the selected board with C only outside focus view and multi-selection', () => {
    act(() => selection.getState().select(['B', 'C']))
    key(host, 'c')
    expect(find('.bn-pair')).toBeNull()
    act(() => {
      selection.getState().select(['B'])
      inspector.getState().focusBoard('B')
    })
    key(host, 'c')
    expect(find('.bn-pair')).toBeNull()
    act(() => inspector.getState().focusBoard(null))
    key(host, 'c')
    expect(find('.bn-caption strong').textContent).toBe('B')
    expect(document.activeElement).toBe(find('.bn-surface'))
    key(document.activeElement!, 'ArrowRight')
    expect(find('.bn-card:last-child strong').textContent).toBe('D')
    expect(shapes.getState().document.objects.B.x).toBe(320)
  })

  it('does not capture editor nudges or text input; slider previews before Enter', () => {
    act(() => selection.getState().select(['A']))
    key(host, 'ArrowRight')
    expect(shapes.getState().document.objects.A.x).toBe(1)
    const text = document.createElement('input')
    host.append(text)
    key(text, 'ArrowRight')
    key(text, 'c')
    expect(find('.bn-pair')).toBeNull()
    expect(shapes.getState().document.objects.A.x).toBe(1)
    key(host, 'ArrowLeft')
    expect(shapes.getState().document.objects.A.x).toBe(0)
    const marks = find('.bn-marks')
    key(marks, 'End')
    expect(find('.bn-peek strong').textContent).toBe('D')
    expect(ids()).toEqual(['A'])
    key(marks, 'Enter')
    expect(ids()).toEqual(['D'])
  })

  it('persists per-board decisions, supports undo, and does not edit locked boards', async () => {
    act(() => shapes.getState().updateShape('D', { locked: true }))
    click('.bn-count')
    expect(host.querySelectorAll('.bn-list select')).toHaveLength(3)
    const select = find('select') as HTMLSelectElement
    select.value = 'accepted'
    await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })) })
    const saved = serializeCanvasDocument(shapes.getState().document)
    expect(parseCanvasDocument(saved)?.objects.A.reviewStatus).toBe('accepted')
    expect(parseCanvasDocument(saved.replace('"accepted"', '"bad"'))?.objects.A.reviewStatus).toBeUndefined()
    act(() => shapes.getState().undo())
    expect(shapes.getState().document.objects.A.reviewStatus).toBeUndefined()
  })

  it.each(['A', 'B'])('accepts %s and returns to exactly that board', async id => {
    key(host, 'c')
    await act(async () => { click(`.bn-card[data-side=${id}] .bnc-accept`) })
    expect(find('.bn-pair')).toBeNull()
    expect(ids()).toEqual([id])
    expect(shapes.getState().document.objects[id].reviewStatus).toBe('accepted')
    await act(async () => { click('.bn-modify') })
    expect(modify).toHaveBeenCalledOnce()
    expect(ids()).toEqual([id])
  })

  it('filters archived boards and pins candidates across groups without mutating the canvas', async () => {
    act(() => shapes.getState().updateShape('B', { reviewStatus: 'archived' }))
    const original = shapes.getState().document
    click('.bn-grid')
    expect(host.querySelectorAll('.bg-open')).toHaveLength(3)
    click('.bg-tabs [data-filter=archived]')
    expect(find('.bg-open strong').textContent).toBe('B')
    click('.bg-pick')
    click('.bg-tabs [data-filter=all]')
    click('.bg-list section:last-of-type .bg-pick')
    click('.bg-compare')
    expect([...host.querySelectorAll('.bn-caption strong')].map(el => el.textContent)).toEqual(['B', 'D'])
    expect(shapes.getState().document).toBe(original)
    await act(async () => { click('[data-side=A] .bnc-accept') })
    expect(ids()).toEqual(['B'])
    click('.bn-focus')
    expect(find('.bn-actions')).toBeNull()
    key(find('.bn-surface'), 'Escape')
    expect(find('.bn-actions')).not.toBeNull()
  })

  function openHtmlHistory() {
    const doc = createEmptyDocument()
    const shape = createHtmlFrameShape('Checkout', 0, 0, 'shop', 'mobile', 'shop-v3')
    doc.objects[shape.id] = { ...shape, parentId: doc.rootId }
    doc.objects[doc.rootId].children.push(shape.id)
    const versions = [3, 2, 1].map(i => ({ id: `shop-v${i}`, relativePath: `shop/v${i}.html`, createdAt: '', summary: '' }))
    act(() => {
      workspace.setState({ artifacts: [{ id: 'shop', kind: 'html', title: 'Checkout', versions, relativePath: versions[0].relativePath, createdAt: '', updatedAt: '' }] })
      shapes.getState().loadDocument(doc)
      selection.getState().select([shape.id])
    })
    click('.bn-actions button:last-of-type')
    return { doc, shape }
  }

  it('retains missing HTML history, blocks stale actions, and rechecks files on focus', async () => {
    const workspaceRoot = '/virtual'
    let deleted = true
    vi.stubGlobal('kunGui', {
      readWorkspaceFile: async ({ path }: { path: string }) => deleted && path === 'shop/v1.html'
        ? { ok: false, code: 'not_found' }
        : { ok: true, content: '<html><body>Home</body></html>' }
    })
    act(() => {
      workspace.setState({ workspaceRoot })
      root.render(createElement(CanvasWorkspaceContext.Provider, { value: { workspaceRoot } }, createElement(Mounted)))
    })
    const { doc } = openHtmlHistory()
    const old = '.bn-history article:last-child'
    const actions = () => [...find(old).querySelectorAll('button')]
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.querySelectorAll('.bn-history article')).toHaveLength(3)
    expect(actions().length).toBeGreaterThan(3)
    expect(actions().every(button => button.disabled)).toBe(true)
    deleted = false
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(actions().every(button => !button.disabled)).toBe(true)
    // Remove it after a successful probe, without a focus event. The click
    // must still revalidate before creating a frame or changing its review.
    deleted = true
    await act(async () => { click(`${old} .bn-v-accept`) })
    expect(actions().every(button => button.disabled)).toBe(true)
    expect(shapes.getState().document.objects[doc.rootId].children).toHaveLength(1)
    expect(workspace.getState().artifacts[0].relativePath).toBe('shop/v3.html')
    expect(modify).not.toHaveBeenCalled()
  })

  it('compares a projected old revision without restoring, then materializes the accepted revision for AI', async () => {
    const { doc, shape } = openHtmlHistory()
    expect(host.querySelectorAll('.bn-history article')).toHaveLength(3)
    click('.bn-history article:last-child [aria-pressed]')
    click('.bn-history article:first-child [aria-pressed]')
    expect(find('.bn-pair')).not.toBeNull()
    const select = find('[data-side=A] .bn-version') as HTMLSelectElement
    expect(select.value).toBe('shop-v1')
    act(() => { select.value = 'shop-v2'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(shapes.getState().document.objects[doc.rootId].children).toHaveLength(1)
    await act(async () => { click('[data-side=A] .bnc-accept') })
    const accepted = shapes.getState().document.objects[ids()[0]]
    expect(accepted.embeddedArtifact?.versionId).toBe('shop-v2')
    expect(accepted.reviewVersions).toEqual([{ id: 'shop-v2', status: 'accepted' }])
    expect(workspace.getState().artifacts[0].relativePath).toBe('shop/v3.html')
    expect(shapes.getState().document.objects[shape.id].reviewStatus).toBeUndefined()
    await act(async () => { click('.bn-modify') })
    expect(modify).toHaveBeenCalledOnce()
    expect(ids()).toEqual([accepted.id])
  })

  it('stops a pending flight if the user pans', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const frame = vi.fn<(cb: FrameRequestCallback) => number>(() => 1)
    vi.stubGlobal('requestAnimationFrame', frame)
    const doc = shapes.getState().document
    flyToBoards(doc, boardGroups(doc, [])[1].boards, false, false)
    view.getState().pan(50, 60)
    const moved = view.getState().vbox
    frame.mock.calls[0][0](performance.now() + 500)
    expect(view.getState().vbox).toBe(moved)
  })
})
