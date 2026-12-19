import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const CACHE_VERSION = 3

// Conservative signals that a test mutates module bindings, globals, timers,
// process state, or shared i18n language and should remain isolated.
export const GUI_ISOLATION_PATTERN = new RegExp(
  [
    String.raw`\bvi\.(?:mock|doMock|unmock|resetModules|stubEnv|hoisted|useFakeTimers)\s*\(`,
    String.raw`\bvi\.stubGlobal\s*\(\s*(?!['"]IS_REACT_ACT_ENVIRONMENT['"]\s*,)`,
    String.raw`\bmock\.module\s*\(`,
    String.raw`\bModule\._load\b`,
    String.raw`\bsyncBuiltinESMExports\b`,
    String.raw`\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=`,
    String.raw`\bdelete\s+process\.env\b`,
    String.raw`\bObject\.(?:assign|defineProperty|setPrototypeOf)\s*\(\s*(?:process(?:\.env)?|globalThis|global|window|document|navigator)\b`,
    String.raw`\b(?:globalThis|global)\.(?!IS_REACT_ACT_ENVIRONMENT\b)[A-Za-z0-9_]+\s*=`,
    String.raw`\bdelete\s+(?:globalThis|global)\.(?!IS_REACT_ACT_ENVIRONMENT\b)[A-Za-z0-9_]+`,
    String.raw`\(\s*(?:globalThis|global)\s+as\b[^)]*\)\s*(?:\.\s*(?!IS_REACT_ACT_ENVIRONMENT\b)[A-Za-z0-9_$]+|\[\s*['"](?!IS_REACT_ACT_ENVIRONMENT['"])[^\]]+\])\s*=`,
    String.raw`\bdelete\s+\(\s*(?:globalThis|global)\s+as\b[^)]*\)\s*\.\s*(?!IS_REACT_ACT_ENVIRONMENT\b)[A-Za-z0-9_$]+`,
    String.raw`\bReflect\.(?:set|defineProperty|deleteProperty)\s*\(\s*(?:globalThis|global|process|window|document|navigator)\b`,
    String.raw`\bprocess\.(?:on|once|prependListener|prependOnceListener|removeAllListeners|chdir|umask)\s*\(`,
    String.raw`\bprocess\.exitCode\s*=`,
    String.raw`\bvi\.spyOn\s*\(\s*(?:process|globalThis|global|window|document|navigator|console|Date|Math|Buffer)\b`,
    String.raw`\.changeLanguage\s*\(`
  ].join('|')
)

const VITEST_ENV_PATTERN = /@vitest-environment\s+([A-Za-z0-9_-]+)/

// Explicit isolation overrides for tests that share module-level singletons
// without matching the static syntax pattern above.
export const GUI_ALWAYS_ISOLATED = new Set([
  // Calls setAvailableDiskSpaceForTest(0) on a module-level singleton.
  'src/main/services/git-checkpoint-service.storage.test.ts',
  // Large base64 data-URL regex hits worker_threads' smaller default V8 stack limit.
  'src/main/kun-account/share-poster-save.test.ts',
  // Runtime shutdown closes process admission for the entire worker.
  'src/main/runtime-data-dir-migration-lock.test.ts',
  'src/main/services/latex/process.test.ts',
  'src/main/services/latex/real-tex.integration.test.ts',
  'src/main/services/latex/toolchain-install.integration.test.ts',
  // The .ts entry imports a .tsx suite that mocks the shared animation clock.
  'src/renderer/src/components/chat/stream-decode.test.ts',
  // Mutates and asserts module-level lucide lazy-barrel loaded state.
  'src/renderer/src/components/lucide-icon-by-name.test.ts',
  'src/renderer/src/components/lucide-icon-catalog.test.ts'
])

function walkTestFiles(rootDir, subDir, out) {
  const stack = [[join(rootDir, subDir), subDir]]
  while (stack.length > 0) {
    const [absDir, relDir] = stack.pop()
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out' || entry.name === '.git') {
        continue
      }
      const absPath = join(absDir, entry.name)
      const relPath = `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        stack.push([absPath, relPath])
      } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
        out.push(relPath)
      }
    }
  }
}

export function classifyGuiTestFiles(rootDir, cachePath, excludedFiles = []) {
  const excluded = new Set(excludedFiles)
  let previous = null
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    if (parsed && parsed.version === CACHE_VERSION && parsed.files) {
      previous = parsed.files
    }
  } catch {
    previous = null
  }

  const discovered = []
  walkTestFiles(rootDir, 'src', discovered)
  discovered.sort()

  const nextFiles = {}
  const nodeShared = []
  const nodeIsolated = []
  const jsdomShared = []
  const jsdomIsolated = []
  let dirty = previous === null

  for (const relPath of discovered) {
    if (excluded.has(relPath)) continue
    let st
    try {
      st = statSync(join(rootDir, relPath))
    } catch {
      continue
    }
    const prev = previous?.[relPath]
    let env
    let iso
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
      env = prev.env
      iso = prev.iso
      nextFiles[relPath] = prev
    } else {
      dirty = true
      const source = readFileSync(join(rootDir, relPath), 'utf8')
      const envMatch = VITEST_ENV_PATTERN.exec(source)
      env = envMatch ? envMatch[1] : 'node'
      iso = GUI_ISOLATION_PATTERN.test(source)
      nextFiles[relPath] = { mtimeMs: st.mtimeMs, size: st.size, env, iso }
    }

    const mustIsolate = iso || GUI_ALWAYS_ISOLATED.has(relPath)
    if (env === 'jsdom') {
      if (mustIsolate) jsdomIsolated.push(relPath)
      else jsdomShared.push(relPath)
    } else if (env === 'node' && !mustIsolate) {
      nodeShared.push(relPath)
    } else {
      nodeIsolated.push(relPath)
    }
  }

  if (!dirty && previous && Object.keys(previous).length !== Object.keys(nextFiles).length) {
    dirty = true
  }

  if (dirty && cachePath) {
    try {
      mkdirSync(dirname(cachePath), { recursive: true })
      const tmpPath = `${cachePath}.${process.pid}.tmp`
      writeFileSync(tmpPath, JSON.stringify({ version: CACHE_VERSION, files: nextFiles }), 'utf8')
      renameSync(tmpPath, cachePath)
    } catch {
      // Cache persistence is best-effort.
    }
  }

  return { nodeShared, nodeIsolated, jsdomShared, jsdomIsolated }
}

export function buildLucideExportMap(barrelSource) {
  const map = new Map()
  const exportLineRe = /export\s*\{([^}]+)\}\s*from\s*'\.\/([^']+\.js)'\s*;/g
  for (const match of barrelSource.matchAll(exportLineRe)) {
    const clause = match[1]
    const relTarget = match[2]
    for (const part of clause.split(',')) {
      const trimmed = part.trim()
      const aliasMatch = /^default\s+as\s+([A-Za-z0-9_$]+)$/.exec(trimmed)
      if (aliasMatch) {
        map.set(aliasMatch[1], `lucide-react/dist/esm/${relTarget}`)
      }
    }
  }
  return map
}

export function rewriteLucideImports(code, exportMap) {
  if (!code.includes('lucide-react') || exportMap.size === 0) return null
  let changed = false
  const importRe = /^([ \t]*)import\s+(type\s+)?\{([^}]+)\}\s*from\s*['"]lucide-react['"]\s*;?/gm
  const rewritten = code.replace(importRe, (full, indent, topLevelType, body) => {
    if (topLevelType) return full
    const directLines = []
    const fallbackSpecs = []
    for (const rawPart of body.split(',')) {
      const part = rawPart.trim()
      if (!part) continue
      if (/^type\s+/.test(part)) {
        fallbackSpecs.push(part)
        continue
      }
      const specMatch = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(part)
      if (!specMatch) {
        fallbackSpecs.push(part)
        continue
      }
      const importedName = specMatch[1]
      const localName = specMatch[2] ?? importedName
      const target = exportMap.get(importedName)
      if (!target) {
        fallbackSpecs.push(part)
        continue
      }
      directLines.push(`${indent}import ${localName} from '${target}';`)
    }
    if (directLines.length === 0) return full
    changed = true
    if (fallbackSpecs.length > 0) {
      directLines.push(`${indent}import { ${fallbackSpecs.join(', ')} } from 'lucide-react';`)
    }
    return directLines.join('\n')
  })
  return changed ? rewritten : null
}

// Files that explicitly exercise dynamic `import('lucide-react')` barrel identity (`===`)
// keep the pre-bundled CJS entry to avoid transforming 1,600+ individual ESM icons cold.
const LUCIDE_BARREL_IDENTITY_RE = /[/\\]lucide-icon-(?:catalog|by-name)(?:\.test)?\.tsx?(?:\?|$)/

// Test-only Vite plugin: skips the 860KB / 5,586-export lucide-react barrel by
// rewriting named icon imports to their exact ESM files in lucide-react/dist/esm.
export function lucideDirectImportPlugin(rootDir) {
  const barrelPath = join(rootDir, 'node_modules', 'lucide-react', 'dist', 'esm', 'lucide-react.js')
  let exportMap = new Map()
  try {
    exportMap = buildLucideExportMap(readFileSync(barrelPath, 'utf8'))
  } catch {
    exportMap = new Map()
  }

  return {
    name: 'kun-vitest-lucide-direct-import',
    enforce: 'pre',
    transform(code, id) {
      if (exportMap.size === 0) return null
      if (id.includes('/node_modules/') || id.includes('\\node_modules\\')) return null
      if (LUCIDE_BARREL_IDENTITY_RE.test(id)) return null
      if (!/\.(?:[cm]?[jt]sx?)(?:\?|$)/.test(id)) return null
      const output = rewriteLucideImports(code, exportMap)
      return output ? { code: output, map: null } : null
    }
  }
}
