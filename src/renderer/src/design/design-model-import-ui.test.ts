import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasToolbar } from '../components/design/canvas/CanvasToolbar'
import { useArtifactLibraryStore } from '../artifacts/artifact-library-store'
import { useChatStore } from '../store/chat-store'
import { DesignModelImportRow } from './DesignModelImportRow'
import * as importer from './design-model-import'
import i18n from '../i18n'

let view: ReactTestRenderer | undefined
const originalChat = useChatStore.getState()
const originalLibrary = useArtifactLibraryStore.getState()
const open = vi.fn()
const refresh = vi.fn(async () => {})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { kunGui: { pickDesignModel: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  useChatStore.setState({ workspaceRoot: '/active', codeWorkspaceRoots: ['/active', '/empty'], threads: [] })
  useArtifactLibraryStore.setState({ source: 'code', openId: null, refresh, openArtifact: open, items: [] })
})

afterEach(async () => {
  await act(async () => view?.unmount())
  view = undefined
  useChatStore.setState(originalChat)
  useArtifactLibraryStore.setState(originalLibrary)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('local model import entry points', () => {
  it.each(['design', 'work', 'code'] as const)('limits the model menu to Design and keeps image import on %s', async surface => {
    await act(async () => { view = create(createElement(CanvasToolbar, { workspaceRoot: '/active', surface })) })
    await act(async () => view!.root.findByProps({ 'aria-label': i18n.t('common:canvasMainMenu') }).props.onClick())
    const labels = view!.root.findAllByType('span').map(node => node.children.join(''))
    const image = i18n.t(surface === 'design' ? 'common:canvasToolUploadImage' : 'common:codeCanvasToolUploadImage')
    expect(labels).toContain(image)
    expect(labels.includes(i18n.t('common:designModelImport', { defaultValue: 'Import 3D model…' }))).toBe(surface === 'design')
  })

  it('targets an empty project and opens the exact new design, not a same-id design in another project', async () => {
    const run = vi.spyOn(importer, 'importDesignModel').mockResolvedValue('new')
    const item = { kind: 'design' as const, title: 'Model', path: '.kun-design/new', designDocumentId: 'new',
      ext: '', projectName: 'Test', updatedAt: 0 }
    refresh.mockImplementationOnce(async () => {
      useArtifactLibraryStore.setState({ items: [
        { ...item, id: 'wrong', workspaceRoot: '/active' }, { ...item, id: 'right', workspaceRoot: '/empty' }
      ] })
    })
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '' })) })
    const select = view!.root.findByType('select')
    expect(select.props.value).toBe('/active')
    await act(async () => select.props.onChange({ target: { value: '/empty' } }))
    await act(async () => view!.root.findByProps({ 'data-artifact-new': 'design-model' }).props.onClick())
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: '/empty', documentId: null }))
    expect(open).toHaveBeenCalledWith('right')
  })

  it('disables import while picking and does not navigate after a project switch', async () => {
    let resolve!: (value: string) => void
    vi.spyOn(importer, 'importDesignModel').mockReturnValue(new Promise<string>(done => { resolve = done }))
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '/empty' })) })
    const button = view!.root.findByProps({ 'data-artifact-new': 'design-model' })
    await act(async () => button.props.onClick())
    expect(button.props.disabled).toBe(true)
    await act(async () => { useChatStore.setState({ workspaceRoot: '/elsewhere' }) })
    await act(async () => { resolve('new') })
    expect(refresh).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('hides the library entry on clients without picker support', async () => {
    vi.stubGlobal('window', { kunGui: {} })
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '' })) })
    expect(view!.toJSON()).toBeNull()
  })
})
