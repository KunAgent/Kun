import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PersonalTelegramTransport,
  pollTelegramPairing,
  startTelegramPairing,
  telegramBotIdFromToken
} from './personal-agent-im-telegram'

const TOKEN = '123456789:' + 'A'.repeat(35)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('personal-agent-im-telegram', () => {
  const transports: PersonalTelegramTransport[] = []
  afterEach(async () => {
    for (const transport of transports.splice(0)) await transport.stop()
  })

  it('extracts numeric botId and creates a deep-link pairing URL advancing past stale updates', async () => {
    expect(telegramBotIdFromToken(TOKEN)).toBe('123456789')
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      calls.push({ url: input, body })
      if (input.endsWith('/getMe')) {
        return jsonResponse({ ok: true, result: { id: 123456789, username: 'kun_test_bot' } })
      }
      return jsonResponse({ ok: true, result: [{ update_id: 41, message: { message_id: 1, chat: { id: 9, type: 'private' } } }] })
    })

    const started = await startTelegramPairing(TOKEN, undefined, fetcher)
    expect(started.botId).toBe('123456789')
    expect(started.botUsername).toBe('kun_test_bot')
    expect(started.offset).toBe(42)
    expect(started.nonce).toMatch(/^kun_[A-Za-z0-9_-]{24}$/)
    expect(started.url).toBe(`https://t.me/kun_test_bot?start=${started.nonce}`)
    expect(calls[1].body).toEqual({ offset: -1, timeout: 0, allowed_updates: ['message'] })
  })

  it('rejects groups, bots, wrong nonces, and wrong mentions during pairing, then verifies exact private /start nonce', async () => {
    const nonce = 'kun_AbCdEfGhIjKlMnOpQrStUvWx'
    const fetcher = vi.fn(async () => jsonResponse({
      ok: true,
      result: [
        { update_id: 50, message: { message_id: 1, chat: { id: -100, type: 'group' }, from: { id: 77, is_bot: false }, text: `/start ${nonce}` } },
        { update_id: 51, message: { message_id: 2, chat: { id: 77, type: 'private' }, from: { id: 77, is_bot: true }, text: `/start ${nonce}` } },
        { update_id: 52, message: { message_id: 3, chat: { id: 77, type: 'private' }, from: { id: 77, is_bot: false }, text: '/start wrong_nonce' } },
        { update_id: 53, message: { message_id: 4, chat: { id: 77, type: 'private' }, from: { id: 77, is_bot: false }, text: `/start@other_bot ${nonce}` } },
        { update_id: 54, message: { message_id: 5, chat: { id: 88, type: 'private' }, from: { id: 88, is_bot: false }, text: `/start@kun_test_bot ${nonce}` } },
        { update_id: 55, message: { message_id: 6, chat: { id: 88, type: 'private' }, from: { id: 88, is_bot: false }, text: 'first follow-up message' } }
      ]
    }))

    const result = await pollTelegramPairing({ botToken: TOKEN, botUsername: 'kun_test_bot', nonce, offset: 50 }, undefined, fetcher)
    // Offset stops right after the matching /start (54 -> 55) so the follow-up message 55 is preserved for live transport.
    expect(result).toEqual({ done: true, ownerId: '88', chatId: '88', offset: 55 })
  })

  it('delivers only owner private messages, skips pairing echoes, sends plain text chunks, and stops cleanly', async () => {
    let polls = 0
    const sent: Array<Record<string, unknown>> = []
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (input.endsWith('/sendMessage')) {
        sent.push(body)
        return jsonResponse({ ok: true, result: { message_id: 900 } })
      }
      polls += 1
      if (polls === 1) {
        expect(body.offset).toBe(55)
        return jsonResponse({
          ok: true,
          result: [
            { update_id: 55, message: { message_id: 10, chat: { id: 99, type: 'private' }, from: { id: 99, is_bot: false }, text: 'stranger' } },
            { update_id: 56, message: { message_id: 11, chat: { id: 88, type: 'private' }, from: { id: 88, is_bot: false }, text: '/start kun_AbCdEfGhIjKlMnOpQrStUvWx' } },
            { update_id: 57, message: { message_id: 12, chat: { id: 88, type: 'private' }, from: { id: 88, is_bot: false }, text: 'Run tests' } }
          ]
        })
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    const received: Array<{ id: string; text: string; updateId: number }> = []
    const onError = vi.fn()
    const transport = new PersonalTelegramTransport({
      fetcher,
      onError,
      onMessage: (id, message) => { received.push({ id, text: message.text, updateId: message.updateId }) }
    })
    transports.push(transport)

    await transport.sync([{ id: 'conn-1', botToken: TOKEN, ownerId: '88', initialOffset: 55 }])
    await vi.waitFor(() => expect(received).toEqual([{ id: 'conn-1', text: 'Run tests', updateId: 57 }]))

    const sendRes = await transport.sendText('conn-1', '88', 'Result <ok>')
    expect(sendRes).toEqual({ ok: true })
    expect(sent).toEqual([{ chat_id: '88', text: 'Result <ok>', disable_web_page_preview: true }])
    expect(onError).not.toHaveBeenCalled()

    await transport.sync([])
    expect(await transport.sendText('conn-1', '88', 'after stop')).toEqual({ ok: false })
  })
})
