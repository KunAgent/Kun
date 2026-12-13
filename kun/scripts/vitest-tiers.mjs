import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const CACHE_VERSION = 3

// Conservative signals that a test mutates module bindings, globals, timers, or
// process-wide state and should stay on an isolated Vitest worker context.
export const KUN_ISOLATION_PATTERN = new RegExp(
  [
    String.raw`\bvi\.(?:mock|doMock|unmock|resetModules|stubGlobal|stubEnv|hoisted|useFakeTimers)\s*\(`,
    // This ADE fixture mocks fs.stat for a virtual checkout. A cached
    // DispatchDeliverer would otherwise retain the real filesystem binding.
    String.raw`\bfrom\s*['"][^'"]*/manager-controls-test-support\.js['"]`,
    String.raw`\bmock\.module\s*\(`,
    String.raw`\bModule\._load\b`,
    String.raw`\bsyncBuiltinESMExports\b`,
    String.raw`\bprocess\.env(?:\.[A-Za-z0-9_]+|\[[^\]]+\])\s*=`,
    String.raw`\bdelete\s+process\.env\b`,
    String.raw`\bObject\.(?:assign|defineProperty|setPrototypeOf)\s*\(\s*(?:process(?:\.env)?|globalThis|global)\b`,
    String.raw`\b(?:globalThis|global)\.[A-Za-z0-9_]+\s*=`,
    String.raw`\bdelete\s+(?:globalThis|global)\.[A-Za-z0-9_]+`,
    String.raw`\(\s*(?:globalThis|global)\s+as\b[^)]*\)\s*(?:\.\s*[A-Za-z0-9_$]+|\[[^\]]+\])\s*=`,
    String.raw`\bdelete\s+\(\s*(?:globalThis|global)\s+as\b[^)]*\)\s*\.\s*[A-Za-z0-9_$]+`,
    String.raw`\bReflect\.(?:set|defineProperty|deleteProperty)\s*\(\s*(?:globalThis|global|process)\b`,
    String.raw`\bconfigureManagerAtomicJsonClient\s*\(`,
    String.raw`\bprocess\.(?:on|once|prependListener|prependOnceListener|removeAllListeners|chdir|umask)\s*\(`,
    String.raw`\bprocess\.exitCode\s*=`,
    String.raw`\bvi\.spyOn\s*\(\s*(?:process|globalThis|global|console|Date|Math|Buffer)\b`
  ].join('|')
)

// Tests intentionally stressing process memory, native worker lifetime, or
// module-level singletons that must always execute in isolation.
export const KUN_ALWAYS_ISOLATED = new Set([
  'src/manager/large-thread-mutations.test.ts',
  'src/loop/tool-execution-memory-regression.test.ts',
  // Timing/state-sensitive suites verified to require isolated workers.
  'src/rooms/room-delivery-service.test.ts',
  'src/runtime/acp/acp-runtime.timing.test.ts',
  'src/runtime/acp/acp-session-state-bounds.test.ts'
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
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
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

export function needsKunIsolation(relPath, source) {
  if (KUN_ALWAYS_ISOLATED.has(relPath)) return true
  return KUN_ISOLATION_PATTERN.test(source)
}

export function classifyKunTestFiles(rootDir, cachePath, excludedFiles = []) {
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
  walkTestFiles(rootDir, 'tests', discovered)
  discovered.sort()

  const nextFiles = {}
  const shared = []
  const isolated = []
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
    let iso
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
      iso = prev.iso
      nextFiles[relPath] = prev
    } else {
      dirty = true
      const source = readFileSync(join(rootDir, relPath), 'utf8')
      iso = KUN_ISOLATION_PATTERN.test(source)
      nextFiles[relPath] = { mtimeMs: st.mtimeMs, size: st.size, iso }
    }
    if (iso || KUN_ALWAYS_ISOLATED.has(relPath)) {
      isolated.push(relPath)
    } else {
      shared.push(relPath)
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
      // Cache persistence is best-effort (e.g., read-only checkouts).
    }
  }

  return { shared, isolated }
}
