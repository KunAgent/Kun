import { mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FastContextFileBodySummary, ToolHostContext } from '../../ports/tool-host.js'
import './local-tool-host.js'
import { createReadLocalTool } from './builtin-read-tool.js'
import { createGrepLocalTool } from './builtin-search-tools.js'
import { fastContextSearchBounds } from './fast-context-search-bounds.js'
import { readFileBodySummary } from './fast-context-shortlist-helpers.js'
import { retrievalScope, sourceLines } from './local-retrieval-cache.js'

const time = new Date('2025-01-01T00:00:00Z')
const name = 'file.ts'
let context: ToolHostContext
let path: string

beforeEach(async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'kun-retrieval-'))
  context = {
    workspace, threadId: 'thread', turnId: 'turn', approvalPolicy: 'auto', sandboxMode: 'workspace-write',
    actingModelRoute: { model: 'local', providerId: 'provider', accountId: 'one' },
    abortSignal: new AbortController().signal, awaitApproval: async () => 'deny'
  }
  path = join(workspace, name)
})

afterEach(async () => { await rm(context.workspace, { recursive: true, force: true }) })

describe('local retrieval reuse', () => {
  it('reuses split lines but isolates workspace, account, sandbox, child and turn', () => {
    const lines = (changes: Partial<ToolHostContext>) => sourceLines(
      retrievalScope({ ...context, ...changes }, context.workspace), path, Buffer.from('one\r\ntwo')
    )
    const first = lines({})
    expect(lines({})).toBe(first)
    expect(lines({ workspace: 'elsewhere' })).not.toBe(first)
    expect(lines({ actingModelRoute: { ...context.actingModelRoute!, accountId: 'two' } })).not.toBe(first)
    expect(lines({ sandboxMode: 'danger-full-access' })).not.toBe(first)
    expect(lines({ allowedReadPaths: [name] })).not.toBe(first)
    expect(lines({ fastContext: true })).not.toBe(first)
    expect(lines({ turnId: 'next' })).not.toBe(first)
    expect(lines({ runtimeDataDir: 'other' })).not.toBe(first)
  })

  it('bounds both retained entries and line-heavy inputs', () => {
    const scope = retrievalScope(context, context.workspace)
    const get = (key: string) => sourceLines(scope, key, Buffer.from('line'))
    const first = get('first')
    const second = get('second')
    for (let i = 0; i < 62; i++) get(String(i))
    expect(get('first')).toBe(first)
    get('new')
    expect(get('second')).not.toBe(second)
    const huge = Buffer.alloc(70_000, '\n')
    const lines = sourceLines(scope, path, huge)
    expect(sourceLines(scope, path, huge)).not.toBe(lines)
  })

  it('shares decoding across read and grep while checking revisions, limits and permissions on each call', async () => {
    const read = createReadLocalTool()
    const grep = createGrepLocalTool({ rgExecutableCandidates: [] })
    const scope = retrievalScope(context, context.workspace)
    const old = Buffer.from('one\r\nold\r\nend')
    await writeFile(path, old)
    await utimes(path, time, time)
    const first = await read.execute({ path: name, limit: 1 }, context)
    const revision = (first.output as { revision: string }).revision
    const next = { path: name, expected_revision: revision, offset: 2, limit: 1 }
    expect((await read.execute(next, context)).output).toMatchObject({ content: 'old', next_offset: 3 })
    const lines = sourceLines(scope, path, old)
    const args = { pattern: 'old', context: 1 }
    expect((await grep.execute(args, context)).output).toMatchObject({
      matches: [{ text: 'old', context_before: ['one'], context_after: ['end'] }]
    })
    expect(sourceLines(scope, path, old)).toBe(lines)
    const strict = createGrepLocalTool({ rgExecutableCandidates: [], maxTotalBytes: 5 })
    expect((await strict.execute(args, context)).output).toMatchObject({ matches: [], scan_byte_limit_reached: true })
    expect((await read.execute(next, { ...context, allowedReadPaths: ['other'] })).isError).toBe(true)
    await writeFile(path, 'one\r\nnew\r\nend')
    await utimes(path, time, time)
    expect((await read.execute(next, context)).output).toMatchObject({ code: 'file_revision_mismatch' })
    expect((await grep.execute(args, context)).output).toMatchObject({ matches: [] })
    expect((await read.execute({ path: name }, context)).output).toMatchObject({ content: 'one\nnew\nend' })
    await rm(path)
    expect((await read.execute({ path: name }, context)).isError).toBe(true)
  })

  it('revalidates Fast Context prefixes before reuse, never caching denials, missing paths or stale summaries', async () => {
    const bounds = fastContextSearchBounds({ fastContext: true })!
    const cache = new Map<string, Promise<FastContextFileBodySummary | null>>()
    const summary = (changes: Partial<ToolHostContext> = {}) => readFileBodySummary(
      context.workspace, name, '.', { ...context, fastContext: true, ...changes }, bounds, cache, 'same'
    )
    expect(await summary()).toBeNull()
    await writeFile(path, 'export class Old {}')
    await utimes(path, time, time)
    const first = await summary()
    expect(first?.firstNonEmpty?.text).toBe('export class Old {}')
    expect(await summary()).toBe(first)
    expect(await summary({ allowedReadPaths: ['other'] })).toBeNull()
    expect(await summary({ abortSignal: AbortSignal.abort() })).toBeNull()
    expect(cache.size).toBe(1)
    expect(await summary({ actingModelRoute: { model: 'local', accountId: 'two' } })).not.toBe(first)
    await writeFile(path, 'export class New {}')
    await utimes(path, time, time)
    expect((await summary())?.firstNonEmpty?.text).toBe('export class New {}')
    await rm(path)
    expect(await summary()).toBeNull()
    if (process.platform !== 'win32') {
      await writeFile(join(context.workspace, 'other.ts'), 'export class Old {}')
      await symlink('other.ts', path)
      expect(await summary()).toBeNull()
    }
  })
})
