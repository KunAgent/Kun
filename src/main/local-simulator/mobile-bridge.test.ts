import { expect, it, vi } from 'vitest'
import { executeStep, invokeMobile, bindMobile, selectNode } from './mobile-bridge'
const node = { label:'Start', identifier:'go', role:'button', x:0, y:0, width:.5, height:.1, enabled:true }
const step = { action:'tap', source:'tree', target:'go', expect:'Done' } as const
it('stops before tapping if manual control takes over while observing', async () => {
  let active = true
  const tap = vi.fn()
  await expect(executeStep(step, async () => { active = false; return [node] }, tap, () => active)).rejects.toThrow('SESSION_ENDED')
  expect(tap).not.toHaveBeenCalled()
})
it('requires unique enabled targets within a row', () => {
  const nodes = [{ ...node, row:1 }, { ...node, row:2 }]
  expect(() => selectNode(nodes, step)).toThrow()
  expect(selectNode(nodes, { ...step, row:2 })).toEqual(nodes[1])
  expect(() => selectNode([{ ...node, enabled:false }], step)).toThrow()
})
it('verifies a change after exactly one tap', async () => {
  const tap = vi.fn()
  const read = vi.fn().mockResolvedValueOnce([node]).mockResolvedValue([{ ...node, label:'Done' }])
  expect(await executeStep(step, read, tap, () => true)).toMatchObject({ok:true})
  expect(tap).toHaveBeenCalledTimes(1)
})
it('does not invoke a revoked handler', async () => {
  const handler = vi.fn()
  const revoke = bindMobile(handler)
  revoke()
  expect((await invokeMobile('thread', step, new AbortController().signal)).ok).toBe(false)
  expect(handler).not.toHaveBeenCalled()
})
