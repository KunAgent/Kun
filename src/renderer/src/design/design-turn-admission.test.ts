import { afterEach, describe, expect, it, vi } from 'vitest'
import { designTurnFixture as fixture, workspaceRoot } from './design-turn-admission.test-helpers'
import { flushPendingDocumentsIndexes } from './design-document-persistence'
import { buildDesignPreviewSkeleton } from './design-preview-file'
import type { DesignTurnSubmitSendMessage } from './design-turn-submit'
import { useDesignWorkspaceStore as store } from './design-workspace-store'

const initial = store.getState()

afterEach(async () => {
  await flushPendingDocumentsIndexes(workspaceRoot)
  store.setState(initial, true)
  vi.unstubAllGlobals()
})

describe('version admission', () => {
  it('does not allocate an HTML version from a partial write', async () => {
    const { files, path, send, api } = fixture()
    files.set(path(1), '<!doctype html><html><body>not finished')
    const dispatch = vi.fn(async () => true)
    expect((await send(dispatch)).status).toBe('file-error')
    expect(dispatch).not.toHaveBeenCalled()
    expect(api.createWorkspaceFile).not.toHaveBeenCalled()
  })

  it.each(['in order', 'reversed', 'concurrent', 'external edit'])(
    'publishes notes only for the newest admitted revision: %s', async order => {
      const { files, notes, send, path, live } = fixture()
      files.set(notes, 'initial')
      const accept: Array<(value: boolean) => void> = []
      const dispatch = () => new Promise<boolean>(resolve => { accept.push(resolve) })
      const first = send(dispatch, { promptText: 'First version' })
      await vi.waitFor(() => expect(accept).toHaveLength(1))
      const second = send(dispatch, { promptText: 'Second version' })
      await vi.waitFor(() => expect(accept).toHaveLength(2))
      expect(files.get(notes)).toBe('initial')
      const reverse = order === 'reversed'
      accept[reverse ? 1 : 0](true)
      if (order !== 'concurrent') await (reverse ? second : first)
      if (order === 'external edit') files.set(notes, 'updated manually')
      accept[reverse ? 0 : 1](true)
      expect((await Promise.all([first, second])).map(row => row.status)).toEqual(['sent', 'sent'])
      expect(live().relativePath).toBe(path(4))
      if (order === 'external edit') expect(files.get(notes)).toBe('updated manually')
      else {
        expect(files.get(notes)).toContain('Second version')
        expect(files.get(notes)).toContain(path(4))
      }
    }
  )

  it.each([true, false])('never replaces real pending v1 content (imported=%s)', async imported => {
    const { page, path, files, source, send, live } = fixture('html', true)
    if (imported) page.importedFromPath = 'original.html'
    const original = new Map(files)
    const dispatch = vi.fn<DesignTurnSubmitSendMessage>(async () => false)
    expect((await send(dispatch)).status).toBe('file-error')
    expect(dispatch.mock.calls[0]?.[2]?.guiDesignArtifact?.relativePath).toBe(path(2))
    expect(files).toEqual(original)
    expect(live()).toBe(page)
    expect((await send(async () => true)).status).toBe('sent')
    expect(live().relativePath).toBe(path(2))
    expect(files.get(path(1))).toBe(source)
  })

  it('reuses only an unmodified initial placeholder, keeping its brief on rejection', async () => {
    const { files, path, send, live, page } = fixture('html', true)
    files.set(path(1), buildDesignPreviewSkeleton(path(1)))
    const initialFiles = new Map(files)
    const dispatch = vi.fn<DesignTurnSubmitSendMessage>(async () => false)
    await send(dispatch)
    expect(dispatch.mock.calls[0]?.[2]?.guiDesignArtifact?.relativePath).toBe(path(1))
    expect(live()).toBe(page)
    expect(files).toEqual(initialFiles)
  })

  describe.each(['html', 'svg'] as const)('%s historical edits', kind => {
    it.each(['missing', 'empty', 'truncated'])('does not send or create files for a %s historical source', async problem => {
      const { send, files, truncated, path, api, page, live } = fixture(kind)
      if (problem === 'missing') files.delete(path(1))
      if (problem === 'empty') files.set(path(1), '   ')
      if (problem === 'truncated') truncated.add(path(1))
      const dispatch = vi.fn(async () => true)
      expect(await send(dispatch)).toMatchObject({ status: 'file-error', message: expect.stringContaining(path(1)) })
      expect(dispatch).not.toHaveBeenCalled()
      expect(api.createWorkspaceFile).not.toHaveBeenCalled()
      expect(live()).toBe(page)
    })

    it('does not publish during admission, restores notes on rejection, then retries from the pinned source', async () => {
      const { files, send, notes, meta, page, source, path, live } = fixture(kind)
      files.set(notes, 'existing notes')
      const original = new Map(files)
      let during
      const rejected = await send(async (_, __, overrides) => {
        during = [overrides?.waitForRuntimeAdmission, live().relativePath, files.get(path(3)), files.get(meta)]
        return false
      })
      expect(during).toEqual([true, path(2), source, 'old metadata'])
      expect(rejected.status).toBe('file-error')
      expect(live()).toBe(page)
      expect(files).toEqual(original)
      expect((await send(async () => true)).status).toBe('sent')
      expect(live().versions).toHaveLength(3)
      expect(live().versions[0]).toMatchObject({ baseVersionId: 'page-v1', relativePath: path(3) })
      expect(files.get(path(3))).toBe(source)
      expect(files.get(meta)).toContain(path(3))
    })

    it('keeps concurrent edits when transport throws, and skips the occupied version on retry', async () => {
      const { files, send, path, live, page, notes } = fixture(kind)
      const result = await send(async () => {
        files.set(path(3), 'other editor')
        files.set(notes, 'other notes')
        throw new Error('offline')
      })
      expect(result).toMatchObject({ status: 'file-error', message: 'offline' })
      expect(live()).toBe(page)
      expect(files.get(notes)).toBe('other notes')
      expect((await send(async () => true)).status).toBe('sent')
      expect(live().relativePath).toBe(path(4))
      expect(files.get(path(3))).toBe('other editor')
    })

    it('cleans up only its own files if cancelled before send', async () => {
      const { send, files, live, page } = fixture(kind)
      const original = new Map(files)
      const dispatch = vi.fn(async () => true)
      const result = await send(dispatch, { onBeforeSend: () => { throw new Error('cancelled') } })
      expect(result).toMatchObject({ status: 'file-error', message: 'cancelled' })
      expect(dispatch).not.toHaveBeenCalled()
      expect(files).toEqual(original)
      expect(live()).toBe(page)
    })
  })
})
