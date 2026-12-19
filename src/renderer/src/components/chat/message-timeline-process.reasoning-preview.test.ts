import { createElement, createRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSection } from './message-timeline-process-grouping'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} }
}))
vi.mock('../../product-analytics/work-presentation', () => ({
  useWorkPresentation: () => ({ ref: { current: null } })
}))

import { StreamedPlainText } from './StreamedInlineText'
import { ProcessSectionRow } from './message-timeline-process'

describe('ProcessSectionRow live reasoning preview', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    if (renderer) await act(async () => renderer?.unmount())
    renderer = undefined
  })

  const activeSection: ProcessSection = {
    id: 'exec-1',
    kind: 'execution',
    blocks: [
      { kind: 'tool', id: 't1', summary: 'Edit file', status: 'success', toolKind: 'file_change' },
      {
        kind: 'reasoning',
        id: 'live-reasoning',
        text: '**Step 1**\nChecking remaining edge cases in batch 3\nUpdating tests now'
      }
    ]
  }

  it('shows a collapsed reasoning preview while active and processing, and hides it after settling', async () => {
    const viewportRef = createRef<HTMLDivElement>()
    await act(async () => {
      renderer = create(createElement(ProcessSectionRow, {
        section: activeSection,
        processing: true,
        singleReasoningSection: false,
        workspaceRoot: '/workspace',
        viewportRef
      }))
    })

    const preview = renderer!.root.findByProps({ 'data-live-reasoning-preview': true })
    const inline = preview.findByType(StreamedPlainText)
    expect(inline.props.unit).toBe('grapheme')
    expect(inline.props.streaming).toBe(true)
    const visible = inline.findByType('span').children.join('')
    expect(visible).toContain('Checking remaining edge cases in batch 3')
    expect(visible).toContain('Updating tests now')

    await act(async () => {
      renderer!.update(createElement(ProcessSectionRow, {
        section: activeSection,
        processing: false,
        singleReasoningSection: false,
        workspaceRoot: '/workspace',
        viewportRef
      }))
    })
    expect(renderer!.root.findAllByProps({ 'data-live-reasoning-preview': true })).toHaveLength(0)
  })
})
