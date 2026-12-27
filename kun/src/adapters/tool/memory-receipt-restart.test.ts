import { expect, it } from 'vitest'
import { backends, replayFixture } from '../../memory/memory-longitudinal.test-support.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { LocalToolHost } from './local-tool-host.js'
import { buildMemoryToolProviders } from './memory-tool-provider.js'

it.each(backends)('%s returns only a deletion receipt in host results, including after restart', async backend => {
  const f = await replayFixture()
  let store = await f.open(backend)
  const id = 'receipt_probe'
  await store.createWithId(id, { ...f.access, scope: 'workspace', content: 'old-private-body',
    sources: [{ kind: 'user', trust: 'explicit-user', excerpt: 'private-evidence' }] })
  await store.update(id, { expectedRevision: 1, content: 'edited-private-body' }, f.access)
  await store.timeline(id, { action: 'commit', expectedRevision: 2, operationId: 'op_commit',
    reason: 'private-reason', change: { kind: 'set', content: 'current-private-body' } }, f.access)
  const ctx: ToolHostContext = { ...f.access, memoryPolicy: { enabled: true, scopes: ['workspace'] },
    threadId: 'receipt_probe', turnId: 'turn_one', approvalPolicy: 'on-request',
    abortSignal: new AbortController().signal, awaitApproval: async () => 'allow' }
  async function forget(n: number) {
    const host = new LocalToolHost({ tools: [...buildMemoryToolProviders(store)[0].tools] })
    const result = await host.execute({ callId: `call_${n}`, toolName: 'memory_delete',
      arguments: { id, expectedRevision: 3 } }, ctx)
    expect(JSON.stringify(result)).not.toMatch(/private-|history|correctedFrom|excerpt|sources/)
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected a tool_result')
    return result.item.output
  }
  const first = await forget(1)
  expect(first).toEqual({ memory: { id, revision: 4, scope: 'workspace', deletedAt: expect.any(String) } })
  expect(await forget(2)).toEqual(first)
  store = await f.open(backend)
  expect(await forget(3)).toEqual(first)
  expect(await store.retrieve({ ...f.access, query: 'current-private-body', limit: 2 })).toEqual([])
})
