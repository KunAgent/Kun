import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, create } from 'react-test-renderer'
import { extensionWorkbenchClient } from '../../extensions/extension-workbench-client'
import { consumePendingLocalProviderSettingsKey } from '../../lib/launch-local-provider-chat'
import { useChatStore } from '../../store/chat-store'
import type { ChatBlock } from '../../agent/types'
import { candidateExtensionKey } from '../settings-section-providers-local-extensions'
import {
  LocalProviderInstallBanner,
  selectRelevantPendingCandidate,
  threadRelatesToLocalProvider
} from './LocalProviderInstallBanner'

const initialStoreState = useChatStore.getState()

afterEach(() => {
  useChatStore.setState(initialStoreState)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('LocalProviderInstallBanner', () => {
  it('detects threads related to local-model-provider and selects matching pending candidate', () => {
    const blocks: ChatBlock[] = [
      { id: 'u1', kind: 'user', text: '帮我接入本机 8080 模型' },
      {
        id: 't1',
        kind: 'tool',
        summary: 'Write local-providers/qwen-local/kun-extension.json',
        status: 'success',
        filePath: '/Users/tester/.kun/default_workspace/local-providers/qwen-local/kun-extension.json'
      },
      { id: 'a1', kind: 'assistant', text: '已在 local-providers/qwen-local/ 生成 kun-extension.json' }
    ]
    expect(threadRelatesToLocalProvider(blocks)).toBe(true)
    expect(threadRelatesToLocalProvider([{ id: 'u2', kind: 'user', text: '你好' }])).toBe(false)

    const picked = selectRelevantPendingCandidate([
      {
        path: '/Users/tester/.kun/default_workspace/local-providers/other',
        relativeDirectory: 'local-providers/other',
        directoryName: 'other',
        displayName: 'Other',
        activationEvents: [],
        permissions: [],
        providerIds: ['other'],
        modelCount: 1,
        valid: true
      },
      {
        path: '/Users/tester/.kun/default_workspace/local-providers/qwen-local',
        relativeDirectory: 'local-providers/qwen-local',
        directoryName: 'qwen-local',
        extensionId: 'local.qwen-local',
        displayName: 'Qwen Local',
        activationEvents: ['onModelProvider:qwen-local'],
        permissions: ['providers.register'],
        providerIds: ['qwen-local'],
        modelCount: 2,
        valid: true
      }
    ], blocks)
    expect(picked?.directoryName).toBe('qwen-local')
  })

  it('renders ready banner after a settled turn and jumps straight into Provider Settings for that candidate', async () => {
    const openSettings = vi.fn()
    const candidatePath = '/Users/tester/.kun/default_workspace/local-providers/qwen-local'
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      kunGui: {
        extensionListLocalProviderCandidates: vi.fn()
      }
    })
    vi.spyOn(extensionWorkbenchClient, 'listLocalProviderCandidates').mockResolvedValue({
      rootDirectory: '/Users/tester/.kun/default_workspace/local-providers',
      candidates: [{
        path: candidatePath,
        relativeDirectory: 'local-providers/qwen-local',
        directoryName: 'qwen-local',
        extensionId: 'local.qwen-local',
        displayName: 'Qwen Local',
        version: '0.1.0',
        main: 'extension.mjs',
        activationEvents: ['onModelProvider:qwen-local'],
        permissions: ['providers.register'],
        providerIds: ['qwen-local'],
        modelCount: 2,
        valid: true
      }]
    })
    vi.spyOn(extensionWorkbenchClient, 'listExtensions').mockResolvedValue([])
    const openDirSpy = vi.spyOn(extensionWorkbenchClient, 'openLocalProviderDirectory').mockResolvedValue({ ok: true })

    useChatStore.setState({
      openSettings,
      blocks: [
        { id: 'u1', kind: 'user', text: '/skill:local-model-provider 接入本机 8080' },
        { id: 'a1', kind: 'assistant', text: '已在 local-providers/qwen-local/ 生成扩展包' }
      ]
    })

    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(
        createElement(LocalProviderInstallBanner, {
          route: 'chat',
          side: false,
          busy: false,
          activeThreadId: 'thr_1',
          workspaceRoot: '/Users/tester/.kun/default_workspace',
          zh: true
        })
      )
      await Promise.resolve()
    })

    expect(renderer.root.findByProps({ 'data-testid': 'local-provider-install-banner' })).toBeTruthy()

    const openDirBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-banner-open-dir' })
    act(() => { openDirBtn.props.onClick() })
    expect(openDirSpy).toHaveBeenCalledWith(candidatePath)

    const installBtn = renderer.root.findByProps({ 'data-testid': 'local-provider-banner-open-settings' })
    act(() => { installBtn.props.onClick() })
    expect(openSettings).toHaveBeenCalledWith('providers')
    expect(consumePendingLocalProviderSettingsKey()).toBe(candidateExtensionKey(candidatePath))

    act(() => { renderer.unmount() })
  })
})
