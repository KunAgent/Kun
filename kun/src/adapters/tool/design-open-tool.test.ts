import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { buildDesign3dBoardHtml, readDesign3dBoard } from '../../shared/design-3d.js'
import { buildDesignCanvasLocalTools } from './design-canvas-tool.js'
import {
  createDesignOpenTool,
  DESIGN_OPEN_TOOL_NAME,
  designOpenDocumentId,
  designOpenRequestId,
  designOpenScreenId,
  normalizeDesignScreenHtml,
  shouldAdvertiseDesignOpen
} from './design-open-tool.js'

function codeContext(overrides: Partial<ToolHostContext> = {}): ToolHostContext {
  return {
    threadId: 'thread_1',
    turnId: 'turn_1',
    workspace: '/tmp/workspace',
    approvalPolicy: 'auto',
    sandboxMode: 'workspace-write',
    abortSignal: new AbortController().signal,
    awaitApproval: async () => 'allow',
    clientSurface: 'gui',
    agentSurface: 'code',
    activeToolCallId: 'call_1',
    ...overrides
  }
}

describe('design_open tool', () => {
  it('uses the conversation, not a mutable title, as the whiteboard identity', () => {
    expect(designOpenDocumentId('thread_1', 'Draft')).toBe(designOpenDocumentId('thread_1', 'Revised'))
    expect(designOpenDocumentId('thread_1')).not.toBe(designOpenDocumentId('thread_2'))
  })

  it('publishes an inert Blender scene, defers rendering and rejects any appended program', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-blender-'))
    try {
      const tool = createDesignOpenTool()
      expect(tool.description).toContain('"blender":{"view":"hero"')
      const html = buildDesign3dBoardHtml({ version: 1, blender: { lighting: 'cool' }, objects: [
        { name: 'Halo', shape: 'torus', size: [1, 0.2, 1], position: [0, 0.8, 0], color: '#cf9810', metalness: 0.85 }
      ] }, 'Lamp')
      const publish = (board: string) => tool.execute({ title: 'Studio', screens: [{ name: 'Lamp', html: board }] }, codeContext({ workspace }))
      const result = await publish(html)
      expect(result.output).toMatchObject({ ok: true, message: expect.stringContaining('render is not yet verified') })
      const id = designOpenDocumentId('thread_1')
      const path = join(workspace, '.kun-design', id, designOpenScreenId(id, 'Lamp'), 'v1.html')
      expect((await publish(html.replace('"lighting":', '"python":"code","lighting":'))).isError).toBe(true)
      expect(await readFile(path, 'utf8')).toBe(html)
    } finally { await rm(workspace, { recursive: true, force: true }) }
  })

  it('publishes the documented Sculta source without installing anything or claiming a verified model', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-cad-'))
    vi.stubEnv('KUN_SCULTA_DIR', workspace)
    try {
      const tool = createDesignOpenTool()
      const example = tool.description.match(/\{"version":1,"sculta":.*?\}/)?.[0] ?? ''
      const html = `<html data-kun-design-3d="1"><body><script id="kun-design-3d" type="application/json">${example}</script></body></html>`
      const result = await tool.execute({ title: 'CAD', screens: [{ name: 'Plate', html }] }, codeContext({ workspace }))
      expect(result.isError).toBeUndefined()
      expect(result.output).toMatchObject({ message: expect.stringContaining('geometry unverified') })
      const id = designOpenDocumentId('thread_1')
      const board = await readFile(join(workspace, '.kun-design', id, designOpenScreenId(id, 'Plate'), 'v1.html'), 'utf8')
      expect(readDesign3dBoard(board)?.sculta).toContain('cut(cyl(')
    } finally {
      vi.unstubAllEnvs()
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it.skipIf(!process.env.KUN_SCULTA_TEST_DIR)('preflights real geometry before replacing any board in a batch', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-cad-'))
    vi.stubEnv('KUN_SCULTA_DIR', process.env.KUN_SCULTA_TEST_DIR)
    try {
      const tool = createDesignOpenTool()
      const example = tool.description.match(/\{"version":1,"sculta":.*?\}/)?.[0] ?? ''
      const html = `<html data-kun-design-3d="1"><body><script id="kun-design-3d" type="application/json">${example}</script></body></html>`
      const shown = await tool.execute({ title: 'CAD', screens: [{ name: 'Plate', html }] }, codeContext({ workspace }))
      expect(shown.output).toMatchObject({ message: expect.stringContaining('1/1 closed parts. plate: 80×48×8 mm') })
      const id = designOpenDocumentId('thread_1')
      const path = join(workspace, '.kun-design', id, designOpenScreenId(id, 'Plate'), 'v1.html')
      const original = await readFile(path, 'utf8')
      const invalid = buildDesign3dBoardHtml({ version: 1, sculta: 'plate = box(5,5,5) | invalid(4)' }, 'Bad')
      const failed = await tool.execute({ title: 'CAD', screens: [
        { name: 'Plate', html: '<p>Replacement</p>' }, { name: 'Bad', html: invalid }
      ] }, codeContext({ workspace }))
      expect(failed.isError).toBe(true)
      expect(failed.output).toMatchObject({ error: expect.stringMatching(/Sculta: .*line 1/) })
      expect(await readFile(path, 'utf8')).toEqual(original)
    } finally {
      vi.unstubAllEnvs()
      await rm(workspace, { recursive: true, force: true })
    }
  }, 45_000)

  it('accepts its documented 3D example alongside legacy HTML without changing the request contract', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-3d-'))
    try {
      const tool = createDesignOpenTool()
      const example = tool.description.match(/<html data-kun-design-3d="1">.*?<\/html>/)?.[0] ?? ''
      const scene = readDesign3dBoard(example)
      expect(scene?.objects?.[0].shape).toBe('box')
      const result = await tool.execute({
        title: 'Studio', screens: [{ name: 'Table', html: example }, { name: 'Info', html: '<p>Dimensions</p>' }]
      }, codeContext({ workspace }))
      expect(result.isError).toBeUndefined()
      const documentId = designOpenDocumentId('thread_1', 'Studio')
      const artifactId = designOpenScreenId(documentId, 'Table')
      const relativePath = `.kun-design/${documentId}/${artifactId}/v1.html`
      const { designRequest } = result.output as { designRequest: { version: number; screens: { relativePath: string }[] } }
      expect(designRequest.version).toBe(2)
      expect(designRequest.screens[0]).toEqual({ artifactId, name: 'Table', relativePath, width: 1280, height: 800 })
      const board = await readFile(join(workspace, relativePath), 'utf8')
      expect(board).toBe(buildDesign3dBoardHtml(scene!, 'Table'))
      expect(readDesign3dBoard(board)).toEqual(scene)
      const info = await readFile(join(workspace, designRequest.screens[1].relativePath), 'utf8')
      expect(info).toBe(normalizeDesignScreenHtml('<p>Dimensions</p>'))
      expect(readDesign3dBoard(info)).toBeNull()
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('rejects invalid scenes and model imports before writing even an earlier 2D board', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-3d-'))
    try {
      const tool = createDesignOpenTool()
      const model = `.kun/design-models/${'a'.repeat(32)}.glb`
      for (const html of ['<html data-kun-design-3d="1"></html>', buildDesign3dBoardHtml({ version: 1, model }, 'Model')]) {
        const result = await tool.execute({
          title: 'Studio', screens: [{ name: 'Info', html: '<p>New</p>' }, { name: 'Invalid', html }]
        }, codeContext({ workspace }))
        expect(result.isError).toBe(true)
        expect(result.output).toMatchObject({ error: expect.stringMatching(/3D/) })
        await expect(readFile(join(workspace, '.kun-design'))).rejects.toMatchObject({ code: 'ENOENT' })
      }
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('is registered with the design canvas local tools', () => {
    expect(buildDesignCanvasLocalTools().map((tool) => tool.name)).toContain(DESIGN_OPEN_TOOL_NAME)
  })

  it('advertises on GUI Code turns, delegated Code harnesses included', () => {
    expect(shouldAdvertiseDesignOpen(codeContext())).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ harnessId: 'kun' }))).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ clientSurface: 'api' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ clientSurface: 'tui' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ agentSurface: 'design' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ agentSurface: 'write' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ agentSurface: undefined }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ threadMode: 'plan' }))).toBe(false)
    // A Code whiteboard turn is still a Code turn.
    expect(shouldAdvertiseDesignOpen(codeContext({ guiDesignCanvas: true }))).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ guiExcalidrawCanvas: true }))).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ guiDesignMode: true }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ imContext: true }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ roomStepKind: 'conversation' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ roomAgent: true }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ executionUnitKind: 'worker' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ harnessId: 'claude-code' }))).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ harnessId: 'codex' }))).toBe(true)
    expect(shouldAdvertiseDesignOpen(codeContext({ harnessId: 'opencode', agentSurface: 'design' }))).toBe(false)
    expect(shouldAdvertiseDesignOpen(codeContext({ workspace: '  ' }))).toBe(false)
  })

  it('writes every screen into a stable design document in the same turn', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-open-'))
    try {
      const context = codeContext({ workspace })
      const result = await createDesignOpenTool().execute({
        title: '  Update entry redesign  ',
        target: 'app',
        note: 'Pill moves next to the account row.',
        screens: [
          { name: 'Sidebar footer', html: '<!doctype html><html><body><p>Footer</p></body></html>' },
          { name: 'Update ready', html: '<div class="pill">Update ready</div>', width: 420, height: 9000 }
        ]
      }, context)
      expect(result.isError).toBeUndefined()
      const documentId = designOpenDocumentId('thread_1', 'update ENTRY  redesign')
      const footerId = designOpenScreenId(documentId, 'Sidebar footer')
      expect(result.output).toMatchObject({
        ok: true,
        status: 'ready',
        designRequest: {
          version: 2,
          requestId: designOpenRequestId(context, documentId),
          status: 'ready',
          title: 'Update entry redesign',
          documentId,
          target: 'app',
          note: 'Pill moves next to the account row.',
          screens: [
            { artifactId: footerId, name: 'Sidebar footer', relativePath: `.kun-design/${documentId}/${footerId}/v1.html`, width: 390, height: 844 },
            { name: 'Update ready', width: 420, height: 4000 }
          ]
        }
      })
      expect(await readFile(join(workspace, `.kun-design/${documentId}/${footerId}/v1.html`), 'utf8')).toContain('<p>Footer</p>')
      const request = (result.output as { designRequest: { screens: { relativePath: string }[] } }).designRequest
      const wrapped = await readFile(join(workspace, request.screens[1].relativePath), 'utf8')
      expect(wrapped).toContain('<!doctype html>')
      expect(wrapped).toContain('<div class="pill">Update ready</div>')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('rewrites a screen in place when called again with the same title and name', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-open-'))
    try {
      const tool = createDesignOpenTool()
      const call = (html: string, turnId: string) => tool.execute(
        { title: 'Login', screens: [{ name: 'Sign in', html }] },
        codeContext({ workspace, turnId })
      )
      const first = (await call('<html><body>v1</body></html>', 'turn_1')).output as { designRequest: { screens: { relativePath: string }[]; requestId: string } }
      const second = (await call('<html><body>v2</body></html>', 'turn_2')).output as { designRequest: { screens: { relativePath: string }[]; requestId: string } }
      expect(second.designRequest.screens[0].relativePath).toBe(first.designRequest.screens[0].relativePath)
      expect(second.designRequest.requestId).not.toBe(first.designRequest.requestId)
      expect(await readFile(join(workspace, second.designRequest.screens[0].relativePath), 'utf8')).toContain('v2')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('keeps section labels and adds boards to the same document across calls', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-open-'))
    try {
      const tool = createDesignOpenTool()
      type Output = { designRequest: { documentId: string; screens: { name: string; section?: string }[] }; message: string }
      const first = (await tool.execute({
        title: 'Toast system',
        screens: [
          { name: 'Overview', html: '<p>o</p>', section: '  01 Flow  ' },
          { name: 'Plain', html: '<p>p</p>' }
        ]
      }, codeContext({ workspace }))).output as Output
      const second = (await tool.execute({
        title: 'Toast system',
        screens: [{ name: 'Dark', html: '<p>d</p>', section: '02 Themes' }]
      }, codeContext({ workspace, activeToolCallId: 'call_2' }))).output as Output
      expect(first.designRequest.screens).toMatchObject([{ name: 'Overview', section: '01 Flow' }, { name: 'Plain' }])
      expect(first.designRequest.screens[1]).not.toHaveProperty('section')
      expect(first.message).toContain('[01 Flow] Overview')
      expect(second.designRequest.documentId).toBe(first.designRequest.documentId)
      expect(second.designRequest.screens).toMatchObject([{ name: 'Dark', section: '02 Themes' }])
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('asks the agent to plan a multi-board set instead of one long page', () => {
    const description = createDesignOpenTool().description
    expect(description).toContain('plan the board set')
    expect(description).toContain('content-based breakpoints')
    expect(description).toContain('@container')
    expect(description).toContain('section')
    expect(description).toContain('call again with the same title')
  })

  it('rejects a missing title, empty screens, blank html and duplicate names', async () => {
    const tool = createDesignOpenTool()
    const screen = { name: 'A', html: '<p>a</p>' }
    expect((await tool.execute({ screens: [screen] }, codeContext())).isError).toBe(true)
    expect((await tool.execute({ title: 'X', screens: [] }, codeContext())).isError).toBe(true)
    expect((await tool.execute({ title: 'X', screens: [{ name: 'A', html: '  ' }] }, codeContext())).isError).toBe(true)
    expect((await tool.execute({ title: 'X', screens: [screen, { ...screen, name: ' a ' }] }, codeContext())).isError).toBe(true)
  })

  it('wraps fragments into a standalone document and keeps full documents', () => {
    expect(normalizeDesignScreenHtml('<main>Hi</main>')).toMatch(/^<!doctype html>[\s\S]*<main>Hi<\/main>[\s\S]*<\/html>\n$/)
    expect(normalizeDesignScreenHtml('<html lang="en"><body>x</body></html>')).toBe('<html lang="en"><body>x</body></html>\n')
  })

  it('derives a different request id per tool call', () => {
    const first = designOpenRequestId(codeContext(), 'doc')
    const second = designOpenRequestId(codeContext({ activeToolCallId: 'call_2' }), 'doc')
    expect(first).toMatch(/^design_[0-9a-f]{16}$/)
    expect(first).not.toBe(second)
  })

  it('rejects delegated write symlink escape from .kun-design', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'kun-design-open-scope-'))
    try {
      await mkdir(join(workspace, 'src'), { recursive: true })
      await symlink('src', join(workspace, '.kun-design'), 'dir')
      const result = await createDesignOpenTool().execute(
        { title: 'Escaped', screens: [{ name: 'Home', html: '<p>x</p>' }] },
        codeContext({ workspace, allowedReadPaths: ['.'], allowedWritePaths: ['.kun-design'] })
      )
      expect(result.isError).toBe(true)
      expect(String((result.output as { error: string }).error)).toContain('resolves outside')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
})
