import { useCloudNotebook } from './cloud-controls'
import { CompactToolbar } from './compact-toolbar'
import { classifyCloudError } from './compact-toolbar/cloud-status'
import { DesktopNoteSurface, cloudActionHandler, cloudCapabilities, toBatchTask, type NoteBatchTask } from './desktop/host'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { PictureInPicture2, X } from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import {
  isNoteDay,
  isUndatedNoteDay,
  localNoteDay,
  type DailyNoteLinkSummary,
  type DailyNotesApi,
  type DailyNotesContext,
  type DailyNoteViewMode
} from '@shared/daily-notes'
import { NoteAttachmentLightbox, useNoteAttachmentSession } from './attachments'
import { monthCells, monthOf, noteDate, shiftDay } from './calendar'
import { CalendarView } from './calendar-view'
import { dailyNotesCopy } from './copy'
import { DatePicker } from './date-picker'
import { EarlierDayStream } from './day-stream'
import { FocusTaskView } from './focus-view'
import { StartSessionDialog } from './mention-menu'
import { Agenda, type AgendaStatus } from './agenda'
import { NoteOverview } from './note-overview'
import { OriginalNote } from './original-view'
import {
  appendTaskChange, applyNoteChange, findTaskTarget, formatKunRoomUrl, formatKunThreadUrl,
  linkChange, parseTasks, quadrantChange, summarizeDay, taskAt, toggleChange,
  type DaySummary, type NoteChange, type NoteTask, type Quadrant, type TaskEdit, type TaskTarget
} from './tasks'
import { useNoteDraft } from './use-note-draft'
import { protectedTodoNote, protectedTodoTitle } from '../../../../kun/src/contracts/daily-notes-markdown'

type ViewMode = DailyNoteViewMode
const THREAD_DRAG_MIME = 'application/x-kun-thread-id'
export type DailyNotesViewProps = {
  api: DailyNotesApi
  surface?: 'window' | 'docked'
  targetDay?: string | null
  targetViewMode?: ViewMode | null
  focusNonce?: number
  onPopout?: () => void
  onCloseDocked?: () => void
}

export function DailyNotesView(props:DailyNotesViewProps) {
  const cloud = useCloudNotebook(props.api), identity = cloud.status?.identity, source = props.api
  const api=useMemo<DailyNotesApi>(()=>identity ? {...source,
    listDays:()=>source.listDays(identity),read:day=>source.read(day,identity),
    save:(day,text,rev)=>source.save(day,text,rev,identity),
    rollover:source.rollover?(from,to)=>source.rollover!(from,to,identity):undefined
  }:source,[source,identity])
  if (source.cloudStatus && !identity) {
    const day = localNoteDay()
    const locale = navigator.language
    const copy = dailyNotesCopy(locale.split('-')[0])
    return <div className="daily-notes">
      <CompactToolbar locale={locale} surface={props.surface} dateLabel={noteDate(day).toLocaleDateString(locale)}
        selectedDay={day} today={day} viewMode="page" busy cloud={{ error: cloud.error || undefined }}
        cloudCapabilities={{ retry: true }} onCloudAction={action => { if (action.kind === 'retry-status') void cloud.refresh() }} />
      <main className="note-overview"><p role={cloud.error ? 'alert' : 'status'}>{cloud.error ? copy.notebookIdentityUnknown : copy.notebookOpening}</p>{cloud.error && <button type="button" className="note-quiet-button" onClick={() => void cloud.refresh()}>{copy.retry}</button>}</main>
    </div>
  }
  return <ScopedDailyNotes key={identity??'local'} {...props} api={api} cloud={cloud}/>
}
function ScopedDailyNotes({ cloud,
  api,
  surface = 'window',
  targetDay = null,
  targetViewMode = null,
  focusNonce = 0,
  onPopout,
  onCloseDocked
}: DailyNotesViewProps & { cloud:ReturnType<typeof useCloudNotebook> }) {
  const [context, setContext] = useState<DailyNotesContext>()
  const [today, setToday] = useState(() => localNoteDay())
  const [days, setDays] = useState<string[]>([])
  const [viewMode, setViewMode] = useState<ViewMode>(() => targetViewMode ?? 'page')
  const [focusedTask, setFocusedTask] = useState<TaskTarget | null>(null)
  const [originalOpen, setOriginalOpen] = useState(false)
  const [startingTask, setStartingTask] = useState<NoteTask | null>(null)
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null)
  const [threadDropActive, setThreadDropActive] = useState(false)
  const [externalTick, setExternalTick] = useState(0)
  const [calendarMonth, setCalendarMonth] = useState(() => monthOf(localNoteDay()))
  const [summaries, setSummaries] = useState<Record<string, DaySummary>>({})
  const [linkSummaries, setLinkSummaries] = useState<Record<string, DailyNoteLinkSummary>>({})
  const [busy, setBusy] = useState(true)
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [pinFailed, setPinFailed] = useState(false)
  const [completed, setCompleted] = useState<{ day: string; task: NoteTask } | null>(null)
  const [undoFocused, setUndoFocused] = useState(false)
  useEffect(() => {
    if (!completed || undoFocused) return
    const timer = window.setTimeout(() => setCompleted(null), 5000)
    return () => window.clearTimeout(timer)
  }, [completed, undoFocused])
  const todayRef = useRef(today)
  const closing = useRef(false)
  const navigation = useRef(0)
  const editor = useRef<EditorView | null>(null)
  const overview = useRef<HTMLElement>(null)
  const returnPoint = useRef<{ day: string; task: NoteTask; trigger: HTMLElement; pane: HTMLElement; top: number } | null>(null)
  const summariesRef = useRef<Record<string, DaySummary>>({})
  const loadingDays = useRef(new Set<string>())
  const noteDays = useMemo(() => new Set(days), [days])
  const noteDaysRef = useRef(noteDays)
  noteDaysRef.current = noteDays

  const locale = context?.locale ?? navigator.language.split('-')[0]
  const copy = dailyNotesCopy(locale)
  const canSend = typeof api.sendToKun === 'function'
  const canStartSession = typeof api.startThread === 'function'
  const attachmentScope = cloud.status?.identity ?? (api.cloudStatus ? undefined : 'local')
  const { session: attachmentSession, pending: attachmentPending } = useNoteAttachmentSession(
    api.attachments, attachmentScope, locale, Boolean(cloud.status?.enabled && cloud.status?.bound), setPreviewAttachmentId
  )

  const recordSummary = useCallback((day: string, markdown: string) => {
    const summary = summarizeDay(markdown)
    summariesRef.current[day] = summary
    setSummaries(previous => ({ ...previous, [day]: summary }))
  }, [])

  const onSaved = useCallback((day: string) => {
    if (!isNoteDay(day)) return
    setDays(previous => previous.includes(day) ? previous : [...previous, day].sort().reverse())
  }, [])
  const { current, page, replace, edit, finish, refresh, retry, copyDraftAndReload, applyToDay, canWriteDay } =
    useNoteDraft(api, surface, recordSummary, onSaved, cloud.status?.scope)
  const text = page?.markdown ?? ''
  const status = page?.status ?? 'idle'
  const selected = page?.day ?? today
  const [noteLine, setNoteLine] = useState<number>()
  useEffect(() => { setNoteLine(undefined) }, [selected])
  useEffect(() => { if (!originalOpen) setNoteLine(undefined) }, [originalOpen])
  const parsedTasks = useMemo(() => parseTasks(text), [text])
  const detailTask = focusedTask ? findTaskTarget(parsedTasks, focusedTask) : undefined

  const ensureDaySummary = useCallback((day: string) => {
    if (!noteDaysRef.current.has(day) || summariesRef.current[day] || loadingDays.current.has(day)) return
    loadingDays.current.add(day)
    void api.read(day).then(({ markdown }) => {
      loadingDays.current.delete(day)
      if (current.current?.day === day || summariesRef.current[day]) return
      recordSummary(day, markdown)
    }, () => {
      loadingDays.current.delete(day)
    })
  }, [api, current, recordSummary])

  const inspectMonth = useCallback((month: string) => {
    for (const { day } of monthCells(month)) ensureDaySummary(day)
  }, [ensureDaySummary])

  const applyChange = useCallback((change: NoteChange) => {
    const target = current.current
    if (!target) return
    edit(target.day, applyNoteChange(target.markdown, change))
  }, [current, edit])

  const finishEditing = useCallback(async (): Promise<boolean> => {
    editor.current?.contentDOM.blur()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (attachmentPending.current.size) await Promise.allSettled([...attachmentPending.current])
    await new Promise(resolve => setTimeout(resolve, 0))
    return finish()
  }, [attachmentPending, finish])

  const openDay = useCallback(async (day: string, focus?: TaskTarget, keepReturn = false, signal?: AbortSignal) => {
    if (closing.current || signal?.aborted) return false
    const request = ++navigation.current
    const saved = finishEditing()
    setBusy(true)
    setLoadFailure(null)
    setActionError(null)
    try {
      if (!await saved || signal?.aborted) return false
      const note = await api.read(day)
      if (request !== navigation.current || closing.current || signal?.aborted) return false
      if (!keepReturn) returnPoint.current = null
      else if (!focus) setExternalTick(tick => tick + 1)
      replace(day, note)
      const target = focus && findTaskTarget(parseTasks(current.current?.markdown ?? note.markdown), focus)
      setFocusedTask(target ?? null)
      if (isNoteDay(day)) setCalendarMonth(monthOf(day))
      return !focus || Boolean(target)
    } catch {
      if (request === navigation.current && !signal?.aborted) setLoadFailure(day)
      return false
    } finally {
      if (request === navigation.current && !closing.current) setBusy(false)
    }
  }, [api, current, finishEditing, replace])

  const requestedDay = useRef(targetDay)
  requestedDay.current = targetDay
  const initialize = useCallback(async () => {
    setBusy(true)
    setLoadFailure(null)
    try {
      const [appearance, history] = await Promise.all([api.context(), api.listDays()])
      setContext(appearance)
      setDays(history)
      await openDay(requestedDay.current || localNoteDay())
    } catch {
      setLoadFailure('initial')
      setBusy(false)
    }
  }, [api, openDay])

  useEffect(() => {
    const unsubscribeClose = api.onCloseRequest(async () => {
      closing.current = true
      const pendingSave = finishEditing()
      setBusy(true)
      const saved = await pendingSave
      if (!saved) { closing.current = false; setBusy(false) }
      return saved
    })
    const unsubscribeExternal = api.onExternalChange?.(event => {
      setDays(event.days)
      setExternalTick(tick => tick + 1)
      if (current.current?.day === event.day) {
        void refresh(event.day).catch(() => undefined)
      } else {
        void api.read(event.day).then(({ markdown }) => {
          if (current.current?.day !== event.day) recordSummary(event.day, markdown)
        }).catch(() => undefined)
      }
    })
    const unsubscribeSummaries = api.onLinkSummaries?.(incoming => {
      setLinkSummaries(previous => ({ ...previous, ...incoming }))
    })
    void initialize()
    return () => {
      unsubscribeClose()
      unsubscribeExternal?.()
      unsubscribeSummaries?.()
    }
  }, [api, current, initialize, finishEditing, recordSummary, refresh])

  useEffect(() => {
    if (!focusNonce && (!current.current || !targetDay || targetDay === current.current.day)) return
    const navigationRequest = new AbortController()
    void (async () => {
      // Keep the editor and its conflict controls visible until it is safe
      // to leave. Initialization handles the first day on a newly opened dock.
      if (current.current) {
        const ready = targetDay && targetDay !== current.current.day
          ? await openDay(targetDay, undefined, false, navigationRequest.signal)
          : await finishEditing()
        if (!ready || navigationRequest.signal.aborted) return
      }
      if (targetViewMode) {
        returnPoint.current = null
        setFocusedTask(null)
        setOriginalOpen(false)
        setViewMode(targetViewMode)
      }
      editor.current?.focus()
    })()
    return () => navigationRequest.abort()
  }, [current, finishEditing, focusNonce, openDay, targetDay, targetViewMode])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const checkDay = (): void => {
      clearTimeout(timer)
      const now = new Date()
      const day = localNoteDay(now)
      if (todayRef.current !== day) {
        const wasToday = current.current?.day === todayRef.current
        todayRef.current = day
        setToday(day)
        if (wasToday) void openDay(day)
      }
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = setTimeout(checkDay, midnight.getTime() - now.getTime() + 50)
    }
    checkDay()
    window.addEventListener('focus', checkDay)
    return () => { clearTimeout(timer); window.removeEventListener('focus', checkDay) }
  }, [current, openDay])

  useEffect(() => {
    if (viewMode === 'calendar') inspectMonth(calendarMonth)
  }, [viewMode, calendarMonth, days, inspectMonth])

  const watchedUrlKey = useMemo(
    () => [...new Set(parsedTasks.map(task => task.link?.url).filter((u): u is string => Boolean(u)))].join('\n'),
    [parsedTasks]
  )

  useEffect(() => {
    if (!api.watchLinks) return
    const urls = watchedUrlKey ? watchedUrlKey.split('\n') : []
    void api.watchLinks(urls).then(incoming => {
      if (Object.keys(incoming).length > 0) {
        setLinkSummaries(previous => ({ ...previous, ...incoming }))
      }
    }).catch(() => undefined)
  }, [api, watchedUrlKey])

  const previousNoteDay = useMemo(() => days.find(day => day < today) ?? null, [days, today])
  useEffect(() => { if (previousNoteDay && (surface !== 'window' || viewMode !== 'page')) ensureDaySummary(previousNoteDay) }, [previousNoteDay, ensureDaySummary, surface, viewMode])

  useEffect(() => {
    if (surface !== 'window') return
    document.documentElement.lang = locale
    document.documentElement.dataset.theme = context?.theme ?? 'system'
    document.title = copy.title + ' · Kun'
  }, [locale, context?.theme, copy.title, surface])

  const setPinned = async (): Promise<boolean> => {
    if (!context?.canPin) return false
    try {
      const pinned = await api.setPinned(!context.pinned)
      setContext(previous => previous && { ...previous, pinned })
      setPinFailed(false)
      return pinned === !context.pinned
    } catch { setPinFailed(true); return false }
  }

  const switchView = (next: ViewMode): void => {
    if (next === viewMode && !focusedTask && !originalOpen) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (next === 'calendar' && viewMode !== 'calendar') {
      const target = isNoteDay(selected) ? selected : today
      setCalendarMonth(monthOf(target))
      if (!isNoteDay(selected)) void openDay(today)
    }
    returnPoint.current = null
    setFocusedTask(null)
    setOriginalOpen(false)
    setViewMode(next)
  }

  const openTask = (task: NoteTask, trigger: Element | null = document.activeElement, day = selected): void => {
    const pane = trigger?.closest<HTMLElement>('.note-day-pane, main')
    if (pane && trigger instanceof HTMLElement) returnPoint.current = { day: selected, task, trigger, pane, top: pane.scrollTop }
    if (day === selected) setFocusedTask(task)
    else void openDay(day, task, true)
  }

  const closeTask = (): void => {
    const origin = returnPoint.current
    if (origin && origin.day !== selected) void openDay(origin.day, undefined, true)
    else setFocusedTask(null)
  }

  useLayoutEffect(() => {
    if (busy || detailTask) return
    if (focusedTask) setFocusedTask(null)
    const origin = returnPoint.current
    if (!origin) return
    returnPoint.current = null
    if (origin.day !== selected || !origin.pane.isConnected) return
    origin.pane.scrollTop = origin.top
    const task = findTaskTarget(parsedTasks, origin.task)
    const moved = task && origin.pane.querySelector<HTMLButtonElement>(`[data-task-line="${task.line}"] .note-task-open`)
    const trigger = origin.trigger.isConnected ? origin.trigger : moved || origin.pane
    trigger.focus({ preventScroll: true })
  }, [busy, detailTask, focusedTask, parsedTasks, selected])

  const editTask = useCallback<TaskEdit>((task, change) => {
    const target = current.current
    if (!target) return false
    const tasks = parseTasks(target.markdown)
    const fresh = findTaskTarget(tasks, task)
    if (!fresh) return false
    const next = applyNoteChange(target.markdown, change(fresh, target.markdown))
    if (next === target.markdown) return false
    if (!fresh.taskId) {
      const updated = taskAt(next, fresh.line)
      if (updated && updated.text !== fresh.text) {
        setFocusedTask(active => active && findTaskTarget(tasks, active) === fresh ? updated : active)
      }
    }
    return edit(target.day, next)
  }, [current, edit])

  const toggleTask = (task: NoteTask, done: boolean): void => {
    if (!editTask(task, fresh => toggleChange(fresh, done))) return
    setUndoFocused(false)
    setCompleted(done ? { day: selected, task } : null)
  }
  const undoCompletion = (): void => {
    if (!completed || completed.day !== selected) return
    editTask(completed.task, fresh => fresh.done ? toggleChange(fresh, false) : { from: 0, to: 0, insert: '' })
    setCompleted(null)
    setUndoFocused(false)
  }

  const addTask = (title: string, quadrant: Quadrant | null): void => {
    const target = current.current
    if (target) applyChange(appendTaskChange(target.markdown, title, quadrant))
  }

  const handleDockToWorkbench = async (): Promise<boolean> => {
    return Boolean(await finishEditing() && await api.dockToWorkbench?.({ day: selected, viewMode }))
  }

  const recoverConflict = async (): Promise<void> => {
    setBusy(true)
    setActionError(null)
    try {
      await copyDraftAndReload()
      setFocusedTask(null)
    } catch {
      setActionError(copy.conflictRecoveryFailed)
    } finally {
      setBusy(false)
    }
  }

  const sendTasksToKun = useCallback(async (items: NoteTask[], draftOnly: boolean) => {
    if (!api.sendToKun || items.length === 0) return
    setActionError(null)
    // Kun can bind a dispatch link as soon as the task is handed off.
    if (!await finishEditing() || current.current?.day !== selected) return
    const tasks = parseTasks(current.current.markdown)
    const ordered = items.map(item => findTaskTarget(tasks, item))
      .filter((task): task is NoteTask => Boolean(task?.text && !task.done && !task.link))
      .sort((a, b) => (a.quadrant ?? 9) - (b.quadrant ?? 9) || a.line - b.line)
    if (!ordered.length) return
    const response = await api.sendToKun({
      mode: draftOnly ? 'draft' : 'send',
      items: ordered.map(task => ({
        day: selected,
        line: task.line,
        text: task.text,
        quadrant: task.quadrant,
        notes: task.notes
      }))
    }).catch(() => ({ ok: false, error: copy.sendFailed } as const))
    if (!response.ok || !response.roomId) {
      setActionError(response.error || copy.sendFailed)
      return
    }
    const target = current.current
    if (!target || target.day !== selected) return
    const url = formatKunRoomUrl(response.roomId, response.messageId)
    const label = response.agentLabel || copy.kunBadge
    let nextMarkdown = target.markdown
    const freshTasks = parseTasks(nextMarkdown)
    for (const fresh of ordered.map(item => findTaskTarget(freshTasks, item))
      .filter((task): task is NoteTask => Boolean(task && !task.link)).sort((a, b) => b.line - a.line)) {
      nextMarkdown = applyNoteChange(nextMarkdown, linkChange(fresh, { label, url }))
    }
    if (nextMarkdown !== target.markdown) edit(target.day, nextMarkdown)
  }, [api, copy.kunBadge, copy.sendFailed, current, edit, finishEditing, selected])

  const sendLineToKun = useCallback((line: number, draftOnly: boolean) => {
    const target = current.current
    if (!target) return
    const found = taskAt(target.markdown, line)
    if (found && found.text) void sendTasksToKun([found], draftOnly)
  }, [current, sendTasksToKun])

  const openStartSessionLine = useCallback((line: number) => {
    const target = current.current
    if (!target) return
    const found = taskAt(target.markdown, line)
    if (found && found.text) setStartingTask(found)
  }, [current])

  const handleSessionStarted = useCallback((task: NoteTask, result: { threadId: string; label: string }) => {
    setStartingTask(null)
    const target = current.current
    if (!target || target.day !== selected) return
    const fresh = findTaskTarget(parseTasks(target.markdown), task)
    if (!fresh || fresh.link) return
    const nextMarkdown = applyNoteChange(target.markdown, linkChange(fresh, {
      label: result.label.slice(0, 24) || copy.threadBadge,
      url: formatKunThreadUrl(result.threadId)
    }))
    if (nextMarkdown !== target.markdown) edit(target.day, nextMarkdown)
  }, [copy.threadBadge, current, edit, selected])

  const openTaskLink = useCallback((url: string) => {
    if (!api.openLink) return
    setActionError(null)
    void api.openLink(url).then(ok => {
      if (!ok) setActionError(copy.sendFailed)
    }).catch(() => setActionError(copy.sendFailed))
  }, [api, copy.sendFailed])

  const handleRollover = useCallback(async (fromDay: string) => {
    if (!api.rollover) return
    const saved = finishEditing()
    setActionError(null)
    setBusy(true)
    try {
      if (!await saved) return
      const result = await api.rollover(fromDay, today)
      recordSummary(fromDay, result.fromMarkdown)
      if (current.current?.day !== today) recordSummary(today, result.toMarkdown)
      setExternalTick(tick => tick + 1)
      await refresh(today)
      if (result.movedCount > 0) onSaved(today)
    } catch {
      setActionError(copy.saveFailed)
    } finally {
      setBusy(false)
    }
  }, [api, copy.saveFailed, current, finishEditing, onSaved, recordSummary, refresh, today])

  const hasDraggedThread = (event: DragEvent<HTMLElement>): boolean =>
    Array.from(event.dataTransfer.types).includes(THREAD_DRAG_MIME)

  const handleDropThread = async (event: DragEvent<HTMLElement>): Promise<void> => {
    if (!hasDraggedThread(event)) return
    event.preventDefault()
    setThreadDropActive(false)
    const threadId = event.dataTransfer.getData(THREAD_DRAG_MIME).trim()
    const target = current.current
    if (!threadId || !target) return
    const snapshot = await api.listTargets?.().catch(() => null)
    const matched = snapshot?.threads.find(item => item.id === threadId)
    const title = matched?.title.trim() || copy.task
    const label = (matched?.title.trim() || copy.threadBadge).slice(0, 24)
    const nextMarkdown = applyNoteChange(
      target.markdown,
      appendTaskChange(target.markdown, title, null, { label, url: formatKunThreadUrl(threadId) })
    )
    edit(target.day, nextMarkdown)
  }

  const selectedIsUndated = isUndatedNoteDay(selected)
  const calendarAnchorDay = isNoteDay(selected) ? selected : today
  const date = noteDate(calendarAnchorDay)
  const sameYear = calendarAnchorDay.slice(0, 4) === today.slice(0, 4)
  const calendarDateLabel = date.toLocaleDateString(locale, sameYear ? { month: 'long', day: 'numeric' } : { dateStyle: 'medium' })
  const calendarWeekday = date.toLocaleDateString(locale, { weekday: 'short' })
  const calendarTitle = `${calendarDateLabel} ${calendarWeekday}`
  const label = selectedIsUndated
    ? (locale.startsWith('zh') ? '无日期任务池' : 'No date pool')
    : calendarDateLabel
  const weekday = selectedIsUndated ? '' : calendarWeekday
  const title = selectedIsUndated ? label : calendarTitle
  const compactList = surface === 'window' && viewMode === 'page'
  const rootTasks = parsedTasks.filter(task => task.parentLine === null)
  const done = rootTasks.filter(task => task.done).length
  const unlinkedOpen = parsedTasks.filter(task => !task.done && !task.link && task.text.length > 0)
  const disabled = busy || !context || !page
  const prevSummary = previousNoteDay ? summaries[previousNoteDay] : undefined
  const prevUnfinished = prevSummary ? prevSummary.total - prevSummary.done : 0
  const rolloverBanner = !compactList && selected === today && previousNoteDay && prevUnfinished > 0 && api.rollover ? {
    text: copy.rolloverBanner
      .replace('{{day}}', noteDate(previousNoteDay).toLocaleDateString(
        locale,
        previousNoteDay.slice(0, 4) === today.slice(0, 4) ? { month: 'short', day: 'numeric' } : { dateStyle: 'short' }
      ))
      .replace('{{count}}', String(prevUnfinished)),
    action: copy.rolloverAction,
    onRollover: () => void handleRollover(previousNoteDay)
  } : null

  const backLabel = viewMode === 'quadrants' ? copy.backToQuadrants
    : viewMode === 'calendar' ? copy.backToCalendar : originalOpen ? copy.backToOriginal : copy.backToList
  const overviewDay = focusedTask && returnPoint.current ? returnPoint.current.day : selected

  const viewRoot = useRef<HTMLDivElement>(null)
  const capabilities = cloudCapabilities(api)
  const cloudAction = cloudActionHandler({
    capabilities, identity: cloud.status?.identity, configure: cloud.configure, refresh: cloud.refresh
  })
  const openOriginal = () => {
    switchView('page')
    setOriginalOpen(true)
  }
  const targetFor = (task: NoteBatchTask): TaskTarget => ({ ...task, taskId: task.taskId ?? undefined })
  const changeBatchTask = async (task: NoteBatchTask, change: (fresh: NoteTask) => NoteChange) => Boolean(
    await applyToDay(task.day, markdown => {
      const fresh = findTaskTarget(parseTasks(markdown), targetFor(task))
      return fresh ? applyNoteChange(markdown, change(fresh)) : null
    })
  )
  const addBatchTask = async ({ title, day }: { title: string; day: string }) => {
    let line = 0
    const snapshot = await applyToDay(day, markdown => {
      const next = applyNoteChange(markdown, appendTaskChange(markdown, protectedTodoTitle(title), null))
      line = next.split('\n').length - 1
      return next
    })
    const task = snapshot && taskAt(snapshot.markdown, line)
    return task ? toBatchTask(day, task) : null
  }
  const quickAdd = async (title: string, day: string, quadrant: Quadrant | null, notes: string): Promise<boolean> => {
    const append = (markdown: string) => {
      const change = appendTaskChange(markdown, protectedTodoTitle(title), quadrant)
      const body = notes.replace(/\r\n?/g, '\n')
      const suffix = body.trim() ? body.split('\n').map(line => `\n  ${protectedTodoNote(line)}`).join('') : ''
      return applyNoteChange(markdown, { ...change, insert: change.insert + suffix })
    }
    const target = current.current
    if (!target) return false
    // Once accepted into the current draft, retrying a failed save must not append it again.
    if (target.day === day) return edit(day, append(target.markdown))
    const saved = await applyToDay(day, append)
    if (!saved) setActionError(copy.saveFailed)
    return Boolean(saved)
  }
  const listToolbar = compactList && !originalOpen && !detailTask
  const syncUnavailable = [cloud.error, cloud.status?.pause].some(reason => classifyCloudError(reason) === 'service-unavailable')
  const datePicker = <DatePicker locale={locale} copy={copy} title={title} dateParts={listToolbar ? { label, weekday } : undefined}
    compact selected={selected} today={today} days={days} noteDays={noteDays} summaries={summaries} disabled={disabled}
    onInspectMonth={inspectMonth} onPick={day => void openDay(day)} />
  const writeCalendarNote = async (day: string): Promise<void> => {
    if (day !== selected && !await openDay(day)) return
    openOriginal()
  }
  const renderCalendar = (selectTask?: (id: string) => void, filter?: AgendaStatus, counts = summaries, only?: (day: string) => void) => (
        <CalendarView filter={filter} key={calendarAnchorDay} locale={locale} copy={copy} month={calendarMonth}
          selected={calendarAnchorDay} today={today} dayTitle={calendarTitle} noteDays={noteDays} summaries={counts}
          tasks={selectedIsUndated ? [] : rootTasks} disabled={disabled || !page || selectedIsUndated} hidden={!selectTask && Boolean(detailTask)} onChangeMonth={setCalendarMonth}
          onPickDay={day => { if (day !== selected) void openDay(day) }}
          onWriteNote={writeCalendarNote}
          onOpenPage={day => { only?.(day); switchView('page'); if (selectTask) setOriginalOpen(true); if (day !== selected) void openDay(day) }}
          onOpenTask={selectTask ? task => selectTask(toBatchTask(calendarAnchorDay, task).id) : openTask} onToggleTask={toggleTask}
          onAddTask={title => addTask(title, null)} />
  )
  const renderDetail = (task: NoteTask, close: () => void) => (
    <FocusTaskView key={`${selected}:${task.taskId ?? task.line}`} day={selected} dayTitle={title}
      backLabel={backLabel} markdown={text} task={task} tasks={parsedTasks} copy={copy} summaries={linkSummaries}
      canSend={canSend} canStartSession={canStartSession} disabled={disabled} api={api} attachmentSession={attachmentSession}
      onMoveDate={api.moveTask && cloud.status?.identity ? async (target, toDay) => {
        const source = current.current
        if (!source || source.day !== selected || !await finishEditing() || current.current !== source || !canWriteDay(toDay)) return false
        const fresh = findTaskTarget(parseTasks(source.markdown), target)
        if (!fresh || fresh.line !== target.line) return false
        const moved = await api.moveTask!(selected, toDay, { line: fresh.line, taskId: fresh.taskId ?? undefined }, source.revision, cloud.status?.identity)
        if (!moved) return false
        if (current.current === source) {
          close()
          await refresh(selected).catch(() => setLoadFailure(selected))
        }
        return true
      } : undefined}
      locale={locale} onLocateNote={target => {
        setNoteLine(target.line)
        openOriginal()
      }}
      onEditTask={editTask} onOpenTask={setFocusedTask} onBack={close}
      onSendTask={(task, draftOnly) => void sendTasksToKun([task], draftOnly)}
      onStartSession={setStartingTask} onOpenLink={openTaskLink} />
  )
  return (
    <div
      ref={viewRoot}
      className={'daily-notes note-host' + (surface === 'docked' ? ' is-docked' : '') + (threadDropActive ? ' is-thread-drop' : '')}
      data-selected-day={selected}
      data-view={viewMode}
      data-surface={surface}
      onDragOver={event => {
        if (!hasDraggedThread(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (!threadDropActive) setThreadDropActive(true)
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setThreadDropActive(false)
      }}
      onDrop={event => void handleDropThread(event)}
    >
      <DesktopNoteSurface
        {...{ locale, today, selected, surface, page, days, viewMode, datePicker, parseTasks, canWriteDay }}
        identity={cloud.status?.identity ?? null} organizationBridge={api.organization} didaSyncBridge={api.didaSync}
        focusedTask={detailTask && toBatchTask(selected, detailTask)}
        windowModeBridge={surface === 'window' ? api.windowMode : undefined} readNote={api.read}
        loading={disabled || !page} notebookRevision={externalTick} forceCompact={originalOpen}
        dateLabel={title} cloud={{ status: cloud.status, error: cloud.error || undefined, capabilities }}
        chrome={{
          ...{ originalOpen, detailOpen: Boolean(detailTask) },
          listLayout: listToolbar, onPreviousDay: () => void openDay(shiftDay(calendarAnchorDay, -1)),
          onNextDay: () => void openDay(shiftDay(calendarAnchorDay, 1)), onToday: () => void openDay(today),
          onSelectView: switchView, onOpenOriginalNote: page ? openOriginal : undefined,
          onCloudAction: action => void cloudAction(action),
          dockedControls: <>
            {onPopout && <button type="button" className="ct-icon" title={copy.popoutWindow} aria-label={copy.popoutWindow}
              onClick={() => void finishEditing().then(saved => { if (saved) onPopout() })}><PictureInPicture2 size={14} /></button>}
            {onCloseDocked && <button type="button" className="ct-icon" title={copy.closeDocked} aria-label={copy.closeDocked}
              onClick={() => void finishEditing().then(saved => { if (saved) onCloseDocked() })}><X size={15} /></button>}
          </>
        }}
        operations={{
          toggleTask: (task, done) => changeBatchTask(task, fresh => toggleChange(fresh, done)),
          changeQuadrant: (task, quadrant) => changeBatchTask(task, fresh => quadrantChange(fresh, quadrant)),
          addTask: addBatchTask, beforeResize: finishEditing,
          onSelectTask: (task, signal) => {
            signal.addEventListener('abort', () => setFocusedTask(null), { once: true })
            if (task.day !== selected) return openDay(task.day, targetFor(task), true, signal)
            setFocusedTask(targetFor(task))
          },
          changeView: async mode => {
            if (!await finishEditing()) return false
            switchView(mode === 'list' ? 'page' : mode)
            return true
          },
          reloadDay: day => refresh(day),
          dockToWorkbench: api.dockToWorkbench ? handleDockToWorkbench : undefined,
          togglePin: context?.canPin ? setPinned : undefined, pinned: context?.pinned ?? false,
          canPin: context?.canPin ?? false, canDock: Boolean(api.dockToWorkbench)
        }}
        slots={{
          renderCalendar,
          renderTaskDetail: (task, close) => {
            const actual = task.day === selected && (detailTask ?? findTaskTarget(parsedTasks, targetFor(task)))
            return actual ? renderDetail(actual, close) : null
          },
          renderCompact: (chrome, batch) => <>
            {surface === 'window' ? <Agenda {...{ chrome, batch, overview, today, selected, locale, copy, disabled, text }}
              initialDay={targetDay} mode={viewMode} month={calendarMonth} setMonth={setCalendarMonth}
              hidden={Boolean(detailTask) || originalOpen} pick={openDay} original={writeCalendarNote}
              calendar={(filter, counts, only) => renderCalendar(undefined, filter, counts, only)} add={quickAdd} open={openTask}
              rollover={api.rollover ? handleRollover : undefined}
              plan={canSend && unlinkedOpen.length ? draft => void sendTasksToKun(unlinkedOpen, draft) : undefined}
              notices={syncUnavailable && capabilities.retry && !disabled && status !== 'error' && status !== 'conflict' &&
                <aside className="note-compact-sync"><span role="status">{copy.localEditingAvailable}</span>
                  <button type="button" onClick={() => void cloud.refresh()}>{copy.retry}</button></aside>}
              change={async (day, before, task, update) => {
                setActionError(null)
                if (day === selected) {
                  if ('done' in update) toggleTask(task, update.done)
                  else editTask(task, fresh => quadrantChange(fresh, update.quadrant))
                  return
                }
                const saved = await applyToDay(day, markdown => {
                  if (markdown !== before) return null
                  return applyNoteChange(markdown, 'done' in update ? toggleChange(task, update.done) : quadrantChange(task, update.quadrant))
                })
                if (!saved) setActionError(copy.streamConflict)
                batch.reload(day)
              }} /> : <>
            {chrome}
            {viewMode === 'calendar' ? renderCalendar() : (
        <main className={compactList ? 'note-overview is-compact-list' : 'note-overview'} ref={overview} tabIndex={-1}
          hidden={Boolean(detailTask) || originalOpen} inert={disabled} aria-busy={disabled}>
          <NoteOverview key={`${viewMode}:${overviewDay}`} mode={viewMode} compactList={compactList} isToday={selected === today}
            selectedDay={overviewDay} onQuickAdd={quickAdd}
            hasEarlier={days.some(day => isNoteDay(day) && day < (isNoteDay(overviewDay) ? overviewDay : today))} ready={Boolean(page)} copy={copy} tasks={rootTasks} done={done} total={rootTasks.length} disabled={disabled} rollover={rolloverBanner}
            onRetrySync={syncUnavailable && capabilities.retry && !disabled && status !== 'error' && status !== 'conflict' ? cloud.refresh : undefined}
            onPlan={canSend && unlinkedOpen.length ? draftOnly => void sendTasksToKun(unlinkedOpen, draftOnly) : undefined}
            onOpenOriginal={() => setOriginalOpen(true)} onOpenTask={openTask}
            onToggleTask={toggleTask}
            onMoveTask={(task, quadrant) => editTask(task, fresh => quadrantChange(fresh, quadrant))} onAddTask={addTask}
            heading={compactList ? null : <>
              {viewMode === 'quadrants' ? <><h1>{copy.viewQuadrants}</h1><span className="note-chip">{label}</span></> : <h1>{title}</h1>}
              {selected === today && <span className="note-chip">{copy.today}</span>}
            </>}>
            <EarlierDayStream api={api} locale={locale} today={today} selected={overviewDay} days={days} copy={copy}
              compactList={compactList} disabled={disabled} externalTick={externalTick} onRollover={api.rollover ? day => void handleRollover(day) : undefined} onOpenDay={day => void openDay(day)}
              onOpenTask={(day, task, trigger) => openTask(task, trigger, day)} />
          </NoteOverview>
        </main>
      )}</>}
      {page && originalOpen && viewMode === 'page' && (
        <OriginalNote key={selected} day={selected} dayTitle={title} markdown={text} copy={copy}
          locale={locale} saveStatus={status} syncEnabled={Boolean(cloud.status?.enabled && cloud.status?.bound)} initialLine={noteLine}
          summaries={linkSummaries} api={api} attachmentSession={attachmentSession} disabled={disabled} hidden={Boolean(detailTask)} editor={editor} onEdit={edit}
          onOpenTask={line => {
            const task = taskAt(current.current?.markdown ?? text, line)
            if (task) openTask(task, editor.current?.contentDOM ?? null)
          }}
          onSendTask={sendLineToKun} onStartSession={openStartSessionLine} onOpenLink={openTaskLink}
          onBack={() => {
            setOriginalOpen(false)
            requestAnimationFrame(() => viewRoot.current?.querySelector<HTMLButtonElement>('.note-open-original, [data-note-original]')?.focus({ preventScroll: true }))
          }} />
      )}
      {page && detailTask && renderDetail(detailTask, closeTask)}
          </>
        }}
      />

      {previewAttachmentId && attachmentSession && (
        <NoteAttachmentLightbox id={previewAttachmentId} session={attachmentSession} onClose={() => setPreviewAttachmentId(null)} />
      )}

      {startingTask && canStartSession && (
        <StartSessionDialog
          api={api}
          copy={copy}
          markdown={text}
          task={startingTask}
          onStarted={handleSessionStarted}
          onClose={() => setStartingTask(null)}
        />
      )}

      {completed?.day === selected && !originalOpen && !detailTask && !disabled && <div className="note-task-undo">
        <span role="status">{copy.todoCompleted} · {completed.task.text}</span>
        <button type="button" onClick={undoCompletion} onFocus={() => setUndoFocused(true)} onBlur={() => setUndoFocused(false)}>
          {locale.startsWith('zh') ? '撤销' : 'Undo'}
        </button>
      </div>}
      {(loadFailure !== null || status === 'error' || status === 'conflict' || pinFailed || actionError !== null) && <div className="note-alert">
        {status === 'conflict' ? <>
          <span role="alert">{actionError ?? copy.saveConflict}</span>
          <button type="button" disabled={busy} onClick={() => void recoverConflict()}>{copy.copyDraftAndReload}</button>
        </> : loadFailure !== null ? <>
          <span role="alert">{copy.loadFailed}</span>
          <button type="button" onClick={() => void (loadFailure === 'initial' ? initialize() : openDay(loadFailure))}>{copy.retry}</button>
        </> : status === 'error' ? <>
          <span role="alert">{copy.saveFailed}</span>
          <button type="button" onClick={retry}>{copy.retry}</button>
        </> : actionError !== null ? <>
          <span role="alert">{actionError}</span>
          <button type="button" onClick={() => setActionError(null)}>×</button>
        </> : <span role="alert">{copy.pinFailed}</span>}
      </div>}
    </div>
  )
}
