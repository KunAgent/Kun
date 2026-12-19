import { randomBytes } from 'node:crypto'
import type { ClientDependencies } from '@kun/remote-protocol'
import { createRegionalApi } from '@kun/remote-protocol/regional-api'
import { withRelayRouting } from '@kun/remote-protocol/relay-ingress'
import { electronFetch, kunFetch, kunTransport } from './kun-client-http'

declare const __KUN_ROUTE_VERIFY_KEY__: string
const verifyKey = typeof __KUN_ROUTE_VERIFY_KEY__ === 'string' ? __KUN_ROUTE_VERIFY_KEY__ : ''
const anonymousFetch: typeof fetch = (input, init) =>
  electronFetch(input, { ...init, credentials: 'omit', redirect: 'error' })
const regional = createRegionalApi({ fetch: anonymousFetch, randomBytes, verifyKey })

// Keep personal HTTP and WSS choices in one process-wide, credential-free network cache.
export const personalRemoteFetch = regional.routing ? kunTransport(regional.wrap(electronFetch)) : kunFetch
export const routePersonalRelay = (deps: ClientDependencies) =>
  withRelayRouting(deps, regional.routing ? anonymousFetch : electronFetch, regional.routing)
// The standalone controller predates relay negotiation. Older builds must stay on its original path.
export const routeControllerRelay = regional.routing ? routePersonalRelay : undefined
export const resetRegionalApi = () => regional.reset()
