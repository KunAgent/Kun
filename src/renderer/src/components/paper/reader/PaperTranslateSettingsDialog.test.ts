import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import '../../../i18n'
import { PaperTranslateSettingsDialog } from './PaperTranslateSettingsDialog'

const calls = vi.hoisted(() => ({ persist: vi.fn(), update: vi.fn() }))
vi.mock('../../../agent/runtime-client', () => ({ rendererRuntimeClient: { setSettings: calls.persist } }))
vi.mock('../../../store/chat-store', () => {
  const state = { composerModel: '', composerProviderId: '', composerModelGroups: [], loadComposerModels: vi.fn() }
  return { useChatStore: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }) }
})
vi.mock('../../../write/write-workspace-store', () => ({
  useWriteWorkspaceStore: {
    getState: () => ({ paperMode: { translate: { targetLanguage: 'zh', inheritModel: true, providerId: '', model: '' } } }),
    setState: calls.update
  }
}))

it('preserves the translation draft after a failed save and retries the paper only once persistence succeeds', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const onSaved = vi.fn()
  const onClose = vi.fn()
  calls.persist.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({})
  let renderer!: ReactTestRenderer
  try {
    await act(async () => { renderer = create(createElement(PaperTranslateSettingsDialog, { onSaved, onClose })) })
    const submit = () => act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }))
    await act(async () => renderer.root.findByType('select').props.onChange({ target: { value: 'en' } }))
    await submit()
    expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('offline')
    expect(renderer.root.findByType('select').props.value).toBe('en')
    expect(calls.update).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    await submit()
    expect(calls.persist).toHaveBeenLastCalledWith({ write: { paperMode: { translate: expect.objectContaining({ targetLanguage: 'en' }) } } })
    expect(calls.update).toHaveBeenCalledOnce()
    expect(onSaved).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  } finally {
    await act(async () => renderer?.unmount())
    vi.unstubAllGlobals()
  }
})
