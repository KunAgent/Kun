import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasToolbar, canvasToolbarSlots } from './CanvasToolbar'
import { useCanvasInspectorStore } from '../../../design/canvas/canvas-inspector-store'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { useCanvasViewportStore } from '../../../design/canvas/canvas-viewport-store'

function menuItemLabels(renderer: ReactTestRenderer, role: string): string[] {
  return renderer.root
    .findAll((node) => node.type === 'button' && node.props.role === role)
    .map((item) => item.findAll((node) => node.type === 'span' && typeof node.children[0] === 'string')
      .map((span) => span.children.join(''))[0] ?? '')
}

describe('CanvasToolbar', () => {
  beforeEach(() => {
    useCanvasShapeStore.getState().resetDocument()
    useCanvasSelectionStore.setState({ selectedIds: new Set<string>() })
  })

  it('lays tools out in one top row with grouped pen, shape and image tools', () => {
    expect(canvasToolbarSlots(true).map((slot) => slot.kind === 'tool' ? slot.tool.id : slot.id)).toEqual([
      'select', 'hand', 'text', 'board', 'sticky', 'pen', 'shape', 'image'
    ])
    expect(canvasToolbarSlots(false).map((slot) => slot.kind === 'tool' ? slot.tool.id : slot.id)).toEqual([
      'select', 'hand', 'text', 'frame', 'pen', 'shape', 'image'
    ])
  })

  it('hides design-only controls on the code canvas', () => {
    const html = renderToStaticMarkup(
      createElement(CanvasToolbar, {
        workspaceRoot: '/workspace',
        surface: 'code',
        onExportCanvas: async () => {}
      })
    )

    expect(html).toContain('role="toolbar"')
    expect(html).toContain('aria-label="Select"')
    expect(html).toContain('aria-label="Frame"')
    expect(html).toContain('aria-label="AI image"')
    expect(html).toContain('aria-label="Canvas menu"')
    expect(html).not.toContain('aria-label="Screen"')
    expect(html).not.toContain('aria-label="Agent actions"')
    expect(html).not.toContain('aria-label="Play prototype"')
  })

  it('shows pages, the board group, stickies and agent actions on the design canvas', () => {
    const html = renderToStaticMarkup(createElement(CanvasToolbar, { workspaceRoot: '/workspace' }))

    expect(html).toContain('aria-orientation="horizontal"')
    expect(html).toContain('aria-label="Pages"')
    expect(html).toContain('aria-label="Board tools"')
    expect(html).toContain('aria-label="Sticky note"')
    expect(html).toContain('aria-label="Agent actions"')
    expect(html).toContain('aria-label="Canvas menu"')
    expect(html).toContain('aria-label="Pen tools"')
    expect(html).toContain('aria-label="Shape tools"')
    expect(html).toContain('aria-label="AI image slot"')
    expect(html).toContain('title="Select (V)"')
    expect(html).toContain('aria-label="Rectangle"')
    expect(html).not.toContain('aria-label="Ellipse"')
    expect(html).not.toContain('aria-label="Line"')
  })

  it('keeps each review rail tool and its menu trigger independently operable', async () => {
    const viewport = useCanvasViewportStore.getState()
    viewport.setActiveTool('select')
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(createElement(CanvasToolbar, { workspaceRoot: '/workspace', iconOnly: true }))
    })
    try {
      const rail = view.root.findByProps({ role: 'toolbar', 'aria-orientation': 'vertical' })
      for (const [group, tool] of [['board', 'frame'], ['pen', 'draw'], ['shape', 'rect'], ['image', 'image']]) {
        const row = rail.findByProps({ 'data-canvas-tool-group': group })
        const primary = row.findByProps({ 'aria-pressed': false })
        const trigger = row.findByProps({ 'aria-haspopup': 'menu' })
        const previous = useCanvasViewportStore.getState().activeTool
        await act(async () => trigger.props.onClick())
        expect(trigger.props['aria-expanded']).toBe(true)
        expect(useCanvasViewportStore.getState().activeTool).toBe(previous)
        await act(async () => primary.props.onClick())
        expect(trigger.props['aria-expanded']).toBe(false)
        expect(primary.props['aria-pressed']).toBe(true)
        expect(useCanvasViewportStore.getState().activeTool).toBe(tool)
      }
    } finally {
      await act(async () => view.unmount())
      viewport.setActiveTool(viewport.activeTool)
    }
  })

  it('puts the drawing title on the menu button for hosts without a header', () => {
    const html = renderToStaticMarkup(
      createElement(CanvasToolbar, { workspaceRoot: '/workspace', documentTitle: 'Composer tray' })
    )

    expect(html).toContain('Composer tray')
    expect(html).toContain('data-code-canvas-titlebar="true"')
  })

  it('opens a tool group and keeps the picked tool on its button', async () => {
    useCanvasViewportStore.getState().setActiveTool('select')
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(CanvasToolbar, { workspaceRoot: '/workspace' }))
    })
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Shape tools' }).props.onClick())
    expect(menuItemLabels(renderer, 'menuitemradio')).toEqual(['Rectangle', 'Ellipse'])
    const ellipse = renderer.root.findAll((node) => node.type === 'button' && node.props.role === 'menuitemradio')[1]
    await act(async () => ellipse.props.onClick())
    expect(useCanvasViewportStore.getState().activeTool).toBe('ellipse')
    expect(renderer.root.findAllByProps({ 'aria-label': 'Ellipse', 'aria-pressed': true })).toHaveLength(1)
    await act(async () => renderer.unmount())
    useCanvasViewportStore.getState().setActiveTool('select')
  })

  it.each([0, 1, 3])('separates prototype and whiteboard actions with %i ready boards', async count => {
    const onExportPrototype = vi.fn(async () => {})
    const onExportCanvas = vi.fn(async () => {})
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(createElement(CanvasToolbar, {
        workspaceRoot: '/workspace', prototypeBoardCount: count, onExportPrototype, onExportCanvas
      }))
    })
    try {
      const open = async () => act(async () => view.root.findByProps({ 'aria-label': 'Canvas menu' }).props.onClick())
      const group = (id: string) => view.root.find(node => node.type === 'button' && node.props['data-group'] === id)
      const select = async (id: string, format: string) => {
        await act(async () => group(id).props.onClick())
        const panel = view.root.find(node => node.type === 'div' && node.props.id === group(id).props['aria-controls'])
        expect(panel.props.hidden).toBe(false)
        const action = panel.find(node => node.type === 'button' && node.findAllByProps({ 'data-format': format }).length > 0)
        await act(async () => action.props.onClick())
      }
      await open()
      expect(group('design').props.disabled).toBe(count === 0)
      expect(group('design').props['aria-expanded']).toBe(false)
      if (count) {
        await select('design', count > 1 ? 'zip' : 'html')
        await open()
        await select('design', 'pdf')
        expect(onExportPrototype.mock.calls).toEqual([['html'], ['pdf']])
        await open()
      }
      await select('whiteboard', 'svg')
      await open()
      await select('whiteboard', 'png')
      expect(onExportCanvas.mock.calls).toEqual([['svg'], ['png']])
      expect(onExportPrototype).toHaveBeenCalledTimes(count ? 2 : 0)
    } finally {
      await act(async () => view.unmount())
    }
  })

  it('routes critique through the composer and opens the outline from the menu', async () => {
    const onRequestCanvasCritique = vi.fn()
    useCanvasInspectorStore.getState().setOpen(false)
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(CanvasToolbar, { workspaceRoot: '/workspace', onRequestCanvasCritique }))
    })
    const openMenu = async (): Promise<void> => {
      await act(async () => renderer.root.findByProps({ 'aria-label': 'Canvas menu' }).props.onClick())
    }
    const item = (label: string) => renderer.root.find((node) => (
      node.type === 'button' && node.props.role === 'menuitem' &&
      node.findAll((child) => child.type === 'span' && child.children.join('') === label).length > 0
    ))
    await openMenu()
    await act(async () => item('Critique canvas').props.onClick())
    expect(onRequestCanvasCritique).toHaveBeenCalledWith(expect.stringContaining('current canvas'))
    await openMenu()
    await act(async () => item('Outline').props.onClick())
    expect(useCanvasInspectorStore.getState()).toMatchObject({ open: true, tab: 'outline' })
    await act(async () => renderer.unmount())
    useCanvasInspectorStore.getState().setOpen(false)
  })
})
