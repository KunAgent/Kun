#!/usr/bin/env node
// Bundled production entrypoints for the Kun runtime.
//
// The packaged desktop launches `dist/cli/serve-entry.js` for the Runtime and
// `dist/manager/manager-entry.js` for the Service Manager. Shipping every
// module as its own file made a cold Runtime import read ~2,300 ESM files
// (~15 MB) before the HTTP server could listen, so the runtime composition
// root (`cli/serve-main.js`) and the Manager entry are now one ESM file each,
// replacing their tsc output in place.
//
// `cli/serve-entry.js` stays a tsc-emitted version gate that dynamically
// imports the bundle, so an unsupported Node version still gets the diagnosed
// error before any runtime dependency loads.
//
// Dependencies stay external: native addons, `__dirname`-relative asset lookups
// inside packages, and singleton module identity behave exactly as they do for
// the tsc output. Only first-party modules are inlined, and
// `src/runtime/runtime-file-paths.ts` keeps artifacts that are spawned or
// imported by path (workers, the extension host runner, the Manager entry)
// anchored to kun/dist instead of to the module performing the lookup.
import { existsSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const RUNTIME_BUNDLE_ENTRIES = [
  { source: 'src/cli/serve-main.ts', artifact: 'cli/serve-main.js' },
  { source: 'src/manager/manager-entry.ts', artifact: 'manager/manager-entry.js' }
]

// Specifiers that must stay emitted files instead of being inlined:
// - the terminal UI renders JSX through vite/solid and runs on its own Node
//   interpreter;
// - `serve-main` loads every non-serve subcommand on demand so the desktop
//   Runtime never carries those CLIs, and bundling must not reverse that.
// Bundles replace their entry inside the same directory, so these specifiers
// still address the same emitted paths.
export const EXTERNAL_RUNTIME_MODULES = [
  '../tui/*',
  '../cli/serve-main.js',
  './host-cli.js',
  './manager-retire.js',
  './extension-cli.js',
  './gateway-cli.js',
  './room-cli.js',
  './worker-callback-cli.js',
  './self-update.js',
  './mcp-bridge-cli.js',
  './agent-cli.js'
]

// Native addons and packages that resolve assets relative to their own install
// directory can never be inlined. `packages: 'external'` already keeps every
// dependency outside the bundle; this list states the load-bearing cases.
export const EXTERNAL_PACKAGES = [
  'better-sqlite3',
  'node-pty',
  'sharp',
  '@computer-use/*',
  '@trycua/*',
  '@napi-rs/*',
  '@kun/*'
]

const kunRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function loadEsbuild() {
  try {
    return createRequire(import.meta.url)('esbuild')
  } catch (error) {
    throw new Error(
      '[runtime-bundles] esbuild is unavailable. It is a root devDependency ' +
        '(package.json) resolved from the repository node_modules; run `npm ci` ' +
        'at the repository root before building Kun',
      { cause: error }
    )
  }
}

function isExternalRuntimeModule(specifier) {
  return EXTERNAL_RUNTIME_MODULES.some((pattern) => {
    const [prefix, suffix] = pattern.split('*')
    return specifier.startsWith(prefix ?? '') && specifier.endsWith(suffix ?? '')
  })
}

/** Keep deliberately deferred modules as emitted files (see the list above). */
function externalRuntimeModules() {
  return {
    name: 'kun-external-runtime-modules',
    setup(build) {
      // esbuild compiles `filter` with Go RE2, so it must stay a plain
      // expression: no `u`/`v` flags (a flag becomes `(?u)` and is rejected),
      // no lookbehind, no named groups, no backreferences.
      build.onResolve({ filter: /^\.{1,2}\// }, (args) =>
        isExternalRuntimeModule(args.path) ? { path: args.path, external: true } : undefined
      )
    }
  }
}

/**
 * Imports recorded for a bundle output. Every one of them must be a package or
 * one of the deliberately emitted modules above, so the shipped Runtime never
 * pulls an arbitrary loose `dist` module at load time.
 */
export function unbundledImports(output, allowedChunkOutputs = new Set()) {
  return (output?.imports ?? []).filter((entry) => {
    if (typeof entry?.path !== 'string') return true
    // Node builtins are always resolved by the runtime itself.
    if (entry.path.startsWith('node:')) return false
    if (allowedChunkOutputs.has(entry.path)) return false
    return (
      entry.external !== true ||
      (entry.path.startsWith('.') && !isExternalRuntimeModule(entry.path))
    )
  })
}

export async function buildRuntimeBundles(options = {}) {
  const root = resolve(options.root ?? kunRoot)
  const dist = join(root, 'dist')
  // Bundles replace tsc output in place, so the script must never run first and
  // leave a half-populated dist behind.
  const bootstrap = join(dist, 'cli', 'serve-entry.js')
  if (!existsSync(bootstrap)) {
    throw new Error(
      `[runtime-bundles] ${relative(root, bootstrap)} is missing; ` +
        'run "tsc -p tsconfig.build.json" before bundling'
    )
  }
  await rm(join(dist, 'chunks'), { recursive: true, force: true })
  const esbuild = options.esbuild ?? loadEsbuild()
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: RUNTIME_BUNDLE_ENTRIES.map(({ source, artifact }) => ({
      in: join(root, source),
      out: artifact.replace(/\.js$/u, '')
    })),
    outdir: dist,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    external: EXTERNAL_PACKAGES,
    plugins: [externalRuntimeModules()],
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    sourcemap: false,
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: true,
    legalComments: 'none',
    // Escape sparse non-ASCII characters so V8 stores multi-megabyte bundle
    // script sources as one-byte strings instead of promoting them to UTF-16.
    charset: 'ascii',
    logLevel: 'warning',
    metafile: true
  })
  const emittedOutputs = Object.keys(result.metafile?.outputs ?? {})
  const allowedChunkOutputs = new Set(
    emittedOutputs.filter((key) => /(?:^|\/)dist\/chunks\/[^/]+\.js$/u.test(key))
  )
  const bundles = []
  for (const { artifact } of RUNTIME_BUNDLE_ENTRIES) {
    const path = join(root, 'dist', artifact)
    // esbuild reports outputs relative to `absWorkingDir`; match on the tail so
    // a different working directory reports a clear error instead of throwing
    // a TypeError on an undefined output.
    const [, output] = Object.entries(result.metafile?.outputs ?? {})
      .find(([key]) => key === `dist/${artifact}` || key.endsWith(`/${artifact}`)) ?? []
    if (!output) {
      throw new Error(`[runtime-bundles] esbuild did not report an output for dist/${artifact}`)
    }
    const leftover = unbundledImports(output, allowedChunkOutputs)
    if (leftover.length > 0) {
      throw new Error(
        `[runtime-bundles] ${artifact} still depends on unbundled files: ` +
          leftover.map((entry) => entry.path).join(', ')
      )
    }
    for (const entry of output.imports ?? []) {
      const target = allowedChunkOutputs.has(entry.path)
        ? resolve(root, entry.path)
        : entry.path.startsWith('.')
          ? join(dirname(path), entry.path)
          : null
      if (!target) continue
      if (!existsSync(target)) {
        throw new Error(
          `[runtime-bundles] ${artifact} imports a missing emitted file: ${entry.path}`
        )
      }
    }
    // The tsc map described the pre-bundle module layout.
    await rm(`${path}.map`, { force: true })
    bundles.push({ artifact, bytes: (await stat(path)).size })
  }
  for (const chunkKey of allowedChunkOutputs) {
    const chunkPath = resolve(root, chunkKey)
    const artifact = relative(dist, chunkPath).split('\\').join('/')
    bundles.push({ artifact, bytes: (await stat(chunkPath)).size })
  }
  return bundles
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : ''
if (invokedPath === import.meta.url) {
  for (const bundle of await buildRuntimeBundles()) {
    const kib = Math.round(bundle.bytes / 1024)
    process.stdout.write(`[runtime-bundles] ${bundle.artifact} ${kib} KiB\n`)
  }
}
