import type { WorkbenchLinkStatus } from '@shared/rooms-api'

export type HandoffGroup = 'needs' | 'running' | 'planned'

const GROUP: Partial<Record<WorkbenchLinkStatus, HandoffGroup>> = {
  awaiting_confirmation: 'needs', needs_attention: 'needs', plan_ready: 'needs', recovery_required: 'needs', missed: 'needs',
  queued: 'running', running: 'running', waiting: 'running',
  scheduled: 'planned', active: 'planned', paused: 'planned'
}
const ORDER: readonly HandoffGroup[] = ['needs', 'running', 'planned']

/** Every unsettled status: what the user handed off and has not got back yet. */
export const HANDOFF_STATUSES = Object.keys(GROUP) as WorkbenchLinkStatus[]

type HandoffLike = { status: string; snoozedUntil?: string }

/** A snoozed decision stays listed but stops asking for the user until it is due again. */
export function handoffGroup(item: HandoffLike, now = Date.now()): HandoffGroup | undefined {
  const group = GROUP[item.status as WorkbenchLinkStatus]
  return group === 'needs' && item.snoozedUntil && Date.parse(item.snoozedUntil) > now ? 'planned' : group
}

export function groupHandoffs<T extends HandoffLike>(items: readonly T[], now = Date.now()): {
  items: T[]; counts: Record<HandoffGroup, number>; confirmOnly: boolean
} {
  const counts: Record<HandoffGroup, number> = { needs: 0, running: 0, planned: 0 }
  const listed = items.flatMap((item) => {
    const group = handoffGroup(item, now)
    if (!group) return []
    counts[group] += 1
    return [{ item, group }]
  })
  return {
    items: listed.sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group)).map((entry) => entry.item),
    counts,
    confirmOnly: counts.needs > 0 &&
      listed.every(({ item, group }) => group !== 'needs' || item.status === 'awaiting_confirmation')
  }
}

/** Running and finished work reads as one line; anything that waits on the user keeps its full card. */
export const isWorkbenchReceipt = (link: { status: WorkbenchLinkStatus }): boolean =>
  link.status === 'completed' || link.status === 'running' || link.status === 'queued'

/**
 * The opening of a result as plain words. An outcome may start with a progress
 * line, so the following lines stay in and the row clamps them.
 */
export function workbenchConclusion(result: string): string {
  const plain = result.replace(/```[\s\S]*?(?:```|$)/g, '').split('\n').map((value) => value.trim())
    .filter((value) => value && !/^(#{1,6}\s|[-*_]{3,}$|\|)/.test(value))
    .map((value) => value.replace(/^(?:[-*+]|\d+[.)]|>)\s+/, ''))
    .join(' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`)/g, '').trim()
  return plain.length > 240 ? plain.slice(0, 239).trimEnd() + '…' : plain
}

/** Drop shell setup so the command that actually ran is what the row shows. */
export function readableCommand(command: string): string {
  let value = command.trim()
  for (;;) {
    const next = value.replace(/^(?:export|cd)\s+[^;&\n]+(?:;|&&|\n)\s*/, '')
      .replace(/^[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s;&]*)(?:\s*(?:;|&&))?\s+/, '')
    if (!next || next === value) return value.split('\n')[0]
    value = next
  }
}
