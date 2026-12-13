/** @vitest-environment jsdom */
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaperLibraryEntry } from '@shared/paper/paper-library-types'
import { paperSpaceItems, usePaperSpaceStore } from '../../../paper/paper-space-store'
import { usePaperModeStore } from '../../../paper/paper-mode-store'
import { ImportButton } from './PaperDiscoverParts'

const spaceMocks = vi.hoisted(() => ({
  ensurePaperSpace: vi.fn(async () => '/fixed'),
  paperSpaceReadingSettings: vi.fn(() => ({ papersDir: 'papers' })),
  refreshPaperSpace: vi.fn(async () => undefined)
}))
vi.mock('../../../paper/paper-space', () => spaceMocks)

const t = (key: string): string => key

function makeEntry(meta: Partial<PaperLibraryEntry['meta']>): PaperLibraryEntry {
  return {
    unitDir: 'papers/u',
    group: '',
    hasPdf: true,
    hasNotes: true,
    interpretationCount: 0,
    meta: {
      version: 2,
      slug: 'u',
      title: 'Default Title',
      authors: [],
      importedAt: '2026-12-07T00:00:00Z',
      ...meta
    }
  }
}

let tree: ReactTestRenderer | undefined

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  usePaperSpaceStore.setState(usePaperSpaceStore.getInitialState(), true)
  usePaperModeStore.setState({ entriesRefreshToken: 0 })
})

afterEach(async () => {
  await act(async () => { tree?.unmount() })
  tree = undefined
  vi.unstubAllGlobals()
  delete (window as unknown as { kunGui?: unknown }).kunGui
})

describe('ImportButton', () => {
  it('recognizes versioned arXiv ids and Unicode title+year entries as already in library', async () => {
    const entriesByRoot = {
      '/fixed': [
        makeEntry({ arxivId: 'arXiv:2612.00001V2', title: 'Representation Collapse' }),
        makeEntry({ title: '中文论文测试', year: '2026' })
      ]
    }
    entriesByRoot['/fixed'][1].unitDir = 'papers/zh'
    usePaperSpaceStore.setState({ entriesByRoot, items: paperSpaceItems(entriesByRoot) })

    await act(async () => {
      tree = create(createElement(ImportButton, { input: '2612.00001', workspaceRoot: '/fixed', t }))
    })
    expect(tree!.root.findAllByType('button')).toHaveLength(0)
    expect(tree!.root.findByType('span').children).toEqual(['writePaperRefInLibrary'])

    await act(async () => {
      tree!.update(createElement(ImportButton, {
        input: '10.48550/arXiv.2612.00001v4',
        workspaceRoot: '/fixed',
        t
      }))
    })
    expect(tree!.root.findAllByType('button')).toHaveLength(0)

    await act(async () => {
      tree!.update(createElement(ImportButton, {
        input: '2612.99999',
        meta: { title: '中文论文测试' },
        workspaceRoot: '/fixed',
        t
      }))
    })
    expect(tree!.root.findAllByType('button')).toHaveLength(0)

    await act(async () => {
      tree!.update(createElement(ImportButton, {
        input: '2612.99998',
        meta: { title: 'Representation Collapse', year: '2026' },
        workspaceRoot: '/fixed',
        t
      }))
    })
    expect(tree!.root.findAllByType('button')).toHaveLength(0)
  })

  it('guards rapid same-frame double-clicks and awaits refreshPaperSpace before clearing busy state', async () => {
    let settleImport!: (value: unknown) => void
    let settleRefresh!: () => void
    const paperImport = vi.fn(() => new Promise((resolve) => { settleImport = resolve }))
    spaceMocks.refreshPaperSpace.mockImplementationOnce(() => new Promise<undefined>((resolve) => { settleRefresh = () => resolve(undefined) }))
    Object.assign(window, { kunGui: { paperImport } })

    await act(async () => {
      tree = create(createElement(ImportButton, {
        input: '2612.00001',
        meta: { title: 'Collapse', year: '2026', arxivId: '2612.00001' },
        workspaceRoot: '/fixed',
        t
      }))
    })
    const button = tree!.root.findByType('button')
    await act(async () => {
      button.props.onClick()
      button.props.onClick()
    })
    expect(paperImport).toHaveBeenCalledTimes(1)

    await act(async () => {
      settleImport({ ok: true, reused: false, unitDir: 'papers/2612.00001', meta: makeEntry({ arxivId: '2612.00001' }).meta })
      await Promise.resolve()
    })
    expect(spaceMocks.refreshPaperSpace).toHaveBeenCalledTimes(1)
    expect(tree!.root.findByType('button').props.disabled).toBe(true)

    await act(async () => {
      const entriesByRoot = { '/fixed': [makeEntry({ arxivId: '2612.00001' })] }
      usePaperSpaceStore.setState({ entriesByRoot, items: paperSpaceItems(entriesByRoot) })
      settleRefresh()
      await Promise.resolve()
    })
    expect(tree!.root.findAllByType('button')).toHaveLength(0)
    expect(spaceMocks.refreshPaperSpace).toHaveBeenCalledTimes(1)
    expect(usePaperModeStore.getState().entriesRefreshToken).toBe(0)
  })
})
