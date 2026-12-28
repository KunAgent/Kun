import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { RoomDirectImConnections } from './RoomDirectImConnections'

// Exercise both builds while verifying the real shared protocol exports top-bar pairing patterns.
const desktop = vi.hoisted(() => ({ legacy: false }))
vi.mock('@shared/personal-agent-im', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    get directImCard() { return desktop.legacy ? undefined : actual.directImCard },
    get telegramTokenPattern() { return desktop.legacy ? undefined : actual.telegramTokenPattern }
  }
})
const request = vi.fn()
const token = { value: '' }
let tree: ReactTestRenderer
const render = (roomId: string) => createElement(RoomDirectImConnections, { key: roomId, roomId, name: 'Kun' })
const button = (name: string) => tree.root.findAllByType('button').find(node => node.props['aria-label'] === name || node.children.includes(name))!
const click = async (name: string) => { await act(async () => { button(name).props.onClick() }) }
const qr = () => ({ status: 'qr', url: 'https://example.org/pair', attemptId: 'code1', interval: 3, expiresAt: Date.now() + 60000 })
const target = { roomId: 'here', provider: 'weixin', cardId: 'existing', connectionId: 'id1' }
const open = async () => {
  await act(async () => { tree = create(render('here'), { createNodeMock: node => node.type === 'input' ? token : null }) })
  await act(async () => { tree.root.findByType('button').props.onClick() })
}
beforeEach(async () => {
  await i18n.changeLanguage('en')
  desktop.legacy = false
  vi.useFakeTimers()
  token.value = ''
  request.mockReset().mockImplementation(async ({ action }) => action === 'targets'
    ? { status: 'targets', targets: [{ ...target, roomId: 'other' }] }
    : action === 'start' || action === 'startTelegram' ? qr() : { status: 'pending' })
  vi.stubGlobal('window', { kunGui: { personalAgentIm: request } })
})
afterEach(() => { act(() => tree?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals() })

it('requires an updated desktop before asking for a secret on legacy builds', async () => {
  desktop.legacy = true
  await open(); await click('Connect Telegram')
  expect(tree.root.findAllByType('input')).toHaveLength(0)
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('Update and restart')
})

it.each([['WeChat', 'weixin', false], ['Feishu', 'feishu', false], ['Lark', 'feishu', true]] as const)('starts %s only on consent and cancels when switching rooms', async (app, provider, isLark) => {
  await open()
  await click(provider === 'weixin' ? 'Connect WeChat' : 'Connect Feishu / Lark')
  if (isLark) await click('Lark')
  expect(request.mock.calls.every(([input]) => input.action === 'targets')).toBe(true)
  await click(`Get ${app} QR code`)
  const cardId = request.mock.calls.at(-1)![0].cardId
  expect(cardId).toMatch(new RegExp(`^direct_${provider}_[0-9a-f-]{36}$`))
  expect(request).toHaveBeenCalledWith({ action: 'start', roomId: 'here', cardId, isLark })
  expect(tree.root.findAllByProps({ className: 'im-code' })).toHaveLength(1)
  await act(async () => tree.update(render('next')))
  expect(request).toHaveBeenCalledWith({ action: 'cancel', roomId: 'here', cardId, attemptId: 'code1' })
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(request.mock.calls.some(([input]) => input.action === 'poll')).toBe(false)
})

it('rejects malformed tokens locally and never surfaces raw Telegram errors', async () => {
  await open(); await click('Connect Telegram')
  token.value = 'invalid'
  await click('Get Telegram QR code')
  expect(token.value).toBe('')
  expect(request.mock.calls.every(([input]) => input.action === 'targets')).toBe(true)
  const secret = '123:' + 'z'.repeat(35)
  token.value = secret
  request.mockRejectedValueOnce(new Error(secret))
  await click('Request a new code')
  expect(token.value).toBe('')
  expect(JSON.stringify(tree.toJSON())).not.toContain(secret)
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toContain('Pairing failed')
})

it('stops polling on cancel after a pending scan', async () => {
  await open(); await click('Connect WeChat'); await click('Get WeChat QR code')
  await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
  await click('Cancel pairing')
  await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
  const actions = request.mock.calls.map(([input]) => input.action).filter(action => action !== 'targets')
  expect(actions).toEqual(['start', 'poll', 'cancel'])
  expect(button('Connect WeChat')).toBeTruthy()
})

it('clears the Telegram secret and returns to the connected list after verification', async () => {
  await open(); await click('Connect Telegram')
  expect(tree.root.findByType('input').props.type).toBe('password')
  const botToken = '123:' + 'x'.repeat(35)
  token.value = botToken
  await click('Get Telegram QR code')
  expect(token.value).toBe('')
  const cardId = request.mock.calls.at(-1)![0].cardId
  expect(request).toHaveBeenCalledWith({ action: 'startTelegram', roomId: 'here', cardId, botToken })
  expect(JSON.stringify(tree.toJSON())).not.toContain(botToken)
  request.mockResolvedValueOnce({ status: 'connected', connectionId: 'id1' }).mockResolvedValueOnce({ status: 'targets', targets: [{ ...target, provider: 'telegram', cardId }] })
  await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
  expect(request).toHaveBeenCalledWith({ action: 'poll', roomId: 'here', cardId, attemptId: 'code1' })
  expect(button('Manage Telegram')).toBeTruthy()
  expect(request.mock.calls.some(([input]) => input.action === 'cancel')).toBe(false)
})

it('drops expired codes and cancels a late response after closing', async () => {
  await open(); await click('Connect WeChat')
  request.mockResolvedValueOnce({ ...qr(), expiresAt: Date.now() + 1000 })
  await click('Get WeChat QR code')
  await act(async () => { await vi.advanceTimersByTimeAsync(1200) })
  expect(tree.root.findAllByProps({ className: 'im-code' })).toHaveLength(0)
  let release!: (value: ReturnType<typeof qr>) => void
  request.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  await click('Request a new code')
  const cardId = request.mock.calls.at(-1)![0].cardId
  await click('Close')
  await act(async () => release({ ...qr(), attemptId: 'late' }))
  expect(request).toHaveBeenCalledWith({ action: 'cancel', roomId: 'here', cardId, attemptId: 'late' })
})

it('manages a legacy card without a new proposal, and requires confirmation to disconnect', async () => {
  await i18n.changeLanguage('zh')
  let connected = true
  request.mockImplementation(async ({ action, progress }) => {
    if (action === 'targets') return { status: 'targets', targets: connected ? [target] : [] }
    if (action === 'disconnect') { connected = false; return { status: 'disconnected' } }
    return { status: 'connected', connectionId: 'id1', progress }
  })
  await open(); await click('管理 微信')
  await act(async () => tree.root.findByProps({ role: 'switch' }).props.onChange({ target: { checked: false } }))
  expect(request).toHaveBeenCalledWith({ action: 'progress', roomId: 'here', cardId: 'existing', connectionId: 'id1', progress: false })
  await click('断开连接'); expect(connected).toBe(true)
  await click('确认断开'); expect(connected).toBe(false)
  expect(button('连接 微信')).toBeTruthy()
})
