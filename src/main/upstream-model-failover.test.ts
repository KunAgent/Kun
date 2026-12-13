import { describe, expect, it } from 'vitest'
import { RoutePoolModelClient } from '../../kun/src/adapters/model/route-pool-model-client.js'
import type { ModelFailoverGroup } from '../../kun/src/contracts/model-route-pool.js'
import type { ModelClient } from '../../kun/src/ports/model-client.js'
import { modelListFromSharedConnections } from './upstream-models'

const member = (providerId: string, models: string[], enabled = true) => ({ providerId, models, enabled })
const group: ModelFailoverGroup = {
  providerId: 'a', strategy: 'order',
  members: [member('A', ['shared', 'solo']), member('b', [' SHARED ']), member('sleeping', ['solo'], false)],
  fallbackTargets: []
}
const providers = [
  { id: 'a', models: ['shared', 'solo'], apiKey: 'fixture-must-not-project' },
  { id: 'b', models: ['shared'] }, { id: 'sleeping', models: ['shared', 'solo'] },
  { id: 'fallback', models: ['shared'] }, { id: 'unrelated', models: ['shared'] }
].map((p) => ({ ...p, configured: true, kind: 'http' }))

function catalog(failover: unknown, revision = 1) {
  const result = modelListFromSharedConnections({ schemaVersion: 1, revision, providers, failover })
  if (!result?.ok || !result.modelGroups) throw new Error('Expected a usable model catalog')
  return result.modelGroups
}

function hints(groups: ReturnType<typeof catalog>) {
  return Object.fromEntries(groups.map((entry) => [entry.providerId, entry.failoverQuotaModelIds]))
}

const withFallback = { ...group, fallbackTargets: [{ providerId: 'fallback', modelId: 'shared' }] }

describe('composer provider-failover quota hint', () => {
  it('matches normalized member/model scope, including replacement of a disabled requested member', () => {
    expect(hints(catalog([group]))).toEqual({
      a: ['shared'], b: ['shared'], sleeping: ['shared', 'solo'], fallback: undefined, unrelated: undefined
    })
  })

  it('includes configured cross-model fallback for members, but not fallback-only or unrelated providers', () => {
    const groups = catalog([withFallback])
    expect(hints(groups)).toMatchObject({ a: ['shared', 'solo'], fallback: undefined, unrelated: undefined })
    expect(JSON.stringify(groups)).not.toContain('fixture-must-not-project')
  })

  it('does not hint when the governing group has no targets and does not reuse hints after group removal', () => {
    const noTargets = { ...group, members: [member('a', ['shared'], false)] }
    expect(hints(catalog([noTargets, group])).a).toBeUndefined()
    expect(hints(catalog([group], 4)).a).toEqual(['shared'])
    expect(hints(catalog([], 5)).a).toBeUndefined()
    expect(hints(catalog('invalid', 6)).a).toBeUndefined()
  })

  it('hints at the source whose real adapter dispatches to a peer when its quota is exhausted', async () => {
    const seen: string[] = []
    const direct: ModelClient = { provider: 'fixture', model: 'shared', async *stream(request) {
      seen.push(`${request.providerId}/${request.model}`)
      yield { kind: 'assistant_text_delta', text: 'success' }
      yield { kind: 'completed', stopReason: 'stop' }
    } }
    const active = { ...group, members: [member('a', ['shared']), member('b', ['shared'])] }
    const now = Date.now()
    const client = new RoutePoolModelClient(direct, [], () => ({ id: 'shared', supportsToolCalling: true,
      inputModalities: ['text'], outputModalities: ['text'], messageParts: ['text'] }), undefined, () => now)
    client.replaceFailoverGroups([active])
    client.setQuotaLookup((providerId) => providerId === 'a' ? {
      providerId, providerName: providerId, status: 'available', updatedAt: new Date(now).toISOString(),
      metrics: [{ id: 'quota', label: 'Remaining', unit: 'percent', remaining: 0 }]
    } : undefined)
    const chunks = []
    for await (const chunk of client.stream({ model: 'shared', providerId: 'a', threadId: 'thread', turnId: 'turn',
      prefix: [], history: [], tools: [], abortSignal: new AbortController().signal })) chunks.push(chunk)
    expect(chunks).toContainEqual(expect.objectContaining({ kind: 'completed' }))
    expect(seen).toEqual(['b/shared'])
    expect(hints(catalog([active])).a).toEqual(['shared'])
  })
})
