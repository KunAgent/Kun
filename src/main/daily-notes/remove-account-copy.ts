import { dialog } from 'electron'
import { writeFile, mkdir, rename, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { localTodoItems } from '@kun/remote-protocol'
import type { AccountNotebook } from '../../../kun/src/adapters/file/account-notes/account-notebook'

export async function removedDraftScopes(root: string) {
  try {
    return (await readdir(join(root, 'removed-draft-scopes'))).filter((v) => /^account-[0-9a-f-]{36}$/.test(v))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
}

export async function chooseTodoLogout(
  book: AccountNotebook,
  check: () => void
): Promise<'keep' | 'remove' | 'cancel'> {
  const detail = await book.store.transaction((s) => ({
    pending: s.queue.length,
    conflicts: s.queue.filter((e) => e.problem).length
  }))
  check()
  const { response } = await dialog.showMessageBox({
    message: '退出这台电脑上的个人待办',
    detail:
      '还有 ' +
      detail.pending +
      ' 项待传编辑、' +
      detail.conflicts +
      ' 项冲突。你可以保留本机副本，下次用同一账号继续。移除本机副本不会删除云端清单。',
    buttons: ['返回', '保留本机副本并退出', '导出本机副本…', '移除本机副本并退出'],
    defaultId: 1,
    cancelId: 0
  })
  check()
  if (response === 1) return 'keep'
  if (response === 3) return 'remove'
  if (response === 2) {
    const save = await dialog.showSaveDialog({
      defaultPath: 'Kun-个人待办.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (!save.canceled && save.filePath) {
      const notes: Record<string, string> = {}
      await book.files.mutate(async () => {
        for (const day of await book.files.listDays()) notes[day] = await book.files.readMarkdown(day)
      })
      const snapshot = await book.store.transaction((s) => ({
        tasks: localTodoItems(s),
        pending: s.queue,
        markdown: notes,
        recovered: book.store.db.prepare('SELECT day,markdown FROM recovery').all()
      }))
      check()
      await writeFile(save.filePath, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
    }
  }
  return 'cancel'
}

export async function removeNotebookDirectory(root: string, book: AccountNotebook, scope: string) {
  if (!/^account-[0-9a-f-]{36}$/.test(scope)) throw Error('invalid_notebook_scope')
  const purges = join(root, 'removed-draft-scopes')
  await mkdir(purges, { recursive: true, mode: 0o700 })
  await writeFile(join(purges, scope), '', { mode: 0o600 })
  await book.files.mutate(async () => {})
  const closed = join(root, '.removed-' + randomUUID())
  await rename(join(root, book.owner), closed)
  await rm(closed, { recursive: true, force: true })
}
