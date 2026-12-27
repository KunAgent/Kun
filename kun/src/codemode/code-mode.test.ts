import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { buildBuiltinLocalTools } from '../adapters/tool/builtin-tools.js'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { codeModeProvider } from '../adapters/tool/code-mode-tool-provider.js'
import { ToolStormBreaker } from '../loop/tool-storm-breaker.js'
import type { ToolHostContext } from '../ports/tool-host.js'
import { available, presentCodeMode } from './policy.js'
import { runCodeMode } from './runtime.js'

// Worker threads don't inherit Vitest's TypeScript transform. Emit just the entry in a disposable directory.
const fixture = vi.hoisted(() => ({ entry: '' }))
vi.mock('../runtime/runtime-file-paths.js', async original => ({
  ...await original<typeof import('../runtime/runtime-file-paths.js')>(),
  runtimeFileUrl: () => new URL(fixture.entry)
}))
let workspace: string
let workerDir: string
beforeAll(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'kun-files-')))
  workerDir = await mkdtemp(join(process.cwd(), '.kun-worker-'))
  const file = join(workerDir, 'worker.mjs')
  fixture.entry = pathToFileURL(file).href
  const source = await readFile(new URL('./quickjs-worker.ts', import.meta.url), 'utf8')
  await writeFile(file, ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext
  }}).outputText)
  await writeFile(join(workspace, 'a.txt'), 'sample body')
  await writeFile(join(workspace, 'b.txt'), 'sample text')
  await writeFile(join(workspace, '.gitignore'), 'ignored.txt\n')
  await writeFile(join(workspace, 'ignored.txt'), 'excluded')
  if (process.platform !== 'win32') await symlink('a.txt', join(workspace, 'alias'))
})
afterAll(async () => {
  for (const dir of [workspace, workerDir]) if (dir) await rm(dir, { recursive: true, force: true })
})
async function setup(enabled?: boolean) {
  const provider = codeModeProvider(() => enabled)
  const host = new LocalToolHost({ registry: new CapabilityRegistry([provider,
    { ...provider, id: 'builtin', tools: buildBuiltinLocalTools() }]) })
  const context = { threadId: 't', turnId: 'v', workspace, agentSurface: 'code', threadMode: 'agent',
    clientSurface: 'gui', sandboxMode: 'workspace-write', approvalPolicy: 'on-request',
    abortSignal: new AbortController().signal, awaitApproval: async () => 'deny' } as ToolHostContext
  const tools = await host.listTools(context)
  const grant = { methods: available(tools), remaining: 1, breaker: new ToolStormBreaker() }
  const execute = (code: string, extra: Partial<ToolHostContext> = {}) => host.execute({
    toolName: 'code_mode', callId: 'call', arguments: { code }, toolKind: 'tool_call'
  }, { ...context, codeModeGrant: grant, ...extra })
  return { host, context, tools, grant, execute }
}
it('limits discovery to enabled main agent and the live catalog', async () => {
  expect((await setup(false)).grant.methods).toEqual([])
  const { host, context, tools, grant, execute } = await setup()
  expect(grant.methods).toEqual(['read', 'glob', 'grep', 'ls'])
  expect(available(await host.listTools({ ...context, threadMode: 'plan' }))).toEqual([])
  expect(available(await host.listTools({ ...context, fastContext: true }))).toEqual([])
  const reduced = tools.filter(t => t.name !== 'read')
  expect(presentCodeMode(tools, reduced, true).find(t => t.name === 'code_mode')?.description).not.toContain('kun.read')
  expect((await execute('return 1', { codeModeGrant: undefined })).item).toMatchObject({ isError: true })
})
it('aggregates four real host methods without leaking intermediate data', async () => {
  const { execute } = await setup()
  const { item } = await execute(`
    const files = await kun.glob({pattern:'*.txt'})
    const contents = await Promise.all(files.matches.map(m => kun.read({path:m.relative_path})))
    return [contents.length, (await kun.grep({pattern:'sample'})).matches.length,
      (await kun.ls({limit:1})).entries.length, typeof process, typeof fetch, typeof kun.write]`)
  expect(item).toMatchObject({ isError: false, output: { value: [2,2,1,'undefined','undefined','undefined'],
    summary: { calls: 5, incomplete: true } } })
  expect(JSON.stringify(item)).not.toContain('sample body')
  expect((await execute('return 1')).item).toMatchObject({ isError: true })
})
it.each(['../a.txt', '.gitignore', 'ignored.txt', 'alias', '/etc/hosts'])('rejects %s', async path => {
  const { execute } = await setup()
  expect((await execute(`return await kun.read({path:${JSON.stringify(path)}})`)).item).toMatchObject({ isError: true })
})
it('rechecks blocked tools even with an earlier grant', async () => {
  const { execute } = await setup()
  expect((await execute(`return await kun.read({path:'a.txt'})`, { blockedToolNames: ['read'] })).item).toMatchObject({ isError: true })
})
it('cancels pending reads and rejects excess calls and oversized results', async () => {
  const controller = new AbortController()
  const run = (code: string) => runCodeMode(code, ['ls'], async () => ({}), controller.signal)
  expect((await run(`return 'x'.repeat(17000)`)).output).toMatchObject({ ok: false })
  expect((await run('for(let i=0;i<21;i++) await kun.ls();return 1')).output).toMatchObject({ ok: false })
  const result = await runCodeMode('return await kun.ls()', ['ls'], async (_, __, signal) => {
    controller.abort()
    signal.throwIfAborted()
  }, controller.signal)
  expect(result.output).toMatchObject({ code: 'CANCELLED' })
})
it('interrupts infinite loops', async () => {
  const { execute } = await setup()
  expect((await execute('while(true){}')).item).toMatchObject({ isError: true, output: { code: 'TIMEOUT' } })
}, 8000)

it('matches non-BMP filenames as code points in glob and grep filters', async () => {
  const file = join(workspace, '🦊.log')
  await writeFile(file, 'found')
  try {
    const { execute } = await setup()
    const { item } = await execute(`return [
      (await kun.glob({pattern:'🦊.log'})).matches.length,
      (await kun.grep({glob:'?.log',pattern:'found'})).matches.length
    ]`)
    expect(item).toMatchObject({ isError: false, output: { value: [1, 1] } })
  } finally { await rm(file, { force: true }) }
})

it.each(['{avg:NaN}', '{missing:undefined}', 'new Set([1])', 'new Map()', '[Promise.resolve(1)]', 'Array(2)'])(
  'rejects lossy JSON conversion of %s', async expression => {
    const { execute } = await setup()
    const { item } = await execute(`return ${expression}`)
    expect(item).toMatchObject({ isError: true, output: { code: 'INVALID_JSON_RESULT', summary: { incomplete: true } } })
  }
)
