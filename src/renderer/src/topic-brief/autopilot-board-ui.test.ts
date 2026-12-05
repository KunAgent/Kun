import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  canAcceptComposerFileDrop,
  routeComposerFileDrop
} from '../components/chat/composer-file-drop'
import {
  BUILTIN_RIGHT_PANEL_IDS,
  normalizeStoredRightPanelId
} from '../extensions/contribution-ids'
import {
  BOARD_TASK_REFERENCE_SCHEME,
  parseBoardTaskReferenceHref,
  rehypeBoardTaskReferences
} from '../lib/board-task-references'
import {
  cardKanbanPhase,
  groupProjectBoardCardsByKanbanPhase,
  selectVisibleProjectBoardCards
} from '../project-board/project-board-selectors'
import {
  DEFAULT_PROJECT_BOARD_FILTERS,
  PROJECT_BOARD_DRAG_MIME,
  type ProjectBoardCard
} from '../project-board/project-board-types'

function makeCard(overrides: Partial<ProjectBoardCard> & Pick<ProjectBoardCard, 'id'>): ProjectBoardCard {
  return {
    kind: 'agent_dispatch',
    workspaceRoot: '/repo',
    title: overrides.id,
    description: '',
    status: 'pending',
    category: 'feature',
    priority: null,
    archived: false,
    updatedAt: '2026-10-01T00:00:00.000Z',
    source: { label: 'Dispatch' },
    ...overrides
  }
}

describe('Autopilot & split Kanban board UI helpers', () => {
  it('registers builtin:right-panel-board and normalizes legacy board id', () => {
    expect(normalizeStoredRightPanelId('board')).toBe(BUILTIN_RIGHT_PANEL_IDS.board)
    expect(normalizeStoredRightPanelId(BUILTIN_RIGHT_PANEL_IDS.board)).toBe(BUILTIN_RIGHT_PANEL_IDS.board)
  })

  it('groups cards into 4 Kanban phases and filters by topic threadId and #seq search', () => {
    const cards: ProjectBoardCard[] = [
      makeCard({
        id: 'dispatch:1',
        title: 'Auth refactor',
        status: 'pending',
        phase: 'pending',
        source: { label: 'Dispatch', seq: 1, threadId: 'thr_a', agentName: 'Codex' }
      }),
      makeCard({
        id: 'dispatch:2',
        title: 'API routes',
        status: 'in_progress',
        phase: 'in_progress',
        source: { label: 'Dispatch', seq: 2, threadId: 'thr_a', agentName: 'Claude' }
      }),
      makeCard({
        id: 'dispatch:3',
        title: 'DB schema question',
        status: 'in_progress',
        phase: 'needs_confirmation',
        source: { label: 'Dispatch', seq: 12, threadId: 'thr_a', waitingOnYou: true }
      }),
      makeCard({
        id: 'dispatch:4',
        title: 'Other topic task',
        status: 'completed',
        phase: 'completed',
        source: { label: 'Dispatch', seq: 13, threadId: 'thr_b', integrated: true }
      })
    ]

    const topicOnly = selectVisibleProjectBoardCards({
      cards,
      searchQuery: '',
      filters: DEFAULT_PROJECT_BOARD_FILTERS,
      archived: false,
      threadId: 'thr_a'
    })
    expect(topicOnly.map((c) => c.id)).toEqual(['dispatch:1', 'dispatch:2', 'dispatch:3'])

    const grouped = groupProjectBoardCardsByKanbanPhase(cards)
    expect(grouped.pending.map((c) => c.id)).toEqual(['dispatch:1'])
    expect(grouped.in_progress.map((c) => c.id)).toEqual(['dispatch:2'])
    expect(grouped.needs_confirmation.map((c) => c.id)).toEqual(['dispatch:3'])
    expect(grouped.completed.map((c) => c.id)).toEqual(['dispatch:4'])
    expect(cardKanbanPhase(cards[2]!)).toBe('needs_confirmation')

    const bySeq = selectVisibleProjectBoardCards({
      cards,
      searchQuery: '#12',
      filters: DEFAULT_PROJECT_BOARD_FILTERS,
      archived: false
    })
    expect(bySeq.map((c) => c.id)).toEqual(['dispatch:3'])
  })

  it('routes dragged board cards into composer structured references', () => {
    const onAddBoardCardReferences = vi.fn()
    const payload = JSON.stringify({
      workspaceRoot: '/repo',
      status: 'in_progress',
      cardIds: ['dispatch:12'],
      cards: [{
        id: 'dispatch:12',
        seq: 12,
        title: 'DB schema question',
        status: 'needs_confirmation',
        agentName: 'Codex'
      }]
    })
    const source = {
      types: [PROJECT_BOARD_DRAG_MIME],
      getData: (format: string) => (format === PROJECT_BOARD_DRAG_MIME ? payload : '')
    }
    const options = {
      canPickAttachment: false,
      canPickLocalFileReference: false,
      canAddFileReference: true,
      workspaceRoot: '/repo',
      onAddBoardCardReferences
    }

    expect(canAcceptComposerFileDrop(source, options)).toBe(true)
    expect(routeComposerFileDrop(source, options)).toBe(true)
    expect(onAddBoardCardReferences).toHaveBeenCalledWith([{
      id: 'dispatch:12',
      seq: 12,
      title: 'DB schema question',
      status: 'needs_confirmation',
      agentName: 'Codex'
    }])
  })

  it('links standalone #seq tokens in assistant HAST while skipping code, URLs, and hex colors', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'p',
          children: [
            { type: 'text', value: 'Task #12 and (#3) succeeded; color #000000 and #ff00aa and https://x.com/#5 stay plain.' }
          ]
        },
        {
          type: 'element',
          tagName: 'code',
          children: [{ type: 'text', value: '#99 inside code' }]
        }
      ]
    }
    rehypeBoardTaskReferences()(tree)
    const paragraphChildren = tree.children[0]!.children! as Array<{
      type?: string
      tagName?: string
      properties?: { href?: string }
    }>
    const hrefs = paragraphChildren
      .filter((node) => node.type === 'element' && node.tagName === 'a')
      .map((node) => node.properties?.href)

    expect(hrefs).toEqual([
      `${BOARD_TASK_REFERENCE_SCHEME}12`,
      `${BOARD_TASK_REFERENCE_SCHEME}3`
    ])
    expect(parseBoardTaskReferenceHref(`${BOARD_TASK_REFERENCE_SCHEME}12`)).toBe(12)
    expect(parseBoardTaskReferenceHref('https://example.com')).toBeNull()
    expect(tree.children[1]!.children![0]).toEqual({ type: 'text', value: '#99 inside code' })
  })

  it('places Autopilot inside the composer + menu and collapses its active badge cleanly when narrow', () => {
    const badgesSource = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/chat/FloatingComposerModeBadges.tsx'),
      'utf8'
    )
    const menuItemsSource = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/components/chat/FloatingComposerModeMenuItems.tsx'),
      'utf8'
    )
    const toolbarCss = readFileSync(
      resolve(process.cwd(), 'src/renderer/src/styles/base-shell/composer-toolbar-layout.css'),
      'utf8'
    )

    expect(menuItemsSource).toContain('data-composer-autopilot-menu-item')
    expect(badgesSource).toContain('data-composer-autopilot-mode-badge')
    expect(badgesSource).toContain('ds-composer-mode-badge')
    expect(badgesSource).toMatch(/<Zap[^>]*className="[^"]*\bshrink-0\b/)
    expect(badgesSource).toMatch(/<span className="ds-composer-mode-label[^"]*">\{resolvedAutopilotLabel\}<\/span>/)
    expect(toolbarCss).toMatch(/\.ds-composer-toolbar\[data-fit-2\] \.ds-composer-mode-label\s*\{\s*display:\s*none;/)
  })
})
