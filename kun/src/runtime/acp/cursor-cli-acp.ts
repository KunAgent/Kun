import { AcpJsonRpc } from './acp-jsonrpc.js'
import {
  ACP_AGENT_METHODS, AcpConfigOptionSchema, AcpLoadSessionResultSchema,
  acpConfigOptionValues, type AcpConfigOption
} from './acp-schema.js'
import { parseAcpLegacyModels } from './acp-legacy-models.js'

// Cursor otherwise enumerates only exploded variants, which may be empty even
// for an authenticated account with base models. Use the same dialect for
// readiness, discovery and real turns (including session/load).
export const cursorPickerCapabilities = { _meta: { parameterizedModelPicker: true } }

function cursorChoices(raw: unknown) {
  const choices = new Map<string, { value: string; name: string; configOptions?: AcpConfigOption[] }>()
  if (!raw || typeof raw !== 'object' || !('models' in raw) || !Array.isArray(raw.models)) return []
  for (const row of raw.models) {
    if (!row || typeof row.value !== 'string' || !row.value.trim() || choices.has(row.value)) continue
    const parameters = AcpConfigOptionSchema.array().safeParse(row.configOptions)
    choices.set(row.value, {
      value: row.value, name: typeof row.name === 'string' && row.name.trim() ? row.name : row.value,
      ...(parameters.success ? { configOptions: parameters.data } : {})
    })
  }
  return [...choices.values()]
}

/** Cursor's extension is read-only. Never switch a model to discover a model. */
export class CursorCliAcpRpc extends AcpJsonRpc {
  override async request<T = unknown>(
    method: string, params: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<T> {
    const started = Date.now()
    const raw = await super.request<T>(method, params, options)
    if (method !== ACP_AGENT_METHODS.sessionNew && method !== ACP_AGENT_METHODS.sessionLoad) return raw
    const parsed = AcpLoadSessionResultSchema.safeParse(raw)
    if (!parsed.success) return raw
    const session = parsed.data
    const selector = session.configOptions?.find(option => option.category === 'model')
    if (selector && (selector.type !== 'select' || acpConfigOptionValues(selector).some(id => id.trim()))) return raw
    const legacy = parseAcpLegacyModels(session.models)
    if (legacy?.availableModels.length) {
      // An empty modern selector must not mask a usable legacy selector at dispatch.
      return selector ? { ...session, configOptions: session.configOptions?.filter(o => o !== selector) } as T : raw
    }
    const timeoutMs = Math.min(4_000, (options.timeoutMs ?? 30_000) - (Date.now() - started))
    if (timeoutMs <= 0) return raw
    try {
      const choices = cursorChoices(await super.request('cursor/list_available_models', {}, { ...options, timeoutMs }))
      if (!choices.length) return raw
      if (selector?.type === 'select') {
        selector.options = choices
        return session as T
      }
      // With no config selector, selection still has to pass session/set_model.
      // Never invent a current model or claim that the first entry is default.
      return { ...session, models: {
        currentModelId: legacy?.currentModelId,
        availableModels: choices.map(({ value, name, configOptions }) => ({ modelId: value, name, configOptions }))
      } } as T
    } catch (error) {
      if (this.closed || options.signal?.aborted) throw error
      // Older releases may not implement the extension. Keep native default usable.
      return raw
    }
  }
}
