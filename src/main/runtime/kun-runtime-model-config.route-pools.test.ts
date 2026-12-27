import { expect, it } from 'vitest'
import {
  NESTED_ROUTE_PROVIDER_ID,
  normalizeModelProviderSettings,
  projectExecutableModelRoutePools,
  type AppSettingsV1,
  type ModelRoutePoolV1
} from '../../shared/app-settings'
import { modelRoutesForRuntime } from './kun-runtime-model-config'

function pool(
  id: string,
  targetProvider: string,
  targetModel: string
): ModelRoutePoolV1 {
  return {
    id,
    name: id,
    modelId: `${id}-alias`,
    enabled: true,
    strategy: 'priority',
    targets: [{ id: 'member', providerId: targetProvider, modelId: targetModel, enabled: true, weight: 1 }],
    failurePolicy: {
      failoverHttpStatusCodes: [429],
      failoverOnNetworkError: true,
      failoverOnTimeout: true,
      failoverOnAuthError: true
    },
    healthPolicy: { failureThreshold: 3, cooldownMs: 60_000, halfOpenMaxAttempts: 1 }
  }
}

it('drops unresolved aliases at the Runtime boundary and leaves them repairable in Settings', () => {
  const provider = normalizeModelProviderSettings({
    providers: [{ id: 'live', name: 'Live', baseUrl: 'https://models.example', models: ['available'] }],
    routePools: [
      pool('outer', NESTED_ROUTE_PROVIDER_ID, 'inner-alias'),
      pool('inner', NESTED_ROUTE_PROVIDER_ID, 'unresolved-alias'),
      pool('unresolved', 'removed', 'old-model'),
      pool('available', 'live', 'available')
    ]
  })
  const settings = { provider } as AppSettingsV1
  const saved = structuredClone(provider)

  expect(modelRoutesForRuntime(settings.provider).routePools.map((route) => route.id)).toEqual(['available'])
  expect(settings.provider).toEqual(saved)
  expect(projectExecutableModelRoutePools(settings.provider).map((route) => [route.id, route.targets.length]))
    .toEqual([['outer', 1], ['inner', 1], ['unresolved', 0], ['available', 1]])
})
