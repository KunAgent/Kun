import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { FastContextStepList } from './FastContextStepList'
import type { FastContextBatchOp } from './fast-context-view-model'

const t = ((_key: string, options: { defaultValue: string; count?: number }) =>
  options.defaultValue.replace('{{count}}', String(options.count))) as unknown as TFunction<'common'>

function live(statuses: FastContextBatchOp['status'][], round = 1) {
  const ops = statuses.map((status, index): FastContextBatchOp => ({
    id: String(index), kind: 'read', status, target: `file${index}.ts`, taskIndexes: [0]
  }))
  return createElement(FastContextStepList, {
    active: true,
    multipleTasks: false,
    mode: 'live-batch',
    batchData: {
      batches: [{ round, state: 'running', ops }],
      metrics: { totalOps: ops.length, completedOps: statuses.filter((s) => s === 'done').length }
    },
    t
  })
}

describe('FastContextStepList live preview', () => {
  let renderer: ReactTestRenderer
  beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true) })
  afterEach(async () => {
    await act(async () => renderer?.unmount())
    vi.unstubAllGlobals()
  })

  const targets = () => renderer.root.findAllByType('code').map((node) => node.children.join(''))
  const toggle = () => renderer.root.findByType('button')

  it('keeps older running work alongside the latest steps and restores chronological order on expansion', async () => {
    await act(async () => { renderer = create(live(['running', 'done', 'done', 'done', 'done'])) })
    expect(targets()).toEqual(['file0.ts', 'file3.ts', 'file4.ts'])
    expect(toggle().children.join('')).toBe('2 more steps')
    expect(toggle().props['aria-expanded']).toBe(false)
    await act(async () => { toggle().props.onClick() })
    expect(targets()).toEqual(['file0.ts', 'file1.ts', 'file2.ts', 'file3.ts', 'file4.ts'])
    expect(toggle().props['aria-expanded']).toBe(true)
    await act(async () => { toggle().props.onClick() })
    expect(targets()).toEqual(['file0.ts', 'file3.ts', 'file4.ts'])
  })

  it('caps concurrent work at three and starts a new round collapsed', async () => {
    await act(async () => { renderer = create(live(['running', 'running', 'running', 'running', 'done'])) })
    expect(targets()).toEqual(['file1.ts', 'file2.ts', 'file3.ts'])
    await act(async () => { toggle().props.onClick() })
    await act(async () => { renderer.update(live(['done', 'done', 'done', 'done'], 2)) })
    expect(targets()).toEqual(['file1.ts', 'file2.ts', 'file3.ts'])
    expect(toggle().props['aria-expanded']).toBe(false)
  })

  it('offers no disclosure when exactly three steps fit', async () => {
    await act(async () => { renderer = create(live(['done', 'done', 'running'])) })
    expect(targets()).toHaveLength(3)
    expect(renderer.root.findAllByType('button')).toHaveLength(0)
  })
})
