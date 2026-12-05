import type { ReactElement } from 'react'
import type { ToolBlock } from '../agent/types'
import { canvasBoardFromBlock, genUiRefFromBlock, mcpAppFromBlock } from './app-surface-tool-meta'
import { GenUiCard } from './gen-ui/GenUiCard'
import { McpAppCard } from './mcp-apps/McpAppCard'

/**
 * Interactive pages produced by a turn: Gen UI widgets (`render_widget`) and
 * MCP App pages of tools that declared a `ui://` resource. Rendered after the
 * assistant's conclusion, like other conversation visualizations.
 */
export function AppSurfaceBlocks({
  threadId,
  blocks
}: {
  threadId: string | null | undefined
  blocks: readonly ToolBlock[]
}): ReactElement | null {
  if (!threadId || blocks.length === 0) return null
  const cards = new Map<string, ReactElement>()
  const canvasTitles = new Map<string, string>()

  for (const block of blocks) {
    const blockKey = `tool:${block.id}`
    const widget = genUiRefFromBlock(block)
    if (widget) {
      cards.set(blockKey, <GenUiCard key={blockKey} threadId={threadId} widget={widget} />)
      continue
    }

    const app = mcpAppFromBlock(block)
    if (!app) continue
    const board = canvasBoardFromBlock(block, app)
    const key = board ? `canvas:${board.boardId}` : blockKey
    if (board) {
      if (board.title) canvasTitles.set(board.boardId, board.title)
      // Keep the newest call for each board, in call order for fullscreen auto-open.
      cards.delete(key)
    }
    cards.set(key, (
      <McpAppCard
        key={key}
        threadId={threadId}
        block={block}
        canvasBoard={board && { title: canvasTitles.get(board.boardId) }}
      />
    ))
  }

  return <>{Array.from(cards.values())}</>
}
