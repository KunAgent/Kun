import { AcpRegistry } from '../../acp-registry/service.js'
import { createProxyFetch } from '../../adapters/model/proxy-fetch.js'
import { RegistrySelection } from '../../contracts/acp-registry.js'
import { isRuntimeTokenAuthorized } from '../auth.js'
import { isLoopbackHost } from '../loopback-host.js'
import { readJsonBody } from '../read-json-body.js'
import { jsonResponse } from '../response.js'
import type { Router } from '../router.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'

function registry(runtime: ServerRuntime): AcpRegistry {
  const policy = runtime.harnesses?.installNetwork?.()
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy ||
    (policy?.source === 'system' ? policy.proxyUrl : undefined)
  if (!proxy && policy?.source === 'explicit-required') throw new Error('Explicit proxy required')
  return new AcpRegistry(proxy ? createProxyFetch(proxy) ?? fetch : fetch)
}

export function registerAcpRegistryRoutes(router: Router, runtime: ServerRuntime): void {
  const check = (request: Request) => {
    if (!isRuntimeTokenAuthorized(request.headers, runtime.runtimeToken)) return ERRORS.unauthorized()
    if (!isLoopbackHost(request.headers.get('x-kun-remote-address') ?? '')) return ERRORS.forbidden()
    if (new URL(request.url).search) return ERRORS.validation('Unexpected ACP registry parameters')
    return undefined
  }
  router.add('GET', '/v1/acp-registry', async request => {
    const error = check(request)
    if (error) return error
    try { return jsonResponse(await registry(runtime).list(request.signal)) }
    catch { return ERRORS.unavailable('ACP Registry unavailable or invalid') }
  })
  let busy = false
  router.add('POST', '/v1/acp-registry/prepare', async request => {
    const error = check(request)
    if (error) return error
    const body = await readJsonBody(request, 1024)
    if (!body.ok) return body.response
    const selection = RegistrySelection.safeParse(body.value)
    if (!selection.success) return ERRORS.validation('Invalid ACP Registry confirmation')
    if (busy) return ERRORS.conflict('Another ACP install is in progress')
    busy = true
    try { return jsonResponse(await registry(runtime).prepare(selection.data, runtime.info().dataDir, request.signal)) }
    catch { return ERRORS.validation('Could not fetch or verify the selected ACP release') }
    finally { busy = false }
  })
}
