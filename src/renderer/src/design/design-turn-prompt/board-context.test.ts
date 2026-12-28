import { describe, expect, it, vi } from 'vitest'
import { createEmptyDocument, createHtmlFrameShape, createSvgFrameShape } from '../canvas/canvas-types'
import { boardReviewPatch } from '../canvas/board-review'
import { resolveDesignComposerContextTargets } from '../design-composer-context'
import type { DesignArtifact } from '../design-types'
import { resolveDesignTurnTarget, type ResolveDesignTurnTargetOptions } from './target'
import { acceptedReferenceChips } from './board-context'
import { buildDesignTurnPromptPayload } from './payload'

function artifact(id: string, kind: DesignArtifact['kind'] = 'html'): DesignArtifact {
  const versions = [2, 1].map(n => ({ id: `${id}-v${n}`, relativePath: `${id}/v${n}.${kind}`, createdAt: '', summary: `${id} description ${n}` }))
  return { id, kind, title: id, relativePath: versions[0].relativePath, createdAt: '', updatedAt: '', versions }
}

function fixture() {
  const doc = createEmptyDocument()
  const board = artifact('board', 'canvas')
  const home = artifact('home')
  home.direction = { id: 'D', name: 'Store', status: 'accepted' }
  home.boardSection = 'Shop'
  const other = artifact('other')
  const mark = artifact('mark', 'svg')
  const artifacts = [board, home, other, mark]
  const accepted = createHtmlFrameShape('Home', 0, 0, home.id, 'mobile', 'home-v1')
  const archived = createHtmlFrameShape('Other', 200, 0, other.id, 'mobile', 'other-v1')
  const svg = createSvgFrameShape('Logo', 0, 300, mark.id)
  Object.assign(accepted, boardReviewPatch(accepted, home, 'accepted'))
  Object.assign(archived, boardReviewPatch(archived, other, 'archived'))
  for (const shape of [accepted, archived, svg]) {
    shape.parentId = doc.rootId
    doc.objects[shape.id] = shape
    doc.objects[doc.rootId].children.push(shape.id)
  }
  doc.sections = [{ id: 's', title: 'Checkout', memberIds: [accepted.id] }]
  const prepareHtmlTurn = vi.fn(async (_: string, options?: { artifactId?: string; baseVersionId?: string }) => ({
    artifactId: options!.artifactId!, relativePath: `${options!.artifactId}/v3.html`,
    basePath: `${options!.artifactId}/v1.html`, designMdPath: 'design.md'
  }))
  const prepareSvgTurn = vi.fn(async () => ({
    artifactId: 'mark', relativePath: 'mark/v3.svg', basePath: 'mark/v2.svg', designMdPath: 'design.md',
    newlyCreated: false, versionCreated: true
  }))
  const workspaceState = { activeArtifactId: board.id, artifacts, prepareHtmlTurn, prepareSvgTurn, designContext: { designTarget: 'web' as const } }
  const input = { workspaceState, canvasDocument: doc, boardArtifact: board, selectedShapeIds: new Set<string>(), promptText: 'Adjust spacing' }
  async function send(extra: Partial<ResolveDesignTurnTargetOptions> = {}) {
    const resolved = await resolveDesignTurnTarget({ ...input, ...extra })
    const { prompt } = await buildDesignTurnPromptPayload({
      ...input, ...resolved, mode: 'text', workspaceRoot: '/fixture', runtimeModePolicy: true,
      promptState: { ...workspaceState, assistantModel: '', assistantProviderId: '', generationPrompt: '', documents: [], activeDocumentId: 'doc' },
      designSystem: { tokens: {}, components: {} }, tokensByArtifact: {}
    })
    return { ...resolved, prompt }
  }
  const chips = (id: string, suppressedIds?: Set<string>) => resolveDesignComposerContextTargets({
    ...workspaceState, canvasDocument: doc, selectedIds: new Set([id]), suppressedIds
  }).map(t => t.chip)
  return { send, input, chips, accepted, archived, svg, prepareHtmlTurn, prepareSvgTurn, home, mark, workspaceState }
}

describe('board context through target resolution and real runtime payload', () => {
  it('removes unavailable accepted references from both canvas and file prompts, without changing decisions', async () => {
    const { send, accepted, archived, svg, home, mark } = fixture()
    Object.assign(svg, boardReviewPatch(svg, mark, 'accepted'))
    const missing = new Set(['home/v1.html', 'mark/v2.svg'])
    vi.stubGlobal('window', { kunGui: {
      readWorkspaceFile: async ({ path }: { path: string }) => missing.has(path)
        ? { ok: false, code: 'not_found' }
        : { ok: true, content: '<html><body>OK</body></html>' }
    } })
    try {
      for (const selectedShapeIds of [new Set<string>(), new Set([archived.id])]) {
        const { prompt } = await send({ selectedShapeIds })
        for (const path of missing) expect(prompt).not.toContain(path)
        // Canvas snapshots are pretty-printed; file prompts inline compact JSON.
        expect(prompt).not.toMatch(/"reviewStatus"\s*:\s*"accepted"/)
        expect(prompt.match(/"missing"\s*:\s*true/g)).toHaveLength(2)
      }
      missing.clear()
      const { prompt } = await send()
      expect(prompt).toContain(home.versions[1].relativePath)
      expect(prompt).toContain(mark.relativePath)
      expect(accepted.reviewVersions).toContainEqual({ id: 'home-v1', status: 'accepted' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['hidden', 'tombstone', 'elsewhere', 'archived', 'collapsed-pending', 'manually-hidden'])(
    'excludes a %s board from chips, canvas, sibling pages and SVG prompts', async scenario => {
      const { send, input, accepted, home, archived, svg, workspaceState } = fixture()
      const doc = input.canvasDocument
      accepted.name = 'NotAnImplicitReference'
      home.relativePath = 'home/v1.html'
      switch (scenario) {
        case 'hidden': accepted.visible = false; break
        case 'tombstone':
          home.node = { x: 0, y: 0, width: 300, height: 600, boardHiddenVersionIds: ['home-v1'] }
          break
        case 'elsewhere': doc.activePageId = 'main'; accepted.pageId = 'second'; break
        case 'archived': Object.assign(accepted, boardReviewPatch(accepted, home, 'archived')); break
        default:
          accepted.visible = false
          doc.sections![0].collapsed = true
          if (scenario === 'collapsed-pending') {
            Object.assign(accepted, boardReviewPatch(accepted, home, 'active'))
            doc.sections![0].hiddenByCollapse = [accepted.id]
          }
      }
      expect(acceptedReferenceChips(doc, workspaceState.artifacts, [], new Set(), new Set())).toEqual([])
      const canvas = await send({ viewBox: { x: 0, y: 0, width: 1024, height: 768 } })
      const screen = await send({ selectedShapeIds: new Set([archived.id]) })
      const vector = await send({ selectedShapeIds: new Set([svg.id]) })
      workspaceState.activeArtifactId = 'other'
      const html = await send()
      for (const turn of [canvas, screen, vector, html]) {
        expect(turn.prompt).not.toMatch(/NotAnImplicitReference|home\/v[12]|home description|home-v1/)
        expect(turn.canvasSnapshot?.boardReviews?.some(row => row.shapeId === accepted.id)).not.toBe(true)
      }
    }
  )

  it('keeps explicitly accepted collapsed revisions and labels an explicit cross-page pick', async () => {
    const { send, input, accepted, archived, chips, workspaceState } = fixture()
    const doc = input.canvasDocument
    accepted.visible = false
    Object.assign(doc.sections![0], { collapsed: true, hiddenByCollapse: [accepted.id] })
    const refs = () => acceptedReferenceChips(doc, workspaceState.artifacts, [], new Set(), new Set())
    expect(refs().map(chip => chip.detail)).toEqual(['home/v1.html'])
    expect((await send({ selectedShapeIds: new Set([archived.id]) })).prompt).toContain('home/v1.html')
    doc.activePageId = 'main'
    doc.pages = [{ id: 'main', name: 'Main' }, { id: 'p2', name: 'Checkout details' }]
    accepted.pageId = 'p2'
    expect(refs()).toEqual([])
    expect(chips(accepted.id)[0].label).toContain('Checkout details')
    const picked = await send({ selectedShapeIds: new Set([accepted.id]) })
    expect(picked.canvasSnapshot?.boardReviews?.[0]).toMatchObject({ selected: true, page: 'Checkout details', path: 'home/v1.html' })
  })

  it('labels an accepted direction without creating an accepted reference until a version is accepted', async () => {
    const { send, input, accepted, home, chips, workspaceState } = fixture()
    const refs = () => acceptedReferenceChips(input.canvasDocument, workspaceState.artifacts, [], new Set(), new Set())
    delete accepted.reviewStatus
    delete accepted.reviewVersions
    expect(chips(accepted.id)[0].reviewKey).toBe('canvasNavAcceptedDirection')
    expect(refs()).toEqual([])
    expect((await send()).canvasSnapshot?.boardReviews?.[0]).not.toHaveProperty('reviewStatus')
    Object.assign(accepted, boardReviewPatch(accepted, home, 'accepted'))
    expect(chips(accepted.id)[0].reviewKey).toBe('canvasNavAccepted')
    expect(refs().map(chip => chip.detail)).toEqual(['home/v1.html'])
  })

  it('keeps explicit selection ahead of accepted references and passes the historical base', async () => {
    const { send, accepted, archived, prepareHtmlTurn, chips } = fixture()
    expect(chips(accepted.id)[0]).toMatchObject({ versionLabel: 'v1', reviewKey: 'canvasNavAccepted' })
    expect(chips(archived.id)[0]).toMatchObject({ versionLabel: 'v1', reviewKey: 'canvasNavArchived' })
    const turn = await send({ selectedShapeIds: new Set([archived.id]) })
    expect(turn.target).toBe('screen')
    expect(prepareHtmlTurn).toHaveBeenCalledWith('Adjust spacing', expect.objectContaining({ artifactId: 'other', baseVersionId: 'other-v1' }))
    expect(turn.prompt).toContain('other/v3.html')
    expect(turn.prompt).toContain('home/v1.html')
    expect(turn.prompt).toContain('other/v1.html')
    expect(turn.prompt).toContain('home description 1')
    expect(turn.prompt).not.toMatch(/home\/v2|other\/v2|home description 2/)
    expect(turn.canvasSnapshot?.boardReviews?.[0]).toMatchObject({ selected: true, reviewStatus: 'archived', path: 'other/v1.html' })
    expect(turn.canvasSnapshot?.boardReviews?.[1]).toMatchObject({ group: 'Checkout', direction: { name: 'Store' }, reviewStatus: 'accepted', version: 'v1' })
  })

  it('shows accepted references separately and removes them without retargeting a screen edit', async () => {
    const { send, accepted, archived, workspaceState, input } = fixture()
    const doc = input.canvasDocument
    const references = (id: string, suppressed = new Set<string>()) => {
      const selectedIds = new Set([id])
      const targets = resolveDesignComposerContextTargets({ ...workspaceState, canvasDocument: doc, selectedIds })
      return acceptedReferenceChips(doc, workspaceState.artifacts, targets, selectedIds, suppressed)
    }
    expect(references(accepted.id)).toEqual([])
    const chips = references(archived.id)
    expect(chips).toEqual([expect.objectContaining({
      kind: 'board-reference', label: 'Home', versionLabel: 'v1', detail: 'home/v1.html', removable: true
    })])
    const suppressedIds = new Set([chips[0].id])
    expect(references(archived.id, suppressedIds)).toEqual([])
    const turn = await send({ selectedShapeIds: new Set([archived.id]), suppressedIds })
    expect(turn.target).toBe('screen')
    expect(turn.basePath).toBe('other/v1.html')
    expect(turn.prompt).not.toContain('home/v1.html')
    expect(turn.prompt).not.toContain('home description 1')
  })

  it('keeps the historical SVG reference when removing only its displayed revision', async () => {
    const { send, svg, mark, input, workspaceState } = fixture()
    Object.assign(svg, boardReviewPatch(svg, { ...mark, relativePath: 'mark/v1.svg' }, 'accepted'))
    Object.assign(svg, boardReviewPatch(svg, mark, 'accepted'))
    const refs = (removed: Set<string>) => acceptedReferenceChips(input.canvasDocument, workspaceState.artifacts, [], new Set(), removed)
    const current = refs(new Set()).find(chip => chip.detail === 'mark/v2.svg')!
    const suppressedIds = new Set([current.id])
    expect(refs(suppressedIds).map(chip => chip.detail)).toContain('mark/v1.svg')
    const turn = await send({ suppressedIds })
    expect(turn.prompt).toContain('mark/v1.svg')
    expect(turn.prompt).not.toContain('mark/v2.svg')
    expect(turn.canvasSnapshot?.shapes.some(shape => shape.id === svg.id)).toBe(false)
  })

  it('does not reattach a dismissed unmounted HTML sibling', async () => {
    const { send, home, workspaceState } = fixture()
    workspaceState.activeArtifactId = home.id
    workspaceState.artifacts.push(artifact('legacy'))
    expect((await send()).prompt).toContain('legacy/v2.html')
    const turn = await send({ suppressedIds: new Set(['html-artifact:legacy']) })
    expect(turn.prompt).not.toContain('legacy/v2.html')
  })

  it('removes a historical reference without suppressing the active SVG on the same board', async () => {
    const { send, svg, mark, workspaceState, input } = fixture()
    Object.assign(svg, boardReviewPatch(svg, { ...mark, relativePath: 'mark/v1.svg' }, 'accepted'))
    const selectedIds = new Set([svg.id])
    const targets = resolveDesignComposerContextTargets({ ...workspaceState, canvasDocument: input.canvasDocument, selectedIds })
    const refs = acceptedReferenceChips(input.canvasDocument, workspaceState.artifacts, targets, selectedIds, new Set())
    const removed = refs.find(chip => chip.detail === 'mark/v1.svg')!
    const turn = await send({ selectedShapeIds: selectedIds, suppressedIds: new Set([removed.id]) })
    expect(turn.target).toBe('svg')
    expect(turn.prompt).not.toContain('mark/v1.svg')
    expect(turn.prompt).toContain('mark/v2.svg')
  })

  it('does not promote acceptance into a target or reattach a removed chip through selection, reviews or siblings', async () => {
    const { send, accepted, archived, chips, prepareHtmlTurn } = fixture()
    const suppressedIds = new Set([chips(accepted.id)[0].id])
    expect(chips(accepted.id, suppressedIds)).toEqual([])
    const options = { selectedShapeIds: new Set([accepted.id]), suppressedIds, viewBox: { x: 0, y: 0, width: 800, height: 600 } }
    const turn = await send(options)
    expect(turn.target).toBe('canvas')
    expect(turn.visibleTargets).toEqual([])
    expect(turn.prompt).not.toContain('home/v1.html')
    expect(turn.canvasSnapshot?.shapes.some(s => s.selected)).toBe(false)
    expect(turn.prompt).not.toContain('home-v1')
    expect(turn.prompt).not.toContain('"artifactId": "home"')
    expect(prepareHtmlTurn).not.toHaveBeenCalled()
    const explicit = await send({ ...options, explicitScreenShapeId: archived.id })
    expect(explicit.target).toBe('screen')
    expect(explicit.prompt).not.toContain('home/v1.html')
    expect((await send()).target).toBe('canvas')
  })

  it('retains multi-selection and keeps archived files out of styling and navigation suggestions', async () => {
    const { send, accepted, archived, workspaceState, home } = fixture()
    const turn = await send({ selectedShapeIds: new Set([accepted.id, archived.id]) })
    expect(turn.target).toBe('canvas')
    expect(turn.canvasSnapshot?.boardReviews?.filter(r => r.selected)).toHaveLength(2)
    expect(turn.prompt).toContain('other/v1.html')
    workspaceState.activeArtifactId = home.id
    const html = await send()
    expect(html.target).toBe('html')
    expect(html.prompt).not.toContain('"reviewStatus":"archived"')
    expect(html.prompt).not.toContain('other/v1.html')
    expect(html.prompt).not.toMatch(/other description|other\/v2/)
  })

  it('retains SVG history as reference only after switching the displayed revision', async () => {
    const { send, svg, mark, chips } = fixture()
    Object.assign(svg, boardReviewPatch(svg, { ...mark, relativePath: 'mark/v1.svg' }, 'accepted'))
    expect(chips(svg.id)[0]).toMatchObject({ versionLabel: 'v2', reviewKey: 'canvasNavPending' })
    const turn = await send()
    expect(turn.canvasSnapshot?.boardReviews).toContainEqual(expect.objectContaining({
      shapeId: svg.id, historical: true, path: 'mark/v1.svg', reviewStatus: 'accepted'
    }))
    expect(turn.canvasSnapshot?.shapes.find(s => s.id === svg.id)).not.toHaveProperty('reviewStatus')
    expect(turn.prompt).toContain('mark/v1.svg')
  })

  it('captures the source SVG before reservation, and refuses to copy current over a historical pin', async () => {
    const { send, svg, prepareSvgTurn, mark } = fixture()
    const options = { selectedShapeIds: new Set([svg.id]) }
    const turn = await send(options)
    expect(turn.target).toBe('svg')
    expect(turn.prompt).toContain('home/v1.html')
    expect(turn.prompt).toContain('"versionId":"mark-v2"')
    svg.embeddedArtifact!.versionId = mark.versions[1].id
    await send(options)
    expect(prepareSvgTurn).toHaveBeenLastCalledWith('Adjust spacing', expect.objectContaining({ baseVersionId: 'mark-v1' }))
    svg.embeddedArtifact!.versionId = 'removed'
    await expect(send(options)).rejects.toThrow('no longer available')
    expect(prepareSvgTurn).toHaveBeenCalledTimes(2)
  })

  it('does not redirect a stale element reference to a different selected screen', async () => {
    const { send, accepted, archived, prepareHtmlTurn } = fixture()
    accepted.embeddedArtifact!.versionId = 'gone'
    await expect(send({
      selectedShapeIds: new Set([archived.id]),
      htmlElementContext: {
        artifactId: 'home', artifactTitle: 'Home', artifactRelativePath: 'home/v1.html',
        frameId: accepted.id, selector: '#cta', tagName: 'button', text: 'Start', html: '<button>Start</button>'
      }
    })).rejects.toThrow('element version')
    expect(prepareHtmlTurn).not.toHaveBeenCalled()
  })

  it('fails closed before preparation for a missing pinned screen', async () => {
    const { send, accepted, prepareHtmlTurn, chips } = fixture()
    accepted.embeddedArtifact!.versionId = 'gone'
    expect(chips(accepted.id)[0]).toMatchObject({ reviewKey: 'designEvidence_missing' })
    await expect(send({ selectedShapeIds: new Set([accepted.id]) })).rejects.toThrow('no longer available')
    expect(prepareHtmlTurn).not.toHaveBeenCalled()
  })
})
