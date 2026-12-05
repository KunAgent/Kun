import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  kunPackageDirectory,
  runtimeFileUrl,
  runtimeRootDirectory
} from './runtime-file-paths.js'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'kun-runtime-paths-'))
  roots.push(root)
  for (const file of files) {
    const path = join(root, ...file.split('/'))
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '')
  }
  return root
}

function moduleUrl(path: string): string {
  return pathToFileURL(path).href
}

describe('compiled runtime paths', () => {
  it('resolves the runtime root for a deeply nested tsc module', () => {
    const root = fixture(['dist/runtime-build.json', 'dist/adapters/tool/lsp-servers.js'])
    const from = moduleUrl(join(root, 'dist', 'adapters', 'tool', 'lsp-servers.js'))
    expect(runtimeRootDirectory(from)).toBe(join(root, 'dist'))
  })

  it('resolves the runtime root for a bundled entry without the build manifest', () => {
    const root = fixture(['dist/cli/serve-entry.js'])
    const from = moduleUrl(join(root, 'dist', 'cli', 'serve-entry.js'))
    expect(runtimeRootDirectory(from)).toBe(join(root, 'dist'))
    expect(fileURLToPath(runtimeFileUrl(from, 'extensions/host-runner.js')))
      .toBe(join(root, 'dist', 'extensions', 'host-runner.js'))
  })

  it('keeps path-loaded artifacts independent of the calling module depth', () => {
    const root = fixture([
      'dist/runtime-build.json',
      'dist/cli/serve-entry.js',
      'dist/manager/manager-launch.js'
    ])
    const fromManager = moduleUrl(join(root, 'dist', 'manager', 'manager-launch.js'))
    expect(fileURLToPath(runtimeFileUrl(fromManager, 'cli/serve-entry.js')))
      .toBe(join(root, 'dist', 'cli', 'serve-entry.js'))
    expect(fileURLToPath(runtimeFileUrl(fromManager, 'manager/usage-query-worker.js')))
      .toBe(join(root, 'dist', 'manager', 'usage-query-worker.js'))
  })

  it('finds the package root from both the source and the compiled tree', () => {
    const root = fixture([
      'package.json',
      'node_modules/.keep',
      'dist/runtime-build.json',
      'src/adapters/tool/lsp-servers.ts'
    ])
    expect(kunPackageDirectory(moduleUrl(join(root, 'src', 'adapters', 'tool', 'lsp-servers.ts'))))
      .toBe(root)
    expect(kunPackageDirectory(moduleUrl(join(root, 'dist', 'adapters', 'tool', 'lsp-servers.js'))))
      .toBe(root)
  })

  it('finds the package root when dependencies are hoisted out of kun/', () => {
    const root = fixture(['package.json', 'dist/cli/serve-entry.js'])
    expect(kunPackageDirectory(moduleUrl(join(root, 'dist', 'cli', 'serve-entry.js'))))
      .toBe(root)
  })

  it('falls back to the packaged dist directory when no marker exists', () => {
    const root = fixture(['package.json', 'node_modules/.keep', 'app/tool/entry.js'])
    const from = moduleUrl(join(root, 'app', 'tool', 'entry.js'))
    expect(runtimeRootDirectory(from)).toBe(join(root, 'dist'))
  })
})
