import { request as httpRequest } from 'node:http'
import { createConnection } from 'node:net'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { startNodeHttpServer } from './node-http-server.js'
import { readJsonBody } from './read-json-body.js'
import { jsonResponse } from './response.js'
import { Router } from './router.js'

function sendRawHttp(port: number, payload: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(payload)
    })
    const chunks: Buffer[] = []
    socket.on('data', (chunk) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    socket.on('error', reject)
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const [head, ...rest] = text.split('\r\n\r\n')
      const statusLine = head?.split('\r\n')[0] ?? ''
      const match = /^HTTP\/\d\.\d\s+(\d{3})/.exec(statusLine)
      resolve({ status: match ? Number(match[1]) : 0, body: rest.join('\r\n\r\n') })
    })
  })
}

function sendHttpWithHeaders(
  port: number,
  options: { method: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method: options.method, path: options.path, headers: options.headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

describe('startNodeHttpServer', () => {
  it('waits for active request handlers before close resolves', async () => {
    const router = new Router()
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    router.add('GET', '/slow', async () => {
      await gate
      return jsonResponse({ done: true })
    })
    const server = await startNodeHttpServer({ router, host: '127.0.0.1', port: 0 })
    const request = fetch(`http://127.0.0.1:${server.port}/slow`).catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 10))
    const close = server.close()
    let closed = false
    void close.then(() => { closed = true })
    await Promise.resolve()
    expect(closed).toBe(false)

    finish()
    await close
    await request
    expect(closed).toBe(true)
  })

  it('logs sanitized context before returning an unexpected internal error', async () => {
    const router = new Router()
    router.add('POST', '/broken', () => {
      const error = new Error('rename metadata.jsonl.compact.tmp failed') as NodeJS.ErrnoException
      error.code = 'EPERM'
      throw error
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const server = await startNodeHttpServer({
      router,
      host: '127.0.0.1',
      port: 0
    })
    try {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/broken?runtimeToken=do-not-log`,
        {
          method: 'POST',
          headers: { authorization: 'Bearer do-not-log' }
        }
      )
      expect(response.status).toBe(500)
      await expect(response.json()).resolves.toEqual({
        code: 'internal_error',
        message: 'Internal server error.'
      })
      expect(log).toHaveBeenCalledWith(
        '[kun-http] unexpected request failure',
        {
          method: 'POST',
          pathname: '/broken',
          error: {
            name: 'Error',
            message: 'rename metadata.jsonl.compact.tmp failed',
            code: 'EPERM'
          }
        }
      )
      expect(JSON.stringify(log.mock.calls)).not.toContain('do-not-log')
    } finally {
      log.mockRestore()
      await server.close()
    }
  })

  it('does not crash when a response stream fails after headers were sent', async () => {
    const router = new Router()
    router.add('GET', '/broken-stream', () => {
      let first = true
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (first) {
            first = false
            controller.enqueue(new TextEncoder().encode('partial'))
            return
          }
          controller.error(new Error('stream failed after headers'))
        }
      }), {
        headers: { 'content-type': 'text/plain' }
      })
    })
    router.add('GET', '/health', () => jsonResponse({ status: 'ok' }))
    const server = await startNodeHttpServer({
      router,
      host: '127.0.0.1',
      port: 0
    })
    try {
      await fetch(`http://127.0.0.1:${server.port}/broken-stream`)
        .then((response) => response.text())
        .catch(() => undefined)
      await expect(fetch(`http://127.0.0.1:${server.port}/health`)
        .then((response) => response.json())).resolves.toEqual({ status: 'ok' })
    } finally {
      await server.close()
    }
  })

  it('does not crash when the client aborts a streaming response mid-body', async () => {
    const router = new Router()
    router.add('GET', '/abort-stream', () => {
      let started = false
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!started) {
            started = true
            controller.enqueue(new TextEncoder().encode('partial'))
            return
          }
          // Intentionally never completes: the client abort is what ends this.
        }
      }), {
        headers: { 'content-type': 'text/plain' }
      })
    })
    router.add('GET', '/health', () => jsonResponse({ status: 'ok' }))
    const server = await startNodeHttpServer({
      router,
      host: '127.0.0.1',
      port: 0
    })
    try {
      const controller = new AbortController()
      const response = await fetch(`http://127.0.0.1:${server.port}/abort-stream`, {
        signal: controller.signal
      })
      const reader = response.body?.getReader()
      await reader?.read()
      controller.abort()
      await reader?.cancel().catch(() => undefined)

      await expect(fetch(`http://127.0.0.1:${server.port}/health`)
        .then((response) => response.json())).resolves.toEqual({ status: 'ok' })
    } finally {
      await server.close()
    }
  })

  it('validates Host headers on loopback servers (400 malformed, 403 non-loopback)', async () => {
    const router = new Router()
    router.add('GET', '/ok', () => jsonResponse({ ok: true }))
    const server = await startNodeHttpServer({ router, host: '127.0.0.1', port: 0 })
    try {
      for (const host of [`127.0.0.1:${server.port}`, `localhost:${server.port}`, `[::1]:${server.port}`]) {
        const res = await sendHttpWithHeaders(server.port, { method: 'GET', path: '/ok', headers: { Host: host } })
        expect(res.status, host).toBe(200)
      }
      for (const host of ['evil.example:18899', 'evil.localhost:18899', '127.0.0.1.nip.io']) {
        const res = await sendHttpWithHeaders(server.port, { method: 'GET', path: '/ok', headers: { Host: host } })
        expect(res.status, host).toBe(403)
        expect(JSON.parse(res.body)).toMatchObject({ code: 'forbidden' })
      }
      const malformed = await sendRawHttp(
        server.port,
        'GET /ok HTTP/1.1\r\nHost: bad host@evil\r\nConnection: close\r\n\r\n'
      )
      expect(malformed.status).toBe(400)
      const emptyHost = await sendRawHttp(
        server.port,
        'GET /ok HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n'
      )
      expect(emptyHost.status).toBe(400)
      const userinfoTarget = await sendRawHttp(
        server.port,
        `GET @evil.example/ok HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`
      )
      expect(userinfoTarget.status).toBe(400)
    } finally {
      await server.close()
    }
  })

  it('rejects disallowed Origin headers on mutating HTTP methods while allowing loopback origins', async () => {
    const router = new Router()
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      router.add(method, '/item', () => jsonResponse({ method }))
    }
    const server = await startNodeHttpServer({ router, host: '127.0.0.1', port: 0 })
    try {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        for (const origin of ['https://evil.example', 'null', 'file://', 'http://evil.localhost:5173']) {
          const denied = await sendHttpWithHeaders(server.port, {
            method,
            path: '/item',
            headers: { Origin: origin }
          })
          expect(denied.status, `${method} ${origin}`).toBe(403)
          expect(JSON.parse(denied.body)).toMatchObject({ code: 'forbidden' })
        }
        const allowed = await sendHttpWithHeaders(server.port, {
          method,
          path: '/item',
          headers: { Origin: 'http://localhost:5173' }
        })
        expect(allowed.status, method).toBe(200)
      }
      // GET with external Origin is not blocked by mutating Origin gate.
      const getRes = await sendHttpWithHeaders(server.port, {
        method: 'GET',
        path: '/item',
        headers: { Origin: 'https://evil.example' }
      })
      expect(getRes.status).toBe(200)
    } finally {
      await server.close()
    }
  })

  it('rejects non-JSON Content-Type (including text/plain;charset=UTF-8) over real HTTP in readJsonBody', async () => {
    const router = new Router()
    router.add('POST', '/json', async (request) => {
      const parsed = await readJsonBody(request)
      return parsed.ok ? jsonResponse(parsed.value) : parsed.response
    })
    const server = await startNodeHttpServer({ router, host: '127.0.0.1', port: 0 })
    try {
      for (const contentType of [
        'text/plain',
        'text/plain;charset=UTF-8',
        'application/x-www-form-urlencoded',
        'multipart/form-data; boundary=abc'
      ]) {
        const res = await sendHttpWithHeaders(server.port, {
          method: 'POST',
          path: '/json',
          headers: { 'Content-Type': contentType },
          body: '{"ok":true}'
        })
        expect(res.status, contentType).toBe(415)
      }
      for (const contentType of ['application/json', 'application/json; charset=utf-8', 'application/problem+json']) {
        const res = await sendHttpWithHeaders(server.port, {
          method: 'POST',
          path: '/json',
          headers: { 'Content-Type': contentType },
          body: '{"ok":true}'
        })
        expect(res.status, contentType).toBe(200)
        expect(JSON.parse(res.body)).toEqual({ ok: true })
      }
      const empty = await sendHttpWithHeaders(server.port, { method: 'POST', path: '/json' })
      expect(empty.status).toBe(200)
      expect(JSON.parse(empty.body)).toEqual({})
    } finally {
      await server.close()
    }
  })

  it('normalizes IPv4-mapped IPv6 loopback Host headers (::ffff:127.0.0.1 and ::ffff:7f00:1) and rejects control chars', async () => {
    const dispatchInProcess = (
      server: Awaited<ReturnType<typeof startNodeHttpServer>>,
      input: { method: string; url: string; headers: Record<string, string> }
    ): Promise<{ status: number; body: string }> => new Promise((resolve) => {
      let status = 200
      const chunks: Buffer[] = []
      const req = Object.assign(Readable.from([]), {
        method: input.method,
        url: input.url,
        headers: input.headers,
        socket: { remoteAddress: '::ffff:127.0.0.1' }
      })
      const res = {
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        setHeader: () => undefined,
        writeHead(code: number) {
          status = code
          res.headersSent = true
          return res
        },
        write(chunk: Buffer | string) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          return true
        },
        end(chunk?: Buffer | string) {
          if (chunk !== undefined) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          res.writableEnded = true
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') })
        },
        once: () => undefined,
        off: () => undefined,
        removeListener: () => undefined,
        destroy: () => { res.destroyed = true }
      }
      server.server.emit('request', req as never, res as never)
    })

    const router = new Router()
    router.add('GET', '/ok', () => jsonResponse({ ok: true }))
    router.add('POST', '/ok', () => jsonResponse({ ok: true }))
    for (const bindHost of ['::ffff:127.0.0.1', '::ffff:7f00:1'] as const) {
      const server = await startNodeHttpServer({ router, host: bindHost, port: 0 })
      try {
        for (const host of [`[::ffff:127.0.0.1]:${server.port}`, `[::ffff:7f00:1]:${server.port}`]) {
          const res = await dispatchInProcess(server, { method: 'GET', url: '/ok', headers: { host } })
          expect(res.status, `${bindHost} <- ${host}`).toBe(200)
        }
        const allowedOrigin = await dispatchInProcess(server, {
          method: 'POST',
          url: '/ok',
          headers: { host: `[::ffff:127.0.0.1]:${server.port}`, origin: 'http://[::ffff:7f00:1]:5173' }
        })
        expect(allowedOrigin.status, bindHost).toBe(200)

        const otherLoopback = await dispatchInProcess(server, {
          method: 'GET',
          url: '/ok',
          headers: { host: `[::ffff:127.0.0.2]:${server.port}` }
        })
        expect(otherLoopback.status, bindHost).toBe(403)

        const leadingZeroPort = await dispatchInProcess(server, {
          method: 'GET',
          url: '/ok',
          headers: { host: '[::ffff:127.0.0.1]:080' }
        })
        expect(leadingZeroPort.status, bindHost).toBe(400)

        for (const code of [0x00, 0x01, 0x1f, 0x7f]) {
          const ctrl = await dispatchInProcess(server, {
            method: 'GET',
            url: '/ok',
            headers: { host: `127.0.0.1${String.fromCharCode(code)}:${server.port}` }
          })
          expect(ctrl.status, `${bindHost} ctrl=${code}`).toBe(400)
        }
      } finally {
        await server.close()
      }
    }
  })
})
