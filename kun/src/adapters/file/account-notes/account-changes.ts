import { randomUUID } from 'node:crypto'
import { stageTodoIntent, type TodoReplica, type LocalTodoChange } from '@kun/remote-protocol'
import { patchBetween, type Projection, type Rows } from './account-markdown.js'

export function stageMarkdownChanges(s: TodoReplica, previous: Rows, next: Projection) {
  const rows = next.rows
  const deleted = Object.values(previous).filter((v) => !rows[v.taskId] && !next.privateIds.has(v.taskId))
  const deletedIds = new Set(deleted.map((v) => v.taskId))
  const roots = deleted.filter((v) => !v.parentId || !deletedIds.has(v.parentId))
  const descendants = (id: string, source: Rows): string[] => {
    const found = [id]
    for (let n = 0; n < found.length; n++)
      for (const value of Object.values(source)) {
        if (value.parentId === found[n]) found.push(value.taskId)
      }
    return found
  }
  for (const root of roots) {
    const members = descendants(root.taskId, previous)
    if (members.some((id) => !deletedIds.has(id))) throw Error('tree_changed')
    stageTodoIntent(
      s,
      {
        intent: 'delete',
        roots: [root.taskId],
        changes: members.map((taskId) => ({ taskId, kind: 'delete' }))
      },
      randomUUID
    )
  }
  const added = new Set<string>()
  function add(id: string) {
    if (previous[id] || added.has(id)) return
    const { taskId, ...patch } = rows[id]
    if (patch.parentId && rows[patch.parentId]) add(patch.parentId)
    stageTodoIntent(s, { intent: 'edit', changes: [{ taskId, kind: 'create', patch }] }, randomUUID)
    added.add(id)
  }
  Object.keys(rows).forEach(add)
  const moved = new Set(
    Object.values(rows)
      .filter(
        (v) =>
          previous[v.taskId] && (v.day !== previous[v.taskId].day || v.parentId !== previous[v.taskId].parentId)
      )
      .map((v) => v.taskId)
  )
  const handled = new Set<string>()
  for (const id of moved) {
    let parent = previous[id].parentId
    while (parent && !moved.has(parent)) parent = previous[parent]?.parentId ?? null
    if (parent) continue
    const members = descendants(id, previous)
    const changes: LocalTodoChange[] = members.map((taskId) => {
      if (!rows[taskId]) throw Error('tree_changed')
      handled.add(taskId)
      return {
        taskId,
        kind: 'update',
        patch: { ...patchBetween(previous[taskId], rows[taskId]), day: rows[taskId].day }
      }
    })
    stageTodoIntent(s, { intent: 'move', roots: [id], changes }, randomUUID)
  }
  for (const item of Object.values(rows)) {
    if (added.has(item.taskId) || handled.has(item.taskId)) continue
    const patch = patchBetween(previous[item.taskId], item)
    if (Object.keys(patch).length)
      stageTodoIntent(
        s,
        { intent: 'edit', changes: [{ kind: 'update', taskId: item.taskId, patch }] },
        randomUUID
      )
  }
}
