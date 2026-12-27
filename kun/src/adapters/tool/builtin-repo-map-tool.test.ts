import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SUBAGENT_READ_ONLY_TOOL_NAMES } from '../../contracts/capabilities.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { createRepoMapLocalTool } from './builtin-repo-map-tool.js'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kun-repo-map-'))
  tempRoots.push(root)
  await mkdir(join(root, 'src'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'ignored'), { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'repo-map-fixture' }))
  await writeFile(
    join(root, 'src', 'user-service.ts'),
    [
      "import { openDatabase } from './database'",
      'export class UserRepository {}',
      'export async function findUserByEmail(email: string) {',
      '  return openDatabase().users.find((user) => user.email === email)',
      '}'
    ].join('\n')
  )
  await writeFile(
    join(root, 'src', 'payment.ts'),
    'export function chargeInvoice(total: number) { return total }\n'
  )
  await writeFile(
    join(root, 'node_modules', 'ignored', 'user-copy.ts'),
    'export class UserRepositoryCopy {}\n'
  )
  return root
}

async function createEmptyFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kun-repo-map-cache-'))
  tempRoots.push(root)
  return root
}

function context(workspace: string): ToolHostContext {
  return {
    threadId: 'thread_repo_map',
    turnId: 'turn_repo_map',
    workspace,
    approvalPolicy: 'auto',
    abortSignal: new AbortController().signal,
    awaitApproval: vi.fn()
  }
}

describe('repo_map tool', () => {
  it('puts an exact declaration ahead of paths and promotes its line before symbol truncation', async () => {
    const root = await createFixture()
    await writeFile(join(root, 'src/findUserByEmail.ts'), "import './findUserByEmail'")
    const tool = createRepoMapLocalTool()
    const args = { query: 'findUserByEmail', maxFiles: 1, maxSymbolsPerFile: 1 }
    const first = await tool.execute(args, context(root))
    expect(first.output).toMatchObject({ files: [{
      relative_path: 'src/user-service.ts', reasons: expect.arrayContaining(['exact_symbol']),
      symbols: [{ name: 'findUserByEmail', line: 3 }]
    }] })
    const result = first.output as { files: Array<{ symbols: Array<{ name: string }> }> }
    result.files[0]!.symbols[0]!.name = 'corrupted'
    expect((await tool.execute(args, context(root))).output).toMatchObject({
      cache: { hit: true, reusedFiles: 4 }, files: [{ symbols: [{ name: 'findUserByEmail' }] }]
    })
    const broad = await tool.execute({ query: 'find user email' }, context(root))
    expect(JSON.stringify(broad.output)).not.toContain('exact_symbol')
  })

  it('invalidates individual files, including same-size dirty edits, additions and removals without HEAD changes', async () => {
    const root = await createFixture()
    const file = join(root, 'src/payment.ts')
    const time = new Date('2025-01-01T00:00:00Z')
    await writeFile(file, 'export class Old {}')
    await utimes(file, time, time)
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', 'src', 'package.json'], { cwd: root })
    const tool = createRepoMapLocalTool()
    const map = async (refresh = false) => (await tool.execute({ query: 'New', refresh }, context(root))).output
    expect(await map()).toMatchObject({ totals: { scanBackend: 'git', indexedFiles: 3 } })
    await writeFile(file, 'export class New {}')
    await utimes(file, time, time)
    const changed = await map()
    expect(changed).toMatchObject({ cache: { hit: false, reusedFiles: 2 } })
    expect(JSON.stringify(changed)).toContain('exact_symbol')
    expect(JSON.stringify(changed)).not.toContain('Old')
    await rm(file)
    await writeFile(join(root, 'added.ts'), 'export class Added {}')
    const replaced = await map()
    expect(replaced).toMatchObject({ cache: { hit: false, reusedFiles: 2 }, totals: { indexedFiles: 3 } })
    expect(JSON.stringify(replaced)).not.toContain('payment.ts')
    expect(JSON.stringify(replaced)).toContain('Added')
    expect(await map(true)).toMatchObject({ cache: { hit: false, reusedFiles: 0 } })
  })

  it.skipIf(process.platform === 'win32')('does not follow tracked paths through a replaced directory', async () => {
    const root = await createFixture()
    const outside = await createFixture()
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['add', 'src'], { cwd: root })
    const tool = createRepoMapLocalTool()
    await tool.execute({}, context(root))
    await rm(join(root, 'src'), { recursive: true })
    await symlink(join(outside, 'src'), join(root, 'src'))
    const result = await tool.execute({}, context(root))
    expect(result.output).toMatchObject({ totals: { indexedFiles: 1 }, files: [{ relative_path: 'package.json' }] })
  })

  it('isolates account and sandbox and honors a smaller scan budget after a warm lookup', async () => {
    const root = await createEmptyFixture()
    await Promise.all(Array.from({ length: 101 }, (_, i) => writeFile(join(root, `${i}.ts`), 'export class Item {}')))
    const tool = createRepoMapLocalTool()
    const base = { ...context(root), actingModelRoute: { model: 'local', accountId: 'a' } }
    await tool.execute({}, base)
    expect((await tool.execute({ maxScanFiles: 100 }, base)).output).toMatchObject({
      cache: { reusedFiles: 100 }, totals: { indexedFiles: 100, truncated: true }
    })
    for (const other of [{ ...base, actingModelRoute: { model: 'local', accountId: 'b' } },
      { ...base, sandboxMode: 'workspace-write' as const }]) {
      expect((await tool.execute({}, other)).output).toMatchObject({ cache: { hit: false, reusedFiles: 0 } })
    }
  })

  it('ranks relevant symbols and skips dependency directories', async () => {
    const root = await createFixture()
    const tool = createRepoMapLocalTool()

    const result = await tool.execute(
      { query: 'find user repository by email', maxFiles: 5 },
      context(root)
    )
    const output = result.output as {
      cache: { hit: boolean }
      totals: { scanBackend: string; scannedFiles: number; indexedFiles: number; truncated: boolean }
      files: Array<{
        relative_path: string
        symbols: Array<{ name: string; kind: string; line: number }>
        imports: string[]
      }>
      skippedDirectories: string[]
    }

    expect(output.cache.hit).toBe(false)
    expect(output.totals).toMatchObject({
      scanBackend: 'filesystem',
      scannedFiles: 3,
      indexedFiles: 3,
      truncated: false
    })
    expect(output.files[0]?.relative_path).toBe('src/user-service.ts')
    expect(output.files[0]?.symbols).toEqual(expect.arrayContaining([
      { name: 'UserRepository', kind: 'class', line: 2 },
      { name: 'findUserByEmail', kind: 'function', line: 3 }
    ]))
    expect(output.files[0]?.imports).toContain('./database')
    expect(output.skippedDirectories).toContain('node_modules')
  })

  it('reuses the short-lived index and is enabled for read-only subagents', async () => {
    const root = await createFixture()
    const tool = createRepoMapLocalTool()
    await tool.execute({ query: 'payment' }, context(root))

    const cached = await tool.execute({ query: 'user' }, context(root))
    expect((cached.output as { cache: { hit: boolean } }).cache.hit).toBe(true)
    expect(SUBAGENT_READ_ONLY_TOOL_NAMES).toContain('repo_map')
  })

  it('evicts the least recently used workspace when the cache reaches its limit', async () => {
    const first = await createEmptyFixture()
    const tool = createRepoMapLocalTool()
    await tool.execute({}, context(first))

    const others: string[] = []
    for (let index = 0; index < 7; index += 1) {
      const root = await createEmptyFixture()
      others.push(root)
      await tool.execute({}, context(root))
    }
    expect((await tool.execute({}, context(first))).output).toMatchObject({ cache: { hit: true } })
    await tool.execute({}, context(await createEmptyFixture()))

    expect((await tool.execute({}, context(first))).output).toMatchObject({ cache: { hit: true } })
    const rebuilt = await tool.execute({}, context(others[0]!))
    expect((rebuilt.output as { cache: { hit: boolean } }).cache.hit).toBe(false)
  }, 10_000)
})
