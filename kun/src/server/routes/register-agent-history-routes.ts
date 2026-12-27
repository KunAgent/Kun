import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { discoverPortable, portableRoots, type PortableProvider } from '../../history/portable-agent-history.js'
import { isNativeCli, NativeCliHandoff } from '../../history/native-cli-handoff.js'
import { isRuntimeTokenAuthorized } from '../auth.js'
import { isLoopbackHost } from '../loopback-host.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'

const threadId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,191}$/)
const discover = z.object({ source: z.string().max(60), workspace: z.string().max(4096).refine(path => !path || isAbsolute(path)) }).strict()
const select = z.object({ key: z.string().uuid(), threadId }).strict()
const localWorkspace = z.string().max(4096).refine(isAbsolute)
const branch = z.object({ nativeKey: z.string().uuid(), workspace: localWorkspace }).strict()
const terminal = z.object({ threadId, workspace: localWorkspace.optional() }).strict()

/** No shell commands, filenames or arbitrary RPC methods accepted from the client. */
export function registerAgentHistoryRoutes(router: Router, runtime: ServerRuntime): void {
  const handoff = new NativeCliHandoff(runtime)
  for (const action of ['discover', 'continue', 'terminal'] as const) {
    router.add('POST', `/v1/agent-history/${action}`, async request => {
      if (!isRuntimeTokenAuthorized(request.headers, runtime.runtimeToken)) return ERRORS.unauthorized()
      if (!isLoopbackHost(request.headers.get('x-kun-remote-address') ?? '')) return ERRORS.forbidden()
      if (!runtime.agentHistory) return ERRORS.unavailable('Agent history unavailable')
      const body = await readJsonBody(request, 8192)
      if (!body.ok) return body.response
      if (action === 'discover') {
        const parsed = discover.safeParse(body.value)
        if (!parsed.success) return ERRORS.validation('Invalid discovery parameters')
        const { source, workspace } = parsed.data
        if (isNativeCli(source)) {
          if (!workspace) return ERRORS.validation('Choose the local CLI workspace.')
          const result = await handoff.discover(source, workspace, request.signal).catch(() => null)
          return result ? jsonResponse(result) : ERRORS.conflict('Cannot verify local CLI history.')
        }
        if (source === 'acp' && workspace) {
          const result = await runtime.agentHistory.directory.discover(workspace, request.signal)
          return jsonResponse({ ...result, sessions: result.sessions.filter(row => !isNativeCli(row.harnessId)) })
        }
        if (!Object.hasOwn(portableRoots, source)) return ERRORS.validation('Unsupported agent history source')
        return jsonResponse(await discoverPortable(source as PortableProvider, workspace, request.signal))
      }
      const native = action === 'continue' && branch.safeParse(body.value)
      if (native && native.success) {
        const result = await handoff.branch(native.data.nativeKey, native.data.workspace, request.signal).catch(() => null)
        return result ? jsonResponse(result) : ERRORS.conflict('CLI history, local profile or workspace changed. Refresh and select a completed session.')
      }
      const parsed = (action === 'continue' ? select : terminal).safeParse(body.value)
      if (!parsed.success) return ERRORS.validation('Invalid selection')
      // No item hydration: a binding needs only ownership and terminal metadata.
      const thread = await runtime.threadService.getMetadata(parsed.data.threadId)
      if (!thread || thread.id !== parsed.data.threadId || thread.roomContext || thread.executionUnit || thread.ownerExtensionId ||
          thread.taskOrigin || thread.workbenchOrigin || !['primary', 'fork'].includes(thread.relation) ||
          thread.status !== 'idle' || thread.additionalWorkspaces?.length) return ERRORS.notFound()
      if ('key' in parsed.data && typeof parsed.data.key === 'string') {
        if (thread.historyRefId) return ERRORS.notFound()
        if (thread.relation !== 'primary' || thread.turns.length || !thread.harnessId || isNativeCli(thread.harnessId) || await runtime.agentHistory.peek(thread.id) ||
            !runtime.agentHistory.directory.select(parsed.data.key, thread.id, thread.workspace, thread.harnessId)) {
          return ERRORS.conflict('Select a current session for a new chat with the same agent and workspace.')
        }
        return jsonResponse({ ok: true })
      }
      const last = thread.turns.at(-1)
      const binding = await runtime.agentHistory.peek(thread.id)
      if (!last || !binding?.nativeSessionId || binding.threadId !== thread.id ||
          binding.continuationMode !== 'native' || binding.workspace !== thread.workspace ||
          binding.lastCommittedTurnId !== last.id || last.status !== 'completed' || last.imContext || binding.additionalWorkspaceRoots?.length) {
        return ERRORS.notFound('No completed native session for this chat.')
      }
      const harnessId = binding.providerKind === 'agent-sdk' ? 'claude-code' : binding.providerKind === 'codex-app-server' ? 'codex'
        : binding.providerKind === 'pi-rpc' ? 'pi' : binding.providerKind === 'acp' ? binding.providerId : null
      if (!harnessId || (last.harnessId ?? thread.harnessId) !== harnessId) return ERRORS.notFound()
      if (isNativeCli(harnessId)) {
        const workspace = 'workspace' in parsed.data ? parsed.data.workspace : undefined
        const fork = await handoff.terminal(harnessId, thread, binding, workspace).catch(() => null)
        if (!fork) return ERRORS.conflict('Cannot verify the native login, local history and workspace for a fork.')
        const fresh = await runtime.threadService.getMetadata(thread.id)
        const current = await runtime.agentHistory.peek(thread.id)
        if (!fresh || fresh.status !== 'idle' || fresh.workspace !== workspace || fresh.updatedAt !== thread.updatedAt ||
            fresh.additionalWorkspaces?.length || fresh.pendingExecutionConfig || fresh.accountId ||
            fresh.providerId !== thread.providerId || fresh.harnessId !== thread.harnessId ||
            !isDeepStrictEqual(fresh.executionConfig, thread.executionConfig) || !isDeepStrictEqual(fresh.turns.at(-1), last) ||
            !isDeepStrictEqual(current, binding)) {
          return ERRORS.conflict('The active session changed. Refresh before forking.')
        }
        return jsonResponse(fork)
      }
      if (thread.historyRefId) return ERRORS.notFound()
      return jsonResponse({ harnessId, sessionId: binding.nativeSessionId, workspace: thread.workspace })
    })
  }
}
