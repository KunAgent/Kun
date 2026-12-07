import { expect, it, vi } from 'vitest'
import { RequestBudget, type Frame } from '@kun/remote-protocol'
import type { MobileLinkScope } from '../../shared/mobile-link-scopes'
import { dispatchMobileInvoke } from './invoke-dispatch'

const SCOPES: MobileLinkScope[] = ['personal', 'desktop.view', 'desktop.control']
const TERMINAL_DESCRIPTORS = ['terminal.list', 'terminal.open', 'terminal.attach', 'terminal.write', 'terminal.resize', 'terminal.close']
  .map((operation) => ({ operation, schemaVersion: 1, resourceKind: 'terminal', supported: true,
    enabled: true, authorized: true, online: true, allowedActions: ['control'] }))

/**
 * The terminal backend is probed lazily, so the first catalog after a phone
 * connects must wait for that probe instead of advertising no terminal.
 */
it('waits for the lazy terminal backend before the first catalog advertises terminal.v1', async () => {
  let ready = false
  let releaseProbe!: () => void
  const probe = new Promise<void>((resolve) => { releaseProbe = resolve })
  const order: string[] = []
  const request = vi.fn(async () => ({
    ok: true,
    status: 200,
    body: JSON.stringify({ capabilities: ['code'], capabilityDescriptors: [] })
  }))
  const terminal = {
    whenReady: vi.fn(() => {
      order.push('whenReady')
      return probe.then(() => { ready = true })
    }),
    descriptors: vi.fn(() => {
      order.push('descriptors')
      return ready ? TERMINAL_DESCRIPTORS : []
    }),
    capabilities: vi.fn(() => {
      order.push('capabilities')
      return ready ? ['terminal.v1'] : []
    })
  }
  const sent: Frame[] = []
  const deps = {
    link: { lease: async () => ({ request }), terminal },
    owner: 'owner',
    filePeers: new Set<string>(),
    requestBudget: new RequestBudget(),
    totalRequestBudget: new RequestBudget(),
    subscriptions: {},
    authorizationRemaining: () => 60_000,
    terminalAuthorizationRemaining: () => 60_000,
    send: (frame: Frame) => sent.push(frame)
  } as unknown as Parameters<typeof dispatchMobileInvoke>[4]

  const dispatched = dispatchMobileInvoke(
    { kind: 'invoke', id: 'catalog',
      payload: { method: 'catalog.get', params: {}, requestId: 'catalog', expiresAt: Date.now() + 60_000 } },
    'phone',
    { id: 'grant', syncKey: 'grant', scopes: SCOPES },
    () => true,
    deps
  )

  // The probe is still pending, so the catalog answer must not be released yet.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(0)

  releaseProbe()
  await dispatched

  expect(sent).toHaveLength(1)
  expect(sent[0]!.payload).toMatchObject({ capabilities: expect.arrayContaining(['terminal.v1']) })
  expect(sent[0]!.payload.capabilityDescriptors).toContainEqual(
    expect.objectContaining({ operation: 'terminal.open' })
  )
  expect(order).toEqual(['whenReady', 'descriptors', 'capabilities'])
})
