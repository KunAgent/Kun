import { describe, expect, it } from 'vitest'
import { MAX_SSE_FRAME_BUFFER_BYTES, SseFrameScanner } from './sse-frame-scanner'

describe('SseFrameScanner', () => {
  it('preserves mixed delimiters, partial UTF-8 and the trimmed EOF block at every byte split', () => {
    const frames = ['id: 1\r\nevent: delta\r\ndata: "🦊"', ': keepalive', '', 'data: {\ndata: "字": 1}']
    const bytes = Buffer.from(`${frames[0]}\r\n\r\n${frames[1]}\n\n\r\n\r\n${frames[3]}\n\n data: 3\r\n`)
    for (let split = 0; split <= bytes.length; split++) {
      const scanner = new SseFrameScanner()
      expect([...scanner.push(bytes.subarray(0, split)), ...scanner.push(bytes.subarray(split))]).toEqual(frames)
      expect(scanner.finish()).toBe('data: 3')
    }
  })

  it.each(['\n\n', '\r\n\r\n'])('scans one large run of %j frames in order with a partial tail', delimiter => {
    const scanner = new SseFrameScanner()
    const frames = Array.from({ length: 30_000 }, (_, index) => `data: ${index}`)
    const chunk = Buffer.from(frames.join(delimiter) + delimiter + 'data: 30')
    expect([...scanner.push(chunk)]).toEqual(frames)
    expect([...scanner.push(Buffer.from(`000${delimiter}`))]).toEqual(['data: 30000'])
    expect(scanner.finish()).toBe('')
  })

  it('accepts exactly the byte limit in small fragments with a split delimiter and resets for the next frame', () => {
    const scanner = new SseFrameScanner()
    const fragment = Buffer.from('é'.repeat(512))
    for (let i = 0; i < MAX_SSE_FRAME_BUFFER_BYTES / fragment.length; i++) {
      if (!scanner.push(fragment).next().done) throw new Error('premature frame')
    }
    expect([...scanner.push(Buffer.from('\r\n\r'))]).toEqual([])
    const [first, second] = scanner.push(Buffer.from('\ndata: {}\n\n'))
    expect(Buffer.byteLength(first)).toBe(MAX_SSE_FRAME_BUFFER_BYTES)
    expect(second).toBe('data: {}')
  })

  it('rejects a fragmented overflow before EOF, including a non-delimiter prefix at EOF', () => {
    const scanner = new SseFrameScanner()
    const full = Buffer.alloc(MAX_SSE_FRAME_BUFFER_BYTES, 97)
    expect([...scanner.push(full)]).toEqual([])
    expect(() => scanner.push(Buffer.from('x')).next()).toThrow(/SSE frame exceeds/)
    const trailing = new SseFrameScanner()
    expect([...trailing.push(full), ...trailing.push(Buffer.from('\r'))]).toEqual([])
    expect(() => trailing.finish()).toThrow(/SSE frame exceeds/)
  })
})
