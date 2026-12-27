import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defaultKunRuntimeSettings,
  type AppSettingsV1
} from '@shared/app-settings'
import { KunRuntimeProvider } from './kun-runtime'
import { rendererRuntimeClient } from './runtime-client'

afterEach(() => {
  rendererRuntimeClient.invalidateSettings()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('KunRuntimeProvider Design profile', () => {
  it('reports only a local capability bit, not installation details or a stale detection', async () => {
    const status = vi.fn().mockResolvedValueOnce({ engine: 'Blender', version: '4.5' })
      .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('IPC unavailable'))
    vi.stubGlobal('window', { kunGui: { blenderStatus: status } })
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      agents: { kun: defaultKunRuntimeSettings() }
    } as AppSettingsV1)
    const requests: Record<string, unknown>[] = []
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(async (_path, _method, body) => {
      requests.push(JSON.parse(body ?? '{}'))
      return { ok: true, status: 202, body: JSON.stringify({ threadId: 'thr', turnId: 't', userMessageItemId: 'it' }) }
    })
    const runtime = new KunRuntimeProvider()
    for (const agentSurface of ['code', 'design', 'design', 'write'] as const) {
      await runtime.sendUserMessage('thr', 'studio scene', { agentSurface })
    }
    expect(status).toHaveBeenCalledTimes(3)
    expect(requests.map(body => body.guiBlender)).toEqual([true, undefined, undefined, undefined])
    expect(JSON.stringify(requests)).not.toContain('4.5')
  })

  it('sends and restores the immutable task contract', async () => {
    const submitted = {
      version: 1 as const,
      documentTarget: { documentId: 'doc_task', boardArtifactId: 'board_task' },
      outputMedium: 'image' as const,
      target: 'app' as const,
      preset: 'material' as const,
      context: { tone: ['bold'] }
    }
    const locked = { ...submitted, lockedAtTurnId: 'turn_design' }
    const designImagePlacementTarget = {
      shapeId: 'hero_holder', expectedHolderKind: 'implicit-rect' as const
    }
    vi.spyOn(rendererRuntimeClient, 'getSettings').mockResolvedValue({
      agents: { kun: defaultKunRuntimeSettings() }
    } as AppSettingsV1)
    vi.spyOn(rendererRuntimeClient, 'runtimeRequest').mockImplementation(
      async (path: string, method?: string, body?: string) => {
        expect(path).toBe('/v1/threads/thr_design/turns')
        expect(method).toBe('POST')
        expect(JSON.parse(body ?? '{}')).toMatchObject({
          prompt: 'Create an app illustration',
          agentSurface: 'design',
          designProfile: submitted,
          designDocumentTarget: submitted.documentTarget,
          designImagePlacementTarget
        })
        return {
          ok: true,
          status: 202,
          body: JSON.stringify({
            threadId: 'thr_design',
            turnId: 'turn_design',
            userMessageItemId: 'item_design',
            agentSurface: 'design',
            designProfile: locked,
            designDocumentTarget: submitted.documentTarget
          })
        }
      }
    )

    await expect(new KunRuntimeProvider().sendUserMessage(
      'thr_design',
      'Create an app illustration',
      {
        agentSurface: 'design',
        designProfile: submitted,
        designDocumentTarget: submitted.documentTarget,
        designImagePlacementTarget
      }
    )).resolves.toMatchObject({
      agentSurface: 'design',
      designProfile: locked,
      designDocumentTarget: submitted.documentTarget
    })
  })
})
