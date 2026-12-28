import { describe, expect, it } from 'vitest'
import {
  auditDesignHtmlQuality, buildDesignHtmlQualityRepairPrompt, formatDesignHtmlQualityFindings,
  mergeDesignHtmlQualityFindings, shouldAutoRepairDesignHtmlFinding
} from './design-html-quality'
import { inspectResponsiveHtml } from './html-quality/static-audit-responsive'
import { isResponsiveReview } from './html-quality/responsive-review'

function page(css: string, extra = '', viewport = 'width=device-width, initial-scale=1'): string {
  return `<!doctype html><html><head><title>Orders</title>\n<meta content="${viewport}" name = viewport>\n${extra}<style>\n${css}\n</style></head><body><main class="row"><button class="edit">Edit order</button></main></body></html>`
}
const codes = (css: string, extra?: string) => inspectResponsiveHtml(page(css, extra))!.findings.map(f => f.code)

describe('responsive source review', () => {
  it.each(['user-scalable=no', 'user-scalable = 0', 'maximum-scale=1.0', 'maximum-scale=1.5'])('recognizes %s regardless of attribute order', setting => {
    const findings = auditDesignHtmlQuality({ html: page('', '', `width=device-width, ${setting}`) })
    expect(findings).toContainEqual(expect.objectContaining({ code: 'viewport-zoom-restricted', line: 2, severity: 'warning' }))
    expect(findings.map(f => f.code)).not.toContain('missing-viewport')
  })

  it('ignores strings, comments, templates and script bodies without evaluating or resolving anything', () => {
    const html = page(`/* body { width: 1300px } @container (width>5px){} */
      main::after {content:"font-size:5vw; @media (min-width:1px)"} main{flex-wrap:wrap}`,
    `<script>throw new Error('<meta name="viewport" content="user-scalable=no"><style>body{width:1100px}</style>')</script>
      <template><style>body{height:100vh;overflow:hidden}</style></template>`, 'maximum-scale=2, user-scalable=yes')
    expect(inspectResponsiveHtml(html)?.findings).toEqual([])
  })

  const query = '@media (width > 20rem) { @container orders (min-width: 32rem) { .row {display:grid} } }'
  it('requires a size container and matches its name, not a declaration in a comment', () => {
    expect(codes('/* .list {container: orders / size} */' + query)).toEqual(['missing-query-container'])
    expect(codes('.list {container: other / inline-size}' + query)).toEqual(['missing-query-container'])
    expect(codes('.list {container-name: orders}' + query)).toEqual(['missing-query-container'])
    expect(codes(query + '.list {container: orders / inline-size}')).toEqual([])
    expect(codes(query + '.list {container-name: orders; container-type:size}')).toEqual([])
    expect(codes('@container (width > 10px) {main{display:grid}}', '<style>.list{container-type:inline-size}</style>')).toEqual([])
    expect(codes('@container style(--mode:dark){main{color:white}}')).not.toContain('missing-query-container')
  })

  it('does not assume rules are missing when a sheet is external or cannot be parsed', () => {
    expect(codes(query, '<link rel="stylesheet" href="offline.css">')).toEqual([])
    expect(codes('@import "orders.css";' + query)).toEqual([])
    expect(codes(query, '<style>.partial {</style>')).toEqual([])
    expect(inspectResponsiveHtml('<html data-kun-design-3d="1"><body></body></html>')).toBeUndefined()
    expect(inspectResponsiveHtml(' '.repeat(1_000_001))).toBeUndefined()
  })

  it('looks for a hidden action and a matching reveal rather than any hover selector', () => {
    const hover = '.edit{opacity:0}.row:hover .edit{opacity:1}'
    expect(codes(hover)).toContain('hover-only-action')
    expect(codes('.row button{display:none}.row:hover button{display:block}')).toContain('hover-only-action')
    expect(codes(hover + '.row:focus-within .edit{opacity:1}')).not.toContain('hover-only-action')
    expect(codes(hover + '@media(hover:none){.edit{opacity:1}}')).not.toContain('hover-only-action')
    expect(codes('@media (hover:hover) and (pointer:fine){' + hover + '}')).not.toContain('hover-only-action')
    expect(codes('.edit:hover{color:red}.tip{display:none}.row:hover .tip{display:block}')).not.toContain('hover-only-action')
    expect(codes(hover, '<link rel="stylesheet" href="theme.css">')).not.toContain('hover-only-action')
  })

  it('only warns about overlapping ranges with conflicting declarations in a matching scope', () => {
    const narrow = '@media (max-width:48rem){.row{display:block}}'
    const wide = '@media (min-width:48rem){.row{display:flex}}'
    expect(codes(narrow + wide)).toEqual(['overlapping-breakpoints'])
    expect(codes(wide + narrow.replace('48', '50'))).toEqual(['overlapping-breakpoints'])
    expect(codes('.list{container:orders / inline-size}' + (narrow + wide).replaceAll('@media', '@container orders'))).toEqual(['overlapping-breakpoints'])
    for (const other of [wide.replace('48', '49'), wide.replace('flex', 'block'), wide.replace('.row', '.list'),
      wide.replace('display:flex', 'gap:1rem'), wide.replace('min-width:', 'width > '), wide.replace('rem', 'px')]) {
      expect(codes(narrow + other)).toEqual([])
    }
  })

  it('checks page dimensions in the same rule, not images, bounded widths or unrelated overflow', () => {
    for (const rule of ['main{min-width:1280px}', '#app{inline-size:1440px}', 'body{overflow:hidden;height:100vh}']) {
      expect(codes(rule)).toContain('fixed-desktop-frame')
    }
    for (const rule of ['main{width:1440px;max-width:100%}', 'body{height:100vh}.clip{overflow:hidden}',
      'img{width:1600px}', 'body{min-height:100dvh;overflow:auto}', '@media(min-width:1500px){main{width:1200px}}']) {
      expect(codes(rule)).not.toContain('fixed-desktop-frame')
    }
  })

  it('recognizes intrinsic reflow and distinguishes relative zoom terms from viewport-only type', () => {
    expect(codes('main{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr))}')).toEqual([])
    expect(codes('main{display:flex;flex-wrap:wrap}')).toEqual([])
    expect(codes('h1{font-size:clamp(1rem, .8rem + 2cqi, 2rem)}')).toEqual([])
    expect(codes('h1{font-size:5vw}h2{font-size:6cqi}').filter(c => c === 'weak-typography-constraints')).toHaveLength(1)
    expect(codes('h1{font-size:clamp(3vw,5vw,6vw)}')).toContain('weak-typography-constraints')
    expect(codes('/* @media(min-width:999px){} */')).toEqual(['weak-responsive-rules'])
  })

  it('keeps review hints out of iteration, auto-repair summaries and playbooks even beside critical issues', () => {
    const html = page('body{width:1300px}main{font-size:4vw} @container(width>20rem){.edit{display:flex}}', '', 'user-scalable=no')
    const hints = auditDesignHtmlQuality({ html }).filter(isResponsiveReview)
    expect(hints).toHaveLength(4)
    expect(hints.every(f => f.severity === 'warning' && !shouldAutoRepairDesignHtmlFinding(f))).toBe(true)
    expect(formatDesignHtmlQualityFindings(hints)).toEqual([])
    expect(buildDesignHtmlQualityRepairPrompt(hints, 'auto')).toBe('')
    const mixed = mergeDesignHtmlQualityFindings(hints, [
      { code: 'missing-viewport', message: 'Missing tag', suggestion: 'Add it', severity: 'critical' },
      { code: 'missing-focus-states', message: 'No focus', suggestion: 'Add focus', severity: 'warning' }
    ])
    const auto = buildDesignHtmlQualityRepairPrompt(mixed, 'auto')
    const iteration = formatDesignHtmlQualityFindings(mixed, 2).join('\n')
    for (const prompt of [auto, iteration]) {
      expect(prompt).toContain('missing-viewport')
      expect(prompt).toContain('missing-focus-states')
      for (const hint of hints) expect(prompt).not.toContain(hint.code)
    }
    expect(auto).not.toContain('Resize-adaptive layout:')
    expect(auto).not.toContain('Typography: replace')
    const manual = buildDesignHtmlQualityRepairPrompt(hints, 'manual')
    for (const hint of hints) expect(manual).toContain(hint.code)
    expect(manual).toContain('content-based breakpoints')
  })
})
