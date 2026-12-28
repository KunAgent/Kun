import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDesign3dBoardHtml } from '@shared/design-3d'
import { BLENDER_RECHECK_EVENT, BLENDER_STARTER } from '@shared/design-blender'
import { SCULTA_ENABLED_EVENT } from '../../../../design/sculta-parameters'
import { createHtmlFrameShape, type CanvasShape } from '../../../../design/canvas/canvas-types'
import { useDesignWorkspaceStore } from '../../../../design/design-workspace-store'
import { useChatStore } from '../../../../store/chat-store'
import type { StartDesignHtmlPreviewWatchOptions } from '../../../../design/design-preview-file'
import { useHtmlFrameThumbnails } from './use-html-frame-thumbnails'
import { getHtmlFrameThumbnail, invalidateSharedHtmlFrameThumbnail } from './shared-html-frame-thumbnails'

const watches = vi.hoisted(() => new Map<string, StartDesignHtmlPreviewWatchOptions>())
vi.mock('../../../../design/design-preview-file', () => ({
  startDesignHtmlPreviewWatch: (options: StartDesignHtmlPreviewWatchOptions) => {
    watches.set(options.path, options)
    options.onPreviewStateChange?.('renderable')
    options.onRevision(1)
    return () => { watches.delete(options.path) }
  }
}))
const frame = createHtmlFrameShape('Board', 0, 0, 'artifact', 'mobile')

describe('thumbnail source lifecycle', () => {
  let renderer: ReactTestRenderer | undefined
  let output!: ReturnType<typeof useHtmlFrameThumbnails>
  const Harness = ({ frames = [frame], workspace = '/workspace' }: { frames?: CanvasShape[]; workspace?: string }) => {
    output = useHtmlFrameThumbnails(frames, workspace)
    return null
  }
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    watches.clear()
    useChatStore.setState({ busy: false })
    useDesignWorkspaceStore.setState({
      artifacts: [{ id: 'artifact', kind: 'html', title: 'Board', relativePath: 'board.html',
        createdAt: '2026-01-01', updatedAt: '2026-01-01', versions: [], previewStatus: 'ready' }],
      parallelPageStates: {}, pagesRun: null
    })
  })
  afterEach(async () => { if (renderer) await act(async () => renderer?.unmount()); renderer = undefined })

  it('invalidates changed files and rejects late capture results from old revisions', async () => {
    await act(async () => { renderer = create(createElement(Harness, {})) })
    const firstKey = output.thumbnails.get(frame.id)!.key
    expect(output.thumbnails.get(frame.id)?.pending).toBe(true)
    await act(async () => output.onCapture(frame.id, firstKey, 'image1'))
    expect(output.thumbnails.get(frame.id)?.image).toBe('image1')
    await act(async () => watches.get('board.html')!.onRevision(2))
    const next = output.thumbnails.get(frame.id)!
    expect(next.key).not.toBe(firstKey)
    expect(next.pending).toBe(true)
    expect(next.image).toBeUndefined()
    await act(async () => output.onCapture(frame.id, firstKey, 'stale'))
    expect(output.thumbnails.get(frame.id)?.image).toBeUndefined()
  })

  it('publishes a canvas capture and invalidates it before a late callback can republish it', async () => {
    const workspace = '/thumbnail-sharing'
    const path = 'board.html'
    const png = 'data:image/png;base64,iVBORw0KGgo='
    try {
      await act(async () => { renderer = create(createElement(Harness, { workspace })) })
      const key = output.thumbnails.get(frame.id)!.key
      await act(async () => {
        watches.get(path)!.onRevision(2)
        output.onCapture(frame.id, key, png)
      })
      expect(getHtmlFrameThumbnail(workspace, path)).toBeUndefined()

      const freshKey = output.thumbnails.get(frame.id)!.key
      await act(async () => output.onCapture(frame.id, freshKey, png))
      expect(getHtmlFrameThumbnail(workspace, path)).toBe(png)
      expect(getHtmlFrameThumbnail('/workspace', path)).toBeUndefined()
      await act(async () => watches.get(path)!.onRevision(3))
      expect(getHtmlFrameThumbnail(workspace, path)).toBeUndefined()
    } finally { invalidateSharedHtmlFrameThumbnail(workspace, path) }
  })

  it('does not spend capture slots on generating boards and resumes when generation settles', async () => {
    useDesignWorkspaceStore.setState({ parallelPageStates: { artifact: { status: 'running' } } as never })
    await act(async () => { renderer = create(createElement(Harness, {})) })
    expect(output.thumbnails.get(frame.id)?.pending).toBe(false)
    await act(async () => watches.get('board.html')!.onRevision(2))
    expect(output.thumbnails.get(frame.id)?.pending).toBe(false)
    await act(async () => useDesignWorkspaceStore.setState({ parallelPageStates: {} }))
    expect(output.thumbnails.get(frame.id)?.pending).toBe(true)
  })

  it('retries missing captures on re-entry and cleans up file watches', async () => {
    await act(async () => { renderer = create(createElement(Harness, {})) })
    await act(async () => output.onCapture(frame.id, output.thumbnails.get(frame.id)!.key, null))
    expect(output.thumbnails.get(frame.id)?.pending).toBe(false)
    await act(async () => renderer?.update(createElement(Harness, { frames: [] })))
    expect(watches.size).toBe(0)
    await act(async () => renderer?.update(createElement(Harness, { frames: [frame] })))
    expect(output.thumbnails.get(frame.id)?.pending).toBe(true)
  })

  it('retries a missed Sculta thumbnail after enablement, not a regular HTML capture', async () => {
    vi.stubGlobal('window', new EventTarget())
    try {
      await act(async () => { renderer = create(createElement(Harness, {})) })
      const watch = watches.get('board.html')!
      watch.onRenderableContent?.(buildDesign3dBoardHtml({ version: 1, sculta: 'plate=box(2,4,8)' }, 'Plate'))
      const old = output.thumbnails.get(frame.id)!.key
      await act(async () => output.onCapture(frame.id, old, null))
      expect(output.thumbnails.get(frame.id)?.failed).toBe(true)
      await act(async () => { window.dispatchEvent(new Event(SCULTA_ENABLED_EVENT)) })
      const next = output.thumbnails.get(frame.id)!
      expect(next.key).not.toBe(old)
      expect(next.pending).toBe(true)
      watch.onRenderableContent?.('<html><body>Page</body></html>')
      await act(async () => { window.dispatchEvent(new Event(SCULTA_ENABLED_EVENT)) })
      expect(output.thumbnails.get(frame.id)?.key).toBe(next.key)
    } finally { vi.unstubAllGlobals() }
  })

  it('invalidates a cached WebGL fallback when Blender is detected, not when another engine changes', async () => {
    vi.stubGlobal('window', new EventTarget())
    try {
      await act(async () => { renderer = create(createElement(Harness, {})) })
      const watch = watches.get('board.html')!
      watch.onRenderableContent?.(buildDesign3dBoardHtml(BLENDER_STARTER, 'Studio'))
      const old = output.thumbnails.get(frame.id)!.key
      await act(async () => output.onCapture(frame.id, old, 'fallback'))
      await act(async () => { window.dispatchEvent(new Event(SCULTA_ENABLED_EVENT)) })
      expect(output.thumbnails.get(frame.id)?.image).toBe('fallback')
      await act(async () => { window.dispatchEvent(new Event(BLENDER_RECHECK_EVENT)) })
      const next = output.thumbnails.get(frame.id)!
      expect(next.key).not.toBe(old)
      expect(next.pending).toBe(true)
      await act(async () => output.onCapture(frame.id, old, 'late fallback'))
      expect(output.thumbnails.get(frame.id)?.image).toBeUndefined()
      await act(async () => output.onCapture(frame.id, next.key, 'cycles'))
      expect(output.thumbnails.get(frame.id)?.image).toBe('cycles')
    } finally { vi.unstubAllGlobals() }
  })

  it('never reuses cached images across workspaces', async () => {
    await act(async () => { renderer = create(createElement(Harness, {})) })
    const old = output.thumbnails.get(frame.id)!.key
    await act(async () => output.onCapture(frame.id, old, 'old workspace'))
    await act(async () => renderer?.update(createElement(Harness, { workspace: '/other' })))
    expect(output.thumbnails.get(frame.id)?.image).toBeUndefined()
    await act(async () => output.onCapture(frame.id, old, 'late old workspace'))
    expect(output.thumbnails.get(frame.id)?.image).toBeUndefined()
  })
})
