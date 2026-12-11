import { describe, expect, it } from 'vitest'
import type { WorkspaceDirectoryTarget, WorkspaceEntry, WorkspaceFileTarget } from '@shared/workspace-file'
import { normalizeLibraryRoots, projectNameForRoot, scanArtifactLibrary, type ArtifactScanApi } from './artifact-index'

type Tree = Record<string, Record<string, { files?: Record<string, { content?: string; mtimeMs?: number; size?: number }>; dirs?: string[] }>>

function fakeApi(tree: Tree): ArtifactScanApi {
  return {
    listWorkspaceDirectory: async ({ workspaceRoot, path = '' }: WorkspaceDirectoryTarget) => {
      const dir = tree[workspaceRoot]?.[path]
      if (!dir) return { ok: false, message: 'missing' }
      const entries: WorkspaceEntry[] = [
        ...Object.entries(dir.files ?? {}).map(([name, file]) => ({
          name, path: path ? `${path}/${name}` : name, type: 'file' as const,
          ext: name.includes('.') ? name.slice(name.lastIndexOf('.')) : '', mtimeMs: file.mtimeMs, size: file.size
        })),
        ...(dir.dirs ?? []).map((name) => ({ name, path: path ? `${path}/${name}` : name, type: 'directory' as const, ext: '' }))
      ]
      return { ok: true, root: workspaceRoot, entries }
    },
    readWorkspaceFile: async ({ workspaceRoot, path }: WorkspaceFileTarget) => {
      const slash = path.lastIndexOf('/')
      const dir = slash < 0 ? '' : path.slice(0, slash)
      const file = tree[workspaceRoot ?? '']?.[dir]?.files?.[path.slice(slash + 1)]
      return file?.content !== undefined
        ? { ok: true, path, content: file.content, size: file.content.length, truncated: false }
        : { ok: false, message: 'missing' }
    }
  }
}

const designIndex = JSON.stringify({
  version: 1,
  activeDocumentId: 'doc_a',
  documents: [{
    id: 'doc_a', title: 'Update entry', order: 0, createdAt: '2026-10-19T00:00:00.000Z',
    updatedAt: '2026-10-20T08:00:00.000Z', activeArtifactId: null
  }]
})

const whiteboards = JSON.stringify({
  version: 1,
  whiteboards: [{
    id: 'wb_1', title: 'Runtime map', threadId: 'thread_board', phase: 'blank', revision: 1,
    createdAt: '2026-10-18T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z'
  }]
})

describe('artifact library scan', () => {
  it('collects designs, whiteboards, office files and generated images per project', async () => {
    const root = '/work/kun-app'
    const api = fakeApi({
      [root]: {
        '': { files: { 'notes.docx': { mtimeMs: 300, size: 2048 }, 'README.md': { mtimeMs: 900 }, '~$notes.docx': { mtimeMs: 1 } } },
        '.kun-design': { files: { 'documents.json': { content: designIndex } } },
        '.kun-whiteboards': { files: { 'index.json': { content: whiteboards } } },
        reports: { files: { 'usage.xlsx': { mtimeMs: 200 }, 'launch.pptx': { mtimeMs: 250 } } },
        '.kun/images': { files: { 'mascot.png': { mtimeMs: 100 }, 'meta.json': { mtimeMs: 100 } } }
      }
    })
    const items = await scanArtifactLibrary(api, [root])
    const byTitle = Object.fromEntries(items.map((item) => [item.title, item]))
    expect(Object.keys(byTitle).sort()).toEqual(['Runtime map', 'Update entry', 'launch', 'mascot', 'notes', 'usage'])
    expect(byTitle['Update entry']).toMatchObject({ kind: 'design', designDocumentId: 'doc_a', path: '.kun-design/doc_a', projectName: 'kun-app' })
    expect(byTitle['Runtime map']).toMatchObject({ kind: 'board', whiteboardId: 'wb_1', sourceThreadId: 'thread_board' })
    expect(byTitle.notes).toMatchObject({ kind: 'doc', path: 'notes.docx', ext: '.docx', size: 2048 })
    expect(byTitle.usage).toMatchObject({ kind: 'sheet', path: 'reports/usage.xlsx' })
    expect(byTitle.launch).toMatchObject({ kind: 'slides' })
    expect(byTitle.mascot).toMatchObject({ kind: 'image', path: '.kun/images/mascot.png' })
    expect(items[0].title).toBe('Update entry')
  })

  it('lists saved data reports with their source conversation', async () => {
    const root = '/work/kun-account'
    const report = (reportId: string, title: string): string => JSON.stringify({
      version: 1, reportId, threadId: 'thread_users', revision: 2,
      createdAt: '2026-10-27T00:00:00.000Z', updatedAt: '2026-10-28T01:00:00.000Z',
      title, blocks: [{ type: 'stats', items: [{ label: '注册用户', value: 502 }] }]
    })
    const api = fakeApi({
      [root]: {
        '.kun-reports': {
          files: {
            'aaaaaaaaaa.json': { content: report('aaaaaaaaaa', 'Kun 用户概况'), mtimeMs: 5, size: 300 },
            // Id mismatch, broken JSON and stray files are skipped.
            'bbbbbbbbbb.json': { content: report('cccccccccc', 'Moved'), mtimeMs: 4 },
            'dddddddddd.json': { content: '{oops', mtimeMs: 3 },
            'notes.txt': { content: 'x', mtimeMs: 2 }
          }
        }
      }
    })
    const items = await scanArtifactLibrary(api, [root])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: 'report', title: 'Kun 用户概况', path: '.kun-reports/aaaaaaaaaa.json', reportId: 'aaaaaaaaaa',
      sourceThreadId: 'thread_users', updatedAt: Date.parse('2026-10-28T01:00:00.000Z'), size: 300
    })
  })

  it('treats missing folders and broken indexes as empty', async () => {
    const root = '/work/empty'
    const api = fakeApi({ [root]: { '.kun-design': { files: { 'documents.json': { content: '{broken' } } } } })
    await expect(scanArtifactLibrary(api, [root, '  ', null])).resolves.toEqual([])
  })

  it('dedupes roots and names projects by folder', () => {
    expect(normalizeLibraryRoots(['/a/b/', '/a/b', '', undefined, '/c'])).toEqual(['/a/b', '/c'])
    expect(normalizeLibraryRoots(['/', '///', 'C:\\', 'c:/'])).toEqual(['/', 'C:\\'])
    expect(normalizeLibraryRoots(['C:\\work\\kun', 'C:/work/kun/', 'c:\\WORK\\kun'])).toEqual(['C:\\work\\kun'])
    expect(projectNameForRoot('/Users/me/DeepSeek-GUI/')).toBe('DeepSeek-GUI')
    expect(projectNameForRoot('C:\\work\\kun')).toBe('kun')
  })

  it('deduplicates Windows slash, case, and home aliases during library scan', async () => {
    const winRoot = 'C:\\Users\\alice\\work\\kun'
    const slashAlias = 'C:/Users/alice/work/kun/'
    const lowerAlias = 'c:\\users\\alice\\WORK\\kun'
    const tildeAlias = '~/work/kun'
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { kunGui: { platform: 'win32', homeDir: 'C:\\Users\\alice' } }
    try {
      const api = fakeApi({
        [winRoot]: { '': { files: { 'notes.docx': { mtimeMs: 300, size: 128 } } } },
        [slashAlias]: { '': { files: { 'notes.docx': { mtimeMs: 300, size: 128 } } } }
      })
      const items = await scanArtifactLibrary(api, [winRoot, slashAlias, lowerAlias, tildeAlias])
      expect(items).toHaveLength(1)
      expect(items[0].workspaceRoot).toBe(winRoot)
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it('scans distinct Linux roots with literal backslashes and deduplicates their home aliases', async () => {
    const literalRoot = '/home/alice/work/a\\b'
    const nestedRoot = '/home/alice/work/a/b'
    const trailingBackslash = '/home/alice/work/a\\'
    const plainRoot = '/home/alice/work/a'
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { kunGui: { platform: 'linux', homeDir: '/home/alice' } }
    try {
      const roots = [literalRoot, nestedRoot, trailingBackslash, plainRoot]
      const api = fakeApi(Object.fromEntries(roots.map((root) => [
        root, { '': { files: { 'notes.docx': { mtimeMs: 300 } } } }
      ])))
      const items = await scanArtifactLibrary(api, [...roots, '~/work/a\\b/', `${nestedRoot}/`])
      expect(items.map((item) => item.workspaceRoot)).toEqual(roots)
      expect(items.map((item) => item.projectName)).toEqual(['a\\b', 'b', 'a\\', 'a'])
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it('scans one space at a time when only that root is passed', async () => {
    const workRoot = '/work/space-a'
    const otherRoot = '/work/space-b'
    const boardIndex = (id: string): string => JSON.stringify({
      version: 1,
      whiteboards: [{
        id, title: 'Same title', threadId: null, phase: 'blank', revision: 0,
        createdAt: '2026-10-18T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z'
      }]
    })
    const api = fakeApi({
      [workRoot]: { '.kun-whiteboards': { files: { 'index.json': { content: boardIndex('wb_a') } } } },
      [otherRoot]: { '.kun-whiteboards': { files: { 'index.json': { content: boardIndex('wb_b') } } } }
    })

    const scoped = await scanArtifactLibrary(api, [workRoot])
    const all = await scanArtifactLibrary(api, [workRoot, otherRoot])

    expect(scoped.map((item) => item.whiteboardId)).toEqual(['wb_a'])
    // Identity is workspace + path, so equal titles never merge across spaces.
    expect(all.map((item) => item.whiteboardId).sort()).toEqual(['wb_a', 'wb_b'])
  })
})
