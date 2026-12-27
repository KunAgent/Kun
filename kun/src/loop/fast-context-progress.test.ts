import { describe, expect, it } from 'vitest'
import type { TurnItem } from '../contracts/items.js'
import { FastContextProgress } from './fast-context-progress.js'

const tasks = [
  { title: 'Session', query: 'createSession' },
  { title: 'Renderer', query: 'paintCard' }
]

function retrieval() {
  const state = new FastContextProgress()
  const history: TurnItem[] = []
  const prepare = (step: number) => state.prepare({
    history, step, turnId: 'turn', taskCount: tasks.length, tasks, remainingSteps: 6 - step
  })
  prepare(0)
  const add = (toolName: string, owner: number, output: Record<string, unknown>) => {
    const callId = `call_${history.length}`
    const common = {
      turnId: 'turn', threadId: 'child', status: 'completed' as const, createdAt: 'now',
      toolKind: 'tool_call' as const, callId, toolName
    }
    history.push(
      { ...common, role: 'assistant', id: callId, kind: 'tool_call', arguments: { task_indexes: [owner] } },
      { ...common, role: 'tool', id: `result_${callId}`, kind: 'tool_result', isError: false, output }
    )
  }
  const read = (start: number, end: number) => add('read', 1, {
    relative_path: 'src/auth.ts', start_line: start, end_line: end, content: 'body()'
  })
  return { add, read, prepare }
}

describe('FastContextProgress', () => {
  it('merges nested windows and does not spend rounds on subsets or request retries', () => {
    const { read, prepare } = retrieval()
    read(1, 100)
    expect(prepare(1).perTask[0]).toMatchObject({ lines: 100, readLines: 100 })
    read(2, 99)
    const second = prepare(2)
    expect(second).toMatchObject({ stagnant: 1, final: false })
    expect(prepare(2)).toBe(second)
    read(3, 98)
    const last = prepare(3)
    expect(last).toMatchObject({ stagnant: 2, final: true })
    expect(last.perTask[0]).toMatchObject({ lines: 100, readLines: 100, hits: 1 })
  })

  it('counts the union per file and task and gives a grep-to-read upgrade credit', () => {
    const { add, read, prepare } = retrieval()
    add('grep', 1, { matches: [{ path: 'src/auth.ts', line: 9 }] })
    expect(prepare(1).perTask[0]).toMatchObject({ lines: 1, readLines: 0 })
    read(9, 9)
    expect(prepare(2)).toMatchObject({ stagnant: 0 })
    read(7, 11)
    read(10, 14)
    add('read', 2, { path: 'src/auth.ts', start_line: 9, end_line: 9, content: 'body()' })
    const state = prepare(3)
    expect(state.perTask[0]).toMatchObject({ lines: 8, readLines: 8 })
    expect(state.perTask[1]).toMatchObject({ lines: 1, readLines: 1 })
    expect(state.final).toBe(false)
  })

  it('earns one read opportunity for a missing task discovered in round three', () => {
    const { add, read, prepare } = retrieval()
    read(1, 3)
    prepare(1)
    read(12, 20)
    prepare(2)
    add('glob', 2, { matches: [{ relative_path: 'src/renderer.ts' }] })
    const fourth = prepare(3)
    expect(fourth).toMatchObject({ final: false, missing: [2] })
    expect(fourth.instruction).toContain('Read the new candidate files for tasks 2')
    add('glob', 2, { matches: [{ relative_path: 'src/paintCard.ts' }] })
    expect(prepare(4).final).toBe(true)
  })

  it('does not extend retrieval on broad unrelated candidates or extra low-ranked grep hits', () => {
    const { add, read, prepare } = retrieval()
    read(1, 3)
    prepare(1)
    const matches = Array.from({ length: 10 }, (_, i) => ({ relative_path: `other${i}.ts`, line: 10 }))
    add('grep', 1, { matches })
    prepare(2)
    add('glob', 2, { matches })
    add('grep', 1, { matches: [{ relative_path: 'extra.ts', line: 50 }] })
    expect(prepare(3)).toMatchObject({ final: true, missing: [2] })
  })

  it('recognizes a late definition after the displayed slots fill', () => {
    const { add, read, prepare } = retrieval()
    read(1, 3)
    prepare(1)
    add('grep', 1, { matches: [4, 5, 6].map(line => ({ path: 'a.ts', line, text: 'createSession()' })) })
    prepare(2)
    add('grep', 1, { matches: [{ path: 'b.ts', line: 42, text: 'export function createSession() {}' }] })
    expect(prepare(3)).toMatchObject({ final: false, stagnant: 0 })
  })
})
