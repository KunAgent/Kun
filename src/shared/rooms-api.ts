// Type-only aliases keep the desktop and HTTP contracts in sync without
// bundling runtime implementation code in the renderer.
export * from '../../kun/src/contracts/kun-avatar-catalog'
export * from '../../kun/src/contracts/kun-wardrobe'
export { KUN_AVATAR_PRESETS, KUN_AVATAR_CARD_SCENES, ROOM_BUILTIN_AVATAR_IDS } from '../../kun/src/contracts/kun-avatar-presets'
export type { KunAvatarPresetId } from '../../kun/src/contracts/kun-avatar-presets'
export type { RoomContentReference, RoomAvatarReference, RoomContentResult,
  RoomContentOpenTarget, RoomArtifactSourceTarget, RoomLinkPreview, RoomPreviewImage } from '../../kun/src/contracts/room-content'
export type { RoomPoll, RoomPollInvitation, RoomMessageReactions,
  RoomMessageInteractions } from '../../kun/src/contracts/room-interactions'
export type { RoomProposal, RoomProposalEntry, RoomProposalPayload,
  RoomProposalResultRef, ResolveRoomProposal } from '../../kun/src/contracts/room-proposals'
export type { DailyView, DailyItem, DailyPolicy, DailyEvent, DailyRule, DailyBlock } from '../../kun/src/contracts/kun-daily'
export type { RoomReminder, RoomReminderEntry, RoomPrivateReminder } from '../../kun/src/contracts/room-reminders'
export type { RoomReplyPage, RoomReplyPageInput } from '../../kun/src/contracts/room-replies'
export type { RoomNotificationPreference, RoomPreferenceDetail, RoomSearchQuery, RoomSearchHit,
  RoomSearchPage, RoomRepositoryChoice, RoomRunSummary, RoomRunSummaryQuery } from '../../kun/src/contracts/room-experience'
export type {
  RoomRunDetail, RoomRunAvailability, RoomRunContentPage, RoomRunItemsPage,
  RoomRunListPage, RoomMessageRunSource, RoomRunEvent, RoomRunStep, RoomRunSteps
} from '../../kun/src/contracts/room-run-query'
export type {
  Room,
  RoomMember,
  RoomRepository,
  RoomMessage,
  SendRoomMessage
} from '../../kun/src/contracts/rooms'
export type { RoomTask } from '../../kun/src/contracts/room-tasks'
export { ROOM_APP_CATALOG, isHiddenRoomGoogleApp } from '../../kun/src/contracts/room-app-catalog'
export { KUN_DEFAULT_AGENT_ID } from '../../kun/src/contracts/agent-identities'
export type {
  WorkbenchLink, WorkbenchLinkEntry, WorkbenchLinkKind, WorkbenchLinkStatus, WorkbenchWaitReason, WorkbenchRequest, WorkbenchResult,
  WorkbenchDirectory, ConfirmWorkbenchLink, SnoozeWorkbenchLink, WorkbenchExecution, WorkbenchSchedule
} from '../../kun/src/contracts/workbench-links'
export type { AgentWorkbenchPolicy, WorkbenchDefaultCodeRoute } from '../../kun/src/contracts/workbench-policy'
export type { WatchCandidate, WatchCommand, WatchDashboard, WatchDesign, WatchEntry, WatchTarget } from '../../kun/src/contracts/session-watch'
export type { ThreadWorkbenchOrigin } from '../../kun/src/contracts/thread-workbench-origin'
export type { RoomLatestMessage, RoomListEntry } from '../../kun/src/contracts/room-list'
export type {
  RoomDelivery,
  RoomReview
} from '../../kun/src/contracts/room-deliveries'
export type { CreateRoomRequest } from '../../kun/src/contracts/rooms-api'
export type { RoomPeerTopicSummary } from '../../kun/src/rooms/room-peer-types'
export type {
  RoomRule,
  RoomAgreementContext,
  RoomRecoveryInfo,
  RoomRequestOutcome,
  RoomIntegration,
  RoomCleanupPreview
} from '../../kun/src/contracts/rooms-product'

export type RoomThreadSource = {
  roomId: string
  taskId?: string
  memberId: string
  kind: 'coordination' | 'discussion' | 'execution' | 'review'
}

export const ROOM_ENDPOINTS = {
  list: '/v1/rooms',
  presets: '/v1/rooms/presets',
  attention: '/v1/rooms/attention',
  allEvents: '/v1/rooms/events',
  room: '/v1/rooms/{roomId}',
  messages: '/v1/rooms/{roomId}/messages',
  tasks: '/v1/rooms/{roomId}/tasks',
  task: '/v1/rooms/{roomId}/tasks/{taskId}',
  events: '/v1/rooms/{roomId}/events',
  rules: '/v1/rooms/{roomId}/rules',
  requests: '/v1/rooms/{roomId}/requests',
  search: '/v1/rooms/{roomId}/search',
  read: '/v1/rooms/{roomId}/read',
  recovery: '/v1/rooms/{roomId}/tasks/{taskId}/recovery',
  deliveries: '/v1/rooms/{roomId}/tasks/{taskId}/deliveries',
  integrations: '/v1/rooms/{roomId}/tasks/{taskId}/integrations',
  cleanup: '/v1/rooms/{roomId}/tasks/{taskId}/cleanup',
  appConnectionComplete: '/v1/rooms/{roomId}/app-connections/{messageId}/complete',
  appConnectionSkip: '/v1/rooms/{roomId}/app-connections/{messageId}/skip',
  sessionWatch: '/v1/rooms/{roomId}/session-watch',
  workbenchLinks: '/v1/rooms/{roomId}/workbench-links',
  workbenchLink: '/v1/rooms/{roomId}/workbench-links/{linkId}',
  workbenchWatch: '/v1/rooms/{roomId}/workbench-links/watch'
} as const

export const ROOM_TASK_ACTIONS = [
  'cancel',
  'retry',
  'accept',
  'apply',
  'review',
  'retry-review'
] as const
export type RoomTaskAction = (typeof ROOM_TASK_ACTIONS)[number]

export type { RoomRunRecord, RoomRunPhase, RoomRunStatus } from '../../kun/src/contracts/room-runs'

export type { AgentIdentity, AgentPage, AgentFeatures } from '../../kun/src/contracts/agent-identities'

export type { AgentHandoff } from '../../kun/src/contracts/agent-handoffs'

export type { OnboardingState, RoomUserProfileDetail } from '../../kun/src/contracts/room-onboarding'
export type { RoomSidebarEntry, RoomSidebarPage, RoomSidebarQuery, RoomSidebarWorkbenchTask } from '../../kun/src/contracts/room-sidebar'

export type { AgentModelBinding } from '../../kun/src/agents/agent-models'
export type AgentModelOptions = Awaited<ReturnType<typeof import('../../kun/src/agents/agent-models').agentModelOptions>>
export type AgentDirectActivity = Awaited<ReturnType<typeof import('../../kun/src/agents/agent-direct-service').directActivity>>

export type { RoomPermissionRequest, RoomExecutionPolicy } from '../../kun/src/contracts/room-permissions'
export type RoomPermissionState = Awaited<ReturnType<typeof import('../../kun/src/agents/agent-permissions').agentPermissions>>
