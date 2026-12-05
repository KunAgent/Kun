import { describe, expect, it } from 'vitest'
import { makeAssistantTextItem, makeToolCallItem, makeToolResultItem, makeUserItem } from '../domain/item.js'
import type { TurnItem } from '../contracts/items.js'
import { buildPublicItemHistoryPage } from './item-history-page.js'

describe('buildPublicItemHistoryPage', () => {
  it('returns chronological pages from the newest items with a stable older cursor', () => {
    const items = Array.from({ length: 350 }, (_, index) => makeUserItem({
      id: `item_${String(index).padStart(3, '0')}`,
      threadId: 'thr_page',
      turnId: `turn_${Math.floor(index / 2)}`,
      text: `message ${index}`
    }))

    const latest = buildPublicItemHistoryPage(items, {
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })
    expect(latest.items).toHaveLength(300)
    expect(latest.items[0]?.id).toBe('item_050')
    expect(latest.items.at(-1)?.id).toBe('item_349')
    expect(latest).toMatchObject({ hasMore: true, nextCursor: 'item_050' })

    const older = buildPublicItemHistoryPage(items, {
      before: latest.nextCursor,
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })
    expect(older.items.map((item) => item.id)).toEqual(
      Array.from({ length: 50 }, (_, index) => `item_${String(index).padStart(3, '0')}`)
    )
    expect(older).toMatchObject({ hasMore: false })
  })

  it('replaces an oversized tool payload with a bounded preview', () => {
    const page = buildPublicItemHistoryPage([
      makeToolResultItem({
        id: 'item_large',
        threadId: 'thr_large',
        turnId: 'turn_large',
        callId: 'call_large',
        toolName: 'bash',
        output: { text: 'x'.repeat(5 * 1024 * 1024) },
        status: 'completed'
      })
    ], {
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })

    expect(page.items).toHaveLength(1)
    expect(page.itemBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(page.items[0]).toMatchObject({
      id: 'item_large',
      kind: 'tool_result',
      output: { __timelineTruncated: true }
    })
  })

  it.each([
    {
      id: 'item_large_input',
      threadId: 'thr_large',
      turnId: 'turn_large',
      role: 'system',
      status: 'submitted',
      createdAt: '2026-08-09T00:00:00.000Z',
      kind: 'user_input',
      inputId: 'input_large',
      prompt: 'choose',
      questions: [],
      answers: [{ id: 'answer', label: 'x'.repeat(5 * 1024 * 1024), value: '' }]
    },
    {
      id: 'item_large_review',
      threadId: 'thr_large',
      turnId: 'turn_large',
      role: 'assistant',
      status: 'completed',
      createdAt: '2026-08-09T00:00:00.000Z',
      kind: 'review',
      target: { kind: 'custom', instructions: 'x'.repeat(5 * 1024 * 1024) },
      title: 'Review',
      reviewText: 'done'
    }
  ] satisfies TurnItem[])('enforces the byte postcondition for $kind metadata', (item) => {
    const page = buildPublicItemHistoryPage([item], {
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })

    expect(page.items).toHaveLength(1)
    expect(page.itemBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(page.items[0]).toMatchObject({ id: item.id, kind: item.kind })
  })

  it('anchors the running turn user message when process items overflow the page', () => {
    // One turn whose opening user message is older than the newest page
    // budget, followed by 349 process items.
    const turnId = 'turn_running'
    const items: TurnItem[] = [
      makeUserItem({
        id: 'user_active', threadId: 'thr_anchor', turnId, text: 'fix the pipeline'
      })
    ]
    for (let index = 0; index < 349; index += 1) {
      items.push(makeAssistantTextItemFixture(`item_${String(index).padStart(3, '0')}`, turnId))
    }

    const latest = buildPublicItemHistoryPage(items, {
      anchorTurnId: turnId,
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })
    expect(latest.items).toHaveLength(300)
    expect(latest.items[0]).toMatchObject({ id: 'user_active', kind: 'user_message' })
    // The cursor points at the retained window start, not the anchor, so the
    // next older page returns the anchor plus the items between it and the
    // window.
    expect(latest).toMatchObject({ hasMore: true, nextCursor: 'item_050' })

    const older = buildPublicItemHistoryPage(items, {
      before: latest.nextCursor,
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })
    expect(older.items.map((item) => item.id)).toEqual([
      'user_active',
      ...Array.from({ length: 50 }, (_, index) => `item_${String(index).padStart(3, '0')}`)
    ])
    expect(older).toMatchObject({ hasMore: false })

    // Merging the two pages yields every item exactly once (the anchor
    // repeats but is deduplicated by the renderer).
    const merged = [...older.items, ...latest.items]
    expect(merged.length).toBe(351)
    expect(new Set(merged.map((item) => item.id)).size).toBe(350)
  })

  it('keeps a short turn unmodified when the anchor already fits the window', () => {
    const turnId = 'turn_short'
    const items: TurnItem[] = [
      makeUserItem({
        id: 'user_short', threadId: 'thr_anchor', turnId, text: 'short turn'
      }),
      makeAssistantTextItemFixture('process_1', turnId)
    ]
    const page = buildPublicItemHistoryPage(items, {
      anchorTurnId: turnId,
      maxItems: 300,
      maxBytes: 4 * 1024 * 1024
    })
    expect(page.items.map((item) => item.id)).toEqual(['user_short', 'process_1'])
    expect(page).toMatchObject({ hasMore: false })
    expect(page.nextCursor).toBeUndefined()
  })

  it('ignores the anchor on older pages requested by cursor', () => {
    const items = Array.from({ length: 12 }, (_, index) => makeUserItem({
      id: `item_${String(index).padStart(2, '0')}`,
      threadId: 'thr_anchor',
      turnId: index === 11 ? 'turn_latest' : 'turn_old',
      text: `message ${index}`
    }))
    const page = buildPublicItemHistoryPage(items, {
      before: 'item_10',
      anchorTurnId: 'turn_latest',
      maxItems: 5,
      maxBytes: 64 * 1024
    })
    // Older pages are immutable history and never re-materialize the anchor.
    expect(page.items.map((item) => item.id)).toEqual([
      'item_05', 'item_06', 'item_07', 'item_08', 'item_09'
    ])
    expect(page).toMatchObject({ hasMore: true, nextCursor: 'item_05' })
  })

  it('keeps the newest turn reply on the first page when tool results fill the byte budget', () => {
    const tool = (index: number): TurnItem => makeToolResultItem({
      id: `tool_${String(index).padStart(2, '0')}`,
      threadId: 'thr_reply',
      turnId: 'turn_latest',
      callId: `call_${index}`,
      toolName: 'bash',
      output: { text: 'x'.repeat(20 * 1024) },
      status: 'completed'
    })
    const items: TurnItem[] = [
      makeUserItem({ id: 'user_1', threadId: 'thr_reply', turnId: 'turn_latest', text: 'continue' }),
      makeAssistantTextItem({ id: 'reply_1', threadId: 'thr_reply', turnId: 'turn_latest', text: 'the answer', status: 'completed' }),
      ...Array.from({ length: 20 }, (_, index) => tool(index))
    ]
    const page = buildPublicItemHistoryPage(items, {
      anchorTurnId: 'turn_latest', maxItems: 300, maxBytes: 100 * 1024
    })
    expect(page.items.map((item) => item.id)).toContain('reply_1')
    expect(page.items.at(-1)?.id).toBe('tool_19')
    expect(page.hasMore).toBe(true)
    const older = buildPublicItemHistoryPage(items, { before: page.nextCursor, maxItems: 300, maxBytes: 100 * 1024 })
    expect(older.items.length).toBeGreaterThan(0)
  })

  it('strips legacy duplicate delegatedTool and duplicate large output.diffs on timeline reads', () => {
    const bigDiff = [{ path: '/repo/a.ts', oldText: 'a'.repeat(12_000), newText: 'b'.repeat(12_000) }]
    const presentation = {
      version: 1,
      source: 'acp',
      kind: 'edit',
      state: 'completed',
      canCancel: false,
      filePath: '/repo/a.ts',
      diffs: bigDiff
    }
    const legacy = makeToolResultItem({
      id: 'item_legacy',
      threadId: 'thr_legacy',
      turnId: 'turn_legacy',
      callId: 'call_legacy',
      toolName: 'acp:edit',
      toolKind: 'file_change',
      output: { diffs: bigDiff },
      meta: { delegatedTool: presentation, toolPresentation: presentation },
      status: 'completed'
    })
    const page = buildPublicItemHistoryPage([legacy], { maxItems: 10, maxBytes: 512 * 1024 })
    expect(page.items).toHaveLength(1)
    const item = page.items[0] as Extract<TurnItem, { kind: 'tool_result' }>
    expect(item.meta?.delegatedTool).toBeUndefined()
    expect(item.meta?.toolPresentation).toEqual(presentation)
    expect(item.output).toEqual({ diffPaths: ['/repo/a.ts'] })
  })

  it('compacts oversized toolPresentation metadata inside timelinePreviewItem without losing identity', () => {
    const oversized = makeToolResultItem({
      id: 'item_huge_meta',
      threadId: 'thr_meta',
      turnId: 'turn_meta',
      callId: 'call_meta',
      toolName: 'acp:edit',
      toolKind: 'file_change',
      output: 'ok',
      meta: {
        toolPresentation: {
          version: 1,
          source: 'acp',
          kind: 'edit',
          state: 'completed',
          canCancel: false,
          filePath: '/repo/huge.ts',
          title: 'Edit huge.ts',
          diffs: [{ path: '/repo/huge.ts', oldText: 'x'.repeat(200_000), newText: 'y'.repeat(200_000) }]
        }
      },
      status: 'completed'
    })
    const page = buildPublicItemHistoryPage([oversized], { maxItems: 10, maxBytes: 100 * 1024 })
    expect(page.items).toHaveLength(1)
    expect(page.itemBytes).toBeLessThanOrEqual(100 * 1024)
    const item = page.items[0] as Extract<TurnItem, { kind: 'tool_result' }>
    expect(item.meta?.toolPresentation).toMatchObject({
      source: 'acp',
      kind: 'edit',
      filePath: '/repo/huge.ts',
      title: 'Edit huge.ts',
      truncated: true
    })
  })

  it('pins all stage assistant_text and guided user_message items of a tool-flooded active turn', () => {
    const turnId = 'turn_batches'
    const tool = (index: number): TurnItem => makeToolResultItem({
      id: `tool_${String(index).padStart(3, '0')}`,
      threadId: 'thr_batches',
      turnId,
      callId: `call_${index}`,
      toolName: 'acp:edit',
      output: 'ok',
      status: 'completed'
    })
    const items: TurnItem[] = [
      makeUserItem({ id: 'user_open', threadId: 'thr_batches', turnId, text: 'Process all 3 batches' }),
      makeAssistantTextItem({ id: 'batch_1', threadId: 'thr_batches', turnId, text: 'Batch 1 completed', status: 'completed' }),
      ...Array.from({ length: 15 }, (_, index) => tool(index)),
      makeAssistantTextItem({ id: 'batch_2', threadId: 'thr_batches', turnId, text: 'Batch 2 completed', status: 'completed' }),
      makeUserItem({ id: 'user_guided', threadId: 'thr_batches', turnId, text: 'Also check edge cases' }),
      makeAssistantTextItem({ id: 'batch_3_start', threadId: 'thr_batches', turnId, text: 'Starting batch 3...', status: 'completed' }),
      ...Array.from({ length: 40 }, (_, index) => tool(index + 15))
    ]
    const page = buildPublicItemHistoryPage(items, {
      anchorTurnId: turnId,
      maxItems: 25,
      maxBytes: 256 * 1024
    })
    const ids = page.items.map((item) => item.id)
    expect(ids.slice(0, 5)).toEqual([
      'user_open',
      'batch_1',
      'batch_2',
      'user_guided',
      'batch_3_start'
    ])
    expect(ids.at(-1)).toBe('tool_054')
    expect(page.hasMore).toBe(true)
    expect(page.nextCursor).toBe('tool_035')
  })

  it('strips duplicate diffs from terminal tool_call and compacts oversized tool_result diffs into unified patch on list reads', () => {
    const baseLines = Array.from({ length: 1_500 }, (_, i) => `export const line_${i} = ${i};`).join('\n')
    const editedLines = baseLines.replace('export const line_750 = 750;', 'export const line_750 = 9999;')
    const bigDiff = [{ path: '/repo/large.ts', oldText: baseLines, newText: editedLines }]
    const presentation = {
      version: 1,
      source: 'acp',
      kind: 'edit',
      state: 'completed',
      canCancel: false,
      filePath: '/repo/large.ts',
      diffs: bigDiff
    }
    const callItem = makeToolCallItem({
      id: 'item_call_legacy',
      threadId: 'thr_diff',
      turnId: 'turn_diff',
      callId: 'call_diff',
      toolName: 'acp:edit',
      toolKind: 'file_change',
      arguments: { kind: 'edit' },
      meta: { toolPresentation: presentation },
      status: 'completed'
    })
    const resultItem = makeToolResultItem({
      id: 'item_result_legacy',
      threadId: 'thr_diff',
      turnId: 'turn_diff',
      callId: 'call_diff',
      toolName: 'acp:edit',
      toolKind: 'file_change',
      output: { diffs: bigDiff },
      meta: { toolPresentation: presentation },
      status: 'completed'
    })

    const listPage = buildPublicItemHistoryPage([callItem, resultItem], {
      maxItems: 10,
      maxBytes: 512 * 1024
    })
    expect(listPage.items).toHaveLength(2)
    expect(listPage.itemBytes).toBeLessThan(8 * 1024)
    const callPres = (listPage.items[0] as Extract<TurnItem, { kind: 'tool_call' }>).meta?.toolPresentation as Record<string, unknown>
    expect(callPres.diffs).toBeUndefined()
    expect(callPres.locations).toEqual([{ path: '/repo/large.ts' }])

    const resultPres = (listPage.items[1] as Extract<TurnItem, { kind: 'tool_result' }>).meta?.toolPresentation as Record<string, unknown>
    expect(resultPres.diffs).toBeUndefined()
    expect(resultPres.locations).toEqual([{ path: '/repo/large.ts' }])
    expect(typeof resultPres.diffDigest).toBe('string')
    expect(resultPres.diffDigest).toMatch(/^v1:[0-9a-f]{16}:\d+$/)
    expect(typeof resultPres.patch).toBe('string')
    expect(resultPres.patch).toContain('-export const line_750 = 750;')
    expect(resultPres.patch).toContain('+export const line_750 = 9999;')
  })

  it('keeps existing optional stage pins when an oversized head text item cannot fit the pin budget', () => {
    const turnId = 'turn_pin_budget'
    const items: TurnItem[] = [
      makeUserItem({ id: 'u_open', threadId: 'thr_pin', turnId, text: 'Run all batches' }),
      makeAssistantTextItem({ id: 'stage_1', threadId: 'thr_pin', turnId, text: 'Stage 1 summary', status: 'completed' }),
      makeToolResultItem({ id: 'tool_0', threadId: 'thr_pin', turnId, callId: 'c0', toolName: 'bash', output: 'ok', status: 'completed' }),
      makeAssistantTextItem({ id: 'stage_huge', threadId: 'thr_pin', turnId, text: 'x'.repeat(24 * 1024), status: 'completed' }),
      makeToolResultItem({ id: 'tool_1', threadId: 'thr_pin', turnId, callId: 'c1', toolName: 'bash', output: 'ok', status: 'completed' }),
      makeToolResultItem({ id: 'tool_2', threadId: 'thr_pin', turnId, callId: 'c2', toolName: 'bash', output: 'ok', status: 'completed' }),
      makeToolResultItem({ id: 'tool_3', threadId: 'thr_pin', turnId, callId: 'c3', toolName: 'bash', output: 'ok', status: 'completed' })
    ]
    // maxBytes = 40 KiB -> maxPinBytes = 20 KiB; stage_huge (24 KiB) exceeds maxPinBytes.
    // Evicting stage_1 would still not let stage_huge fit, so stage_1 must stay pinned.
    const page = buildPublicItemHistoryPage(items, {
      anchorTurnId: turnId,
      maxItems: 5,
      maxBytes: 40 * 1024
    })
    const ids = page.items.map((item) => item.id)
    expect(ids).toContain('u_open')
    expect(ids).toContain('stage_1')
    expect(ids).toContain('tool_3')
    expect(ids).not.toContain('stage_huge')
  })
})

function makeAssistantTextItemFixture(id: string, turnId: string): TurnItem {
  return {
    id,
    turnId,
    threadId: 'thr_anchor',
    role: 'assistant',
    status: 'completed',
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    kind: 'assistant_text',
    text: `process ${id}`
  }
}
