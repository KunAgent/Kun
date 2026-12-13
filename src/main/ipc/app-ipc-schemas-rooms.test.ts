import { describe, expect, it } from 'vitest'
import { runtimeRequestPayloadSchema } from './app-ipc-schemas/runtime'

describe('Rooms desktop HTTP boundary', () => {
  it.each([
    ['/v1/rooms', ['GET', 'POST']],
    ['/v1/rooms/presets', ['GET']],
    ['/v1/rooms/events?latest=true', ['GET']],
    ['/v1/rooms/attention', ['GET']],
    ['/v1/rooms/room-1', ['GET', 'PATCH']],
    ['/v1/rooms/room-1/agents/agent-1/memories?limit=20&cursor=fixture', ['GET']],
    ['/v1/rooms/room-1/agents/agent-1/memories/mem-1', ['PATCH']],
    ['/v1/rooms/room-1/messages?limit=50&cursor=100', ['GET', 'POST']],
    ['/v1/rooms/room-1/tasks', ['GET']],
    ['/v1/rooms/room-1/topics?limit=50&cursor=topic-50', ['GET']],
    ['/v1/rooms/room-1/topics/topic-1/stop', ['POST']],
    ['/v1/rooms/room-1/topics/topic-1/metrics?limit=200&cursor=metric-1', ['GET']],
    ['/v1/rooms/room-1/tasks/task-1', ['GET']],
    ['/v1/rooms/room-1/events?since_seq=10', ['GET']],
    ['/v1/rooms/room-1/rules', ['GET', 'POST']],
    ['/v1/rooms/room-1/read', ['GET', 'POST']],
    ['/v1/rooms/room-1/search?q=hello', ['GET']],
    ['/v1/rooms/room-1/messages/message-1', ['GET']],
    ['/v1/rooms/room-1/requests?limit=50&cursor=100', ['GET']],
    ['/v1/rooms/room-1/requests/request-1', ['GET']],
    ...['continue', 'cancel', 'reconcile'].map((action) => [`/v1/rooms/room-1/requests/request-1/${action}`, ['POST']]),
    ['/v1/rooms/room-1/tasks?request_id=request-1', ['GET']],
    ['/v1/rooms/room-1/agreements/bundle-1?rule_id=rule-1&version=1', ['GET']],
    ['/v1/rooms/room-1/tasks/task-1/diff?delivery_id=delivery-1&file=source.ts', ['GET']],
    ['/v1/rooms/room-1/tasks/task-1/logs/log-1?cursor=100', ['GET']],
    ['/v1/rooms/room-1/tasks/task-1/reviews?delivery_id=delivery-1', ['GET']],
    ['/v1/rooms/room-1/tasks/task-1/integrations/integration-1', ['GET']],
    ...['diff', 'candidates'].map((part) => [`/v1/rooms/room-1/tasks/task-1/integrations/integration-1/${part}`, ['GET']]),
    ['/v1/rooms/room-1/requests/request-1/retry', ['POST']],
    ['/v1/rooms/room-1/rules/rule-1', ['PATCH']],
    ['/v1/rooms/room-1/rules/rule-1/versions', ['GET']],
    ['/v1/rooms/room-1/rules/rule-1/adopt', ['POST']],
    ['/v1/rooms/room-1/proposals/proposal-1', ['GET']],
    ['/v1/rooms/room-1/proposals/proposal-1/resolve', ['POST']],
    ...['cleanup', 'integrations'].map((part) => [`/v1/rooms/room-1/tasks/task-1/${part}`, ['GET', 'POST']]),
    ...['recovery', 'deliveries', 'compare'].map((part) => [`/v1/rooms/room-1/tasks/task-1/${part}`, ['GET']]),
    ['/v1/rooms/room-1/tasks/task-1/deliveries/delivery-1', ['GET']],
    ['/v1/agents/agent-1/setup', ['POST']],
    ['/v1/agents/agent-default-kun/memory-imports?conversationId=room-1&days=7', ['GET', 'POST']],
    ['/v1/agents/agent-default-kun/memory-imports/import-1/revoke', ['POST']],
    ['/v1/agents/agent-default-kun/memory-maintenance?conversationId=room-1', ['GET', 'POST']],
    ['/v1/agents/agent-default-kun/memories/mem-1/impact-preview', ['POST']],
    ['/v1/agents/agent-default-kun/memory-operations/confirm', ['POST']],
    ...['resolve', 'apply', 'cancel', 'open', 'validate'].map((action) => [`/v1/rooms/room-1/tasks/task-1/integrations/integration-1/${action}`, ['POST']]),
    ...['cancel', 'retry', 'retry-review', 'review', 'accept', 'apply', 'recover'].map((action) => [`/v1/rooms/room-1/tasks/task-1/${action}`, ['POST']])
  ])('allows modeled methods for %s', (path, methods) => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(runtimeRequestPayloadSchema.safeParse({ path, method }).success).toBe(methods.includes(method))
    }
  })
  it.each([
    '/v1/agents/agent-default-kun/memory-imports//revoke',
    '/v1/agents/agent-default-kun/memories/mem-1/erase',
    '/v1/agents/agent-default-kun/memory-operations/confirm/extra',
    '/v1/rooms/room-1/delete', '/v1/rooms//messages',
    '/v1/rooms/room-1/topics/topic-1/retry', '/v1/rooms/room-1/topics//stop',
    '/v1/rooms/room-1/topics/topic-1/stop/extra',
    '/v1/rooms/room-1/proposals', '/v1/rooms/room-1/proposals//resolve',
    '/v1/rooms/room-1/tasks/task-1/reset', '/v1/rooms/room-1/tasks/task-1/apply/extra'
  ])('rejects unmodeled actions and empty identities: %s', (path) => {
    expect(runtimeRequestPayloadSchema.safeParse({ path, method: 'POST' }).success).toBe(false)
  })
})
