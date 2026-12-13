import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { startHarnessProcess, type HarnessProcess } from '../session/harness-process.js'
import { HarnessCatalog } from './harness-catalog.js'
import { CodexModelProbe } from './codex-model-probe.js'

vi.mock('../session/harness-process.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../session/harness-process.js')>(), startHarnessProcess: vi.fn()
}))

it('keeps persistent only on models advertising it across model/list pages and cached reads', async () => {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const row = (model: string, efforts: string[]) => ({
    id: `alias-${model}`, model, displayName: model, description: '', hidden: false, isDefault: false,
    defaultReasoningEffort: 'medium', inputModalities: ['text'],
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' }))
  })
  stdin.on('data', (data: Buffer) => {
    const { id, method, params } = JSON.parse(data.toString())
    if (id === undefined) return
    const result = method === 'model/list'
      ? params.cursor === 'next'
        ? { data: [row('extended', ['medium', 'ultra', 'persistent'])], nextCursor: null }
        : { data: [row('standard', ['medium', 'ultra']), row('empty', [])], nextCursor: 'next' }
      : method === 'config/read' ? { config: { model: 'custom' } }
        : { userAgent: 'fixture', codexHome: '/fixture', platformFamily: 'unix', platformOs: 'linux' }
    queueMicrotask(() => stdout.write(JSON.stringify({ id, result }) + '\n'))
  })
  const exit = new Promise<{ code: number; signal: null }>((resolve) => {
    stdout.once('end', () => resolve({ code: 0, signal: null }))
  })
  vi.mocked(startHarnessProcess).mockResolvedValueOnce({
    stdin, stdout, exit, sanitizedStderrTail: () => '', stop: async () => { stdout.end() }
  } as unknown as HarnessProcess)
  const definition = new HarnessCatalog({ custom: () => [] }).get('codex')!
  const probe = new CodexModelProbe({ binaryPath: () => '/fixture/codex' })
  const { modelInfo } = await probe.probeCatalog(definition)
  expect(modelInfo.map(({ id, reasoningEfforts }) => [id, reasoningEfforts])).toEqual([
    ['standard', ['medium', 'ultra']], ['empty', []],
    ['extended', ['medium', 'ultra', 'persistent']], ['custom', undefined]
  ])
  expect(modelInfo[2]?.defaultReasoningEffort).toBe('medium')
  expect(probe.peekInfo(definition)).toEqual(modelInfo)
})
