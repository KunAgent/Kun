import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n'
import type { ToolBlock } from '../../agent/types'
import { invalidateSharedHtmlFrameThumbnail, shareHtmlFrameThumbnail } from '../design/canvas/html-frame/shared-html-frame-thumbnails'
import { DesignBoardThumbnails } from './DesignBoardThumbnails'
import { TurnArtifacts } from './TurnArtifacts'

const screens = Array.from({ length: 9 }, (_, index) => {
  const artifactId = String(index + 1).padStart(8, '0')
  return { artifactId, name: `Board ${index + 1}`, relativePath: `.kun-design/220e630f/${artifactId}/v1.html`, width: 1000, height: 800 }
})
function design(id: string, title = 'Model picker'): ToolBlock {
  return {
    kind: 'tool', id, summary: 'design_open', status: 'success',
    meta: { toolName: 'design_open', designOpenRequest: {
      status: 'ready', requestId: 'design_0123456789abcdef', documentId: '220e630f',
      title, screenCount: screens.length, screens
    } }
  }
}
const base: ComponentProps<typeof TurnArtifacts> = {
  threadId: 'thread', turnId: 'first', workspaceRoot: '/gallery', live: false, readOnly: false,
  designBlocks: [design('v1'), design('v2')], reportBlocks: [], deckBlocks: [], fileBlocks: [], documents: []
}
let renderer: ReactTestRenderer
function render(props: Partial<typeof base> = {}): void {
  const view = createElement(TurnArtifacts, { ...base, ...props })
  act(() => { renderer = create(view) })
}
function toggle() {
  return renderer.root.findByType('section').findAllByType('button')[0]
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key)
  })
})
afterEach(() => {
  act(() => renderer?.unmount())
  invalidateSharedHtmlFrameThumbnail('/gallery', screens[2].relativePath)
  vi.unstubAllGlobals()
})

describe('TurnArtifacts', () => {
  it('omits the entire disclosure for text-only replies', () => {
    render({ designBlocks: [] })
    expect(renderer.toJSON()).toBeNull()
  })

  it('features one merged design with three board slots and the remaining count', () => {
    render()
    expect(renderer.root.findByType('section').props['data-turn-artifacts']).toBe(1)
    const tiles = renderer.root.findByType(DesignBoardThumbnails).findAllByType('span').filter(node => node.props.title)
    expect(tiles.map(tile => tile.props.title)).toEqual(['Board 1', 'Board 2', 'Board 3'])
    expect(tiles[2].findAllByType('span').some(node => node.children.join('') === '+6')).toBe(true)
    expect(renderer.root.findAllByType('iframe')).toHaveLength(0)
    expect(renderer.root.findAllByType('img')).toHaveLength(0)
  })

  it('keeps one card when the same document is renamed during a turn', () => {
    render({ designBlocks: [design('v1'), design('v2', 'Revised picker')] })
    expect(renderer.root.findByType('section').props['data-turn-artifacts']).toBe(1)
    expect(renderer.root.findAllByType(DesignBoardThumbnails)).toHaveLength(1)
  })

  it('updates the thumbnail only for the matching workspace and board', () => {
    const path = screens[2].relativePath
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII='
    act(() => { renderer = create(createElement(DesignBoardThumbnails, { screens, workspaceRoot: '/gallery' })) })
    act(() => shareHtmlFrameThumbnail('/gallery', path, png))
    expect(renderer.root.findByType('img').props.src).toBe(png)
    act(() => renderer.update(createElement(DesignBoardThumbnails, { screens, workspaceRoot: '/other' })))
    expect(renderer.root.findAllByType('img')).toHaveLength(0)
  })

  it('persists only the folded turn, including across live to settled and remount', () => {
    render({ live: true })
    expect(toggle().props['aria-expanded']).toBe(true)
    act(() => toggle().props.onClick())
    act(() => renderer.update(createElement(TurnArtifacts, base)))
    expect(renderer.root.findByProps({ id: toggle().props['aria-controls'] }).props.inert).toBe(true)
    expect(toggle().findAllByType('span').some(node => node.props.title === 'Design · 9 boards')).toBe(true)
    act(() => renderer.unmount())
    render()
    expect(toggle().props['aria-expanded']).toBe(false)
    for (const change of [{ turnId: 'second' }, { threadId: 'other' }]) {
      act(() => renderer.update(createElement(TurnArtifacts, { ...base, ...change })))
      expect(toggle().props['aria-expanded']).toBe(true)
    }
    act(() => renderer.update(createElement(TurnArtifacts, base)))
    expect(toggle().props['aria-expanded']).toBe(false)
    act(() => toggle().props.onClick())
    act(() => renderer.unmount())
    render()
    expect(toggle().props['aria-expanded']).toBe(true)
  })

  it('uses compact rows for mixed results and leaves actions independent from the toggle', () => {
    const onPreview = vi.fn()
    const file = { name: 'notes.pdf', path: 'notes.pdf', kind: 'pdf', extension: 'PDF' } as const
    render({ documents: [file], onPreview })
    expect(renderer.root.findAllByType(DesignBoardThumbnails)).toHaveLength(0)
    expect(renderer.root.findByType('section').props['data-turn-artifacts']).toBe(2)
    act(() => renderer.root.findAllByType('button').find(button => button.props['aria-label']?.includes(file.name))!.props.onClick())
    expect(onPreview).toHaveBeenCalledWith(file, '/gallery')
    expect(toggle().props['aria-expanded']).toBe(true)
  })
})
