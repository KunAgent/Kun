import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { startHarnessProcess, type HarnessProcess } from '../session/harness-process.js'
import { HarnessCatalog } from './harness-catalog.js'
import { CodexModelProbe } from './codex-model-probe.js'

vi.mock('../session/harness-process.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../session/harness-process.js')>(), startHarnessProcess: vi.fn()
}))

it.each([false, true])('preserves Codex effort metadata and rejects outdated probes (invalidated: %s)', async invalidated => {
  const onCatalog = vi.fn()
  const probe = new CodexModelProbe({ onCatalog, binaryPath: () => '/fixture/codex' })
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
    if (invalidated && method === 'config/read') probe.invalidate()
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
  const { modelInfo } = await probe.probeCatalog(definition)
  if (invalidated) {
    expect(modelInfo).toEqual([])
    expect(onCatalog).not.toHaveBeenCalled()
    expect(probe.peek(definition)).toBeUndefined()
    return
  }
  expect(onCatalog).toHaveBeenCalledOnce()
  expect(modelInfo.map(({ id, reasoningEfforts }) => [id, reasoningEfforts])).toEqual([
    ['standard', ['medium', 'ultra']], ['empty', []],
    ['extended', ['medium', 'ultra', 'persistent']], ['custom', undefined]
  ])
  expect(modelInfo[2]?.defaultReasoningEffort).toBe('medium')
  expect(probe.peekInfo(definition)).toEqual(modelInfo)
})
