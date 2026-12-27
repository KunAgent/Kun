import { describe, expect, it } from 'vitest'
import { publishPreflight } from './publish-checks'
import { publishCopy } from './publish-copy'

function scan(content: string) {
  return publishPreflight({
    workspaceRoot: '/repo',
    files: new Set(['assets/图 #1.png', 'docs/file.pdf', 'docs/a.md', 'secret/cover.png', 'secret/notes.md']),
    ignored: new Set(['secret/', 'docs/ignored.md']),
    documents: [
      { path: '/repo/docs/a.md', relative: 'docs/a.md', content, dirty: false },
      { path: '/repo/新 file.md', relative: '新 file.md', dirty: false,
        content: '# **New** `guide`!\n# New guide\n# New guide-1\n\n中文 标题\n---' },
      { path: '/repo/secret/notes.md', relative: 'secret/notes.md', content: 'TODO', dirty: false }
    ]
  })
}

describe('Work publish preflight', () => {
  it('checks full GFM references, directories, queries and encoded root paths against draft headings', () => {
    const result = scan([
      '# Here', '[self](#here) [folder](/docs/) [root](/) [pdf](file.pdf#page=3)',
      '[draft](/%E6%96%B0%20file.md?raw=true#new-guide-1-1)',
      '[中文](../新%20file.md#%E4%B8%AD%E6%96%87-%E6%A0%87%E9%A2%98)',
      '![image][logo] ![pic](/assets/图%20%231.png?raw=true)',
      '[line](#L1-L3) [footnote][note]', '',
      '[logo]: <../assets/图 %231.png>',
      '[note]: ../新%20file.md#new-guide-1'
    ].join('\n'))
    expect(result.issues).toEqual([])
    expect(result.checked).toHaveLength(2)
    expect(result.anchorLine('新 file.md', 'new-guide-1')).toBe(2)
    expect(result.anchorLine('新 file.md', 'new-guide-1-1')).toBe(3)
  })

  it('distinguishes missing, ignored and invalid anchors with one-based source locations', () => {
    const result = scan([
      '[bad](file.md) ![img](missing%20image.png)', '[ignored](ignored.md) ![ignored](/secret/cover.png)',
      '[bad](#ghost) [bad](/新%20file.md#no) [bad](#L900)', '[bad][unknown]', '![ref][err]', '', '[err]: no.png'
    ].join('\r\n'))
    expect(result.issues.map(({ code, line }) => `${code}:${line}`).sort()).toEqual([
      'anchor:3', 'anchor:3', 'anchor:3', 'asset:1', 'asset:5', 'ignored:2', 'ignored:2', 'link:1', 'link:4'
    ])
    expect(result.issues.every(({ document }) => document.path === '/repo/docs/a.md')).toBe(true)
  })

  it('reports leaks, traversal and unsupported protocols without attempting network checks', () => {
    const result = scan([
      '[x](file:///Users/me/x) [x](C:\\Users\\me.png) ![x](/home/me/a.png)',
      '[x](../../out) [x](%2e%2e%2f..%2fsecret) [x](http://localhost:8080/a) [x](~/foo)',
      'private /Users/me/private', '[x](javascript:run) ![x](data:image/png,abc)',
      '![x](//cdn.invalid/logo.png) <https://example.com> [mail](mailto:user@example.com)'
    ].join('\n'))
    expect(result.issues.map((i) => i.code).sort()).toEqual([...Array(8).fill('local'), 'unsupported', 'unsupported'])
  })

  it('finds unfinished content and conflict lines without scanning inline, indented or fenced examples', () => {
    const result = scan([
      '---', 'draft: true', '---', '<<<<<<< HEAD', 'one', '=======', 'two', '>>>>>>> other', '',
      '[[page|alias]] ![[img]]', '- [ ] task', '- [x] done', '', '<!-- TODO -->', '',
      '`TODO [[hidden]] [x](missing)`', '', '    [no](missing) TODO', '',
      '> ~~~js', '> TODO', '> ~~~', '', '````', '```', '<<<<<<< HEAD', '[[x]]', '[x](missing)', '````'
    ].join('\n'))
    expect(result.issues.map(({ code, line }) => `${code}:${line}`).sort()).toEqual([
      'conflict:4', 'conflict:6', 'conflict:8', 'draft:2', 'todo:11', 'todo:14', 'wiki:10'
    ])
  })

  it('checks raw image paths as text and preserves legitimate setext underlines', () => {
    const result = scan('Title\n=======\n\n<img src="/missing.png">\n\n[ok](#title)')
    expect(result.issues.map((issue) => issue.code)).toEqual(['unsupported', 'asset'])
  })

  it('shares nested heading order and range validation with editor navigation', () => {
    const result = scan('> # Title\n\n# Title\n\n- ## Title\n\n# L2-L1\n\n[valid](#L1-L2) [invalid](#L2-L1)')
    const line = (fragment: string) => result.anchorLine('docs/a.md', fragment)
    expect(['Title', 'title-1', 'title-2', 'l2-l1', 'L1-L2'].map(line)).toEqual([1, 3, 5, 7, 1])
    expect(['L0', 'L2-L1', 'L1-L10'].map(line)).toEqual([undefined, undefined, undefined])
    expect(result.issues.map(({ code, detail }) => [code, detail])).toEqual([['anchor', '#L2-L1']])
  })

  it('uses real source lines for unnamed headings and reports empty local and cross-file anchors', () => {
    const result = scan([
      '---', 'title: Sample', '---', '', '# 🎨', '', '> # 🚀', '', '## !!!', '', '# ❤️', '', '# L5', '',
      '[a](#L5) [b](a.md#L7) [c](#L9) [d](#L11) [literal](#l5) [plain](a.md)',
      '[empty](#) [empty](a.md#) [blank](#%20)'
    ].join('\r\n'))
    const headings = result.scans.get('docs/a.md')!.headings
    expect(headings.map((h) => h.slug)).toEqual(['L5', 'L7', 'L9', 'L11', 'l5'])
    for (const { slug, line } of headings) expect(result.anchorLine('docs/a.md', slug)).toBe(line)
    expect(result.issues.map(({ code, detail }) => [code, detail])).toEqual([
      ['anchor', '#'], ['anchor', 'a.md#'], ['anchor', '#%20']
    ])
  })

  it('redacts secrets in reference diagnostics before truncation and across source lines', () => {
    const token = `ghp_${'A'.repeat(36)}`
    const result = scan([
      '[link][ref]', '![cover][img]', '[query](missing.md?token=private-value)', '[ok](missing.md)', '',
      `[ref]: missing/${token}`, `[img]: missing/${'x'.repeat(220)}/${token}.png`,
      `TODO ${token}`, `[encoded](missing/%67${token.slice(1)})`
    ].join('\n'))
    const flagged = result.issues.filter((i) => i.code === 'sensitive')
    expect(flagged.map((i) => i.line).sort()).toEqual([1, 2, 3, 6, 7, 8, 9])
    expect(flagged.every((i) => i.detail === '<redacted>')).toBe(true)
    expect(result.issues.filter((i) => i.code !== 'sensitive' && [1, 2, 3, 9].includes(i.line)).map((i) => i.detail))
      .toEqual(Array(4).fill('<redacted>'))
    expect(result.issues.map((i) => i.detail).join(' ')).not.toMatch(/ghp_|private-value/)
    expect(result.issues.find((i) => i.line === 4)?.detail).toBe('missing.md')
  })

  it('selects local translations with English fallback', () => {
    expect(publishCopy('zh-Hans').checks).toBe('发布检查')
    expect(publishCopy('ja_JP').checks).not.toBe(publishCopy('en').checks)
    expect(publishCopy('xx')).toEqual(publishCopy('en'))
  })
})
