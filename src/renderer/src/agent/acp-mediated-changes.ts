import { acpDiffDigestFromDiffs } from '@shared/tool-presentation'
import type { ChatBlock } from './types'

/** Hide a host write echo only when a native tool reports the exact same diff. */
export function dedupeAcpMediatedChanges(blocks: ChatBlock[]): ChatBlock[] {
  const native = new Set(blocks.flatMap((block) => {
    if (block.kind !== 'tool' || block.status !== 'success' || block.meta?.acpKind === 'fs.write') return []
    const key = diffKey(block)
    return key ? [key] : []
  }))
  return blocks.filter((block) => {
    if (block.kind !== 'tool' || block.meta?.acpKind !== 'fs.write' || block.status !== 'success') return true
    const key = diffKey(block)
    return !key || !native.has(key)
  })
}

function diffKey(block: Extract<ChatBlock, { kind: 'tool' }>): string | undefined {
  const explicit = typeof block.meta?.acpDiffDigest === 'string' && block.meta.acpDiffDigest.length > 0
    ? block.meta.acpDiffDigest
    : undefined
  const digest = explicit ?? (
    Array.isArray(block.meta?.acpDiffs)
      ? acpDiffDigestFromDiffs(block.meta.acpDiffs, block.meta?.acpTruncated === true)
      : undefined
  )
  return digest ? `${block.turnId ?? ''}\u0000${digest}` : undefined
}
