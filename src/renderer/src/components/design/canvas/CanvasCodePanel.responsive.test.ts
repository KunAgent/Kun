import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCanvasInspectorStore } from '../../../design/canvas/canvas-inspector-store'
import { useCanvasSelectionStore } from '../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore } from '../../../design/canvas/canvas-shape-store'
import { createEmptyDocument, createHtmlFrameShape } from '../../../design/canvas/canvas-types'
import { useDesignWorkspaceStore } from '../../../design/design-workspace-store'
import { CanvasInspectorDrawer } from './CanvasInspectorDrawer'

vi.mock('../../WorkspaceCodePreview', () => ({ WorkspaceCodePreview: () => null }))

function snapshot<T>(store: { getState(): T; setState(state: T, replace: true): void }): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restore = [
  snapshot(useCanvasInspectorStore), snapshot(useCanvasSelectionStore),
  snapshot(useCanvasShapeStore), snapshot(useDesignWorkspaceStore)
]
let renderer: ReactTestRenderer | undefined

function drawer(surface: 'design' | 'code') {
  return createElement(CanvasInspectorDrawer, { surface, workspaceRoot: '/workspace', height: 320, hostHeight: 800 })
}

const badHtml = '<!doctype html><html>\n<meta name="viewport" content="user-scalable=no">\n<style>main{flex-wrap:wrap}</style></html>'
const reviews = () => renderer!.root.findAllByType('li').filter(node => node.props['data-responsive-review'])

async function mount(content: string, truncated = false) {
  const read = vi.fn().mockResolvedValue({ ok: true, content, truncated })
  vi.stubGlobal('window', { kunGui: { readWorkspaceFile: read } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const document = createEmptyDocument()
  const frame = createHtmlFrameShape('Orders', 0, 0, 'orders', 'mobile', 'v1')
  frame.parentId = document.rootId
  document.objects[frame.id] = frame
  document.objects[document.rootId].children = [frame.id]
  useCanvasShapeStore.setState({ document })
  useCanvasSelectionStore.setState({ selectedIds: new Set([frame.id]) })
  useDesignWorkspaceStore.setState({ artifacts: [{
    id: 'orders', kind: 'html', title: 'Orders', relativePath: 'orders/v2.html', createdAt: '2026-01-01', updatedAt: '2026-01-02',
    versions: [{ id: 'v1', relativePath: 'orders/v1.html', createdAt: '2026-01-01', summary: '' }]
  }] })
  useCanvasInspectorStore.setState({ tab: 'code', open: true })
  await act(async () => { renderer = create(drawer('design')) })
  return read
}

afterEach(async () => {
  if (renderer) await act(async () => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
  for (const reset of restore) reset()
})

describe('selected board responsive review', () => {
  it('reuses the pinned source read, shows a localized suggestion and line, and updates on revision', async () => {
    const read = await mount(badHtml)
    expect(read).toHaveBeenCalledExactlyOnceWith({ path: 'orders/v1.html', workspaceRoot: '/workspace' })
    expect(reviews().map(node => node.props['data-responsive-review'])).toEqual(['viewport-zoom-restricted'])
    expect(reviews()[0].findByType('span').children.join('')).toBe('L2')
    expect(reviews()[0].children.join('')).toContain('200%')
    expect(renderer!.root.findByType('details').findAllByType('button')).toHaveLength(0)
    await act(async () => renderer!.update(drawer('code')))
    expect(reviews()).toHaveLength(0)
    await act(async () => renderer!.update(drawer('design')))
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValue({ ok: true, content: badHtml.replace('user-scalable=no', 'width=device-width'), truncated: false })
    await act(async () => useDesignWorkspaceStore.setState(s => ({
      artifacts: s.artifacts.map(a => ({ ...a, updatedAt: '2026-01-03' }))
    })))
    expect(read).toHaveBeenCalledTimes(2)
    expect(reviews()).toHaveLength(0)
  })

  it.each([[badHtml, true], ['<html data-kun-design-3d="1"></html>', false]] as const)(
    'does not show speculative findings for incomplete reads or 3D scenes: %s', async (html, truncated) => {
      await mount(html, truncated)
      expect(reviews()).toHaveLength(0)
    }
  )
})
