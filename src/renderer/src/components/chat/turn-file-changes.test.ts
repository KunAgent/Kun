import { describe, expect, it } from 'vitest'
import type { ChatBlock, ToolBlock } from '../../agent/types'
import { chatBlockFromItem } from '../../agent/kun-mapper-events'
import { toolBlockFromItem } from '../../agent/kun-mapper-tools'
import { sumDiffStats } from '../../lib/diff-stats'
import { collectTurnUndoInputs } from '../../lib/turn-file-undo-inputs'
import { conversationFileCount, lastTurnBlocks } from '../review/commit/change-source'
import { deriveTurnSections } from './derive-turn-sections'
import { groupTurns } from './message-timeline-turns'

const base = { threadId: 'thread', turnId: 'turn', createdAt: '2026-10-10T00:00:00Z', status: 'completed' } as const

function changes(blocks: ChatBlock[]) {
  return deriveTurnSections({
    turn: groupTurns(blocks)[0], isProcessing: false, liveProcessText: '', liveContent: '', workspaceRoot: '/repo'
  }).turnFileChanges
}

function edit(id: string, path?: string, detail?: string): ToolBlock {
  return { kind: 'tool', id, turnId: 'turn', summary: 'Edit', toolKind: 'file_change', status: 'success', filePath: path, detail }
}

function patch(path: string) {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new`
}

describe('turn change list', () => {
  it('keeps writes without a patch but not failed, pending, read, or unchanged files', () => {
    const blocks: ChatBlock[] = [
      edit('a', '/repo/a.md', JSON.stringify({ path: '/repo/a.md', bytes_written: 30, changed: true })),
      edit('b', 'b.txt', JSON.stringify({ changed: false })),
      { ...edit('c', 'c'), status: 'error' },
      { ...edit('d', 'd'), status: 'running' },
      { ...edit('r', 'readme'), meta: { toolName: 'read_file' } },
      { ...edit('cmd', 'wrong', patch('wrong')), toolKind: 'command_execution' },
      { ...edit('img'), meta: { fileState: { path: '/repo/a.png', afterSha256: 'f'.repeat(64) } } }
    ]
    expect(changes(blocks).map(({ filePath, detail }) => [filePath, detail])).toEqual([
      ['a.md', undefined], ['a.png', undefined]
    ])
    expect(conversationFileCount(blocks, '/repo')).toBe(2)
  })

  it('recovers files absent from the latest history page and never promotes shell evidence to undo inputs', () => {
    const files = Array.from({ length: 192 }, (_, index) => `screenshots/${index}.png`)
    const user = chatBlockFromItem({ ...base, role: 'user', kind: 'user_message', id: 'u', text: 'refresh',
      turnChangedPaths: [...files, 'scripts/capture.cjs', 'scripts/scenes.cjs'] })!
    const blocks = [user, edit('a', '/repo/scripts/capture.cjs', patch('scripts/capture.cjs')),
      { kind: 'user', id: 'notice', text: 'done', turnId: 'turn', meta: { messageSource: 'background_shell' } } as const,
      edit('b', 'scripts/scenes.cjs', patch('scripts/scenes.cjs'))]
    const rows = changes(blocks)
    expect(rows).toHaveLength(194)
    expect(new Set(rows.map(row => row.id)).size).toBe(194)
    expect(rows.find(row => row.filePath === 'scripts/capture.cjs')?.detail).toBe(patch('scripts/capture.cjs'))
    expect(sumDiffStats(rows.map(row => row.detail))).toEqual({ added: 2, removed: 2 })
    expect(conversationFileCount(lastTurnBlocks(blocks), '/repo')).toBe(194)
    expect(collectTurnUndoInputs(blocks, '/repo').files).toHaveLength(2)
  })

  it('splits a multi-file patch, including binary entries, and merges a later patch into the right row', () => {
    const a = patch('a.txt'), b = patch('two words.ts')
    const binary = 'diff --git a/pic.png b/pic.png\nBinary files a/pic.png and b/pic.png differ'
    const blocks = [edit('batch', 'a.txt', JSON.stringify({ patch: [a, b, binary].join('\n') })),
      edit('extra', './two words.ts', b.replace('+new', '+again'))]
    const rows = changes(blocks)
    expect(rows.map(row => row.filePath)).toEqual(['a.txt', 'two words.ts', 'pic.png'])
    expect(rows[0].detail).toBe(a)
    expect(rows[1].detail).toContain('+again')
    expect(rows[2].detail).toBeUndefined()
    expect(conversationFileCount(blocks, '/repo')).toBe(3)
  })

  it('includes all structured files, without recounting a cumulative turn diff', () => {
    const a = patch('a.md')
    const blocks = [edit('first', 'a.md', a), toolBlockFromItem({ ...base, role: 'tool', id: 'second',
      kind: 'tool_result', toolKind: 'file_change', toolName: 'file_change', status: 'completed',
      output: { changes: [{ path: 'b.md', diff: patch('b.md') }, { path: 'icon.png' }], unifiedDiff: a } }),
    toolBlockFromItem({ ...base, role: 'tool', id: 'acp', kind: 'tool_result', toolName: 'acp:edit',
      toolKind: 'file_change', status: 'completed', output: { diffs: [
        { path: 'c.md', oldText: 'first', newText: 'second' }, { path: 'd.txt', oldText: null, newText: 'new' }
      ] } })]
    const rows = changes(blocks)
    expect(rows.map(row => row.filePath)).toEqual(['a.md', 'b.md', 'icon.png', 'c.md', 'd.txt'])
    expect(rows[0].detail).toBe(a)
    expect(rows[3].detail).toContain('+second')
  })
})
