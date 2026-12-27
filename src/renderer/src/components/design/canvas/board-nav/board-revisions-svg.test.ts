// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveBoardReview, snapshotBoardReviews } from '../../../../design/canvas/board-review'
import { useCanvasSelectionStore as selection } from '../../../../design/canvas/canvas-selection-store'
import { useCanvasShapeStore as shapes } from '../../../../design/canvas/canvas-shape-store'
import { createEmptyDocument, createSvgFrameShape } from '../../../../design/canvas/canvas-types'
import { useCanvasViewportStore as viewport } from '../../../../design/canvas/canvas-viewport-store'
import { embeddedArtifactFile } from '../../../../design/canvas/embedded-artifact-file'
import { designSelectedContextLocations, resolveDesignComposerContextTargets } from '../../../../design/design-composer-context'
import { resolveDesignTurnTarget } from '../../../../design/design-turn-prompt/target'
import type { DesignArtifact, DesignDirectionStatus } from '../../../../design/design-types'
import { useDesignWorkspaceStore as workspace } from '../../../../design/design-workspace-store'
import { BoardNavigator } from './BoardNavigator'
import { boardGroups } from './board-navigation'
import { materialize, revisions, setDecision } from './board-revisions'

const path = (n: number) => `.kun-design/doc/mark/v${n}.svg`
const frame = () => shapes.getState().document.objects.mark
const svg = () => workspace.getState().artifacts[1]
const boards = () => boardGroups(shapes.getState().document, workspace.getState().artifacts)[0].boards
const history = () => revisions(boards()[0], boards())

function composerTargets() {
  const { artifacts, activeArtifactId } = workspace.getState()
  return resolveDesignComposerContextTargets({
    artifacts, activeArtifactId, canvasDocument: shapes.getState().document, selectedIds: selection.getState().selectedIds
  })
}

function expectCurrent(n: number, status: DesignDirectionStatus) {
  const { artifacts, documents } = workspace.getState()
  expect(documents[0].artifacts[1].relativePath).toBe(path(n))
  expect(svg().relativePath).toBe(path(n))
  expect(embeddedArtifactFile(frame(), artifacts)?.path).toBe(path(n))
  expect(boards()).toMatchObject([{ path: path(n), status }])
  expect(resolveBoardReview(frame(), svg())).toMatchObject({ version: { id: `mark-v${n}` }, status })
  const targets = composerTargets()
  expect(targets).toMatchObject([{
    kind: 'svg-artifact-frame', artifact: { relativePath: path(n) }, chip: { versionLabel: `v${n}` }
  }])
  expect(designSelectedContextLocations({ targets })).toMatchObject([{ kind: 'svg', path: path(n) }])
}

function openTimeline(onModify = vi.fn()) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  function Mounted() {
    const groups = boardGroups(shapes(s => s.document), workspace(s => s.artifacts))
    return createElement(BoardNavigator, {
      groups, onModify, wideTools: false, stacked: false, topSpace: 600, bottomInset: 0, viewport: { current: host }
    })
  }
  const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click())
  const close = () => { act(() => root.unmount()); host.remove() }
  act(() => root.render(createElement(Mounted)))
  click('.bn-actions button:last-of-type')
  return { click, close }
}

describe('SVG board revision actions', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const base = { createdAt: '', updatedAt: '', title: 'Mark' }
    const artifacts: DesignArtifact[] = [
      { ...base, id: 'canvas', kind: 'canvas', relativePath: '.kun-design/doc/canvas/canvas.json', versions: [] },
      { ...base, id: 'mark', kind: 'svg', relativePath: path(2), versions: [2, 1].map(n => ({
        id: `mark-v${n}`, relativePath: path(n), createdAt: '', summary: ''
      })) }
    ]
    const doc = { ...base, id: 'doc', order: 0, artifacts, activeArtifactId: 'canvas' }
    workspace.setState({ workspaceRoot: '', documents: [doc], activeDocumentId: doc.id, artifacts, activeArtifactId: 'canvas' })
    const canvas = createEmptyDocument()
    canvas.objects.mark = {
      ...createSvgFrameShape('Mark', 0, 0, 'mark'), id: 'mark', parentId: canvas.rootId,
      embeddedArtifact: { kind: 'svg', id: 'mark', versionId: 'mark-v2' },
      reviewVersions: [{ id: 'mark-v2', status: 'archived' }, { id: 'mark-v1', status: 'active' }]
    }
    canvas.objects[canvas.rootId].children.push('mark')
    shapes.getState().loadDocument(canvas)
    selection.getState().select(['mark'])
  })

  afterEach(() => {
    selection.getState().clearSelection()
    shapes.getState().resetDocument()
    viewport.setState(viewport.getInitialState())
    workspace.setState(workspace.getInitialState())
    vi.unstubAllGlobals()
  })

  it('refuses a deleted SVG on restore, acceptance and branch even if metadata is unchanged', async () => {
    const old = history()[1]
    const before = shapes.getState().document
    workspace.setState({ workspaceRoot: '/virtual' })
    vi.stubGlobal('kunGui', {
      readWorkspaceFile: async () => ({ ok: false, code: 'not_found' })
    })
    expect(await materialize(old, true)).toBeUndefined()
    expect(await materialize(old, false, 'accepted')).toBeUndefined()
    expect(await materialize(old)).toBeUndefined()
    expect(await setDecision(boards()[0], 'accepted')).toBe(false)
    expect(shapes.getState().document).toBe(before)
    expect(svg().relativePath).toBe(path(2))
    expect(history()).toHaveLength(2)
  })

  it('only switches on comparison acceptance and keeps both decisions when restoring v2', async () => {
    const { click, close } = openTimeline()
    try {
      click('.bn-history article:last-child [aria-pressed]')
      click('.bn-history article:first-child [aria-pressed]')
      expectCurrent(2, 'archived')
      expect(frame().embeddedArtifact?.versionId).toBe('mark-v2')
      await act(async () => { click('[data-side=A] .bnc-accept') })
      expectCurrent(1, 'accepted')
    } finally { close() }
    expect(snapshotBoardReviews(shapes.getState().document, workspace.getState().artifacts, selection.getState().selectedIds))
      .toEqual([expect.objectContaining({ selected: true, path: path(1), reviewStatus: 'accepted' })])
    // The archived revision is still restorable, but is no longer an implicit AI reference.
    expect(history()[0].status).toBe('archived')
    expect((await materialize(history()[0], true))?.shape).toBe(frame())
    expectCurrent(2, 'archived')
    expect(history()[1].status).toBe('accepted')
  })

  it('branches from the timeline selection and follows the newly prepared SVG file', async () => {
    const modify = vi.fn(composerTargets)
    const { click, close } = openTimeline(modify)
    try {
      await act(async () => { click('.bn-history article:last-child .bn-v-modify') })
      expect(modify).toHaveReturnedWith([expect.objectContaining({ artifact: svg() })])
      expectCurrent(1, 'active')
    } finally { close() }
    // Exercise the real version allocation and store commit with in-memory file I/O only.
    const source = '<svg><circle r="8"/></svg>'
    const createWorkspaceFile = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('kunGui', {
      readWorkspaceFile: async ({ path: file }: { path: string }) => ({ ok: file === path(1), content: source }),
      listWorkspaceDirectory: async () => ({ ok: true, entries: [] }),
      createWorkspaceFile, writeWorkspaceFile: async () => ({ ok: true })
    })
    workspace.setState({ workspaceRoot: '/virtual' })
    const result = await resolveDesignTurnTarget({
      promptText: 'Refine mark', workspaceState: workspace.getState(), boardArtifact: workspace.getState().artifacts[0],
      canvasDocument: shapes.getState().document, selectedShapeIds: selection.getState().selectedIds
    })
    expect(result).toMatchObject({ target: 'svg', basePath: path(1), artifactRelativePath: path(3) })
    expectCurrent(1, 'active')
    await result.reservation!.commit()
    expect(svg().versions[0].baseVersionId).toBe('mark-v1')
    expect(createWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ path: path(3), content: source }))
    expectCurrent(3, 'active')
    expect(history()[1].status).toBe('archived')
  })

  it('releases a pin even when the projected file is already current, preserving a legacy decision', async () => {
    shapes.getState().updateShape('mark', { reviewVersions: undefined, reviewStatus: 'archived' })
    workspace.getState().selectArtifactVersion('mark', 'mark-v1')
    const mounted = boards()[0]
    expect((await materialize(mounted))?.shape.embeddedArtifact?.versionId).toBe('mark-v2')
    const target = (await materialize(history()[1]))!
    expect(target.shape).toBe(frame())
    expect(target.artifact).toBe(svg())
    expectCurrent(1, 'active')
    expect(await setDecision(target, 'accepted')).toBe(true)
    expect(history().map(item => item.status)).toEqual(['archived', 'accepted'])
  })

  it('keeps floating frames floating and returns live state without rewriting the frame', async () => {
    shapes.getState().updateShape('mark', { embeddedArtifact: { kind: 'svg', id: 'mark' } })
    const original = frame()
    const target = (await materialize(history()[1]))!
    expect(target.artifact).toBe(svg())
    expect(target.shape).toBe(original)
    expect(frame()).toBe(original)
    expect(await setDecision(target, 'accepted')).toBe(true)
    expectCurrent(1, 'accepted')
  })

  it('rejects a decision for a version id that now points at another file', async () => {
    const target = (await materialize(history()[1]))!
    const moved = { ...svg(), relativePath: 'other.svg', versions: [{ ...target.version!, relativePath: 'other.svg' }] }
    workspace.setState({ artifacts: [moved] })
    const before = frame()
    expect(await setDecision(target, 'accepted')).toBe(false)
    expect(frame()).toBe(before)
  })

  it.each([
    'locked', 'collapsed', 'rebound', 'repinned', 'removed version', 'no active document', 'stale path', 'selection failed'
  ])('does not partially switch a stale projection: %s', async reason => {
    const target = history()[1]
    if (reason === 'locked') shapes.getState().updateShape('mark', { locked: true })
    if (reason === 'collapsed') shapes.setState({ document: {
      ...shapes.getState().document, sections: [{ id: 's', title: 'Hidden', collapsed: true, memberIds: ['mark'] }]
    } })
    if (reason === 'rebound') shapes.getState().updateShape('mark', { embeddedArtifact: { kind: 'svg', id: 'other' } })
    if (reason === 'repinned') shapes.getState().updateShape('mark', { embeddedArtifact: { kind: 'svg', id: 'mark', versionId: 'mark-v1' } })
    if (reason === 'removed version') workspace.setState({ artifacts: [{ ...svg(), versions: svg().versions.slice(0, 1) }] })
    if (reason === 'no active document') workspace.setState({ activeDocumentId: null })
    if (reason === 'stale path') workspace.getState().selectArtifactVersion('mark', 'mark-v1')
    if (reason === 'selection failed') workspace.setState({ selectArtifactVersion: vi.fn() })
    const before = workspace.getState()
    const canvas = shapes.getState().document
    expect(await materialize(target)).toBeUndefined()
    expect(workspace.getState()).toBe(before)
    expect(shapes.getState().document).toBe(canvas)
  })
})
