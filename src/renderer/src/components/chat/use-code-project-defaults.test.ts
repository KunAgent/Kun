import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import type { AdeProjectDefaultsSnapshot } from '@shared/ade-project-defaults'
import type { AgentProvider } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'
import { captureCodeProjectRouteSnapshot } from '../../store/chat-store-ade-send-snapshot'
import { createNewSendThread } from '../../store/chat-store-thread-send-create'
import type { PreparedThreadSend } from '../../store/chat-store-thread-send-direct-types'
import { codeProjectDefaultsPatch, useCodeProjectDefaults } from './use-code-project-defaults'

const revision = `ade-project-v1:${'a'.repeat(64)}`
const snapshot: AdeProjectDefaultsSnapshot = {
  project: { key: '/repo', sourcePath: '/repo', kind: 'git' },
  revision,
  value: {
    route: { harnessId: 'claude-code', model: 'claude-sonnet', credentialMode: 'native-login' },
    collaborationEnabled: false
  }
}

describe('Code project route projection', () => {
  it('keeps Ultra on a draft when Kun project defaults refresh and clears it on an external route', () => {
    const state = { ...useChatStore.getState(), workspaceRoot: '/repo', activeThreadId: null,
      composerRouteExplicitWorkspaceRoot: '', composerReasoningEffort: 'kun-ultra' as const }
    const kun = { ...snapshot, value: { route: { harnessId: 'kun', model: 'model' } } }
    expect(codeProjectDefaultsPatch(state, kun, '/repo').composerReasoningEffort).toBe('kun-ultra')
    expect(codeProjectDefaultsPatch(state, snapshot, '/repo').composerReasoningEffort).not.toBe('kun-ultra')
  })

  it('shows the inherited Agent/model and freezes that project revision on first create', async () => {
    const state = {
      ...useChatStore.getState(), workspaceRoot: '/repo', activeThreadId: null,
      composerModel: 'deepseek-chat', composerProviderId: 'deepseek',
      composerHarnessId: 'kun', composerCredentialMode: '',
      composerRouteExplicitWorkspaceRoot: ''
    }
    const patch = codeProjectDefaultsPatch(state, snapshot, '/repo')
    expect(patch).toMatchObject({
      composerModel: 'claude-sonnet', composerProviderId: '',
      composerHarnessId: 'claude-code', composerCredentialMode: 'native-login'
    })
    const frozen = captureCodeProjectRouteSnapshot({ ...state, ...patch })
    expect(frozen).toMatchObject({ routeIntent: 'inherit', projectDefaultsRevision: revision })

    const createThread = vi.fn(async () => ({ id: 'created' }))
    await createNewSendThread({ createThread } as unknown as AgentProvider, {
      context: { get: () => state, set: vi.fn() },
      generatedTitle: 'Task', composerModel: patch.composerModel,
      composerProviderId: patch.composerProviderId,
      composerHarnessId: patch.composerHarnessId,
      composerCredentialMode: patch.composerCredentialMode,
      codeProjectRoute: frozen,
      requestedAgentSurface: 'code', mode: 'agent'
    } as unknown as PreparedThreadSend, '/repo', false)
    expect(createThread).toHaveBeenCalledWith(expect.objectContaining({
      routeIntent: 'inherit', projectDefaultsRevision: revision,
      harnessId: 'claude-code', model: 'claude-sonnet', credentialMode: 'native-login'
    }))
  })

  it('keeps an earlier user pick and sends it as explicit under the displayed revision', () => {
    const state = {
      ...useChatStore.getState(), workspaceRoot: '/repo', activeThreadId: null,
      composerModel: 'my-model', composerProviderId: 'my-provider',
      composerHarnessId: 'kun', composerCredentialMode: '',
      composerRouteExplicitWorkspaceRoot: '/repo'
    }
    const patch = codeProjectDefaultsPatch(state, snapshot, '/repo')
    expect(patch.composerModel).toBeUndefined()
    expect(patch.composerHarnessId).toBeUndefined()
    expect(captureCodeProjectRouteSnapshot({ ...state, ...patch })).toMatchObject({
      routeIntent: 'explicit', projectDefaultsRevision: revision
    })
  })

  it('does not apply a late project response to a different selected workspace', () => {
    const state = { ...useChatStore.getState(), workspaceRoot: '/other', activeThreadId: null }
    expect(codeProjectDefaultsPatch(state, snapshot, '/repo')).toEqual({})
    expect(captureCodeProjectRouteSnapshot({ ...state,
      composerProjectDefaults: { workspaceRoot: '/repo', revision, value: snapshot.value }
    })).toBeUndefined()
  })
})


describe('Code project defaults bridge availability', () => {
  it.each([undefined, { platform: 'darwin' }])('keeps the composer usable without a settings bridge (%j)', async (kunGui) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('window', { kunGui, addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const settings = vi.spyOn(rendererRuntimeClient, 'getSettings')
    let renderer: ReactTestRenderer | undefined
    function Probe() {
      useCodeProjectDefaults({ enabled: true, activeThreadId: null, workspaceRoot: '' })
      return null
    }
    try {
      await act(async () => { renderer = create(createElement(Probe)) })
      expect(settings).not.toHaveBeenCalled()
    } finally {
      if (renderer) act(() => renderer!.unmount())
      settings.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})
