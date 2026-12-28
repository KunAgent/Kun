import type { ReactElement } from 'react'
import type { ChatBlock } from '../../agent/types'
import { externalSubagentSourceForThread, readExternalSubagentMeta } from '../../agent/external-subagent'
import { useChatStore } from '../../store/chat-store'
import { AgentIcon } from '../agent-icon'
import { ultraActionKey } from '../chat/message-timeline-tool-action'
import { parseDelegateDetail, readChildMeta } from '../chat/subagent-call-card-support'
import { SubagentRoleTile } from './SubagentRoleTile'

type Identity = { profileId?: string; ultra?: ReturnType<typeof ultraActionKey>; source?: string }

// Activity rows identify the child but do not carry its role. Share one lookup across
// the sidebar, tray and collaboration list; never fetch a transcript for an avatar.
const byTranscript = new WeakMap<ChatBlock[], Map<string, Identity>>()
function identities(blocks: ChatBlock[]): Map<string, Identity> {
  const cached = byTranscript.get(blocks)
  if (cached) return cached
  const entries = new Map<string, Identity>()
  for (const block of blocks) {
    if (block.kind !== 'tool') continue
    const meta = block.meta
    if (!meta?.child && !meta?.externalSubagent && meta?.toolName !== 'delegate_task') continue
    const external = readExternalSubagentMeta(meta)
    const child = readChildMeta(block)
    const detail = !external && (!child.childId || !child.childProfile) ? parseDelegateDetail(block.detail) : undefined
    const id = external ? external.childThreadId : child.childId ?? detail?.childId
    if (!id) continue
    const prev = entries.get(id)
    entries.set(id, {
      profileId: child.childProfile ?? detail?.profile ?? prev?.profileId,
      ultra: ultraActionKey(block) ?? prev?.ultra,
      source: external?.source ?? prev?.source
    })
  }
  byTranscript.set(blocks, entries)
  return entries
}

export function SubagentActivityAvatar({ unitId, threadId, size }: {
  unitId: string
  threadId: string
  size: number
}): ReactElement {
  const identity = useChatStore((s) => {
    const index = identities(s.blocks)
    return index.get(threadId) ?? index.get(unitId)
  })
  const source = identity?.source ?? externalSubagentSourceForThread(threadId)
  return (
    <SubagentRoleTile profileId={identity?.profileId} ultra={identity?.ultra} size={size} neutral={Boolean(source)}>
      {source ? <AgentIcon harnessId={source} size={Math.round(size * 0.7)} /> : null}
    </SubagentRoleTile>
  )
}
