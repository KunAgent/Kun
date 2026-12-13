import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import { classifyKunTestFiles } from './scripts/vitest-tiers.mjs'

const configDir = dirname(fileURLToPath(import.meta.url))
const localMaxWorkers = Math.max(1, Math.min(3, Math.floor(availableParallelism() * 0.4)))
const enableFsModuleCache = !process.env.CI && process.env.KUN_VITEST_FS_CACHE !== '0'
const forceIsolate = process.env.KUN_VITEST_ISOLATE === '1'
const configuredPool =
  process.env.KUN_VITEST_POOL === 'threads' ||
  process.env.KUN_VITEST_POOL === 'forks' ||
  process.env.KUN_VITEST_POOL === 'vmThreads'
    ? process.env.KUN_VITEST_POOL
    : undefined

const conditionalExcludes = [
  ...(process.env.KUN_DEVIN_LIVE_SMOKE === '1'
    ? []
    : ['src/runtime/acp/acp-devin-live.test.ts']),
  ...(process.env.KUN_BENCH === '1'
    ? []
    : [
        'src/benchmark/replay-benchmark.test.ts',
        'src/benchmark/replay-benchmark-quality.test.ts'
      ])
]
const baseExclude = [...configDefaults.exclude, ...conditionalExcludes]
const isKunRootRun = resolve(process.cwd()) === configDir
const tiers =
  forceIsolate || !isKunRootRun
    ? null
    : classifyKunTestFiles(
        configDir,
        resolve(configDir, 'node_modules/.vitest-tiers-kun.json'),
        conditionalExcludes
      )

const baseResolve = {
  // Match the internal alias exactly so public packages such as
  // `@kun/extension-api` keep normal Node package resolution.
  alias: [{ find: /^@kun$/, replacement: resolve(configDir, 'src') }]
}

const sharedProjectTest = {
  environment: 'node' as const,
  setupFiles: [resolve(configDir, 'src/process/owned-process-test-reset.ts')],
  env: {
    KUN_DISABLE_OS_CREDENTIAL_STORE: '1'
  },
  exclude: baseExclude,
  globals: false,
  ...(process.platform === 'win32'
    ? {
        testTimeout: 60_000,
        hookTimeout: 60_000
      }
    : {})
}

const projects = tiers
  ? [
      ...(tiers.shared.length > 0
        ? [
            {
              resolve: baseResolve,
              test: {
                ...sharedProjectTest,
                name: 'kun-shared',
                include: tiers.shared,
                isolate: false,
                pool: configuredPool ?? 'threads'
              }
            }
          ]
        : []),
      ...(tiers.isolated.length > 0
        ? [
            {
              resolve: baseResolve,
              test: {
                ...sharedProjectTest,
                name: 'kun-isolated',
                include: tiers.isolated,
                isolate: true,
                ...(configuredPool ? { pool: configuredPool } : {})
              }
            }
          ]
        : [])
    ]
  : null

export default defineConfig({
  resolve: baseResolve,
  test: {
    ...sharedProjectTest,
    ...(configuredPool ? { pool: configuredPool } : {}),
    experimental: {
      fsModuleCache: enableFsModuleCache && isKunRootRun,
      // Keep Kun's cache separate from the parent desktop repo (different Vite version & lockfile).
      fsModuleCachePath: resolve(configDir, 'node_modules/.vitest-cache-kun')
    },
    ...(projects ? { projects } : { include: ['tests/**/*.test.ts', 'src/**/*.test.ts'] }),
    ...(!process.env.CI && !process.env.VITEST_MAX_WORKERS && process.platform !== 'win32'
      ? { maxWorkers: localMaxWorkers }
      : {}),
    ...(process.platform === 'win32' ? { maxWorkers: 1 } : {})
  }
})
