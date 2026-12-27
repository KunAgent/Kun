import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { formatMemoryReferenceBlock } from './memory-context-format.js'
import { FileMemoryStore } from './memory-store.js'
import { memoryInScope, memoryLifecycleState } from './memory-ranking.js'
import { loadSemanticMemoryV2EvaluationDataset } from './semantic-memory-evaluation-v2-dataset.js'

// Production smoke test, not a new decision on the locked embedding experiment.
it('checks bilingual development recall, abstention, authorization and FTS parity', async () => {
  const { records, queries, manifest } = await loadSemanticMemoryV2EvaluationDataset()
  const dev = queries.filter(q => q.split === 'development')
  expect(dev).toHaveLength(40)
  const dataDir = await mkdtemp(join(tmpdir(), 'kun-recall-dev-'))
  const rootDir = join(dataDir, 'memory')
  const config = MemoryCapabilityConfig.parse({ enabled: true })
  const now = Date.parse(manifest.evaluationNow)
  const opts = { dataDir, rootDir, config, nowIso: () => manifest.evaluationNow }
  let hybrid: HybridMemoryStore | undefined
  try {
    await mkdir(rootDir)
    for (const row of records) await writeFile(join(rootDir, `${row.id}.json`), JSON.stringify(row))
    const file = new FileMemoryStore(opts)
    hybrid = new HybridMemoryStore(opts)
    await hybrid.waitForBackfill()
    expect(await hybrid.diagnostics()).toMatchObject({ indexState: 'ready', indexedCount: records.length })
    let positive = 0, hits = 0, recall = 0, precision = 0, abstained = 0, forbidden = 0
    const byCategory: Record<string, number> = {}
    for (const q of dev) {
      const request = { query: q.query, workspace: q.workspace, project: q.project,
        limit: manifest.defaultK, promptCharacterBudget: manifest.promptCharacterBudget }
      const rows = await hybrid.retrieve(request)
      const selected = rows.map(r => r.id)
      expect(selected, q.id).toEqual((await file.retrieve(request)).map(r => r.id))
      expect((await hybrid.diagnostics()).lastRetrieval?.mode).toBe('sqlite-fts5')
      expect(formatMemoryReferenceBlock(rows, now).length).toBeLessThanOrEqual(manifest.promptCharacterBudget)
      const active = records.filter(r => memoryInScope(r, request) && memoryLifecycleState(r, now) === 'active')
      const retired = new Set(active.map(r => r.supersedes))
      for (const row of rows) {
        expect(row.authority).toBe('reference')
        expect(active.some(r => r.id === row.id) && !retired.has(row.id), q.id).toBe(true)
      }
      if (!q.expectedIds.length) {
        expect(selected, q.id).toEqual([])
        abstained++
        continue
      }
      positive++
      const correct = selected.filter(id => q.expectedIds.includes(id)).length
      const distractors = selected.filter(id => q.forbiddenIds.includes(id))
      forbidden += distractors.length
      if (distractors.length) console.log('development distractors', q.id, distractors)
      if (correct) hits++
      byCategory[q.category] = (byCategory[q.category] ?? 0) + Number(correct > 0)
      recall += correct / q.expectedIds.length
      precision += correct / Math.max(1, selected.length)
    }
    console.log('memory-dev', JSON.stringify({ positive, hits, recall: recall / positive,
      precision: precision / positive, abstained, forbidden, byCategory }))
    expect(abstained).toBe(4)
    expect(byCategory['lexical-control']).toBe(4)
    expect(byCategory['semantic-paraphrase']).toBeGreaterThanOrEqual(5)
    expect(byCategory['cross-lingual']).toBe(8)
    expect(positive).toBe(36)
    expect(recall / positive).toBeGreaterThanOrEqual(0.95)
    expect(precision / positive).toBeGreaterThanOrEqual(0.75)
    expect(forbidden).toBe(0)
  } finally {
    await hybrid?.shutdown()
    await rm(dataDir, { recursive: true, force: true })
  }
}, 30_000)
