import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceEntry } from '@shared/workspace-file'
import { WriteFileTree } from './WriteFileTree'

vi.mock('react-i18next', () => {
  const labels: Record<string, string> = {
    fileTreeRevealInFinder: 'Reveal in Finder',
    fileTreeRevealInFileManager: 'Reveal in file manager',
    writeRenameEntry: 'Rename',
    writeDeleteFile: 'Delete file'
  }
  const t = (key: string) => labels[key] ?? key
  return { useTranslation: () => ({ t }) }
})

const entry: WorkspaceEntry = {
  name: 'draft.md',
  path: '/repo/draft.md',
  type: 'file',
  ext: '.md'
}
const noop = (): void => undefined

it('inserts the inline creation row under its expanded parent and keeps folder selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('window', { kunGui: { platform: 'linux' } })
  const folder: WorkspaceEntry = { name: 'src', path: '/repo/src', type: 'directory', ext: '' }
  let renderer!: ReactTestRenderer
  try {
    await act(async () => {
      renderer = create(createElement(WriteFileTree, {
        rootDirectory: '/repo', entriesByDir: { '/repo': [folder], '/repo/src': [] },
        expandedDirs: new Set([folder.path]), loadingDirs: {}, selectedFilePath: null, error: null,
        selectedDirectory: folder.path,
        inlineCreate: { parent: folder.path, render: (depth) => createElement('form', { 'data-depth': depth }) },
        onToggleDir: noop, onSelectFile: noop, onRevealEntry: noop, onRefresh: noop
      }))
    })
    const row = renderer.root.findByProps({ 'data-work-tree-path': folder.path })
    expect(row.findByType('form').props['data-depth']).toBe(1)
    expect(row.findByProps({ 'data-active': 'true' }).type).toBe('div')
  } finally {
    if (renderer) await act(async () => renderer.unmount())
    vi.unstubAllGlobals()
  }
})

describe('WriteFileTree reveal action', () => {
  let renderer: ReactTestRenderer
  const onRevealEntry = vi.fn()

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('window', { kunGui: { platform: 'linux' } })
    onRevealEntry.mockClear()
    await act(async () => {
      renderer = create(createElement(WriteFileTree, {
        rootDirectory: '/repo',
        entriesByDir: { '/repo': [entry] },
        expandedDirs: new Set<string>(),
        loadingDirs: {},
        selectedFilePath: null,
        error: null,
        onToggleDir: () => undefined,
        onSelectFile: () => undefined,
        onCreateFile: () => undefined,
        onCreateDirectory: () => undefined,
        onRenameEntry: () => undefined,
        onDeleteEntry: () => undefined,
        onRevealEntry,
        onRefresh: () => undefined,
        showHeader: false,
        showRootLabel: false
      }))
    })
  })

  afterEach(async () => {
    await act(async () => renderer.unmount())
    vi.unstubAllGlobals()
  })

  it('exposes an accessible action and reveals the selected entry', async () => {
    const revealButton = renderer.root.findByProps({ 'aria-label': 'Reveal in file manager' })
    const stopPropagation = vi.fn()

    await act(async () => revealButton.props.onClick({ stopPropagation }))

    expect(stopPropagation).toHaveBeenCalled()
    expect(onRevealEntry).toHaveBeenCalledWith(entry)
  })

  it('shows supported code files and opens them from the tree', async () => {
    const codeEntry: WorkspaceEntry = {
      name: 'main.ts',
      path: '/repo/src/main.ts',
      type: 'file',
      ext: '.ts'
    }
    const archiveEntry: WorkspaceEntry = {
      name: 'bundle.zip',
      path: '/repo/bundle.zip',
      type: 'file',
      ext: '.zip'
    }
    const onSelectFile = vi.fn()

    await act(async () => {
      renderer.update(createElement(WriteFileTree, {
        rootDirectory: '/repo',
        entriesByDir: { '/repo': [codeEntry, archiveEntry] },
        expandedDirs: new Set<string>(),
        loadingDirs: {},
        selectedFilePath: null,
        error: null,
        onToggleDir: noop,
        onSelectFile,
        onCreateFile: noop,
        onCreateDirectory: noop,
        onRenameEntry: noop,
        onDeleteEntry: noop,
        onRevealEntry,
        onRefresh: noop,
        showHeader: false,
        showRootLabel: false
      }))
    })

    const codeRows = renderer.root.findAll((node) =>
      node.type === 'div' && node.props.title === 'src/main.ts'
    )
    const archiveRows = renderer.root.findAll((node) =>
      node.type === 'div' && node.props.title === 'bundle.zip'
    )
    expect(codeRows).toHaveLength(1)
    expect(archiveRows).toHaveLength(0)
    await act(async () => codeRows[0].findAllByType('button')[0].props.onClick())
    expect(onSelectFile).toHaveBeenCalledWith(codeEntry.path)
  })
})

describe('WriteFileTree row action layout', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('window', { kunGui: { platform: 'linux' } })
  })

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'teacher-competition-scoring-criteria-condensed-version.docx', ext: '.docx', type: 'file' },
    { name: 'teacher-competition-scoring-criteria-detailed-version.pdf', ext: '.pdf', type: 'file' },
    { name: 'teacher-competition-reference-materials-and-presentations', ext: '', type: 'directory' }
  ] as const)('reserves space for $type actions instead of covering $name', async (details) => {
    const longEntry: WorkspaceEntry = { ...details, path: `/repo/${details.name}` }
    const onSelectFile = vi.fn()
    const onToggleDir = vi.fn()
    const onCreateFile = vi.fn()
    const onCreateDirectory = vi.fn()
    const onRenameEntry = vi.fn()
    const onDeleteEntry = vi.fn()
    const onRevealEntry = vi.fn()
    const onOpenPdfAsPaper = vi.fn()
    await act(async () => {
      renderer = create(createElement(WriteFileTree, {
        rootDirectory: '/repo', entriesByDir: { '/repo': [longEntry] },
        expandedDirs: new Set<string>(), loadingDirs: {}, selectedFilePath: longEntry.path,
        error: null, onSelectFile, onToggleDir, onCreateFile, onCreateDirectory,
        onRenameEntry, onDeleteEntry, onRevealEntry, onOpenPdfAsPaper,
        onRefresh: noop, showHeader: false, showRootLabel: false
      }))
    })

    const row = renderer!.root.find((node) =>
      node.type === 'div' && node.props.className?.split(' ').includes('ds-sidebar-tree-row')
    )
    expect(row.props.title).toBe(longEntry.name)
    const actionWrap = row.findAllByType('div').find((node) =>
      node.children.some((child) => typeof child !== 'string' && child.type === 'div'
        && child.children.some((action) => typeof action !== 'string' && action.props.title === 'Reveal in file manager'))
    )!
    const actionClasses = actionWrap.props.className.split(' ')
    expect(actionClasses).not.toContain('absolute')
    expect(actionClasses).toEqual(expect.arrayContaining(['hidden', 'shrink-0', 'group-hover:flex', 'group-focus-within:flex']))
    const primaryButton = row.findAllByType('button')[0]
    expect(primaryButton.props.className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1']))
    const label = primaryButton.find((node) => node.type === 'span' && node.children.includes(longEntry.name))
    expect(label.props.className.split(' ')).toEqual(expect.arrayContaining(['min-w-0', 'flex-1', 'truncate']))

    await act(async () => primaryButton.props.onClick())
    expect(longEntry.type === 'directory' ? onToggleDir : onSelectFile).toHaveBeenCalledWith(longEntry.path)
    const actionCases = [
      ['Reveal in file manager', onRevealEntry, longEntry],
      ['Rename', onRenameEntry, longEntry],
      [longEntry.type === 'directory' ? 'writeDeleteFolder' : 'Delete file', onDeleteEntry, longEntry],
      ...(longEntry.type === 'directory'
        ? [['writeCreateFileInFolder', onCreateFile, longEntry.path], ['writeCreateFolderInFolder', onCreateDirectory, longEntry.path]] as const
        : longEntry.ext === '.pdf' ? [['writePaperOpenAsPaper', onOpenPdfAsPaper, longEntry]] as const : [])
    ] as const
    for (const [label, handler, argument] of actionCases) {
      const stopPropagation = vi.fn()
      await act(async () => row.findByProps({ 'aria-label': label }).props.onClick({ stopPropagation }))
      expect(stopPropagation).toHaveBeenCalledOnce()
      expect(handler).toHaveBeenCalledWith(argument)
    }
    expect(longEntry.type === 'directory' ? onToggleDir : onSelectFile).toHaveBeenCalledTimes(1)
  })
})

describe('WriteFileTree drag to the assistant', () => {
  it('drags a row as an @ reference relative to the space', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('window', { kunGui: { platform: 'darwin' } })
    const notes: WorkspaceEntry = { name: 'meeting.md', path: '/space/notes/meeting.md', type: 'file', ext: '.md' }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(WriteFileTree, {
        rootDirectory: '/space/notes', dragReferenceRoot: '/space',
        entriesByDir: { '/space/notes': [notes] }, expandedDirs: new Set<string>(), loadingDirs: {},
        selectedFilePath: null, error: null, onToggleDir: noop, onSelectFile: noop, onRevealEntry: noop,
        onRefresh: noop, showHeader: false, showRootLabel: false
      }))
    })
    const row = renderer.root.find((node) => node.type === 'div' && node.props.draggable === true)
    const data = new Map<string, string>()
    await act(async () => row.props.onDragStart({ dataTransfer: { setData: (type: string, value: string) => data.set(type, value), effectAllowed: '' } }))
    expect(data.get('text/plain')).toBe('@notes/meeting.md ')
    expect(JSON.parse(data.get('application/x-kun-file-reference') ?? '{}')).toMatchObject({
      path: '/space/notes/meeting.md', relativePath: 'notes/meeting.md', name: 'meeting.md', type: 'file', workspaceRoot: '/space'
    })
    await act(async () => renderer.unmount())
    vi.unstubAllGlobals()
  })
})

describe('WriteFileTree row activity', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('window', { kunGui: { platform: 'linux' } })
  })

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    vi.unstubAllGlobals()
  })

  const renderWithActivity = async (activity: 'running' | 'unread'): Promise<ReactTestRenderer> => {
    await act(async () => {
      renderer = create(createElement(WriteFileTree, {
        rootDirectory: '/repo', entriesByDir: { '/repo': [entry] }, expandedDirs: new Set<string>(),
        loadingDirs: {}, selectedFilePath: null, error: null, onToggleDir: noop, onSelectFile: noop,
        onRevealEntry: noop, onRefresh: noop, showHeader: false, showRootLabel: false,
        activityForPath: () => activity
      }))
    })
    return renderer as ReactTestRenderer
  }

  it('never spins a row just because a conversation on it is running', async () => {
    const tree = await renderWithActivity('running')
    expect(tree.root.findAll((node) => String(node.props.className ?? '').includes('animate-spin'))).toHaveLength(0)
  })

  it('keeps the passive unread marker', async () => {
    const tree = await renderWithActivity('unread')
    expect(tree.root.findAll((node) => node.props['aria-label'] === 'sidebarThreadUnread')).toHaveLength(1)
  })
})
