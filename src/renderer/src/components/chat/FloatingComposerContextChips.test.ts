import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesignComposerContext } from '../../design/design-composer-context'
import { FloatingComposerContextChips } from './FloatingComposerContextChips'

const quoteChip: DesignComposerContext = {
  id: 'workspace-selection-context:test',
  kind: 'document-quote',
  label: 'weekly-report.docx',
  removable: true,
  quote: {
    pageStart: 1,
    pageEnd: 1,
    charCount: 23,
    text: 'The complete selected passage'
  }
}

describe('FloatingComposerContextChips', () => {
  let dom: JSDOM
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    dom = new JSDOM('<!doctype html><html><body></body></html>')
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('Node', dom.window.document.createTextNode('').constructor)
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    dom.window.close()
    vi.unstubAllGlobals()
  })

  it('keeps quote text collapsed until the compact source chip is opened', async () => {
    const onRemove = vi.fn()
    const t = (key: string, values?: unknown): string => {
      const record = values as Record<string, number> | undefined
      if (key === 'composerDocumentQuotePage') return `Page ${record?.page}`
      if (key === 'composerDocumentQuoteCharacters') return `${record?.count} characters`
      return key
    }
    await act(async () => {
      renderer = create(createElement(FloatingComposerContextChips, {
        chips: [quoteChip],
        onRemove,
        t
      }))
    })

    expect(JSON.stringify(renderer!.toJSON())).not.toContain('The complete selected passage')
    const chipButton = renderer!.root.findByProps({ 'data-document-quote-chip': true })
    expect(chipButton.props['aria-expanded']).toBe(false)
    await act(async () => chipButton.props.onClick())
    expect(JSON.stringify(renderer!.toJSON())).toContain('The complete selected passage')

    await act(async () => renderer!.root.findByProps({
      'aria-label': 'composerRemoveContext'
    }).props.onClick())
    expect(onRemove).toHaveBeenCalledWith(quoteChip.id)
  })

  it('clamps long reply quotes without overriding the clamp display and scrolls only when expanded', async () => {
    const text = 'A long reply\n\n'.repeat(60) + 'x'.repeat(700)
    const chip: DesignComposerContext = {
      id: 'quote-1',
      kind: 'message-quote',
      label: 'assistant',
      removable: true,
      messageQuote: { text, role: 'assistant', truncated: false }
    }
    const onRemove = vi.fn()
    await act(async () => {
      renderer = create(createElement(FloatingComposerContextChips, {
        chips: [chip], onRemove, t: (key) => key
      }))
    })

    const toggle = renderer!.root.findByProps({ title: 'messageQuoteExpand' })
    const previewClasses = (): string[] => toggle.find(
      node => node.type === 'span' && node.children[0] === text
    ).props.className.split(/\s+/)
    const collapsed = previewClasses()
    expect(toggle.props['aria-expanded']).toBe(false)
    expect(collapsed).toContain('line-clamp-2')
    expect(collapsed).not.toContain('block')
    expect(collapsed).toContain('max-h-[2lh]')

    await act(async () => toggle.props.onClick())
    expect(toggle.props['aria-expanded']).toBe(true)
    expect(previewClasses()).toEqual(expect.arrayContaining(['block', 'max-h-44', 'overflow-y-auto']))
    expect(previewClasses()).not.toContain('line-clamp-2')

    await act(async () => toggle.props.onClick())
    expect(previewClasses()).toEqual(collapsed)
    await act(async () => renderer!.root.findByProps({ 'aria-label': 'messageQuoteRemove' }).props.onClick())
    expect(onRemove).toHaveBeenCalledWith(chip.id)
  })

  it('renders tray reference chips and reveals their hover preview card', async () => {
    const onRemove = vi.fn()
    const trayChip: DesignComposerContext = {
      id: 'workspace-selection-context:tray1',
      kind: 'tray-reference',
      label: '#2 Verify session UI',
      removable: true,
      trayReference: {
        targetKind: 'todo',
        targetId: 'todo_2',
        badge: '#2',
        title: 'Verify session UI',
        statusLabel: 'In progress',
        tone: 'running',
        note: 'Checking hover tooltip',
        stepIndex: 2,
        totalSteps: 4
      }
    }
    await act(async () => {
      renderer = create(createElement(FloatingComposerContextChips, {
        chips: [trayChip],
        onRemove,
        t: (key) => key
      }))
    })

    expect(JSON.stringify(renderer!.toJSON())).toContain('#2')
    expect(JSON.stringify(renderer!.toJSON())).toContain('Verify session UI')
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('Checking hover tooltip')

    const wrapper = renderer!.root.findByProps({ 'data-tray-reference-chip': 'todo' })
    await act(async () => wrapper.props.onMouseEnter())
    expect(JSON.stringify(renderer!.toJSON())).toContain('Checking hover tooltip')
    expect(JSON.stringify(renderer!.toJSON())).toContain('In progress')

    await act(async () => renderer!.root.findByProps({
      'aria-label': 'composerRemoveContext'
    }).props.onClick())
    expect(onRemove).toHaveBeenCalledWith(trayChip.id)
  })
})
