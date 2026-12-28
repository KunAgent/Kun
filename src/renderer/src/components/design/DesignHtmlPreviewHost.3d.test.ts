import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDesign3dBoardHtml } from '@shared/design-3d'
import { DesignBoard3dPreview } from './DesignBoard3dPreview'
import { useDesignHtmlPreview, type DesignHtmlPreviewHostRenderProps } from './DesignHtmlPreviewHost'

const html = '<!doctype html><html><body>Plan</body></html>'
const model = '.kun/design-models/0123456789abcdef0123456789abcdef.glb'
const board = buildDesign3dBoardHtml({ version: 1, model }, 'Oak table')
const room = buildDesign3dBoardHtml({ version: 1, objects: [
  { shape: 'box', position: [0, 0, 0], size: [4, 0.1, 5], color: '#dec098' }
] }, 'Living room')

describe('design board preview routing', () => {
  let renderer: ReactTestRenderer | undefined
  let latest: DesignHtmlPreviewHostRenderProps
  let initial: string
  let change: (payload: { ok: true; watchId: string; content: string }) => void
  const unwatch = vi.fn(async () => true)
  const onThumbnail = vi.fn()
  const emit = async (content: string): Promise<void> => {
    await act(async () => change({ ok: true, watchId: 'board', content }))
  }
  // Exercise authorization, the real watch and codec, but inspect the chosen
  // React element before mounting an Electron guest or allocating a GL context.
  function Harness({ allow3d = true, root = '/project' }: { allow3d?: boolean; root?: string }) {
    latest = useDesignHtmlPreview({ workspaceRoot: root, relativePath: '.kun-design/d/a/v1.html', partition: 'kun-proto', allow3d })
    return null
  }
  const preview = () => latest.renderWebview({ interactive3d: false, onModelThumbnail: onThumbnail, title: 'Table' })

  beforeEach(() => {
    initial = board
    vi.clearAllMocks()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('window', {
      setTimeout, clearTimeout,
      kunGui: {
        authorizeWritePrototype: async () => ({ ok: true, fileUrl: 'file:///project/board.html' }),
        watchWorkspaceFile: async () => ({ ok: true, watchId: 'board', content: initial }),
        onWorkspaceFileChanged: (fn: typeof change) => { change = fn; return () => undefined },
        unwatchWorkspaceFile: unwatch
      }
    })
  })
  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    vi.unstubAllGlobals()
  })

  it('reopens an imported model and preserves the last good preview while a new scene is streaming', async () => {
    await act(async () => { renderer = create(createElement(Harness, {})) })
    expect(preview()?.type).toBe(DesignBoard3dPreview)
    expect(preview()?.props).toMatchObject({ workspaceRoot: '/project', scene: { model }, interactive: false, onThumbnail })
    await emit(room.slice(0, room.indexOf('</script>')))
    expect(latest.state.renderState).toBe('transient')
    expect(preview()?.props).toMatchObject({ scene: { model } })
    await emit(room)
    expect(preview()?.props).toMatchObject({ scene: { objects: [{ size: [4, 0.1, 5] }] } })
    expect(latest.executeScript('true')).toBeNull()
  })

  it('switches between 2D and 3D without executing malformed scene data as a page', async () => {
    initial = html
    await act(async () => { renderer = create(createElement(Harness, {})) })
    expect(preview()?.type).toBe('webview')
    await emit(board)
    expect(latest.state.is3d).toBe(true)
    await emit(board.replace(model, '../another-project/secret.glb'))
    expect(preview()?.type).toBe(DesignBoard3dPreview)
    expect(preview()?.props).toMatchObject({ scene: 'invalid' })
    await emit(html)
    expect(latest.state.is3d).toBe(false)
    expect(preview()?.type).toBe('webview')
    expect(preview()?.props).toMatchObject({ webpreferences: 'contextIsolation=yes,nodeIntegration=no,sandbox=yes' })
  })

  it('ignores late notifications from the previous project and never opts unrelated HTML surfaces in', async () => {
    await act(async () => { renderer = create(createElement(Harness, {})) })
    const old = change
    initial = html
    await act(async () => { renderer!.update(createElement(Harness, { root: '/other' })) })
    expect(unwatch).toHaveBeenCalledWith('board')
    await act(async () => old({ ok: true, watchId: 'board', content: board }))
    expect(preview()?.type).toBe('webview')
    initial = room
    await act(async () => { renderer!.update(createElement(Harness, { allow3d: false })) })
    expect(latest.state.is3d).toBe(false)
    expect(preview()?.type).toBe('webview')
  })
})
