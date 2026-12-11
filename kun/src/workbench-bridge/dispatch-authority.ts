import { defaultAgentExecutionPolicy } from '../agents/agent-permission-snapshot.js'
import type { AgentIdentity } from '../contracts/agent-identities.js'
import type {
  ApprovalPolicy,
  ApprovalReviewer,
  KunToolPermissionSettings,
  SandboxMode
} from '../contracts/policy.js'
import type { Room } from '../contracts/rooms.js'
import type { ThreadRecord } from '../contracts/threads.js'
import type { Turn } from '../contracts/turns.js'
import type { WorkbenchBridge } from './bridge.js'

// Lower rank = stricter authority in Kun's runtime semantics (`never` disables
// tools / denies every approval, matching LocalToolHost and delegated-approval).
const approvalRank: Record<ApprovalPolicy, number> = {
  never: 0,
  always: 1,
  untrusted: 2,
  suggest: 3,
  'on-request': 3,
  auto: 4
}
const sandboxRank: Record<SandboxMode, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'external-sandbox': 1,
  'danger-full-access': 2
}

function isUnrestricted(policy: KunToolPermissionSettings): boolean {
  return policy.approvalPolicy === 'auto' && policy.sandboxMode === 'danger-full-access'
}

function narrowReviewer(
  inherited: KunToolPermissionSettings,
  livePolicy: KunToolPermissionSettings
): ApprovalReviewer {
  const inheritedUnrestricted = isUnrestricted(inherited)
  const liveUnrestricted = isUnrestricted(livePolicy)
  if (inheritedUnrestricted && !liveUnrestricted) return livePolicy.approvalReviewer
  if (liveUnrestricted && !inheritedUnrestricted) return inherited.approvalReviewer
  return inherited.approvalReviewer === 'user' || livePolicy.approvalReviewer === 'user'
    ? 'user'
    : 'agent'
}

/** Preserve the exact accepted policy, including restrictive legacy combinations. */
export function sourceDispatchAuthority(thread: ThreadRecord, turn: Turn): KunToolPermissionSettings {
  return { approvalPolicy: turn.approvalPolicy ?? thread.approvalPolicy,
    sandboxMode: turn.sandboxMode ?? thread.sandboxMode,
    approvalReviewer: turn.approvalReviewer ?? thread.approvalReviewer ?? 'user' }
}

/** Live room/profile limits can narrow an accepted source but can never widen it. */
export async function effectiveDispatchAuthority(bridge: WorkbenchBridge, roomId: string, memberId: string,
  inherited: KunToolPermissionSettings): Promise<KunToolPermissionSettings> {
  const room = (await bridge.store.get<Room>('room', roomId))?.value
  const member = room?.members.find((entry) => entry.id === memberId)
  const agent = member?.participantAgentId
    ? (await bridge.store.get<AgentIdentity>('agent_identity', member.participantAgentId))?.value : undefined
  if (!room || room.archivedAt || !member?.enabled || member.removedAt || !agent || agent.archivedAt) {
    throw new Error('The source Agent conversation is no longer available')
  }
  const readOnly = member.presetSnapshot?.toolPolicy === 'readOnly' ||
    bridge.deps.profiles()[member.presetId]?.toolPolicy === 'readOnly'
  const live = room.privateExecutionPolicy ?? defaultAgentExecutionPolicy()
  const directoryLimited = agent.allowedRepositoryRoots !== undefined
  const livePolicy = directoryLimited ? defaultAgentExecutionPolicy() : live
  const authority: KunToolPermissionSettings = {
    approvalPolicy: approvalRank[inherited.approvalPolicy] <= approvalRank[livePolicy.approvalPolicy]
      ? inherited.approvalPolicy
      : livePolicy.approvalPolicy,
    sandboxMode: sandboxRank[inherited.sandboxMode] <= sandboxRank[livePolicy.sandboxMode]
      ? inherited.sandboxMode
      : livePolicy.sandboxMode,
    approvalReviewer: narrowReviewer(inherited, livePolicy)
  }
  if (readOnly) authority.sandboxMode = 'read-only'
  return authority
}
