import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanvasToolbar } from '../components/design/canvas/CanvasToolbar'
import { useArtifactLibraryStore } from '../artifacts/artifact-library-store'
import { useChatStore } from '../store/chat-store'
import { useTaskWorkspaceStore } from '../store/task-workspace-store'
import { SCULTA_STARTER } from '@shared/design-sculta'
import { DesignModelImportRow } from './DesignModelImportRow'
import * as importer from './design-model-import'
import i18n from '../i18n'
import { threadDocumentId } from './thread-whiteboard'
import { usePrintLaunch } from './print-launch'
import { composerDraftFor, forgetThreadComposerDraft } from '../store/composer-drafts'

let view: ReactTestRenderer | undefined
const originalChat = useChatStore.getState()
const originalLibrary = useArtifactLibraryStore.getState()
const open = vi.fn()
const refresh = vi.fn(async () => {})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', { kunGui: { previewSculta: vi.fn(), pickDesignModel: vi.fn(), readDesignModel: vi.fn(), finishDesignModelImport: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  useChatStore.setState({ workspaceRoot: '/active', codeWorkspaceRoots: ['/active', '/empty'], threads: [] })
  useArtifactLibraryStore.setState({ source: 'code', openId: null, refresh, openArtifact: open, items: [] })
})

afterEach(async () => {
  await act(async () => view?.unmount())
  view = undefined
  usePrintLaunch.setState(usePrintLaunch.getInitialState())
  useTaskWorkspaceStore.setState(useTaskWorkspaceStore.getInitialState())
  forgetThreadComposerDraft('print-test')
  useChatStore.setState(originalChat)
  useArtifactLibraryStore.setState(originalLibrary)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('local model import entry points', () => {
  it.each(['design', 'work', 'code'] as const)('limits the model menu to Design and keeps image import on %s', async surface => {
    window.kunGui.previewBlender = vi.fn()
    await act(async () => { view = create(createElement(CanvasToolbar, { workspaceRoot: '/active', surface })) })
    await act(async () => view!.root.findByProps({ 'aria-label': i18n.t('common:canvasMainMenu') }).props.onClick())
    const labels = view!.root.findAllByType('span').map(node => node.children.join(''))
    const image = i18n.t(surface === 'design' ? 'common:canvasToolUploadImage' : 'common:codeCanvasToolUploadImage')
    expect(labels).toContain(image)
    expect(labels.includes(i18n.t('common:scultaNew'))).toBe(surface === 'design')
    expect(labels.includes(i18n.t('common:blenderNew'))).toBe(surface === 'design')
    expect(labels.includes(i18n.t('common:designModelImport', { defaultValue: 'Import 3D model…' }))).toBe(surface === 'design')
  })

  it('directs users to Blender, rechecks and creates a presentation in the selected project', async () => {
    const run = vi.spyOn(importer, 'importDesignModel').mockResolvedValue(null)
    const status = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ engine: 'Blender', version: '4.5' })
    Object.assign(window.kunGui, { blenderStatus: status, previewBlender: vi.fn(), openExternal: vi.fn().mockResolvedValue(undefined) })
    window.dispatchEvent = vi.fn()
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '/empty' })) })
    const url = 'https://www.blender.org/download/'
    expect(window.kunGui.openExternal).not.toHaveBeenCalled()
    await act(async () => view!.root.findByProps({ title: url }).props.onClick())
    expect(window.kunGui.openExternal).toHaveBeenCalledWith(url)
    await act(async () => view!.root.findByProps({ title: i18n.t('common:blenderRecheck') }).props.onClick())
    expect(status).toHaveBeenLastCalledWith({ refresh: true })
    expect(view!.root.findAllByProps({ title: url })).toHaveLength(0)
    expect(view!.root.findByProps({ role: 'status' }).children.join('')).toContain('Blender 4.5')
    await act(async () => view!.root.findByProps({ 'data-artifact-new': 'design-blender' }).props.onClick())
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: '/empty', documentId: null, presentation: true, starterTitle: i18n.t('common:blenderStarter')
    }))
    expect(window.kunGui.pickDesignModel).not.toHaveBeenCalled()
  })

  it.each(['brief', 'plate', 'file'])('opens %s in a separate printing thread, never auto-sends', async choice => {
    const sendMessage = vi.fn()
    const createThread = vi.fn(async () => {
      useChatStore.setState({ activeThreadId: 'print-test', threads: [
        { id: 'print-test', workspace: '/empty' } as typeof originalChat.threads[number]
      ] })
      return 'print-test'
    })
    useChatStore.setState({ route: 'artifacts', activeThreadId: null, createThread, sendMessage })
    const run = vi.spyOn(importer, 'importDesignModel').mockImplementation(async target =>
      (await target.printOwner!('plate-id', target.isCurrent))?.documentId ?? null)
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '/empty' })) })
    await act(async () => view!.root.findByProps({ 'data-artifact-new': 'design-print' }).props.onClick())
    expect(view!.root.findAllByType('button').filter(b => b.props['data-print-entry'])).toHaveLength(3)
    await act(async () => view!.root.findByProps({ 'data-print-entry': choice }).props.onClick())
    expect(createThread).toHaveBeenCalledWith(expect.objectContaining({ workspaceRoot: '/empty',
      separateDraft: true, forceNew: true, agentSurface: 'code' }))
    expect(useChatStore.getState().route).toBe('chat')
    expect(usePrintLaunch.getState().pending).toEqual({ workspaceRoot: '/empty', threadId: 'print-test',
      documentId: threadDocumentId('print-test'), ...(choice === 'brief' ? {} : { artifactId: 'plate-id' }) })
    const draft = composerDraftFor('thread:print-test').getState().text
    if (choice === 'brief') {
      expect(run).not.toHaveBeenCalled()
      expect(draft).toBe(i18n.t('common:print3dDraft'))
    } else {
      expect(run).toHaveBeenCalledWith(expect.objectContaining({ scultaOnly: true,
        starterTitle: choice === 'plate' ? i18n.t('common:scultaStarter') : undefined }))
      expect(draft).toBe('')
    }
    expect(sendMessage).not.toHaveBeenCalled()
  })

  async function startIsolatedPrint(choice: string) {
    const write = vi.fn().mockResolvedValue({ ok: true })
    Object.assign(window.kunGui, { createWorkspaceDirectory: write, createWorkspaceFile: write, writeWorkspaceFile: write,
      readWorkspaceFile: vi.fn().mockResolvedValue({ ok: false, code: 'not_found' }),
      pickDesignModel: vi.fn().mockResolvedValue({ ok: true, name: 'part.sculta', sculta: SCULTA_STARTER }) })
    const thread = { id: 'print-test', workspace: '/empty' } as typeof originalChat.threads[number]
    useChatStore.setState({ route: 'artifacts', activeThreadId: null,
      composerProjectDefaults: { workspaceRoot: '/empty', revision: '1', value: { isolation: 'worktree' } },
      createThread: async () => {
        useChatStore.setState({ activeThreadId: thread.id, threads: [thread] })
        return thread.id
      } })
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '/empty' })) })
    await act(async () => view!.root.findByProps({ 'data-artifact-new': 'design-print' }).props.onClick())
    await act(async () => view!.root.findByProps({ 'data-print-entry': choice }).props.onClick())
    const prep = { workspaceId: 'wt', ownerThreadId: thread.id, sourceRoot: '/empty', state: 'ready' as const, path: '/isolated' }
    await act(async () => { useTaskWorkspaceStore.setState({ prepByThread: { [thread.id]: prep } }) })
    expect(write).not.toHaveBeenCalled()
    expect(usePrintLaunch.getState().pending).toBeNull()
    expect(composerDraftFor('thread:print-test').getState().text).toBe('')
    return { write, thread, prep }
  }

  it.each(['brief', 'plate', 'file'])('waits for the thread binding before starting %s', async choice => {
    const { write, thread, prep } = await startIsolatedPrint(choice)
    await act(async () => {
      useChatStore.setState({ threads: [{ ...thread, workspace: prep.path, taskWorkspaceId: prep.workspaceId }] })
      useTaskWorkspaceStore.setState({ prepByThread: { [thread.id]: { ...prep, bound: true } } })
    })
    expect(usePrintLaunch.getState().pending).toMatchObject({ workspaceRoot: prep.path, threadId: thread.id })
    if (choice === 'brief') {
      expect(write).not.toHaveBeenCalled()
      expect(composerDraftFor('thread:print-test').getState().text).toBe(i18n.t('common:print3dDraft'))
    } else {
      expect(write).toHaveBeenCalledTimes(5)
      for (const [input] of write.mock.calls) expect(input.workspaceRoot).toBe(prep.path)
    }
  })

  it('does not open a stale brief after the selected library project changes', async () => {
    const { thread, prep } = await startIsolatedPrint('brief')
    await act(async () => view!.update(createElement(DesignModelImportRow, { project: '/active' })))
    await act(async () => {
      useChatStore.setState({ threads: [{ ...thread, workspace: prep.path, taskWorkspaceId: prep.workspaceId }] })
    })
    expect(composerDraftFor('thread:print-test').getState().text).toBe('')
    expect(usePrintLaunch.getState().pending).toBeNull()
  })

  it.each(['failure', 'thread', 'project', 'source', 'replaced'])('never publishes on %s while waiting for isolation', async reason => {
    const { write, thread, prep } = await startIsolatedPrint('plate')
    await act(async () => {
      if (reason === 'failure') useTaskWorkspaceStore.setState({ prepByThread: { [thread.id]: { ...prep, state: 'failed' } } })
      if (reason === 'thread') useChatStore.setState({ activeThreadId: 'other' })
      if (reason === 'replaced') useTaskWorkspaceStore.setState({ prepByThread: { [thread.id]: { ...prep, workspaceId: 'new' } } })
      if (reason === 'project') useChatStore.setState({ workspaceRoot: '/other' })
      if (reason === 'source') useChatStore.setState({ threads: [{ ...thread, taskWorkspaceId: prep.workspaceId }] })
      useChatStore.setState({ activeThreadId: thread.id, workspaceRoot: '/active',
        threads: [{ ...thread, workspace: prep.path, taskWorkspaceId: prep.workspaceId }] })
      useTaskWorkspaceStore.setState({ prepByThread: { [thread.id]: { ...prep, bound: true } } })
    })
    expect(write).not.toHaveBeenCalled()
    expect(usePrintLaunch.getState().pending).toBeNull()
    expect(useChatStore.getState().route).toBe('artifacts')
  })

  it('starts an editable plate in the selected library project, without opening the picker', async () => {
    const run = vi.spyOn(importer, 'importDesignModel').mockResolvedValue(null)
    await act(async () => { view = create(createElement(DesignModelImportRow, { project: '/empty' })) })
    await act(async () => view!.root.findByProps({ 'data-artifact-new': 'design-sculta' }).props.onClick())
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      workspaceRoot: '/empty', documentId: null, starterTitle: i18n.t('common:scultaStarter')
    }))
    expect(window.kunGui.pickDesignModel).not.toHaveBeenCalled()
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
