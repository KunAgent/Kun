import { expect, it } from 'vitest'
import type { RemoteApi } from '@kun/remote-protocol'
import { controllerKind } from './invoke-dispatch'

it('attributes answers only to the authenticated mobile controller registered for that peer', async () => {
  const api = { request: async () => ({ devices: [
    { id: 'one', platform: 'ios', role: 'controller' },
    { id: 'two', platform: 'android', role: 'controller' },
    { id: 'other', platform: 'web', role: 'controller' },
    { id: 'host', platform: 'ios', role: 'host' }
  ] }) } as unknown as RemoteApi
  for (const id of ['one', 'two']) expect(await controllerKind(api, id)).toBe('mobile')
  for (const id of ['other', 'host', 'missing']) expect(await controllerKind(api, id)).toBeUndefined()
  expect(await controllerKind({ request: async () => { throw Error('offline') } } as unknown as RemoteApi, 'one')).toBeUndefined()
})
