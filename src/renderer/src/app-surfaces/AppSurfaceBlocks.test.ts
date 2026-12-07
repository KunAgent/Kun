import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolBlock } from '../agent/types'
import i18n from '../i18n'
import { AppSurfaceBlocks } from './AppSurfaceBlocks'
import { useAppSurfaceStore } from './app-surface-store'
import { applyAppSurfaceToolMeta } from './app-surface-tool-meta'

vi.mock('./gen-ui/GenUiCard', () => ({ GenUiCard: () => null }))
vi.mock('./mcp-apps/McpAppSurface', () => ({ McpAppSurface: () => null }))

function delivery(id: string, toolName: string, receipt: unknown, options: {
  args?: Record<string, unknown>
  serverId?: string
  createdAt?: string
} = {}): ToolBlock {
  const meta: Record<string, unknown> = {}
  const serverId = options.serverId ?? 'kun_canvas'
  const name = `mcp_${serverId}_${toolName}`
  applyAppSurfaceToolMeta(meta, { kind: 'tool_call', toolName: name, arguments: options.args })
  applyAppSurfaceToolMeta(meta, {
    kind: 'tool_result',
    toolName: name,
    output: { result: { structuredContent: receipt } },
    meta: { mcpApp: { serverId, toolName, resourceUri: 'ui://kun-canvas/index.html', surface: 'canvas' } }
  })
  return { kind: 'tool', id, summary: id, status: 'success', meta, createdAt: options.createdAt }
}

const surface = (...blocks: ToolBlock[]) => createElement(AppSurfaceBlocks, { threadId: 'test-thread', blocks })

let renderer: ReactTestRenderer | undefined
beforeEach(async () => {
  useAppSurfaceStore.setState(useAppSurfaceStore.getInitialState())
  await i18n.changeLanguage('zh')
})
afterEach(async () => {
  if (renderer) await act(() => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
})

describe('conversation canvas cards', () => {
  it('renders one titled card per board, not per tool call or title', () => {
    const html = renderToStaticMarkup(surface(
      delivery('create', 'canvas_create', { boardId: 'cb_1', title: '共享标题' }, { args: { title: 'Requested title' } }),
      delivery('other', 'canvas_open', { boardId: 'cb_2', title: '共享标题' }),
      delivery('open', 'canvas_open', { boardId: 'cb_1' })
    ))
    expect(html.match(/<button/g)).toHaveLength(2)
    expect(html.match(/>共享标题<\/span>/g)).toHaveLength(2)
    expect(html.match(/>可编辑画板<\/span>/g)).toHaveLength(2)
    expect(html.match(/>打开画板<\/span>/g)).toHaveLength(2)
    expect(html).toContain('lucide-arrow-right')
    expect(html).not.toMatch(/lucide-panel-right-open|Requested title|kun_canvas|canvas_create|canvas_open/)
  })

  it('retains generic entries without a board receipt or from other MCP servers', () => {
    const html = renderToStaticMarkup(surface(
      delivery('legacy', 'canvas_open', { boardId: '../cb_1' }, { args: { boardId: 'cb_1' } }),
      delivery('untitled', 'canvas_open', { boardId: 'cb_1' }),
      delivery('external', 'canvas_open', { boardId: 'cb_1', title: 'Not our board' }, { serverId: 'external' })
    ))
    expect(html.match(/<button/g)).toHaveLength(3)
    expect(html).toContain('kun_canvas · canvas_open')
    expect(html).toContain('external · canvas_open')
    expect(html).toContain('未命名画板')
    expect(html).not.toContain('Not our board')
  })

  it('reopens the intended board with its newest tool result', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    await act(() => {
      renderer = create(surface(
        delivery('create', 'canvas_create', { boardId: 'cb_1', title: 'Draft', revision: 1 }),
        delivery('apply', 'canvas_apply', { boardId: 'cb_1', title: 'Final', revision: 2 })
      ))
    })
    expect(useAppSurfaceStore.getState().panel).toBeNull()
    const [button] = renderer!.root.findAllByType('button')
    await act(() => button.props.onClick())
    expect(useAppSurfaceStore.getState().panel).toMatchObject({
      threadId: 'test-thread', key: 'mcp-app:test-thread:apply', kind: 'mcp-app',
      toolCall: { toolName: 'canvas_apply', result: { structuredContent: { boardId: 'cb_1', revision: 2 } } }
    })
  })

  it('auto-opens only the latest fresh delivery for a repeated board', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const createdAt = new Date().toISOString()
    const createBlock = delivery('create', 'canvas_create', { boardId: 'cb_1', revision: 1 }, { createdAt })
    const openBlock = delivery('open', 'canvas_open', { boardId: 'cb_1', revision: 2 }, { createdAt })
    await act(() => { renderer = create(surface(createBlock, openBlock)) })
    expect(useAppSurfaceStore.getState().openSeq).toBe(1)
    expect(useAppSurfaceStore.getState().panel?.key).toBe('mcp-app:test-thread:open')
    await act(() => { renderer!.update(surface(createBlock, openBlock)) })
    expect(useAppSurfaceStore.getState().openSeq).toBe(1)
  })
})
