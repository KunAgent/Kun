import { buildDesignPreviewSkeleton } from './design-preview-file'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rendererRuntimeClient } from '../agent/runtime-client'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { buildHtmlSiblingManifest } from './design-pages'
import type { DesignArtifact, DesignDocument } from './design-types'

const createdAt = '2026-06-20T00:00:00.000Z'

type WriteWorkspaceFileRequest = {
  path: string
  workspaceRoot?: string
  content: string
}

function artifact(id: string, kind: DesignArtifact['kind']): DesignArtifact {
  const relativePath =
    kind === 'canvas' ? `.kun-design/doc/${id}/canvas.json` : `.kun-design/doc/${id}/v1.html`
  return {
    id,
    kind,
    title: id,
    relativePath,
    createdAt,
    updatedAt: createdAt,
    versions: [{ id: `${id}-v1`, relativePath, createdAt, summary: '' }]
  }
}

function stubLocalStorage() {
  const storage = new Map<string, string>()
  const localStorage = {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      storage.set(key, value)
    }),
    removeItem: vi.fn((key: string) => {
      storage.delete(key)
    })
  }
  vi.stubGlobal('localStorage', localStorage)
  return { storage, localStorage }
}

describe('design workspace artifact actions', () => {
  const writeWorkspaceFile = vi.fn(async (_request: WriteWorkspaceFileRequest) => ({ ok: true as const }))

  beforeEach(() => {
    writeWorkspaceFile.mockClear()
    vi.stubGlobal('window', {
      kunGui: {
        readWorkspaceFile: async ({ path }: { path: string }) => ({ ok: true, path, truncated: false,
          mtimeMs: 1, content: path === '.kun-design/documents.json' ? '{"documents":[]}'
            : path.includes('fresh-screen') ? buildDesignPreviewSkeleton(path) : '<html>source</html>' }),
        createWorkspaceFile: async () => ({ ok: true }),
        writeWorkspaceFile,
        deleteWorkspaceEntry: vi.fn(async () => ({
          ok: true as const,
          path: '/workspace/.kun-design/deleted',
          deletedAt: '2026-07-01T00:00:00.000Z'
        }))
      }
    })
    const canvas = artifact('canvas', 'canvas')
    const screen = artifact('screen', 'html')
    const doc: DesignDocument = {
      id: 'doc',
      title: 'Doc',
      createdAt,
      updatedAt: createdAt,
      order: 0,
      artifacts: [canvas, screen],
      activeArtifactId: canvas.id
    }
    useDesignWorkspaceStore.setState({
      workspaceRoot: '/workspace',
      documents: [doc],
      workspaceFolders: [],
      activeDocumentId: 'doc',
      drawingCreationOpen: false,
      drawingCreationReturnDocumentId: null,
      drawingCreationDocumentId: null,
      drawingCreationSubmitting: false,
      drawingCreationFolderId: null,
      drawingHistoryMutation: null,
      artifacts: [canvas, screen],
      activeArtifactId: canvas.id,
      designIntentMode: 'modify',
      designContext: { designTarget: 'web' },
      fileError: null
    })
  })

  afterEach(() => {
    rendererRuntimeClient.invalidateSettings()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('restores without truncating, then branches from the precise base across gaps', async () => {
    const state = useDesignWorkspaceStore.getState()
    const v4 = { id: 'screen-v4', relativePath: '.kun-design/doc/screen/v4.html', createdAt, summary: 'Keep this' }
    state.addArtifactVersion('screen', v4)
    state.selectArtifactVersion('screen', 'screen-v1')
    const screen = () => useDesignWorkspaceStore.getState().artifacts.find(a => a.id === 'screen')!
    expect(screen().versions[0]).toEqual(v4)
    expect(screen().relativePath).toContain('/v1.html')
    const opts = { artifactId: 'screen', activate: false }
    await expect(state.prepareHtmlTurn('Invalid', { ...opts, baseVersionId: 'gone' })).rejects.toThrow()
    expect(await state.prepareHtmlTurn('Branch', { ...opts, baseVersionId: 'screen-v1' })).toMatchObject({
      basePath: '.kun-design/doc/screen/v1.html', relativePath: '.kun-design/doc/screen/v5.html'
    })
    expect(screen().versions.map(v => v.id)).toEqual(['screen-v5', 'screen-v4', 'screen-v1'])
    expect(screen().versions[0].baseVersionId).toBe('screen-v1')
  })

  it('can append an HTML version without activating that artifact', async () => {
    const result = await useDesignWorkspaceStore
      .getState()
      .prepareHtmlTurn('Make it a login screen', { artifactId: 'screen', activate: false })

    expect(result).toEqual({
      artifactId: 'screen',
      relativePath: '.kun-design/doc/screen/v2.html',
      basePath: '.kun-design/doc/screen/v1.html',
      designMdPath: '.kun-design/doc/screen/DESIGN.md'
    })

    const state = useDesignWorkspaceStore.getState()
    const screen = state.artifacts.find((item) => item.id === 'screen')
    expect(state.activeArtifactId).toBe('canvas')
    expect(screen?.relativePath).toBe('.kun-design/doc/screen/v2.html')
    expect(screen?.designMdPath).toBe('.kun-design/doc/screen/DESIGN.md')
    expect(screen?.previewStatus).toBe('pending')
    expect(screen?.versions[0]).toMatchObject({
      id: 'screen-v2',
      relativePath: '.kun-design/doc/screen/v2.html',
      summary: 'Make it a login screen'
    })
    expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
      path: '.kun-design/doc/screen/meta.json',
      workspaceRoot: '/workspace',
      content: expect.stringContaining('.kun-design/doc/screen/v2.html')
    }))
  })

  it('can reuse a freshly pending initial HTML screen without appending a skeleton version', async () => {
    const fresh = {
      ...artifact('fresh-screen', 'html'),
      previewStatus: 'pending' as const,
      versions: [
        {
          id: 'fresh-screen-v1',
          relativePath: '.kun-design/doc/fresh-screen/v1.html',
          createdAt,
          summary: 'Initial brief'
        }
      ]
    }
    const canvas = artifact('canvas', 'canvas')
    const doc: DesignDocument = {
      id: 'doc',
      title: 'Doc',
      createdAt,
      updatedAt: createdAt,
      order: 0,
      artifacts: [canvas, fresh],
      activeArtifactId: canvas.id
    }
    useDesignWorkspaceStore.setState({
      documents: [doc],
      activeDocumentId: 'doc',
      artifacts: doc.artifacts,
      activeArtifactId: canvas.id
    })
    writeWorkspaceFile.mockClear()

    const result = await useDesignWorkspaceStore
      .getState()
      .prepareHtmlTurn('Build the real first screen', {
        artifactId: fresh.id,
        activate: false,
        reusePendingInitial: true
      })

    expect(result).toEqual({
      artifactId: fresh.id,
      relativePath: '.kun-design/doc/fresh-screen/v1.html',
      designMdPath: '.kun-design/doc/fresh-screen/DESIGN.md'
    })
    const updated = useDesignWorkspaceStore.getState().artifacts.find((item) => item.id === fresh.id)
    expect(useDesignWorkspaceStore.getState().activeArtifactId).toBe(canvas.id)
    expect(updated).toMatchObject({
      relativePath: '.kun-design/doc/fresh-screen/v1.html',
      designMdPath: '.kun-design/doc/fresh-screen/DESIGN.md',
      previewStatus: 'pending'
    })
    expect(updated?.versions).toHaveLength(1)
    expect(updated?.versions[0]).toMatchObject({
      id: 'fresh-screen-v1',
      relativePath: '.kun-design/doc/fresh-screen/v1.html',
      summary: 'Build the real first screen'
    })
    expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
      path: '.kun-design/doc/fresh-screen/meta.json',
      workspaceRoot: '/workspace',
      content: expect.stringContaining('Build the real first screen')
    }))
    expect(
      writeWorkspaceFile.mock.calls.some(([request]) =>
        (request as WriteWorkspaceFileRequest).content.includes('.kun-design/doc/fresh-screen/v2.html')
      )
    ).toBe(false)
  })

  it('setVersionSummary writes the agent summary back so the sibling manifest surfaces it', () => {
    const versionId = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')!.versions[0].id
    useDesignWorkspaceStore.getState().setVersionSummary('screen', versionId, '  A clean login screen with email + SSO  ')

    const updated = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')!
    expect(updated.versions[0].summary).toBe('A clean login screen with email + SSO')

    const manifest = buildHtmlSiblingManifest(useDesignWorkspaceStore.getState().artifacts, null)
    expect(manifest.find((entry) => entry.htmlPath === updated.relativePath)?.summary).toBe(
      'A clean login screen with email + SSO'
    )
  })

  it('updates and persists HTML preview status', () => {
    useDesignWorkspaceStore.getState().setArtifactPreviewStatus('screen', 'ready')

    const updated = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')
    expect(updated?.previewStatus).toBe('ready')
    expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
      path: '.kun-design/doc/screen/meta.json',
      workspaceRoot: '/workspace',
      content: expect.stringContaining('"previewStatus": "ready"')
    }))
  })

  it('resets an HTML artifact preview status when selecting another version', async () => {
    vi.useFakeTimers()
    const node = {
      x: 120,
      y: 240,
      width: 390,
      height: 1720,
      sizeMode: 'manual' as const,
      boardHidden: false
    }
    const html = {
      ...artifact('screen', 'html'),
      relativePath: '.kun-design/doc/screen/v2.html',
      updatedAt: '2026-06-20T01:00:00.000Z',
      versions: [
        {
          id: 'screen-v2',
          relativePath: '.kun-design/doc/screen/v2.html',
          createdAt: '2026-06-20T01:00:00.000Z',
          summary: 'Broken draft'
        },
        {
          id: 'screen-v1',
          relativePath: '.kun-design/doc/screen/v1.html',
          createdAt,
          summary: 'Stable draft'
        }
      ],
      previewStatus: 'error' as const,
      node
    }
    const canvas = artifact('canvas', 'canvas')
    const doc: DesignDocument = {
      id: 'doc',
      title: 'Doc',
      createdAt,
      updatedAt: createdAt,
      order: 0,
      artifacts: [canvas, html],
      activeArtifactId: canvas.id
    }
    useDesignWorkspaceStore.setState({
      documents: [doc],
      activeDocumentId: 'doc',
      artifacts: doc.artifacts,
      activeArtifactId: canvas.id
    })
    writeWorkspaceFile.mockClear()

    try {
      useDesignWorkspaceStore.getState().selectArtifactVersion('screen', 'screen-v1')
      await vi.advanceTimersByTimeAsync(400)

      const updated = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')
      expect(updated).toMatchObject({
        relativePath: '.kun-design/doc/screen/v1.html',
        updatedAt: createdAt,
        previewStatus: 'pending',
        node
      })
      expect(updated?.versions.map((version) => version.id)).toEqual(['screen-v2', 'screen-v1'])
      expect(buildHtmlSiblingManifest(useDesignWorkspaceStore.getState().artifacts, null)[0]).toMatchObject({
        htmlPath: '.kun-design/doc/screen/v1.html',
        summary: 'Stable draft'
      })
      expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
        path: '.kun-design/doc/screen/meta.json',
        workspaceRoot: '/workspace',
        content: expect.stringContaining('"previewStatus": "pending"')
      }))
      expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
        path: '.kun-design/doc/screen/meta.json',
        content: expect.stringContaining('"height": 1720')
      }))
      expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
        path: '.kun-design/documents.json',
        workspaceRoot: '/workspace',
        content: expect.stringContaining('"activeDocumentId": "doc"')
      }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses app-target preview proportions for newly prepared HTML turns', async () => {
    useDesignWorkspaceStore.getState().setDesignTarget('app')
    const result = await useDesignWorkspaceStore.getState().prepareHtmlTurn('Create a habit tracker')

    const created = useDesignWorkspaceStore.getState().artifacts.find((item) => item.id === result.artifactId)
    expect(created?.node).toMatchObject({
      width: 300,
      height: 640
    })
  })

  it('uses app-target preview proportions when upserting a new HTML artifact without a node', () => {
    useDesignWorkspaceStore.getState().setDesignTarget('app')
    useDesignWorkspaceStore.getState().upsertArtifact(artifact('from-code', 'html'))

    const created = useDesignWorkspaceStore.getState().artifacts.find((item) => item.id === 'from-code')
    expect(created?.node).toMatchObject({
      width: 300,
      height: 640
    })
  })

  it('preserves existing HTML artifact node when upserting metadata without a node', () => {
    const existing = {
      ...artifact('screen', 'html'),
      title: 'Measured screen',
      node: {
        x: 120,
        y: 240,
        width: 390,
        height: 2100,
        sizeMode: 'manual' as const,
        boardHidden: true,
        viewMode: 'preview' as const
      }
    }
    const canvas = artifact('canvas', 'canvas')
    const doc: DesignDocument = {
      id: 'doc',
      title: 'Doc',
      createdAt,
      updatedAt: createdAt,
      order: 0,
      artifacts: [canvas, existing],
      activeArtifactId: canvas.id
    }
    useDesignWorkspaceStore.setState({
      documents: [doc],
      activeDocumentId: 'doc',
      artifacts: doc.artifacts,
      activeArtifactId: canvas.id
    })

    useDesignWorkspaceStore.getState().upsertArtifact({
      ...artifact('screen', 'html'),
      title: 'Measured screen renamed',
      updatedAt: '2026-06-20T01:00:00.000Z'
    })

    const updated = useDesignWorkspaceStore.getState().artifacts.find((item) => item.id === 'screen')
    expect(updated?.title).toBe('Measured screen renamed')
    expect(updated?.node).toEqual(existing.node)
    expect(writeWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({
      path: '.kun-design/doc/screen/meta.json',
      content: expect.stringContaining('"height": 2100')
    }))
  })

  it('persists the design target from both quick toggle and context updates', () => {
    const { storage, localStorage } = stubLocalStorage()
    vi.stubGlobal('window', { kunGui: { writeWorkspaceFile }, localStorage })

    useDesignWorkspaceStore.getState().setDesignTarget('app')

    expect(useDesignWorkspaceStore.getState().designContext.designTarget).toBe('app')
    expect(storage.get('kun.design.target.v1')).toBe('app')

    useDesignWorkspaceStore.getState().updateDesignContext({ designTarget: 'web' })

    expect(useDesignWorkspaceStore.getState().designContext.designTarget).toBe('web')
    expect(storage.get('kun.design.target.v1')).toBe('web')

    useDesignWorkspaceStore.getState().updateDesignContext({ designTarget: 'tablet' as never })

    expect(useDesignWorkspaceStore.getState().designContext.designTarget).toBe('web')
    expect(storage.get('kun.design.target.v1')).toBe('web')
  })

  it('setVersionSummary no-ops on empty text or unknown ids', () => {
    const before = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')!.versions[0].summary
    const versionId = useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')!.versions[0].id
    useDesignWorkspaceStore.getState().setVersionSummary('screen', versionId, '   ')
    useDesignWorkspaceStore.getState().setVersionSummary('screen', 'screen-vNope', 'ignored')
    useDesignWorkspaceStore.getState().setVersionSummary('missing', versionId, 'ignored')
    expect(useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')!.versions[0].summary).toBe(before)
  })

  it('tracks parallel page state as transient workspace state', () => {
    useDesignWorkspaceStore.getState().setParallelPageStates([
      { artifactId: 'screen', status: 'queued' }
    ])
    useDesignWorkspaceStore.getState().updateParallelPageState('screen', {
      childId: 'child_1',
      status: 'running',
      summary: 'Working'
    })

    expect(useDesignWorkspaceStore.getState().parallelPageStates.screen).toMatchObject({
      artifactId: 'screen',
      childId: 'child_1',
      status: 'running',
      summary: 'Working'
    })
    expect(useDesignWorkspaceStore.getState().artifacts.find((a) => a.id === 'screen')).not.toHaveProperty('childId')

    useDesignWorkspaceStore.getState().clearParallelPageStates()
    expect(useDesignWorkspaceStore.getState().parallelPageStates).toEqual({})
  })

  it('persists accepted and archived statuses across every artifact in a direction', () => {
    const checkoutDirection = { id: 'dir_1', name: 'Checkout direction', status: 'active' as const }
    const screen = {
      ...artifact('screen', 'html'),
      direction: checkoutDirection,
      node: { x: 10, y: 20, width: 320, height: 240 }
    }
    const details = {
      ...artifact('details', 'html'),
      direction: checkoutDirection,
      node: { x: 40, y: 50, width: 320, height: 240 }
    }
    const other = {
      ...artifact('other', 'html'),
      direction: { id: 'dir_2', name: 'Other direction', status: 'active' as const }
    }
    const doc: DesignDocument = {
      id: 'doc',
      title: 'Doc',
      createdAt,
      updatedAt: createdAt,
      order: 0,
      artifacts: [screen, details, other],
      activeArtifactId: screen.id
    }
    useDesignWorkspaceStore.setState({
      documents: [doc],
      artifacts: doc.artifacts,
      activeArtifactId: screen.id
    })
    writeWorkspaceFile.mockClear()

    useDesignWorkspaceStore.getState().setDirectionStatus('dir_1', 'accepted')

    const accepted = useDesignWorkspaceStore.getState().artifacts
    expect(accepted.filter((item) => item.direction?.id === 'dir_1').map((item) => item.direction?.status)).toEqual([
      'accepted',
      'accepted'
    ])
    expect(accepted.filter((item) => item.direction?.id === 'dir_1').every((item) => item.node?.favorite)).toBe(true)
    expect(accepted.find((item) => item.id === 'other')?.direction?.status).toBe('active')

    let metaWrites = writeWorkspaceFile.mock.calls
      .map(([request]) => request as { path: string; content: string })
      .filter((request) => request.path.endsWith('/meta.json'))
    expect(metaWrites.map((request) => request.path).sort()).toEqual([
      '.kun-design/doc/details/meta.json',
      '.kun-design/doc/screen/meta.json'
    ])
    expect(metaWrites.every((request) => request.content.includes('"status": "accepted"'))).toBe(true)

    writeWorkspaceFile.mockClear()
    useDesignWorkspaceStore.getState().setDirectionStatus('dir_1', 'archived')

    expect(
      useDesignWorkspaceStore
        .getState()
        .artifacts.filter((item) => item.direction?.id === 'dir_1')
        .map((item) => item.direction?.status)
    ).toEqual(['archived', 'archived'])
    metaWrites = writeWorkspaceFile.mock.calls
      .map(([request]) => request as { path: string; content: string })
      .filter((request) => request.path.endsWith('/meta.json'))
    expect(metaWrites.every((request) => request.content.includes('"status": "archived"'))).toBe(true)

    writeWorkspaceFile.mockClear()
    useDesignWorkspaceStore.getState().setDirectionStatus('dir_1', 'active')

    expect(
      useDesignWorkspaceStore
        .getState()
        .artifacts.filter((item) => item.direction?.id === 'dir_1')
        .map((item) => item.direction?.status)
    ).toEqual(['active', 'active'])
    metaWrites = writeWorkspaceFile.mock.calls
      .map(([request]) => request as { path: string; content: string })
      .filter((request) => request.path.endsWith('/meta.json'))
    expect(metaWrites.every((request) => request.content.includes('"status": "active"'))).toBe(true)
  })
})
