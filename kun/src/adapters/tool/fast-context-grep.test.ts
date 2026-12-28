import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FastContextRunScope } from '../../ports/tool-host.js'
import './local-tool-host.js'
import { createGlobLocalTool, createGrepLocalTool } from './builtin-search-tools.js'
import { RG_EXECUTABLE_CANDIDATES, type SourceCommandCapture } from './builtin-tool-types.js'
import { resolveRipgrepExecutable, spawnCapture } from './builtin-tool-utils.js'
import { clearFastContextFileIndexCache, getFastContextFileIndex } from './fast-context-file-index.js'
import { fastContextDefinitionScopes } from './fast-context-grep.js'
import { fastContextSearchBounds } from './fast-context-search-bounds.js'
import { scoreLinearModel } from './fast-context-shortlist.js'
import {
  FAST_CONTEXT_RT_BODY_DIM,
  FAST_CONTEXT_RT_LINE_DIM,
  FAST_CONTEXT_RT_OBS_DIM,
  FAST_CONTEXT_SHORTLIST_WEIGHTS
} from './fast-context-shortlist-weights.js'
import { clearFastContextSymbolIndexCache, warmFastContextSymbolIndex } from './fast-context-symbol-index.js'

const rg = resolveRipgrepExecutable({ candidates: RG_EXECUTABLE_CANDIDATES, allowPathFallback: false })
const bounds = fastContextSearchBounds({ fastContext: true })!

const FIXTURE: Record<string, string> = {
  'src/services/runtime-event-recorder.ts': 'export class RuntimeEventRecorder {}\n',
  'src/loop/use-recorder.ts': "import { RuntimeEventRecorder } from '../services/runtime-event-recorder'\nnew RuntimeEventRecorder()\n",
  '__tests__/a-recorder.test.ts': 'RuntimeEventRecorder\n'.repeat(40),
  'docs/recorder.md': 'RuntimeEventRecorder\n',
  'lib/other/x.ts': 'RuntimeEventRecorder\n'
}

async function writeFixture(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
}

function context(workspace: string, run: Partial<FastContextRunScope> = {}) {
  const scope: FastContextRunScope = { hintPaths: [], queryTerms: [], timedOutCommands: 0, ...run }
  return {
    workspace,
    threadId: 'thr_fc_grep',
    turnId: 'turn_fc_grep',
    approvalPolicy: 'auto' as const,
    sandboxMode: 'workspace-write' as const,
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow' as const,
    fastContext: true,
    fastContextRun: scope
  }
}

type Output = Record<string, unknown> & { matches?: Array<{ relative_path: string; line: number }> }
const files = (output: Output) => [...new Set((output.matches ?? []).map((match) => match.relative_path))]

describe('Fast Context ranked grep', () => {
  let workspace: string
  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'kun-fc-grep-'))
    await writeFixture(workspace, FIXTURE)
  })
  afterEach(async () => {
    clearFastContextFileIndexCache()
    clearFastContextSymbolIndexCache()
    await rm(workspace, { recursive: true, force: true })
  })

  it.skipIf(!rg)('ranks the implementation ahead of tests and docs instead of path order', async () => {
    const result = await createGrepLocalTool().execute({ pattern: 'RuntimeEventRecorder', path: '.' }, context(workspace))
    const output = result.output as Output
    expect(output).toMatchObject({ backend: 'rg', ranking: 'relevance', scope: 'workspace', fast_context: true })
    expect(files(output)[0]).toBe('src/services/runtime-event-recorder.ts')
    expect(files(output)).toContain('__tests__/a-recorder.test.ts')
  })

  for (const backend of ['rg', 'scan'] as const) {
    it.skipIf(backend === 'rg' && !rg)(`shares the front of a bounded ${backend} page without changing its members`, async () => {
      await writeFixture(workspace, {
        'display/a.ts': 'needle\n'.repeat(6), 'display/b.ts': 'needle\n'.repeat(6)
      })
      const tool = createGrepLocalTool(backend === 'scan' ? { rgExecutableCandidates: [] } : {})
      const search = async (limit: number) => (await tool.execute({ pattern: 'needle', path: 'display', limit }, context(workspace))).output as Output
      // The old eight-row page contains all six a hits and the first two b hits.
      const output = await search(8)
      expect(output).toMatchObject({ backend, has_more: true, next_cursor: null })
      expect(output.matches?.map((m) => `${m.relative_path}:${m.line}`)).toEqual([
        'display/a.ts:1', 'display/b.ts:1', 'display/a.ts:2', 'display/a.ts:3',
        'display/a.ts:4', 'display/a.ts:5', 'display/a.ts:6', 'display/b.ts:2'
      ])
      // Rows beyond the requested page are not eligible for promotion.
      expect((await search(3)).matches?.map((m) => m.relative_path)).toEqual(Array(3).fill('display/a.ts'))
    })
  }

  it.skipIf(!rg)('searches hint paths first when the path is omitted', async () => {
    const result = await createGrepLocalTool().execute(
      { pattern: 'RuntimeEventRecorder' },
      context(workspace, { hintPaths: ['src', '__tests__'] })
    )
    const output = result.output as Output
    expect(output.scope).toBe('hint_paths')
    expect(files(output)).not.toContain('docs/recorder.md')
    expect(files(output)).not.toContain('lib/other/x.ts')
  })

  it.skipIf(!rg)('scopes an identifier search to its defining package, unless path "." is explicit', async () => {
    await warmFastContextSymbolIndex(workspace, { rg, capture: spawnCapture, bounds })
    const scoped = (await createGrepLocalTool().execute({ pattern: 'RuntimeEventRecorder' }, context(workspace))).output as Output
    expect(scoped).toMatchObject({ scope: 'definition_scope', definition_files: 1, scope_hint: { reason: 'definition_scope', searched: 'src/services' } })
    expect(files(scoped)).toEqual(['src/services/runtime-event-recorder.ts'])
    const whole = (await createGrepLocalTool().execute({ pattern: 'RuntimeEventRecorder', path: '.' }, context(workspace))).output as Output
    expect(whole.scope).toBe('workspace')
    expect(files(whole)).toContain('lib/other/x.ts')
  })

  it.skipIf(!rg)('refuses unscoped root greps after repeated timeouts but allows a glob', async () => {
    const refused = await createGrepLocalTool().execute({ pattern: 'RuntimeEventRecorder' }, context(workspace, { timedOutCommands: 2 }))
    expect(refused).toMatchObject({ isError: true, output: { code: 'fast_context_scope_required', scope_hint: { reason: 'repeated_timeouts' } } })
    const globbed = await createGrepLocalTool().execute({ pattern: 'RuntimeEventRecorder', glob: '*.md' }, context(workspace, { timedOutCommands: 2 }))
    expect(files(globbed.output as Output)).toEqual(['docs/recorder.md'])
  })

  it('refuses unscoped root greps in a very large workspace and lists directories to scope to', async () => {
    const listing = Array.from({ length: 50_001 }, (_, index) => `pkg${index % 3}/file${index}.ts`).join('\n')
    const capture: SourceCommandCapture = async () => ({ stdout: listing, stderr: '', exitCode: 0, outputTruncated: false, timedOut: false })
    await getFastContextFileIndex(workspace, { rg: '/fake/rg', capture, bounds })
    const result = await createGrepLocalTool({ rgExecutableCandidates: [process.execPath], operations: { spawnCapture: capture } })
      .execute({ pattern: 'anything' }, context(workspace))
    expect(result).toMatchObject({
      isError: true,
      output: { code: 'fast_context_scope_required', scope_hint: { reason: 'large_workspace', directories: ['pkg0/', 'pkg1/', 'pkg2/'] } }
    })
  })

  it('reports a timed-out candidate scan with a scope hint and counts it for the run', async () => {
    const run: FastContextRunScope = { hintPaths: [], queryTerms: [], timedOutCommands: 0 }
    const calls: string[][] = []
    const capture: SourceCommandCapture = async (_file, args, options) => {
      calls.push(args)
      expect(options).toMatchObject({ lowPriority: true })
      return args.includes('--count')
        ? { stdout: '', stderr: '', exitCode: null, outputTruncated: false, timedOut: true }
        : { stdout: '', stderr: '', exitCode: 1, outputTruncated: false, timedOut: false }
    }
    const result = await createGrepLocalTool({ rgExecutableCandidates: [process.execPath], operations: { spawnCapture: capture } })
      .execute({ pattern: 'slow', path: '.' }, { ...context(workspace), fastContextRun: run })
    expect(result.output).toMatchObject({ command_timed_out: true, scope_hint: { reason: 'timeout' } })
    expect(run.timedOutCommands).toBe(1)
    expect(calls[0]).toEqual(expect.arrayContaining(['--count', '--max-filesize', '-e', 'slow']))
  })

  it.skipIf(!rg)('treats cached definitions as hints, not exceptions to a glob or proof of a live hit', async () => {
    await warmFastContextSymbolIndex(workspace, { rg, capture: spawnCapture, bounds })
    const grep = createGrepLocalTool()
    const pattern = 'RuntimeEventRecorder'
    const filtered = await grep.execute({ pattern, glob: '*.md' }, context(workspace))
    expect(files(filtered.output as Output)).toEqual(['docs/recorder.md'])
    await writeFixture(workspace, {
      'src/services/runtime-event-recorder.ts': 'export class Renamed {}',
      'moved/recorder.ts': 'export class RuntimeEventRecorder {}'
    })
    const moved = await grep.execute({ pattern }, context(workspace))
    expect(moved.output).toMatchObject({ scope: 'workspace' })
    expect(files(moved.output as Output)).toContain('moved/recorder.ts')
  })

  it.skipIf(process.platform === 'win32')('rejects symlink substitutions in a warm scan listing', async () => {
    const tool = createGrepLocalTool({ rgExecutableCandidates: [] })
    const args = { pattern: 'RuntimeEventRecorder', path: 'src/services' }
    expect(files((await tool.execute(args, context(workspace))).output as Output)).toHaveLength(1)
    const file = join(workspace, 'src/services/runtime-event-recorder.ts')
    await rm(file)
    await symlink(join(workspace, 'docs/recorder.md'), file)
    expect((await tool.execute(args, context(workspace))).output).toMatchObject({ matches: [] })
  })

  it('ranks the in-process scan fallback the same way when rg is unavailable', async () => {
    const result = await createGrepLocalTool({ rgExecutableCandidates: [] }).execute({ pattern: 'RuntimeEventRecorder', path: '.' }, context(workspace))
    const output = result.output as Output
    expect(output).toMatchObject({ backend: 'scan', ranking: 'relevance' })
    expect(files(output)[0]).toBe('src/services/runtime-event-recorder.ts')
  })

  for (const backend of ['rg', 'scan'] as const) {
    it.skipIf(backend === 'rg' && !rg)(`adds a diverse ${backend} shortlist without changing exact matches`, async () => {
      await writeFixture(workspace, {
        'feature/widget.ts': 'needle\nneedle\nexport function parseWidget(value: string) {}\n',
        'feature/widget-parser.ts': 'export function parseWidget(raw: string) {}\n',
        'feature/widget-parser.md': 'parseWidget outside the chosen glob\n',
        'other/widget-parser.ts': 'export function parseWidget(outside: string) {}\n'
      })
      await getFastContextFileIndex(workspace, { rg: null, capture: spawnCapture, bounds })
      const tool = createGrepLocalTool(backend === 'scan' ? { rgExecutableCandidates: [] } : {})
      const args = { pattern: 'needle', path: 'feature', glob: '*.ts' }
      const ctx = context(workspace, { queryTerms: ['parsewidget', 'parse', 'widget'] })
      const actual = (await tool.execute(args, ctx)).output as Output
      expect(actual).toMatchObject({ backend, matches: [
        expect.objectContaining({ relative_path: 'feature/widget.ts', line: 1, text: 'needle' }),
        expect.objectContaining({ relative_path: 'feature/widget.ts', line: 2, text: 'needle' })
      ] })
      expect(actual.evidence_shortlist).toEqual([
        expect.objectContaining({ relative_path: 'feature/widget.ts', text: 'needle', source: 'grep' }),
        expect.objectContaining({ relative_path: 'feature/widget-parser.ts', line: 1, source: 'related_file' })
      ])
      expect([1, 2]).toContain((actual.evidence_shortlist as Array<{ line: number }>)[0]?.line)
      const tight = (await tool.execute(args, { ...ctx, sourceResultBudgetTokens: 100 })).output as Output
      expect(tight).not.toHaveProperty('evidence_shortlist')
      const ordinary = await tool.execute(args, { ...ctx, fastContext: false })
      expect(ordinary.output).not.toHaveProperty('evidence_shortlist')
    })
  }

  it('prefers exported pattern definitions and rare alternation branches over import hits in the shortlist', async () => {
    await writeFixture(workspace, {
      'feature/a-caller.ts': "import { dispatchWidget } from './z-impl'\n",
      'feature/b-caller.ts': "export const label = 'commonBranch'\n",
      'feature/z-impl.ts': "import type { Options } from './types'\n// commonBranch\nexport function dispatchWidget(opts: Options) { return 'commonBranch' }\n",
      'feature/read-already.ts': 'export function dispatchWidget() {}\n'
    })
    const tool = createGrepLocalTool({ rgExecutableCandidates: [] })
    const baseCtx = context(workspace, { queryTerms: ['dispatch', 'widget'] })
    const output = (await tool.execute(
      { pattern: 'dispatchWidget|commonBranch', path: 'feature' },
      {
        ...baseCtx,
        fastContextEvidenceContext: {
          priorDiscoveries: [{
            id: 1,
            kind: 'grep',
            taskIndexes: [1],
            pattern: 'priorHook',
            literal: true,
            paths: ['feature/prior.ts'],
            matches: [{ relative_path: 'feature/prior.ts', line: 9, text: 'export function priorHook() {}' }]
          }],
          seenReadPaths: new Set(['feature/read-already.ts']),
          explicitFiles: [],
          bareFileNames: [],
          testIntent: false
        }
      }
    )).output as Output
    const shortlist = (output.evidence_shortlist as Array<{
      relative_path: string
      line: number
      source?: string
    }> | undefined) ?? []
    expect(shortlist[0]).toMatchObject({ relative_path: 'feature/z-impl.ts', line: 3, source: 'grep' })
    expect(shortlist.map((entry) => entry.relative_path)).not.toContain('feature/read-already.ts')
    expect(shortlist.find((entry) => entry.relative_path === 'feature/prior.ts')).toMatchObject({
      line: 9,
      source: 'related_line'
    })
  })

  it.skipIf(process.platform === 'win32')('does not use stale index entries redirected by a symlink for extra evidence', async () => {
    await writeFixture(workspace, {
      'feature/widget.ts': 'needle\n',
      'feature/widget-parser.ts': 'export function parseWidget() {}\n',
      'private/parser.ts': 'export function parseWidgetPrivate() {}\n'
    })
    await getFastContextFileIndex(workspace, { rg: null, capture: spawnCapture, bounds })
    const candidate = join(workspace, 'feature/widget-parser.ts')
    await rm(candidate)
    await symlink('../private/parser.ts', candidate)
    const output = (await createGrepLocalTool({ rgExecutableCandidates: [] }).execute(
      { pattern: 'needle', path: 'feature' },
      { ...context(workspace, { queryTerms: ['parse', 'widget'] }), allowedReadPaths: ['feature'] }
    )).output as Output
    expect(output.evidence_shortlist).toEqual([
      expect.objectContaining({ relative_path: 'feature/widget.ts', line: 1, source: 'grep' })
    ])
  })

  it('matches exported runtime-aligned ListNet parityCheck scores and model dimensions', () => {
    const synth = (dim: number) => Array.from({ length: dim }, (_, i) => Math.round((((i * 7 + 3) % 11) / 10) * 100) / 100)
    const { obsModel, fileModel, lineModel, parityCheck } = FAST_CONTEXT_SHORTLIST_WEIGHTS
    const specs = [
      { model: obsModel, dim: FAST_CONTEXT_RT_OBS_DIM, expected: parityCheck.obsScore },
      { model: fileModel, dim: FAST_CONTEXT_RT_OBS_DIM + FAST_CONTEXT_RT_BODY_DIM, expected: parityCheck.fileScore },
      { model: lineModel, dim: FAST_CONTEXT_RT_LINE_DIM, expected: parityCheck.lineScore }
    ]
    for (const { model, dim, expected } of specs) {
      expect(model.w).toHaveLength(dim)
      expect(model.mu).toHaveLength(dim)
      expect(model.sd).toHaveLength(dim)
      expect(model.w.every(Number.isFinite)).toBe(true)
      expect(model.mu.every(Number.isFinite)).toBe(true)
      expect(model.sd.every((value) => Number.isFinite(value) && value > 0)).toBe(true)
      expect(Math.abs(scoreLinearModel(model, synth(dim)) - expected)).toBeLessThan(1e-6)
    }
  })

  it.skipIf(!rg)('expands low-fanout symbol definitions from the warmed symbol index without pulling high-fanout names', async () => {
    await writeFixture(workspace, {
      'feature/entry.ts': 'export const marker = "needle"\n',
      'defs/token-bucket.ts': 'export class UniqueTokenBucketLimiter {\n  take() { return true }\n}\n',
      'defs/f1.ts': 'export function CrowdedHelperName() { return 1 }\n',
      'defs/f2.ts': 'export function CrowdedHelperName() { return 2 }\n',
      'defs/f3.ts': 'export function CrowdedHelperName() { return 3 }\n',
      'defs/f4.ts': 'export function CrowdedHelperName() { return 4 }\n',
      'defs/f5.ts': 'export function CrowdedHelperName() { return 5 }\n'
    })
    await warmFastContextSymbolIndex(workspace, { rg, capture: spawnCapture, bounds })
    const output = (await createGrepLocalTool().execute(
      { pattern: 'needle', path: 'feature' },
      {
        ...context(workspace, { queryTerms: ['uniquetokenbucketlimiter', 'crowdedhelpername'] }),
        fastContextEvidenceContext: {
          priorDiscoveries: [],
          seenReadPaths: new Set(),
          explicitFiles: [],
          bareFileNames: [],
          testIntent: false,
          taskText: 'Trace UniqueTokenBucketLimiter and CrowdedHelperName behavior'
        }
      }
    )).output as Output
    const paths = (output.evidence_shortlist as Array<{ relative_path: string; source: string }> | undefined) ?? []
    expect(paths).toContainEqual(expect.objectContaining({ relative_path: 'defs/token-bucket.ts', line: 1, source: 'related_file' }))
    expect(paths.some((entry) => entry.relative_path.startsWith('defs/f'))).toBe(false)
  })

  it.skipIf(!rg)('answers globs from the index in relevance order and sees files created after it was built', async () => {
    const glob = createGlobLocalTool()
    const ranked = (await glob.execute({ pattern: '*recorder*' }, context(workspace, { queryTerms: ['runtime', 'event'] }))).output as Output
    expect(ranked).toMatchObject({ backend: 'index', index_backend: 'rg', ranking: 'relevance' })
    expect((ranked.matches ?? [])[0]?.relative_path).toBe('src/services/runtime-event-recorder.ts')
    await writeFixture(workspace, { 'src/new-widget.ts': '' })
    const fresh = (await glob.execute({ pattern: 'new-widget*' }, context(workspace))).output as Output
    expect(fresh).toMatchObject({ backend: 'rg', matches: [expect.objectContaining({ relative_path: 'src/new-widget.ts' })] })
  })
})

describe('Fast Context definition scopes', () => {
  it('uses package-level directories, collapses nesting, and gives up when spread too wide', () => {
    expect(fastContextDefinitionScopes(['kun/src/services/a.ts', 'kun/src/loop/b.ts'])).toEqual(['kun/src'])
    expect(fastContextDefinitionScopes(['src/a.ts', 'src/shared/b.ts'])).toEqual(['src'])
    expect(fastContextDefinitionScopes(['root.ts'])).toEqual(['root.ts'])
    expect(fastContextDefinitionScopes(['a/x/1.ts', 'b/x/2.ts', 'c/x/3.ts', 'd/x/4.ts', 'e/x/5.ts'])).toEqual([])
  })
})
