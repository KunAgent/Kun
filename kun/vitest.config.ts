import { availableParallelism } from 'node:os'
import { resolve } from 'path'
import { configDefaults, defineConfig } from 'vitest/config'

const localMaxWorkers = Math.max(1, Math.min(3, Math.floor(availableParallelism() * 0.4)))
const enableFsModuleCache = !process.env.CI && process.env.KUN_VITEST_FS_CACHE !== '0'
const configuredPool =
  process.env.KUN_VITEST_POOL === 'threads' || process.env.KUN_VITEST_POOL === 'forks'
    ? process.env.KUN_VITEST_POOL
    : undefined

export default defineConfig({
  resolve: {
    // Match the internal alias exactly so public packages such as
    // `@kun/extension-api` keep normal Node package resolution.
    alias: [{ find: /^@kun$/, replacement: resolve('src') }]
  },
  test: {
    environment: 'node',
    ...(configuredPool ? { pool: configuredPool } : {}),
    experimental: {
      fsModuleCache: enableFsModuleCache
    },
    env: {
      KUN_DISABLE_OS_CREDENTIAL_STORE: '1'
    },
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.KUN_DEVIN_LIVE_SMOKE === '1'
        ? []
        : ['src/runtime/acp/acp-devin-live.test.ts']),
      ...(process.env.KUN_BENCH === '1'
        ? []
        : [
            'src/benchmark/replay-benchmark.test.ts',
            'src/benchmark/replay-benchmark-quality.test.ts'
          ])
    ],
    globals: false,
    ...(!process.env.CI && !process.env.VITEST_MAX_WORKERS && process.platform !== 'win32'
      ? { maxWorkers: localMaxWorkers }
      : {}),
    ...(process.platform === 'win32'
      ? {
          maxWorkers: 1,
          testTimeout: 60_000,
          hookTimeout: 60_000
        }
      : {})
  }
})
