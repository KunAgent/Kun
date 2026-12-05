// @ts-nocheck
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DESIGN_ROOTS = [
  'src/renderer/src/components/design',
  'src/renderer/src/design'
]

function collectSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir)
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(dir, entry)
    const stat = statSync(fullPath)
    if (stat.isDirectory()) {
      files.push(...collectSourceFiles(fullPath))
      continue
    }
    if (/\.(test\.)?[tj]sx?$/.test(fullPath)) files.push(fullPath)
  }
  return files
}

describe('design module boundaries', () => {
  const files = DESIGN_ROOTS.flatMap(collectSourceFiles)

  it('uses functional module names instead of mechanical split suffixes', () => {
    const mechanicalNames = files
      .map((file) => file.replace(/\\/g, '/'))
      .filter((file) =>
        /(?:^|\/)(?:chunk-\d+|helpers-\d+|static-audit-rules-\d+|runtime-script-segment-.+)\.(?:test\.)?[tj]sx?$/.test(file) ||
        /(?:auditdesignhtmlquality|builddesignhtmlqualityrepairprompt|prototype-player|design-turn-prompt)-\d+\.test\.tsx?$/.test(file)
      )

    expect(mechanicalNames).toEqual([])
  })

  it('keeps the unified preview host as the only webview creator', () => {
    const webviewFiles = files
      .filter((file) => /<webview[\s/]/.test(readFileSync(file, 'utf8')))
      .map((file) => file.replace(/\\/g, '/'))

    expect(webviewFiles).toEqual([
      'src/renderer/src/components/design/DesignHtmlPreviewHost.tsx'
    ])
  })

  it('does not keep the legacy project canvas preview around', () => {
    expect(existsSync('src/renderer/src/components/design/DesignProjectCanvas.tsx')).toBe(false)
  })
})
