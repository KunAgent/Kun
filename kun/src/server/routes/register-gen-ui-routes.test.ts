import { expect, it, vi } from 'vitest'
import { Router } from '../router.js'
import type { ServerRuntime } from './server-runtime.js'
import { registerGenUiRoutes } from './register-gen-ui-routes.js'

const id = `gw_${'a'.repeat(64)}`
const other = `gw_${'b'.repeat(64)}`
function setup() {
  const router = new Router()
  const readState = vi.fn(async () => [
    { widgetId: other, state: { modelContent: 'sibling' } },
    { widgetId: id, state: { modelContent: { angle: 30 }, privateContent: { note: 'private' } }, updatedAt: '2026-10-19T00:00:00Z' }
  ])
  registerGenUiRoutes(router, { runtimeToken: 'test', genUi: { store: { readState } },
    threadStore: { get: async (thread: string) => thread === 'lab' } } as unknown as ServerRuntime)
  async function get(thread: string, widget: string, token = 'test') {
    const path = `/v1/threads/${thread}/gen-ui/state/${widget}`
    const route = router.match('GET', path)!
    return route.handler(new Request('http://localhost' + path, { headers: { authorization: `Bearer ${token}` } }), route)
  }
  return { get, readState }
}

it('projects only a single widget’s model content in its owner thread', async () => {
  const { get, readState } = setup()
  const result = await get('lab', id)
  expect(readState).toHaveBeenCalledWith('lab')
  expect(JSON.parse(String(result.body))).toEqual({ widgetId: id, updatedAt: '2026-10-19T00:00:00Z', modelContent: { angle: 30 } })
  expect(JSON.parse(String((await get('lab', `gw_${'c'.repeat(64)}`)).body))).toMatchObject({ modelContent: null, updatedAt: null })
})

it('rejects unauthorized reads, unknown threads and invalid ids before reading state', async () => {
  const { get, readState } = setup()
  expect((await get('lab', id, 'wrong')).status).toBe(401)
  expect((await get('missing', id)).status).toBe(404)
  expect((await get('lab', 'x')).status).toBe(400)
  expect(readState).not.toHaveBeenCalled()
})
