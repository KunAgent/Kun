import { randomUUID } from 'node:crypto'
import {
  CreateHarnessAccountSchema,
  EditHarnessAccountSchema,
  HARNESS_ACCOUNT_SOURCES,
  managedHarnessAccountId,
  type HarnessAccounts,
  type ManagedHarnessAccountId
} from '../../contracts/harness-accounts.js'
import type { ModelConnectionSnapshot } from '../../contracts/model-connections.js'
import type { HarnessModelInfo } from '../../contracts/harness-models.js'
import { CLAUDE_CODE_DEFINITION } from '../../harness/providers/claude-code.js'
import { normalizeClaudeOAuthToken } from '../../runtime/agent-sdk/sdk-options-builder.js'
import { discoverHarnessAccountModels } from '../../services/harness-account-models.js'
import { ModelConnectionConflictError, type ModelConnectionRegistry } from '../../services/model-connection-registry.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { RouteHandler, Router } from '../router.js'
import { authorize } from './route-auth.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'

function accountsFor(snapshot: ModelConnectionSnapshot, id: ManagedHarnessAccountId, probed?: { accountId: string; modelInfo: HarnessModelInfo[] }): HarnessAccounts {
  return {
    revision: snapshot.revision,
    accounts: snapshot.providers.filter(({ kind }) => kind === HARNESS_ACCOUNT_SOURCES[id].kind)
      .map(({ id, accountId, name, enabled, configured, credentialStatus, models }) => ({
        id, accountId, name, enabled, credentialStatus: credentialStatus ?? (configured ? 'ready' : 'missing'), models,
        ...(probed?.accountId === id ? { modelInfo: probed.modelInfo.filter((model) => models.includes(model.id))
          .map(({ id, displayName, isDefault, reasoningEfforts }) => ({ id, displayName, isDefault, reasoningEfforts })) } : {})
      }))
  }
}

function accountHandler(runtime: ServerRuntime, handle: (scope: {
  request: Request
  id: ManagedHarnessAccountId
  accountId: string | undefined
  registry: ModelConnectionRegistry
  snapshot: ModelConnectionSnapshot
}) => Promise<JsonResponse> | JsonResponse): RouteHandler {
  return async (request, { params }) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const id = managedHarnessAccountId(params.id ?? '')
    if (!id) return ERRORS.notFound('Agent does not manage saved subscription accounts')
    const registry = runtime.harnessAccounts
    if (!registry) return ERRORS.unavailable('Agent account storage is unavailable')
    const accountId = params.accountId
    try {
      const snapshot = await registry.snapshot()
      if (accountId && !snapshot.providers.some(({ id: savedId, kind }) =>
        savedId === accountId && kind === HARNESS_ACCOUNT_SOURCES[id].kind)) {
        return ERRORS.notFound('Agent account not found')
      }
      return await handle({ request, id, accountId, registry, snapshot })
    } catch (error) {
      if (error instanceof ModelConnectionConflictError) return ERRORS.conflict('Agent accounts changed. Refresh and try again.')
      // SDK, credential store and registry errors can include credentials.
      return ERRORS.unavailable('Agent account operation failed. Check the credential and try again.')
    }
  }
}

function invalidCredential(id: ManagedHarnessAccountId, credential: string): JsonResponse | undefined {
  if (id !== 'claude-code') return undefined
  try { normalizeClaudeOAuthToken(credential) } catch {
    return ERRORS.validation('Paste the complete Claude Code setup token.')
  }
  return undefined
}

function expectedRevision(request: Request): number | undefined {
  const raw = new URL(request.url).searchParams.get('expected_revision')
  if (raw === null || !/^\d+$/u.test(raw)) return undefined
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : undefined
}

export function registerHarnessAccountRoutes(router: Router, runtime: ServerRuntime): void {
  const collection = '/v1/harnesses/:id/accounts'
  const account = `${collection}/:accountId`
  router.add('GET', collection, accountHandler(runtime, ({ id, snapshot }) => jsonResponse(accountsFor(snapshot, id))))
  router.add('POST', collection, accountHandler(runtime, async ({ request, id, registry }) => {
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    const parsed = CreateHarnessAccountSchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation('Invalid Agent account')
    const invalid = invalidCredential(id, parsed.data.credential)
    if (invalid) return invalid
    const createdId = `${id}-${randomUUID()}`
    const snapshot = await registry.connect({
      ...parsed.data,
      id: createdId,
      ...HARNESS_ACCOUNT_SOURCES[id],
      authType: 'subscription',
      endpointFormat: id === 'cursor' ? 'custom_endpoint' : 'messages',
      models: id === 'cursor' ? ['auto'] : CLAUDE_CODE_DEFINITION.staticModels,
      probe: false,
      select: false
    })
    return jsonResponse({ ...accountsFor(snapshot, id), createdId }, 201)
  }))
  router.add('PATCH', account, accountHandler(runtime, async ({ request, id, accountId, registry }) => {
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    const parsed = EditHarnessAccountSchema.safeParse(body.value)
    if (!parsed.success) return ERRORS.validation('Invalid Agent account update')
    const input = parsed.data
    if ('credential' in input) {
      const invalid = invalidCredential(id, input.credential)
      if (invalid) return invalid
      return jsonResponse(accountsFor(await registry.replaceCredential(accountId!, input), id))
    }
    return jsonResponse(accountsFor(await registry.patch(accountId!, input), id))
  }))
  router.add('DELETE', account, accountHandler(runtime, async ({ request, id, accountId, registry }) => {
    const revision = expectedRevision(request)
    if (revision === undefined) return ERRORS.validation('A revision is required')
    return jsonResponse(accountsFor(await registry.delete(accountId!, revision), id))
  }))
  router.add('GET', `${account}/models`, accountHandler(runtime, async ({ request, id, accountId, registry, snapshot }) => {
    if (id !== 'claude-code') return ERRORS.notFound('Agent does not expose native model details')
    const { modelInfo } = await discoverHarnessAccountModels(registry, id, accountId!, request.signal, runtime.harnesses?.agentSdkModels)
    await registry.assertRevision(snapshot.revision)
    return jsonResponse(accountsFor(snapshot, id, { accountId: accountId!, modelInfo }))
  }))
  router.add('POST', `${account}/models`, accountHandler(runtime, async ({ request, id, accountId, registry }) => {
    const revision = expectedRevision(request)
    if (revision === undefined) return ERRORS.validation('A revision is required')
    await registry.assertRevision(revision)
    const { models, modelInfo } = await discoverHarnessAccountModels(registry, id, accountId!, request.signal, runtime.harnesses?.agentSdkModels)
    return jsonResponse(accountsFor(await registry.patch(accountId!, { expectedRevision: revision, models }), id,
      id === 'claude-code' ? { accountId: accountId!, modelInfo } : undefined))
  }))
}
