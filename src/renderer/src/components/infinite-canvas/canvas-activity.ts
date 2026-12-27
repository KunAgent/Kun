import { parseBackgroundShellCompletionNotice } from '@shared/background-shell-notice'
import { parseBackgroundSubagentCompletionNotice } from '@shared/background-subagent-notice'
import { canvasExcerpt } from '@shared/canvas-redaction'
import { parsePatch } from 'diff'
import { readToolPresentation } from '../../agent/tool-presentation'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { conversationFileChanges } from '../../lib/conversation-file-changes'
import {
  isBackgroundNoticeBlock, isBackgroundShellNoticeBlock, isBackgroundSubagentNoticeBlock, isWorkerUpdateNoticeBlock
} from '../chat/message-timeline-turns'
import { isLivePendingUserInput } from '../chat/user-input-panel-logic'
import { rootKey } from './canvas-model'
import { toolReceipt } from './canvas-receipts'
import { safeFile } from './canvas-storage'

export function pendingRequests(blocks: ChatBlock[], turnId?: string) {
  return blocks.filter(block =>
    ((block.kind === 'approval' && block.status === 'pending') || (block.kind === 'user_input' && isLivePendingUserInput(block))) &&
    (!turnId || !block.turnId || block.turnId === turnId))
}

// Notices can also arrive as legacy text, or as an incomplete control envelope.
// Never use the body, label, output preview or worker report as a notification.
export function internalText(text: string): boolean {
  return /<(?:\/?kun_|\/?background_(?:shell|subagent)|\/?graph_runtime|\/?subagent_resume|\/?design_continuation|\/?think\b)/i.test(text)
}

export function noticeBlock(block: ChatBlock): boolean {
  return block.kind === 'user' && (isBackgroundNoticeBlock(block) || block.meta?.messageSource === 'subagent_resume' || internalText(block.text))
}

export function noticeSummary(block: ChatBlock, zh: boolean): string {
  if (block.kind === 'user') {
    if (isBackgroundShellNoticeBlock(block)) {
      const exit = parseBackgroundShellCompletionNotice(block.text)?.exitCode
      const label = zh ? '后台命令' : 'Background command'
      return Number.isSafeInteger(exit) ? `${label} · ${zh ? '退出码' : 'Exit'} ${exit}` : label
    }
    if (isBackgroundSubagentNoticeBlock(block)) {
      const status = parseBackgroundSubagentCompletionNotice(block.text)?.status
      const label = zh ? '子任务' : 'Subtask'
      return !status ? label : `${label} · ${status === 'completed' ? (zh ? '已完成' : 'Completed') : (zh ? '失败' : 'Failed')}`
    }
    if (isWorkerUpdateNoticeBlock(block)) return zh ? '团队进展更新' : 'Team progress update'
  }
  return zh ? '后台任务更新' : 'Background task update'
}

// Redact before truncating, including transport identifiers not covered by the
// general secret filter. Don't surface serialized tool payloads as explanations.
export function activityText(text: string): string {
  if (!text || internalText(text)) return ''
  return canvasExcerpt(text)
    .replace(/(?:session[_-]?id|node[_-]?ref|request[_-]?id|call[_-]?id|private[_ -]?key|credentials?|raw[_-]?input|stdout|stderr|output_preview|access[_-]?key|authorization|cookie|bearer)["']?\s*[:=：]\s*[^\r\n]*/gi, '<redacted>')
    .replace(/--(?:password|passphrase|token|secret|api[-_]?key)\s+[^\r\n]*/gi, '<redacted>')
}

export function failureReason(raw?: string): string | undefined {
  if (typeof raw !== 'string' || raw.length > 500 || /[{}[\]\r\n]|(?:command|arguments|headers|payload|output|input|env|node|ref)["']?\s*[:=：]/i.test(raw)) return
  return activityText(raw).slice(0, 200) || undefined
}

function browserTool(block: ToolBlock) {
  return block.meta?.toolName === 'browser_use' || block.summary === 'browser_use'
}

export function activityReceipt(block: ToolBlock, zh: boolean): string {
  if (browserTool(block)) return toolReceipt(block, zh)
  const name = block.meta?.toolName
  // A shell summary can be the full command. Prefer the canonical tool name,
  // never a command, child title, or unstructured tool result.
  const generic = block.toolKind || (zh ? '工具' : 'Tool')
  const title = typeof name === 'string' && /^[\w.:-]{1,80}$/.test(name) && activityText(name) === name ? name
    : block.toolKind || name || block.meta?.child || block.meta?.externalSubagent ? generic
    : /^[\p{L}\d _.-]{1,100}$/u.test(block.summary || '') ? activityText(block.summary) : generic
  return toolReceipt({ ...block, summary: title || (zh ? '工具' : 'Tool') }, zh)
}

const ansiColor = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

// Only a structured terminal result is a log. In particular a merged tool's
// detail may still contain its original arguments. Never fall back to it.
function terminalPreview(block: ToolBlock, presentation: ReturnType<typeof readToolPresentation>) {
  if (presentation.kind !== 'execute' || block.meta?.sourceItemKind === 'tool_call' ||
    block.meta?.toolCallSuppressed || presentation.source === 'legacy') return
  const terminals = presentation.terminals
  if (!terminals?.length) return
  const text = terminals.map(item => item.output).join('\n')
    .replace(ansiColor, '').replace(/\r\n?/g, '\n')
  // Skip transport dumps, incomplete credential assignments, key material
  // and escape sequences instead of rendering a partial or misleading log.
  if (!text.trim() || internalText(text) || /(?![\n\t])\p{Cc}|PRIVATE KEY-----|^\s*[{[]\s*"/imu.test(text) ||
    /(?:password|token|secret|authorization|cookie|api[_-]?key|credentials?|密码|密钥)["']?\s*[:=：][ \t]*[[{`"']?[ \t]*$/im.test(text)) return
  const clean = activityText(text).trimEnd()
  if (!clean) return
  const truncated = presentation.truncated || terminals.some(t => t.truncated) || clean.length > 8000
  return clean.slice(0, 8000) + (truncated ? '\n…' : '')
}

export type ExecutionInfo = { receipt: string; metrics?: string; reason?: string; output?: string }
export function executionInfo(block: ToolBlock, zh: boolean): ExecutionInfo {
  const receipt = activityReceipt(block, zh)
  if (browserTool(block) || block.meta?.child || block.meta?.externalSubagent) return { receipt }
  const p = readToolPresentation(block.summary ? block : { ...block, summary: '' })
  const exit = [block.meta?.exit_code, block.meta?.exitCode, p.terminals?.[0]?.exitCode].find(Number.isSafeInteger)
  const ms = [p.durationMs, block.meta?.duration_ms].find(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  const metrics = [typeof exit === 'number' && `${zh ? '退出码' : 'Exit'} ${exit}`, typeof ms === 'number' && `${Math.round(ms)} ms`]
    .filter(Boolean).join(' · ')
  const reason = block.status === 'error' && p.state === 'canceled' ? (zh ? '已取消' : 'Canceled')
    : block.status === 'error' && p.kind !== 'mcp' ? failureReason(p.error) : undefined
  return { receipt, metrics, reason, output: terminalPreview(block, p) }
}

export function localFile(raw: string, root: string): string | undefined {
  const base = `${rootKey(root).replace(/\/$/, '')}/`
  const normalized = raw.replace(/\\/g, '/')
  const path = normalized.startsWith(base) ? normalized.slice(base.length) : normalized
  if (!safeFile(path) || path !== path.trim() || path.length > 512 || /[:\r\n\t?#]/.test(path) || activityText(path) !== path ||
    /(?:^|\/)(?:\.env(?:\.|$)|\.git\/|\.ssh\/|\.aws\/|\.npmrc|\.netrc|id_(?:rsa|ed25519)|credentials|secrets?)|\.(?:pem|key|p12|pfx)$/i.test(path)) return
  return path
}

// A legacy detail can contain a patch embedded in arbitrary stdout. Only show
// unified hunks, never headers, preamble, command output or a different file.
function safeDiff(patch: string, path: string, root: string): string | undefined {
  if (patch.length > 128_000 || internalText(patch) || /PRIVATE KEY-----|\0/.test(patch) ||
    /(?:password|token|secret|authorization|cookie|api[_-]?key|credentials?)["']?\s*[:=][ \t]*[[{`"']?[ \t]*$/im.test(patch)) return
  const lines: string[] = []
  try {
    for (const section of parsePatch(patch)) {
      for (const name of [section.oldFileName, section.newFileName]) {
        if (!name || name === '/dev/null') continue
        if (localFile(name, root) !== path && localFile(name.replace(/^[ab]\//, ''), root) !== path) return
      }
      for (const hunk of section.hunks) {
        lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`)
        for (const line of hunk.lines) if (/^[+ -]/.test(line)) lines.push(line)
      }
    }
  } catch { return } // Malformed or incomplete: keep the file row only.
  if (!lines.some(line => /^[+-]/.test(line))) return
  const text = activityText(lines.join('\n'))
  return text.length > 12000 ? `${text.slice(0, 12000)}\n…` : text
}

export function activityFiles(blocks: ChatBlock[], root: string) {
  const evidence = blocks.filter(block => {
    if (block.kind === 'user') return !noticeBlock(block) && !!block.meta?.turnChangedPaths
    return block.kind === 'tool' && block.status === 'success' && !browserTool(block) && !block.meta?.toolCallSuppressed &&
      !block.meta?.child && !block.meta?.externalSubagent && block.meta?.sourceItemKind !== 'tool_call'
  })
  // Do not pass root to the display helper: it shortens paths case-insensitively.
  const files = new Map<string, string | undefined>()
  const normalized = evidence.map(block => block.kind === 'tool' && !block.summary ? { ...block, summary: '' } : block)
  for (const row of conversationFileChanges(normalized)) {
    const path = row.filePath && localFile(row.filePath, root)
    if (!path) continue
    const patch = row.detail ? safeDiff(row.detail, path, root) : undefined
    const previous = files.get(path)
    files.set(path, previous && patch ? `${previous}\n${patch}` : previous || patch)
  }
  return [...files].map(([path, patch]) => ({ path, patch }))
}
