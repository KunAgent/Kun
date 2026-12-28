import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { HybridMemoryStore } from '../adapters/hybrid/hybrid-memory-store.js'
import { MemoryCapabilityConfig } from '../contracts/capabilities.js'
import { normalizeMemoryScopePath } from './memory-ranking.js'
import { FileMemoryStore } from './memory-store.js'

export const backends = ['File', 'Hybrid'] as const
export type Backend = typeof backends[number]
export const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString()

/** Only the canonical directory and (unless rebuilding) SQLite survive a reopen. */
export async function replayFixture() {
  const dataDir = await mkdtemp(join(tmpdir(), 'kun-memory-replay-'))
  const rootDir = join(dataDir, 'memory')
  let active: HybridMemoryStore | undefined
  async function close() {
    await active?.shutdown()
    active = undefined
  }
  onTestFinished(async () => {
    try { await close() } finally { await rm(dataDir, { recursive: true, force: true }) }
  })
  await mkdir(rootDir)
  let clock = day(0)
  let generation = 0
  let config = MemoryCapabilityConfig.parse({ enabled: true, scopes: ['workspace'] })
  const options = { dataDir, rootDir, config: () => config, nowIso: () => clock }
  return {
    access: { workspace: normalizeMemoryScopePath(dataDir)! },
    foreign: { workspace: join(dataDir, 'other') },
    path: (id: string) => join(rootDir, `${id}.json`),
    now: () => Date.parse(clock),
    at: (n: number) => { clock = day(n) },
    atTime: (iso: string) => { clock = iso },
    allowWorkspace: (allow: boolean) => { config = { ...config, scopes: allow ? ['workspace'] : [] } },
    async open(backend: Backend, rebuild = false) {
      await close()
      if (backend === 'File') return new FileMemoryStore(options)
      if (rebuild) generation++
      const sqlitePath = join(dataDir, `projection-${generation}.sqlite3`)
      active = new HybridMemoryStore({ ...options, sqlitePath })
      await active.waitForBackfill()
      return active
    }
  }
}
