import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const RESULT_CACHE_SCHEMA_VERSION = 1

function safeFileSha1(absPath) {
  try {
    return createHash('sha1').update(readFileSync(absPath)).digest('hex')
  } catch {
    return 'missing'
  }
}

export function computeSuiteFingerprints(rootDir, env = process.env) {
  const nodeVersion = process.version
  const rootLock = safeFileSha1(join(rootDir, 'package-lock.json'))
  const kunLock = safeFileSha1(join(rootDir, 'kun/package-lock.json'))
  const rootVitest = safeFileSha1(join(rootDir, 'vitest.config.ts'))
  const rootVitestHelpers = safeFileSha1(join(rootDir, 'scripts/lib/vitest-gui-helpers.mjs'))
  const kunVitest = safeFileSha1(join(rootDir, 'kun/vitest.config.ts'))
  const kunVitestTiers = safeFileSha1(join(rootDir, 'kun/scripts/vitest-tiers.mjs'))

  const digest = (parts) =>
    createHash('sha256')
      .update([`v${RESULT_CACHE_SCHEMA_VERSION}`, nodeVersion, ...parts].join('|'))
      .digest('hex')

  return {
    gui: digest([
      'gui',
      rootLock,
      rootVitest,
      rootVitestHelpers,
      env.KUN_ENGAGEMENT_LIVE ?? '',
      env.KUN_REAL_TEX_TESTS ?? ''
    ]),
    kun: digest([
      'kun',
      rootLock,
      kunLock,
      kunVitest,
      kunVitestTiers,
      env.KUN_DEVIN_LIVE_SMOKE ?? '',
      env.KUN_BENCH ?? ''
    ]),
    scripts: digest(['scripts', rootLock])
  }
}

export function loadResultCache(cachePath) {
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    if (parsed && parsed.version === RESULT_CACHE_SCHEMA_VERSION && parsed.entries) {
      return parsed
    }
  } catch {
    // Missing or corrupt cache starts empty cleanly.
  }
  return { version: RESULT_CACHE_SCHEMA_VERSION, entries: {} }
}

export function saveResultCache(cachePath, cache, knownFiles) {
  const entries = cache.entries ?? {}
  if (knownFiles) {
    for (const key of Object.keys(entries)) {
      if (!knownFiles.has(key)) delete entries[key]
    }
  }
  mkdirSync(dirname(cachePath), { recursive: true })
  const tmpPath = `${cachePath}.${process.pid}.tmp`
  writeFileSync(
    tmpPath,
    JSON.stringify({ version: RESULT_CACHE_SCHEMA_VERSION, entries }),
    'utf8'
  )
  renameSync(tmpPath, cachePath)
}

export function partitionByCache(testFiles, hashForFile, cache, useCache = true) {
  const toRun = []
  const cachedSkipped = []
  const hashes = new Map()

  for (const file of testFiles) {
    const closureHash = hashForFile(file)
    hashes.set(file, closureHash)
    if (useCache && cache.entries[file]?.hash === closureHash) {
      cachedSkipped.push(file)
    } else {
      toRun.push(file)
    }
  }

  return { toRun, cachedSkipped, hashes }
}

export function recordPassingFiles(cache, passedFiles, hashes) {
  const now = new Date().toISOString()
  for (const file of passedFiles) {
    const hash = hashes.get(file)
    if (!hash) continue
    cache.entries[file] = { hash, passedAt: now }
  }
}
