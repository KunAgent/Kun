import { describe, expect, it, vi } from 'vitest'
import type { DesktopOrganizationChange } from '../model'
import {
  createOrganizationController,
  findOrganizationBridge,
  organizationMutations,
  readSnapshotResult,
  type OrganizationBridge,
  type OrganizationDocument,
  type OrganizationNotice
} from './organization-bridge'

const taskId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function emptyDocument(): OrganizationDocument {
  return { groups: [], lists: [], tags: [], tasks: {}, revision: 0 }
}

function clone(document: OrganizationDocument): OrganizationDocument {
  return {
    groups: document.groups.map(group => ({ ...group })),
    lists: document.lists.map(list => ({ ...list })),
    tags: document.tags.map(tag => ({ ...tag })),
    tasks: Object.fromEntries(Object.entries(document.tasks).map(([id, value]) => [
      id,
      { listId: value.listId, tagIds: [...value.tagIds] }
    ])),
    revision: document.revision
  }
}

type Request = { scope: string; expectedRevision: number; mutation: { kind: string } }

/** Minimal stand-in for the local sidecar, keeping the real revision contract. */
function createStore(seed: OrganizationDocument = emptyDocument()) {
  let document = clone(seed)
  const requests: Request[] = []
  const rejectKinds = new Set<string>()
  let adoptResult: unknown = null
  let adoptCalls = 0

  function reduce(mutation: Request['mutation']): { status: 'saved' | 'rejected'; code?: string } {
    const draft = clone(document)
    const value = mutation as Record<string, unknown>
    switch (mutation.kind) {
      case 'create-group':
        draft.groups.push({ id: String(value.id), name: String(value.name) })
        break
      case 'create-list':
        draft.lists.push({
          id: String(value.id),
          name: String(value.name),
          groupId: (value.groupId as string | null) ?? null
        })
        break
      case 'create-tag':
        draft.tags.push({ id: String(value.id), name: String(value.name) })
        break
      case 'rename-list':
        draft.lists = draft.lists.map(list => list.id === value.listId ? { ...list, name: String(value.name) } : list)
        break
      case 'move-list':
        draft.lists = draft.lists.map(list => list.id === value.listId
          ? { ...list, groupId: (value.groupId as string | null) ?? null }
          : list)
        break
      case 'delete-tag':
        draft.tags = draft.tags.filter(tag => tag.id !== value.tagId)
        for (const assignment of Object.values(draft.tasks)) {
          assignment.tagIds = assignment.tagIds.filter(id => id !== value.tagId)
        }
        break
      case 'set-task-organization': {
        const current = draft.tasks[String(value.taskId)] ?? { listId: null, tagIds: [] }
        draft.tasks[String(value.taskId)] = {
          listId: 'listId' in value ? ((value.listId as string | null) ?? null) : current.listId,
          tagIds: 'tagIds' in value ? [...(value.tagIds as string[])] : current.tagIds
        }
        break
      }
      default:
        return { status: 'rejected', code: 'invalid-mutation' }
    }
    draft.revision = document.revision + 1
    document = draft
    return { status: 'saved' }
  }

  const bridge: OrganizationBridge = {
    readOrganization: async () => ({ snapshot: clone(document) }),
    mutateOrganization: async request => {
      requests.push({
        scope: request.scope,
        expectedRevision: request.expectedRevision,
        mutation: request.mutation
      })
      if (rejectKinds.has(request.mutation.kind)) {
        return { status: 'rejected', code: 'unknown-list', message: 'List is missing' }
      }
      if (request.expectedRevision !== document.revision) {
        return { status: 'conflict', snapshot: clone(document) }
      }
      const result = reduce(request.mutation)
      return result.status === 'saved'
        ? { status: 'saved', snapshot: clone(document), changed: true }
        : result
    },
    adoptTaskOrganization: async ({ expectedRevision }) => {
      expect(expectedRevision).toBe('markdown-rev-1')
      adoptCalls += 1
      return adoptResult
    },
    onOrganizationChanged: () => () => undefined
  }

  return {
    bridge,
    requests,
    rejectKinds,
    get adoptCalls() { return adoptCalls },
    setAdoptResult: (result: unknown) => { adoptResult = result },
    /** Another writer that moves a task and bumps the shared revision. */
    externalMove: (id: string, listId: string | null) => {
      document = {
        ...document,
        revision: document.revision + 1,
        tasks: { ...document.tasks, [id]: { listId, tagIds: document.tasks[id]?.tagIds ?? [] } }
      }
    },
    seedTask: (id: string, listId: string | null, tagIds: string[]) => {
      document = {
        ...document,
        revision: document.revision + 1,
        tasks: { ...document.tasks, [id]: { listId, tagIds } }
      }
    },
    current: () => clone(document)
  }
}

function mount(
  bridge: OrganizationBridge | null,
  options: { canWrite?: () => boolean; scope?: string | null } = {}
) {
  const published: OrganizationDocument[] = []
  const notices: OrganizationNotice[] = []
  let generated = 0
  const controller = createOrganizationController({
    bridge,
    scope: options.scope === undefined ? 'account-1' : options.scope,
    canWrite: options.canWrite ?? (() => true),
    publish: document => published.push(document),
    notice: notice => notices.push(notice),
    createId: () => `generated-${(generated += 1)}`
  })
  return {
    controller,
    published,
    notices,
    last: () => published[published.length - 1],
    noticesOf: (kind: string) => notices.filter(notice => notice.kind === kind)
  }
}

describe('organization document results', () => {
  it('requires both read and mutate before a surface is used', () => {
    const bridge = createStore().bridge
    expect(findOrganizationBridge(undefined, { readOrganization: async () => null }, bridge)).toBe(bridge)
    expect(findOrganizationBridge({ readOrganization: async () => null })).toBeNull()
    expect(findOrganizationBridge(undefined)).toBeNull()
  })
  it('accepts the plain snapshot and the enveloped form', () => {
    const document = emptyDocument()
    expect(readSnapshotResult(document)).toEqual(document)
    expect(readSnapshotResult({ snapshot: document })).toEqual(document)
    expect(readSnapshotResult({ status: 'saved', snapshot: document })?.revision).toBe(0)
    expect(readSnapshotResult({ status: 'saved' })).toBeNull()
  })

  it('maps one desktop change onto the agreed mutations', () => {
    const document = emptyDocument()
    document.lists.push({ id: 'list-a', name: 'A', groupId: null })
    const changes: DesktopOrganizationChange[] = [
      { type: 'create-group', name: 'Work' },
      { type: 'create-list', name: 'Next', groupId: 'g' },
      { type: 'rename-tag', id: 'tag-a', name: 'Renamed' },
      { type: 'delete-tag', id: 'tag-a' },
      { type: 'move-task', taskId, listId: 'list-a', expectedListId: null },
      { type: 'set-task-tags', taskId, tagIds: ['tag-a'] }
    ]
    const kinds = changes.map(change => organizationMutations(change, document, () => 'generated-id')[0].kind)
    expect(kinds).toEqual([
      'create-group', 'create-list', 'rename-tag', 'delete-tag', 'set-task-organization', 'set-task-organization'
    ])
    // Renaming and re-grouping one list stays two store calls, never a fake single commit.
    expect(organizationMutations({ type: 'update-list', id: 'list-a', name: 'B', groupId: 'g' }, document, () => 'x'))
      .toEqual([
        { kind: 'rename-list', listId: 'list-a', name: 'B' },
        { kind: 'move-list', listId: 'list-a', groupId: 'g' }
      ])
  })
})

describe('organization controller', () => {
  it('publishes the real revision and compare-and-swaps it', async () => {
    const store = createStore()
    const view = mount(store.bridge)
    await expect(view.controller.load()).resolves.toBe(true)
    expect(view.last()?.revision).toBe(0)

    await expect(view.controller.apply({ type: 'create-list', name: 'Next', groupId: null })).resolves.toBe(true)
    expect(store.requests[0].expectedRevision).toBe(0)
    expect(view.last()?.lists).toHaveLength(1)
    expect(view.last()?.revision).toBe(1)

    await expect(view.controller.apply({ type: 'create-tag', name: 'Urgent' })).resolves.toBe(true)
    expect(store.requests[1].expectedRevision).toBe(1)
  })

  it('publishes the winning snapshot and refuses to claim success after a conflict', async () => {
    const store = createStore()
    const view = mount(store.bridge)
    await view.controller.load()
    store.externalMove(taskId, 'list-elsewhere')
    await expect(view.controller.apply({ type: 'create-tag', name: 'Urgent' })).resolves.toBe(false)
    expect(view.last()?.revision).toBe(1)
    expect(view.last()?.tasks[taskId].listId).toBe('list-elsewhere')
    expect(view.noticesOf('conflict')).toHaveLength(1)
  })

  it('compares expectedListId before every move, including Undo', async () => {
    const store = createStore()
    store.seedTask(taskId, null, [])
    const view = mount(store.bridge)
    await view.controller.load()

    // A move whose expectation does not match the saved list is never sent.
    await expect(view.controller.apply({ type: 'move-task', taskId, listId: 'list-b', expectedListId: 'list-a' }))
      .resolves.toBe(false)
    expect(store.requests).toHaveLength(0)

    await expect(view.controller.apply({ type: 'move-task', taskId, listId: 'list-b', expectedListId: null }))
      .resolves.toBe(true)
    // Undo replays the move with the list it produced.
    await expect(view.controller.apply({ type: 'move-task', taskId, listId: null, expectedListId: 'list-b' }))
      .resolves.toBe(true)
    // A stale Undo expectation is refused without touching the store.
    await expect(view.controller.apply({ type: 'move-task', taskId, listId: null, expectedListId: 'list-b' }))
      .resolves.toBe(false)
    expect(view.noticesOf('stale-move')).toHaveLength(2)

    // Another writer moved the task; the revision check catches it and the real
    // saved state is published.
    store.externalMove(taskId, 'list-c')
    await expect(view.controller.apply({ type: 'move-task', taskId, listId: 'list-b', expectedListId: null }))
      .resolves.toBe(false)
    expect(view.last()?.tasks[taskId].listId).toBe('list-c')
    expect(view.noticesOf('conflict')).toHaveLength(1)
  })

  it('refuses to write while the draft is unsaved, failing or from another identity', async () => {
    const store = createStore()
    let write = false
    const view = mount(store.bridge, { canWrite: () => write })
    await view.controller.load()
    await expect(view.controller.apply({ type: 'create-group', name: 'Work' })).resolves.toBe(false)
    expect(store.requests).toHaveLength(0)
    expect(view.noticesOf('blocked')).toHaveLength(1)
    await expect(view.controller.adopt({ day: '2026-12-01', line: 3, text: 'Legacy task', revision: 'markdown-rev-1' }))
      .resolves.toEqual({ ok: false })
    expect(store.adoptCalls).toBe(0)

    write = true
    await expect(view.controller.apply({ type: 'create-group', name: 'Work' })).resolves.toBe(true)
  })

  it('drops a result that belongs to the previous notebook', async () => {
    const store = createStore()
    const pending: ((value: unknown) => void)[] = []
    const bridge: OrganizationBridge = {
      ...store.bridge,
      readOrganization: () => new Promise(resolve => { pending.push(resolve) })
    }
    const view = mount(bridge)
    const loading = view.controller.load()
    view.controller.setScope('account-2')
    pending[0]?.({
      snapshot: { groups: [], lists: [{ id: 'old', name: 'Old', groupId: null }], tags: [], tasks: {}, revision: 4 }
    })
    await expect(loading).resolves.toBe(false)
    expect(view.last()?.lists).toHaveLength(0)
    expect(view.noticesOf('stale-scope')).toHaveLength(1)
  })

  it('keeps the real result when creating a tag only half succeeds', async () => {
    const store = createStore()
    store.seedTask(taskId, null, ['tag-keep'])
    const view = mount(store.bridge)
    await view.controller.load()
    store.rejectKinds.add('set-task-organization')

    await expect(view.controller.createAndSelectTag({ taskId, name: 'Urgent' })).resolves.toBe(false)
    // The created tag really landed, and the attach attempt kept the old tags.
    expect(view.last()?.tags.map(tag => tag.name)).toEqual(['Urgent'])
    const attach = store.requests.find(request => request.mutation.kind === 'set-task-organization')
    expect((attach?.mutation as { tagIds?: string[] }).tagIds).toContain('tag-keep')
    expect(view.noticesOf('partial')).toHaveLength(1)
  })

  it('adopts a legacy task only once the store confirms it', async () => {
    const store = createStore()
    store.seedTask(taskId, 'list-a', [])
    store.setAdoptResult({
      status: 'adopted', scope: 'account-1', revision: 'markdown-rev-2', markdown: '- [ ] Legacy task', changed: true, taskId
    })
    const view = mount(store.bridge)
    await view.controller.load()
    await expect(view.controller.adopt({ day: '2026-12-01', line: 7, text: 'Legacy task', revision: 'markdown-rev-1' }))
      .resolves.toEqual({ ok: true, taskId })
    expect(store.adoptCalls).toBe(1)
    expect(store.requests).toHaveLength(0)

    store.setAdoptResult({ status: 'conflict', scope: 'account-1', current: { revision: 'newer', markdown: '' } })
    await expect(view.controller.adopt({ day: '2026-12-01', line: 7, text: 'Legacy task', revision: 'markdown-rev-1' }))
      .resolves.toEqual({ ok: false })
    expect(view.noticesOf('conflict')).toHaveLength(1)
  })

  it('reports a missing capability instead of pretending to save', async () => {
    const view = mount(null)
    await expect(view.controller.load()).resolves.toBe(false)
    await expect(view.controller.apply({ type: 'create-group', name: 'Work' })).resolves.toBe(false)
    expect(view.controller.available()).toBe(false)
  })

  it('never writes without a notebook identity', async () => {
    const store = createStore()
    const notice = vi.fn()
    const controller = createOrganizationController({
      bridge: store.bridge,
      scope: null,
      canWrite: () => true,
      publish: vi.fn(),
      notice
    })
    await expect(controller.load()).resolves.toBe(false)
    expect(store.requests).toHaveLength(0)
    expect(notice).toHaveBeenCalledWith({ kind: 'unavailable' })
  })
})
