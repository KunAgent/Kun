import { describe, expect, it } from 'vitest'
import { buildImplementDesignPrompt } from '../design-implement-prompt'
import { parseArtifactMeta, serializeArtifactMeta } from '../design-artifact-persistence'
import { defaultDesignArtifactNode, type DesignArtifact } from '../design-types'
import { implementationPattern } from './binding'
import { patternCoverage, readyPatternBoards } from './coverage'
import { selectPatterns } from './select'

const snapshot = selectPatterns('折叠附件卡，显示数量和预览', { mode: 'manual', ids: ['artifact-disclosure'] })!
const html = '<details><summary>附件 1</summary><button>预览</button></details>'
function board(id = 'files', hash = snapshot.hash): DesignArtifact {
  const relativePath = `.kun-design/doc/${id}/v1.html`
  const createdAt = '2026-01-01T00:00:00Z'
  return { id, relativePath, title: id, kind: 'html', createdAt, updatedAt: createdAt, previewStatus: 'ready',
    versions: [{ id: `${id}-v1`, relativePath, createdAt, summary: '', patternHash: hash }] }
}

describe('pattern evidence and handoff', () => {
  it('associates the current version across restart, never loading instructions from its sidecar', () => {
    const file = board()
    const restored = parseArtifactMeta(serializeArtifactMeta(file), file.id, '.kun-design/doc/files')!
    expect(restored.versions[0].patternHash).toBe(snapshot.hash)
    const profile = { documentTarget: { documentId: 'doc', boardArtifactId: 'board' }, lockedAtTurnId: 't',
      patternSnapshot: snapshot, outputMedium: 'html', target: 'web', preset: 'none', version: 1, context: { tone: [] } } as const
    const locked = { ...profile, context: { tone: [] } }
    expect(implementationPattern(locked, 'elsewhere', restored)).toBeUndefined()
    expect(implementationPattern(locked, 'doc', { ...restored, relativePath: 'v2.html' })).toBeUndefined()
    const prompt = buildImplementDesignPrompt({ artifactTitle: '附件', artifactRelativePath: file.relativePath,
      workspaceRoot: '/tmp', designContext: { patternSnapshot: implementationPattern(locked, 'doc', restored) } })
    expect(prompt).toContain('preview-isolation')
    expect(prompt).toContain('artifact-disclosure@1')
    expect(prompt).not.toContain('示例（')
  })
  it('separates directions, versions, visibility, failed and pending artifacts', () => {
    const file = board()
    const excluded: DesignArtifact[] = [board('other', '12345678'), { ...file, previewStatus: 'error' },
      { ...file, previewStatus: 'pending' }, { ...file, node: { ...defaultDesignArtifactNode(1), boardHidden: true } },
      { ...file, direction: { id: 'a', name: 'a', status: 'archived' } }]
    expect(readyPatternBoards(excluded, snapshot)).toEqual([])
    const sources = new Map([[file.relativePath, html]])
    const findings = patternCoverage(snapshot, [file], 'unrelated', sources)
    expect(findings.every(f => f.status === 'na')).toBe(true)
    const active = patternCoverage(snapshot, [file], undefined, sources)
    expect(active.filter(f => f.status === 'covered').map(f => f.check)).toEqual(['disclosure-relationship', 'collapsed', 'expanded'])
    expect(active.find(f => f.check === 'preview-isolation')?.status).toBe('manual')
  })
  it('does not use self-reports or scripts, and preserves the locator of a broken sibling', () => {
    const files = [board(), board('bad')]
    const sources = new Map([[files[0].relativePath, `<div hidden>${html}</div><script>${html}</script><p data-state="expanded">expanded</p>`]])
    expect(patternCoverage(snapshot, files, undefined, sources).every(f => f.status === 'manual')).toBe(true)
    sources.set(files[0].relativePath, html)
    sources.set(files[1].relativePath, '<button aria-expanded="false" aria-controls="absent">Files</button>')
    expect(patternCoverage(snapshot, files, undefined, sources)[0]).toMatchObject({ status: 'missing', artifactId: 'bad' })
  })
  it('distinguishes separate retry controls from an actual isolation test', () => {
    const quota = selectPatterns('设计模型选择器，显示余额')!
    const file = board('quota', quota.hash)
    function inspect(source: string) {
      return patternCoverage(quota, [file], undefined, new Map([[file.relativePath, source]]))
    }
    expect(inspect('<button>切换并重试</button>')[0].status).toBe('missing')
    const checks = inspect('<button>选择</button><button>重试</button>')
    expect(checks[0].status).toBe('covered')
    expect(checks.find(f => f.check === 'retry-isolation')?.status).toBe('manual')
  })
})
