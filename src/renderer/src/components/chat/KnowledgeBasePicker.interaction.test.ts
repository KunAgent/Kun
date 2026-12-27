/** @vitest-environment jsdom */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import { readComposerDraft, setComposerDraft } from '../../store/composer-draft-store'
import type { ChatState } from '../../store/chat-store-types'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { KnowledgeBasePicker } from './KnowledgeBasePicker'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key })
}))

const originalChatState = useChatStore.getState()
const originalWriteState = useWriteWorkspaceStore.getState()

function setReactActEnvironment(value: boolean): void {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
    .IS_REACT_ACT_ENVIRONMENT = value
}

describe('KnowledgeBasePicker interactions', () => {
  let container: HTMLDivElement
  let root: Root
  let setError: ReturnType<typeof vi.fn<ChatState['setError']>>
  let setMounts: ReturnType<typeof vi.fn<ChatState['setThreadKnowledgeBases']>>
  let openWrite: ReturnType<typeof vi.fn<ChatState['openWrite']>>

  beforeEach(() => {
    setReactActEnvironment(true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    setError = vi.fn<ChatState['setError']>()
    setMounts = vi.fn<ChatState['setThreadKnowledgeBases']>(async () => true)
    openWrite = vi.fn<ChatState['openWrite']>(async () => undefined)
    useChatStore.setState({
      activeThreadId: 'thr_1',
      threads: [{
        id: 'thr_1',
        title: 'Knowledge task',
        workspace: '/workspace/code',
        model: 'test',
        mode: 'agent',
        status: 'idle',
        updatedAt: 'now',
        knowledgeBases: [{
          id: 'kb_docs',
          root: '/workspace/docs',
          name: 'Docs',
          source: 'write-workspace',
          access: 'read-only'
        }]
      }],
      knowledgeBaseStatuses: {},
      busy: false,
      runtimeConnection: 'ready',
      refreshThreadKnowledgeBases: vi.fn(async () => undefined),
      setThreadKnowledgeBases: setMounts,
      reindexThreadKnowledgeBase: vi.fn(async () => true),
      openWrite,
      setError
    })
    useWriteWorkspaceStore.setState({
      workspaceRoot: '/workspace/other',
      workspaceRoots: ['/workspace/other'],
      settingsError: null
    })
    Object.defineProperty(window, 'kunGui', {
      configurable: true,
      value: {
        pickWorkspaceDirectory: vi.fn(async () => ({ canceled: true }))
      }
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    useChatStore.setState(originalChatState, true)
    useWriteWorkspaceStore.setState(originalWriteState, true)
    vi.restoreAllMocks()
    setReactActEnvironment(false)
  })

  it('previews URLs, writes only after explicit selection, reindexes and adds a comparison to the draft', async () => {
    // jsdom has HTMLDialogElement, but does not implement the top layer.
    const dialog = HTMLDialogElement.prototype
    const { showModal, close } = dialog
    Object.assign(dialog, { showModal: vi.fn(), close: vi.fn() })
    const originalDraft = readComposerDraft()
    setComposerDraft('Keep my notes')
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      write: { defaultWorkspaceRoot: '/workspace/docs', activeWorkspaceRoot: '', workspaces: ['/unmounted'] }
    } as never)
    const create = vi.fn(async () => ({ ok: true, path: 'new.md' }))
    const read = vi.fn(async ({ url }: { url: string }) => ({ ok: true, page: {
      sourceId: url, url, finalUrl: url, title: 'Read me', retrievedAt: '2026-05-04', truncated: false,
      text: '**Body** ![icon](https://example.com/img.png)', reading: { extractor: 'webxtract', format: 'markdown', contentHash: 'a'.repeat(64) }
    } }))
    Object.assign(window.kunGui, { readWebPage: read, createWorkspaceFile: create })
    const click = async (selector: string) => act(async () => {
      const el = document.querySelector<HTMLButtonElement>(selector)!
      el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      el.click()
    })
    try {
      await act(async () => root.render(createElement(KnowledgeBasePicker)))
      await click('[title="knowledgeBaseTitle"]')
      await click('[title="readerImport"]')
      await act(async () => { await vi.dynamicImportSettled() })
      const textarea = document.querySelector<HTMLTextAreaElement>('dialog textarea')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'https://one.org\nhttps://two.org')
        textarea.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('dialog textarea + div button')
      expect(read).toHaveBeenCalledTimes(2)
      expect(document.querySelector('dialog article strong')?.textContent).toBe('Body')
      expect(document.querySelector('dialog article img')).toBeNull()
      expect(create).not.toHaveBeenCalled()
      const button = (name: string) => [...document.querySelectorAll('dialog button')].find(b => b.textContent === name) as HTMLButtonElement
      expect(button('readerClipAll').disabled).toBe(true)
      const destination = document.querySelector<HTMLSelectElement>('[aria-label="readerDestination"]')!
      expect([...destination.options].map(o => o.value)).toEqual(['', '/workspace/docs'])
      await act(async () => {
        destination.value = '/workspace/docs'
        destination.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => button('readerClipAll').click())
      expect(create).toHaveBeenCalledOnce()
      expect(useChatStore.getState().reindexThreadKnowledgeBase).toHaveBeenCalledWith('thr_1', 'kb_docs')
      expect(readComposerDraft()).toBe('Keep my notes')
      await act(async () => button('readerCompare').click())
      expect(readComposerDraft()).toMatch(/^Keep my notes[\s\S]*readerAskCompare[\s\S]*readerBoundary[\s\S]*duplicateOf/)
      expect(document.querySelector('dialog')).toBeNull()
    } finally {
      await act(async () => root.render(null))
      Object.assign(dialog, { showModal, close })
      setComposerDraft(originalDraft)
    }
  })

  it('keeps mounted roots visible and contains configured-workspace load failures', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockRejectedValue(new Error('settings unavailable'))
    await act(async () => root.render(createElement(KnowledgeBasePicker)))

    const trigger = container.querySelector<HTMLButtonElement>('[title="knowledgeBaseTitle"]')
    await act(async () => {
      trigger?.click()
      await Promise.resolve()
    })

    expect(container.textContent).toContain('/workspace/docs')
    expect(setError).toHaveBeenCalledWith('settings unavailable')
  })

  it('does not mount a picked directory when adding it to Work fails', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      write: {
        defaultWorkspaceRoot: '/workspace/other',
        activeWorkspaceRoot: '/workspace/other',
        workspaces: ['/workspace/other']
      }
    } as never)
    vi.mocked(window.kunGui.pickWorkspaceDirectory).mockResolvedValue({
      canceled: false,
      path: '/workspace/new-docs'
    })
    const addWriteWorkspace = vi.fn(async () => {
      useWriteWorkspaceStore.setState({ settingsError: 'could not save Work settings' })
    })
    useWriteWorkspaceStore.setState({ addWriteWorkspace })
    await act(async () => root.render(createElement(KnowledgeBasePicker)))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[title="knowledgeBaseTitle"]')?.click()
      await Promise.resolve()
    })
    const addButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('knowledgeBaseAddDirectory'))

    await act(async () => {
      addButton?.click()
      await Promise.resolve()
    })

    expect(addWriteWorkspace).toHaveBeenCalledWith('/workspace/new-docs')
    expect(setMounts).not.toHaveBeenCalled()
    expect(setError).toHaveBeenCalledWith('could not save Work settings')
  })

  it('does not leave the picker or open Work when workspace activation fails', async () => {
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      write: {
        defaultWorkspaceRoot: '/workspace/other',
        activeWorkspaceRoot: '/workspace/other',
        workspaces: ['/workspace/other', '/workspace/docs']
      }
    } as never)
    const selectWriteWorkspace = vi.fn(async () => {
      useWriteWorkspaceStore.setState({ settingsError: 'could not activate Work workspace' })
    })
    useWriteWorkspaceStore.setState({ selectWriteWorkspace })
    await act(async () => root.render(createElement(KnowledgeBasePicker)))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[title="knowledgeBaseTitle"]')?.click()
      await Promise.resolve()
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[title="knowledgeBaseOpenWrite"]')?.click()
      await Promise.resolve()
    })

    expect(selectWriteWorkspace).toHaveBeenCalledWith('/workspace/docs')
    expect(openWrite).not.toHaveBeenCalled()
    expect(container.textContent).toContain('/workspace/docs')
    expect(setError).toHaveBeenCalledWith('could not activate Work workspace')
  })
})
