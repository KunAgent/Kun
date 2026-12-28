import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { HarnessProcess } from './harness-process.js'
import { JsonlTransport } from './jsonl-transport.js'
import { JsonRpcPeer } from './jsonrpc-peer.js'

function fixture(maxFrameBytes = 32) {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const diagnostic = vi.fn()
  const transport = new JsonlTransport({ stdout, stdin, exit: new Promise(() => {}) } as unknown as HarnessProcess,
    { maxFrameBytes, diagnostic })
  const values: unknown[] = []
  transport.onFrame(value => values.push(value))
  return { stdout, transport, diagnostic, values }
}

describe('native JSONL framing', () => {
  it('handles split UTF-8, exact byte limits and multiple frames in a single packet', () => {
    const message = { text: '你好😀' }
    const raw = JSON.stringify(message)
    const { stdout, values, diagnostic } = fixture(Buffer.byteLength(raw))
    for (const byte of Buffer.from(raw + '\r\n')) stdout.write(Buffer.from([byte]))
    stdout.write('\n' + raw + '\n' + raw + '\n')
    expect(values).toEqual([message, message, message])
    expect(diagnostic).not.toHaveBeenCalled()
  })

  it('checks entire lines, drops through LF once per oversized frame and never interprets its suffix', () => {
    const { stdout, values, diagnostic } = fixture(16)
    stdout.write('"' + '文'.repeat(9) + '"\n{"ok":1}\n')
    stdout.write('X'.repeat(20))
    stdout.write('Y'.repeat(20))
    stdout.write('{"late":1}\n{"ok":2}\n')
    expect(values).toEqual([{ ok: 1 }, { ok: 2 }])
    expect(diagnostic).toHaveBeenCalledTimes(2)
  })

  it('does not leak a malformed payload into diagnostics and continues at the next boundary', () => {
    const { stdout, values, diagnostic } = fixture()
    stdout.write('{"text":"private-fragment\n{"ok":true}\n')
    expect(diagnostic).toHaveBeenCalledOnce()
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-fragment')
    expect(values).toEqual([{ ok: true }])
  })

  it('settles outstanding requests on stdout close without waiting for child exit', async () => {
    const { stdout, transport, values } = fixture()
    const closed = vi.fn()
    transport.onClose(closed)
    const peer = new JsonRpcPeer(transport)
    const pending = peer.request('example').catch(error => error)
    stdout.write('{"incomplete":')
    stdout.emit('close')
    expect(transport.closed).toBe(true)
    stdout.emit('data', '1}\n{"late":1}\n')
    stdout.emit('end')
    expect(values).toEqual([])
    expect(closed).toHaveBeenCalledOnce()
    await expect(pending).resolves.toMatchObject({ code: 'connection_closed' })
  })
})
