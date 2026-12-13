import { useSyncExternalStore } from 'react'
import { localNoteDay, type DailyNoteSnapshot, type DailyNotesWorkbenchBridge } from '@shared/daily-notes'
import { appendTaskChange, applyNoteChange, findTaskTarget, parseTasks, toggleChange, type NoteTask } from '../../daily-notes/tasks'

export type DailyKind = 'todos' | 'notes'
type Notice = 'notebookIdentityUnknown' | 'loadFailed'
type SaveStatus = 'saved' | 'saveFailed' | 'streamConflict'
type Page = DailyNoteSnapshot & { tasks: NoteTask[]; remaining: number; undo?: NoteTask }
type State = {
  day: string
  page?: Page
  drafts: Record<DailyKind, string>
  saving?: DailyKind
  feedback: Partial<Record<DailyKind, SaveStatus>>
  notice?: Notice
}

function pageOf(snapshot: DailyNoteSnapshot, completed?: NoteTask): Page {
  const tasks = parseTasks(snapshot.markdown)
  const remaining = tasks.filter(task => !task.done).length
  // Bind Undo to the returned revision and its offsets, never to a copy of the
  // old Markdown. A new revision, day, or account invalidates it automatically.
  const target = completed && findTaskTarget(tasks, completed)
  return { ...snapshot, tasks, remaining, undo: target?.done ? target : undefined }
}

// The rail and both panels observe one notebook. Never share editor drafts with
// the docked full-document editor: these are unsubmitted additions, not files.
function createNotebook(api: DailyNotesWorkbenchBridge) {
  const listeners = new Set<() => void>()
  const blank = (): State => ({ day: localNoteDay(), drafts: { todos: '', notes: '' }, feedback: {} })
  let state = blank()
  let identity: string | undefined
  let request = 0
  let disconnect: (() => void) | undefined
  let refreshPending = false

  function update(change: Partial<State>) {
    state = { ...state, ...change }
    for (const listener of listeners) listener()
  }

  async function refresh() {
    if (state.saving) {
      refreshPending = true
      return
    }
    const day = localNoteDay()
    if (day !== state.day) update({ day, page: undefined, notice: undefined, feedback: {} })
    const token = ++request
    let notice: Notice = 'notebookIdentityUnknown'
    try {
      const scope = (await api.cloudStatus?.())?.identity
      if (token !== request) return
      if (api.cloudStatus && !scope) throw new Error('Missing notebook identity')
      if (scope !== identity) {
        identity = scope
        update({ ...blank(), page: undefined, notice: undefined })
      }
      notice = 'loadFailed'
      const snapshot = await api.read(day, scope)
      if (token === request) {
        const page = state.page?.revision === snapshot.revision ? state.page : pageOf(snapshot)
        update({ page, notice: undefined })
      }
    } catch {
      if (token === request) update({ notice, page: undefined })
    }
  }

  function connect() {
    const offScope = api.onCloudScopeChanged?.(() => {
      identity = undefined
      update({ ...blank(), page: undefined, saving: undefined, notice: undefined })
      void refresh()
      disconnectIfIdle()
    })
    const offChange = api.onExternalChange(event => {
      if (event.day === localNoteDay()) void refresh()
    })
    let midnight: ReturnType<typeof setTimeout>
    const onFocus = () => {
      clearTimeout(midnight)
      const now = new Date()
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      midnight = setTimeout(onFocus, next.getTime() - now.getTime() + 50)
      void refresh()
    }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => {
      clearTimeout(midnight)
      window.removeEventListener('focus', onFocus)
      offChange()
      offScope?.()
      // Reconfirm the notebook before showing cached content on a later mount.
      ++request
      update({ page: undefined, notice: undefined })
    }
  }

  function disconnectIfIdle() {
    // Keep listening for account changes while an in-flight save finishes.
    if (listeners.size || state.saving) return
    disconnect?.()
    disconnect = undefined
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    disconnect ??= connect()
    return () => {
      listeners.delete(listener)
      disconnectIfIdle()
    }
  }

  function setDraft(kind: DailyKind, text: string) {
    update({ drafts: { ...state.drafts, [kind]: text }, feedback: { ...state.feedback, [kind]: undefined } })
  }

  async function save(kind: DailyKind, task?: NoteTask) {
    const { day, page, drafts, saving } = state
    const text = drafts[kind].trim()
    if (!page || saving || (!task && !text)) return
    if (day !== localNoteDay() || (task && !page.tasks.includes(task))) return refresh()
    const token = ++request
    refreshPending = false
    const feedback = (status?: SaveStatus) => ({ ...state.feedback, [kind]: status })
    update({ saving: kind, feedback: feedback() })
    try {
      const source = page.markdown
      const next = task ? applyNoteChange(source, toggleChange(task))
        : kind === 'todos' ? applyNoteChange(source, appendTaskChange(source, text, null))
        : source + (!source || source.endsWith('\n\n') ? '' : source.endsWith('\n') ? '\n' : '\n\n') + text
      // A title appended inside an unclosed code fence would not become a task.
      if (!task && kind === 'todos' && parseTasks(next).length === page.tasks.length) {
        update({ feedback: feedback('saveFailed') })
        return
      }
      const result = await api.save(day, next, page.revision, identity)
      if (token !== request) return
      if (result.status === 'conflict') {
        update({ page: pageOf(result.current), feedback: feedback('streamConflict') })
        return
      }
      const saved = pageOf({ markdown: result.markdown ?? next, revision: result.revision }, task && !task.done ? task : undefined)
      const submitted = !task && drafts[kind] === state.drafts[kind]
      update({
        page: saved,
        drafts: submitted ? { ...state.drafts, [kind]: '' } : state.drafts,
        feedback: feedback(submitted ? 'saved' : undefined)
      })
    } catch {
      if (token === request) update({ feedback: feedback('saveFailed') })
    } finally {
      if (token === request) {
        update({ saving: undefined })
        if (refreshPending && listeners.size) void refresh()
        disconnectIfIdle()
      }
    }
  }

  return { subscribe, getState: () => state, getCount: () => state.page?.remaining ?? 0, setDraft, save, refresh }
}

const notebooks = new WeakMap<DailyNotesWorkbenchBridge, ReturnType<typeof createNotebook>>()
function getNotebook() {
  if (typeof window === 'undefined' || window.kunGui?.isRemoteWeb) return
  const api = window.kunGui?.dailyNotes
  if (!api) return
  let notebook = notebooks.get(api)
  if (!notebook) {
    notebook = createNotebook(api)
    notebooks.set(api, notebook)
  }
  return notebook
}

const noop = () => () => undefined
const empty = () => undefined
const zero = () => 0

export function useWorkTodoCount(): number {
  const notebook = getNotebook()
  return useSyncExternalStore(notebook?.subscribe ?? noop, notebook?.getCount ?? zero, zero)
}

export function useWorkDailyNotebook(active: boolean) {
  const notebook = active ? getNotebook() : undefined
  const state = useSyncExternalStore<State | undefined>(notebook?.subscribe ?? noop, notebook?.getState ?? empty, empty)
  return notebook && state ? { ...notebook, ...state } : undefined
}
