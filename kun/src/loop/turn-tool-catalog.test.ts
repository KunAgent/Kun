import { createHash } from 'node:crypto'
import { buildToolCatalogFingerprint, toolCatalogDigest } from '../cache/tool-catalog-fingerprint.js'
import { describe, expect, it } from 'vitest'
import type { ListedTool } from './turn-tool-catalog.js'
import { TurnToolCatalogFreezer } from './turn-tool-catalog.js'

describe('TurnToolCatalogFreezer', () => {
  it('keeps legacy hashes, reuses immutable snapshots and rechecks nested live changes', () => {
    const live = [tool('write'), tool('read', { path: { type: 'string' } })]
    const { tools, snapshot } = new TurnToolCatalogFreezer().resolve('t', 'u', live)
    const legacy = [
      { name: 'read', description: 'read tool', inputSchema: { properties: { path: { type: 'string' } }, type: 'object' } },
      { name: 'write', description: 'write tool', inputSchema: { properties: {}, type: 'object' } }
    ]
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
    expect(snapshot.fingerprint).toBe(hash(legacy))
    expect(snapshot.toolHashes.read).toBe(hash(legacy[0]))
    expect(Object.isFrozen(tools[1].inputSchema.properties)).toBe(true)
    expect(toolCatalogDigest(tools)).toBe(snapshot.fingerprint)
    expect(toolCatalogDigest(live)).toBe(snapshot.fingerprint)
    Object.assign(live[1].inputSchema.properties as object, { newField: true })
    expect(toolCatalogDigest(live)).not.toBe(snapshot.fingerprint)
    expect(buildToolCatalogFingerprint(tools)).toEqual(snapshot)
  })

  it('checks membership on every digest, even on a reused array or a mixed mutable catalog', () => {
    const { tools } = new TurnToolCatalogFreezer().resolve('t', 'u', [tool('a'), tool('b')])
    const list = [...tools]
    const initial = toolCatalogDigest(list)
    expect(toolCatalogDigest([...list])).toBe(initial)
    list.pop()
    expect(toolCatalogDigest(list)).not.toBe(initial)
    list.push(tool('b'))
    expect(toolCatalogDigest(list)).toBe(initial)
    list[1].inputSchema.properties = { changed: true }
    expect(toolCatalogDigest(list)).not.toBe(initial)
    list[1] = tools[1]
    expect(toolCatalogDigest(list)).toBe(initial)
  })

  it('deep-freezes schemas within a turn and reports drift once per live version', () => {
    const freezer = new TurnToolCatalogFreezer()
    const tools = [tool('read', { path: { type: 'string' } })]
    const first = freezer.resolve('thread-1', 'turn-1', tools)

    const liveProperties = tools[0].inputSchema.properties as Record<string, unknown>
    liveProperties.extra = { type: 'boolean' }
    const changed = freezer.resolve('thread-1', 'turn-1', tools)
    const repeated = freezer.resolve('thread-1', 'turn-1', tools)

    expect(changed.pendingDrift.kind).toBe('breaking')
    expect(repeated.pendingDrift.kind).toBe('none')
    expect(changed.tools[0].inputSchema).toEqual(first.tools[0].inputSchema)
    expect(JSON.stringify(changed.tools[0].inputSchema)).not.toContain('extra')
  })

  it('adopts the current catalog at the start of a new turn', () => {
    const freezer = new TurnToolCatalogFreezer()
    const initial = [tool('read')]
    freezer.resolve('thread-1', 'turn-1', initial)

    const next = freezer.resolve('thread-1', 'turn-2', [...initial, tool('search')])

    expect(next.pendingDrift.kind).toBe('none')
    expect(next.tools.map((entry) => entry.name)).toEqual(['read', 'search'])
  })

  it('classifies a pure addition without changing the frozen list', () => {
    const freezer = new TurnToolCatalogFreezer()
    const initial = [tool('read')]
    freezer.resolve('thread-1', 'turn-1', initial)

    const changed = freezer.resolve('thread-1', 'turn-1', [...initial, tool('search')])

    expect(changed.pendingDrift.kind).toBe('additive')
    expect(changed.tools.map((entry) => entry.name)).toEqual(['read'])
    expect(changed.pendingCatalog?.toolNames).toEqual(['read', 'search'])
  })

  it('adopts a new catalog for an explicit policy scope within the same turn', () => {
    const freezer = new TurnToolCatalogFreezer()
    freezer.resolve('thread-1', 'turn-1', [tool('load_skill')], 'skills:base')

    const activated = freezer.resolve(
      'thread-1',
      'turn-1',
      [tool('load_skill'), tool('example_skill_run')],
      'skills:example-skill'
    )

    expect(activated.pendingDrift.kind).toBe('none')
    expect(activated.tools.map((entry) => entry.name)).toEqual(['load_skill', 'example_skill_run'])
  })
})

function tool(name: string, properties: Record<string, unknown> = {}): ListedTool {
  return {
    name,
    description: `${name} tool`,
    inputSchema: { type: 'object', properties }
  }
}
