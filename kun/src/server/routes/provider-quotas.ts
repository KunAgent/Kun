import { ProviderQuotaTargetIdSchema } from '../../contracts/provider-quota.js'
import { jsonResponse, type JsonResponse } from '../response.js'
import type { ProviderQuotaService } from '../../services/provider-quota-service.js'
import { ERRORS } from './runtime-error.js'

export async function listProviderQuotas(
  service: Pick<ProviderQuotaService, 'list'>,
  request: Request
): Promise<JsonResponse> {
  // `?refresh=1` is the manual GUI refresh path: it bypasses the shared TTL
  // cache; plain polls reuse cached entries.
  const params = new URL(request.url).searchParams
  const forceRefresh = params.get('refresh') === '1'
  const targets = params.getAll('providerId')
  if (params.get('cachedOnly') === '1') {
    if (forceRefresh || targets.length) return ERRORS.validation('A cached preview cannot refresh or target a provider.')
    return jsonResponse(await service.list({ cachedOnly: true }))
  }
  if (targets.length > 0) {
    const target = ProviderQuotaTargetIdSchema.safeParse(targets[0])
    if (targets.length !== 1 || !target.success) {
      return ERRORS.validation('Expected one valid providerId.')
    }
    return jsonResponse(await service.list({ providerId: target.data, forceRefresh }))
  }
  return jsonResponse(await service.list(forceRefresh ? { forceRefresh: true } : undefined))
}
