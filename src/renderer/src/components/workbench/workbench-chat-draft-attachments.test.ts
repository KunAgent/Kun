// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CoreRuntimeInfoJson } from '../../agent/kun-contract'
import { createEmptyDocument } from '../../design/canvas/canvas-types'
import { useChatStore } from '../../store/chat-store'
import { forgetThreadComposerDraft } from '../../store/composer-drafts'
import { useWorkbenchAttachmentRuntime } from './useWorkbenchAttachmentRuntime'
import { useWorkbenchFileTreeController } from './useWorkbenchFileTreeController'

it('keeps a late clipboard upload, file references and upload status in their original conversation', async () => {
  const previous = useChatStore.getState()
  const root = createRoot(document.createElement('div'))
  let finish!: (result: unknown) => void
  const uploadRuntimeImageAttachment = vi.fn(() => new Promise((resolve) => { finish = resolve }))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('kunGui', { platform: 'darwin', uploadRuntimeImageAttachment })
  let files!: ReturnType<typeof useWorkbenchFileTreeController>
  let images!: ReturnType<typeof useWorkbenchAttachmentRuntime>
  function Harness() {
    const activeThreadId = useChatStore((state) => state.activeThreadId)
    const context = { activeThreadId, workspaceRoot: '/repo', route: 'chat', threads: [], rightPanelMode: null }
    files = useWorkbenchFileTreeController({
      ...context, activeSkillWorkspace: '/repo', filePreviewTarget: null,
      setFilePreviewTarget: vi.fn(), setRightPanelMode: vi.fn()
    })
    images = useWorkbenchAttachmentRuntime({
      ...context, canvasDocument: createEmptyDocument(), canvasSelectedIds: new Set(),
      composerMode: 'agent', selectedModelSupportsImageInput: true, modelUnsupportedMessage: '',
      runtimeConnection: 'ready', runtimeInfo: {
        capabilities: { attachments: { available: true }, web: { fetch: {}, search: {} } }
      } as CoreRuntimeInfoJson
    })
    return null
  }
  const select = async (activeThreadId: string) => {
    await act(async () => useChatStore.setState({ activeThreadId }))
  }
  const fileA = { path: '/repo/a.ts', name: 'a.ts', relativePath: 'a.ts' }
  const fileB = { path: '/repo/b.ts', name: 'b.ts', relativePath: 'b.ts' }
  try {
    useChatStore.setState({ route: 'chat', activeThreadId: 'upload-a', workspaceRoot: '/repo' })
    await act(async () => root.render(createElement(Harness)))
    let pending!: Promise<void>
    await act(async () => {
      files.addComposerFileReference(fileA)
      pending = images.handlePasteClipboardImage()
    })
    expect(images.attachmentUploadBusy).toBe(true)
    expect(uploadRuntimeImageAttachment).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'upload-a' }))
    await select('upload-b')
    expect(images.attachmentUploadBusy).toBe(false)
    expect(files.composerFileReferences).toEqual([])
    await act(async () => {
      files.addComposerFileReference(fileB)
      finish({
        ok: true, attachment: { id: 'img-a', name: 'a.png', mimeType: 'image/png' },
        preview: { mimeType: 'image/png', dataBase64: 'YWJj' }
      })
      await pending
    })
    expect(images.composerAttachments).toEqual([])
    expect(files.composerFileReferences).toEqual([fileB])
    await select('upload-a')
    expect(images.attachmentUploadBusy).toBe(false)
    expect(images.composerAttachments.map((item) => item.id)).toEqual(['img-a'])
    expect(files.composerFileReferences).toEqual([fileA])
    await act(async () => {
      files.clearComposerFileReferences()
      images.clearComposerAttachments()
    })
    await select('upload-b')
    expect(files.composerFileReferences).toEqual([fileB])
  } finally {
    await act(async () => root.unmount())
    useChatStore.setState(previous)
    forgetThreadComposerDraft('upload-a')
    forgetThreadComposerDraft('upload-b')
    vi.unstubAllGlobals()
  }
})
