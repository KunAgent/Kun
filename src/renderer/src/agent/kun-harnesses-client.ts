import type {
  AdeHarnessModels,
  AdeHarnessProbeDefinitionRequest,
  AdeHarnessProbeDefinitionResult,
  AdeHarnessRow,
  AdeHarnessTestRequest,
  AdeHarnessTestResult
} from '@shared/ade-harnesses'
import {
  KUN_HARNESS_PROBE_DEFINITION_TEMPLATE,
  KUN_HARNESS_SECRETS_TEMPLATE,
  KUN_HARNESSES_PATH,
  kunHarnessModelsPath
} from '@shared/kun-endpoints'
import { runtimeErrorToError } from '@shared/runtime-error'
import { rendererRuntimeClient } from './runtime-client'
import { readRuntimeError, readRuntimeJson } from './kun-runtime-services'

/**
 * Harness catalog client. Catalog rows carry
 * cached detection status; `waitMs` asks the server to hold the response
 * briefly so inflight detections can settle first.
 */
export function createKunHarnessesClient() {
  return {
    async listHarnesses(options?: { waitMs?: number; includeDisabled?: boolean; cachedOnly?: boolean }): Promise<AdeHarnessRow[]> {
      const waitMs = options?.waitMs
      const query = new URLSearchParams()
      if (typeof waitMs === 'number' && waitMs > 0) query.set('wait_ms', String(Math.floor(waitMs)))
      if (options?.includeDisabled) query.set('include_disabled', 'true')
      if (options?.cachedOnly) query.set('cached_only', 'true')
      const path = `${KUN_HARNESSES_PATH}${query.size ? `?${query}` : ''}`
      const response = await rendererRuntimeClient.runtimeRequest(path, 'GET')
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to list harnesses')
        )
      }
      const body = readRuntimeJson<{ harnesses?: AdeHarnessRow[] }>(
        response.body,
        'runtime returned an invalid harness list'
      )
      return Array.isArray(body.harnesses) ? body.harnesses : []
    },

    /**
     * Models for one harness: static, probed, or provider-derived.
     * With `credentialMode` set to `provider`/`kun-gateway` the response
     * carries `groups` — gateway-exposable providers and their models.
     */
    async listHarnessModels(
      harnessId: string,
      credentialMode?: string,
      selectedModel?: string,
      options?: { refresh?: boolean }
    ): Promise<AdeHarnessModels> {
      const path = kunHarnessModelsPath(harnessId, credentialMode, selectedModel)
      const response = await rendererRuntimeClient.runtimeRequest(
        options?.refresh ? `${path}${path.includes('?') ? '&' : '?'}refresh=1` : path, 'GET'
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to list harness models')
        )
      }
      return readRuntimeJson<AdeHarnessModels>(
        response.body,
        'runtime returned an invalid harness model list'
      )
    },

    /** Force a fresh detection pass for one harness (settings re-detect). */
    async probeHarness(harnessId: string): Promise<AdeHarnessRow> {
      const response = await rendererRuntimeClient.runtimeRequest(
        `${KUN_HARNESSES_PATH}/${encodeURIComponent(harnessId)}/probe`, 'POST', '{}'
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to re-detect harness')
        )
      }
      return readRuntimeJson<AdeHarnessRow>(
        response.body,
        'runtime returned an invalid harness probe result'
      )
    },

    /**
     * Progressive connection test: detect → handshake →
     * optional trial turn on a hidden side thread. Trial consumes quota.
     */
    async testHarness(
      harnessId: string,
      input: AdeHarnessTestRequest,
      options?: { signal?: AbortSignal }
    ): Promise<AdeHarnessTestResult> {
      const response = await rendererRuntimeClient.runtimeRequest(
        `${KUN_HARNESSES_PATH}/${encodeURIComponent(harnessId)}/test`,
        'POST',
        JSON.stringify(input),
        options?.signal ? { signal: options.signal } : undefined
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to test harness connection')
        )
      }
      return readRuntimeJson<AdeHarnessTestResult>(
        response.body,
        'runtime returned an invalid harness test result'
      )
    },

    /**
     * Pre-save handshake for a custom ACP definition: the
     * Agent Center gates "save" on this so broken agents are caught early.
     */
    async probeHarnessDefinition(
      input: AdeHarnessProbeDefinitionRequest,
      options?: { signal?: AbortSignal }
    ): Promise<AdeHarnessProbeDefinitionResult> {
      const response = await rendererRuntimeClient.runtimeRequest(
        KUN_HARNESS_PROBE_DEFINITION_TEMPLATE, 'POST', JSON.stringify(input),
        options?.signal ? { signal: options.signal } : undefined
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to probe harness definition')
        )
      }
      return readRuntimeJson<AdeHarnessProbeDefinitionResult>(
        response.body,
        'runtime returned an invalid probe result'
      )
    },

    /**
     * Store a `secretEnv` value in the credential store; only the opaque ref
     * is returned and persisted into settings — the value stays server-side.
     */
    async storeHarnessSecret(value: string): Promise<string> {
      const response = await rendererRuntimeClient.runtimeRequest(
        KUN_HARNESS_SECRETS_TEMPLATE, 'POST', JSON.stringify({ value })
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to store harness secret')
        )
      }
      const body = readRuntimeJson<{ secretRef?: string }>(
        response.body,
        'runtime returned an invalid secret response'
      )
      if (!body.secretRef) {
        throw new Error('runtime returned an invalid secret response')
      }
      return body.secretRef
    },

    /** Release a credential-store secret when a secretEnv row is removed. */
    async deleteHarnessSecret(secretRef: string): Promise<void> {
      const response = await rendererRuntimeClient.runtimeRequest(
        `${KUN_HARNESS_SECRETS_TEMPLATE}/${encodeURIComponent(secretRef)}`,
        'DELETE'
      )
      if (!response.ok) {
        throw runtimeErrorToError(
          readRuntimeError(response.body, 'failed to delete harness secret')
        )
      }
    }
  }
}
