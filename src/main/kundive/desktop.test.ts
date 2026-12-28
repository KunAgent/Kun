import { describe, expect, it } from 'vitest'
import type { KundiveTask } from '../../shared/kundive'
import { desktopCandidates, resolveRoute, routeInput } from './desktop'

const draft = { id: 572, app: 'Notepad', title: '草稿' }
const plan = { id: 901, app: 'Edge', title: '计划' }
const task: KundiveTask = {
  desktop: true, windowId: 0, mode: 'operate', controls: true, image: true, instruction: '修改标题',
  selection: { providerId: 'provider', accountId: 'account', model: 'model' }, revision: 7
}

describe('desktop window selection', () => {
  it('sends only eligible app/title pairs with new one-based indices, never native IDs or pixels', () => {
    const candidates = desktopCandidates([
      { ...draft, id: 720, title: '密码' }, { ...plan, id: 654, title: 'https://example.org' },
      { ...draft, id: 676, title: 'user@example.com' }, { ...plan, id: 234, title: 'InPrivate' },
      { ...draft, id: 103, title: '草稿\u202Etxt' }, { ...plan, id: 121, title: '   ' },
      draft, plan
    ])
    const request = routeInput(task, candidates, [], 2)
    expect(request).not.toHaveProperty('image')
    expect(JSON.parse(request.messages[1].content)).toEqual({
      instruction: task.instruction, instructionVersion: 2, mode: 'operate', verified: [],
      windows: [{ index: 1, app: 'Notepad', title: '草稿' }, { index: 2, app: 'Edge', title: '计划' }]
    })
    const choose = '{"kind":"window","index":2}'
    expect(resolveRoute(choose, candidates)).toEqual({ kind: 'window', selected: plan })
    expect(resolveRoute(choose, desktopCandidates([plan, draft]))).toEqual({ kind: 'window', selected: draft })
  })

  it('removes all ambiguous labels, including normalized duplicates, rather than choosing the first one', () => {
    const ambiguous = [draft, { id: 22, app: 'ＮＯＴＥＰＡＤ', title: ' 草稿 ' }, { ...draft, id: 23 }]
    expect(desktopCandidates([...ambiguous, plan])).toEqual([plan])
    expect(() => desktopCandidates(ambiguous)).toThrow('no-target')
    expect(() => desktopCandidates([])).toThrow('no-target')
  })

  it('rejects invalid native identifiers or an oversized inventory before planning', () => {
    for (const list of [[draft, { ...plan, id: draft.id }], [{ ...draft, id: 0 }], [{ ...draft, id: 1.5 }],
      Array.from({ length: 257 }, (_, i) => ({ ...draft, id: i + 1 }))]) {
      expect(() => desktopCandidates(list)).toThrow('scope')
    }
  })

  it('does not let the selector issue a command, pass an ID, or address a stale index', () => {
    for (const reply of ['not JSON', '{"kind":"press","ref":1}', '{"kind":"window","index":572}',
      '{"kind":"window","index":0}', '{"kind":"window","index":"1"}', '{"kind":"window","index":1,"ref":1}',
      '{"kind":"done","message":" "}']) {
      expect(() => resolveRoute(reply, [draft])).toThrow('invalid-plan')
    }
    expect(resolveRoute('{"kind":"ask","message":"哪个窗口？"}', [draft])).toEqual({ kind: 'ask', message: '哪个窗口？' })
  })
})
