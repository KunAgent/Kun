import { availableParallelism } from 'node:os'
import { resolve } from 'path'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      '@kun/provider-catalog': resolve('packages/provider-catalog/src/index.ts'),
      '@kun/extension-api': resolve('packages/extension-api/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    // Newer Node versions expose their own storage on the globals jsdom populates.
    execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage')
      ? ['--no-experimental-webstorage']
      : [],
    env: {
      KUN_DISABLE_OS_CREDENTIAL_STORE: '1'
    },
    include: ['src/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.KUN_ENGAGEMENT_LIVE === '1' ? [] : ['src/main/engagement/live.test.ts']),
      ...(process.env.KUN_REAL_TEX_TESTS === '1'
        ? []
        : [
            'src/main/services/latex/real-tex.integration.test.ts',
            'src/main/services/latex/toolchain-install.integration.test.ts'
          ])
    ],
    ...(!process.env.CI
      ? { maxWorkers: Math.max(1, Math.min(6, Math.floor(availableParallelism() * 0.75))) }
      : {}),
    ...(process.platform === 'win32' ? { maxWorkers: 2, testTimeout: 15_000 } : {})
  }
})
