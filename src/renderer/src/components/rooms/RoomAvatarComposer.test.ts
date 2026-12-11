import { createElement, useState, type ReactElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  KUN_AVATAR_DEFAULT_PARTS, KUN_AVATAR_PRESETS, KUN_AVATAR_CATALOG, KUN_AVATAR_SCENES, getKunAvatarConflicts, createKunWardrobe,
  type KunWardrobe, type RoomAvatarReference
} from '@shared/rooms-api'
import { RoomAvatarComposer, editableKunAvatarParts } from './RoomAvatarComposer'
import { avatarItemLayers } from './RoomAvatarItemArt'
import { RoomAvatarPicker } from './RoomAvatarPicker'
import { RoomUserAvatarEditor } from './RoomUserAvatarEditor'

const mocks = vi.hoisted(() => ({ request: vi.fn(), save: vi.fn(), cache: vi.fn(),
  mode: 'account', wardrobe: null as KunWardrobe | null, profile: {
  revision: 7, profile: { avatar: { kind: 'builtin', id: 'coder' } }
} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' },
  t: (key: string, values?: { parts?: string }) => values?.parts ? `${key}: ${values.parts}` : key }) }))
vi.mock('./RoomAvatar', () => ({ RoomAvatar: (props: { avatar?: RoomAvatarReference; label: string }) =>
  createElement('span', { 'data-avatar': props.avatar, 'aria-label': props.label }) }))
vi.mock('./RoomModal', () => ({ RoomModal: ({ children }: { children: ReactNode }) => createElement('div', { role: 'dialog' }, children) }))
vi.mock('./rooms-client', () => ({ roomsRequest: mocks.request, roomRequestId: () => 'save-avatar-id' }))
vi.mock('./room-uploaded-avatar', () => ({ cacheRoomAvatar: mocks.cache }))
vi.mock('./room-user-profile', () => ({ saveRoomUserProfile: mocks.save }))
vi.mock('./agent-client', () => ({ useAgentResource: () => ({ data: mocks.profile }) }))
// Dressing up needs a signed-in account (a guest sees a sign-in card instead); these tests exercise the editor itself,
// so they stand in for a signed-in user whose wardrobe locks nothing.
vi.mock('./room-wardrobe', async (importOriginal) => ({ ...await importOriginal<typeof import('./room-wardrobe')>(),
  useWardrobe: () => ({ mode: mocks.mode, unlockAll: !mocks.wardrobe, wardrobe: mocks.wardrobe, revision: 1, error: '', loaded: true }),
  canChangeKunAppearance: () => true, requireKunAppearanceLogin: () => true }))

let renderer: ReactTestRenderer
const button = (label: string) => renderer.root.findAllByType('button').find((node) =>
  node.props['aria-label'] === label || node.children.includes(label))!
const preview = () => renderer.root.findByType(RoomAvatarComposer).props.avatar as RoomAvatarReference | null | undefined
const changeCategory = (category: string) => act(() => renderer.root.findByProps({ 'data-avatar-tab': category }).props.onClick())
const click = (label: string) => act(() => button(label).props.onClick())
async function mount(node: ReactElement) { await act(async () => { renderer = create(node) }) }

beforeEach(() => { vi.clearAllMocks(); mocks.mode = 'account'; mocks.wardrobe = null; vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
afterEach(() => { if (renderer) act(() => renderer.unmount()); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function ComposerHarness({ initial }: { initial: RoomAvatarReference }) {
  const [avatar, setAvatar] = useState<RoomAvatarReference | null>(initial)
  return createElement(RoomAvatarComposer, { id: 'agent', label: 'Agent', avatar, onChange: setAvatar, onUpload: vi.fn() })
}

describe('layered avatar editor drafts', () => {
  it.each([false, true])('shows rewards only on remote web (%s) without removing avatar controls', async (remote) => {
    vi.stubGlobal('window', { kunGui: { isRemoteWeb: remote } })
    mocks.wardrobe = { ...createKunWardrobe(1), feathers: 40, roles: [KUN_AVATAR_PRESETS[0].id] }
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange: vi.fn() }))
    click('roomsAvatarChoose')
    const check = () => {
      const buttons = renderer.root.findAllByType('button')
      expect(buttons.some((node) => node.props['data-shelf-open'] === 'ten')).toBe(remote)
      expect(buttons.some((node) => node.props['data-locked'] === true)).toBe(remote)
      expect(button('roomsAvatarUpload')).toBeDefined()
      expect(button('agentsSave')).toBeDefined()
    }
    check()
    await act(async () => renderer.update(createElement(RoomUserAvatarEditor, { onClose: vi.fn() })))
    check()
  })

  it('gives desktop guests a sign-in action without linking them to retired rewards', async () => {
    mocks.mode = 'guest'
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange: vi.fn() }))
    click('roomsAvatarChoose')
    expect(button('kunAccountGuestSignIn')).toBeDefined()
    expect(renderer.root.findAllByProps({ 'data-wardrobe-guest': true })).toHaveLength(0)
  })
  it('keeps a builtin intact on open and discards edits when cancelled', async () => {
    const onChange = vi.fn(), initial: RoomAvatarReference = { kind: 'builtin', id: 'coder' }
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', avatar: initial, onChange }))
    click('roomsAvatarChoose')
    expect(preview()).toEqual(initial)
    click(KUN_AVATAR_PRESETS[0].label.en)
    expect(preview()?.kind).toBe('composed')
    expect(onChange).not.toHaveBeenCalled()
    click('roomsCancel')
    expect(onChange).not.toHaveBeenCalled()
    click('roomsAvatarChoose')
    expect(preview()).toEqual(initial)
  })

  it('applies the composed draft only when saved, with all 30 presets available', async () => {
    const onChange = vi.fn()
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange }))
    click('roomsAvatarChoose')
    expect(renderer.root.findAllByProps({ className: 'rooms-avatar-composer-option' })).toHaveLength(30)
    click(KUN_AVATAR_PRESETS[4].label.en)
    expect(onChange).not.toHaveBeenCalled()
    await act(async () => { button('agentsSave').props.onClick() })
    expect(onChange).toHaveBeenCalledWith({ kind: 'composed', version: 1, parts: KUN_AVATAR_PRESETS[4].parts })
    expect(mocks.request).not.toHaveBeenCalled()
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
  })

  it('starts editing a legacy builtin from its matching preset and keeps its other accessories', async () => {
    const original = KUN_AVATAR_PRESETS.find((preset) => preset.id === 'coder')!.parts
    await mount(createElement(ComposerHarness, { initial: { kind: 'builtin', id: 'coder' } }))
    changeCategory('color')
    click('Mint')
    expect(preview()).toEqual({ kind: 'composed', version: 1, parts: { ...original, color: 'mint' } })
    expect(editableKunAvatarParts(null, 'user', true)).toEqual(KUN_AVATAR_DEFAULT_PARTS)
  })

  it('keeps the newly selected accessory and announces incompatible items removed', async () => {
    await mount(createElement(ComposerHarness, { initial: { kind: 'composed', version: 1,
      parts: { ...KUN_AVATAR_DEFAULT_PARTS, glasses: 'square' } } }))
    changeCategory('headwear')
    click('Space helmet')
    expect(preview()).toMatchObject({ parts: { headwear: 'astronaut-helmet' } })
    expect((preview() as { parts: object }).parts).not.toHaveProperty('glasses')
    expect(renderer.root.findByProps({ role: 'status' }).children.join('')).toContain('roomsAvatarGlasses')
    changeCategory('glasses')
    click('Square glasses')
    expect((preview() as { parts: object }).parts).not.toHaveProperty('headwear')
    expect(renderer.root.findByProps({ role: 'status' }).children.join('')).toContain('roomsAvatarHeadwear')
    click('roomsAvatarNone')
    expect((preview() as { parts: object }).parts).not.toHaveProperty('glasses')
  })

  it('randomizes to a legal draft and restores the existing default only on save', async () => {
    const onChange = vi.fn()
    vi.spyOn(Math, 'random').mockReturnValue(0.3)
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange }))
    click('roomsAvatarChoose'); click('roomsAvatarRandom')
    const generated = preview()
    expect(generated?.kind).toBe('composed')
    if (generated?.kind === 'composed') expect(getKunAvatarConflicts(generated.parts)).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
    click('roomsAvatarReset')
    expect(preview()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    await act(async () => { button('agentsSave').props.onClick() })
    expect(onChange).toHaveBeenCalledWith(undefined)
  })

  it('previews and saves illustrated scenes while preserving the outfit and valid custom color control', async () => {
    await mount(createElement(ComposerHarness, { initial: { kind: 'composed', version: 1,
      parts: { ...KUN_AVATAR_DEFAULT_PARTS, outfit: 'red-scarf' } } }))
    changeCategory('bg')
    for (const scene of KUN_AVATAR_SCENES) expect(button(scene.label.en)).toBeDefined()
    act(() => button('Sunset bay').props.onPointerEnter())
    expect(preview()).toMatchObject({ parts: { bg: '#f7f5ef' } })
    click('Sunset bay')
    expect(preview()).toMatchObject({ parts: { bg: 'scene:sunset-bay', outfit: 'red-scarf' } })
    expect(renderer.root.findByProps({ type: 'color' }).props.value).toBe('#f7f5ef')
    click('roomsAvatarTransparent')
    expect(preview()).toMatchObject({ parts: { bg: 'transparent', outfit: 'red-scarf' } })
  })

  it('shows all six registered expression choices', async () => {
    await mount(createElement(ComposerHarness, { initial: { kind: 'composed', version: 1, parts: KUN_AVATAR_DEFAULT_PARTS } }))
    changeCategory('face')
    for (const face of KUN_AVATAR_CATALOG.face) {
      click(face.label.en)
      expect(preview()).toMatchObject({ parts: { face: face.id } })
    }
  })

  it('uses dedicated inventory icons including whole clothes, never body layers', () => {
    for (const category of ['headwear', 'glasses', 'outfit', 'prop'] as const) {
      for (const part of KUN_AVATAR_CATALOG[category]) {
        expect(avatarItemLayers(category, part.id)).toEqual([`icon/${category}/${part.id}`])
      }
    }
    expect(avatarItemLayers('outfit', 'unknown')).toEqual([])
  })

  it('supports transparent and custom backgrounds without changing accessories', async () => {
    await mount(createElement(ComposerHarness, { initial: { kind: 'composed', version: 1,
      parts: { ...KUN_AVATAR_DEFAULT_PARTS, outfit: 'red-scarf' } } }))
    changeCategory('bg'); click('roomsAvatarTransparent')
    expect(preview()).toMatchObject({ parts: { bg: 'transparent', outfit: 'red-scarf' } })
    act(() => renderer.root.findByProps({ type: 'color' }).props.onChange({ target: { value: '#ABCDEF' } }))
    expect(preview()).toMatchObject({ parts: { bg: '#abcdef', outfit: 'red-scarf' } })
  })
})

describe('user avatar editor persistence', () => {
  it('uses the same composer on the phone panel and does not save on cancel', async () => {
    const onClose = vi.fn()
    await mount(createElement(RoomUserAvatarEditor, { variant: 'panel', onClose }))
    click(KUN_AVATAR_PRESETS[1].label.en)
    click('roomsCancel')
    expect(onClose).toHaveBeenCalledOnce()
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('saves the composed user avatar with the original revision and publishes the saved profile', async () => {
    const onClose = vi.fn(), preset = KUN_AVATAR_PRESETS[2]
    const saved = { ...mocks.profile, revision: 8, profile: { avatar: { kind: 'composed', version: 1, parts: preset.parts } } }
    mocks.save.mockResolvedValueOnce(saved)
    await mount(createElement(RoomUserAvatarEditor, { onClose }))
    click(preset.label.en)
    await act(async () => { button('agentsSave').props.onClick() })
    // Saving goes through saveRoomUserProfile, which publishes the saved profile and syncs the account look.
    expect(mocks.save).toHaveBeenCalledWith({
      avatar: saved.profile.avatar, expectedRevision: 7, clientRequestId: 'save-avatar-id'
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('retains the draft and reports a version conflict without closing', async () => {
    const onClose = vi.fn()
    mocks.save.mockRejectedValueOnce(new Error('revision_conflict'))
    await mount(createElement(RoomUserAvatarEditor, { variant: 'panel', onClose }))
    click('roomsAvatarRestoreKun')
    await act(async () => { button('agentsSave').props.onClick() })
    expect(mocks.save.mock.calls[0][0].avatar).toBeNull()
    expect(renderer.root.findByProps({ role: 'alert' }).children.join('')).toContain('revision_conflict')
    expect(onClose).not.toHaveBeenCalled()
    expect(button('agentsSave').props.disabled).toBe(false)
  })
})

describe('avatar photo drafts', () => {
  function mockPhoto() {
    const bitmap = { width: 400, height: 200, close: vi.fn() }
    const context = { fillRect: vi.fn(), drawImage: vi.fn(), fillStyle: '' }
    const canvas = { width: 256, height: 256, getContext: () => context, toDataURL: () => 'data:image/jpeg;base64,cropped-photo' }
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
    vi.stubGlobal('document', { createElement: () => canvas })
    return { bitmap, canvas, context }
  }
  async function uploadPhoto() {
    await act(async () => renderer.root.findByProps({ type: 'file' }).props.onChange({ target: {
      files: [{ type: 'image/png', size: 1200 }], value: 'photo.png'
    } }))
  }

  it('previews and center crops a photo locally, uploading only when the draft is saved', async () => {
    const { bitmap, context } = mockPhoto(), onChange = vi.fn()
    const result = { avatar: { kind: 'uploaded', attachmentId: 'photo-id' }, image: { dataBase64: 'saved-photo' } }
    mocks.request.mockResolvedValueOnce(result)
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange }))
    click('roomsAvatarChoose')
    await uploadPhoto()
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 100, 0, 200, 200, 0, 0, 256, 256)
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(renderer.root.findByType('img').props.src).toBe('data:image/jpeg;base64,cropped-photo')
    expect(mocks.request).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
    await act(async () => { button('agentsSave').props.onClick() })
    expect(mocks.request).toHaveBeenCalledWith('/v1/rooms/avatars', 'POST', { dataBase64: 'cropped-photo', mimeType: 'image/jpeg' })
    expect(mocks.cache).toHaveBeenCalledWith('photo-id', result.image)
    expect(onChange).toHaveBeenCalledWith(result.avatar)
  })

  it('does not upload a discarded photo', async () => {
    mockPhoto()
    await mount(createElement(RoomAvatarPicker, { id: 'agent', label: 'Agent', onChange: vi.fn() }))
    click('roomsAvatarChoose')
    await uploadPhoto()
    click('roomsCancel')
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('keeps photo crop controls working and releases the bitmap when a preset replaces it', async () => {
    const { bitmap, context, canvas } = mockPhoto()
    await act(async () => { renderer = create(createElement(RoomUserAvatarEditor, { variant: 'panel', onClose: vi.fn() }), {
      createNodeMock: (element) => element.type === 'canvas' ? canvas : null
    }) })
    await uploadPhoto()
    expect(context.drawImage).toHaveBeenLastCalledWith(bitmap, 100, 0, 200, 200, 0, 0, 256, 256)
    act(() => renderer.root.findAllByProps({ type: 'range' })[0].props.onChange({ target: { value: '100' } }))
    expect(context.drawImage).toHaveBeenLastCalledWith(bitmap, 200, 0, 200, 200, 0, 0, 256, 256)
    click(KUN_AVATAR_PRESETS[0].label.en)
    expect(bitmap.close).toHaveBeenCalledOnce()
    expect(renderer.root.findAllByType('canvas')).toHaveLength(0)
    expect(preview()?.kind).toBe('composed')
    expect(mocks.request).not.toHaveBeenCalled()
  })
})

describe('dress-up studio interactions', () => {
  const wearing = (initial: Partial<typeof KUN_AVATAR_DEFAULT_PARTS> & Record<string, string>) =>
    mount(createElement(ComposerHarness, { initial: { kind: 'composed', version: 1, parts: { ...KUN_AVATAR_DEFAULT_PARTS, ...initial } } }))
  const parts = () => (preview() as { parts: Record<string, string> }).parts

  it('wears an item on click and takes it off on a second click', async () => {
    await wearing({})
    changeCategory('headwear')
    click('Wizard hat')
    expect(parts().headwear).toBe('wizard-hat')
    expect(button('Wizard hat').props['aria-pressed']).toBe(true)
    click('Wizard hat')
    expect(parts()).not.toHaveProperty('headwear')
  })

  it('tries an item on while hovered without changing the draft', async () => {
    await wearing({ outfit: 'red-scarf' })
    changeCategory('glasses')
    act(() => button('Round gold glasses').props.onPointerEnter())
    expect(renderer.root.findAllByProps({ className: 'rooms-avatar-stage-badge' })).toHaveLength(1)
    expect(parts()).not.toHaveProperty('glasses')
    act(() => button('Round gold glasses').props.onPointerLeave())
    expect(renderer.root.findAllByProps({ className: 'rooms-avatar-stage-badge' })).toHaveLength(0)
  })

  it('shows worn items in slots that open their tab or take the item off', async () => {
    await wearing({ headwear: 'beret', prop: 'quill' })
    const slots = renderer.root.findAllByProps({ className: 'rooms-avatar-slot-open' })
    expect(slots).toHaveLength(4)
    expect(renderer.root.findAllByProps({ className: 'rooms-avatar-slot-remove' })).toHaveLength(2)
    act(() => slots[3]!.props.onClick())
    expect(renderer.root.findByProps({ 'data-avatar-tab': 'prop' }).props['aria-selected']).toBe(true)
    act(() => renderer.root.findAllByProps({ className: 'rooms-avatar-slot-remove' })[0]!.props.onClick())
    expect(parts()).not.toHaveProperty('headwear')
    expect(parts().prop).toBe('quill')
  })

  it('moves between wardrobe tabs with the arrow keys', async () => {
    await wearing({})
    const tablist = renderer.root.findByProps({ role: 'tablist' }), focus = vi.fn()
    const key = (name: string) => ({ key: name, preventDefault: vi.fn(), currentTarget: { querySelector: () => ({ focus }) } })
    act(() => tablist.props.onKeyDown(key('ArrowRight')))
    expect(focus).toHaveBeenCalledOnce()
    expect(renderer.root.findByProps({ 'data-avatar-tab': 'headwear' }).props['aria-selected']).toBe(true)
    act(() => tablist.props.onKeyDown(key('ArrowLeft')))
    act(() => tablist.props.onKeyDown(key('ArrowLeft')))
    expect(renderer.root.findByProps({ 'data-avatar-tab': 'bg' }).props['aria-selected']).toBe(true)
  })
})
