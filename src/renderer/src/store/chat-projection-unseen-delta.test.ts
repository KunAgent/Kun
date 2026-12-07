import { describe, expect, it } from 'vitest'
import { unseenDeltaText } from './chat-projection-reducer-support'
import type { ChatBlock } from '../agent/types'

const assistantBlock = (text: string): ChatBlock => ({
  kind: 'assistant',
  id: 'assistant_1',
  text
})

const delta = (text: string, deltaOffset?: number) => ({
  text,
  kind: 'agent_message' as const,
  itemId: 'assistant_1',
  ...(deltaOffset === undefined ? {} : { deltaOffset })
})

describe('unseenDeltaText appends', () => {
  it('returns an append at the projected end without re-projecting the text', () => {
    const blocks = [assistantBlock('Hello there')]
    expect(unseenDeltaText(delta('!', 11), blocks, '', 'assistant_1')).toBe('!')
  })

  it('counts the live buffer when it belongs to the same item', () => {
    expect(unseenDeltaText(delta('!', 5), [], 'Hello', 'assistant_1')).toBe('!')
  })

  it('still drops a full reply redelivered at the tip offset', () => {
    const blocks = [assistantBlock('Hello world')]
    expect(unseenDeltaText(delta('Hello world', 11), blocks, '', 'assistant_1')).toBe('')
  })

  it('still trims a cumulative snapshot delivered at the projected end', () => {
    expect(unseenDeltaText(delta('Hello world', 5), [], 'Hello', 'assistant_1')).toBe(' world')
  })

  it('still drops a fragment that contradicts the projected offset', () => {
    const blocks = [assistantBlock('Hello')]
    expect(unseenDeltaText(delta('Jello', 1), blocks, '', 'assistant_1')).toBe('')
  })
})
