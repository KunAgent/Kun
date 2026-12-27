import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import { designModelViewerPlugin } from './scripts/lib/design-model-viewer-plugin'
import { classifyGuiTestFiles, lucideDirectImportPlugin } from './scripts/lib/vitest-gui-helpers.mjs'

const configDir = dirname(fileURLToPath(import.meta.url))
const localMaxWorkers = Math.max(1, Math.min(3, Math.floor(availableParallelism() * 0.4)))
const enableFsModuleCache = !process.env.CI && process.env.KUN_VITEST_FS_CACHE !== '0'
const enableLucideDirect = process.env.KUN_VITEST_LUCIDE_DIRECT !== '0'
const forceIsolate = process.env.KUN_VITEST_ISOLATE === '1'
const configuredPool =
  process.env.KUN_VITEST_POOL === 'threads' ||
  process.env.KUN_VITEST_POOL === 'forks' ||
  process.env.KUN_VITEST_POOL === 'vmThreads'
    ? process.env.KUN_VITEST_POOL
    : undefined

const conditionalExcludes = [
  ...(process.env.KUN_ENGAGEMENT_LIVE === '1' ? [] : ['src/main/engagement/live.test.ts']),
  ...(process.env.KUN_REAL_TEX_TESTS === '1'
    ? []
    : [
        'src/main/services/latex/real-tex.integration.test.ts',
        'src/main/services/latex/toolchain-install.integration.test.ts'
      ])
]
const baseExclude = [...configDefaults.exclude, ...conditionalExcludes]
const isRootWorkspaceRun = resolve(process.cwd()) === configDir
const tiers =
  forceIsolate || !isRootWorkspaceRun
    ? null
    : classifyGuiTestFiles(
        configDir,
        resolve(configDir, 'node_modules/.vitest-tiers-gui.json'),
        conditionalExcludes
      )

const sharedViteBase = {
  plugins: [designModelViewerPlugin(configDir), ...(enableLucideDirect ? [lucideDirectImportPlugin(configDir)] : [])],
  resolve: {
    alias: {
      '@renderer': resolve(configDir, 'src/renderer/src'),
      '@shared': resolve(configDir, 'src/shared'),
      '@kun/provider-catalog': resolve(configDir, 'packages/provider-catalog/src/index.ts'),
      '@kun/extension-api': resolve(configDir, 'packages/extension-api/src/index.ts')
    }
  },
  // Skip Tailwind/Autoprefixer PostCSS compilation during unit tests;
  // production builds use electron.vite.config.ts and remain untouched.
  css: {
    postcss: {
      plugins: []
    }
  }
}

const sharedProjectTest = {
  css: false,
  ...(enableLucideDirect
    ? {
        server: {
          deps: {
            // lucide-react has no "type": "module"; inline rewritten icon files across Node versions.
            inline: [/^lucide-react\/dist\/esm\//]
          }
        }
      }
    : {}),
  // Newer Node versions expose their own storage on the globals jsdom populates.
  execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage')
    ? ['--no-experimental-webstorage']
    : [],
  env: {
    KUN_DISABLE_OS_CREDENTIAL_STORE: '1'
  },
  exclude: baseExclude,
  ...(process.platform === 'win32' ? { testTimeout: 15_000 } : {})
}

const projects = tiers
  ? [
      ...(tiers.nodeShared.length > 0
        ? [
            {
              ...sharedViteBase,
              test: {
                ...sharedProjectTest,
                name: 'gui-node-shared',
                environment: 'node' as const,
                include: tiers.nodeShared,
                isolate: false,
                setupFiles: [resolve(configDir, 'scripts/lib/vitest-jsdom-reset.mjs')],
                pool: configuredPool ?? 'threads'
              }
            }
          ]
        : []),
      ...(tiers.jsdomShared.length > 0
        ? [
            {
              ...sharedViteBase,
              test: {
                ...sharedProjectTest,
                name: 'gui-jsdom-shared',
                environment: 'jsdom' as const,
                include: tiers.jsdomShared,
                isolate: false,
                setupFiles: [resolve(configDir, 'scripts/lib/vitest-jsdom-reset.mjs')],
                ...(configuredPool ? { pool: configuredPool } : {})
              }
            }
          ]
        : []),
      ...(tiers.jsdomIsolated.length > 0
        ? [
            {
              ...sharedViteBase,
              test: {
                ...sharedProjectTest,
                name: 'gui-jsdom-isolated',
                environment: 'jsdom' as const,
                include: tiers.jsdomIsolated,
                isolate: true,
                ...(configuredPool ? { pool: configuredPool } : {})
              }
            }
          ]
        : []),
      ...(tiers.nodeIsolated.length > 0
        ? [
            {
              ...sharedViteBase,
              test: {
                ...sharedProjectTest,
                name: 'gui-node-isolated',
                environment: 'node' as const,
                include: tiers.nodeIsolated,
                isolate: true,
                ...(configuredPool ? { pool: configuredPool } : {})
              }
            }
          ]
        : [])
    ]
  : null

export default defineConfig({
  ...sharedViteBase,
  test: {
    ...sharedProjectTest,
    environment: 'node',
    ...(configuredPool ? { pool: configuredPool } : {}),
    experimental: {
      fsModuleCache: enableFsModuleCache && isRootWorkspaceRun,
      // Separate from kun/node_modules/.vitest-cache-kun so lockfile hashes never wipe each other.
      fsModuleCachePath: resolve(configDir, 'node_modules/.vitest-cache-gui')
    },
    ...(projects ? { projects } : { include: ['src/**/*.test.ts'] }),
    ...(!process.env.CI && !process.env.VITEST_MAX_WORKERS && process.platform !== 'win32'
      ? { maxWorkers: localMaxWorkers }
      : {}),
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {})
  }
})
