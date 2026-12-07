export const KUN_AGENT_DISPATCH_INTENTS_TEMPLATE = '/v1/agent-dispatch-intents'
export const KUN_AGENT_DISPATCH_INTENT_TEMPLATE = '/v1/agent-dispatch-intents/{intentId}'
export const KUN_AGENT_DISPATCH_ACTION_TEMPLATE = '/v1/agent-dispatch-intents/{intentId}/actions'
export const KUN_TASK_SUGGESTIONS_TEMPLATE = '/v1/task-suggestions'
export const KUN_TASK_SUGGESTION_TEMPLATE = '/v1/task-suggestions/{intentId}'
export const KUN_TASK_SUGGESTION_ACTION_TEMPLATE = '/v1/task-suggestions/{intentId}/actions'
export const KUN_AGENT_ROSTER_TEMPLATE = '/v1/agent-roster'

/**
 * Kun HTTP endpoint path templates. The renderer and the main
 * process IPC allow-list both derive their paths from this table, so
 * adding a new endpoint is a one-file change.
 *
 * `*TEMPLATE` constants carry the `{id}` / `{turn}` placeholders
 * literally. `*PATH(...)` builders perform the URL encoding and
 * return a concrete path for runtime use.
 */

export const KUN_HEALTH_PATH = '/health'
export const KUN_HEALTH_TEMPLATE = '/health'

export const KUN_RUNTIME_INFO_PATH = '/v1/runtime/info'
export const KUN_RUNTIME_INFO_TEMPLATE = '/v1/runtime/info'

export const KUN_RUNTIME_TOOLS_PATH = '/v1/runtime/tools'
export const KUN_RUNTIME_TOOLS_TEMPLATE = '/v1/runtime/tools'
export const KUN_THREAD_GUARDIAN_PATH = '/v1/runtime/thread-guardian'
export const KUN_THREAD_GUARDIAN_TEMPLATE = '/v1/runtime/thread-guardian'

export const KUN_MODEL_CONNECTIONS_PATH = '/v1/model-connections'
export const KUN_PROVIDER_CONFIG_TEMPLATE = '/v1/provider-config'
export const KUN_PROVIDER_CONFIG_PREVIEW_TEMPLATE = '/v1/provider-config/transactions/preview'
export const KUN_PROVIDER_CONFIG_COMMIT_TEMPLATE = '/v1/provider-config/transactions/commit'
export const KUN_PROVIDER_CONFIG_EXPORT_TEMPLATE = '/v1/provider-config/export'
export const KUN_PROVIDER_CONFIG_IMPORT_TEMPLATE = '/v1/provider-config/import/preview'
export const KUN_PROVIDER_IMPORT_COMMIT_TEMPLATE = '/v1/provider-config/import/commit'
export const KUN_PROVIDER_BACKUP_TEMPLATE = '/v1/provider-config/backup'
export const KUN_PROVIDER_BACKUP_PREVIEW_TEMPLATE = '/v1/provider-config/backup/preview'
export const KUN_PROVIDER_RECOVERY_PREVIEW_TEMPLATE = '/v1/provider-config/recovery/preview'
export const KUN_PROVIDER_RECOVERY_EXPORT_TEMPLATE = '/v1/provider-config/recovery/export'
export const KUN_PROVIDER_ROUTE_PREVIEW_TEMPLATE = '/v1/provider-config/routes/preview'
export const KUN_MODEL_CONNECTIONS_TEMPLATE = '/v1/model-connections'
export const KUN_MODEL_CONNECTION_EVENTS_TEMPLATE = '/v1/model-connections/events'
export const KUN_MODEL_CONNECTION_CONNECT_TEMPLATE = '/v1/model-connections/connect'
export const KUN_MODEL_CONNECTION_SELECT_TEMPLATE = '/v1/model-connections/select'
export const KUN_MODEL_CONNECTION_OAUTH_START_TEMPLATE = '/v1/model-connections/oauth/start'
export const KUN_MODEL_CONNECTION_OAUTH_TEMPLATE = '/v1/model-connections/oauth/{id}'
export const KUN_MODEL_CONNECTION_OAUTH_SUBMIT_TEMPLATE =
  '/v1/model-connections/oauth/{id}/submit'
export const KUN_MODEL_CONNECTION_CLAUDE_SDK_TEMPLATE =
  '/v1/model-connections/claude/sdk'
export const KUN_MODEL_CONNECTION_CLAUDE_SDK_INSTALL_TEMPLATE =
  '/v1/model-connections/claude/sdk/install'
export const KUN_MODEL_CONNECTION_PROVIDER_TEMPLATE = '/v1/model-connections/{id}'
export const KUN_MODEL_CONNECTION_CREDENTIAL_TEMPLATE =
  '/v1/model-connections/{id}/credential'
export const KUN_MODEL_CONNECTION_CREDENTIAL_FENCE_TEMPLATE =
  '/v1/model-connections/{id}/credential/fence'
export const KUN_MODEL_CONNECTION_CREDENTIAL_COMMIT_TEMPLATE =
  '/v1/model-connections/{id}/credential/commit'
export const KUN_MODEL_CONNECTION_PROBE_TEMPLATE = '/v1/model-connections/{id}/probe'

export const KUN_MODEL_ROUTES_PATH = '/v1/model-routes'
export const KUN_MODEL_ROUTES_TEMPLATE = '/v1/model-routes'
export const KUN_GATEWAY_CREDENTIAL_STATUS_TEMPLATE = '/v1/model-gateway/credential/status'
export const KUN_GATEWAY_CREDENTIAL_ENSURE_TEMPLATE = '/v1/model-gateway/credential/ensure'
export const KUN_GATEWAY_CREDENTIAL_ROTATE_TEMPLATE = '/v1/model-gateway/credential/rotate'
export const KUN_GATEWAY_CREDENTIAL_REVOKE_TEMPLATE = '/v1/model-gateway/credential'
export const KUN_GATEWAY_CREDENTIAL_REVEAL_TEMPLATE = '/v1/model-gateway/credential/reveal'
export const KUN_MODEL_ROUTE_TEST_TEMPLATE = '/v1/model-routes/{id}/test'
export const KUN_MODEL_ROUTE_RETRY_TEMPLATE = '/v1/model-routes/{id}/retry'
export function kunModelRouteTestPath(poolId: string): string {
  return `/v1/model-routes/${encodeURIComponent(poolId)}/test`
}

export const KUN_SUPPLY_CHAIN_AUDIT_PATH = '/v1/supply-chain/audit'
export const KUN_SUPPLY_CHAIN_AUDIT_TEMPLATE = '/v1/supply-chain/audit'
export const KUN_SUPPLY_CHAIN_UPDATE_CHECK_PATH = '/v1/supply-chain/update-check'
export const KUN_SUPPLY_CHAIN_UPDATE_CHECK_TEMPLATE = '/v1/supply-chain/update-check'

export const KUN_APP_CATALOG_TEMPLATE = '/v1/apps/catalog'
export const KUN_APP_CONNECTIONS_TEMPLATE = '/v1/apps/connections'
export const KUN_APP_CONNECTION_TEMPLATE = '/v1/apps/connections/{id}'
export const KUN_APP_CONNECTION_CONNECT_TEMPLATE = '/v1/apps/connections/{id}/connect'
export const KUN_APP_CONNECTION_CHECK_TEMPLATE = '/v1/apps/connections/{id}/check'
export const KUN_APP_CONNECTION_CREDENTIAL_TEMPLATE = '/v1/apps/connections/{id}/credential'
export const KUN_APP_CONNECTION_ATTEMPT_TEMPLATE = '/v1/apps/connections/{id}/attempts/{attemptId}'
export const KUN_MCP_OAUTH_PATH = '/v1/mcp/oauth'
export const KUN_MCP_OAUTH_TEMPLATE = '/v1/mcp/oauth'
export const KUN_MCP_OAUTH_SERVER_TEMPLATE = '/v1/mcp/oauth/{id}'
export const KUN_MCP_CONFIG_TEMPLATE = '/v1/mcp/config'
export const KUN_MCP_REMOTE_APP_TEMPLATE = '/v1/mcp/remote-apps/{id}'
export function kunMcpRemoteAppPath(serverId: string): string {
  return `/v1/mcp/remote-apps/${encodeURIComponent(serverId)}`
}
export function kunMcpOAuthServerPath(serverId: string): string {
  return `/v1/mcp/oauth/${encodeURIComponent(serverId)}`
}

export const KUN_SKILLS_PATH = '/v1/skills'
export const KUN_SKILLS_TEMPLATE = '/v1/skills'

export const KUN_ATTACHMENTS_PATH = '/v1/attachments'
export const KUN_ATTACHMENTS_TEMPLATE = '/v1/attachments'
export const KUN_ATTACHMENT_DIAGNOSTICS_PATH = '/v1/attachments/diagnostics'
export const KUN_ATTACHMENT_DIAGNOSTICS_TEMPLATE = '/v1/attachments/diagnostics'
export const KUN_ATTACHMENT_TEMPLATE = '/v1/attachments/{id}'
export function kunAttachmentPath(attachmentId: string): string {
  return `/v1/attachments/${encodeURIComponent(attachmentId)}`
}
export const KUN_ATTACHMENT_CONTENT_TEMPLATE = '/v1/attachments/{id}/content'
export function kunAttachmentContentPath(attachmentId: string): string {
  return `${kunAttachmentPath(attachmentId)}/content`
}

export const KUN_MEMORY_PATH = '/v1/memory'
export const KUN_MEMORY_TEMPLATE = '/v1/memory'
export const KUN_MEMORY_RELATIONS_PATH = '/v1/memory/relations'
export const KUN_MEMORY_CONTEXT_PREVIEW_PATH = '/v1/memory/context/preview'
export const KUN_MEMORY_RELATIONS_ANALYZE_PATH = '/v1/memory/relations/analyze'
export const KUN_MEMORY_DIAGNOSTICS_PATH = '/v1/memory/diagnostics'
export const KUN_MEMORY_DIAGNOSTICS_TEMPLATE = '/v1/memory/diagnostics'
export const KUN_MEMORY_RECORD_TEMPLATE = '/v1/memory/{id}'
export function kunMemoryRecordPath(memoryId: string): string {
  return `/v1/memory/${encodeURIComponent(memoryId)}`
}
export const KUN_MEMORY_CONFIRM_TEMPLATE = '/v1/memory/{id}/confirm'
export const KUN_MEMORY_CORRECT_TEMPLATE = '/v1/memory/{id}/correct'
export function kunMemoryFeedbackActionPath(
  memoryId: string,
  action: 'confirm' | 'correct'
): string {
  return `${kunMemoryRecordPath(memoryId)}/${action}`
}
export const KUN_MEMORY_DISTILLATION_PATH = '/v1/memory/distillation'
export const KUN_MEMORY_DISTILLATION_TEMPLATE = '/v1/memory/distillation'
export const KUN_MEMORY_DISTILLATION_DECISION_TEMPLATE =
  '/v1/memory/distillation/{id}/decision'
export function kunMemoryDistillationDecisionPath(candidateId: string): string {
  return `${KUN_MEMORY_DISTILLATION_PATH}/${encodeURIComponent(candidateId)}/decision`
}

export const KUN_DELEGATION_PROFILES_PATH = '/v1/delegation/profiles'
export const KUN_DELEGATION_PROFILES_TEMPLATE = '/v1/delegation/profiles'
export const KUN_DELEGATION_DIAGNOSTICS_PATH = '/v1/delegation/diagnostics'
export const KUN_DELEGATION_DIAGNOSTICS_TEMPLATE = '/v1/delegation/diagnostics'
export const KUN_DELEGATION_ABORT_TEMPLATE = '/v1/delegation/abort/{id}'
export function kunDelegationProfilesPath(workspace?: string): string {
  if (!workspace?.trim()) return KUN_DELEGATION_PROFILES_PATH
  return `${KUN_DELEGATION_PROFILES_PATH}?workspace=${encodeURIComponent(workspace.trim())}`
}
export function kunDelegationDiagnosticsPath(parentThreadId?: string): string {
  if (!parentThreadId?.trim()) return KUN_DELEGATION_DIAGNOSTICS_PATH
  return `${KUN_DELEGATION_DIAGNOSTICS_PATH}?parent_thread_id=${encodeURIComponent(parentThreadId.trim())}`
}
export function kunDelegationAbortPath(childId: string): string {
  return `/v1/delegation/abort/${encodeURIComponent(childId)}`
}

export const KUN_GRAPHS_PATH = '/v1/graphs'
export const KUN_GRAPHS_TEMPLATE = '/v1/graphs'
export const KUN_GRAPH_TEMPLATE = '/v1/graphs/{id}'
export function kunGraphPath(runId: string): string {
  return `${KUN_GRAPHS_PATH}/${encodeURIComponent(runId)}`
}
export const KUN_GRAPH_DRAFTS_PATH = '/v1/graph-drafts'
export const KUN_GRAPH_DRAFTS_TEMPLATE = '/v1/graph-drafts'
export const KUN_GRAPH_DRAFT_TEMPLATE = '/v1/graph-drafts/{id}'
export function kunGraphDraftPath(draftId: string): string {
  return `${KUN_GRAPH_DRAFTS_PATH}/${encodeURIComponent(draftId)}`
}
export const KUN_GRAPH_DRAFT_RESUME_TEMPLATE = '/v1/graph-drafts/{id}/resume'
export const KUN_GRAPH_DRAFT_CANCEL_TEMPLATE = '/v1/graph-drafts/{id}/cancel'
export function kunGraphDraftActionPath(
  draftId: string,
  action: 'resume' | 'cancel'
): string {
  return `${kunGraphDraftPath(draftId)}/${action}`
}
export const KUN_GRAPH_EVENTS_TEMPLATE = '/v1/graphs/{id}/events'
export function kunGraphEventsPath(runId: string): string {
  return `${kunGraphPath(runId)}/events`
}
export const KUN_GRAPH_ARTIFACT_TEMPLATE = '/v1/graphs/{id}/artifacts/{id}'
export function kunGraphArtifactPath(runId: string, artifactId: string): string {
  return `${kunGraphPath(runId)}/artifacts/${encodeURIComponent(artifactId)}`
}
export const KUN_GRAPH_START_TEMPLATE = '/v1/graphs/{id}/start'
export const KUN_GRAPH_PAUSE_TEMPLATE = '/v1/graphs/{id}/pause'
export const KUN_GRAPH_RESUME_TEMPLATE = '/v1/graphs/{id}/resume'
export const KUN_GRAPH_CLEANUP_TEMPLATE = '/v1/graphs/{id}/cleanup'
export const KUN_GRAPH_CANCEL_TEMPLATE = '/v1/graphs/{id}/cancel'
export const KUN_GRAPH_RETRY_TEMPLATE = '/v1/graphs/{id}/retry'
export const KUN_GRAPH_STEER_TEMPLATE = '/v1/graphs/{id}/steer'
export const KUN_GRAPH_PATCH_TEMPLATE = '/v1/graphs/{id}/patch'
export const KUN_GRAPH_REVIEWS_TEMPLATE = '/v1/graphs/{id}/reviews'
export const KUN_GRAPH_SUPERVISION_TEMPLATE = '/v1/graphs/{id}/supervision'
export const KUN_GRAPH_SUPERVISION_WAKE_TEMPLATE = '/v1/graphs/{id}/supervision/wake'
export function kunGraphSupervisionPath(runId: string): string {
  return `${kunGraphPath(runId)}/supervision`
}
export function kunGraphSupervisionWakePath(runId: string): string {
  return `${kunGraphSupervisionPath(runId)}/wake`
}
export function kunGraphActionPath(
  runId: string,
  action: 'start' | 'pause' | 'resume' | 'cleanup' | 'cancel' | 'retry' | 'steer' | 'patch' | 'reviews'
): string {
  return `${kunGraphPath(runId)}/${action}`
}

export const KUN_GRAPH_PROJECT_IDENTITY_PATH = '/v1/graph-projects/identity'
export const KUN_GRAPH_PROJECT_IDENTITY_TEMPLATE = '/v1/graph-projects/identity'
export function kunGraphProjectPath(projectId: string): string {
  return `/v1/graph-projects/${encodeURIComponent(projectId)}`
}
export const KUN_GRAPH_PROJECT_AGENTS_TEMPLATE = '/v1/graph-projects/{id}/agents'
export function kunGraphProjectAgentsPath(projectId: string): string {
  return `${kunGraphProjectPath(projectId)}/agents`
}
export const KUN_GRAPH_PROJECT_EVIDENCE_TEMPLATE = '/v1/graph-projects/{id}/evidence'
export const KUN_GRAPH_PROJECT_SCORES_TEMPLATE = '/v1/graph-projects/{id}/scores'
export const KUN_GRAPH_PROJECT_AUDIT_TEMPLATE = '/v1/graph-projects/{id}/audit'
export const KUN_GRAPH_PROJECT_CANDIDATES_TEMPLATE = '/v1/graph-projects/{id}/candidates'
export const KUN_GRAPH_PROJECT_JOBS_TEMPLATE = '/v1/graph-projects/{id}/jobs'
export function kunGraphProjectCollectionPath(
  projectId: string,
  collection: 'evidence' | 'scores' | 'audit' | 'candidates' | 'jobs'
): string {
  return `${kunGraphProjectPath(projectId)}/${collection}`
}
export const KUN_GRAPH_PROJECT_AGENT_LIFECYCLE_TEMPLATE =
  '/v1/graph-projects/{id}/agents/{id}/lifecycle'
export const KUN_GRAPH_PROJECT_AGENT_EXPORT_TEMPLATE =
  '/v1/graph-projects/{id}/agents/{id}/export'
export function kunGraphProjectAgentActionPath(
  projectId: string,
  profileId: string,
  action: 'lifecycle' | 'export'
): string {
  return `${kunGraphProjectAgentsPath(projectId)}/${encodeURIComponent(profileId)}/${action}`
}
export const KUN_GRAPH_PROJECT_AGENTS_IMPORT_TEMPLATE =
  '/v1/graph-projects/{id}/agents/import'
export const KUN_GRAPH_PROJECT_AGENTS_MERGE_TEMPLATE =
  '/v1/graph-projects/{id}/agents/merge'
export function kunGraphProjectAgentsActionPath(
  projectId: string,
  action: 'import' | 'merge'
): string {
  return `${kunGraphProjectAgentsPath(projectId)}/${action}`
}
export const KUN_GRAPH_PROJECT_CANDIDATE_ACTION_TEMPLATE =
  '/v1/graph-projects/{id}/candidates/{id}/action'
export function kunGraphProjectCandidateActionPath(
  projectId: string,
  candidateId: string
): string {
  return `${kunGraphProjectPath(projectId)}/candidates/${encodeURIComponent(candidateId)}/action`
}
export const KUN_GRAPH_PROJECT_CONSOLIDATE_TEMPLATE =
  '/v1/graph-projects/{id}/consolidate'
export function kunGraphProjectConsolidatePath(projectId: string): string {
  return `${kunGraphProjectPath(projectId)}/consolidate`
}

export const KUN_THREAD_ACTIVITY_EVENTS_PATH = '/v1/thread-activity/events'
export const KUN_THREAD_ACTIVITY_EVENTS_TEMPLATE = '/v1/thread-activity/events'

export const KUN_ACTIVITY_PATH = '/v1/activity'
export const KUN_ACTIVITY_TEMPLATE = '/v1/activity'
export const KUN_ACTIVITY_EVENTS_PATH = '/v1/activity/events'
export const KUN_ACTIVITY_EVENTS_TEMPLATE = '/v1/activity/events'
export const KUN_ACTIVITY_FOREGROUND_PATH = '/v1/activity/foreground'
export const KUN_APPROVALS_PATH = '/v1/approvals'
export const KUN_ACTIVITY_FOREGROUND_TEMPLATE = '/v1/activity/foreground'
export const KUN_ACTIVITY_UNIT_TEMPLATE = '/v1/activity/{id}/{action}'
export const KUN_TASK_WORKSPACES_PATH = '/v1/task-workspaces'
export const KUN_TASK_WORKSPACES_TEMPLATE = '/v1/task-workspaces'
export const KUN_TASK_WORKSPACE_TEMPLATE = '/v1/task-workspaces/{id}'
export function kunTaskWorkspacePath(workspaceId: string, suffix = ''): string {
  return `${KUN_TASK_WORKSPACES_PATH}/${encodeURIComponent(workspaceId)}${suffix}`
}

/** ADE line-level review comments. */
export const KUN_REVIEWS_PATH = '/v1/reviews'
export const KUN_REVIEW_COMMENTS_TEMPLATE = '/v1/reviews/{id}/comments'
export const KUN_REVIEW_COMMENT_TEMPLATE = '/v1/reviews/{id}/comments/{commentId}'
export const KUN_REVIEW_SEND_TEMPLATE = '/v1/reviews/{id}/send'
export function kunReviewsPath(workspaceId: string, suffix = ''): string {
  return `${KUN_REVIEWS_PATH}/${encodeURIComponent(workspaceId)}${suffix}`
}
export function kunActivityUnitPath(unitId: string, action: 'ack' | 'dismiss' | 'pin'): string {
  return `${KUN_ACTIVITY_PATH}/${encodeURIComponent(unitId)}/${action}`
}

/** ADE team control surface. */
export const KUN_TEAMS_PATH = '/v1/teams'
export const KUN_TEAM_BY_MANAGER_TEMPLATE = '/v1/teams/by-manager/{id}'
export const KUN_TEAM_QUESTION_ANSWER_TEMPLATE = '/v1/teams/questions/{id}/answer'
export const KUN_TEAM_WORKER_TEMPLATE = '/v1/teams/workers/{id}'
export const KUN_TEAM_WORKER_ACTION_TEMPLATE = '/v1/teams/workers/{id}/{action}'
export const KUN_TEAM_RACE_TEMPLATE = '/v1/teams/races/{id}'
export const KUN_TEAM_RACE_ACTION_TEMPLATE = '/v1/teams/races/{id}/{action}'
export function kunTeamByManagerPath(managerThreadId: string): string {
  return `${KUN_TEAMS_PATH}/by-manager/${encodeURIComponent(managerThreadId)}`
}
export function kunTeamQuestionAnswerPath(questionId: string): string {
  return `${KUN_TEAMS_PATH}/questions/${encodeURIComponent(questionId)}/answer`
}
export function kunTeamWorkerPath(workerId: string): string {
  return `${KUN_TEAMS_PATH}/workers/${encodeURIComponent(workerId)}`
}
export function kunTeamWorkerActionPath(
  workerId: string,
  action: 'take-over' | 'hand-back' | 'detach' | 'dispatch' | 'stop' | 'run-checks'
): string {
  return `${kunTeamWorkerPath(workerId)}/${action}`
}
export function kunTeamRacePath(raceId: string): string {
  return `${KUN_TEAMS_PATH}/races/${encodeURIComponent(raceId)}`
}
export function kunTeamRaceActionPath(
  raceId: string,
  action: 'decide' | 'discard-others'
): string {
  return `${kunTeamRacePath(raceId)}/${action}`
}

export const KUN_HARNESSES_PATH = '/v1/harnesses'
export const KUN_HARNESSES_TEMPLATE = '/v1/harnesses'
export const KUN_HARNESS_MODELS_TEMPLATE = '/v1/harnesses/{id}/models'
export const KUN_HARNESS_ACCOUNTS_TEMPLATE = '/v1/harnesses/{id}/accounts'
export const KUN_HARNESS_ACCOUNT_TEMPLATE = `${KUN_HARNESS_ACCOUNTS_TEMPLATE}/{accountId}`
export const KUN_HARNESS_ACCOUNT_MODELS_TEMPLATE = `${KUN_HARNESS_ACCOUNT_TEMPLATE}/models`
export const KUN_HARNESS_SUBSCRIPTION_QUOTA_TEMPLATE = '/v1/harnesses/{id}/subscription-quota'
export const KUN_HARNESS_PROBE_TEMPLATE = '/v1/harnesses/{id}/probe'
/** Re-validate this Agent's stale readiness proofs (composer selection, not polling). */
export const KUN_HARNESS_WARM_TEMPLATE = '/v1/harnesses/{id}/warm'
export function kunHarnessWarmPath(harnessId: string): string {
  return `${KUN_HARNESSES_PATH}/${encodeURIComponent(harnessId)}/warm`
}
export const KUN_HARNESS_INTEGRATION_TEMPLATE = '/v1/harnesses/{id}/integration'
export const KUN_HARNESS_INTEGRATION_RESOLVE_TEMPLATE = '/v1/harnesses/{id}/integration/resolve'
export const KUN_HARNESS_TEST_TEMPLATE = '/v1/harnesses/{id}/test'
export const KUN_HARNESS_UPDATES_TEMPLATE = '/v1/harnesses/{id}/updates'
export const KUN_HARNESS_UPDATE_ACTION_TEMPLATE = '/v1/harnesses/{id}/updates/{action}'
export const KUN_HARNESS_INSTALL_TEMPLATE = '/v1/harnesses/{id}/install'
export const KUN_HARNESS_INSTALL_CANCEL_TEMPLATE = '/v1/harnesses/{id}/install/cancel'
// unsaved-definition handshake + credential-store secret refs.
export const KUN_HARNESS_PROBE_DEFINITION_TEMPLATE = '/v1/harnesses/probe-definition'
export const KUN_HARNESS_SECRETS_TEMPLATE = '/v1/harness-secrets'
export const KUN_HARNESS_SECRET_TEMPLATE = '/v1/harness-secrets/{ref}'
export function kunHarnessModelsPath(harnessId: string, credentialMode?: string, selectedModel?: string): string {
  const base = `${KUN_HARNESSES_PATH}/${encodeURIComponent(harnessId)}/models`
  const mode = credentialMode?.trim()
  const query = new URLSearchParams()
  if (mode) query.set('credential_mode', mode)
  if (selectedModel) query.set('selected_model', selectedModel)
  return query.size ? `${base}?${query}` : base
}

export const KUN_THREADS_PATH = '/v1/threads'
export const KUN_THREADS_TEMPLATE = '/v1/threads'

export const KUN_THREAD_STATES_PATH = '/v1/threads/states'
export const KUN_THREAD_STATES_TEMPLATE = '/v1/threads/states'

export const KUN_THREADS_BULK_DELETE_PATH = '/v1/threads/bulk-delete'
export const KUN_THREADS_BULK_DELETE_TEMPLATE = '/v1/threads/bulk-delete'

export const KUN_THREADS_CONTENT_SEARCH_PATH = '/v1/threads/content-search'
export const KUN_THREADS_CONTENT_SEARCH_TEMPLATE = '/v1/threads/content-search'

export const KUN_PROJECT_BOARD_SNAPSHOT_PATH = '/v1/project-boards/snapshot'
export const KUN_PROJECT_BOARD_SNAPSHOT_TEMPLATE = '/v1/project-boards/snapshot'
export const KUN_PROJECT_BOARD_SUMMARIES_PATH = '/v1/project-boards/summaries'
export const KUN_PROJECT_BOARD_SUMMARIES_TEMPLATE = '/v1/project-boards/summaries'
export const KUN_PROJECT_BOARD_CARDS_PATH = '/v1/project-boards/cards'
export const KUN_PROJECT_BOARD_CARDS_TEMPLATE = '/v1/project-boards/cards'
export const KUN_PROJECT_BOARD_CARD_STATUS_PATH = '/v1/project-boards/cards/status'
export const KUN_PROJECT_BOARD_CARD_STATUS_TEMPLATE = '/v1/project-boards/cards/status'
export const KUN_PROJECT_BOARD_CARD_TEMPLATE = '/v1/project-boards/cards/{id}'
export const KUN_PROJECT_BOARD_TODO_OVERLAY_TEMPLATE =
  '/v1/project-boards/todo-overlays/{id}/{id}'
export function kunProjectBoardCardPath(cardId: string): string {
  return `${KUN_PROJECT_BOARD_CARDS_PATH}/${encodeURIComponent(cardId)}`
}
export function kunProjectBoardTodoOverlayPath(threadId: string, todoId: string): string {
  return `/v1/project-boards/todo-overlays/${encodeURIComponent(threadId)}/${encodeURIComponent(todoId)}`
}

export const KUN_THREAD_TEMPLATE = '/v1/threads/{id}'
export function kunThreadPath(threadId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}`
}

export const KUN_THREAD_SUMMARY_TEMPLATE = '/v1/threads/{id}/summary'
export function kunThreadSummaryPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/summary`
}

export const KUN_THREAD_TOPIC_BRIEF_TEMPLATE = '/v1/threads/{id}/topic-brief'
export function kunThreadTopicBriefPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/topic-brief`
}

export const KUN_THREAD_EXECUTION_CONFIG_TEMPLATE = '/v1/threads/{id}/execution-config'
export function kunThreadExecutionConfigPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/execution-config`
}

export const KUN_THREAD_STATE_TEMPLATE = '/v1/threads/{id}/state'
export function kunThreadStatePath(threadId: string): string {
  return `${kunThreadPath(threadId)}/state`
}

export const KUN_THREAD_TIMELINE_TEMPLATE = '/v1/threads/{id}/timeline'
export function kunThreadTimelinePath(
  threadId: string,
  options: { before?: string; limit?: number; turnId?: string; itemId?: string } = {}
): string {
  const params = new URLSearchParams()
  if (options.turnId) params.set('turnId', options.turnId)
  if (options.itemId) params.set('itemId', options.itemId)
  if (options.before) params.set('before', options.before)
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  const query = params.toString()
  return `${kunThreadPath(threadId)}/timeline${query ? `?${query}` : ''}`
}

export const KUN_THREAD_KNOWLEDGE_BASES_TEMPLATE = '/v1/threads/{id}/knowledge-bases'
export function kunThreadKnowledgeBasesPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/knowledge-bases`
}

export const KUN_THREAD_KNOWLEDGE_BASE_REINDEX_TEMPLATE =
  '/v1/threads/{id}/knowledge-bases/{id}/reindex'
export function kunThreadKnowledgeBaseReindexPath(
  threadId: string,
  knowledgeBaseId: string
): string {
  return `${kunThreadKnowledgeBasesPath(threadId)}/${encodeURIComponent(knowledgeBaseId)}/reindex`
}

export const KUN_THREAD_FORK_TEMPLATE = '/v1/threads/{id}/fork'
export function kunThreadForkPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/fork`
}

export const KUN_THREAD_WORK_TITLE_RECOVER_TEMPLATE = '/v1/threads/{id}/work-title/recover'
export function kunThreadWorkTitleRecoverPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/work-title/recover`
}

export const KUN_THREAD_SUMMARIZE_TEMPLATE = '/v1/threads/{id}/summarize'
export function kunThreadSummarizePath(threadId: string): string {
  return `${kunThreadPath(threadId)}/summarize`
}

export const KUN_THREAD_GOAL_TEMPLATE = '/v1/threads/{id}/goal'
export function kunThreadGoalPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/goal`
}

export const KUN_THREAD_TODOS_TEMPLATE = '/v1/threads/{id}/todos'
export const KUN_THREAD_TASKS_TEMPLATE = '/v1/threads/{id}/tasks'
export const KUN_THREAD_TASK_TEMPLATE = '/v1/threads/{id}/tasks/{taskId}'
export function kunThreadTaskPath(threadId: string, taskId: string): string {
  return `${kunThreadPath(threadId)}/tasks/${encodeURIComponent(taskId)}`
}
export function kunThreadTodosPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/todos`
}

export const KUN_THREAD_TODOS_SYNC_PLAN_TEMPLATE = '/v1/threads/{id}/todos/sync-plan'
export function kunThreadTodosSyncPlanPath(threadId: string): string {
  return `${kunThreadTodosPath(threadId)}/sync-plan`
}

export const KUN_THREAD_TODO_TEMPLATE = '/v1/threads/{id}/todos/{id}'
export function kunThreadTodoPath(threadId: string, todoId: string): string {
  return `${kunThreadTodosPath(threadId)}/${encodeURIComponent(todoId)}`
}

export const KUN_THREAD_COMPACT_TEMPLATE = '/v1/threads/{id}/compact'
export function kunThreadCompactPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/compact`
}

export const KUN_THREAD_PRUNE_TEMPLATE = '/v1/threads/{id}/prune'
export function kunThreadPrunePath(threadId: string): string {
  return `${kunThreadPath(threadId)}/prune`
}

export const KUN_THREAD_REVIEW_TEMPLATE = '/v1/threads/{id}/review'
export function kunThreadReviewPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/review`
}

export const KUN_THREAD_REWIND_TEMPLATE = '/v1/threads/{id}/rewind'
export function kunThreadRewindPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/rewind`
}

export const KUN_THREAD_TURNS_TEMPLATE = '/v1/threads/{id}/turns'
export function kunThreadTurnsPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/turns`
}

export const KUN_THREAD_TURN_TEMPLATE = '/v1/threads/{id}/turns/{turn}'
export function kunThreadTurnPath(threadId: string, turnId: string): string {
  return `${kunThreadTurnsPath(threadId)}/${encodeURIComponent(turnId)}`
}

export const KUN_THREAD_STEER_TEMPLATE = '/v1/threads/{id}/turns/{turn}/steer'
export const KUN_THREAD_CANCEL_QUEUED_TEMPLATE = '/v1/threads/{id}/turns/{turn}/cancel-queued'
export const KUN_THREAD_QUEUE_POSITION_TEMPLATE = '/v1/threads/{id}/turns/{turn}/queue-position'
export const KUN_THREAD_QUEUE_RESUME_TEMPLATE = '/v1/threads/{id}/queue/resume'

export function kunThreadCancelQueuedPath(threadId: string, turnId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(turnId)}/cancel-queued`
}

export function kunThreadQueuePositionPath(threadId: string, turnId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(turnId)}/queue-position`
}

export function kunThreadQueueResumePath(threadId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/queue/resume`
}

export const KUN_THREAD_QUEUED_TURNS_TEMPLATE = '/v1/threads/{id}/queued-turns'
export function kunThreadQueuedTurnsPath(threadId: string): string {
  return `/v1/threads/${encodeURIComponent(threadId)}/queued-turns`
}

export function kunThreadSteerPath(threadId: string, turnId: string): string {
  return `${kunThreadTurnPath(threadId, turnId)}/steer`
}

export const KUN_THREAD_INTERRUPT_TEMPLATE = '/v1/threads/{id}/turns/{turn}/interrupt'
export function kunThreadInterruptPath(threadId: string, turnId: string): string {
  return `${kunThreadTurnPath(threadId, turnId)}/interrupt`
}

export const KUN_THREAD_TOOL_CANCEL_TEMPLATE =
  '/v1/threads/{id}/turns/{turn}/tool-calls/{id}/cancel'
export function kunThreadToolCancelPath(threadId: string, turnId: string, callId: string): string {
  return `${kunThreadTurnPath(threadId, turnId)}/tool-calls/${encodeURIComponent(callId)}/cancel`
}
export const KUN_THREAD_TOOL_OUTPUT_TEMPLATE = '/v1/threads/{id}/turns/{turn}/tool-calls/{id}/output'
export function kunThreadToolOutputPath(threadId: string, turnId: string, callId: string): string {
  return `${kunThreadTurnPath(threadId, turnId)}/tool-calls/${encodeURIComponent(callId)}/output`
}

export const KUN_THREAD_EVENTS_TEMPLATE = '/v1/threads/{id}/events'
export function kunThreadEventsPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/events`
}

export const KUN_THREAD_CANVAS_RECEIPTS_TEMPLATE = '/v1/threads/{id}/canvas-receipts'
export function kunThreadCanvasReceiptsPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/canvas-receipts`
}

export const KUN_THREAD_MODEL_REQUESTS_TEMPLATE = '/v1/threads/{id}/model-requests'
export function kunThreadModelRequestsPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/model-requests`
}

export const KUN_THREAD_TRAJECTORY_TEMPLATE = '/v1/threads/{id}/trajectory'
export const KUN_THREAD_TRAJECTORY_SUMMARY_TEMPLATE = '/v1/threads/{id}/trajectory/summary'
export const KUN_THREAD_TRAJECTORY_DETAIL_TEMPLATE =
  '/v1/threads/{id}/trajectory/{id}/detail'
export function kunThreadTrajectoryPath(threadId: string): string {
  return `${kunThreadPath(threadId)}/trajectory`
}
export function kunThreadTrajectorySummaryPath(threadId: string): string {
  return `${kunThreadTrajectoryPath(threadId)}/summary`
}
export function kunThreadTrajectoryDetailPath(threadId: string, recordId: string): string {
  return `${kunThreadTrajectoryPath(threadId)}/${encodeURIComponent(recordId)}/detail`
}

export const KUN_APPROVALS_TEMPLATE = '/v1/approvals'
export const KUN_APPROVAL_TEMPLATE = '/v1/approvals/{id}'
export function kunApprovalPath(approvalId: string): string {
  return `/v1/approvals/${encodeURIComponent(approvalId)}`
}

export const KUN_USER_INPUT_TEMPLATE = '/v1/user-inputs/{id}'
export function kunUserInputPath(inputId: string): string {
  return `/v1/user-inputs/${encodeURIComponent(inputId)}`
}

export const KUN_SESSION_RESUME_TEMPLATE = '/v1/sessions/{id}/resume-thread'
export function kunSessionResumePath(sessionId: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/resume-thread`
}

export const KUN_SESSION_RESUME_METADATA_TEMPLATE = '/v1/sessions/{id}/resume-metadata'
export function kunSessionResumeMetadataPath(sessionId: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/resume-metadata`
}

export const KUN_USAGE_PATH = '/v1/usage'
export const KUN_USAGE_TEMPLATE = '/v1/usage'

export const KUN_DEBUG_LLM_ROUNDS_PATH = '/v1/debug/llm-rounds'
export const KUN_DEBUG_LLM_ROUNDS_TEMPLATE = '/v1/debug/llm-rounds'

export const KUN_BACKGROUND_SHELLS_PATH = '/v1/background-shells'
export const KUN_BACKGROUND_SHELLS_TEMPLATE = '/v1/background-shells'
export const KUN_BACKGROUND_SHELL_TEMPLATE = '/v1/background-shells/{sessionId}'
export function kunBackgroundShellPath(sessionId: string): string {
  return `/v1/background-shells/${encodeURIComponent(sessionId)}`
}
export function kunBackgroundShellStopPath(sessionId: string): string {
  return `${kunBackgroundShellPath(sessionId)}/stop`
}
export function kunBackgroundShellStdinPath(sessionId: string): string {
  return `${kunBackgroundShellPath(sessionId)}/stdin`
}

/** Thread mode shared with the Kun contract. */
export type KunThreadMode = 'agent' | 'plan'

const THREAD_MODES: ReadonlySet<KunThreadMode> = new Set<KunThreadMode>(['agent', 'plan'])

export function isKunThreadMode(value: unknown): value is KunThreadMode {
  return typeof value === 'string' && (THREAD_MODES as Set<string>).has(value)
}

export function normalizeThreadMode(value: unknown): KunThreadMode {
  return value === 'plan' ? 'plan' : 'agent'
}
