import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RUNTIME_ROOT_MARKER = 'runtime-build.json'
const RUNTIME_BOOTSTRAP_ARTIFACT = join('cli', 'serve-entry.js')

/**
 * Absolute directory of the compiled runtime root (`kun/dist`).
 *
 * Production entries are bundled into a single file per entrypoint, so a
 * module's own `import.meta.url` no longer sits beside the artifact that gets
 * spawned or imported by path. Resolve from the runtime root marker instead of
 * counting directory levels so bundles and the plain tsc output agree.
 */
export function runtimeRootDirectory(moduleUrl: string): string {
  const fromModule = dirname(fileURLToPath(moduleUrl))
  let current = fromModule
  for (;;) {
    if (
      existsSync(join(current, RUNTIME_ROOT_MARKER)) ||
      existsSync(join(current, RUNTIME_BOOTSTRAP_ARTIFACT))
    ) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) return join(kunPackageDirectory(moduleUrl), 'dist')
    current = parent
  }
}

/** File URL of a compiled runtime artifact such as `cli/serve-entry.js`. */
export function runtimeFileUrl(moduleUrl: string, artifact: string): URL {
  return pathToFileURL(join(runtimeRootDirectory(moduleUrl), artifact))
}

/**
 * Absolute directory of the Kun package root (`kun/`).
 *
 * The nearest `package.json` is used instead of a fixed number of `..` hops,
 * which is the only marker that survives every layout: the source tree, the
 * compiled `dist` tree, a bundled entry, and an npm install whose dependencies
 * are hoisted above `kun/node_modules` (or absent entirely).
 */
export function kunPackageDirectory(moduleUrl: string): string {
  const fromModule = dirname(fileURLToPath(moduleUrl))
  let current = fromModule
  for (;;) {
    if (existsSync(join(current, 'package.json'))) return current
    const parent = dirname(current)
    if (parent === current) return fromModule
    current = parent
  }
}
