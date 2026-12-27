import { describe, expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas/runtime'

describe('ADE harness desktop HTTP boundary', () => {
  it.each([
    ['/v1/harnesses', ['GET']],
    ['/v1/harnesses/opencode/warm', ['POST']],
    ['/v1/attention', ['GET']],
    ['/v1/attention/merges', ['POST']],
    ['/v1/quota-coordination', ['POST']],
    ['/v1/harnesses/vscode/integration', ['GET']],
    ['/v1/harnesses/vscode/integration/resolve', ['POST']],
    ['/v1/harnesses/claude-code/updates', ['GET']],
    ['/v1/harnesses/claude-code/updates/check', ['POST']],
    ['/v1/harnesses/claude-code/updates/start', ['POST']],
    ['/v1/harnesses/claude-code/updates/activate', ['POST']],
    ['/v1/harnesses/claude-code/updates/cancel', ['POST']],
    ['/v1/harnesses/claude-code/updates/rollback', ['POST']],
    ['/v1/harnesses/claude-code/models?refresh=1', ['GET']],
    ['/v1/harnesses?wait_ms=3000', ['GET']],
    ['/v1/harnesses?wait_ms=3000&include_disabled=true&cached_only=true', ['GET']],
    ['/v1/harnesses/claude-code/models', ['GET']],
    ['/v1/harnesses/codex/subscription-quota', ['GET']],
    ['/v1/harnesses/claude-code/subscription-quota?credential_mode=native-login&provider_id=default&workspace_root=%2Ftmp%2Frepo&refresh=1', ['GET']],
    ['/v1/harnesses/claude-code/models?credential_mode=kun-gateway', ['GET']],
    ['/v1/harnesses/claude-code/probe', ['POST']],
    ['/v1/harnesses/claude-code/test', ['POST']],
    ['/v1/harnesses/devin/install', ['GET', 'POST']],
    ['/v1/harnesses/codex/install?action=adapter', ['GET', 'POST']],
    ['/v1/harnesses/devin/install/cancel', ['POST']],
    ['/v1/harnesses/probe-definition', ['POST']],
    ['/v1/agent-history/discover', ['POST']],
    ['/v1/agent-history/continue', ['POST']],
    ['/v1/agent-history/terminal', ['POST']],
    ['/v1/threads/thr-1/agent-recovery', ['GET', 'POST']],
    ['/v1/acp-registry', ['GET']],
    ['/v1/acp-registry/prepare', ['POST']],
    ['/v1/harness-secrets', ['POST']],
    ['/v1/harness-secrets/cred_abc123', ['DELETE']],
    ['/v1/activity?scope=workspace&workspace=%2Ftmp%2Frepo', ['GET']],
    ['/v1/activity/events?cursor=5&wait_ms=30000', ['GET']],
    ['/v1/activity/foreground', ['POST']],
    ['/v1/activity/unit-1/ack', ['POST']],
    ['/v1/activity/unit-1/dismiss', ['POST']],
    ['/v1/activity/unit-1/pin', ['POST']],
    ['/v1/approvals?thread_id=thread-1', ['GET']],
    ['/v1/task-workspaces?thread_id=thread-1', ['GET', 'POST']],
    ['/v1/task-workspaces/ws-1', ['GET']],
    ['/v1/task-workspaces/preserved-branches?repo=%2Ftmp%2Frepo', ['GET']],
    ['/v1/task-workspaces/ws-1/diff', ['GET']],
    ['/v1/task-workspaces/ws-1/diff/file?path=a.ts', ['GET']],
    ['/v1/task-workspaces/ws-1/attribution', ['GET']],
    ['/v1/task-workspaces/ws-1/integrate-preview', ['GET']],
    ['/v1/task-workspaces/ws-1/reclaim-preview', ['GET']],
    ['/v1/task-workspaces/ws-1/reclaim', ['POST']],
    ['/v1/task-workspaces/ws-1/reclaim-keep', ['POST']],
    ['/v1/task-workspaces/ws-1/change-request', ['GET', 'POST']],
    ['/v1/task-workspaces/ws-1/integrate', ['POST']],
    ['/v1/task-workspaces/ws-1/discard', ['POST']],
    ['/v1/task-workspaces/ws-1/cleanup', ['POST']],
    ['/v1/reviews/ws-1/comments', ['GET', 'POST']],
    ['/v1/reviews/ws-1/comments/comment-1', ['PATCH']],
    ['/v1/reviews/ws-1/send', ['POST']],
    ['/v1/teams/by-manager/thread-1', ['GET']],
    ['/v1/teams/questions/q-1/answer', ['POST']],
    ['/v1/teams/workers/worker-1', ['GET']],
    ['/v1/teams/workers/worker-1/stop', ['POST']],
    ['/v1/teams/workers/worker-1/run-checks', ['POST']],
    ['/v1/teams/races/race-1', ['GET']],
    ['/v1/teams/races/race-1/decide', ['POST']],
    ['/v1/teams/races/race-1/discard-others', ['POST']]
  ])('allows modeled methods for %s', (path, methods) => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(runtimeRequestPayloadSchema.safeParse({ path, method }).success).toBe(methods.includes(method))
    }
  })
  it.each([
    '/v1/harnesses/vscode/integration/open-shell',
    '/v1/harnesses/vscode/integration/resolve/extra',
    '/v1/harnesses/claude-code/updates/execute',
    '/v1/harnesses/claude-code/updates/start/extra',
    '/v1/harnesses/claude-code',
    '/v1/harnesses/claude-code/probe/extra',
    '/v1/harnesses//probe',
    '/v1/harnesses/opencode/warm/extra',
    '/v1/attention/extra',
    '/v1/quota-coordination/other',
    '/v1/harnesses//test',
    '/v1/harnesses/claude-code/test/extra',
    '/v1/harnesses/claude-code/models/extra',
    '/v1/harnesses//subscription-quota',
    '/v1/harnesses/codex/subscription-quota/extra',
    '/v1/harnesses/probe-definition/extra',
    '/v1/harness-secrets/',
    '/v1/approvals/approval-1',
    '/v1/task-workspaces/ws-1/unknown-action',
    '/v1/teams/workers//stop',
    '/v1/reviews//comments',
    '/v1/teams'
  ])('rejects unmodeled paths and empty identities: %s', (path) => {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'GET' }).success).toBe(false)
  })
  it.each(['/v1/activity', '/v1/activity/events', '/v1/approvals'])(
    'rejects writes on read-only feed endpoints: %s', (path) => {
      expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST' }).success).toBe(false)
    }
  )
})
