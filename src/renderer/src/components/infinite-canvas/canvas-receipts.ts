import { canvasExcerpt } from '@shared/canvas-redaction'
import type { ToolBlock } from '../../agent/types'

// A selectable receipt is not a copy of tool arguments, shell output, or the
// browser transport. Never print node refs or session IDs, even on errors.
export function toolReceipt(block: ToolBlock, zh: boolean): string {
  const title = canvasExcerpt(block.summary || String(block.meta?.toolName ?? block.toolKind ?? 'Tool')).slice(0, 240)
  const phase = block.status === 'error' ? (zh ? '未成功' : 'Failed')
    : block.status === 'running' ? (zh ? '执行中' : 'Running') : (zh ? '已完成' : 'Completed')
  const generic = `${title} · ${phase}`
  if (block.meta?.toolName !== 'browser_use' && block.summary !== 'browser_use') return generic
  const browser = zh ? '浏览器' : 'Browser'
  if (block.status === 'running') return `${browser} · ${phase}`
  try {
    const result = JSON.parse(block.detail ?? '')
    switch (result?.code) {
      case 'snapshot': {
        if (!result.ok || !Array.isArray(result.snapshot?.nodes)) break
        // The history intentionally omits browser nodes, including status text.
        // Show the projected count; never rehydrate the hidden page content.
        const count = Number.isSafeInteger(result.snapshot_nodes_omitted)
          ? result.snapshot_nodes_omitted : result.snapshot.nodes.length
        return zh ? `浏览器 · 已读取 ${count} 项` : `Browser · Read ${count} items`
      }
      case 'dispatched': return zh ? '浏览器 · 操作已派发，需复验' : 'Browser · Action dispatched, verify on page'
      case 'target_changed': return zh ? '浏览器 · 目标已变化，未操作' : 'Browser · Target changed, not executed'
      case 'target_expired': return zh ? '浏览器 · 本轮授权已失效' : 'Browser · Access expired'
      case 'action_denied': return zh ? '浏览器 · 操作未获批准' : 'Browser · Action not approved'
      case 'result_unknown': return zh ? '浏览器 · 结果未知，请先核对页面' : 'Browser · Outcome unknown, check the page first'
    }
  } catch { /* Non-structured and legacy results keep their status only. */ }
  return `${browser} · ${phase}`
}
