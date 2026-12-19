import { describe, expect, it } from 'vitest'
import { DesktopInputArbiter } from './input-arbiter'
describe('DesktopInputArbiter', () => {
  it('never grants human input while AI input is executing, and keeps the reverse boundary', () => {
    const arbiter = new DesktopInputArbiter(), release = arbiter.beginAi()
    expect(() => arbiter.acquire('human')).toThrow('DESKTOP_BUSY')
    release(); release(); arbiter.acquire('human')
    expect(() => arbiter.beginAi()).toThrow('HUMAN_CONTROL_ACTIVE')
    arbiter.release('other'); expect(() => arbiter.acquire('other')).toThrow('DESKTOP_BUSY')
    arbiter.release('human'); expect(() => arbiter.beginAi()).not.toThrow()
  })
})

it('does not grant another AI or remote input during a kundive action', () => {
  const arbiter = new DesktopInputArbiter()
  const endChat = arbiter.beginAi()
  expect(() => arbiter.beginAi(true)).toThrow('DESKTOP_BUSY')
  endChat()
  const release = arbiter.beginAi(true)
  expect(() => arbiter.acquire('human')).toThrow('DESKTOP_BUSY')
  expect(() => arbiter.beginAi()).toThrow('DESKTOP_BUSY')
  expect(() => arbiter.beginAi(true)).toThrow('DESKTOP_BUSY')
  release()
  const next = arbiter.beginAi(true)
  release()
  expect(() => arbiter.beginAi()).toThrow('DESKTOP_BUSY')
  next()
  arbiter.acquire('human')
  expect(() => arbiter.beginAi(true)).toThrow('HUMAN_CONTROL_ACTIVE')
})
