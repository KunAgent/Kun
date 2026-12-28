import { kunFetch } from '../kun-client-http'
import { personalRemoteFetch } from '../regional-api'
import { chooseTodoLogout, removeNotebookDirectory, removedDraftScopes } from './remove-account-copy'
import { app, dialog, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync, renameSync, existsSync, readFileSync, mkdirSync } from 'node:fs'
import {
  AccountTodoApi,
  localTodoItems,
  resolveTodoConflict,
  synchronizeTodos,
  type TodoOperation
} from '@kun/remote-protocol'
import type { ArtAccountAccess } from '../art-assets/account-access'
import { readAccountEntitlements } from '../account-entitlements'
import { DailyNoteFiles } from '../../../kun/src/adapters/file/daily-note-files'
import { dailyNoteAttachmentIds } from '../../../kun/src/contracts/daily-notes-attachments'
import { AccountNotebook } from '../../../kun/src/adapters/file/account-notes/account-notebook'
import { projectMarkdown, type PageText } from '../../../kun/src/adapters/file/account-notes/account-markdown'
import { DailyNoteAttachmentStore } from './attachments'
import type { DailyCloudStatus, DailyCloudAction } from '../../shared/daily-notes'
import type { DailyNoteAttachment } from '../../shared/daily-notes-attachments'

const origin = 'https://api-kun-server.com'
const nonce = randomUUID()
const listeners = new Set<() => void>()
let account: ArtAccountAccess | undefined,
  owner: string | null = null,
  generation = 0,
  bound = false
let draftScope = 'local'
let notebook: AccountNotebook | undefined, flight: Promise<void> | undefined, abort: AbortController | undefined
const attachmentDownloads = new Map<string, Promise<DailyNoteAttachment | null>>()
let choiceVersion = 0
let lastVisibleAt = 0
export const notebookRecentlyVisible = () => Date.now() - lastVisibleAt < 18000
let identityReady: Promise<void> = Promise.resolve()
let retryAt = 0,
  failures = 0
const root = () => join(app.getPath('userData'), 'account-todos')
export const bindingEnvironment = () => ({
  KUN_TODO_BINDING: join(root(), 'active.json'),
  KUN_TODO_SESSION: nonce
})
export function officialTodoHeaders(
  endpoint: string,
  id: string | undefined,
  method: string,
  scopes: readonly string[]
) {
  if (
    endpoint === origin &&
    bound &&
    id === owner &&
    scopes.includes('personal') &&
    (method.startsWith('daily.notes.') || method === 'request.get')
  )
    return { 'X-Kun-Todo-Session': nonce }
  return undefined
}
export function notebookIdentity(): string {
  return (owner ?? 'guest') + ':' + generation + ':' + (bound ? 'account' : 'local')
}
export function verifyNotebookScope(expected?: string) {
  if (expected !== undefined && expected !== notebookIdentity()) throw Error('ACCOUNT_CHANGED')
}
export function activeNotebook() {
  return bound ? notebook : undefined
}
export function onNotebookChange(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function publishBinding() {
  mkdirSync(root(), { recursive: true, mode: 0o700 })
  const path = bindingEnvironment().KUN_TODO_BINDING
  const tmp = path + '.' + nonce + '.tmp'
  writeFileSync(tmp, JSON.stringify({ session: nonce, owner: bound ? owner : null }), { mode: 0o600 })
  renameSync(tmp, path)
  for (const listener of listeners) listener()
}
function invalidate() {
  generation++
  abort?.abort()
  attachmentDownloads.clear()
  bound = false
  owner = null
  retryAt = 0
  failures = 0
  const previous = notebook
  notebook = undefined
  if (previous) void previous.store.close().catch(() => {})
  publishBinding()
}
async function select(id: string | null) {
  if (id === owner) return
  invalidate()
  if (!id || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return
  const g = generation
  owner = id
  const book = new AccountNotebook(join(root(), id), id)
  notebook = book
  const selection = await book.store.transaction((s) => {
    s.imports.draftScope ??= 'account-' + randomUUID()
    return { selected: s.imports.bound === 'yes', scope: s.imports.draftScope }
  })
  const chosen = selection.selected
  if (g !== generation) return
  draftScope = selection.scope
  bound = chosen
  publishBinding()
  // Let the previous account's aborted request settle before starting this account's import.
  const previous = flight
  void (async () => {
    await previous?.catch(() => {})
    if (g === generation) await syncAccountNotes()
  })().catch(() => {})
}
export function attachTodoAccount(access: ArtAccountAccess) {
  account = access
  const apply = (id: string | null) => {
    identityReady = select(id)
    void identityReady.catch(() => {})
  }
  access.onState((s) => apply(s.user?.id ?? null))
  access.onSessionEnding?.(async () => {
    invalidate()
  })
  const initial = generation
  identityReady = access.getState().then((s) => {
    if (initial === generation) return select(s.user?.id ?? null)
  })
  void identityReady.catch(() => {})
  app.on('browser-window-focus', () => {
    void syncAccountNotes().catch(() => {})
  })
  app.on('before-quit', () => {
    abort?.abort()
  })
}
async function rights(book: AccountNotebook) {
  if (!account) throw Error('LOGIN_REQUIRED')
  const r = await readAccountEntitlements(account, personalRemoteFetch, origin)
  if (notebook !== book || r.userId !== book.owner) throw Error('ACCOUNT_CHANGED')
  if (r.features.todoCloudSync === undefined) throw Error('todo_service_not_ready')
  if (!r.features.todoCloudSync)
    throw Error(r.status === 'expired' ? 'vip_expired' : 'vip_todo_cloud_sync_required')
}
export async function allowTodoLogout() {
  const book = activeNotebook(),
    g = generation
  if (!book) return true
  const decision = await chooseTodoLogout(book, () => {
    if (book !== notebook || g !== generation) throw Error('ACCOUNT_CHANGED')
  })
  if (decision === 'cancel') return false
  if (decision === 'keep') return true
  const scope = draftScope
  invalidate()
  await flight?.catch(() => {})
  await book.store.serial(() => {})
  await removeNotebookDirectory(root(), book, scope)
  publishBinding()
  return true
}
export async function cloudStatus(): Promise<DailyCloudStatus> {
  lastVisibleAt = Date.now()
  await identityReady
  const book = notebook
  const base = {
    identity: notebookIdentity(),
    scope: bound && owner ? draftScope : 'local',
    removedDraftScopes: await removedDraftScopes(root()),
    signedIn: !!owner,
    bound,
    enabled: false,
    pending: 0,
    conflicts: [],
    recovery: 0,
    omitted: 0,
    pause: null,
    lastSync: null
  }
  if (!book) return base
  const status: DailyCloudStatus = await book.store.serial(() => {
    const db = book.store.db
    const meta = db.prepare('SELECT payload FROM todo_state WHERE scope=?').get(book.owner)
    const settings = meta ? JSON.parse(String(meta.payload)) : {}
    return {
      ...base,
      enabled: settings.enabled === true,
      pause: settings.pause ?? null,
      lastSync: settings.lastSync ?? null,
      pending: Number(
        db.prepare("SELECT count(*) AS n FROM todo_entries WHERE scope=? AND bucket='queue'").get(book.owner)
          ?.n ?? 0
      ),
      recovery: Number(db.prepare('SELECT count(*) AS n FROM recovery').get()?.n ?? 0),
      omitted: book.omitted
    }
  })
  if (status.pending) {
    const hasConflict = await book.store.serial(() =>
      book.store.db
        .prepare(
          "SELECT 1 FROM todo_entries WHERE scope=? AND bucket='queue' AND json_extract(payload,'$.entry.problem') IS NOT NULL LIMIT 1"
        )
        .get(book.owner)
    )
    if (hasConflict)
      status.conflicts = await book.store.transaction((s) => {
        const entry = s.queue.find((e) => e.problem)
        if (!entry) return []
        const id = entry.changes[0].taskId
        return [
          {
            opId: entry.opId,
            local: JSON.stringify(localTodoItems(s)[id] ?? null),
            cloud: JSON.stringify(s.base[id] ?? null),
            keep: entry.intent === 'edit'
          }
        ]
      })
  }
  if (notebook !== book) throw Error('ACCOUNT_CHANGED')
  return status
}
export async function configureTodoSync(action: DailyCloudAction, expected: string) {
  await identityReady
  const book = notebook
  if (!book || expected !== book.owner + ':' + generation + ':' + (bound ? 'account' : 'local'))
    throw Error('ACCOUNT_CHANGED')
  const g = generation
  const editingChoice = action === 'pause' || action === 'enable'
  const choice = editingChoice ? ++choiceVersion : choiceVersion
  const check = () => {
    if (g !== generation || book !== notebook || (editingChoice && choice !== choiceVersion))
      throw Error('ACCOUNT_CHANGED')
  }
  if (action === 'privacy') {
    await shell.openExternal('https://www.kun-agent.com/privacy')
    return
  }
  if (action === 'recovery') {
    const rows = await book.store.serial(() =>
      book.store.db.prepare('SELECT day,markdown FROM recovery ORDER BY id DESC').all()
    )
    const pending = await book.store.serial(() =>
      book.store.db.prepare('SELECT 1 FROM file_journal LIMIT 1').get()
    )
    check()
    const { response } = await dialog.showMessageBox({
      message: '本机恢复草稿',
      detail: rows.map((r) => r.day + '\n' + r.markdown).join('\n\n') || '暂无草稿',
      buttons: pending ? ['返回', '保留当前文件', '完成待写版本'] : ['返回'],
      cancelId: 0
    })
    check()
    if (pending && response > 0) await book.resolveFileConflict(response === 1)
    return
  }
  if (action === 'pause') {
    abort?.abort()
    await book.store.transaction((s) => {
      check()
      s.enabled = false
      s.imports.syncPaused = 'yes'
      s.pause = null
    })
    return
  }
  if (typeof action === 'object') {
    await book.store.transaction((s) => {
      check()
      resolveTodoConflict(s, action.opId, action.keepLocal, randomUUID)
    })
    await book.reconcile()
    return
  }
  if (action !== 'enable') throw Error('invalid_action')
  await enableTodoSync(book, check, false)
  await syncAccountNotes()
}

async function enableTodoSync(book: AccountNotebook, check: () => void, automatic: boolean) {
  await rights(book)
  check()
  if (bound && !automatic) {
    const pending = await book.store.transaction((s) => s.queue.length)
    if (pending) {
      const { response } = await dialog.showMessageBox({
        message: '恢复本机待办同步',
        detail: '将先读取云端清单，再合并本机的 ' + pending + ' 项待传编辑。',
        buttons: ['恢复同步', '返回'],
        cancelId: 1
      })
      if (response !== 0) return
      check()
    }
  }
  if (!bound) {
    const legacyDir = join(app.getPath('userData'), 'daily-notes')
    const legacy = new DailyNoteFiles(legacyDir)
    const claim = join(root(), 'legacy-owner')
    const allowed = !existsSync(claim) || readFileSync(claim, 'utf8') === book.owner
    const content: PageText = {}
    if (allowed)
      await legacy.mutate(async () => {
        for (const day of await legacy.listDays()) content[day] = await legacy.readMarkdown(day)
      })
    const preview = projectMarkdown(content)
    const count = Object.keys(preview.rows).length
    const buttons = count ? ['只加载云清单', '导入本机待办', '取消'] : ['只加载云清单', '取消']
    const display = automatic ? undefined : await account!.getState()
    check()
    const response = automatic ? (count > 0 ? 1 : 0) : (await dialog.showMessageBox({
      message: '开启个人待办云同步',
      detail:
        '账号 ' +
        (display?.user?.email || book.owner) +
        '。本机旧笔记本有 ' +
        count +
        ' 项可导入，另有 ' +
        preview.omitted +
        ' 项仅本机保留。同步标题、完成状态、日期、象限、备注、附件、层级与顺序。会员到期后云端待办继续保留。',
      buttons,
      cancelId: buttons.length - 1
    })).response
    check()
    if (response === buttons.length - 1) return
    if (response === 1 && count) {
      if (!existsSync(claim)) writeFileSync(claim, book.owner, { flag: 'wx', mode: 0o600 })
      if (readFileSync(claim, 'utf8') !== book.owner) throw Error('ACCOUNT_CHANGED')
      const importAttachmentIds = [...new Set(Object.values(content).flatMap(dailyNoteAttachmentIds))]
      if (importAttachmentIds.length) {
        await new DailyNoteAttachmentStore(legacyDir).copyTo(
          new DailyNoteAttachmentStore(book.directory),
          importAttachmentIds
        )
        check()
      }
      await book.reconcile((p) => {
        check()
        for (const [day, text] of Object.entries(content)) {
          if (!text.trim()) continue
          const current = p[day] ?? ''
          // The marker is local Markdown, journaled together with the import for restart safety.
          const marker = '<!--kun:legacy-todos-imported-->'
          if (current.split(/\r?\n/).includes(marker)) continue
          const eol = (current || text).includes('\r\n') ? '\r\n' : '\n'
          p[day] = (current ? current + (current.endsWith('\n') ? eol : eol + eol) : '') + marker + eol + eol + text
        }
      }, true)
    }
  }
  await book.store.transaction((s) => {
    check()
    s.imports.bound = 'yes'
    s.enabled = true
    delete s.imports.syncPaused
    s.pause = null
  })
  check()
  bound = true
  retryAt = 0
  publishBinding()
}
export function syncAccountNotes(): Promise<void> {
  if (flight) return flight
  const book = notebook, g = generation, choice = choiceVersion
  if (!book) return Promise.resolve()
  const current = () => generation === g && activeNotebook() === book
  const run = async () => {
    if (!bound) {
      if (Date.now() < retryAt) return
      const check = () => {
        if (generation !== g || notebook !== book || choice !== choiceVersion || bound) throw Error('ACCOUNT_CHANGED')
      }
      try {
        const eligible = await book.store.transaction(s => !s.imports.bound && s.imports.syncPaused !== 'yes')
        if (!eligible) return
        check()
        await enableTodoSync(book, check, true)
      } catch (error) {
        if (generation === g && choice === choiceVersion) {
          retryAt = Date.now() + 60_000
          await book.store.transaction(s => {
            if (generation === g && choice === choiceVersion) {
              s.pause = error instanceof Error ? error.message : 'todo_unavailable'
            }
          })
        }
        return
      }
    }
    if (!current()) return
    await book.reconcile()
    if (!current() || Date.now() < retryAt || !(await book.store.transaction((s) => s.enabled))) return
    const control = new AbortController()
    abort = control
    const api = new AccountTodoApi({
      origin,
      fetch: kunFetch,
      token: async () => {
        if (!current()) throw Error('ACCOUNT_CHANGED')
        const token = await account!.accessToken()
        if (!current()) throw Error('ACCOUNT_CHANGED')
        return token
      }
    })
    try {
      await rights(book)
      await book.store.transaction((s) => {
        if (s.imports.attachmentsVersion !== '1') {
          if (s.cursor) {
            s.cursor = null
            s.rebuilding = true
            s.incoming = {}
          }
          s.imports.attachmentsVersion = '1'
        }
      })
      const attachmentStore = new DailyNoteAttachmentStore(book.directory)
      const beforePush = async (operation: TodoOperation, signal?: AbortSignal) => {
        const ids = new Set<string>()
        for (const change of operation.changes) {
          if (change.kind !== 'delete') {
            for (const id of change.patch.attachments ?? []) ids.add(id)
          }
        }
        for (const id of ids) {
          if (!current() || signal?.aborted) throw Error('todo_sync_cancelled')
          const local = await attachmentStore.readForUpload(id)
          if (local) {
            if (await book.store.isAttachmentUploaded(id, local.sha256)) continue
            await api.uploadAttachment(
              { attachmentId: id, name: local.name, mimeType: local.mimeType, sha256: local.sha256 },
              local.bytes,
              signal
            )
            await book.store.markAttachmentUploaded(id, local.sha256)
          } else {
            const remote = await api.getAttachmentMeta(id, signal)
            if (remote.status !== 'ready') throw Error('todo_attachment_not_ready')
            await book.store.markAttachmentUploaded(id, remote.sha256)
          }
        }
      }
      // Older SDKs still run beforePush for every fresh operation. Only new
      // SDKs with a negotiated prefix may skip it for attachment-free creates.
      const syncOptions = {
        uuid: randomUUID,
        current,
        signal: control.signal,
        attachments: true,
        beforePush,
        beforePushScope: 'attachments-only' as const
      }
      await synchronizeTodos(book.store, api, syncOptions)
      if (current()) await book.reconcile()
      retryAt = 0
      failures = 0
    } catch (e) {
      if (current() && !control.signal.aborted) {
        const error = e as Error & { retryAfter?: string }
        failures = Math.min(6, failures + 1)
        retryAt =
          Date.now() +
          Math.max(
            Number(error.retryAfter || 0) * 1000,
            Math.min(60000, 1000 * 2 ** failures) * (0.8 + Math.random() * 0.4)
          )
        await book.store.transaction((s) => {
          if (s.enabled) s.pause = error.message
        })
      }
    }
  }
  flight = run()
    .catch(async (e) => {
      if (current())
        await book.store.transaction((s) => {
          s.pause = e.message || 'todo_unavailable'
        })
    })
    .finally(() => {
      flight = undefined
    })
  return flight
}
export function ensureCloudAttachment(id: string): Promise<DailyNoteAttachment | null> {
  const book = activeNotebook()
  const g = generation
  if (!book || !account) return Promise.resolve(null)
  const key = `${book.owner}:${g}:${id}`
  const existing = attachmentDownloads.get(key)
  if (existing) return existing
  const current = () => generation === g && activeNotebook() === book
  const attachmentStore = new DailyNoteAttachmentStore(book.directory)
  const api = new AccountTodoApi({
    origin,
    fetch: kunFetch,
    token: async () => {
      if (!current()) throw Error('ACCOUNT_CHANGED')
      const token = await account!.accessToken()
      if (!current()) throw Error('ACCOUNT_CHANGED')
      return token
    }
  })
  const run = (async () => {
    try {
      const local = await attachmentStore.read(id)
      if (local) return local
      const downloaded = await api.downloadAttachment(id)
      if (!current()) return null
      await attachmentStore.putFromCloud(
        id,
        {
          name: downloaded.name,
          mimeType: downloaded.mimeType,
          bytes: downloaded.bytes,
          sha256: downloaded.sha256
        },
        () => {
          if (!current()) throw Error('ACCOUNT_CHANGED')
        }
      )
      await book.store.markAttachmentUploaded(id, downloaded.sha256)
      return current() ? await attachmentStore.read(id) : null
    } catch {
      return null
    }
  })().finally(() => {
    attachmentDownloads.delete(key)
  })
  attachmentDownloads.set(key, run)
  return run
}
