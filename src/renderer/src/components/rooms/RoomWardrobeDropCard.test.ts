import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createKunWardrobe, type KunWardrobeDrop } from '@shared/rooms-api'
import { RemoteWardrobeDropCard, RoomWardrobeDropCard } from './RoomWardrobeDropCard'
import { acceptWardrobe } from './room-wardrobe'

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('../../store/focus-mode-store', () => ({ useFocusModeStore: (read: (state: { enabled: boolean }) => unknown) => read({ enabled: false }) }))

afterEach(() => { vi.unstubAllGlobals() })

describe('wardrobe drop presentation', () => {
  it.each(['guest', 'account'] as const)('hides a real matching %s drop on desktop but retains it on other clients', (mode) => {
    const createdAt = new Date().toISOString()
    const drop: KunWardrobeDrop = { id: 'reward', kind: 'item', rarity: 'common', item: { category: 'prop', id: 'book' }, duplicate: false,
      feathers: 0, runId: 'run', createdAt, roomId: 'room', source: 'room' }
    acceptWardrobe({ mode, revision: 1, wardrobe: { ...createKunWardrobe(1), pending: [drop] },
      guestHints: [{ id: 'hint', roomId: 'room', createdAt }] })
    const selector = mode === 'guest' ? 'data-wardrobe-guest-drop="hint"' : 'data-wardrobe-drop="reward"'
    const scope = { roomId: 'room' }

    vi.stubGlobal('window', { kunGui: { isRemoteWeb: false } })
    expect(renderToStaticMarkup(createElement(RemoteWardrobeDropCard, scope))).toBe('')
    expect(renderToStaticMarkup(createElement(RoomWardrobeDropCard, scope))).toContain(selector)
    vi.stubGlobal('window', { kunGui: { isRemoteWeb: true } })
    expect(renderToStaticMarkup(createElement(RemoteWardrobeDropCard, scope))).toContain(selector)
  })
})
