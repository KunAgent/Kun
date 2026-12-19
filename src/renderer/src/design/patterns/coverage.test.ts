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

  it('verifies static chart structure, text legends, keyboard focus, target progress, and reduced motion without faking runtime checks', () => {
    const trend = selectPatterns('设计现金流趋势面积图卡，切换周期对比上期差值')!
    const trendFile = board('trend', trend.hash)
    const goodTrend = `
      <style>
        .bar { transition: height 180ms ease-out; }
        @media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
      </style>
      <article aria-label="Cash Flow Card">
        <header>
          <svg data-kun-icon="lucide:trending-up" width="16" height="16"><path d="M2 12l4-4 3 3 5-5"/></svg>
          <h2>Cash Flow</h2>
          <p>$18,645.16 (+4.82% vs last quarter)</p>
          <button type="button" aria-pressed="true">Month</button>
          <button type="button" aria-pressed="false">Quarter</button>
        </header>
        <figure>
          <svg viewBox="0 0 400 180" role="img" aria-label="Monthly cash flow comparison">
            <rect x="20" y="60" width="24" height="100" fill="#e5e7eb" role="button" tabindex="0" aria-label="May 5: $14,200" />
            <rect x="60" y="30" width="24" height="130" fill="#16a34a" role="button" tabindex="0" aria-label="May 7: $25,833" />
            <rect x="100" y="70" width="24" height="90" fill="#e5e7eb" role="button" tabindex="0" aria-label="May 8: $12,100" />
          </svg>
        </figure>
      </article>`
    const trendChecks = patternCoverage(trend, [trendFile], undefined, new Map([[trendFile.relativePath, goodTrend]]))
    expect(trendChecks.find(f => f.check === 'chart-accessible-context')?.status).toBe('covered')
    expect(trendChecks.find(f => f.check === 'selected-semantics')?.status).toBe('covered')
    expect(trendChecks.find(f => f.check === 'chart-keyboard-focus')?.status).toBe('covered')
    expect(trendChecks.find(f => f.check === 'reduced-motion-fallback')?.status).toBe('covered')
    expect(trendChecks.find(f => f.check === 'tooltip-delta-accuracy')?.status).toBe('manual')

    const brokenTrend = `
      <style>
        @media (prefers-reduced-motion: reduce) {}
        .bar { transition: height 180ms ease-out; }
      </style>
      <svg viewBox="0 0 400 180"><title>Chart</title>
        <rect x="20" y="60" width="24" height="100" onclick="selectBar(0)" />
        <rect x="60" y="30" width="24" height="130" onclick="selectBar(1)" />
        <rect x="100" y="70" width="24" height="90" onclick="selectBar(2)" />
      </svg>`
    const badTrendChecks = patternCoverage(trend, [trendFile], undefined, new Map([[trendFile.relativePath, brokenTrend]]))
    expect(badTrendChecks.find(f => f.check === 'chart-accessible-context')?.status).toBe('missing')
    expect(badTrendChecks.find(f => f.check === 'chart-keyboard-focus')?.status).toBe('missing')
    expect(badTrendChecks.find(f => f.check === 'reduced-motion-fallback')?.status).toBe('missing')

    const breakdown = selectPatterns('设计支出分类拆解图表卡，展示各分类占比和图例汇总')!
    const breakdownFile = board('breakdown', breakdown.hash)
    const goodBreakdown = `
      <figure>
        <figcaption>Monthly spending breakdown · $4,250</figcaption>
        <svg viewBox="0 0 360 120">
          <rect x="0" y="20" width="160" height="24" fill="#2563eb" role="button" tabindex="0" aria-label="Housing $1,800 (42%)" />
          <rect x="164" y="20" width="96" height="24" fill="#16a34a" role="button" tabindex="0" aria-label="Food $1,050 (25%)" />
          <rect x="264" y="20" width="96" height="24" fill="#f59e0b" role="button" tabindex="0" aria-label="Travel $1,400 (33%)" />
        </svg>
        <ul>
          <li><span>Housing</span><span>$1,800 (42%)</span></li>
          <li><span>Food</span><span>$1,050 (25%)</span></li>
          <li><span>Travel</span><span>$1,400 (33%)</span></li>
        </ul>
      </figure>`
    const breakdownChecks = patternCoverage(breakdown, [breakdownFile], undefined, new Map([[breakdownFile.relativePath, goodBreakdown]]))
    expect(breakdownChecks.find(f => f.check === 'chart-accessible-context')?.status).toBe('covered')
    expect(breakdownChecks.find(f => f.check === 'chart-text-legend')?.status).toBe('covered')
    expect(breakdownChecks.find(f => f.check === 'chart-keyboard-focus')?.status).toBe('covered')
    expect(breakdownChecks.find(f => f.check === 'breakdown-sum-integrity')?.status).toBe('manual')

    const colorOnlyBreakdown = `
      <svg viewBox="0 0 360 120" aria-label="Monthly spending breakdown">
        <rect x="0" y="20" width="120" height="24" fill="#2563eb" />
        <rect x="124" y="20" width="110" height="24" fill="#16a34a" />
        <rect x="238" y="20" width="110" height="24" fill="#f59e0b" />
      </svg>`
    const badBreakdownChecks = patternCoverage(breakdown, [breakdownFile], undefined, new Map([[breakdownFile.relativePath, colorOnlyBreakdown]]))
    expect(badBreakdownChecks.find(f => f.check === 'chart-text-legend')?.status).toBe('missing')

    const target = selectPatterns('设计季度销售目标进度卡，追踪达成率与剩余差额阈值')!
    const targetFile = board('target', target.hash)
    const goodTarget = `
      <section>
        <label for="sales-meter">Q4 Sales Target</label>
        <meter id="sales-meter" value="82" min="0" max="100"></meter>
        <p role="status">On track · $18,000 remaining to $100,000 target</p>
      </section>`
    const targetChecks = patternCoverage(target, [targetFile], undefined, new Map([[targetFile.relativePath, goodTarget]]))
    expect(targetChecks.find(f => f.check === 'target-progress-semantics')?.status).toBe('covered')
    expect(targetChecks.find(f => f.check === 'status-text')?.status).toBe('covered')
    expect(targetChecks.find(f => f.check === 'target-threshold-states')?.status).toBe('manual')

    const badTargetChecks = patternCoverage(target, [targetFile], undefined, new Map([[targetFile.relativePath, '<div role="progressbar"></div>']]))
    expect(badTargetChecks.find(f => f.check === 'target-progress-semantics')?.status).toBe('missing')

    const hiddenChartChecks = patternCoverage(trend, [trendFile], undefined, new Map([[trendFile.relativePath, `<div hidden>${goodTrend}</div>`]]))
    expect(hiddenChartChecks.every(f => f.status === 'manual')).toBe(true)
  })
})
