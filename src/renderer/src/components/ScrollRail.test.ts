import { describe, expect, it } from 'vitest'
import { railGeometry } from './ScrollRail'

describe('scroll rail', () => {
  it('leaves room to drag in a menu with little overflow', () => {
    const menu = railGeometry(208, 209, 1, true)
    expect(menu.size).toBeCloseTo(136)
    expect(menu.offset + menu.size).toBeCloseTo(menu.track)
  })

  it('keeps long chats draggable and clamps overscroll at both ends', () => {
    const chat = railGeometry(608, 200000, 300000, false)
    expect(chat.size).toBe(24)
    expect(chat.offset).toBe(chat.travel)
    expect(railGeometry(608, 200000, -100, false).offset).toBe(0)
  })

  it('handles collapsed or non-overflowing views', () => {
    expect(railGeometry(0, 0, 0, true).offset).toBe(0)
    expect(railGeometry(300, 250, 0, false).range).toBe(0)
  })
})
