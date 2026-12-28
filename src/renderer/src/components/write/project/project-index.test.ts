import { describe, expect, it, vi } from 'vitest'
import { createWriteDocumentSession } from '../../../write/write-editor-layout'
import { headingLine } from '../../../write/work-headings'
import { relativeWorkLink, resolveWorkLinkTarget } from '../../../write/work-link'
import { bookOrder, loadProject, reviewDraft, searchProject, withDrafts, wordCount } from './project-index'
import { publishPreflight } from './publish-checks'

const root = '/repo'
const body: Record<string, string> = {
  'SUMMARY.md': '[Part 2](chapters/2.md#主题)\n[Part 1](chapters/1.md)',
  'chapters/1.md': '# 引言\n\n```text\nAgent\n```\nAgent in text',
  'chapters/2.md': '# 主题\n\nOn disk',
  'README.md': '[secret](private/note.md)'
}
function bridge(extra: string[] = []) {
  const listWorkspaceFiles = vi.fn(async () => ({
    ok: true as const, root, truncated: false, writingScope: 'git' as const,
    files: [...Object.keys(body), 'assets/图 1.png', '.kun/data.md', '../escape.md', ...extra], ignored: ['private/']
  }))
  const readWorkspaceFile = vi.fn(async ({ path }: { path: string }) => ({
    ok: true as const, path, content: body[path.slice(root.length + 1)] ?? 'unavailable', truncated: path.endsWith('large.md'),
    size: 100, mtimeMs: 1, bytesRead: 100, encoding: 'utf-8' as const
  }))
  return { listWorkspaceFiles, readWorkspaceFile }
}
const draft = (path: string, content: string) => createWriteDocumentSession({
  path: root + '/' + path, kind: 'text', fileContent: content, persistedContent: 'old', saveStatus: 'dirty'
})

it('uses writing scope, prioritizes the active file, excludes ignored tabs and reports incomplete reads', async () => {
  const gui = bridge(['private/note.md', 'large.md'])
  const loaded = await loadProject(root, '/repo/chapters/2.md', new AbortController().signal, gui)
  expect(gui.listWorkspaceFiles).toHaveBeenCalledWith({ workspaceRoot: root, writing: true })
  expect(gui.readWorkspaceFile).toHaveBeenCalledTimes(5)
  expect(loaded).toMatchObject({ partial: true, skipped: 1, uncertain: false })
  expect(loaded.documents[0].relative).toBe('chapters/2.md')
  const project = withDrafts(loaded, {
    hidden: draft('private/note.md', 'secret'), omitted: draft('unlisted.md', 'secret'),
    active: draft('chapters/2.md', '# 主题\n\nAgent draft')
  })
  const report = publishPreflight(project)
  expect(report.checked).toHaveLength(4)
  expect(report.issues.map((issue) => issue.code)).toEqual(['unsaved', 'draft', 'ignored'])
  expect(searchProject(report, 'on disk', '', false).count).toBe(0)
  expect(searchProject(report, 'agent', 'chapters/', true)).toMatchObject({ count: 2, files: 2, hits: [
    { line: 3, excerpt: 'Agent', doc: { dirty: true } }, { line: 6, doc: { dirty: false } }
  ] })
  expect(searchProject(report, 'agent', '', false).count).toBe(3)
  expect(searchProject(report, '1.md', 'chapters/', true).hits[0].line).toBe(0)
  expect(bookOrder(report).map((d) => d.relative)).toEqual(['chapters/2.md', 'chapters/1.md'])
  const prompt = reviewDraft(bookOrder(report).slice(0, 1), '审阅', true)
  expect(prompt).toContain('3: Agent draft')
  expect(prompt).not.toMatch(/secret|in text|\/repo\//)
})

it('cancels scanning before reading and never uses a truncated tab as a complete draft', async () => {
  const gui = bridge()
  const ac = new AbortController()
  ac.abort()
  await expect(loadProject(root, null, ac.signal, gui)).rejects.toMatchObject({ name: 'AbortError' })
  expect(gui.readWorkspaceFile).not.toHaveBeenCalled()
  const source = await loadProject(root, null, new AbortController().signal, gui)
  const partial = withDrafts(source, { tab: { ...draft('chapters/1.md', 'first page'), fileTruncated: true } })
  expect(partial.partial).toBe(true)
  expect(partial.documents.some((d) => d.relative === 'chapters/1.md')).toBe(false)
})

describe('book helpers', () => {
  it('generates portable links and resolves duplicate headings outside code', () => {
    const path = 'docs/标题 #1(初稿).md'
    const url = relativeWorkLink('chapters/sub/a.md', path)
    expect(resolveWorkLinkTarget(url + '#%E4%B8%AD%E6%96%87-1', '/repo/chapters/sub/a.md', root))
      .toMatchObject({ kind: 'workspace-file', path: '/repo/' + path, slug: '中文-1' })
    expect(headingLine('# 中文\n```\n# 中文\n```\n## 中文', '中文-1')).toBe(5)
  })
  it.each([
    '[demo](missing.md?token=placeholder-for-test)',
    '100% [demo](a.md?%74oken%3Dplaceholder-for-test)',
    '```\npassword: placeholder-for-test\n```',
    'x'.repeat(24001) + '\n[ref]: missing.md?token=placeholder-for-test'
  ])('withholds the entire review when any chapter contains a protected value (%#)', (content) => {
    const doc = { path: '/repo/a.md', relative: 'a.md', dirty: false, content }
    expect(reviewDraft([doc], 'review', true)).toBe('')
    expect(reviewDraft([{ ...doc, content: 'ok' }], 'review', true, new Map())).toBe('')
  })

  it('limits numbered excerpts, never silently includes an extra chapter and counts mixed text', () => {
    const doc = { path: '/repo/a.md', relative: 'a.md', dirty: false, content: 'x'.repeat(24000) + 'private-tail' }
    expect(reviewDraft(Array(13).fill(doc), 'review', false)).toBe('')
    expect(reviewDraft([doc], 'review', false)).not.toContain('private-tail')
    expect(wordCount('两个 Agent tools')).toBe(4)
  })
})
